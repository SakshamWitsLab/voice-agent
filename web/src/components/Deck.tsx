import { useCallback, useEffect, useRef, useState } from 'react'
import {
  filenameForMime,
  speechAvailable,
  startRecording,
  startSpeech,
  type AppliedCapture,
  type Recording,
  type SpeechSession,
} from '../lib/recorder'
import { createWaveform, type WaveMode, type Waveform } from '../lib/waveform'
import { MicIcon, SendIcon } from './icons'

type Capture =
  | { kind: 'recorder'; rec: Recording }
  | { kind: 'speech'; speech: SpeechSession }

interface DeckProps {
  busy: boolean
  phase: 'idle' | 'thinking' | 'speaking'
  sttProvider: string
  sttLabel: string
  language: string
  noiseCancellation: boolean
  echoCancellation: boolean
  error: string | null
  onSendText: (text: string) => void
  onSendAudio: (blob: Blob, filename: string, durationMs: number) => void
}

const MODE_KEY = 'voice-studio.mode'

function appliedWord(value: boolean | null): string {
  return value === null ? 'n/a' : value ? 'on' : 'off'
}

export function Deck({
  busy,
  phase,
  sttProvider,
  sttLabel,
  language,
  noiseCancellation,
  echoCancellation,
  error,
  onSendText,
  onSendAudio,
}: DeckProps) {
  const [mode, setMode] = useState<'voice' | 'text'>(() => (localStorage.getItem(MODE_KEY) === 'text' ? 'text' : 'voice'))
  const [recording, setRecording] = useState(false)
  const [captureKind, setCaptureKind] = useState<'recorder' | 'speech' | null>(null)
  const [micApplied, setMicApplied] = useState<AppliedCapture | null>(null)
  const [partial, setPartial] = useState('')
  const [text, setText] = useState('')
  const [notice, setNotice] = useState<string | null>(null)

  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const waveformRef = useRef<Waveform | null>(null)
  const heldRef = useRef(false)
  const recordingRef = useRef(false)
  const captureRef = useRef<Capture | null>(null)
  const audioCtxRef = useRef<AudioContext | null>(null)
  const speechBrokenRef = useRef(false)

  const browserSpeech = sttProvider === 'browser' && speechAvailable()

  useEffect(() => {
    localStorage.setItem(MODE_KEY, mode)
  }, [mode])

  useEffect(() => {
    if (!canvasRef.current) return
    const wave = createWaveform(canvasRef.current)
    waveformRef.current = wave
    return () => {
      wave.destroy()
      waveformRef.current = null
    }
  }, [])

  useEffect(() => {
    const wave = waveformRef.current
    if (!wave) return
    let next: WaveMode = 'idle'
    if (recording) next = captureKind === 'recorder' ? 'listening' : 'active'
    else if (phase !== 'idle') next = 'active'
    wave.setMode(next)
  }, [recording, captureKind, phase])

  const releaseAudio = useCallback(() => {
    waveformRef.current?.setAnalyser(null)
    const ctx = audioCtxRef.current
    audioCtxRef.current = null
    if (ctx) void ctx.close().catch(() => undefined)
  }, [])

  useEffect(() => {
    return () => {
      const capture = captureRef.current
      if (capture?.kind === 'recorder') capture.rec.cancel()
      else if (capture?.kind === 'speech') capture.speech.cancel()
      releaseAudio()
    }
  }, [releaseAudio])

  const beginCapture = useCallback(async () => {
    if (busy || recordingRef.current) return
    heldRef.current = true
    setNotice(null)
    setPartial('')
    setMicApplied(null)
    recordingRef.current = true
    setRecording(true)

    const useBrowserSpeech = sttProvider === 'browser' && speechAvailable() && !speechBrokenRef.current
    if (useBrowserSpeech) {
      setCaptureKind('speech')
      try {
        const session = await startSpeech(language, (transcript) => setPartial(transcript))
        if (!heldRef.current) {
          session.cancel()
          return
        }
        captureRef.current = { kind: 'speech', speech: session }
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Speech recognition failed.'
        speechBrokenRef.current = true
        recordingRef.current = false
        heldRef.current = false
        setRecording(false)
        setCaptureKind(null)
        setNotice(`${message} Hold again to record for server STT instead.`)
      }
      return
    }

    setCaptureKind('recorder')
    try {
      const rec = await startRecording({ noiseCancellation, echoCancellation })
      if (!heldRef.current) {
        rec.cancel()
        recordingRef.current = false
        setRecording(false)
        setCaptureKind(null)
        return
      }
      captureRef.current = { kind: 'recorder', rec }
      setMicApplied(rec.applied)
      const AudioCtor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
      if (AudioCtor) {
        const ctx = new AudioCtor()
        const analyser = ctx.createAnalyser()
        analyser.fftSize = 512
        analyser.smoothingTimeConstant = 0.72
        ctx.createMediaStreamSource(rec.stream).connect(analyser)
        audioCtxRef.current = ctx
        waveformRef.current?.setAnalyser(analyser)
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Could not open the microphone.'
      recordingRef.current = false
      heldRef.current = false
      setRecording(false)
      setCaptureKind(null)
      setNotice(`${message} Check microphone permission, or switch to text.`)
    }
  }, [busy, echoCancellation, language, noiseCancellation, sttProvider])

  const endCapture = useCallback(async () => {
    heldRef.current = false
    if (!recordingRef.current) return
    recordingRef.current = false
    setRecording(false)
    const capture = captureRef.current
    captureRef.current = null
    releaseAudio()
    setCaptureKind(null)
    setMicApplied(null)
    if (!capture) return

    if (capture.kind === 'speech') {
      const transcript = await capture.speech.stop()
      setPartial('')
      if (transcript) onSendText(transcript)
      else setNotice('Nothing was caught. Hold the key and speak a little longer.')
      return
    }

    try {
      const { blob, mime, durationMs } = await capture.rec.stop()
      if (durationMs < 300 || blob.size < 512) {
        setNotice('Too short — hold the key while you speak.')
        return
      }
      onSendAudio(blob, filenameForMime(mime), durationMs)
    } catch {
      setNotice('The recording could not be read. Try again.')
    }
  }, [onSendAudio, onSendText, releaseAudio])

  const tapKey = () => {
    if (mode !== 'voice' || busy) return
    void beginCapture()
  }
  const liftKey = () => {
    if (mode !== 'voice') return
    void endCapture()
  }

  const submitText = (event: React.FormEvent) => {
    event.preventDefault()
    const value = text.trim()
    if (!value || busy) return
    onSendText(value)
    setText('')
  }

  const shownError = notice ?? error
  // While recording, report what the track actually applied; otherwise show
  // the configured capture settings.
  const micText =
    recording && micApplied
      ? `NS ${appliedWord(micApplied.noiseCancellation)} · AEC ${appliedWord(micApplied.echoCancellation)}`
      : `NS ${noiseCancellation ? 'on' : 'off'} · AEC ${echoCancellation ? 'on' : 'off'}`
  const label = recording
    ? 'Listening — release to send'
    : busy
      ? phase === 'speaking'
        ? 'Speaking…'
        : 'Thinking…'
      : 'Hold to talk'

  return (
    <section className="panel deck" aria-label="Voice deck">
      <div className="deck-top">
        <div className="mode-switch" role="group" aria-label="Input mode">
          <button type="button" aria-pressed={mode === 'voice'} onClick={() => setMode('voice')}>
            Voice
          </button>
          <button type="button" aria-pressed={mode === 'text'} onClick={() => setMode('text')}>
            Text
          </button>
        </div>
        <span className="deck-hint">
          {mode === 'text'
            ? 'typed turns skip speech to text'
            : browserSpeech
              ? 'listening in the tab · Web Speech · browser-managed mic'
              : `records in the tab → ${sttLabel} · ${micText}`}
        </span>
      </div>

      <canvas ref={canvasRef} className="wave" aria-hidden="true" />

      {mode === 'voice' ? (
        <div className="talk-row">
          <button
            type="button"
            className="talk-btn"
            data-recording={recording}
            disabled={busy && !recording}
            aria-pressed={recording}
            onPointerDown={(event) => {
              event.preventDefault()
              try {
                event.currentTarget.setPointerCapture(event.pointerId)
              } catch {
                /* pointer capture is a nicety */
              }
              tapKey()
            }}
            onPointerUp={liftKey}
            onPointerCancel={liftKey}
            onContextMenu={(event) => event.preventDefault()}
            onKeyDown={(event) => {
              if ((event.key === ' ' || event.key === 'Enter') && !event.repeat) {
                event.preventDefault()
                tapKey()
              }
            }}
            onKeyUp={(event) => {
              if (event.key === ' ' || event.key === 'Enter') {
                event.preventDefault()
                liftKey()
              }
            }}
          >
            <MicIcon size={19} />
            {label}
            <span className="key-hint" aria-hidden="true">
              hold space
            </span>
          </button>
          <div className="talk-aux" aria-live="polite">
            <span className="who-line">{recording ? 'hearing you' : 'heard'}</span>
            <span className="heard">
              {recording
                ? partial || (captureKind === 'recorder' ? '…' : '…')
                : browserSpeech
                  ? 'Your words appear here, then go to the LLM.'
                  : `Audio is sent to ${sttLabel} when you let go.`}
            </span>
          </div>
        </div>
      ) : (
        <form className="text-row" onSubmit={submitText}>
          <input
            className="text-input"
            type="text"
            value={text}
            placeholder="Type what you would say out loud…"
            aria-label="Message"
            maxLength={2000}
            onChange={(event) => setText(event.target.value)}
          />
          <button type="submit" className="btn btn-amber" disabled={busy || !text.trim()}>
            <SendIcon size={15} />
            Send
          </button>
        </form>
      )}

      {shownError && (
        <div className="deck-error" role="alert">
          {shownError}
        </div>
      )}
    </section>
  )
}
