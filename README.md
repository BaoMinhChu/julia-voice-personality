# Julia: Voice & Personality Module

Personal project. Gives Julia (poised, warm, sharp CEO of Sir's personal projects) a voice that sounds like her, not a generic Siri/Alexa. Zero spend, cloud-first, runs on GitHub Pages.

Live preview: https://baominhchu.github.io/julia-voice-personality/

## Architecture

```
src/engine/
  persona.ts      JULIA_PERSONA, auditVoiceText(), VOICE_ENGINE_BENCHMARK
  emotions.ts     7 EmotionProfiles (prosody, Azure SSML, Gemini directive, Kokoro, antenna + mouth), buildAzureSsml()
  classifier.ts   classifyEmotion(), splitCadenceBeats(), buildSpeechPlan(), JULIA_SAMPLE_LINES
  synthesizer.ts  JuliaSynthesizer: Instant (Web Speech) + opt-in Kokoro-82M (CDN, WebGPU/WASM) + Gemini via server proxy
server/
  voice-proxy.mjs Zero-dependency Node 22 Gemini TTS proxy (holds the key, server-side only)
  index.ts        barrel export
src/App.tsx       tester, payload inspector, comparison table
```

Pipeline: `text -> classifyEmotion -> buildSpeechPlan -> { beats, Azure SSML, Gemini directive, Kokoro config, antennaSignal }`.
The text is never mutated: numbers, URLs and facts are spoken verbatim.

## Personality: 70% Secretary Julia + 30% Rose

One cohesive voice, not a mode switcher (modes are deferred to a later build).

- **70% Secretary Julia**: professional, organised, structured, concise. Answer first, items in order.
- **30% Rose**: playful, teasing, light sass, expressive antenna and mouth. Strongest in `amused` and `celebrating`; switched off in `alert` and `concerned`.
- `JULIA_PERSONA.blend = { secretaryJuliaPct: 70, rosePct: 30, architecture: "single-cohesive", modesDeferred: true, summary }`; axes add `organisation` and `playfulSass`.

## Expression contract: antenna + mouth

`buildSpeechPlan()` returns `antennaSignal` (unchanged), `mouthSignal`, `expressionSignal: { antenna, mouth }` and `blend`.

- `antenna`: `colorHex, tiltDeg, pulseHz, glowIntensity, mode`
- `mouth`: `shape` (`neutral-poised | warm-smile | smirk-tease | focused-line | firm-set | soft-concern | bright-grin`), `openness` 0..1, `curve` -1..1 (frown to smile), `asymmetry` -1..1 (negative lifts the left corner), `hint`

The static egg preview renders both straight from the plan; the Telemetry JSON tab shows `{ blend, antenna, mouth }`.

Emotions: composed, warm, amused, focused, alert, concerned, celebrating.
The antenna and mouth signals are the telemetry contract for the future Rose-style egg animation.

## $0 TTS comparison

| Engine | $0 tier | Expressiveness | Infra | Role |
|---|---|---|---|---|
| Kokoro-82M (kokoro-js) | Free forever, no key | Near-cloud natural, voice + speed | In-browser WebGPU/WASM | Default neural voice |
| Azure Speech Free F0 | 500K chars/month | Strongest SSML styles | Cloud + key | Precise emotion control |
| Gemini TTS | Free dev limits | Natural-language style prompts | Cloud + key | Most fluid inflection |
| Chatterbox (Resemble AI) | Open source | Expressive cloning, paralinguistics | Python/GPU or HF Space | Future signature voice |
| Orpheus-TTS (Canopy Labs) | Open weights | Deep empathetic tags | Heavy GPU | Future premium empathy |

## Usage

```
npm install
npm run dev      # local preview
npm test         # vitest
npm run build    # tsc + vite build
```

```ts
import { buildSpeechPlan, JuliaSynthesizer } from "./engine";
const plan = buildSpeechPlan("Heads up: two meetings clash at noon.");
await new JuliaSynthesizer().speakInstant(plan);
```

Kokoro loads only after an explicit click ("Load Kokoro-82M Neural (Free In-Browser)"). Note: Kokoro voice IDs are `af_heart`, `af_bella`, `bf_emma` (the `a`/`b` prefix is the accent).

## Gemini voice via server-side proxy (key never in the browser)

GitHub Pages is public, so the Google AI Studio key must never be in `src/`, the repo, localStorage or logs.
The browser calls a small proxy; only the proxy knows the key and sends it to Google in the `x-goog-api-key` header (never `?key=` in a URL).

### Run locally (127.0.0.1:8787)

PowerShell (key stays in this shell's environment only, not in any file):

```powershell
$env:GEMINI_API_KEY = "<your AI Studio key>"
$env:VOICE_PROXY_TOKEN = "<optional shared secret>"   # recommended whenever the proxy is reachable from the internet
npm run proxy
# voice-proxy listening host=127.0.0.1 port=8787 model=gemini-2.5-flash-preview-tts keyConfigured=true authRequired=true
```

Then open the app (`npm run dev` or the Pages site), keep Proxy URL `http://127.0.0.1:8787`, click **Check Proxy** (pill shows Ready / Reachable (key missing) / Offline), then **Speak (Gemini Proxy)**.

### Run on Miu's cloud

Deploy `server/voice-proxy.mjs` (Node 22, no install step) and set these as the host's secret environment variables:

| Variable | Purpose | Default |
|---|---|---|
| `GEMINI_API_KEY` | AI Studio key (server secret) | none (`/api/speak` returns 503) |
| `VOICE_PROXY_TOKEN` | If set, `Authorization: Bearer <token>` is required | off |
| `GEMINI_TTS_MODEL` | TTS model | `gemini-2.5-flash-preview-tts` |
| `ALLOWED_ORIGINS` | Extra CORS origins, comma-separated | none |
| `VOICE_PROXY_MAX_RPM` | Requests per minute (protects free-tier quota) | `12` |
| `HOST` / `PORT` | Bind address | `127.0.0.1` / `8787` |

Set `HOST=0.0.0.0` and put it behind HTTPS (GitHub Pages is https, so the browser blocks an `http://` cloud URL as mixed content; `http://127.0.0.1` is the exception). Paste the HTTPS URL into the **Proxy URL** box.
CORS allows only `https://baominhchu.github.io`, `localhost`/`127.0.0.1` on ports 5173 and 4173, plus `ALLOWED_ORIGINS`; other browser origins get 403.

### API

- `GET /health` -> `{ ok, keyConfigured, authRequired, model, defaultVoice: "Kore", voices }`
- `POST /api/speak` with `{ text (1-500 chars), geminiDirective? (<=1000), voiceName? }` -> `audio/wav` (`Cache-Control: no-store`). Body max 8 KB. Voices: Kore (firm/poised), Sulafat (warm), Aoede (breezy), Leda (bright).
- Errors: 400 bad input, 401 bad token, 413 body too big, 429 rate limit, 502 upstream (secret redacted), 503 key not configured.

The Proxy Token box in the UI is held in React memory only; it is never saved to localStorage.
