import { useEffect, useRef, useState } from 'react'
import type { Attempt, Stage, Trace } from '../lib/api'
import { PlayIcon, StopIcon } from './icons'

export interface TurnItem {
  id: string
  transcript: string
  reply: string
  audioUrl: string | null
  trace: Trace | null
  error?: string
  mode: 'voice' | 'text'
  durationMs?: number
  overBudget?: boolean
}

const STAGE_ORDER: Stage[] = ['stt', 'llm', 'tts']
const STAGE_TAG: Record<string, string> = { stt: 'STT', llm: 'LLM', tts: 'TTS', runtime: 'RUN' }
const KIND_NOTE: Record<string, string> = {
  missing_key: 'no key — skipped',
  circuit: 'circuit open — skipped',
  timeout: 'timed out',
  network: 'unreachable',
  http: 'provider error',
  empty: 'empty response',
  unsupported: 'not supported',
  config: 'not in catalog',
}

function noteFor(attempt: Attempt): string {
  if (!attempt.ok) {
    if (attempt.kind && KIND_NOTE[attempt.kind]) {
      return attempt.error ? `${KIND_NOTE[attempt.kind]} · ${attempt.error}` : KIND_NOTE[attempt.kind]
    }
    return attempt.error ?? 'failed'
  }
  const d = attempt.detail ?? {}
  const bits: string[] = []
  if (typeof d.prompt_tokens === 'number' || typeof d.completion_tokens === 'number') {
    bits.push(`${d.prompt_tokens ?? 0} in / ${d.completion_tokens ?? 0} out tok`)
  }
  if (typeof d.chunks === 'number' && d.chunks > 1) bits.push(`${d.chunks} chunks`)
  if (typeof d.first_audio_ms === 'number') bits.push(`first audio ${d.first_audio_ms} ms`)
  if (typeof d.duration_s === 'number' && d.duration_s > 0) bits.push(`${d.duration_s.toFixed(1)} s audio`)
  if (typeof d.try === 'number' && d.try > 1) bits.push(`attempt ${d.try}`)
  return bits.join(' · ')
}

function StageChip({ stage, trace }: { stage: Stage; trace: Trace }) {
  const ok = trace.attempts.find((a) => a.stage === stage && a.ok)
  if (!ok) return null
  if (ok.provider === 'typed') {
    return (
      <span className="chip">
        <b>STT</b> typed
      </span>
    )
  }
  return (
    <span className="chip" title={`${ok.provider}${ok.model ? ` / ${ok.model}` : ''}`}>
      <b>{STAGE_TAG[stage]}</b> {ok.provider} · {ok.ms} ms
    </span>
  )
}

function TurnView({
  turn,
  playing,
  onPlay,
}: {
  turn: TurnItem
  playing: boolean
  onPlay: (turn: TurnItem) => void
}) {
  const [open, setOpen] = useState(false)
  const trace = turn.trace
  const failures = trace ? trace.attempts.filter((a) => !a.ok).length : 0
  const cost = trace?.cost_usd ?? 0

  return (
    <article className="turn">
      <div className="utt">
        <span className="who">you</span>
        <p className="utt-text" data-role="user">
          {turn.transcript}
        </p>
      </div>

      {turn.error ? (
        <div className="utt">
          <span className="who" data-role="agent">
            agent
          </span>
          <p className="utt-text" data-role="error">
            {turn.error}
          </p>
        </div>
      ) : (
        <div className="utt">
          <span className="who" data-role="agent">
            agent
          </span>
          <p className="utt-text">{turn.reply}</p>
        </div>
      )}

      <div className="turn-meta">
        {turn.audioUrl && (
          <button
            type="button"
            className="replay"
            data-playing={playing}
            onClick={() => onPlay(turn)}
            aria-label={playing ? 'Stop replay' : 'Replay reply audio'}
            title={playing ? 'Stop' : 'Replay reply'}
          >
            {playing ? <StopIcon size={11} /> : <PlayIcon size={11} />}
          </button>
        )}
        {trace && STAGE_ORDER.map((stage) => <StageChip key={stage} stage={stage} trace={trace} />)}
        {turn.mode === 'voice' && typeof turn.durationMs === 'number' && turn.durationMs > 0 && (
          <span className="chip">
            <b>spoken</b> {(turn.durationMs / 1000).toFixed(1)} s
          </span>
        )}
        {failures > 0 && (
          <span className="chip" data-warn="true">
            {turn.error
              ? `${failures} failed attempt${failures > 1 ? 's' : ''}`
              : `${failures} fallback${failures > 1 ? 's' : ''} taken`}
          </span>
        )}
        {cost > 0 && (
          <span className="chip">
            <b>cost</b> ${cost.toFixed(5)}
          </span>
        )}
        {turn.overBudget && (
          <span className="chip" data-fail="true">
            over budget
          </span>
        )}
        {trace && (
          <button
            type="button"
            className="chip chip-btn"
            aria-expanded={open}
            onClick={() => setOpen((value) => !value)}
          >
            {open ? 'hide trace' : 'trace'}
          </button>
        )}
      </div>

      {open && trace && (
        <div className="attempts">
          {trace.attempts.map((attempt, index) => (
            <div className="attempt" key={index} data-bad={!attempt.ok}>
              <span className="st">{STAGE_TAG[attempt.stage] ?? attempt.stage}</span>
              <span className="prov">{attempt.provider}</span>
              <span className="note">{noteFor(attempt) || (attempt.ok ? 'ok' : 'failed')}</span>
              <span className="ms">{attempt.ok ? `${attempt.ms} ms` : '—'}</span>
            </div>
          ))}
          {trace.warnings.map((warning) => (
            <div className="attempt-warn" key={warning}>
              {warning}
            </div>
          ))}
        </div>
      )}
    </article>
  )
}

export function Transcript({
  turns,
  playingId,
  onPlay,
  ttsLabel,
  hasKeys,
}: {
  turns: TurnItem[]
  playingId: string | null
  onPlay: (turn: TurnItem) => void
  ttsLabel: string
  hasKeys: boolean
}) {
  const bodyRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    const el = bodyRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [turns.length])

  return (
    <section className="panel transcript" aria-label="Conversation">
      <header className="transcript-head">
        <span className="transcript-title">Conversation</span>
        <span className="micro">
          {turns.length === 0 ? 'no turns yet' : `${turns.length} turn${turns.length === 1 ? '' : 's'}`}
        </span>
      </header>
      <div className="transcript-body" ref={bodyRef} aria-live="polite">
        {turns.length === 0 ? (
          <div className="empty">
            <strong>Nothing on the line yet.</strong>
            <p>
              Hold the amber key and ask something, or switch to text. The reply plays through{' '}
              <code>{ttsLabel}</code>, and every stage records what it actually used under the turn.
            </p>
            {!hasKeys && (
              <p>
                No provider keys yet: browser speech, the mock model and <code>edge</code> voices still
                close the loop. Add a key to <code>voice-agent/.env</code> and pick that provider in the
                rail above.
              </p>
            )}
          </div>
        ) : (
          turns.map((turn) => (
            <TurnView key={turn.id} turn={turn} playing={playingId === turn.id} onPlay={onPlay} />
          ))
        )}
      </div>
    </section>
  )
}
