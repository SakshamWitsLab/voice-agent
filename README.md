# voice/studio

A **voice agent service** (STT → LLM → TTS) with ordered fallback chains, plus a
browser studio that lets you tune the whole pipeline live and then export the exact
environment that reproduces it in any other project.

- **Backend** — FastAPI, one process, one config source of truth: environment variables.
- **Studio** — Vite + React + TypeScript. Mixing-desk UI: signal rail, hold-to-talk deck,
  live transcript with a per-stage trace, tuning rack, export tray.
- **Zero keys required** — browser speech, a mock model and `edge` neural voices close the loop
  on first run. Add a key and the matching provider lights up with no restart.

```
┌──────────┐  ┌──────────┐  ┌──────────┐
│   STT    │─▶│   LLM    │─▶│   TTS    │
│ chain +  │  │ chain +  │  │ chain +  │
│ fallback │  │ fallback │  │ fallback │
└──────────┘  └──────────┘  └──────────┘
   browser/mock  mock/edge      edge/mock      ← works with no keys at all
```

## Quick start

```bash
cd voice-agent
make setup          # venv + pip + npm, copies .env.example → .env
# optional: put keys in .env (see below)
make dev            # api :8787 + studio :5173
```

Open <http://127.0.0.1:5173>.

Production-style single process:

```bash
make build          # builds the studio into web/dist
cd server && .venv/bin/uvicorn app.main:app --port 8787
# → studio + API on http://127.0.0.1:8787
```

Or with Docker: `make build && docker compose up --build`.

### Keys (optional, only the ones you have)

Create `voice-agent/.env` (git-ignored) — never paste keys into chat or commit them.

```env
OPENAI_API_KEY=
GROQ_API_KEY=
GEMINI_API_KEY=
ANTHROPIC_API_KEY=
ELEVENLABS_API_KEY=
DEEPGRAM_API_KEY=
CARTESIA_API_KEY=
OPENROUTER_API_KEY=
```

On boot the service picks the best chain from whichever keys exist (STT: Groq → OpenAI →
Deepgram → ElevenLabs → browser; LLM: Groq → OpenAI → Gemini → Anthropic → OpenRouter → mock;
TTS: ElevenLabs → OpenAI → Deepgram → Cartesia → edge → mock). Any `VOICE_*` variable in `.env`
overrides that. `POST /api/selftest` (the **Selftest** button) probes every vendor with free
endpoints and tells you what is live, keyless or failing.

## The 13 capabilities

One control per feature in the studio; all persisted through the same env contract.

