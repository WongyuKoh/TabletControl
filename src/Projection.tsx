import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { MonitorPause, MonitorPlay } from 'lucide-react'
import { Button } from './controls'
import { monitorFrame } from './monitorFrame'
import type { Output } from './DisplaySettings'
import './projection.css'

// One sender per tablet tab. Shared sequence numbers order live frames, drawings and pauses.
function sender(token: string, session: string) {
  const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('')
  let serial = 0
  const headers = () => ({
    'X-Display-Source': id,
    'X-Display-Session': session,
    'X-Display-Sequence': String(++serial),
  })
  async function send(method: 'PUT' | 'POST' | 'DELETE' | 'release', body?: Blob, signal?: AbortSignal) {
    try {
      const res = await fetch('/api/display-frame', {
        method: method === 'release' ? 'DELETE' : method,
        headers: {
          Authorization: 'Bearer ' + token,
          ...headers(),
          ...(method === 'release' ? { 'X-Display-Release': '1' } : {}),
        },
        body,
        signal,
        keepalive: method === 'DELETE' || method === 'release',
        cache: 'no-store',
      })
      return res.ok
    } catch {
      return false
    }
  }
  return { send }
}

export function useProjection(token: string, live: boolean, output?: Output) {
  const [paused, setPaused] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const update = useRef<(() => void) | undefined>(undefined)
  const session = output?.session
  const channel = useMemo(() => (session && token ? sender(token, session) : undefined), [session, token])
  const active = paused ? undefined : channel
  const paint = useCallback(() => {
    update.current?.()
  }, [])

  useEffect(() => {
    if (!channel) return
    const release = () => {
      void channel.send('release')
    }
    const hidden = () => {
      if (document.hidden) release()
    }
    document.addEventListener('visibilitychange', hidden)
    window.addEventListener('pagehide', release)
    return () => {
      document.removeEventListener('visibilitychange', hidden)
      window.removeEventListener('pagehide', release)
      release()
    }
  }, [channel])

  useEffect(() => {
    if (!channel || !paused) return
    const hold = () => {
      if (!document.hidden) void channel.send('DELETE')
    }
    hold()
    const interval = window.setInterval(hold, 2500)
    document.addEventListener('visibilitychange', hold)
    return () => {
      clearInterval(interval)
      document.removeEventListener('visibilitychange', hold)
    }
  }, [channel, paused])

  useEffect(() => {
    const app = root.current
    if (!active || !app) return
    const connection = active
    const stop = new AbortController()
    const screen = monitorFrame(app, schedule)
    let retry = false,
      dirty = false,
      waiting = false,
      timer = 0,
      last = 0
    function schedule() {
      dirty = true
      if (waiting || document.hidden || timer || stop.signal.aborted) return
      timer = window.setTimeout(() => void upload(), Math.max(0, 70 - (performance.now() - last)))
    }
    async function upload() {
      timer = 0
      if (document.hidden || stop.signal.aborted) return
      waiting = true
      dirty = false
      last = performance.now()
      try {
        // A new Mac target must be confirmed on this tablet before it can appear on the monitor.
        if (app?.querySelector('.changed-preview')) {
          retry = !(await connection.send('DELETE', undefined, stop.signal))
          return
        }
        const blob = await screen.capture()
        if (!document.hidden && !stop.signal.aborted && !app?.querySelector('.changed-preview'))
          retry = !blob || !(await connection.send('PUT', blob, stop.signal))
      } catch {
        retry = true
      } finally {
        waiting = false
        if (dirty) schedule()
      }
    }
    // An idle workspace only needs a heartbeat. Retry a failed frame on the next tick.
    async function keep() {
      if (waiting || document.hidden || timer) return
      if (retry || !(await connection.send('POST', undefined, stop.signal))) schedule()
    }
    update.current = schedule
    const interval = window.setInterval(keep, 2500)
    document.addEventListener('visibilitychange', schedule)
    schedule()
    return () => {
      screen.dispose()
      update.current = undefined
      stop.abort()
      clearTimeout(timer)
      clearInterval(interval)
      document.removeEventListener('visibilitychange', schedule)
    }
  }, [active, live])
  return { root, paint, output, paused, toggle: () => setPaused((v) => !v) }
}

export function ProjectionButton({ projection }: { projection: ReturnType<typeof useProjection> }) {
  const { output, paused, toggle } = projection
  if (!output) return null
  const label = paused ? '모니터 표시 재개' : '모니터 표시 일시 정지'
  return (
    <Button
      label={label}
      title={output.name + ' · ' + label}
      icon={paused ? MonitorPlay : MonitorPause}
      className={'projection ' + (paused ? 'paused' : '')}
      onClick={toggle}
    >
      <span>{paused ? '표시 재개' : output.name}</span>
    </Button>
  )
}
