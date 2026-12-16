export interface AudioCapture {
  blob: Blob
  mime: string
  durationMs: number
}

export interface CaptureOptions {
  noiseCancellation?: boolean
  echoCancellation?: boolean
}

/** What the browser actually applied — null when the track does not report it. */
export interface AppliedCapture {
  noiseCancellation: boolean | null
  echoCancellation: boolean | null
}

export interface Recording {
  stream: MediaStream
  applied: AppliedCapture
  stop(): Promise<AudioCapture>
  cancel(): void
}

export function pickRecorderMime(): string {
  if (typeof MediaRecorder === 'undefined') return ''
  for (const type of ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus']) {
    if (MediaRecorder.isTypeSupported(type)) return type
  }
  return ''
}

export function filenameForMime(mime: string): string {
  if (mime.includes('mp4')) return 'turn.m4a'
  if (mime.includes('ogg')) return 'turn.ogg'
  return 'turn.webm'
}

export async function startRecording(options: CaptureOptions = {}): Promise<Recording> {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error('This browser cannot capture a microphone.')
  }
  const noiseCancellation = options.noiseCancellation ?? true
  const echoCancellation = options.echoCancellation ?? true
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      echoCancellation,
      noiseSuppression: noiseCancellation,
      channelCount: 1,
    },
  })
  // Plain booleans are "ideal" constraints: a browser may ignore one instead
  // of failing. Read back the track so the studio reports the truth.
  const settings = stream.getAudioTracks()[0]?.getSettings() ?? {}
  const applied: AppliedCapture = {
    noiseCancellation:
      typeof settings.noiseSuppression === 'boolean' ? settings.noiseSuppression : null,
    echoCancellation:
      typeof settings.echoCancellation === 'boolean' ? settings.echoCancellation : null,
  }
  const mime = pickRecorderMime()
  const recorder = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream)
  const chunks: Blob[] = []
  recorder.ondataavailable = (event) => {
    if (event.data.size > 0) chunks.push(event.data)
  }
  const startedAt = performance.now()
  recorder.start(100)

  let result: Promise<AudioCapture> | null = null
  const release = () => stream.getTracks().forEach((track) => track.stop())

  const finish = () => {
    if (!result) {
      result = new Promise<AudioCapture>((resolve) => {
        recorder.onstop = () => {
          const type = recorder.mimeType || mime || 'audio/webm'
          release()
          resolve({
            blob: new Blob(chunks, { type }),
            mime: type,
            durationMs: Math.round(performance.now() - startedAt),
          })
        }
      })
    }
    return result
  }

  return {
    stream,
    applied,
    stop() {
      const pending = finish()
      if (recorder.state !== 'inactive') recorder.stop()
      return pending
    },
    cancel() {
      try {
        if (recorder.state !== 'inactive') recorder.stop()
      } catch {
        /* already stopped */
      }
      release()
    },
  }
}

// ── Web Speech (client-side STT, Chrome/Safari) ───────────────────────────
type SpeechRecognitionLike = {
  lang: string
  continuous: boolean
  interimResults: boolean
  maxAlternatives: number
  start(): void
  stop(): void
  abort(): void
  onstart: (() => void) | null
  onresult: ((event: SpeechResultEvent) => void) | null
  onerror: ((event: { error?: string }) => void) | null
  onend: (() => void) | null
}

type SpeechResultEvent = {
  resultIndex: number
  results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }>
}

type SpeechCtor = new () => SpeechRecognitionLike

export interface SpeechSession {
  stop(): Promise<string>
  cancel(): void
}

const SPEECH_ERRORS: Record<string, string> = {
  'not-allowed': 'Microphone access was blocked by the browser.',
  'service-not-allowed': 'Speech recognition is disabled here.',
  'audio-capture': 'No microphone was found.',
  network: "The browser's speech service is unreachable.",
  'language-not-supported': 'This language is not supported by browser speech.',
  'no-speech': 'Nothing was heard.',
}

export function speechAvailable(): boolean {
  const w = window as unknown as { SpeechRecognition?: SpeechCtor; webkitSpeechRecognition?: SpeechCtor }
  return Boolean(w.SpeechRecognition || w.webkitSpeechRecognition)
}

export function languageToLocale(language: string): string {
  if (!language || language === 'auto') return navigator.language || 'en-US'
  const map: Record<string, string> = {
    en: 'en-US',
    hi: 'hi-IN',
    es: 'es-ES',
    fr: 'fr-FR',
    de: 'de-DE',
    ja: 'ja-JP',
    zh: 'zh-CN',
    pt: 'pt-BR',
  }
  return map[language] ?? language
}

export function startSpeech(language: string, onPartial: (text: string) => void): Promise<SpeechSession> {
  return new Promise((resolve, reject) => {
    const w = window as unknown as { SpeechRecognition?: SpeechCtor; webkitSpeechRecognition?: SpeechCtor }
    const Ctor = w.SpeechRecognition || w.webkitSpeechRecognition
    if (!Ctor) {
      reject(new Error('This browser has no speech recognition. Use text mode or a server STT.'))
      return
    }
    const recognition = new Ctor()
    recognition.lang = languageToLocale(language)
    recognition.continuous = true
    recognition.interimResults = true
    recognition.maxAlternatives = 1

    let finalText = ''
    let interim = ''
    let started = false
    let settled = false
    let waiter: ((text: string) => void) | null = null

    const combined = () => `${finalText} ${interim}`.replace(/\s+/g, ' ').trim()
    const settle = () => {
      if (settled) return
      settled = true
      waiter?.(combined())
    }

    recognition.onresult = (event) => {
      interim = ''
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i]
        const text = result[0]?.transcript ?? ''
        if (result.isFinal) finalText += ` ${text}`
        else interim += ` ${text}`
      }
      onPartial(combined())
    }
    recognition.onerror = (event) => {
      const code = event?.error ?? 'unknown'
      if (!started) {
        reject(new Error(SPEECH_ERRORS[code] ?? `Speech recognition failed (${code}).`))
      } else {
        try {
          recognition.stop()
        } catch {
          settle()
        }
      }
    }
    recognition.onend = () => {
      if (started) settle()
      else reject(new Error(SPEECH_ERRORS['no-speech'] ?? 'Speech recognition did not start.'))
    }
    recognition.onstart = () => {
      started = true
      resolve({
        stop: () =>
          new Promise<string>((res) => {
            waiter = res
            if (settled) {
              res(combined())
              return
            }
            try {
              recognition.stop()
            } catch {
              settle()
            }
            window.setTimeout(settle, 700)
          }),
        cancel: () => {
          settled = true
          try {
            recognition.abort()
          } catch {
            /* noop */
          }
        },
      })
    }
    try {
      recognition.start()
    } catch (error) {
      reject(error instanceof Error ? error : new Error('Could not start speech recognition.'))
    }
  })
}
