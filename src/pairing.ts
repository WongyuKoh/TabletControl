// Native apps keep the device credential in the OS keystore. Their web views and
// invitation tabs only need a key for reloading the current window.
export const nativeTablet = /\bTabletControlTablet\/1\.0\b/.test(navigator.userAgent)
export type Pairing = { key: string; serverId: string }
const valid = (key: unknown) => typeof key === 'string' && /^[\w-]{43}$/.test(key)
export function isPairing(value: unknown): value is Pairing {
  const item = value as Partial<Pairing> | null
  return valid(item?.key) && valid(item?.serverId)
}

function storedPairing() {
  if (nativeTablet) return
  const raw = localStorage.getItem('paired')
  if (!raw) return
  // Upgrade the previous browser's temporary QR key only after validating it.
  if (valid(raw)) return { key: raw, serverId: '' }
  try {
    const saved = JSON.parse(raw)
    if (isPairing(saved)) return saved
  } catch {
    /* Ignore incomplete storage. */
  }
}

const fragment = new URLSearchParams(location.hash.slice(1)).get('key')
if (fragment) history.replaceState(null, '', location.pathname)
const previous = storedPairing()
export const initialKey = fragment || sessionStorage.getItem('paired') || previous?.key || ''
export const restoring = !!previous?.serverId && previous.key === initialKey

export function savedServerId(key: string) {
  const stored = storedPairing()
  return stored?.key === key ? stored.serverId : undefined
}

export function forgetKey(key: string) {
  if (sessionStorage.getItem('paired') === key) sessionStorage.removeItem('paired')
  if (storedPairing()?.key === key) localStorage.removeItem('paired')
}

export function remember(key: string, device?: Pairing) {
  if (device && !nativeTablet) {
    localStorage.setItem('paired', JSON.stringify({ key: device.key, serverId: device.serverId }))
    sessionStorage.removeItem('paired')
    return device.key
  }
  if (nativeTablet || !savedServerId(key)) {
    if (storedPairing()?.key === key) localStorage.removeItem('paired')
    sessionStorage.setItem('paired', key)
  }
  return key
}

export function returnToScanner() {
  if (!nativeTablet) return
  sessionStorage.removeItem('paired')
  window.location.assign('tabletcontrol://connect')
}
