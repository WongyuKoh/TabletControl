import { randomUUID } from 'node:crypto'
import { RequestError } from './control.mjs'

// Chrome의 기본 팝업은 첫 요청 전에 격리할 수 없다. 새 탭의 주소만 받아
// 서버가 원래 페이지와 같은 정책을 적용한 다음 탐색한다.
export function interceptTabs(child) {
  const open = window.open.bind(window)
  let requestId = 0
  const request = (url, features = '') => {
    if (!navigator.userActivation.isActive) return null
    const target = URL.parse(url, document.baseURI)
    if (!target) return null
    const id = ++requestId
    let closed = false
    const finish = () => {
      closed = true
    }
    window.tabletOpenTab(target.href, id).then(finish, finish)
    if (target.origin !== location.origin || /\b(noopener|noreferrer)\b/i.test(features)) return null
    // 주소가 있는 새 탭은 자동으로 앞으로 온다. 차단으로 오인해 원래 화면까지
    // 이동하는 사이트를 위해 포커스와 닫기만 지원하고 페이지 객체는 노출하지 않는다.
    return {
      focus() {},
      get closed() {
        return closed
      },
      close() {
        if (!closed) void window.tabletCloseTab(id)
      },
    }
  }
  window.open = (url, name, features) => {
    if (['_self', '_top', '_parent'].includes(name?.toLowerCase())) return open(url, name, features)
    return url ? request(url, features) : null
  }
  window.addEventListener('click', (event) => {
    if (event.defaultPrevented || event.button !== 0) return
    const link = event
      .composedPath()
      .find((el) => el instanceof HTMLAnchorElement || el instanceof HTMLAreaElement)
    if (!link || !link.hasAttribute('href') || link.hasAttribute('download')) return
    const target = link.target || document.querySelector('base[target]')?.target
    if (!target || ['_self', '_top', '_parent'].includes(target.toLowerCase())) return
    if (target !== '_blank' && (target === window.name || window.frames[target])) return
    event.preventDefault()
    request(link.href)
  })
  if (child && window === top) window.close = () => void window.tabletCloseTab()
}

export function filePicker(update) {
  let pending
  function reset() {
    if (!pending) return
    void pending.chooser
      .element()
      .dispose()
      .catch(() => {})
    pending = undefined
    update(undefined)
  }
  return {
    reset,
    async open(chooser, client) {
      reset()
      const id = randomUUID()
      const entry = { id, chooser }
      pending = entry
      const element = chooser.element()
      const attributes = await element
        .evaluate((el) => ({
          accept: el.accept.slice(0, 512),
          connected: el.isConnected,
        }))
        .catch(() => null)
      if (pending !== entry) return
      if (!attributes) return reset()
      entry.connected = attributes.connected
      update({ id, client, multiple: chooser.isMultiple(), accept: attributes.accept })
    },
    async choose(id, files) {
      if (!pending || pending.id !== id)
        throw new RequestError(409, '파일 선택 요청이 만료되었습니다. 첨부 버튼을 다시 누르세요.')
      const { chooser, connected } = pending
      if (!chooser.isMultiple() && files.length > 1) throw new RequestError(400, '파일을 하나만 선택하세요.')
      pending = undefined
      update(undefined)
      const element = chooser.element()
      try {
        // 취소하면 기존 파일 목록과 change 이벤트를 그대로 둔다.
        if (!files.length) return await element.dispatchEvent('cancel', { bubbles: true })
        // 버튼을 누른 순간에만 input을 만들어 DOM에 붙이지 않고 사용하는 사이트도 있다.
        if (
          !(await element.evaluate(
            (el, attached) => (!attached || el.isConnected) && !el.disabled,
            connected,
          ))
        )
          throw Error()
        await chooser.setFiles(files, { timeout: 10000 })
      } catch {
        throw new RequestError(409, '파일을 전달하지 못했습니다. 첨부 버튼을 다시 누르세요.')
      } finally {
        await element.dispose().catch(() => {})
      }
    },
  }
}
