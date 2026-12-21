import { useEffect, useRef } from 'react'
import { surface } from './model'

// Camera pixels stay on the tablet. Never navigate to an arbitrary scanned URL.
export function Scanner({ done, fail }: { done: (value: string) => void; fail: (s: string) => void }) {
  const video = useRef<HTMLVideoElement>(null)
  useEffect(() => {
    const player = video.current!
    let stopped = false,
      timer = 0
    let stream: MediaStream | undefined
    function stop() {
      stopped = true
      clearTimeout(timer)
      stream?.getTracks().forEach((t) => t.stop())
      player.srcObject = null
    }
    async function open() {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' } },
        audio: false,
      })
      if (stopped) {
        stop()
        return
      }
      player.srcObject = stream
      await player.play()
      const { default: decode } = await import('jsqr')
      const scale = Math.min(1, 800 / Math.max(player.videoWidth, player.videoHeight))
      const c = surface(player.videoWidth * scale, player.videoHeight * scale)
      const ctx = c.getContext('2d', { willReadFrequently: true })!
      function scan() {
        if (stopped) return
        ctx.drawImage(player, 0, 0, c.width, c.height)
        const qr = decode(ctx.getImageData(0, 0, c.width, c.height).data, c.width, c.height, {
          inversionAttempts: 'dontInvert',
        })
        if (qr?.data.includes('#key=')) {
          stop()
          done(qr.data)
          return
        }
        timer = window.setTimeout(scan, 220)
      }
      scan()
    }
    open().catch(() => {
      if (!stopped) fail('카메라를 열 수 없습니다. 권한을 확인하거나 연결 주소를 붙여넣으세요.')
      stop()
    })
    return stop
  }, [])
  return <video muted playsInline ref={video} style={{ width: '100%', maxHeight: 260 }} />
}
