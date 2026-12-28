const maxFrameSize = 800
const scanIntervalMs = 200
const scanTimeoutMs = 30_000

export async function readQrCode(video: HTMLVideoElement, signal: AbortSignal, onReady: () => void) {
  let stream: MediaStream | undefined
  function releaseCamera() {
    stream?.getTracks().forEach((track) => track.stop())
    if (video.srcObject === stream) video.srcObject = null
  }

  signal.addEventListener('abort', releaseCamera, { once: true })
  try {
    const { default: decode } = await import('jsqr')
    signal.throwIfAborted()
    stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' } },
      audio: false,
    })
    signal.throwIfAborted()
    video.srcObject = stream
    await video.play()
    signal.throwIfAborted()
    onReady()

    const frame = document.createElement('canvas')
    const context = frame.getContext('2d', { willReadFrequently: true })
    if (!context) throw new Error('Camera frames are unavailable')

    const deadline = performance.now() + scanTimeoutMs
    while (!signal.aborted && performance.now() < deadline) {
      if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && video.videoWidth && video.videoHeight) {
        const scale = Math.min(1, maxFrameSize / Math.max(video.videoWidth, video.videoHeight))
        const width = Math.max(1, Math.round(video.videoWidth * scale))
        const height = Math.max(1, Math.round(video.videoHeight * scale))
        if (frame.width !== width) frame.width = width
        if (frame.height !== height) frame.height = height
        context.drawImage(video, 0, 0, width, height)
        const qr = decode(context.getImageData(0, 0, width, height).data, width, height)
        if (qr) return qr.data
      }
      await new Promise((resolve) => window.setTimeout(resolve, scanIntervalMs))
    }
    signal.throwIfAborted()
    throw new Error('QR scan timed out')
  } finally {
    signal.removeEventListener('abort', releaseCamera)
    releaseCamera()
  }
}
