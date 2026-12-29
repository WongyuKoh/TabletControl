import { useId, useLayoutEffect, useRef, useState, type ReactNode, type ButtonHTMLAttributes } from 'react'
import { flushSync } from 'react-dom'
import { X, Check, Minus, Plus, type LucideIcon } from 'lucide-react'
import { clamp } from './model'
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
  const rangeId = useId()
  const field = useRef<HTMLInputElement>(null)
  const [draft, setDraft] = useState<string>()
  const editing = draft !== undefined
  const number = draft ? Number(draft) : NaN
  const next = Number.isFinite(number) ? clamp(Math.round(number), min, max) : value

  useLayoutEffect(() => {
    setDraft(undefined)
  }, [label, min, max, value])
  useLayoutEffect(() => {
    if (!editing) return
    const input = field.current!
    // 캔버스는 브라우저가 초점을 옮기기 전인 pointerdown부터 도구 설정을 읽는다.
    function finish(event: PointerEvent) {
      if (event.target !== input) flushSync(() => input.blur())
    }
    document.addEventListener('pointerdown', finish, true)
    return () => document.removeEventListener('pointerdown', finish, true)
  }, [editing])

  return (
    <div className="slider">
      <div className="slider-heading">
        <label htmlFor={rangeId}>{label}</label>
        <div className="stepper">
          <Button
            icon={Minus}
            label={label + ' 줄이기'}
            disabled={next <= min}
            onClick={() => onChange(next - 1)}
          />
          <label>
            <input
              ref={field}
              type="number"
              inputMode="numeric"
              enterKeyHint="done"
              aria-label={label + ' 입력'}
              min={min}
              max={max}
              step={1}
              value={draft ?? String(value)}
              onFocus={(e) => e.currentTarget.select()}
              // WebKit은 탭을 마칠 때 선택을 풀고 커서를 옮긴다.
              onMouseUp={(e) => e.preventDefault()}
              onClick={(e) => e.currentTarget.select()}
              onChange={(e) => setDraft(e.currentTarget.value)}
              onBlur={() => {
                setDraft(undefined)
                if (next !== value) onChange(next)
              }}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || (e.key !== 'Enter' && e.key !== 'Escape')) return
                e.preventDefault()
                if (e.key === 'Escape') flushSync(() => setDraft(undefined))
                e.currentTarget.blur()
              }}
            />
            {unit && <span>{unit.trim()}</span>}
          </label>
          <Button
            icon={Plus}
            label={label + ' 늘리기'}
            disabled={next >= max}
            onClick={() => onChange(next + 1)}
          />
        </div>
      </div>
      <input
        id={rangeId}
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
    </div>
  )
}

// A touch can stay captured by its original target even after moving into the dialog.
function outsideDialog(e: React.PointerEvent<HTMLDialogElement>) {
  const { left, top, right, bottom } = e.currentTarget.getBoundingClientRect()
  return e.clientX < left || e.clientX >= right || e.clientY < top || e.clientY >= bottom
}

export function Modal({
  title,
  close,
  children,
  action,
  locked = false,
}: {
  title: string
  close: () => void
  children: ReactNode
  action?: ReactNode
  locked?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const press = useRef<{ id: number; outside: boolean } | undefined>(undefined)
  const dismissTimer = useRef<number | undefined>(undefined)
  function cancelDismiss() {
    window.clearTimeout(dismissTimer.current)
    dismissTimer.current = undefined
  }
  useLayoutEffect(() => {
    const node = ref.current!
    node.showModal()
    node.querySelector<HTMLElement>('[data-initial-focus]')?.focus({ preventScroll: true })
    return () => {
      cancelDismiss()
      node.close()
    }
  }, [])
  return (
    <dialog
      ref={ref}
      aria-label={title}
      onCancel={(event) => {
        if (locked) event.preventDefault()
        else close()
      }}
      onPointerDownCapture={(e) => {
        cancelDismiss()
        const outside = outsideDialog(e)
        if (outside) e.preventDefault()
        press.current = { id: e.pointerId, outside }
      }}
      onPointerUpCapture={(e) => {
        if (!press.current?.outside || press.current.id !== e.pointerId) return
        press.current = undefined
        const eraserTip = e.pointerType === 'pen' && e.button === 5
        if (locked || (e.button !== 0 && !eraserTip) || !outsideDialog(e)) return
        // Keep the backdrop in place for the compatibility click so it can't hit
        // the canvas underneath. Some pen inputs end without sending that click.
        dismissTimer.current = window.setTimeout(() => {
          dismissTimer.current = undefined
          close()
        }, 120)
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
        if (dismissTimer.current === undefined && (press.current || !e.detail)) return
        e.preventDefault()
        e.stopPropagation()
        if (dismissTimer.current !== undefined) {
          cancelDismiss()
          close()
        }
      }}
      onClick={() => {
        press.current = undefined
      }}
    >
      <div className="dialog-content">
        <header>
          <h2>{title}</h2>
          {action}
          <Button icon={X} label="닫기" onClick={close} disabled={locked} />
        </header>
        {children}
      </div>
    </dialog>
  )
}
