/** @typedef {{ ok: true, origin: string, href: string, hasKey: boolean } | { ok: false, reason: 'empty' | 'format' | 'http-host' | 'https-host' }} ConnectTarget */

const addressShape = /^(\[[0-9a-fA-F:.]+\]|[^:/?#\[\]]+)(?::([0-9]{1,5}))?\/?(?:#(key=[A-Za-z0-9_-]{43}))?$/

/** @param {string} host */
function ipv4Parts(host) {
  const parts = host.split('.')
  return parts.length === 4 &&
    parts.every((part) => /^(0|[1-9][0-9]{0,2})$/.test(part) && Number(part) <= 255)
    ? parts.map(Number)
    : null
}

/** @param {number[] | null} ip */
function isPrivateIpv4(ip) {
  return (
    !!ip &&
    (ip[0] === 10 || (ip[0] === 172 && ip[1] >= 16 && ip[1] <= 31) || (ip[0] === 192 && ip[1] === 168))
  )
}

/** @param {string} host */
function isHttpHost(host) {
  return host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || isPrivateIpv4(ipv4Parts(host))
}

/** 공개 주소 형식만 확인한다. DNS나 서버에 접속하지 않는다. @param {string} host */
function isHttpsHost(host) {
  const ip = ipv4Parts(host)
  if (ip) {
    const [first, second] = ip
    return (
      first > 0 &&
      first < 224 &&
      first !== 127 &&
      !isPrivateIpv4(ip) &&
      !(first === 169 && second === 254) &&
      !(first === 100 && second >= 64 && second <= 127)
    )
  }
  if (host.startsWith('[')) return /^\[[23][0-9a-f]{3}:/.test(host)

  const domain = host.endsWith('.') ? host.slice(0, -1) : host
  const labels = domain.split('.')
  return (
    domain.length <= 253 &&
    labels.length > 1 &&
    !/\.(localhost|local|internal|home\.arpa)$/.test(domain) &&
    labels.every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))
  )
}

/** @param {string} input @returns {ConnectTarget} */
export function normalizeConnectTarget(input) {
  const value = input.trim()
  if (!value) return { ok: false, reason: 'empty' }
  if (/[\s\u0000-\u001f\u007f-\u009f\\%@]/.test(value)) return { ok: false, reason: 'format' }

  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(value)
  const explicit = scheme?.[1].toLowerCase()
  if (explicit && explicit !== 'http' && explicit !== 'https') return { ok: false, reason: 'format' }

  // URL() 정규화 전에 원문을 검사한다. 경로, 빈 쿼리/프래그먼트도 자동으로 고치지 않는다.
  const match = addressShape.exec(scheme ? value.slice(scheme[0].length) : value)
  if (!match) return { ok: false, reason: 'format' }
  const [, rawHost, port, fragment] = match
  if (port !== undefined && Number(port) === 0) return { ok: false, reason: 'format' }

  const host = rawHost.toLowerCase()
  const protocol = explicit ?? (isHttpHost(host) ? 'http' : 'https')
  let url
  try {
    url = new URL(`${protocol}://${host}${port ? `:${port}` : ''}/`)
  } catch {
    return { ok: false, reason: 'format' }
  }
  // 축약·8/16진수·전각 숫자 등 다른 표기로 IPv4 검사를 우회하지 않게 한다.
  if (ipv4Parts(url.hostname) && url.hostname !== host) return { ok: false, reason: 'format' }
  if (protocol === 'http' && !isHttpHost(host)) return { ok: false, reason: 'http-host' }
  if (protocol === 'https' && !isHttpsHost(url.hostname)) return { ok: false, reason: 'https-host' }

  return {
    ok: true,
    origin: url.origin,
    href: `${url.origin}/${fragment ? `#${fragment}` : ''}`,
    hasKey: Boolean(fragment),
  }
}
