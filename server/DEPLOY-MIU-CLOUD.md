# Deploy the Julia voice proxy on Miu's cloud

The proxy is one file (`server/voice-proxy.mjs`), Node 22+, zero npm dependencies.
The Gemini key lives only in the server environment. It never goes in the repo, the client, or logs.

## Environment

| Variable | Purpose |
| --- | --- |
| `GEMINI_API_KEY` / `GEMINI_API_KEY_FILE` | Google AI Studio free-tier key (server env or locked `chmod 600` secret file) |
| `VOICE_PROXY_TOKEN` / `VOICE_PROXY_TOKEN_FILE` | Bearer token the client must send (server env or locked secret file; recommended on any public host) |
| `ALLOWED_ORIGINS` | Extra CORS origins, comma separated (Pages origin is built in) |
| `HOST` / `PORT` | Default `127.0.0.1` / `8787` (Docker sets `0.0.0.0`) |
| `GEMINI_TTS_MODEL`, `GEMINI_TTS_FALLBACK_MODEL` | Optional overrides |

## Option 1: Node 22 directly

```sh
export GEMINI_API_KEY=...        # set in your shell, never commit
export VOICE_PROXY_TOKEN=...
HOST=0.0.0.0 PORT=8787 node server/voice-proxy.mjs
```

## Option 2: Docker

```sh
docker build -f server/Dockerfile -t julia-voice-proxy .
docker run -d --name julia-voice-proxy --restart unless-stopped -p 8787:8787 \
  -e GEMINI_API_KEY -e VOICE_PROXY_TOKEN julia-voice-proxy
docker ps   # STATUS shows (healthy) once /health answers
```

`-e NAME` with no value forwards it from your shell, so the key is not typed into the command.

## Option 3: systemd + HTTPS reverse proxy

```sh
sudo mkdir -p /opt/julia-voice-proxy && sudo cp -r server /opt/julia-voice-proxy/
sudo install -m 600 -o root -g root /dev/null /etc/julia-voice-proxy.env
sudo nano /etc/julia-voice-proxy.env     # GEMINI_API_KEY=... / VOICE_PROXY_TOKEN=...
sudo cp server/julia-voice-proxy.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now julia-voice-proxy
```

HTTPS is required because the Pages site is HTTPS (browsers block mixed content).

Caddy (`/etc/caddy/Caddyfile`, automatic certificates):

```
voice.example.com {
  reverse_proxy 127.0.0.1:8787
}
```

Nginx (add your own TLS, e.g. certbot):

```
location / {
  proxy_pass http://127.0.0.1:8787;
  proxy_set_header Host $host;
}
```

Do not add CORS headers in the reverse proxy; the app already sets them.

## Proof command

```sh
VOICE_PROXY_URL=https://voice.example.com VOICE_PROXY_TOKEN=... node server/verify-proxy.mjs --speak
```

Exit code 0 and `"ok": true` mean: health 200, CORS preflight for the Pages origin, auth gate returns 401
without a token, and `--speak` returned a valid WAV (`RIFF`/`WAVE`, over 44 bytes). Drop `--speak` to
skip the Gemini call (it costs one request against the free-tier limit of 3/min, 40/day).

## Security reminders

- Zero keys in git, in the client bundle, in URLs, or in logs. Rotate any key that was ever pasted into a chat or file.
- Always set `VOICE_PROXY_TOKEN` on a public host; the token is a speed bump, not a secret that survives in browser code.
- Keep `/etc/julia-voice-proxy.env` at mode 600.
- The server drains and exits cleanly on SIGTERM/SIGINT.

## Live GitHub Pages wiring (zero typing, zero secrets in URL)

Once Miu's HTTPS proxy passes `verify-proxy.mjs --speak`, open:

```
https://baominhchu.github.io/julia-voice-personality/?proxy=https://<miu-cloud-host>
```

- The page auto-checks `/health` on load and switches the Live Demo route to **Gemini Proxy + Auto Fail-Safe** when `keyConfigured: true`.
- Enter `VOICE_PROXY_TOKEN` only in the password input field (never in the URL, chat, repo, or logs).
- Browser TTS fail-safe remains armed automatically on any 429 / quota / network error; free-tier cap stays at `3 RPM / 40 RPD` with zero billing.
- Note: The animated Egg rig is **Julia's chosen form** (not Sir's design).

## Miu Connector Launch Path (Recommended)

### Path A: Mount inside Miu's existing HTTPS cloud connector (zero extra port/TLS cert)

```js
import { createVoiceProxyHandler } from "./server/voice-proxy.mjs";

const voiceHandler = createVoiceProxyHandler({ basePath: "/julia-voice" });
// Route /julia-voice/health and /julia-voice/api/speak (works with raw Node http or Express app.use)
if (req.url?.startsWith("/julia-voice")) return voiceHandler(req, res);
```

### Path B: One-command standalone launch with automatic TTS model preflight

```sh
# 1. Read-only model preflight (0 audio quota used, zero keys printed)
GEMINI_API_KEY_FILE=/path/to/locked-key node server/miu-connector-launch.mjs --preflight-only

# 2. Launch with auto-selected free-tier TTS model (optional VOICE_PROXY_BASE_PATH=/julia-voice)
HOST=0.0.0.0 PORT=8787 GEMINI_API_KEY_FILE=/path/to/locked-key VOICE_PROXY_TOKEN_FILE=/path/to/locked-token \
  node server/miu-connector-launch.mjs
```

Then run the 1-call WAV proof and open Pages:

```sh
VOICE_PROXY_URL=https://<miu-host>/julia-voice VOICE_PROXY_TOKEN_FILE=/path/to/locked-token \
  node server/verify-proxy.mjs --speak
```

Live URL: `https://baominhchu.github.io/julia-voice-personality/?proxy=https://<miu-host>/julia-voice`
