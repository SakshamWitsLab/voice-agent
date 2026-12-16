import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Deck } from './components/Deck'
import { EnvTray } from './components/EnvTray'
import { Rack } from './components/Rack'
import { SelftestModal } from './components/SelftestModal'
import { SignalRail, type StageUsage } from './components/SignalRail'
import { Transcript, type TurnItem } from './components/Transcript'
import { DownloadIcon, PulseIcon } from './components/icons'
import {
  ApiError,
  api,
  type Catalog,
  type Config,
  type ConfigState,
  type SelftestResult,
  type Stage,
  type TurnResponse,
  type VoiceEntry,
} from './lib/api'

type TurnInput =
  | { kind: 'text'; text: string }
  | { kind: 'audio'; blob: Blob; filename: string; durationMs: number }

function newSessionId(): string {
  try {
    return crypto.randomUUID().replace(/-/g, '').slice(0, 8)
  } catch {
    return Math.random().toString(36).slice(2, 10)
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : 'Something went wrong.'
}

const PREVIEW_LINE = 'Hi — this is how I sound with the current voice settings.'

export default function App() {
  const [catalog, setCatalog] = useState<Catalog | null>(null)
  const [server, setServer] = useState<ConfigState | null>(null)
  const [draft, setDraft] = useState<Config | null>(null)
  const [bootError, setBootError] = useState<string | null>(null)
  const [booted, setBooted] = useState(false)

  const [dirty, setDirty] = useState(false)
  const [savedAt, setSavedAt] = useState<number | null>(null)
  const [applyError, setApplyError] = useState<string | null>(null)

  const [turns, setTurns] = useState<TurnItem[]>([])
  const [busy, setBusy] = useState(false)
  const [activeStage, setActiveStage] = useState<Stage | null>(null)
  const [deckError, setDeckError] = useState<string | null>(null)
  const [playingId, setPlayingId] = useState<string | null>(null)
  const [sessionId, setSessionId] = useState<string>(newSessionId)

  const [voices, setVoices] = useState<Record<string, VoiceEntry[]>>({})

  const [selftestOpen, setSelftestOpen] = useState(false)
  const [selftestLoading, setSelftestLoading] = useState(false)
  const [selftestResult, setSelftestResult] = useState<SelftestResult | null>(null)
  const [selftestError, setSelftestError] = useState<string | null>(null)

  const [trayOpen, setTrayOpen] = useState(false)
  const [previewing, setPreviewing] = useState(false)
  const [previewMs, setPreviewMs] = useState<number | null>(null)
  const [previewError, setPreviewError] = useState<string | null>(null)

  const audioRef = useRef<HTMLAudioElement | null>(null)
  const previewAudioRef = useRef<HTMLAudioElement | null>(null)
  const busyRef = useRef(false)
  const stageTimersRef = useRef<number[]>([])

  // ── boot ──────────────────────────────────────────────────────────────
  useEffect(() => {
    let cancelled = false
    Promise.all([api.catalog(), api.config()])
      .then(([cat, state]) => {
        if (cancelled) return
        setCatalog(cat)
        setServer(state)
        setDraft(state.config)
        setBooted(true)
      })
      .catch((error: unknown) => {
        if (!cancelled) setBootError(messageOf(error))
      })
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    return () => {
      audioRef.current?.pause()
      previewAudioRef.current?.pause()
      stageTimersRef.current.forEach((timer) => window.clearTimeout(timer))
    }
  }, [])

  // ── hot-apply: every edit is pushed to the service after a short pause ─
  useEffect(() => {
    if (!draft || !server) return
    if (JSON.stringify(draft) === JSON.stringify(server.config)) return
    setDirty(true)
    const handle = window.setTimeout(() => {
      api
        .putConfig(draft)
        .then((next) => {
          setServer(next)
          setDirty(false)
          setSavedAt(Date.now())
          setApplyError(null)
        })
        .catch((error: unknown) => {
          setDirty(false)
          setApplyError(messageOf(error))
        })
    }, 320)
    return () => window.clearTimeout(handle)
  }, [draft, server])

  // ── live voice list for keyed vendors (ElevenLabs, Cartesia, Deepgram) ─
  const ttsProvider = draft?.tts.provider
  useEffect(() => {
    if (!catalog || !ttsProvider) return
    const provider = catalog.stages.tts.find((p) => p.id === ttsProvider)
    if (!provider || !provider.key_env || !provider.key_present || voices[ttsProvider]) return
    let cancelled = false
    api
      .voices(ttsProvider)
      .then((list) => {
        if (!cancelled && list.length) setVoices((prev) => ({ ...prev, [ttsProvider]: list }))
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [catalog, ttsProvider, voices])

  // ── config editing ────────────────────────────────────────────────────
  const update = useCallback((section: keyof Config, patch: Record<string, unknown>) => {
    setDraft((prev) => {
      if (!prev) return prev
      return { ...prev, [section]: { ...prev[section], ...patch } } as Config
    })
  }, [])

  const flushConfig = useCallback(async () => {
    if (!draft || !server) return
    if (JSON.stringify(draft) === JSON.stringify(server.config)) return
    const next = await api.putConfig(draft)
    setServer(next)
    setDirty(false)
    setSavedAt(Date.now())
  }, [draft, server])

  const resetConfig = useCallback(async () => {
    try {
      const next = await api.resetConfig()
      setServer(next)
      setDraft(next.config)
      setSavedAt(Date.now())
      setApplyError(null)
    } catch (error) {
      setApplyError(messageOf(error))
    }
  }, [])

  // ── audio playback ────────────────────────────────────────────────────
  const startReplyAudio = useCallback((url: string, turnId: string) => {
    audioRef.current?.pause()
    const audio = new Audio(url)
    audioRef.current = audio
    setPlayingId(turnId)
    const done = () => {
      if (audioRef.current === audio) {
        audioRef.current = null
        setPlayingId(null)
      }
    }
    audio.onended = done
    audio.onerror = done
    audio.play().catch(done)
  }, [])

  const onPlayTurn = useCallback(
    (turn: TurnItem) => {
      if (!turn.audioUrl) return
      if (playingId === turn.id) {
        audioRef.current?.pause()
        audioRef.current = null
        setPlayingId(null)
        return
      }
      startReplyAudio(turn.audioUrl, turn.id)
    },
    [playingId, startReplyAudio],
  )

  // ── stage animation while a turn is in flight (cosmetic) ──────────────
  const clearStageTimers = useCallback(() => {
    stageTimersRef.current.forEach((timer) => window.clearTimeout(timer))
    stageTimersRef.current = []
  }, [])

  const animateStages = useCallback(
    (stages: Stage[]) => {
      clearStageTimers()
      stageTimersRef.current = stages.map((stage, index) =>
        window.setTimeout(() => setActiveStage(stage), index * 450),
      )
    },
    [clearStageTimers],
  )

  // ── the turn ──────────────────────────────────────────────────────────
  const runTurn = useCallback(
    async (input: TurnInput) => {
      if (busyRef.current) return
      busyRef.current = true
      setBusy(true)
      setDeckError(null)
      animateStages(input.kind === 'audio' ? ['stt', 'llm', 'tts'] : ['llm', 'tts'])

      try {
        await flushConfig().catch(() => undefined)
        const response: TurnResponse =
          input.kind === 'text'
            ? await api.turnText(input.text, sessionId)
            : await api.turnAudio(input.blob, input.filename, sessionId, input.durationMs)
        const item: TurnItem = {
          id: response.turn_id,
          transcript: response.transcript,
          reply: response.reply,
          audioUrl: response.audio_url,
          trace: response.trace,
          mode: input.kind === 'text' ? 'text' : 'voice',
          durationMs: input.kind === 'audio' ? input.durationMs : undefined,
          overBudget: response.over_budget,
        }
        setTurns((prev) => [...prev, item])
        if (response.audio_url) startReplyAudio(response.audio_url, response.turn_id)
      } catch (error) {
        const apiError = error instanceof ApiError ? error : null
        const item: TurnItem = {
          id: `err-${Date.now()}`,
          transcript:
            input.kind === 'text'
              ? input.text
              : `voice note · ${(input.durationMs / 1000).toFixed(1)} s`,
          reply: '',
          audioUrl: null,
          trace: apiError?.trace ?? null,
          error: apiError?.stage
            ? `${apiError.stage.toUpperCase()} — ${apiError.message}`
            : messageOf(error),
          mode: input.kind === 'text' ? 'text' : 'voice',
        }
        setTurns((prev) => [...prev, item])
      } finally {
        clearStageTimers()
        setActiveStage(null)
        setBusy(false)
        busyRef.current = false
      }
    },
    [animateStages, clearStageTimers, flushConfig, sessionId, startReplyAudio],
  )

  const sendText = useCallback(
    (text: string) => {
      void runTurn({ kind: 'text', text })
    },
    [runTurn],
  )

  const sendAudio = useCallback(
    (blob: Blob, filename: string, durationMs: number) => {
      void runTurn({ kind: 'audio', blob, filename, durationMs })
    },
    [runTurn],
  )

  const newSession = useCallback(() => {
    const previous = sessionId
    void api.resetSession(previous).catch(() => undefined)
    audioRef.current?.pause()
    audioRef.current = null
    setPlayingId(null)
    setTurns([])
    setDeckError(null)
    setSessionId(newSessionId())
  }, [sessionId])

  // ── voice preview ─────────────────────────────────────────────────────
  const previewVoice = useCallback(async () => {
    if (!draft) return
    setPreviewing(true)
    setPreviewError(null)
    setPreviewMs(null)
    try {
      await flushConfig().catch(() => undefined)
      const result = await api.previewTTS({
        text: PREVIEW_LINE,
        voice: draft.tts.voice,
        speed: draft.tts.speed,
        pitch: draft.tts.pitch,
        style: draft.tts.style,
      })
      setPreviewMs(result.ms)
      previewAudioRef.current?.pause()
      const audio = new Audio(result.audio_url)
      previewAudioRef.current = audio
      audio.play().catch(() => undefined)
    } catch (error) {
      setPreviewError(messageOf(error))
    } finally {
      setPreviewing(false)
    }
  }, [draft, flushConfig])

  // ── selftest ──────────────────────────────────────────────────────────
  const runSelftest = useCallback(async () => {
    setSelftestLoading(true)
    setSelftestError(null)
    try {
      setSelftestResult(await api.selftest())
    } catch (error) {
      setSelftestError(messageOf(error))
    } finally {
      setSelftestLoading(false)
    }
  }, [])

  const openSelftest = useCallback(() => {
    setSelftestOpen(true)
    void runSelftest()
  }, [runSelftest])

  // ── derived ───────────────────────────────────────────────────────────
  const usage = useMemo(() => {
    const out: Partial<Record<Stage, StageUsage>> = {}
    for (let i = turns.length - 1; i >= 0; i--) {
      const trace = turns[i].trace
      if (!trace || !trace.attempts.some((attempt) => attempt.ok)) continue
      for (const stage of ['stt', 'llm', 'tts'] as Stage[]) {
        const ok = trace.attempts.find((attempt) => attempt.stage === stage && attempt.ok)
        if (ok) out[stage] = { provider: ok.provider, ms: ok.ms, cost: ok.cost_usd }
      }
      break
    }
    return out
  }, [turns])

  const keyValues = useMemo(() => (catalog ? Object.values(catalog.keys) : []), [catalog])
  const keyCount = keyValues.filter(Boolean).length
  const totalKeys = keyValues.length

  const phase: 'idle' | 'thinking' | 'speaking' = busy ? 'thinking' : playingId ? 'speaking' : 'idle'

  if (bootError) {
    return (
      <div className="boot">
        <div className="boot-box" role="alert">
          <strong>The studio cannot reach the voice service.</strong>
          <span>
            {bootError}. Start it from <code>voice-agent/</code> with <code>make dev</code>, or run{' '}
            <code>uvicorn app.main:app --port 8787</code> inside <code>server/</code>.
          </span>
        </div>
      </div>
    )
  }

  if (!booted || !catalog || !server || !draft) {
    return <div className="boot">waking the studio…</div>
  }

  const sttLabel = catalog.stages.stt.find((p) => p.id === draft.stt.provider)?.label ?? draft.stt.provider
  const ttsLabel = catalog.stages.tts.find((p) => p.id === draft.tts.provider)?.label ?? draft.tts.provider

  return (
    <div className="app">
      <header className="top">
        <div className="brand">
          voice<span className="slash">/</span>studio
        </div>
        <span className="brand-sub">STT → LLM → TTS</span>
        <div className="top-spacer" />
        <span className="keycount" data-any={keyCount > 0} title={catalog.keys ? Object.keys(catalog.keys).join(', ') : ''}>
          <i />
          {keyCount}/{totalKeys} keys
        </span>
        <span className="session">
          session <b>{sessionId}</b>
        </span>
        <button type="button" className="btn btn-sm btn-ghost" onClick={newSession} title="Clear the conversation and start fresh">
          New session
        </button>
        <button type="button" className="btn btn-sm" onClick={openSelftest}>
          <PulseIcon size={13} />
          Selftest
        </button>
        <button type="button" className="btn btn-sm btn-amber" onClick={() => setTrayOpen((value) => !value)}>
          <DownloadIcon size={13} />
          Export env
        </button>
      </header>

      <SignalRail
        catalog={catalog}
        config={draft}
        activeStage={activeStage}
        usage={usage}
        voices={voices}
        onUpdate={update}
      />

      <main className="work">
        <div className="main-col">
          <Deck
            busy={busy}
            phase={phase}
            sttProvider={draft.stt.provider}
            sttLabel={sttLabel}
            language={draft.stt.language}
            noiseCancellation={draft.stt.noise_cancellation}
            echoCancellation={draft.stt.echo_cancellation}
            error={deckError}
            onSendText={sendText}
            onSendAudio={sendAudio}
          />
          <Transcript
            turns={turns}
            playingId={playingId}
            onPlay={onPlayTurn}
            ttsLabel={ttsLabel}
            hasKeys={keyCount > 0}
          />
        </div>

        <Rack
          config={draft}
          catalog={catalog}
          voices={voices[draft.tts.provider] ?? []}
          warnings={server.warnings}
          dirty={dirty}
          savedAt={savedAt}
          previewing={previewing}
          previewMs={previewMs}
          previewError={previewError}
          onUpdate={update}
          onReset={resetConfig}
          onPreview={previewVoice}
        />
      </main>

      <EnvTray
        open={trayOpen}
        onToggle={() => setTrayOpen((value) => !value)}
        env={server.env}
        envText={server.env_text}
        warningCount={server.warnings.length}
      />

      <SelftestModal
        open={selftestOpen}
        loading={selftestLoading}
        result={selftestResult}
        error={selftestError}
        onClose={() => setSelftestOpen(false)}
        onRun={runSelftest}
      />

      {applyError && (
        <div className="toast" role="alert">
          Config not applied: {applyError}
        </div>
      )}
    </div>
  )
}
