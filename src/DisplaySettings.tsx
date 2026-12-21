import { useEffect, useState } from 'react'
import { Check, Link2, MonitorUp, RefreshCw, Square } from 'lucide-react'
import { Button, Modal } from './controls'
import { reason, request } from './Link'
import './display.css'

export type Output = { id: number; name: string; session: string }
type Display = {
  id: number
  name: string
  x: number
  y: number
  width: number
  height: number
  main: boolean
  current?: boolean
}
type Props = {
  token: string
  host: boolean
  enabled: boolean
  desktop?: boolean
  output?: Output
  onChange: (output?: Output) => void
  close: () => void
  connect: () => void
}

function preferredDisplay(list: Display[], output?: Output) {
  const current = list.find((d) => d.current)
  if (current) return current
  const active = list.find((d) => d.id === output?.id)
  if (active) return active
  try {
    const saved = JSON.parse(localStorage.getItem('display') || 'null')
    const match = list.find((d) => d.id === saved?.id && d.name === saved?.name)
    if (match) return match
  } catch {
    // A missing or unreadable preference should not block display selection.
  }
  return list.filter((d) => !d.main).sort((a, b) => b.x + b.width - (a.x + a.width))[0] ?? list[0]
}

function DisplayMap({
  list,
  selected,
  select,
}: {
  list: Display[]
  selected: Display
  select: (display: Display) => void
}) {
  const left = Math.min(...list.map((d) => d.x))
  const top = Math.min(...list.map((d) => d.y))
  const width = Math.max(...list.map((d) => d.x + d.width)) - left
  const height = Math.max(...list.map((d) => d.y + d.height)) - top
  const ratio = width / height
  return (
    <div className="display-map" role="group" aria-label="모니터 배치">
      <div style={{ aspectRatio: ratio, width: `min(100%, ${ratio * 156}px)` }}>
        {list.map((d, i) => (
          <button
            key={d.id}
            type="button"
            title={d.name}
            aria-label={`${i + 1}번 모니터 선택`}
            aria-pressed={selected.id === d.id}
            onClick={() => select(d)}
            style={{
              left: ((d.x - left) / width) * 100 + '%',
              top: ((d.y - top) / height) * 100 + '%',
              width: (d.width / width) * 100 + '%',
              height: (d.height / height) * 100 + '%',
            }}
          >
            <span>{i + 1}</span>
          </button>
        ))}
      </div>
    </div>
  )
}

export function DisplaySettings({ token, host, enabled, desktop, output, onChange, close, connect }: Props) {
  if (!enabled && !(host && desktop)) {
    const label = host ? '태블릿 연결' : 'Mac 연결'
    return (
      <Modal title="화면 설정" close={close}>
        <p>
          {host
            ? '모니터에 조작 화면과 편집 캔버스를 표시하려면 먼저 태블릿 연결을 시작하세요.'
            : 'Mac에서 태블릿 연결을 켜고 QR 코드를 스캔하세요. 연결하면 이곳에서 Mac 모니터를 선택할 수 있습니다.'}
        </p>
        <Button icon={Link2} label={label} className="primary" onClick={connect}>
          {label}
        </Button>
      </Modal>
    )
  }
  return <DisplayPicker key={token} {...{ token, desktop, enabled, output, onChange, close }} />
}

function DisplayPicker({
  token,
  desktop,
  enabled,
  output,
  onChange,
  close,
}: Omit<Props, 'host' | 'connect'>) {
  const [list, setList] = useState<Display[]>([])
  const [choice, setChoice] = useState<Display>()
  const selected = choice ?? preferredDisplay(list, output)
  const currentId = list.find((d) => d.current)?.id ?? output?.id
  const startLabel = !desktop ? '모니터에 표시' : enabled && !output ? '앱에 표시' : '앱 창 이동'
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')

  async function run(action: () => Promise<void>) {
    setBusy(true)
    setError('')
    try {
      await action()
    } catch (e) {
      setError(reason(e))
    } finally {
      setBusy(false)
    }
  }
  async function refresh() {
    try {
      const displays: Display[] = await (await request('displays', token)).json()
      displays.sort((a, b) => a.x - b.x || a.y - b.y)
      setList(displays)
      setChoice(displays.find((d) => d.id === choice?.id && d.name === choice.name))
    } catch (e) {
      setList([])
      setChoice(undefined)
      throw e
    }
  }
  useEffect(() => {
    void run(refresh)
  }, [])
  useEffect(() => {
    if (desktop && output) setList((screens) => screens.map((d) => ({ ...d, current: d.id === output.id })))
  }, [desktop, output?.id])

  function select(display: Display) {
    setChoice(display)
    setError('')
    if (desktop) return
    const { id, name } = display
    try {
      localStorage.setItem('display', JSON.stringify({ id, name }))
    } catch {
      // Keep the current choice even when browser storage is disabled.
    }
  }
  async function start() {
    if (!selected) return
    const response = await request('display', token, 'POST', { id: selected.id })
    if (desktop) {
      if (response.status === 204) await refresh()
      setChoice(undefined)
    } else select(selected)
    if (response.status !== 204) onChange(await response.json())
  }
  async function stop() {
    if (!output) return
    await request('display', token, 'DELETE', { session: output.session })
    onChange(undefined)
    if (desktop) await refresh()
  }

  return (
    <Modal
      title="화면 설정"
      close={close}
      action={
        <Button
          icon={RefreshCw}
          className="display-refresh"
          label="모니터 목록 새로고침"
          disabled={busy}
          onClick={() => run(refresh)}
        >
          새로고침
        </Button>
      }
    >
      <fieldset className="display-settings" disabled={busy} aria-busy={busy}>
        <p>
          {desktop
            ? '태블릿 화면은 Mac의 TabletControl 앱에 표시됩니다. 앱 창을 옮길 모니터를 선택하세요.'
            : '태블릿의 TabletControl 화면을 조작 버튼과 편집 도구까지 표시합니다.'}
          <br />
          설정 창, 연결 QR 코드, 다른 앱과 알림은 표시하지 않습니다.
        </p>
        {selected ? (
          <>
            <DisplayMap list={list} selected={selected} select={select} />
            <div className="display-list" role="group" aria-label="모니터 선택">
              {list.map((d, i) => (
                <button
                  key={d.id}
                  type="button"
                  aria-pressed={selected.id === d.id}
                  onClick={() => select(d)}
                >
                  <span className="display-index">{i + 1}</span>
                  <span className="display-name">
                    {d.name}
                    <small>
                      {d.main && '주 화면 · '}
                      {d.width} × {d.height}
                    </small>
                  </span>
                  {currentId === d.id && (
                    <span className="display-active">{desktop ? '앱 위치' : '표시 중'}</span>
                  )}
                  {selected.id === d.id && <Check size={18} aria-hidden />}
                </button>
              ))}
            </div>
          </>
        ) : (
          !error && <p role="status">{busy ? '모니터 확인 중…' : '연결된 모니터가 없습니다.'}</p>
        )}
        {output && !list.some((d) => d.id === output.id) && (
          <p className="display-active">표시 중 · {output.name}</p>
        )}
        {error && <p role="alert">{error}</p>}
        <div className="display-actions">
          {output && (
            <Button icon={Square} label="표시 종료" className="stop" onClick={() => run(stop)}>
              표시 종료
            </Button>
          )}
          <Button
            icon={MonitorUp}
            label={startLabel}
            className="primary"
            disabled={!selected || (selected.id === currentId && (!!output || !enabled))}
            onClick={() => run(start)}
          >
            {startLabel}
          </Button>
        </div>
      </fieldset>
    </Modal>
  )
}
