import type { Catalog, Config, VoiceEntry, Warning } from '../lib/api'
import { RefreshIcon } from './icons'
import { Select, Slider, Toggle } from './ui'

const LANGUAGES = [
  ['auto', 'Auto-detect'],
  ['en', 'English'],
  ['hi', 'Hindi'],
  ['es', 'Spanish'],
  ['fr', 'French'],
  ['de', 'German'],
  ['ja', 'Japanese'],
  ['zh', 'Chinese'],
  ['pt', 'Portuguese'],
]

const STYLES = [
  ['neutral', 'Neutral'],
  ['warm', 'Warm'],
  ['cheerful', 'Cheerful'],
  ['serious', 'Serious'],
  ['calm', 'Calm'],
  ['whisper', 'Whisper'],
]

const FORMATS = [
  ['mp3', 'mp3'],
  ['wav', 'wav'],
]

interface RackProps {
  config: Config
  catalog: Catalog
  voices: VoiceEntry[]
  warnings: Warning[]
  dirty: boolean
  savedAt: number | null
  previewing: boolean
  previewMs: number | null
  previewError: string | null
  onUpdate: (section: keyof Config, patch: Record<string, unknown>) => void
  onReset: () => void
  onPreview: () => void
}

export function Rack({
  config,
  catalog,
  voices,
  warnings,
  dirty,
  savedAt,
  previewing,
  previewMs,
  previewError,
  onUpdate,
  onReset,
  onPreview,
}: RackProps) {
  const { stt, llm, tts, runtime } = config
  const voiceOptions = voices.length ? voices : (catalog.stages.tts.find((p) => p.id === tts.provider)?.voices ?? [])
  const voiceKnown = voiceOptions.some((v) => v.id === tts.voice)

  return (
    <aside className="rack" aria-label="Tuning rack">
      <header className="rack-head">
        <span className="rack-title">Tuning rack</span>
        <span className="micro">{dirty ? 'applying…' : savedAt ? 'live · saved' : 'live'}</span>
        <button type="button" className="icon-btn" onClick={onReset} title="Reset to discovered defaults" aria-label="Reset to discovered defaults">
          <RefreshIcon size={14} />
        </button>
      </header>

      {warnings.length > 0 && (
        <div className="rack-warnings">
          {warnings.map((warning, index) => (
            <div className="notice" key={index} data-level={warning.level}>
              {warning.message}
            </div>
          ))}
        </div>
      )}

      <div className="rack-scroll">
        <div className="rack-group">
          <div className="group-title">
            <span className="stage-tag">STT</span> Listening
          </div>
          <Select label="Language" value={stt.language} onChange={(value) => onUpdate('stt', { language: value })}>
            {LANGUAGES.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </Select>
          <div style={{ height: 10 }} />
          <Slider
            label="End of speech pause"
            value={stt.vad_silence_ms}
            min={200}
            max={1500}
            step={50}
            onChange={(value) => onUpdate('stt', { vad_silence_ms: value })}
            display={(value) => `${value} ms`}
          />
          <Slider
            label="Minimum speech"
            value={stt.vad_min_speech_ms}
            min={100}
            max={800}
            step={50}
            onChange={(value) => onUpdate('stt', { vad_min_speech_ms: value })}
            display={(value) => `${value} ms`}
          />
          <Toggle
            label="Barge-in"
            hint="let the caller interrupt playback"
            checked={stt.barge_in}
            onChange={(value) => onUpdate('stt', { barge_in: value })}
          />
          <Toggle
            label="Noise cancellation"
            hint="suppress fans, hum and keyboard"
            checked={stt.noise_cancellation}
            onChange={(value) => onUpdate('stt', { noise_cancellation: value })}
          />
          <Toggle
            label="Echo cancellation"
            hint="keep speaker audio out of the mic"
            checked={stt.echo_cancellation}
            onChange={(value) => onUpdate('stt', { echo_cancellation: value })}
          />
          <div className="micro" style={{ marginTop: 2 }}>
            Built into the browser at capture for recorded audio. Web Speech manages its own mic.
          </div>
        </div>

        <div className="rack-group">
          <div className="group-title">
            <span className="stage-tag">LLM</span> Mind
          </div>
          <div className="ctrl">
            <div className="ctrl-head">
              <label className="ctrl-label" htmlFor="persona">
                Persona
              </label>
              <span className="ctrl-value">{llm.system_prompt.length} ch</span>
            </div>
            <textarea
              id="persona"
              className="textarea"
              value={llm.system_prompt}
              rows={4}
              spellCheck={false}
              onChange={(event) => onUpdate('llm', { system_prompt: event.target.value })}
            />
          </div>
          <Slider
            label="Temperature"
            value={llm.temperature}
            min={0}
            max={1.5}
            step={0.05}
            onChange={(value) => onUpdate('llm', { temperature: value })}
            display={(value) => value.toFixed(2)}
          />
          <Slider
            label="Top-p"
            value={llm.top_p}
            min={0.1}
            max={1}
            step={0.05}
            onChange={(value) => onUpdate('llm', { top_p: value })}
            display={(value) => value.toFixed(2)}
          />
          <Slider
            label="Max reply tokens"
            value={llm.max_tokens}
            min={32}
            max={512}
            step={16}
            onChange={(value) => onUpdate('llm', { max_tokens: value })}
          />
          <Slider
            label="Memory"
            value={llm.memory_turns}
            min={0}
            max={20}
            step={1}
            onChange={(value) => onUpdate('llm', { memory_turns: value })}
            display={(value) => `${value} turns`}
          />
          <Toggle
            label="Rolling summary"
            hint="trim the oldest turns first"
            checked={llm.memory_summary}
            onChange={(value) => onUpdate('llm', { memory_summary: value })}
          />
        </div>

        <div className="rack-group">
          <div className="group-title">
            <span className="stage-tag">TTS</span> Voice
          </div>
          {voiceOptions.length > 0 ? (
            <Select
              label="Voice"
              value={tts.voice}
              onChange={(value) => onUpdate('tts', { voice: value })}
            >
              {!voiceKnown && <option value={tts.voice}>{tts.voice} (custom)</option>}
              {voiceOptions.map((voice) => (
                <option key={voice.id} value={voice.id}>
                  {voice.label}
                </option>
              ))}
            </Select>
          ) : (
            <div className="ctrl">
              <div className="ctrl-head">
                <label className="ctrl-label" htmlFor="voice-id">
                  Voice id
                </label>
              </div>
              <input
                id="voice-id"
                className="input"
                value={tts.voice}
                spellCheck={false}
                onChange={(event) => onUpdate('tts', { voice: event.target.value })}
              />
            </div>
          )}
          <div style={{ height: 10 }} />
          <Slider
            label="Speed"
            value={tts.speed}
            min={0.5}
            max={2}
            step={0.05}
            onChange={(value) => onUpdate('tts', { speed: value })}
            display={(value) => `${value.toFixed(2)}×`}
          />
          <Slider
            label="Pitch"
            value={tts.pitch}
            min={-20}
            max={20}
            step={1}
            onChange={(value) => onUpdate('tts', { pitch: value })}
            display={(value) => `${value > 0 ? '+' : ''}${value} Hz`}
          />
          <div className="row-2">
            <Select label="Style" value={tts.style} onChange={(value) => onUpdate('tts', { style: value })} title="Used by OpenAI gpt-4o-mini-tts; other providers ignore it">
              {STYLES.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </Select>
            <Select label="Format" value={tts.format} onChange={(value) => onUpdate('tts', { format: value })}>
              {FORMATS.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </Select>
          </div>
          <div style={{ height: 10 }} />
          <Slider
            label="Chunk size"
            value={tts.chunk_chars}
            min={80}
            max={400}
            step={20}
            onChange={(value) => onUpdate('tts', { chunk_chars: value })}
            display={(value) => `${value} chars`}
          />
          <Toggle
            label="Streaming synthesis"
            hint="split long mp3 replies at sentence breaks"
            checked={tts.streaming}
            onChange={(value) => onUpdate('tts', { streaming: value })}
          />
          <div className="rack-actions">
            <button type="button" className="btn btn-sm" onClick={onPreview} disabled={previewing || !tts.voice}>
              <RefreshIcon size={13} className={previewing ? 'spin' : undefined} />
              {previewing ? 'Synthesizing…' : 'Preview voice'}
            </button>
            {previewMs !== null && !previewError && (
              <span className="micro" style={{ alignSelf: 'center' }}>
                {previewMs} ms
              </span>
            )}
          </div>
          {previewError && (
            <div className="notice" data-level="error" style={{ marginBottom: 8 }}>
              {previewError}
            </div>
          )}
        </div>

        <div className="rack-group">
          <div className="group-title">
            <span className="stage-tag">RUN</span> Guardrails
          </div>
          <Slider
            label="Provider timeout"
            value={runtime.timeout_ms}
            min={3000}
            max={30000}
            step={500}
            onChange={(value) => onUpdate('runtime', { timeout_ms: value })}
            display={(value) => `${(value / 1000).toFixed(1)} s`}
          />
          <Slider
            label="Retries per provider"
            value={runtime.retries}
            min={0}
            max={3}
            step={1}
            onChange={(value) => onUpdate('runtime', { retries: value })}
          />
          <Slider
            label="Circuit breaker cooldown"
            value={runtime.circuit_breaker_s}
            min={10}
            max={180}
            step={5}
            onChange={(value) => onUpdate('runtime', { circuit_breaker_s: value })}
            display={(value) => `${value} s`}
          />
          <Slider
            label="Turn time cap"
            value={runtime.max_turn_seconds}
            min={10}
            max={120}
            step={5}
            onChange={(value) => onUpdate('runtime', { max_turn_seconds: value })}
            display={(value) => `${value} s`}
          />
          <Slider
            label="Cost cap per turn"
            value={runtime.max_turn_usd}
            min={0.001}
            max={0.2}
            step={0.001}
            onChange={(value) => onUpdate('runtime', { max_turn_usd: value })}
            display={(value) => `$${value.toFixed(3)}`}
          />
          <Toggle
            label="PII redaction"
            hint="mask emails, phones and card numbers"
            checked={runtime.pii_redaction}
            onChange={(value) => onUpdate('runtime', { pii_redaction: value })}
          />
          <Toggle
            label="Profanity filter"
            hint="mask a short word list in replies"
            checked={runtime.profanity_filter}
            onChange={(value) => onUpdate('runtime', { profanity_filter: value })}
          />
        </div>
      </div>
    </aside>
  )
}
