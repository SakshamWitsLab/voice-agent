export type Stage = 'stt' | 'llm' | 'tts'
export type ProviderKind = 'api' | 'oss' | 'client' | 'local'

export interface ModelEntry {
  id: string
  label: string
  price?: number
  price_in?: number
  price_out?: number
  price_unit?: string
}

export interface VoiceEntry {
  id: string
  label: string
  tags?: string[]
}

export interface ProviderEntry {
  id: string
  label: string
  kind: ProviderKind
  wire: string
  key_env: string | null
  docs: string
  blurb: string
  models: ModelEntry[]
  voices?: VoiceEntry[]
  supports: string[]
  configured: boolean
  key_present: boolean
}

export interface Catalog {
  stages: Record<Stage, ProviderEntry[]>
  keys: Record<string, boolean>
  wires: Record<string, string>
  note: string
}

export interface STTConfig {
  provider: string
  model: string
  fallback: string[]
  language: string
  vad_silence_ms: number
  vad_min_speech_ms: number
  barge_in: boolean
  noise_cancellation: boolean
  echo_cancellation: boolean
}

export interface LLMConfig {
  provider: string
  model: string
  fallback: string[]
  system_prompt: string
  temperature: number
  top_p: number
  max_tokens: number
  memory_turns: number
  memory_summary: boolean
}

export interface TTSConfig {
  provider: string
  model: string
  voice: string
  fallback: string[]
  speed: number
  pitch: number
  style: string
  format: string
  sample_rate: number
  streaming: boolean
  chunk_chars: number
}

export interface RuntimeConfig {
  timeout_ms: number
  retries: number
  circuit_breaker_s: number
  max_turn_seconds: number
  max_turn_usd: number
  pii_redaction: boolean
  profanity_filter: boolean
  api_key: string
  verbose: boolean
}

export interface Config {
  stt: STTConfig
  llm: LLMConfig
  tts: TTSConfig
  runtime: RuntimeConfig
}

export interface Warning {
  level: 'warn' | 'error'
  stage: string
  message: string
}

export interface ConfigState {
  config: Config
  env: Record<string, string>
  env_text: string
  warnings: Warning[]
  keys: Record<string, boolean>
  breaker: Record<string, number>
}

export interface Attempt {
  stage: Stage | 'runtime'
  provider: string
  model: string
  ms: number
  ok: boolean
  error: string | null
  kind: string | null
  cost_usd: number
  detail: Record<string, unknown>
}

export interface Trace {
  attempts: Attempt[]
  stage_ms: Record<string, number>
  warnings: string[]
  total_ms: number
  cost_usd: number
}

export interface TurnResponse {
  turn_id: string
  session_id: string
  transcript: string
  reply: string
  language: string
  audio_url: string | null
  audio_mime: string
  over_budget: boolean
  trace: Trace
}

export interface SelftestRow {
  stage: Stage
  provider: string
  label: string
  status: 'ok' | 'fail' | 'missing' | 'keyless' | 'skip'
  ms: number
  detail: string
}

export interface SelftestResult {
  keys: Record<string, boolean>
  results: SelftestRow[]
  ok: number
}

export class ApiError extends Error {
  stage?: string
  trace?: Trace
  constructor(message: string, stage?: string, trace?: Trace) {
    super(message)
    this.name = 'ApiError'
    this.stage = stage
    this.trace = trace
  }
}

async function errorFrom(res: Response): Promise<ApiError> {
  let message = `${res.status} ${res.statusText}`
  let stage: string | undefined
  let trace: Trace | undefined
  try {
    const body = await res.json()
    const detail = body?.detail
    if (typeof detail === 'string') message = detail
    else if (detail && typeof detail === 'object') {
      message = detail.message ?? message
      stage = detail.stage
      trace = detail.trace
    }
  } catch {
    /* not json */
  }
  return new ApiError(message, stage, trace)
}

async function json<T>(res: Response): Promise<T> {
  if (!res.ok) throw await errorFrom(res)
  return (await res.json()) as T
}

export const api = {
  catalog: () => fetch('/api/catalog').then((r) => json<Catalog>(r)),
  config: () => fetch('/api/config').then((r) => json<ConfigState>(r)),
  putConfig: (config: Config) =>
    fetch('/api/config', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(config),
    }).then((r) => json<ConfigState>(r)),
  resetConfig: () => fetch('/api/config/reset', { method: 'POST' }).then((r) => json<ConfigState>(r)),
  voices: (provider: string) =>
    fetch(`/api/voices/${encodeURIComponent(provider)}`)
      .then((r) => json<{ provider: string; voices: VoiceEntry[] }>(r))
      .then((d) => d.voices),
  turnText: (text: string, session_id: string) =>
    fetch('/api/turn', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text, session_id }),
    }).then((r) => json<TurnResponse>(r)),
  turnAudio: (audio: Blob, filename: string, session_id: string, duration_ms: number) => {
    const form = new FormData()
    form.append('audio', audio, filename)
    form.append('session_id', session_id)
    form.append('duration_ms', String(duration_ms))
    return fetch('/api/turn/audio', { method: 'POST', body: form }).then((r) => json<TurnResponse>(r))
  },
  previewTTS: (body: { text: string; voice?: string; speed?: number; pitch?: number; style?: string }) =>
    fetch('/api/tts/preview', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }).then((r) => json<{ audio_url: string; provider: string; ms: number; chars: number }>(r)),
  selftest: () => fetch('/api/selftest', { method: 'POST' }).then((r) => json<SelftestResult>(r)),
  exportText: (format: string) =>
    fetch(`/api/export?format=${encodeURIComponent(format)}`).then(async (r) => {
      if (!r.ok) throw await errorFrom(r)
      return r.text()
    }),
  resetSession: (sessionId: string) =>
    fetch(`/api/session/${encodeURIComponent(sessionId)}/reset`, { method: 'POST' }).then((r) => json(r)),
}
