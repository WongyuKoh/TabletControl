import { createRoot } from 'react-dom/client'
import '@fontsource-variable/manrope/index.css'
import './style.css'
import { App } from './App'
import { nativeTablet, returnToScanner, tabletStartup } from './Link'
import { restore } from './model'
import { type Device, devices, example } from './example'

const root = createRoot(document.getElementById('root')!)
function TabletConnection({ failed = false }: { failed?: boolean }) {
  return (
    <div className="workspace-loading" role={failed ? 'alert' : 'status'}>
      <p>
        {failed ? '편집기를 열지 못했습니다. Mac의 연결 상태와 QR 코드를 확인하세요.' : 'Mac에 연결하는 중…'}
      </p>
      <button className="primary action" onClick={returnToScanner}>
        {failed ? '다시 연결' : '연결 취소'}
      </button>
    </div>
  )
}
if (import.meta.env.PROD && !nativeTablet && 'serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch(() => console.warn('오프라인 실행을 준비하지 못했습니다.'))
}
async function boot() {
  if (nativeTablet) root.render(<TabletConnection />)
  const tablet = await tabletStartup()
  const value = localStorage.getItem('device') as Device
  const device = Object.hasOwn(devices, value)
    ? value
    : innerWidth / innerHeight < 0.58
      ? 'phone'
      : innerWidth / innerHeight < 0.92
        ? 'tablet'
        : 'web'
  let warn: string | undefined
  const doc =
    (await restore(tablet?.workKey).catch(() => {
      warn = '저장된 작업을 복구할 수 없어 예시 화면을 열었습니다.'
    })) ?? (await example(device))
  root.render(<App initial={{ doc, device }} warn={warn} tablet={tablet} />)
}
boot().catch(() =>
  root.render(
    nativeTablet ? (
      <TabletConnection failed />
    ) : (
      <p style={{ color: 'white' }}>
        편집기를 열지 못했습니다. 브라우저의 사이트 저장 권한과 네트워크를 확인한 뒤 새로고침하세요.
      </p>
    ),
  ),
)
