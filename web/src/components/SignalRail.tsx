import type { Catalog, Config, ProviderEntry, Stage, VoiceEntry } from '../lib/api'
import { ArrowDownIcon, ArrowUpIcon, XIcon } from './icons'
import { Select } from './ui'

export interface StageUsage {
  provider: string
  ms: number
  cost: number
}

const STAGE_TAG: Record<Stage, string> = { stt: 'STT', llm: 'LLM', tts: 'TTS' }
const STAGES: Stage[] = ['stt', 'llm', 'tts']

const GROUPS: Array<{ kind: ProviderEntry['kind']; label: string }> = [
  { kind: 'api', label: 'Hosted APIs' },
  { kind: 'oss', label: 'Open source / self-hosted' },
  { kind: 'client', label: 'In the browser' },
  { kind: 'local', label: 'Keyless / local' },
]

function statusOf(provider: ProviderEntry): { state: 'ok' | 'warn'; text: string; title: string } {
  if (provider.key_env) {
    return provider.key_present
      ? { state: 'ok', text: 'ready', title: `${provider.key_env} is set` }
      : { state: 'warn', text: 'needs key', title: `Add ${provider.key_env} to voice-agent/.env` }
  }
  if (provider.wire === 'mock') {
    return { state: 'ok', text: 'mock', title: 'Deterministic local stub — no network' }
  }
  if (provider.wire === 'browser') {
    return { state: 'ok', text: 'in browser', title: 'Runs in this tab through the Web Speech API' }
  }
  if (provider.id === 'edge') {
    return { state: 'ok', text: 'keyless', title: 'Free Microsoft neural voices, no credentials' }
  }
  return { state: 'ok', text: 'local', title: 'Talks to a local server — no key needed' }
}

function chainTag(provider: ProviderEntry | undefined): { text: string; ok: boolean } | null {
  if (!provider) return { text: 'unknown', ok: false }
  if (provider.key_env && !provider.key_present) return { text: 'needs key', ok: false }
  if (provider.wire === 'browser') return { text: 'in browser', ok: false }
  if (provider.key_env) return { text: 'ready', ok: true }
  return null
}

interface ModuleProps {
  stage: Stage
  providers: ProviderEntry[]
  section: Record<string, unknown> & { provider: string; model: string; fallback: string[]; voice?: string }
  active: boolean
  usage?: StageUsage
  voices: VoiceEntry[]
  onUpdate: (stage: Stage, patch: Record<string, unknown>) => void
}

