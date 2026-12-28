import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import worker from '../worker/index.js';

const ORIGIN = 'https://app.example';
const MESSAGES = [
  {
    role: 'user',
    content: [
      { type: 'text', text: 'Read this receipt' },
      { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,SECRETIMAGE' } },
    ],
  },
];
const ANSWER = '{"shopName":"Fallback Shop"}';

const fetchMock = vi.fn();
const run = vi.fn();
let warn: ReturnType<typeof vi.spyOn>;

function env(overrides: Record<string, unknown> = {}) {
  return { NVIDIA_API_KEY: 'test-key', ALLOWED_ORIGINS: ORIGIN, AI: { run }, ...overrides };
}

function post(body: unknown = { model: 'client-model', max_tokens: 9999, messages: MESSAGES }, origin = ORIGIN) {
  return new Request('https://proxy.example', {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

/** A fetch that never answers, but rejects when its signal aborts, like the real one. */
function hangingFetch(_url: string, init: RequestInit) {
  return new Promise((_resolve, reject) => {
    init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
  });
}

async function contentOf(res: Response) {
  return (await res.json()).choices[0].message.content;
}

beforeEach(() => {
  fetchMock.mockReset();
  run.mockReset().mockResolvedValue({ choices: [{ message: { content: ANSWER } }] });
  vi.stubGlobal('fetch', fetchMock);
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('OCR proxy: NVIDIA first', () => {
  it('returns a working NVIDIA answer unchanged, without the fallback', async () => {
    const answer = '{"choices":[{"message":{"content":"{}"}}],"id":"nv"}';
    fetchMock.mockResolvedValue(new Response(answer, { status: 200 }));
    const res = await worker.fetch(post(), env());
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(answer);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe(ORIGIN);
    expect(run).not.toHaveBeenCalled();
  });

  it('still rejects other origins before calling any provider', async () => {
    const res = await worker.fetch(post(undefined, 'https://evil.example'), env());
    expect(res.status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });

  it('still reports a missing NVIDIA key', async () => {
    const res = await worker.fetch(post(), env({ NVIDIA_API_KEY: undefined }));
    expect(res.status).toBe(500);
  });
});

describe('OCR proxy: Cloudflare fallback', () => {
  it.each([400, 401, 410, 429, 500, 503, 524])('falls back when NVIDIA answers %i', async (status) => {
    fetchMock.mockResolvedValue(new Response('nope', { status }));
    const res = await worker.fetch(post(), env());
    expect(res.status).toBe(200);
    expect(await contentOf(res)).toBe(ANSWER);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe(ORIGIN);
  });

  it('falls back on a network error', async () => {
    fetchMock.mockRejectedValue(new TypeError('network'));
    expect(await contentOf(await worker.fetch(post(), env()))).toBe(ANSWER);
  });

  it('aborts NVIDIA and falls back after 15 seconds, not before', async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementation(hangingFetch);
    const pending = worker.fetch(post(), env());
    await vi.advanceTimersByTimeAsync(14_999);
    expect(run).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(await contentOf(await pending)).toBe(ANSWER);
    expect(fetchMock.mock.calls[0][1].signal.aborted).toBe(true);
  });

  it('falls back when NVIDIA sends headers and then stalls', async () => {
    vi.useFakeTimers();
    fetchMock.mockResolvedValue({ ok: true, status: 200, text: () => new Promise(() => {}) });
    const pending = worker.fetch(post(), env());
    await vi.advanceTimersByTimeAsync(15_000);
    expect(await contentOf(await pending)).toBe(ANSWER);
  });

  it('chooses its own model and output cap, taking only the messages from the client', async () => {
    fetchMock.mockResolvedValue(new Response('', { status: 503 }));
    await worker.fetch(post(), env());
    expect(run).toHaveBeenCalledTimes(1);
    const [model, input] = run.mock.calls[0];
    expect(model).toBe('@cf/qwen/qwen3.8-27b');
    expect(input).toEqual({
      messages: MESSAGES,
      temperature: 0.1,
      max_completion_tokens: 2048,
      chat_template_kwargs: { enable_thinking: false },
    });
  });

  it.each([
    ['text', ANSWER, ANSWER],
    ['an object', { shopName: 'X' }, '{"shopName":"X"}'],
  ])('accepts a Workers AI "response" given as %s', async (_label, response, expected) => {
    fetchMock.mockResolvedValue(new Response('', { status: 503 }));
    run.mockResolvedValue({ response });
    expect(await contentOf(await worker.fetch(post(), env()))).toBe(expected);
  });

  it.each([
    ['text only', { messages: [{ role: 'user', content: 'hi' }] }],
    ['not JSON', 'not json'],
    ['JSON null', 'null'],
    ['without messages', {}],
  ])('returns the NVIDIA error for a request that is %s', async (_label, body) => {
    fetchMock.mockResolvedValue(new Response('bad', { status: 422 }));
    const res = await worker.fetch(post(body), env());
    expect(res.status).toBe(422);
    expect(await res.text()).toBe('bad');
    expect(run).not.toHaveBeenCalled();
  });
});

describe('OCR proxy: both providers fail', () => {
  beforeEach(() => {
    fetchMock.mockResolvedValue(new Response('', { status: 503 }));
  });

  it('returns 504 with CORS headers when Workers AI throws', async () => {
    run.mockRejectedValue(new Error('daily allowance used'));
    const res = await worker.fetch(post(), env());
    expect(res.status).toBe(504);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe(ORIGIN);
  });

  it.each([[{}], [{ response: '' }], [{ choices: [] }], [null]])(
    'returns 504 for an empty answer: %j',
    async (answer) => {
      run.mockResolvedValue(answer);
      expect((await worker.fetch(post(), env())).status).toBe(504);
    },
  );

  it('returns 504 when the AI binding is missing', async () => {
    expect((await worker.fetch(post(), env({ AI: undefined }))).status).toBe(504);
  });

  it('gives Workers AI 40 seconds, so both limits total 55', async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementation(hangingFetch);
    run.mockImplementation(() => new Promise(() => {}));
    let status = 0;
    const pending = worker.fetch(post(), env()).then((r: Response) => (status = r.status));
    await vi.advanceTimersByTimeAsync(54_999);
    expect(status).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    await pending;
    expect(status).toBe(504);
  });

  it('logs the failure without any receipt content', async () => {
    run.mockRejectedValue(new Error('failed on SECRETIMAGE'));
    await worker.fetch(post(), env());
    const logged = JSON.stringify(warn.mock.calls);
    expect(logged).toContain('NVIDIA');
    expect(logged).toContain('503');
    expect(logged).toContain('Workers AI');
    expect(logged).not.toContain('SECRETIMAGE');
  });

  it.each([
    ['its error code', () => Promise.reject(new Error('8007: bad SECRETIMAGE')), 'error 8007'],
    ['its prefixed error code', () => Promise.reject(new Error('AiError: 3036: used up')), 'error 3036'],
    ['an error without a code', () => Promise.reject(new Error('lost 1234: SECRETIMAGE')), 'error'],
    ['an empty answer', () => Promise.resolve({}), 'empty answer'],
  ])('logs why Workers AI failed: %s', async (_label, answer, reason) => {
    run.mockImplementation(answer);
    await worker.fetch(post(), env());
    expect(warn).toHaveBeenLastCalledWith(`Workers AI failed: ${reason}`);
  });

  it('logs a Workers AI timeout as a timeout', async () => {
    vi.useFakeTimers();
    run.mockImplementation(() => new Promise(() => {}));
    const pending = worker.fetch(post(), env());
    await vi.advanceTimersByTimeAsync(40_000);
    await pending;
    expect(warn).toHaveBeenLastCalledWith('Workers AI failed: timeout');
  });
});
