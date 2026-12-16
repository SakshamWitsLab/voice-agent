import { useEffect, useState } from 'react'
import { api } from '../lib/api'
import { CheckIcon, ChevronUpIcon, CopyIcon, DownloadIcon } from './icons'

type Fmt = 'env' | 'compose' | 'python' | 'typescript' | 'curl'

const TABS: Array<{ id: Fmt; label: string; file: string }> = [
  { id: 'env', label: '.env', file: '.env' },
  { id: 'compose', label: 'docker-compose', file: 'docker-compose.yml' },
  { id: 'python', label: 'Python', file: 'voice_client.py' },
  { id: 'typescript', label: 'TypeScript', file: 'voiceClient.ts' },
  { id: 'curl', label: 'curl', file: 'voice.sh' },
]

async function copyToClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    try {
      const area = document.createElement('textarea')
      area.value = text
      area.style.position = 'fixed'
      area.style.opacity = '0'
      document.body.appendChild(area)
      area.select()
      const ok = document.execCommand('copy')
      document.body.removeChild(area)
      return ok
    } catch {
      return false
    }
  }
}

export function EnvTray({
  open,
  onToggle,
  env,
  envText,
  warningCount,
}: {
  open: boolean
  onToggle: () => void
  env: Record<string, string>
  envText: string
  warningCount: number
}) {
  const [fmt, setFmt] = useState<Fmt>('env')
  const [bodies, setBodies] = useState<Partial<Record<Fmt, string>>>({})
  const [loading, setLoading] = useState(false)
  const [copied, setCopied] = useState(false)

  const tab = TABS.find((t) => t.id === fmt) ?? TABS[0]
  const body = fmt === 'env' ? envText : (bodies[fmt] ?? '')

  useEffect(() => {
    if (!open || fmt === 'env') return
    let cancelled = false
    setLoading(true)
    api
      .exportText(fmt)
      .then((text) => {
        if (!cancelled) setBodies((prev) => ({ ...prev, [fmt]: text }))
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          const message = error instanceof Error ? error.message : 'unknown error'
          setBodies((prev) => ({ ...prev, [fmt]: `# export failed: ${message}\n` }))
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
    // envText is the dependency that means "the config changed, refetch"
  }, [open, fmt, envText])

  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onToggle()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onToggle])

  const copy = async () => {
    if (await copyToClipboard(body)) {
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1400)
    }
  }

  const settingsCount = Object.keys(env).length

  return (
    <section className="tray" data-open={open} aria-label="Environment export">
      {open && (
        <div className="tray-body">
          <div className="tray-toolbar">
            <div className="tray-tabs" role="tablist" aria-label="Export format">
              {TABS.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  role="tab"
                  className="tab"
                  aria-selected={fmt === t.id}
                  onClick={() => setFmt(t.id)}
                >
                  {t.label}
                </button>
              ))}
            </div>
            <span className="tray-meta">
              {tab.file}
              {loading ? ' · loading…' : ''}
            </span>
            <button type="button" className="btn btn-sm" onClick={copy} disabled={!body}>
              {copied ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
              {copied ? 'Copied' : 'Copy'}
            </button>
            <a className="btn btn-sm" href={`/api/export?format=${fmt}`} download>
              <DownloadIcon size={13} />
              Download
            </a>
          </div>
          <pre className="code" tabIndex={0} aria-label={`${tab.label} export`}>
            {body || (loading ? 'Generating…' : '')}
          </pre>
        </div>
      )}

      <div className="tray-bar">
        <button type="button" className="tray-toggle" aria-expanded={open} onClick={onToggle}>
          <ChevronUpIcon size={14} />
          Export env
        </button>
        <span className="tray-preview">
          <b>STT</b> {env.VOICE_STT_PROVIDER} &nbsp;·&nbsp; <b>LLM</b> {env.VOICE_LLM_PROVIDER} &nbsp;·&nbsp;{' '}
          <b>TTS</b> {env.VOICE_TTS_PROVIDER} &nbsp;·&nbsp; {settingsCount} settings
          {warningCount > 0 ? ` · ${warningCount} warning${warningCount === 1 ? '' : 's'}` : ''}
        </span>
        <button type="button" className="btn btn-sm btn-ghost" onClick={copy} disabled={!body}>
          {copied ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
          {copied ? 'Copied' : 'Copy .env'}
        </button>
        <a className="btn btn-sm btn-ghost" href="/api/export?format=env" download>
          <DownloadIcon size={13} />
          .env
        </a>
      </div>
    </section>
  )
}