| # | Stage | Capability | Env |
|---|-------|-----------|-----|
| 1 | STT | Provider **chain**: primary + ordered fallbacks, API/OSS mixes | `VOICE_STT_PROVIDER`, `VOICE_STT_MODEL`, `VOICE_STT_FALLBACK` |
| 2 | STT | Language + auto-detect | `VOICE_STT_LANGUAGE` |
| 3 | STT | VAD / endpointing: end-of-speech pause, minimum speech, barge-in | `VOICE_STT_VAD_SILENCE_MS`, `VOICE_STT_VAD_MIN_SPEECH_MS`, `VOICE_STT_BARGE_IN` |
| 4 | LLM | Provider **chain** with fallback | `VOICE_LLM_PROVIDER`, `VOICE_LLM_MODEL`, `VOICE_LLM_FALLBACK` |
| 5 | LLM | Persona + sampling: system prompt, temperature, top-p, max tokens | `VOICE_LLM_SYSTEM_PROMPT`, `VOICE_LLM_TEMPERATURE`, `VOICE_LLM_TOP_P`, `VOICE_LLM_MAX_TOKENS` |
| 6 | LLM | Conversation memory: turn window + trim-oldest summary mode | `VOICE_LLM_MEMORY_TURNS`, `VOICE_LLM_MEMORY_SUMMARY` |
| 7 | TTS | Provider + voice chain with fallback | `VOICE_TTS_PROVIDER`, `VOICE_TTS_MODEL`, `VOICE_TTS_VOICE`, `VOICE_TTS_FALLBACK` |
| 8 | TTS | Voice shaping: speed, pitch, style, format, sample rate | `VOICE_TTS_SPEED`, `VOICE_TTS_PITCH`, `VOICE_TTS_STYLE`, `VOICE_TTS_FORMAT`, `VOICE_TTS_SAMPLE_RATE` |
| 9 | TTS | Chunked synthesis for long replies, chunk size | `VOICE_TTS_STREAMING`, `VOICE_TTS_CHUNK_CHARS` |
| 10 | Cross | Timeouts, retries, circuit breaker per provider | `VOICE_TIMEOUT_MS`, `VOICE_RETRIES`, `VOICE_CIRCUIT_BREAKER_S` |
| 11 | Cross | Guardrails: turn time cap, cost cap, PII redaction, profanity mask | `VOICE_MAX_TURN_SECONDS`, `VOICE_MAX_TURN_USD`, `VOICE_PII_REDACTION`, `VOICE_PROFANITY_FILTER` |
| 12 | Cross | Trace & usage: per-attempt ms, tokens/chars, cost estimate, warnings | `VOICE_VERBOSE` (trace is always returned) |
| 13 | STT | Capture conditioning: browser noise suppression + echo cancellation | `VOICE_STT_NOISE_CANCELLATION`, `VOICE_STT_ECHO_CANCELLATION` |

Capture conditioning is applied by the browser's `getUserMedia` at record time (plain "ideal"
constraints, so unsupported browsers degrade instead of failing). The studio reads the track's
real settings back and shows what was actually applied. With **Browser (Web Speech)** STT — the
keyless default — Chrome/Safari own the microphone and use their own cancellation, so these
toggles only change audio recorded for server-side STT providers. Echo cancellation is also what
keeps the agent from hearing its own TTS through speakers once barge-in is live.

### How the fallback engine behaves

For each stage the chain is `[primary, ...fallback]` (deduplicated, order preserved).

1. A provider with no key in the environment is **skipped without a network call** (`missing_key`).
2. Each provider is tried up to `VOICE_RETRIES + 1` times, each attempt capped at `VOICE_TIMEOUT_MS`.
3. Timeout, network error, HTTP 4xx/5xx, or an empty result all move to the next provider.
4. When every attempt for a provider fails its **circuit opens** for `VOICE_CIRCUIT_BREAKER_S`;
   later turns skip it (`circuit`) until the cooldown expires or it succeeds again.
5. Every attempt is recorded in the turn trace, including provider, model, ms, tokens, cost and error.
6. If the whole TTS chain fails, the reply is still returned as text (with a trace warning).
   If STT or LLM fails entirely the turn returns `502` with the trace.

Guardrails: `pii_redaction` masks emails, phones and card numbers in transcript and reply;
`profanity_filter` masks a short word list; a turn costing more than `max_turn_usd` is flagged
`over_budget`; the whole turn is bounded by `max_turn_seconds`.

## Providers

Everything is declared in [`server/app/catalog/providers.json`](server/app/catalog/providers.json);
the studio renders its pickers from `GET /api/catalog`.

| Stage | Hosted APIs | Open source / local | Keyless |
|-------|-------------|---------------------|---------|
| STT | Groq Whisper, OpenAI (whisper-1 / gpt-4o-transcribe), Deepgram Nova, ElevenLabs Scribe | faster-whisper (OpenAI-compatible server at `:8001`) | Browser Web Speech, mock |
| LLM | OpenAI, Groq, Google Gemini (compat), Anthropic (native wire), OpenRouter | Ollama / llama.cpp / vLLM (`:11434`, OpenAI wire) | mock |
| TTS | ElevenLabs, OpenAI, Deepgram Aura, Cartesia Sonic | Piper (OpenAI-compatible server at `:8002`) | Edge neural (`edge-tts`), mock |

