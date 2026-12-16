import { useEffect, useRef } from 'react'
import type { SelftestResult, Stage } from '../lib/api'
import { RefreshIcon, XIcon } from './icons'
import { Pill } from './ui'

const STAGES: Array<{ id: Stage; title: string }> = [
  { id: 'stt', title: 'Speech to text' },
  { id: 'llm', title: 'Reasoning' },
  { id: 'tts', title: 'Text to speech' },
]

export function SelftestModal({
  open,
  loading,
  result,
  error,
  onClose,
  onRun,
}: {
  open: boolean
  loading: boolean
  result: SelftestResult | null
  error: string | null
  onClose: () => void
  onRun: () => void
}) {
  const closeRef = useRef<HTMLButtonElement | null>(null)

  useEffect(() => {
    if (!open) return
    closeRef.current?.focus()
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  if (!open) return null

  const counts = result
    ? result.results.reduce(
        (acc, row) => {
          acc[row.status] = (acc[row.status] ?? 0) + 1
          return acc
        },
        {} as Record<string, number>,
      )
    : null

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="selftest-title">
        <header className="modal-head">
          <div className="modal-title" id="selftest-title">
            Provider selftest
            <small>
              {counts
                ? `${counts.ok ?? 0} live · ${counts.keyless ?? 0} keyless · ${counts.missing ?? 0} awaiting keys · ${counts.fail ?? 0} failing`
                : 'free credential probes — no tokens are spent'}
            </small>
          </div>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <button type="button" className="btn btn-sm" onClick={onRun} disabled={loading}>
              <RefreshIcon size={13} className={loading ? 'spin' : undefined} />
              {loading ? 'Probing…' : 'Run again'}
            </button>
            <button
              type="button"
              className="icon-btn"
              onClick={onClose}
              ref={closeRef}
              aria-label="Close selftest"
              title="Close"
            >
              <XIcon size={15} />
            </button>
          </div>
        </header>

        <div className="modal-body">
          {error && (
            <div className="notice" data-level="error" style={{ marginTop: 12 }}>
              {error}
            </div>
          )}
          {!result && loading && (
            <div className="empty">
              <strong>Probing providers…</strong>
              <p>Checking each vendor's models endpoint with the keys found in your environment.</p>
            </div>
          )}
          {result &&
            STAGES.map((stage) => {
              const rows = result.results.filter((row) => row.stage === stage.id)
              if (!rows.length) return null
              return (
                <div className="st-group" key={stage.id}>
                  <h3 className="st-group-title">
                    <span className="stage-tag">{stage.id.toUpperCase()}</span>
                    {stage.title}
                  </h3>
                  <table className="st-table">
                    <thead>
                      <tr>
                        <th>Provider</th>
                        <th>Status</th>
                        <th>Detail</th>
                        <th style={{ textAlign: 'right' }}>ms</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((row) => (
                        <tr key={`${row.stage}-${row.provider}`}>
                          <td>{row.label}</td>
                          <td>
                            <Pill status={row.status} />
                          </td>
                          <td className="mono" style={{ whiteSpace: 'normal', fontFamily: 'var(--font)', color: 'var(--ink-2)' }}>
                            {row.detail}
                          </td>
                          <td className="mono" style={{ textAlign: 'right' }}>
                            {row.status === 'ok' ? row.ms : '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )
            })}
        </div>
      </div>
    </div>
  )
}
