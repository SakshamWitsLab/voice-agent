import type { CSSProperties, ReactNode } from 'react'
import type { SelftestRow } from '../lib/api'

export function Select({
  label,
  value,
  onChange,
  children,
  disabled,
  title,
  small,
  ariaLabel,
}: {
  label?: string
  value: string
  onChange: (value: string) => void
  children: ReactNode
  disabled?: boolean
  title?: string
  small?: boolean
  ariaLabel?: string
}) {
  return (
    <label className="field" title={title}>
      {label && <span className="micro">{label}</span>}
      <select
        className={small ? 'select select-sm' : 'select'}
        value={value}
        disabled={disabled}
        aria-label={ariaLabel ?? label}
        onChange={(event) => onChange(event.target.value)}
      >
        {children}
      </select>
    </label>
  )
}

export function Slider({
  label,
  value,
  min,
  max,
  step,
  onChange,
  display,
}: {
  label: string
  value: number
  min: number
  max: number
  step: number
  onChange: (value: number) => void
  display?: (value: number) => string
}) {
  const pct = Math.max(0, Math.min(100, ((value - min) / (max - min)) * 100))
  return (
    <div className="ctrl">
      <div className="ctrl-head">
        <span className="ctrl-label">{label}</span>
        <span className="ctrl-value">{display ? display(value) : value}</span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        aria-label={label}
        style={{ '--fill': `${pct}%` } as CSSProperties}
        onChange={(event) => onChange(Number(event.target.value))}
      />
    </div>
  )
}

export function Toggle({
  label,
  hint,
  checked,
  onChange,
}: {
  label: string
  hint?: string
  checked: boolean
  onChange: (value: boolean) => void
}) {
  return (
    <div className="ctrl-toggle">
      <span className="ctrl-label">
        {label}
        {hint && <small>{hint}</small>}
      </span>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        className="switch"
        onClick={() => onChange(!checked)}
      />
    </div>
  )
}

const STATUS_LABEL: Record<SelftestRow['status'], string> = {
  ok: 'live',
  keyless: 'keyless',
  missing: 'no key',
  fail: 'failed',
  skip: 'skipped',
}

export function Pill({ status }: { status: SelftestRow['status'] }) {
  return (
    <span className="pill" data-status={status}>
      {STATUS_LABEL[status]}
    </span>
  )
}
