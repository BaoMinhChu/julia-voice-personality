# Julia: Voice & Personality Module

Personal project. Gives Julia (poised, warm, sharp CEO of Sir's personal projects) a voice that sounds like her, not a generic Siri/Alexa. Zero spend, cloud-first, runs on GitHub Pages.

Live preview: https://baominhchu.github.io/julia-voice-personality/

## Architecture

```
src/engine/
  persona.ts      JULIA_PERSONA, auditVoiceText(), VOICE_ENGINE_BENCHMARK
  emotions.ts     7 EmotionProfiles (prosody, Azure SSML, Gemini directive, Kokoro, antenna + mouth), buildAzureSsml()
  classifier.ts   classifyEmotion(), splitCadenceBeats(), buildSpeechPlan(), JULIA_SAMPLE_LINES
  synthesizer.ts  JuliaSynthesizer: Instant (Web Speech) + opt-in Kokoro-82M (CDN, WebGPU/WASM)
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