Notes:
- Overlapping vendors reuse one probe/credential. `openai` and `groq` serve all three stages.
- Local servers are deliberately excluded from auto-selection (they are keyless, so they would
  always win) but are selectable in the rail.
- Voice lists for ElevenLabs, Cartesia and Deepgram are fetched live (`GET /api/voices/{provider}`)
  when a key is present; other providers use the static list from the catalog.
- "Barge-in" is stored and exported; it becomes an active interruption policy once the
  streaming transport lands (see Roadmap).

### Adding a provider

1. Add an entry to `stt`, `llm` or `tts` in `providers.json` (`id`, `label`, `kind`, `wire`,
   `base_url`, `key_env`, `models`, `voices`, `supports`). The UI needs no change.
2. If `wire` is one of `openai`, `anthropic`, `deepgram`, `elevenlabs`, `cartesia`, `edge`,
   `browser`, `mock`, no code change is needed.
3. Otherwise add one function in `server/app/providers/{stt,llm,tts}.py` and a branch in the
   dispatcher. If it needs a credential, its env name goes in `config.KEY_ENVS`.

## Environment contract

The env name is **derived** from the schema field (`VOICE_<SECTION>_<FIELD>`, or `VOICE_<FIELD>`
for runtime), so the loader, the exporter and the UI cannot drift apart.
[`.env.example`](.env.example) lists all 38 settings.

- `PUT /api/config` applies a new config at runtime **and mirrors it into the process environment**.
- `GET /api/export?format=env` returns the exact env file for the running config.
- Provider keys are separate secrets: they are read from the environment, never returned by
  `/api/config`, and only referenced by name in exports.

## HTTP API

| Method | Path | Purpose |
|--------|------|---------|
| GET | `/api/health` | status, chains, live providers, open breakers |
| GET | `/api/catalog` | providers, models, voices, prices, key presence |
| GET | `/api/config` | current config + flat env + `.env` text + validation warnings |
| PUT | `/api/config` | validate + hot-apply a config |
| POST | `/api/config/reset` | reset to the key-aware discovered defaults |
| GET | `/api/voices/{provider}` | live (or static) voice list for a TTS provider |
| POST | `/api/turn` | `{ "text": "...", "session_id": "..." }` → transcript, reply, audio URL, trace |
| POST | `/api/turn/audio` | multipart `audio` (+ `session_id`, `duration_ms`) → same shape |
| POST | `/api/session/{id}/reset` | clear server-side conversation memory |
| GET | `/api/audio/{token}` | play/download generated speech (in-memory cache, 15 min) |
| POST | `/api/stt/preview` | multipart audio → transcript only (primary STT provider) |
| POST | `/api/tts/preview` | `{ "text": "...", voice?, speed?, pitch?, style? }` → audio URL + ms |
| POST | `/api/selftest` | free credential probes against every provider |
| POST | `/api/breaker/reset` | close all circuits |
| GET | `/api/export?format=...` | `env`, `compose`, `python`, `typescript`, `curl` |

```bash
# text in → text + audio out
curl -s localhost:8787/api/turn -H 'content-type: application/json' \
  -d '{"text":"Hello, what can you do?"}' | jq '{transcript, reply, audio_url, cost: .trace.cost_usd}'

# audio in → audio out
curl -s localhost:8787/api/turn/audio -F audio=@turn.webm -F duration_ms=2400 | jq '{transcript, reply}'

# generated speech
curl -s localhost:8787/api/audio/<token> -o reply.mp3
```

Turn error shape: HTTP 502 with `{ "detail": { "stage": "stt|llm|runtime", "message": "...", "trace": {...} } }`.

Set `VOICE_API_KEY` to require `X-Voice-Key: <value>` on turn, preview and export endpoints.
The studio currently sends no custom header — set the key when calling from other projects, or
leave it empty for local use.

