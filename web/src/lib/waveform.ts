export type WaveMode = 'idle' | 'listening' | 'active'

export interface Waveform {
  setMode(mode: WaveMode): void
  setAnalyser(analyser: AnalyserNode | null): void
  destroy(): void
}

const BARS = 64
const AMBER = '240,164,60'
const STEEL = '124,132,142'

export function createWaveform(canvas: HTMLCanvasElement): Waveform {
  const ctx = canvas.getContext('2d')
  if (!ctx) {
    return { setMode() {}, setAnalyser() {}, destroy() {} }
  }
  const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
  let mode: WaveMode = 'idle'
  let analyser: AnalyserNode | null = null
  let data: Uint8Array<ArrayBuffer> | null = null
  let frameId = 0
  let clock = 0
  const bars = new Float32Array(BARS)

  const resize = () => {
    const dpr = Math.min(2, window.devicePixelRatio || 1)
    const rect = canvas.getBoundingClientRect()
    canvas.width = Math.max(1, Math.floor(rect.width * dpr))
    canvas.height = Math.max(1, Math.floor(rect.height * dpr))
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  }
  const observer = new ResizeObserver(resize)
  observer.observe(canvas)
  resize()

  const sample = (dt: number) => {
    clock += dt
    if (mode === 'idle') {
      for (let i = 0; i < BARS; i++) {
        const target = reduceMotion ? 0.07 : 0.07 + 0.06 * Math.sin(clock * 1.3 + i * 0.34)
        bars[i] += (target - bars[i]) * 0.18
      }
      return
    }
    if (mode === 'listening' && analyser && data) {
      analyser.getByteFrequencyData(data)
      // Speech energy sits in the low bins, so sample log-spaced bins from the
      // bottom of the spectrum and mirror them out from the centre.
      const half = BARS / 2
      const span = Math.max(1, Math.floor(data.length * 0.5))
      for (let i = 0; i < half; i++) {
        const bin = Math.min(data.length - 1, Math.floor(Math.pow(i / half, 1.7) * span))
        const energy = Math.min(1, Math.pow((data[bin] ?? 0) / 220, 1.25))
        const target = 0.05 + energy * 0.95
        bars[half - 1 - i] += (target - bars[half - 1 - i]) * 0.35
        bars[half + i] += (target - bars[half + i]) * 0.35
      }
      return
    }
    // Synthetic: browser-speech listening, thinking, or speaking.
    for (let i = 0; i < BARS; i++) {
      const x = i / (BARS - 1)
      const envelope = reduceMotion ? 0.32 : 0.3 + 0.7 * Math.sin(Math.PI * x)
      const wobble =
        reduceMotion
          ? 0.32
          : 0.5 + 0.5 * Math.sin(clock * 3.4 + i * 0.52) * Math.sin(clock * 1.9 + i * 0.21)
      bars[i] += ((0.1 + 0.9 * wobble * wobble) * envelope - bars[i]) * 0.16
    }
  }

  let last = performance.now()
  const draw = (now: number) => {
    const dt = Math.min(0.05, (now - last) / 1000)
    last = now
    sample(dt)

    const width = canvas.clientWidth
    const height = canvas.clientHeight
    ctx.clearRect(0, 0, width, height)
    const gap = 2
    const barWidth = Math.max(2, (width - gap * (BARS - 1)) / BARS)
    const mid = height / 2
    const active = mode !== 'idle'
    const rgb = active ? AMBER : STEEL

    for (let i = 0; i < BARS; i++) {
      const value = Math.max(0, Math.min(1, bars[i]))
      const barHeight = Math.max(active ? 3 : 2, value * (height - 6))
      ctx.fillStyle = `rgba(${rgb},${active ? 0.32 + value * 0.68 : 0.28 + value * 0.5})`
      ctx.beginPath()
      ctx.roundRect(i * (barWidth + gap), mid - barHeight / 2, barWidth, barHeight, Math.min(barWidth / 2, 1.5))
      ctx.fill()
    }
    frameId = requestAnimationFrame(draw)
  }
  frameId = requestAnimationFrame(draw)

  return {
    setMode(next) {
      mode = next
    },
    setAnalyser(next) {
      analyser = next
      data = next ? new Uint8Array(next.frequencyBinCount) : null
    },
    destroy() {
      cancelAnimationFrame(frameId)
      observer.disconnect()
    },
  }
}
