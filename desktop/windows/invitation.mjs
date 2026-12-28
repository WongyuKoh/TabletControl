import { isIP } from 'node:net'

const invalid = () => new Error('받은 참여자 초대 링크 전체를 붙여넣으세요.')
const address = /^(https?):\/\/(\[[\da-fA-F:.]+\]|[\da-zA-Z.-]+)(?::([1-9]\d{0,4}))?\/#key=[\da-zA-Z_-]{43}$/

function isInvitationHost(host, https) {
  if (host === 'localhost' || host === '[::1]') return true
  if (isIP(host) === 4)
    return https || /^(127\.0\.0\.1$|10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)/.test(host)
  if (!https || host.length > 253) return false
  if (host.startsWith('[')) return isIP(host.slice(1, -1)) === 6
  const labels = host.split('.')
  return (
    /^[a-z]/.test(labels.at(-1)) &&
    labels.every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))
  )
}

export function parseInvitation(value) {
  if (typeof value !== 'string' || value.length > 512) throw invalid()
  // URL의 정규화 전에 검사해 축약 IPv4, 이스케이프, 빈 쿼리와 경로 우회를 허용하지 않는다.
  const match = address.exec(value)
  if (!match || match[0] !== value) throw invalid()
  const [, scheme, host, port] = match
  if (Number(port) > 65535 || !isInvitationHost(host.toLowerCase(), scheme === 'https')) throw invalid()
  const url = URL.parse(value)
  if (!url) throw invalid()
  return url
}

export function isSameWebOrigin(value, origin) {
  const url = typeof value === 'string' && URL.parse(value)
  return Boolean(
    url &&
    ['http:', 'https:'].includes(url.protocol) &&
    !url.username &&
    !url.password &&
    url.origin === origin,
  )
}

export function isGuestResource(value, origin) {
  const url = URL.parse(value)
  return (
    isSameWebOrigin(value, origin) ||
    url?.protocol === 'data:' ||
    (url?.protocol === 'blob:' && url.origin === origin)
  )
}

// Electron 45의 네이티브 탐색 경고는 실패한 URL에 프래그먼트까지 넣는다.
export function redactInvitationWarning(warning, type) {
  return type === 'electron' &&
    typeof warning === 'string' &&
    warning.startsWith('Failed to load URL: ') &&
    warning.includes('#key=')
    ? '참여자 초대 화면을 열지 못했습니다.'
    : warning
}

async function readStatus(response, url) {
  const type = response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase()
  // Electron session.fetch가 만든 Response는 url이 비어 있다.
  if (response.status !== 200 || (response.url && response.url !== url) || type !== 'application/json') {
    await response.body?.cancel()
    return
  }
  const reader = response.body?.getReader()
  if (!reader) return
  const chunks = []
  let length = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return JSON.parse(Buffer.concat(chunks, length).toString('utf8'))
      length += value.byteLength
      if (length > 4096) return
      chunks.push(value)
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
}

export async function verifyInvitation(invitation, fetch, signal) {
  async function read(path, key) {
    const url = new URL(path, invitation).href
    return readStatus(
      await fetch(url, {
        redirect: 'error',
        credentials: 'omit',
        cache: 'no-store',
        signal,
        headers: key ? { Authorization: `Bearer ${key}` } : undefined,
      }),
      url,
    )
  }
  try {
    // 관리자 포트나 리디렉션 대상에 키를 보내지 않는다. 태블릿 메인 키도 거절한다.
    if ((await read('/api/session'))?.role !== 'guest') return false
    const participant = (await read('/api/status', invitation.hash.slice('#key='.length)))?.participant
    return Boolean(
      typeof participant?.id === 'string' &&
      participant.id &&
      participant.id !== 'main' &&
      typeof participant.name === 'string' &&
      participant.name,
    )
  } catch {
    return false
  }
}
