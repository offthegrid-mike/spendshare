// Cloudflare Worker: receipt-OCR proxy for SpendShare.
//
// The browser can't call NVIDIA's API directly (no CORS), and we don't want the
// API key in the client bundle. This tiny Worker holds the key as a secret,
// forwards the chat/completions request to NVIDIA, and returns the response with
// CORS headers so the SpendShare PWA can read it. When NVIDIA hangs or fails, it
// sends the same receipt to Cloudflare Workers AI instead (the `AI` binding).
//
// Deploy: see worker/README.md
//   wrangler secret put NVIDIA_API_KEY        (required)
//   wrangler secret put ALLOWED_ORIGINS       (recommended, comma-separated)

const NVIDIA_ENDPOINT = 'https://integrate.api.nvidia.com/v1/chat/completions';

// Chosen by accuracy on receipt images: see docs/RECEIPT_OCR.md before swapping it.
const FALLBACK_MODEL = '@cf/qwen/qwen3.8-27b';
// About 55 tokens per item, so room for roughly 35 items.
const FALLBACK_MAX_TOKENS = 2048;

// Together these must stay under the app's own limit for a scan, SCAN_TIMEOUT_MS
// (60 seconds) in src/lib/receiptOcr.ts, with room left for the upload.
const NVIDIA_TIMEOUT_MS = 15_000;
const FALLBACK_TIMEOUT_MS = 40_000;

function parseAllowed(env) {
  return (env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function corsHeaders(origin, allowed) {
  // Echo the request origin when it's allowed (or when no allowlist is set).
  const allowOrigin = allowed.length === 0 || allowed.includes(origin) ? origin || '*' : 'null';
  return {
    'Access-Control-Allow-Origin': allowOrigin,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}

/** Run `run(signal)`; after `ms`, abort the signal and reject. */
async function withTimeout(ms, run) {
  const controller = new AbortController();
  let timer;
  const timeout = new Promise((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error('timeout'));
      controller.abort();
    }, ms);
  });
  try {
    return await Promise.race([run(controller.signal), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** Forward the client's body to NVIDIA. Returns null if no complete response arrives in time. */
async function askNvidia(body, env) {
  try {
    return await withTimeout(NVIDIA_TIMEOUT_MS, async (signal) => {
      const res = await fetch(NVIDIA_ENDPOINT, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${env.NVIDIA_API_KEY}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body,
        signal,
      });
      return { ok: res.ok, status: res.status, text: await res.text() };
    });
  } catch {
    return null;
  }
}

/**
 * The messages to send to the fallback, or null when the request has no image.
 * Text-only requests don't qualify, which limits casual misuse of the free allowance.
 */
function fallbackMessages(body) {
  let messages;
  try {
    messages = JSON.parse(body)?.messages;
  } catch {
    return null;
  }
  if (!Array.isArray(messages)) return null;
  const hasImage = messages.some(
    (m) => Array.isArray(m?.content) && m.content.some((part) => part?.type === 'image_url'),
  );
  return hasImage ? messages : null;
}

/** Why Workers AI failed, safe to log: the raw message could quote the receipt. */
function failureReason(err) {
  const message = String(err?.message ?? '');
  if (message === 'timeout') return message;
  const code = /^(?:AiError: )?(\d{4}):/.exec(message)?.[1];
  return code ? `error ${code}` : 'error';
}

/** Ask Workers AI to read the receipt. Returns the answer text, or null on any failure. */
async function askCloudflare(messages, env) {
  try {
    const answer = await withTimeout(FALLBACK_TIMEOUT_MS, () =>
      env.AI.run(FALLBACK_MODEL, {
        messages,
        temperature: 0.1,
        max_completion_tokens: FALLBACK_MAX_TOKENS,
        // Reasoning would use up the token limit before the answer.
        chat_template_kwargs: { enable_thinking: false },
      }),
    );
    // Workers AI models answer in either of two shapes, and `response` may be parsed JSON.
    const content = answer?.choices?.[0]?.message?.content ?? answer?.response;
    if (!content) {
      console.warn('Workers AI failed: empty answer');
      return null;
    }
    return typeof content === 'string' ? content : JSON.stringify(content);
  } catch (err) {
    console.warn(`Workers AI failed: ${failureReason(err)}`);
    return null;
  }
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin') || '';
    const allowed = parseAllowed(env);
    const cors = corsHeaders(origin, allowed);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: cors });
    }
    if (request.method !== 'POST') {
      return new Response('Method Not Allowed', { status: 405, headers: cors });
    }
    if (allowed.length > 0 && !allowed.includes(origin)) {
      return new Response('Origin not allowed', { status: 403, headers: cors });
    }
    if (!env.NVIDIA_API_KEY) {
      return new Response(JSON.stringify({ error: 'Worker missing NVIDIA_API_KEY secret' }), {
        status: 500,
        headers: { ...cors, 'Content-Type': 'application/json' },
      });
    }

    const reply = (status, text) =>
      new Response(text, { status, headers: { ...cors, 'Content-Type': 'application/json' } });

    const body = await request.text();
    const nvidia = await askNvidia(body, env);
    if (nvidia?.ok) return reply(nvidia.status, nvidia.text);
    // Log the provider and reason only: never receipt content.
    console.warn(`NVIDIA failed: ${nvidia ? nvidia.status : 'no response'}`);

    const messages = fallbackMessages(body);
    if (!messages) {
      return nvidia
        ? reply(nvidia.status, nvidia.text)
        : reply(504, JSON.stringify({ error: 'NVIDIA did not answer' }));
    }

    const content = await askCloudflare(messages, env);
    if (content) return reply(200, JSON.stringify({ choices: [{ message: { content } }] }));

    // 504, not 503: the app retries a 503, which would repeat this whole sequence.
    return reply(504, JSON.stringify({ error: 'No receipt provider answered' }));
  },
};