function ModulePanel({ stage, providers, section, active, usage, voices, onUpdate }: ModuleProps) {
  const byId = new Map(providers.map((p) => [p.id, p]))
  const current = byId.get(section.provider)
  const status = current ? statusOf(current) : { state: 'warn' as const, text: 'unknown', title: 'Provider is not in the catalog' }
  const models = current?.models ?? []
  const modelOptions = models.some((m) => m.id === section.model) || !section.model
    ? models
    : [{ id: section.model, label: `${section.model} (not in catalog)` }, ...models]

  const changeProvider = (id: string) => {
    const next = byId.get(id)
    if (!next || id === section.provider) return
    // The outgoing primary slides into the front of the fallback chain, so a
    // swap never silently drops the provider that was just working.
    const rest = section.fallback.filter((pid) => pid !== id && pid !== section.provider)
    const patch: Record<string, unknown> = {
      provider: id,
      model: next.models[0]?.id ?? '',
      fallback: section.provider ? [section.provider, ...rest] : rest,
    }
    if (stage === 'tts') {
      patch.voice = next.voices?.[0]?.id ?? voices[0]?.id ?? ''
    }
    onUpdate(stage, patch)
  }

  const moveFallback = (index: number, delta: number) => {
    const next = [...section.fallback]
    const target = index + delta
    if (target < 0 || target >= next.length) return
    ;[next[index], next[target]] = [next[target], next[index]]
    onUpdate(stage, { fallback: next })
  }

  const removeFallback = (id: string) => {
    onUpdate(stage, { fallback: section.fallback.filter((pid) => pid !== id) })
  }

  const addFallback = (id: string) => {
    if (!id || section.fallback.includes(id) || id === section.provider) return
    onUpdate(stage, { fallback: [...section.fallback, id] })
  }

  const chain = [section.provider, ...section.fallback]
  const available = providers.filter((p) => !chain.includes(p.id))

  const voiceOptions =
    stage === 'tts'
      ? voices.length
        ? voices
        : (byId.get(section.provider)?.voices ?? [])
      : []
  const voiceList =
    voiceOptions.some((v) => v.id === section.voice) || !section.voice
      ? voiceOptions
      : [{ id: section.voice ?? '', label: `${section.voice} (custom)` }, ...voiceOptions]

  return (
    <section className="module" data-active={active} aria-label={`${STAGE_TAG[stage]} module`}>
      <header className="module-head">
        <div className="module-title">
          <span className="stage-tag">{STAGE_TAG[stage]}</span>
          <span className="module-name">{current?.label ?? section.provider}</span>
        </div>
        <span className="status" data-state={status.state} title={status.title}>
          <i className="dot" />
          {status.text}
        </span>
      </header>

      <div className="module-body">
        <div className="row-2">
          <Select
            label="Provider"
            value={section.provider}
            onChange={changeProvider}
            title={current?.blurb}
          >
            {!current && <option value={section.provider}>{section.provider} (unknown)</option>}
            {GROUPS.map((group) => {
              const items = providers.filter((p) => p.kind === group.kind)
              if (!items.length) return null
              return (
                <optgroup key={group.kind} label={group.label}>
                  {items.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                      {p.key_env && !p.key_present ? ' — no key' : ''}
                    </option>
                  ))}
                </optgroup>
              )
            })}
          </Select>

          {stage === 'tts' ? (
            <Select
              label="Voice"
              value={section.voice ?? ''}
              onChange={(value) => onUpdate(stage, { voice: value })}
              disabled={!voiceList.length}
            >
              {!voiceList.length && <option value="">No voices listed</option>}
              {voiceList.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.label}
                </option>
              ))}
            </Select>
          ) : (
            <Select
              label="Model"
              value={section.model}
              onChange={(value) => onUpdate(stage, { model: value })}
              disabled={!modelOptions.length}
            >
              {!modelOptions.length && <option value="">No models listed</option>}
              {modelOptions.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </Select>
          )}
        </div>

        {stage === 'tts' && (
          <Select
            label="Model"
            value={section.model ?? ''}
            onChange={(value) => onUpdate(stage, { model: value })}
            disabled={!models.length}
            title={current?.blurb}
          >
            {!modelOptions.length && <option value="">No models listed</option>}
            {modelOptions.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </Select>
        )}

        <div className="chain">
          {section.fallback.length === 0 && (
            <span className="chain-empty">No fallback — a failure ends the turn here.</span>
          )}
          {section.fallback.map((pid, index) => {
            const provider = byId.get(pid)
            const tag = chainTag(provider)
            return (
              <div className="chain-row" key={pid}>
                <span className="chain-idx">{index + 2}</span>
                <span className="chain-name">{provider?.label ?? pid}</span>
                {tag && (
                  <span className="chain-tag" data-ok={tag.ok}>
                    {tag.text}
                  </span>
                )}
                <button
                  type="button"
                  className="icon-btn"
                  onClick={() => moveFallback(index, -1)}
                  disabled={index === 0}
                  title={`Move ${provider?.label ?? pid} up`}
                  aria-label={`Move ${provider?.label ?? pid} up`}
                >
                  <ArrowUpIcon size={12} />
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  onClick={() => moveFallback(index, 1)}
                  disabled={index === section.fallback.length - 1}
                  title={`Move ${provider?.label ?? pid} down`}
                  aria-label={`Move ${provider?.label ?? pid} down`}
                >
                  <ArrowDownIcon size={12} />
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  onClick={() => removeFallback(pid)}
                  title={`Remove ${provider?.label ?? pid} from the chain`}
                  aria-label={`Remove ${provider?.label ?? pid} from the chain`}
                >
                  <XIcon size={12} />
                </button>
              </div>
            )
          })}
          {available.length > 0 && (
            <select
              className="select select-sm chain-add"
              value=""
              aria-label={`Add a ${STAGE_TAG[stage]} fallback`}
              onChange={(event) => addFallback(event.target.value)}
            >
              <option value="">+ add fallback…</option>
              {available.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                  {p.key_env && !p.key_present ? ' — no key' : ''}
                </option>
              ))}
            </select>
          )}
        </div>
      </div>

      <footer className="module-foot">
        {usage ? (
          <>
            <span className="used">
              {usage.provider === 'typed' ? 'typed' : usage.provider} · {usage.ms} ms
            </span>
            <span>{usage.cost > 0 ? `$${usage.cost.toFixed(5)}` : '$0'}</span>
          </>
        ) : (
          <>
            <span>{chain.length} in chain</span>
            <span>idle</span>
          </>
        )}
      </footer>
    </section>
  )
}

function Cable({ active }: { active: boolean }) {
  return (
    <div className="cable" data-active={active} aria-hidden="true">
      <svg viewBox="0 0 26 12">
        <line x1="1" y1="6" x2="19" y2="6" />
        <path d="M16.5 2.5L21 6l-4.5 3.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </div>
  )
}

export function SignalRail({
  catalog,
  config,
  activeStage,
  usage,
  voices,
  onUpdate,
}: {
  catalog: Catalog
  config: Config
  activeStage: Stage | null
  usage: Partial<Record<Stage, StageUsage>>
  voices: Record<string, VoiceEntry[]>
  onUpdate: (stage: Stage, patch: Record<string, unknown>) => void
}) {
  return (
    <div className="rail-wrap">
      <div className="rail">
        {STAGES.map((stage, index) => {
          const section = config[stage] as unknown as ModuleProps['section']
          return (
            <div key={stage} style={{ display: 'contents' }}>
              {index > 0 && (
                <Cable active={activeStage === stage || activeStage === STAGES[index - 1]} />
              )}
              <ModulePanel
                stage={stage}
                providers={catalog.stages[stage]}
                section={section}
                active={activeStage === stage}
                usage={usage[stage]}
                voices={stage === 'tts' ? (voices[config.tts.provider] ?? []) : []}
                onUpdate={onUpdate}
              />
            </div>
          )
        })}
      </div>
    </div>
  )
}