## Replicate the tuning in another project

The studio's **Export env** tray (or `GET /api/export?format=...`) turns whatever you tuned into:

- `.env` — every `VOICE_*` setting, ready for any deployment;
- `docker-compose.yml` — service definition with the same environment inlined;
- `voice_client.py` / `voiceClient.ts` — a drop-in client for the service;
- `voice.sh` — curl recipes.

Three ways to reuse it:

1. **Point a client at it** — copy the Python/TypeScript snippet, set `VOICE_URL`, done.
2. **Run it as a container** — `make build && docker compose up`, with `.env` mounted via `env_file`.
3. **Embed the service** — copy `server/app/` into any FastAPI project, `app.include_router(router)`,
   and load the exported `.env`. Only `fastapi`, `httpx`, `pydantic`, `python-dotenv`,
   `python-multipart` and `edge-tts` are required.

## Studio tour

- **Signal rail** — one panel per stage: provider, model/voice, ordered fallback chain
  (reorder, remove, add; the outgoing primary slides into the chain when you switch). Status dot
  shows `ready`, `needs key`, `keyless`, `in browser` or `mock`. Footer shows the last turn's
  provider and latency. The header strip lights amber on the stage currently running.
- **Deck** — hold the amber key (mouse, touch, Space/Enter) to talk, or switch to Text. Browser
  speech is used when the STT provider is `browser`; any other provider records with
  MediaRecorder and uploads the clip. Live waveform: real analyser while recording, synthetic
  motion while thinking or speaking.
- **Conversation** — every turn shows latency, provider and cost chips, a replay button, a
  "fallbacks taken" flag and an expandable trace of each attempt (including skipped providers).
- **Tuning rack** — persona, sampling, memory, voice shaping, chunking, guardrails. Edits are
  hot-applied 320 ms after you stop moving a control; validation warnings appear at the top.
- **Export env tray** — live `.env` plus compose and client snippets with copy/download.

## Project layout

```
voice-agent/
├─ Makefile  docker-compose.yml  scripts/dev.sh  .env.example
├─ server/
│  ├─ pyproject.toml  requirements.txt  Dockerfile
│  ├─ app/
│  │  ├─ main.py            FastAPI app, CORS, static studio, startup bootstrap
│  │  ├─ config.py          schema ⇄ env (single source of truth), export text
│  │  ├─ registry.py        catalog access, smart defaults, validation
│  │  ├─ catalog/providers.json
│  │  ├─ pipeline.py        chains, retries, breaker, guardrails, memory
│  │  ├─ routes.py          HTTP endpoints
│  │  ├─ export.py          env / compose / Python / TypeScript / curl
│  │  ├─ selftest.py        free credential probes
│  │  ├─ trace.py           attempts, latency, cost maths
│  │  ├─ audio.py           mime sniffing, mock chime, TTL audio store
│  │  └─ providers/         http.py  stt.py  llm.py  tts.py
│  └─ tests/test_fallback.py
└─ web/
   ├─ src/App.tsx           state, hot-apply, turn flow
   ├─ src/components/       SignalRail, Deck, Transcript, Rack, EnvTray, SelftestModal, ui, icons
   ├─ src/lib/              api.ts, recorder.ts, waveform.ts
   └─ src/styles/           tokens.css, app.css
```

## Tests

```bash
make test
```

Covers env naming and round-trip, chain fallback on missing keys and on provider exceptions,
circuit-breaker skipping, unknown-provider handling, guardrail masking, memory reset, smart
defaults and export rendering.

## Roadmap (deferred from this first pass)

- WebSocket turn streaming: partial transcripts, LLM token deltas, sentence-chunked audio chunks.
- True barge-in: stop playback and cancel the in-flight request on new speech.
- Studio polish: animated packet travel along the patch rail, inspector slide-ins, trace timeline.
- Multi-session swiping, per-turn audio download, trace log export, persistent tuning presets.
