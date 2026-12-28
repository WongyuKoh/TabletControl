export const editorMinimum = { width: 760, height: 520 }

const missing = () => new Error('선택한 모니터를 찾을 수 없습니다. 목록을 새로 고쳐 주세요.')
const failed = () => new Error('TabletControl 창의 위치를 확인하지 못했습니다. 다시 시도하세요.')
const notNormal = () => new Error('최대화 또는 전체 화면을 해제한 뒤 앱 창을 옮겨 주세요.')

export function centeredBounds(bounds, area) {
  if (!(area.width > 0 && area.height > 0)) throw failed()
  const width = Math.min(Math.max(bounds.width, editorMinimum.width), area.width)
  const height = Math.min(Math.max(bounds.height, editorMinimum.height), area.height)
  return {
    x: area.x + Math.floor((area.width - width) / 2),
    y: area.y + Math.floor((area.height - height) / 2),
    width,
    height,
  }
}

function fits(bounds, area) {
  return (
    bounds.x >= area.x &&
    bounds.y >= area.y &&
    bounds.x + bounds.width <= area.x + area.width &&
    bounds.y + bounds.height <= area.y + area.height
  )
}

export function createDisplayBridge(screen, getWindow) {
  const publicIds = new Map()

  function window() {
    const win = getWindow()
    return win && !win.isDestroyed() ? win : undefined
  }

  function connected() {
    const displays = screen.getAllDisplays()
    const unique = new Set()
    const ambiguous = new Set()
    for (const { id } of displays) {
      if (unique.has(id)) ambiguous.add(id)
      unique.add(id)
    }
    return displays.flatMap((display) => {
      const { id } = display
      if (!Number.isInteger(id) || id === -1 || ambiguous.has(id)) return []
      // Electron의 64비트 ID로 산술하지 않는다. 앱 실행 중 연결 순서가 바뀌어도 같은 ID를 돌려준다.
      if (!publicIds.has(id)) publicIds.set(id, publicIds.size + 1)
      const safeId = publicIds.get(id)
      return [{ display, safeId, label: (display.label ?? '').trim() || `모니터 ${safeId}` }]
    })
  }

  function listDisplays() {
    const displays = connected()
    if (!displays.length) return []
    const main = screen.getPrimaryDisplay().id
    const bounds = window()?.getBounds()
    const current = bounds && screen.getDisplayMatching(bounds).id
    return displays.map(({ display, safeId, label }) => ({
      id: safeId,
      name: displays.some((other) => other.safeId !== safeId && other.label === label)
        ? `${label} · ${safeId}`
        : label,
      ...display.bounds,
      main: display.id === main,
      current: display.id === current,
    }))
  }

  return {
    listDisplays,
    get screen() {
      const current = listDisplays().find((display) => display.current)
      return current && { id: current.id, name: current.name }
    },
    async move(id) {
      if (!Number.isSafeInteger(id) || id < 1) throw missing()
      const target = connected().find(({ safeId }) => safeId === id)?.display
      if (!target) throw missing()
      const win = window()
      if (!win) throw failed()
      if (win.isMaximized() || win.isFullScreen()) throw notNormal()
      if (win.isMinimized()) win.restore()
      if (win.isMaximized() || win.isFullScreen()) throw notNormal()
      const area = target.workArea
      const bounds = centeredBounds(win.getBounds(), area)
      // 작은 모니터에서는 기본 최소 크기보다 작업 영역이 우선이다.
      const [minWidth, minHeight] = win.getMinimumSize()
      const width = Math.min(editorMinimum.width, area.width)
      const height = Math.min(editorMinimum.height, area.height)
      const changedMinimum = width !== minWidth || height !== minHeight
      if (changedMinimum) win.setMinimumSize(width, height)
      win.setBounds(bounds)
      const actualBounds = win.getBounds()
      const actual = screen.getDisplayMatching(actualBounds)
      if (actual.id !== target.id && changedMinimum) win.setMinimumSize(minWidth, minHeight)
      if (win.isMinimized() || actual.id !== target.id || !fits(actualBounds, actual.workArea)) throw failed()
    },
  }
}
