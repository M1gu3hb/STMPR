import type { ReactNode } from 'react'

/** Shared visual primitives, so every panel looks like part of the same product. */

export { formatTimecode } from '../core/time.ts'

export function SectionTitle({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex items-center justify-between px-4 pt-4 pb-2">
      <h3 className="text-[11px] font-semibold uppercase tracking-[0.14em] text-ink-faint">
        {children}
      </h3>
      {action}
    </div>
  )
}

export function Slider({
  label,
  value,
  min,
  max,
  step = 0.01,
  format,
  onChange,
  onCommit,
}: {
  label: string
  value: number
  min: number
  max: number
  step?: number
  format?: (value: number) => string
  onChange: (value: number) => void
  onCommit?: () => void
}) {
  return (
    <label className="block select-none">
      <div className="mb-1.5 flex items-baseline justify-between">
        <span className="text-xs text-ink-dim">{label}</span>
        <span className="font-mono text-[11px] text-ink-faint">
          {format ? format(value) : value.toFixed(2)}
        </span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onPointerDown={onCommit}
        onChange={(e) => onChange(Number(e.target.value))}
      />
    </label>
  )
}

export function ColorField({
  label,
  value,
  onChange,
  swatches,
}: {
  label: string
  value: string
  onChange: (value: string) => void
  swatches?: string[]
}) {
  return (
    <div>
      <div className="mb-1.5 flex items-center justify-between">
        <span className="text-xs text-ink-dim">{label}</span>
        <span className="font-mono text-[11px] uppercase text-ink-faint">{value}</span>
      </div>
      <div className="flex items-center gap-2">
        <input
          type="color"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className="h-7 w-9 shrink-0"
          aria-label={label}
        />
        {swatches?.map((c) => (
          <button
            key={c}
            type="button"
            onClick={() => onChange(c)}
            className="h-6 w-6 rounded-md border border-line transition hover:scale-110"
            style={{ background: c }}
            aria-label={`Color ${c}`}
          />
        ))}
      </div>
    </div>
  )
}

export function Segmented<T extends string | number>({
  options,
  value,
  onChange,
  size = 'md',
}: {
  options: { value: T; label: string }[]
  value: T
  onChange: (value: T) => void
  size?: 'sm' | 'md'
}) {
  return (
    <div className="flex gap-1 rounded-lg bg-panel-3/70 p-1">
      {options.map((option) => {
        const active = option.value === value
        return (
          <button
            key={String(option.value)}
            type="button"
            onClick={() => onChange(option.value)}
            className={[
              'flex-1 rounded-md font-medium transition',
              size === 'sm' ? 'px-2 py-1 text-[11px]' : 'px-2.5 py-1.5 text-xs',
              active
                ? 'bg-accent text-white shadow-[0_1px_8px_rgba(99,102,241,0.45)]'
                : 'text-ink-dim hover:bg-white/5 hover:text-ink',
            ].join(' ')}
          >
            {option.label}
          </button>
        )
      })}
    </div>
  )
}

export function Toggle({
  checked,
  onChange,
  label,
}: {
  checked: boolean
  onChange: (checked: boolean) => void
  label: string
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className="flex w-full items-center justify-between rounded-lg bg-panel-3/60 px-3 py-2 text-left transition hover:bg-panel-3"
    >
      <span className="text-xs font-medium text-ink">{label}</span>
      <span
        className={[
          'relative h-5 w-9 shrink-0 rounded-full transition',
          checked ? 'bg-accent' : 'bg-[#33334a]',
        ].join(' ')}
      >
        <span
          className={[
            'absolute top-0.5 h-4 w-4 rounded-full bg-white transition-all',
            checked ? 'left-[18px]' : 'left-0.5',
          ].join(' ')}
        />
      </span>
    </button>
  )
}

export function EmptyHint({ icon, title, body }: { icon: ReactNode; title: string; body: string }) {
  return (
    <div className="flex flex-col items-center gap-2 px-6 py-10 text-center">
      <div className="text-ink-faint">{icon}</div>
      <p className="text-sm font-medium text-ink-dim">{title}</p>
      <p className="text-xs leading-relaxed text-ink-faint">{body}</p>
    </div>
  )
}

export function Badge({ children, tone = 'default' }: { children: ReactNode; tone?: 'default' | 'accent' | 'warn' }) {
  const tones = {
    default: 'bg-panel-3 text-ink-faint',
    accent: 'bg-accent/15 text-accent-soft',
    warn: 'bg-amber-500/15 text-amber-300',
  }
  return (
    <span
      className={`inline-flex items-center rounded-md px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${tones[tone]}`}
    >
      {children}
    </span>
  )
}
