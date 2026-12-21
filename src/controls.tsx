import { useEffect, useRef, type ReactNode, type ButtonHTMLAttributes } from 'react'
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
  useEffect(() => {
    const node = ref.current!
    node.showModal()
    return () => node.close()
  }, [])
  return (
    <dialog
      ref={ref}
      aria-label={title}
      onCancel={close}
      onClick={(e) => {
        if (e.target === ref.current) close()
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
