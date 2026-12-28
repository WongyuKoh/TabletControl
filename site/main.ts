import '@fontsource-variable/manrope'
import './style.css'
import { normalizeConnectTarget, type ConnectTarget } from './connect-target.mjs'
import { readQrCode } from './qr-scanner'

const form = document.querySelector<HTMLFormElement>('#connect-form')!
const address = document.querySelector<HTMLInputElement>('#address')!
const addressAlert = document.querySelector('#address-alert')!
const targetPreview = document.querySelector<HTMLElement>('#target-preview')!
const targetOrigin = document.querySelector('#target-origin')!
const connect = document.querySelector<HTMLButtonElement>('#connect')!
const qrOpen = document.querySelector<HTMLButtonElement>('#qr-open')!
const qrClose = document.querySelector<HTMLButtonElement>('#qr-close')!
const qrStatus = document.querySelector('#qr-status')!
const qrAlert = document.querySelector('#qr-alert')!
const scanner = document.querySelector<HTMLElement>('#scanner')!
const video = document.querySelector<HTMLVideoElement>('#qr-video')!
let activeScan: AbortController | undefined

const errorMessage = {
  empty: '호스트에서 복사한 연결 주소를 입력하세요.',
  format: '연결 주소 형식이 올바르지 않습니다. 호스트에서 복사한 주소 전체를 붙여넣으세요.',
  'http-host':
    'HTTP는 localhost, 127.0.0.1, [::1] 또는 사설 IPv4 주소만 지원합니다. 외부 연결에는 HTTPS를 사용하세요.',
  'https-host':
    'HTTPS 주소의 도메인이나 IP를 확인하세요. 로컬 연결에는 호스트가 제공한 로컬 HTTP 주소를 사용하세요.',
}

function previewTarget(target?: ConnectTarget) {
  targetOrigin.textContent = target?.ok ? target.origin : ''
  targetPreview.hidden = !target?.ok
}

function clearFeedback() {
  address.removeAttribute('aria-invalid')
  addressAlert.textContent = ''
  qrStatus.textContent = ''
  qrAlert.textContent = ''
}

function closeScanner() {
  activeScan?.abort()
  activeScan = undefined
  scanner.hidden = true
  qrOpen.setAttribute('aria-expanded', 'false')
  qrStatus.textContent = ''
}

function clearAddress() {
  address.value = ''
  previewTarget()
  clearFeedback()
}

address.addEventListener('input', () => {
  if (activeScan) closeScanner()
  clearFeedback()
  previewTarget(normalizeConnectTarget(address.value))
})

form.addEventListener('submit', (event) => {
  event.preventDefault()
  closeScanner()
  clearFeedback()
  const target = normalizeConnectTarget(address.value)
  if (!target.ok) {
    previewTarget()
    address.setAttribute('aria-invalid', 'true')
    addressAlert.textContent = errorMessage[target.reason]
    address.focus()
    return
  }

  if (saveHost.checked) {
    if (!writeHosts([target.origin, ...savedHosts().filter((item) => item !== target.origin)])) return
    saveHost.checked = false
  }
  // 키는 호스트로 이동하는 URL의 프래그먼트로만 전달한다.
  clearAddress()
  window.location.assign(target.href)
})

async function openScanner() {
  clearFeedback()
  if (location.protocol !== 'https:' || !window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    qrAlert.textContent =
      'QR 스캔에는 HTTPS와 카메라를 지원하는 브라우저가 필요합니다. 연결 주소를 붙여넣으세요.'
    return
  }

  const controller = new AbortController()
  activeScan = controller
  scanner.hidden = false
  qrOpen.setAttribute('aria-expanded', 'true')
  qrStatus.textContent = '카메라를 여는 중입니다.'
  qrClose.focus()

  try {
    const value = await readQrCode(video, controller.signal, () => {
      qrStatus.textContent = '호스트에 표시된 QR 코드를 카메라에 맞추세요.'
    })
    if (activeScan !== controller) return
    closeScanner()

    const target = normalizeConnectTarget(value)
    if (!target.ok) {
      qrAlert.textContent =
        '올바른 TabletControl 연결 QR 코드가 아닙니다. 호스트에서 복사한 주소를 붙여넣으세요.'
      address.focus()
      return
    }
    address.value = target.href
    previewTarget(target)
    qrStatus.textContent = target.hasKey
      ? 'QR 코드를 읽었습니다. 호스트 주소를 확인하고 연결하기를 누르세요.'
      : 'QR 코드에 연결 키가 없습니다. 태블릿에서는 호스트의 전체 연결 주소를 사용하세요.'
    connect.focus()
  } catch {
    if (activeScan !== controller) return
    closeScanner()
    qrAlert.textContent = 'QR 코드를 읽지 못했습니다. 카메라 권한을 확인하거나 연결 주소를 붙여넣으세요.'
    address.focus()
  }
}

qrOpen.addEventListener('click', () => {
  if (activeScan) closeScanner()
  else void openScanner()
})

function cancelScan() {
  closeScanner()
  qrOpen.focus()
}

qrClose.addEventListener('click', cancelScan)
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && activeScan) cancelScan()
})
window.addEventListener('pagehide', () => {
  closeScanner()
  clearAddress()
})

connect.disabled = false
qrOpen.disabled = false

const saveHost = document.querySelector<HTMLInputElement>('#save-host')!
const hostList = document.querySelector<HTMLElement>('#saved-hosts')!
const hostKey = 'tabletcontrol.hosts.v1'

function savedHosts(): string[] {
  try {
    const values: unknown = JSON.parse(localStorage.getItem(hostKey) ?? '[]')
    if (!Array.isArray(values)) return []
    return values.filter((value) => {
      if (typeof value !== 'string') return false
      const target = normalizeConnectTarget(value)
      return target.ok && target.origin === value
    })
  } catch {
    return []
  }
}

function writeHosts(hosts: string[]) {
  try {
    localStorage.setItem(hostKey, JSON.stringify(hosts))
    renderHosts()
    return true
  } catch {
    addressAlert.textContent =
      '컴퓨터 목록을 변경할 수 없습니다. 브라우저의 저장 권한을 확인하거나 저장을 해제하고 연결하세요.'
    return false
  }
}

function renderHosts() {
  hostList.replaceChildren()
  for (const origin of savedHosts()) {
    const row = document.createElement('div')
    const link = document.createElement('a')
    link.href = origin
    link.textContent = origin
    const remove = document.createElement('button')
    remove.type = 'button'
    remove.textContent = '삭제'
    remove.setAttribute('aria-label', origin + ' 목록에서 삭제')
    remove.onclick = () => {
      writeHosts(savedHosts().filter((item) => item !== origin))
    }
    row.append(link, remove)
    hostList.append(row)
  }
}
window.addEventListener('pageshow', renderHosts)
window.addEventListener('storage', renderHosts)
renderHosts()
