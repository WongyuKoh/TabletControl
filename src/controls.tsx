import { useLayoutEffect, useRef, type ReactNode, type ButtonHTMLAttributes } from 'react'
import { X, Check, type LucideIcon } from 'lucide-react'
export function Button({
  label,
  icon: Icon,
  active,
  children,
  className = '',
  ...props
}: { label: string; icon: LucideIcon; active?: boolean } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={active}
      className={(children ? 'action ' : 'icon ') + className}
      {...props}
    >
      <Icon aria-hidden size={20} strokeWidth={1.85} />
      {children}
    </button>
  )
}
export function Switch({
  label,
  value,
  onChange,
}: {
  label: string
  value: boolean
  onChange: (v: boolean) => void
}) {
  return (
    <button
      className="toggle"
      type="button"
      role="switch"
      aria-checked={value}
      onClick={() => onChange(!value)}
    >
      {label}
      <span>
        <Check size={12} />
      </span>
    </button>
  )
}
export function Slider({
  label,
  unit = '',
  value,
  min,
  max,
  onChange,
}: {
  label: string
  unit?: string
  value: number
  min: number
  max: number
  onChange: (v: number) => void
}) {
  return (
    <label className="slider">
      <span>
        {label}
        <output>
          {value}
          {unit}
        </output>
      </span>
      <input
        aria-label={label}
        type="range"
        style={{
          background:
            'linear-gradient(to right,var(--lavender) ' +
            ((value - min) / (max - min)) * 100 +
            '%, #474852 0)',
        }}
        value={value}
        min={min}
        max={max}
        onChange={(e) => onChange(e.target.valueAsNumber)}
      />
    </label>
  )
}
export function Modal({
  title,
  close,
  children,
  action,
}: {
  title: string
  close: () => void
  children: ReactNode
  action?: ReactNode
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const press = useRef<'backdrop' | 'inside' | undefined>(undefined)
  useLayoutEffect(() => {
    const node = ref.current!
    node.showModal()
    node.querySelector<HTMLElement>('[data-initial-focus]')?.focus({ preventScroll: true })
    return () => node.close()
  }, [])
  return (
    <dialog
      ref={ref}
      aria-label={title}
      onCancel={close}
      onPointerDownCapture={(e) => {
        press.current = e.target === e.currentTarget ? 'backdrop' : 'inside'
      }}
      onPointerCancel={() => {
        press.current = undefined
      }}
      // After touchend a compatibility mouse event can land on the newly opened dialog.
      // Only accept pointer clicks that started here. Keyboard activation has detail 0.
      onMouseDownCapture={(e) => {
        if (!press.current) e.preventDefault()
      }}
      onClickCapture={(e) => {
        if (!press.current && e.detail) {
          e.preventDefault()
          e.stopPropagation()
        }
      }}
      onClick={(e) => {
        if (press.current === 'backdrop' && e.target === e.currentTarget) close()
        press.current = undefined
      }}
    >
      <div className="dialog-content">
        <header>
          <h2>{title}</h2>
          {action}
          <Button icon={X} label="닫기" onClick={close} />
        </header>
        {children}
      </div>
    </dialog>
  )
}
