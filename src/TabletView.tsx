import { useLayoutEffect, useState } from 'react'
import { ArrowLeft, Monitor, Wifi } from 'lucide-react'
import { Button } from './controls'
import { request } from './Link'
import { decode } from './model'
import './tablet-view.css'

type Props = {
  token: string
  session: string
  visible: boolean
  onReady: () => void
  onEditor: () => void
  onSettings: () => void
  onConnection: () => void
}

export function TabletView({ token, session, visible, onReady, onEditor, onSettings, onConnection }: Props) {
  const [frame, setFrame] = useState<string>()
  const [ready, setReady] = useState(false)
  // Keep the same request running when the first frame brings the viewer to the front.
  const active = visible || !ready
  useLayoutEffect(() => {
    if (frame && !ready) {
      setReady(true)
      onReady()
    }
  }, [frame, ready, onReady])

  useLayoutEffect(() => {
    if (!active || !token || !session) return
    const path = 'display-frame?session=' + encodeURIComponent(session)
    let controller: AbortController | undefined
    let retry = 0
    let current = ''
    let pending = ''

    function clear() {
      if (pending) URL.revokeObjectURL(pending)
      if (current) URL.revokeObjectURL(current)
      pending = current = ''
      setFrame(undefined)
    }

    async function poll(signal: AbortSignal) {
      let etag: string | undefined
      while (!signal.aborted) {
        try {
          const res = await request(path, token, 'GET', undefined, etag, signal)
          if (signal.aborted) return
          if (res.status === 304) continue
          if (res.status === 204) {
            clear()
          } else {
            const blob = await res.blob()
            if (signal.aborted) return
            pending = URL.createObjectURL(blob)
            await decode(pending)
            if (signal.aborted) return
            if (current) URL.revokeObjectURL(current)
            current = pending
            pending = ''
            setFrame(current)
          }
          etag = res.headers.get('etag') || undefined
        } catch {
          if (signal.aborted) return
          clear()
          retry = window.setTimeout(() => void poll(signal), 1000)
          return
        }
      }
    }

    function stop() {
      controller?.abort()
      controller = undefined
      clearTimeout(retry)
      clear()
    }
    function sync() {
      if (document.hidden) return stop()
      if (controller) return
      controller = new AbortController()
      void poll(controller.signal)
    }
    sync()
    document.addEventListener('visibilitychange', sync)
    window.addEventListener('pagehide', stop)
    window.addEventListener('pageshow', sync)
    return () => {
      document.removeEventListener('visibilitychange', sync)
      window.removeEventListener('pagehide', stop)
      window.removeEventListener('pageshow', sync)
      stop()
    }
  }, [active, token, session])

  if (!visible) return null
  return (
    <section className="tablet-view" aria-label="태블릿 화면">
      <header className="top">
        <div className="brand">
          <img src="/icon.svg" alt="" />
          <span>TabletControl</span>
        </div>
        <strong>태블릿 화면</strong>
        <div className="spacer" />
        <Button icon={ArrowLeft} label="편집기로 돌아가기" onClick={onEditor}>
          편집기로 돌아가기
        </Button>
        <Button icon={Monitor} label="화면 설정" className="output-settings output-on" onClick={onSettings}>
          화면 설정
        </Button>
        <Button icon={Wifi} label="연결 관리" className="connected" onClick={onConnection}>
          연결 관리
        </Button>
      </header>
      {frame ? (
        <img src={frame} alt="태블릿 화면" draggable={false} />
      ) : (
        <div role="status">태블릿 화면 대기 중</div>
      )}
    </section>
  )
}
