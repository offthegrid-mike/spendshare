# Receipt OCR & Free-Tier Investigation

Investigation into two questions, plus the feature built from the findings:

1. **NVIDIA's free API** — can it OCR receipts, and how?
2. **Firebase's free tier** — how many images can it store?

_Researched July 2026._

---

## 1. NVIDIA free API for receipt OCR

### Access & limits (free tier)

- Sign up for the free **NVIDIA Developer Program** at [build.nvidia.com](https://build.nvidia.com) and generate an API key (prefixed `nvapi-`).
- Free tier: **1,000 inference credits** on signup (up to **5,000** on request), a **40 requests/minute** rate limit, **no credit card** required.
- Credits are consumed per request regardless of model size.

### Two ways to read a receipt

| Approach | Endpoint | Output | Fit for receipts |
| --- | --- | --- | --- |
| **Vision-Language Model (VLM)** ✅ _used here_ | `POST https://integrate.api.nvidia.com/v1/chat/completions` (OpenAI-compatible) | Whatever you prompt for — we ask for **structured JSON** | Best: one call → `{shopName, items[], total}`, no text parsing |
| **Dedicated OCR NIM** (`nemoretriever-ocr` / `nemotron-ocr`) | `/v1/infer` | Raw text + bounding boxes + confidence | Lower-level: needs heuristic/regex parsing to reach fields |

The VLM route is what SpendShare implements: the OpenAI-compatible body carries a `text` part (the
extraction prompt) and an `image_url` part with a `data:image/jpeg;base64,…` data URL, and the model
returns JSON we map straight onto the expense form. The model id lives in one constant (`OCR_MODEL`
in `src/lib/receiptOcr.ts`, currently `nvidia/nemotron-3-nano-omni-30b-a3b-reasoning`) so it's a
one-line swap if catalog availability changes. Model history: the 90B variant's NVIDIA endpoint hung
indefinitely on every request while still listed in `/v1/models`. The 11B variant answered text
quickly but took over 100 seconds on receipt images, past Cloudflare's edge timeout (HTTP 524). In
October 2026, Nemotron 3 Nano Omni (a reasoning model) was first used with reasoning on. A real phone
photo then took up to 108 seconds and about 4,800 tokens, and sometimes failed (HTTP 500, or 524 at
the proxy). Each request now turns reasoning off (`chat_template_kwargs.enable_thinking: false`), and
the same photo answers in about 6 to 12 seconds with the same items and total. When NVIDIA's
shared capacity is busy (HTTP 503 `ResourceExhausted`), the Worker goes straight to its fallback (below);
the app itself only retries a 503 that comes from the proxy. The whole scan, retries included, stops after 60 seconds (`SCAN_TIMEOUT_MS`) and
suggests manual entry: in December 2026 NVIDIA's image requests hung until the proxy's 125-second
timeout while text requests still worked. The receipt date is not requested and never copied into the form: the model
invented dates that the photo did not show, so the user sets the date.

### Fallback when NVIDIA fails

In December 2026 NVIDIA stopped answering image requests on every model while text still worked, so the
Worker now has a second provider. It gives NVIDIA 15 seconds. If NVIDIA hangs or returns any error, the
Worker sends the same messages to **Cloudflare Workers AI** (`FALLBACK_MODEL` in `worker/index.js`) for up
to 40 seconds. If both fail it returns HTTP 504, and the app suggests manual entry. The two limits must
total less than the app's 60 seconds.

The fallback model is `@cf/qwen/qwen3.8-27b`, chosen in December 2026 by comparing Workers AI models on a
15-item supermarket receipt and a made-up 10-item receipt that was tilted and blurred:

| Model | Supermarket receipt | Tilted receipt | Time (15 items) | Neurons (15 items) |
| --- | --- | --- | --- | --- |
| **Qwen 3.8 27B** ✅ | 15/15 twice, 11/15 once | 10/10 | 17–33 s | ~260 |
| Gemma 4 26B | 15/15 | 4/10 | 7–30 s | ~21 |
| Mistral Small 3.1 24B | 14/15 | 7/10 | ~12 s | ~60 |

Qwen's 11/15 run gave four multi-buy lines as one unit at the line total, so the money was still right.
Gemma and Mistral gave items the price of the line next to them while still reporting the right total.
Llama 4 Scout took 41 seconds. The prompt tells models to use the line price for items sold by weight;
without that, Gemma and Mistral used the per-kg price.

- **Cost:** Workers AI includes 10,000 neurons a day, about 38 scans of 15-item receipts. Past that, the free Workers plan returns errors and
  the paid plan charges.
- **Privacy:** Cloudflare says it neither stores standard requests nor trains on them
  ([data usage](https://developers.cloudflare.com/workers-ai/platform/data-usage/)).

The browser does **not** call NVIDIA directly — see the CORS/key section below.

### Request shape (what the browser sends to the proxy → NVIDIA)

```jsonc
POST <VITE_OCR_PROXY_URL>              // browser → Worker (no key here)
// Worker adds:  Authorization: Bearer nvapi-...  and forwards to NVIDIA
{
  "model": "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning",
  "temperature": 0.1,
  "max_tokens": 1024,
  "chat_template_kwargs": { "enable_thinking": false },
  "messages": [{
    "role": "user",
    "content": [
      { "type": "text", "text": "<extraction prompt asking for strict JSON>" },
      { "type": "image_url", "image_url": { "url": "data:image/jpeg;base64,<...>" } }
    ]
  }]
}
```

### CORS + key exposure — why there's a proxy

Two problems rule out calling NVIDIA straight from the browser:

1. **CORS.** NVIDIA's endpoint returns no `Access-Control-Allow-Origin` header, so a browser `fetch`
   gets the response (HTTP 200) but is blocked from reading it. Only a server can add that header.
2. **Key exposure.** Any `VITE_`-prefixed value is bundled into client JS and is public, so the key
   can't safely live in the browser.

Both are solved by a small **Cloudflare Worker** proxy (`worker/`, free tier — no credit card). The
Worker holds the `NVIDIA_API_KEY` as a secret, forwards the chat/completions body to NVIDIA, and
returns the response with CORS headers. The client only knows the Worker URL (`VITE_OCR_PROXY_URL`),
never the key. This keeps SpendShare on the free Firebase Spark plan (no Firebase Cloud
Functions / Blaze needed).

---

## 2. Firebase free tier — how many images can it store?

**The headline:** as of **February 3, 2026, the Spark (free) plan no longer includes Cloud
Storage at all.** Storing images now requires the pay-as-you-go **Blaze** plan (credit card
required).

| Plan | Cloud Storage | No-cost quota | Beyond quota |
| --- | --- | --- | --- |
| **Spark (free)** | ❌ Removed Feb 3, 2026 | — | — |
| **Blaze (pay-as-you-go)** | ✅ | **1 GiB** storage + 10 GB/month egress | $0.026/GB storage, $0.12/GB egress |

**How many receipt images fit in the 1 GiB Blaze free quota** (compressed JPEG):

| Avg image size | Approx. receipts in 1 GiB |
| --- | --- |
| ~200 KB | ~5,000 |
| ~500 KB | ~2,000 |
| ~1 MB | ~1,000 |

**Free alternatives** (if image storage is ever wanted without Blaze): Cloudinary free (~25 monthly
credits, splittable across ~10 GB storage/bandwidth/transforms), Supabase Storage (5 GB free),
ImgBB, etc.

### SpendShare's choice: store nothing

To keep the app fully on the **free Spark plan**, receipt scanning **does not upload or store any
image**. The picked photo is downscaled and OCR'd in the browser, the extracted data prefills the
expense form, and the image is discarded — it exists only for the single OCR request. The storage
question is therefore moot for this feature.

---

## 3. What was implemented

A **"Scan receipt"** button on the expense editor (`ExpenseEditor.tsx`), backed by
`src/lib/receiptOcr.ts`:

- **Accepts images and PDFs.** `downscaleToDataUrl` canvas-downscales an image; `pdfFirstPageToDataUrl`
  renders a PDF's first page (pdf.js, lazy-loaded only when a PDF is picked) — both compressed to fit
  the inline limit. `scanReceipt` routes by file type (`isPdf`).
- `requestReceiptOcr` — POST to the OCR proxy (`VITE_OCR_PROXY_URL`), with typed errors
  (`not-configured`, `network`, `rate-limit`, `bad-response`, `parse`) surfaced as friendly messages.
- `extractJsonBlock` + `receiptSchema` (zod) — tolerate fenced/prose-wrapped output and validate.
- `receiptToFormPatch` — defensively map the parsed receipt onto the form: shop name title-cased
  (the receipt date is never copied), line items as `{name, categoryId, amount, quantity, shared}` where **amount
  is the per-item (unit) price** and **quantity** is the count (a `2 @ $2.75` line → amount `2.75`,
  quantity `2`). Anything unusable is omitted so the user's current values are preserved.

**Amount is the unit price, with a quantity beside it.** The line total = unit × quantity. On save,
the stored `ItemDoc.amount` remains the **line total** (so splitting/summaries/settlements are
unchanged), plus `unitAmount` and `quantity` are stored for round-trip editing. Items saved before
this change (no `quantity`) are treated as quantity 1.

**Categories are assigned by the AI, constrained to your existing categories.** The group's active
category names are passed into the prompt; the model picks the best fit per item, and
`receiptToFormPatch` resolves that name back to a real `categoryId` (case-insensitive match, reusing
`normalizeNameKey`). If nothing matches — or the model omits a category — the item lands as **No
category** (`''`) and the user can set it per row. The AI never invents new categories.

In the editor, scanned scalars use `setValue(...)` and line items use `useFieldArray`'s
`replace(...)`; the existing autosave-draft and submit validation (`items.min(1)`) are unaffected.

### Setup

1. Get a free key at [build.nvidia.com](https://build.nvidia.com) (`nvapi-…`).
2. **Deploy the proxy Worker** (`worker/README.md`): `wrangler secret put NVIDIA_API_KEY`, then
   `wrangler deploy`. This stores the key server-side and prints the Worker URL
   (`https://spendshare-ocr.<sub>.workers.dev`).
3. **Local dev:** set `VITE_OCR_PROXY_URL=<worker url>` in `.env.local` and restart `npm run dev`
   (Vite reads env only at startup). If unset, the button shows a friendly "not configured" message
   and the rest of the form is unaffected.
4. **Deployed builds (preview + production):** Vite inlines env vars at **build time**, so add a
   GitHub Actions **repository secret** named `VITE_OCR_PROXY_URL` (Settings → Secrets and variables
   → Actions). The deploy workflows already inject it. A local `.env` alone does **not** reach the
   deployed site.
5. The production CSP (`firebase.json` → `connect-src`) already allows `https://*.workers.dev`.

**Image size:** NVIDIA's hosted endpoint only accepts images passed inline as base64 under ~180 KB;
`downscaleToDataUrl` compresses each receipt (progressively smaller dimension/quality) to stay under
that limit, so no separate asset-upload step is needed.

## Sources

- NVIDIA NIM free API — rate limits, keys, pricing: <https://decodethefuture.org/en/nvidia-nim-api-explained/>
- `nemoretriever-ocr` model: <https://build.nvidia.com/nvidia/nemoretriever-ocr-v1>
- NVIDIA OpenAI-compatible chat-completions reference: <https://docs.api.nvidia.com/nim/reference/create_chat_completion_v1_chat_completions_post>
- Firebase Cloud Storage Spark→Blaze change (Feb 2026): <https://firebase.google.com/docs/storage/faqs-storage-changes-announced-sept-2024>
- Firebase pricing plans: <https://firebase.google.com/pricing>
