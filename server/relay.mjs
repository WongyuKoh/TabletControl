import { randomBytes } from 'node:crypto'
import { readFile, realpath, stat } from 'node:fs/promises'
import { createServer } from 'node:http'
import os from 'node:os'
import { extname, isAbsolute, join, relative, sep } from 'node:path'
import { crc32 } from 'node:zlib'
import { createControl, RequestError } from './control.mjs'
import { createTeam } from './team.mjs'
import { createWorkspace } from './workspace.mjs'
import { createDisplay } from './display.mjs'

const t3 = 'com.t3tools.t3code'
const MiB = 1024 * 1024
const contentPolicy = [
  "default-src 'self'",
  "img-src 'self' blob: data:",
  "media-src 'self' blob:",
  "font-src 'self' data:",
  "style-src 'self' 'unsafe-inline'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "object-src 'none'",
].join('; ')

const staticTypes = new Map(
  Object.entries({
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json',
    '.webmanifest': 'application/manifest+json',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.mp4': 'video/mp4',
    '.ico': 'image/x-icon',
    '.woff': 'font/woff',
    '.woff2': 'font/woff2',
  }),
)

function json(res, body, status = 200) {
  const data = JSON.stringify(body)
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.writeHead(status).end(data)
}

function parseByteRange(header, length) {
  const range = /^bytes=[ \t]*(?:(\d+)-(\d*)|-(\d+))$/i.exec(header)
  if (!range) return
  const [, first, last, suffix] = range
  const size = BigInt(length)
  if (suffix !== undefined) {
    const count = BigInt(suffix)
    if (count === 0n) return null
    return [count >= size ? 0 : length - Number(count), length - 1]
  }

  const start = BigInt(first)
  const end = last ? BigInt(last) : size - 1n
  if (last && end < start) return
  if (start >= size) return null
  return [Number(start), end >= size ? length - 1 : Number(end)]
}

async function serveStatic(dist, path, req, res, windows) {
  let name
  try {
    name = path === '/' ? 'index.html' : decodeURIComponent(path)
  } catch {
    throw new RequestError(400, '잘못된 파일 경로입니다.')
  }
  const type = staticTypes.get(extname(name).toLowerCase())
  const missing = new RequestError(404, '파일을 찾을 수 없습니다.')
  if (
    !type ||
    /[\\\0]/.test(name) ||
    (windows && name.includes(':')) ||
    name.split('/').some((part) => part.startsWith('.'))
  )
    throw missing

  try {
    const root = await realpath(dist)
    const file = await realpath(join(root, name))
    // 심볼릭 링크를 따라간 실제 파일도 빌드 디렉터리 안에 있어야 한다.
    const local = relative(root, file)
    if (isAbsolute(local) || local === '..' || local.startsWith('..' + sep) || !(await stat(file)).isFile())
      throw missing
    const bytes = await readFile(file)
    if (type === 'video/mp4') {
      res.setHeader('Accept-Ranges', 'bytes')
      const length = bytes.length
      // If-Range를 검증할 ETag나 수정 시간이 없으면 전체 파일을 보낸다.
      if (req.method === 'GET' && length > 0 && req.headers['if-range'] === undefined) {
        const range = parseByteRange(req.headers.range, length)
        if (range === null)
          return res.writeHead(416, { 'Content-Range': `bytes */${length}`, 'Content-Length': 0 }).end()
        if (range) {
          const [start, end] = range
          return res
            .writeHead(206, {
              'Content-Type': type,
              'Content-Range': `bytes ${start}-${end}/${length}`,
              'Content-Length': end - start + 1,
            })
            .end(bytes.subarray(start, end + 1))
        }
      }
    }
    res.writeHead(200, { 'Content-Type': type, 'Content-Length': bytes.length }).end(bytes)
  } catch (error) {
    if (['ENOENT', 'ENOTDIR', 'EACCES', 'ELOOP'].includes(error.code)) throw missing
    throw error
  }
}

function isLocalHost(req) {
  const ip = req.socket.remoteAddress
  return (
    (ip === '::1' || /^(?:::ffff:)?127\./.test(ip)) &&
    /^(localhost|127\.0\.0\.1)(:\d{1,5})?$/i.test(req.headers.host)
  )
}

function checkOrigin({ headers }, trusted) {
  const site = headers['sec-fetch-site']
  if (
    !headers.host ||
    (headers.origin && headers.origin !== 'http://' + headers.host && headers.origin !== trusted) ||
    (site && site !== 'same-origin' && site !== 'none')
  ) {
    throw new RequestError(403, '다른 사이트에서 보낸 요청은 허용되지 않습니다.')
  }
}

function lanUrls(port, key) {
  const urls = new Set()
  for (const { family, address, internal } of Object.values(os.networkInterfaces()).flat()) {
    if (family !== 'IPv4' || internal || !/^(10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.)/.test(address))
      continue
    urls.add(`http://${address}:${port}${key ? '/#key=' + key : ''}`)
  }
  return [...urls]
}

async function readBody(req, limit, ...types) {
  const type = req.headers['content-type']?.split(';', 1)[0].trim().toLowerCase()
  if (!types.includes(type) || req.headers['content-encoding']) {
    throw new RequestError(415, '지원하지 않는 데이터 형식입니다.')
  }
  const max = limit >= MiB ? limit / MiB + 'MB' : limit + '바이트'
  const tooLarge = new RequestError(413, `요청 크기가 ${max}를 초과합니다.`)
  if (Number(req.headers['content-length']) > limit) throw tooLarge
  const chunks = []
  let size = 0
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length
    if (size > limit) throw tooLarge
    chunks.push(chunk)
  }
  return { type, bytes: Buffer.concat(chunks, size) }
}

const pngSignature = Buffer.from('89504e470d0a1a0a', 'hex')

function isPng(bytes) {
  if (!bytes.subarray(0, 8).equals(pngSignature)) return false
  let hasData = false
  for (let offset = 8; offset + 12 <= bytes.length;) {
    const length = bytes.readUInt32BE(offset)
    const kind = bytes.toString('latin1', offset + 4, offset + 8)
    const end = offset + 8 + length
    if (end + 4 > bytes.length || crc32(bytes.subarray(offset + 4, end)) !== bytes.readUInt32BE(end))
      return false
    if (offset === 8) {
      if (kind !== 'IHDR' || length !== 13) return false
      if (
        !bytes.readUInt32BE(16) ||
        !bytes.readUInt32BE(20) ||
        bytes.readUInt32BE(16) * bytes.readUInt32BE(20) > 16777216
      )
        return false
    }
    if (kind === 'IDAT' && length > 0) hasData = true
    if (kind === 'IEND') return hasData && length === 0 && end + 4 === bytes.length
    offset = end + 4
  }
  return false
}

function isJpeg(bytes) {
  if (bytes.length < 4 || bytes.readUInt16BE(0) !== 0xffd8 || bytes.readUInt16BE(bytes.length - 2) !== 0xffd9)
    return false

  // 첫 스캔까지 마커 길이를 따라가며 프레임 헤더와 화면 크기를 확인한다.
  let hasFrame = false
  let offset = 2
  while (offset + 4 <= bytes.length - 2) {
    if (bytes[offset++] !== 0xff) return false
    while (bytes[offset] === 0xff) offset++
    const marker = bytes[offset++]
    if (offset + 2 > bytes.length - 2) return false
    const length = bytes.readUInt16BE(offset)
    if (length < 2 || offset + length >= bytes.length - 2) return false
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      if (length < 11 || !bytes.readUInt16BE(offset + 3) || !bytes.readUInt16BE(offset + 5)) return false
      if (bytes.readUInt16BE(offset + 3) * bytes.readUInt16BE(offset + 5) > 16777216) return false
      hasFrame = true
    }
    if (marker === 0xda) return hasFrame && length >= 8
    offset += length
  }
  return false
}

async function readImage(req, limit, ...types) {
  const image = await readBody(req, limit, ...types)
  const { type, bytes } = image
  const valid = type === 'image/png' ? isPng(bytes) : isJpeg(bytes)
  if (!valid) throw new RequestError(400, '올바른 이미지 파일이 아닙니다.')
  return image
}

async function readJSON(req, limit = 8192) {
  const { bytes } = await readBody(req, limit, 'application/json')
  try {
    return JSON.parse(bytes.toString())
  } catch {
    throw new RequestError(400, '요청 내용을 확인해 주세요.')
  }
}

async function readWebFiles(req) {
  // multipart 헤더 여유분은 별도로 제한한다. 파일 경로나 서버에 있는 파일은 받지 않는다.
  const { bytes } = await readBody(req, 21 * MiB, 'multipart/form-data')
  const form = await new Response(bytes, {
    headers: { 'Content-Type': req.headers['content-type'] },
  })
    .formData()
    .catch(() => {
      throw new RequestError(400, '파일 선택 내용을 확인해 주세요.')
    })
  const selected = form.getAll('file')
  if (selected.some((file) => !(file instanceof File) || !file.name || /[\\/\x00-\x1f\x7f]/.test(file.name)))
    throw new RequestError(400, '파일 이름을 확인해 주세요.')
  if (selected.length > 20 || selected.reduce((total, file) => total + file.size, 0) > 20 * MiB)
    throw new RequestError(413, '한 번에 파일 20개, 합계 20MB까지 첨부할 수 있습니다.')
  const files = await Promise.all(
    selected.map(async (file) => ({
      name: file.name,
      mimeType: file.type,
      buffer: Buffer.from(await file.arrayBuffer()),
    })),
  )
  return { id: form.get('id'), chooser: form.get('chooser'), files }
}

async function readSettings(req) {
  const { bytes } = await readBody(req, 1024, 'application/json')
  const invalid = new RequestError(400, '공유 및 자동 붙여넣기 설정을 확인해 주세요.')
  let value
  try {
    value = JSON.parse(bytes.toString())
  } catch {
    throw invalid
  }
  if (
    typeof value?.enabled !== 'boolean' ||
    typeof value?.autoPaste !== 'boolean' ||
    (value.pasteTarget !== undefined &&
      (typeof value.pasteTarget !== 'string' || !/^[A-Za-z0-9.-]{1,255}$/.test(value.pasteTarget))) ||
    Object.keys(value).some((key) => !['enabled', 'autoPaste', 'pasteTarget'].includes(key))
  )
    throw invalid
  return value
}

const newKey = () => randomBytes(32).toString('base64url')

export function createRelay(options) {
  return createServer(createHandler(options))
}

export function createHandler({
  dist,
  paste,
  pasteText,
  listPasteTargets,
  preview,
  guestPort,
  pairings,
  updates,
  appUpdate,
  origin,
  lan = true,
  controllers = {},
  displays,
  platform = process.platform,
}) {
  const windows = platform === 'win32'
  const hostName = windows ? 'Windows' : 'Mac'
  const team = createTeam(isPng)
  const workspace = createWorkspace(isPng)
  const control = createControl({ ...controllers, platform })
  const display = createDisplay(displays)
  const output = () =>
    displays?.appWindow
      ? { desktop: true, screenId: displays.appWindow.screen?.id }
      : { output: display.info }
  let rendering = false
  const local = (req) => req.socket.localPort !== guestPort && isLocalHost(req)
  const hostKey = newKey()
  // Never restore the QR secret, invites, control sessions or automatic paste.
  let guestKey = pairings?.size ? newKey() : undefined
  const workspaceId = newKey()
  let autoPaste = false
  let pasteTarget
  let apps = new Map()
  const destination = () => (autoPaste ? (pasteTarget?.id ?? t3) : 'clipboard')
  const pasteSettings = () => ({ autoPaste, ...(pasteTarget && { pasteTarget }) })
  let frame
  let nextRevision = 0
  let currentRevision = 0
  let attaching = false
  let nextAttach = 0

  function session(req) {
    if (!local(req)) return { role: 'guest' }
    return {
      role: 'host',
      token: hostKey,
      ...(updates && { updates: updates.manifest }),
      ...(appUpdate && { appUpdate: appUpdate.snapshot() }),
      urls: lan ? lanUrls(guestPort || req.socket.localPort, guestKey) : [],
      ...(guestPort ? { guestPort, origin: origin || '', pairKey: guestKey } : {}),
      ...(control.info ? { control: control.info } : {}),
      enabled: Boolean(guestKey),
      ...pasteSettings(),
      ...output(),
    }
  }

  function authorize(req, hostOnly = false) {
    const token = /^Bearer +([\w-]+)$/i.exec(req.headers.authorization)?.[1]
    if (token === hostKey && local(req)) return { host: true }
    const participant = team.member(token)
    const remembered = req.socket.localPort === guestPort && pairings?.has(token)
    if (!guestKey || (token !== guestKey && !participant && !remembered))
      throw new RequestError(401, '인증 키가 없거나 만료되었습니다.')
    if (hostOnly) throw new RequestError(403, '호스트만 사용할 수 있습니다.')
    // Participants have an explicit allowlist, including when new routes are added.
    if (
      participant &&
      ![
        'GET /api/status',
        'GET /api/frame',
        'GET /api/team',
        'GET /api/board',
        'GET /api/layers',
        'PUT /api/layers',
      ].includes(req.method + ' ' + req.url.split('?', 1)[0])
    )
      throw new RequestError(403, '참여자는 화면 보기, 캡처와 내 레이어 편집만 가능합니다.')
    return { host: false, participant, deviceKey: remembered ? token : undefined }
  }

  function clearFrame() {
    frame = undefined
    currentRevision = ++nextRevision
  }

  async function handle(req, res) {
    const path = req.url.split('?', 1)[0]
    if (!path.startsWith('/api/')) {
      if (req.method !== 'GET' && req.method !== 'HEAD')
        throw new RequestError(405, '허용되지 않는 요청입니다.')
      return serveStatic(dist, path, req, res, windows)
    }
    checkOrigin(req, req.socket.localPort === guestPort ? origin : undefined)
    const route = `${req.method} ${path}`
    const tabletPort = req.socket.localPort === guestPort
    if (
      updates &&
      tabletPort &&
      (req.method === 'GET' || req.method === 'HEAD') &&
      path.startsWith('/api/updates/install/')
    )
      return updates.download(req, res, path)
    if (route === 'GET /api/session') return json(res, session(req))
    const pairingPort = pairings && req.socket.localPort === guestPort
    if (route === 'GET /api/pairing' && pairingPort) return json(res, { serverId: pairings.serverId })
    const { host, participant, deviceKey } = authorize(
      req,
      [
        'GET /api/invitations',
        'POST /api/invitations',
        'DELETE /api/invitations',
        'POST /api/choose-app',
        'GET /api/paste-targets',
        'GET /api/windows',
        'POST /api/control',
        'PUT /api/control',
        'DELETE /api/control',
        'DELETE /api/web-session',
        'POST /api/preview',
        'POST /api/session',
        'POST /api/updates/link',
        'GET /api/app-update',
        'POST /api/app-update',
        'PUT /api/frame',
        'DELETE /api/frame',
      ].includes(route),
    )

    const isTablet = !host && !participant
    const query = new URLSearchParams(req.url.slice(req.url.indexOf('?') + 1))
    const connection = guestKey
    function checkConnection() {
      if (!connection || connection !== guestKey) throw new RequestError(409, '기기 연결을 다시 확인하세요.')
    }
    async function readShared(limit) {
      const data = await readJSON(req, limit)
      authorize(req)
      checkConnection()
      return data
    }
    async function readWorkspace(limit) {
      const data = await readShared(limit)
      // 연결을 기억한 태블릿과 달리 작업 버전은 서버를 다시 시작할 때 초기화된다.
      if (deviceKey && data?.workspaceId !== workspaceId)
        throw new RequestError(409, `${hostName}에서 새 작업을 불러오는 중입니다.`)
      return data
    }
    switch (route) {
      case 'POST /api/updates/link':
        if (!updates || !guestPort) throw new RequestError(404, '설치 파일이 없습니다.')
        return json(res, updates.issue())
      case 'GET /api/updates':
        if (!updates || (!host && !tabletPort)) throw new RequestError(404, '업데이트 정보가 없습니다.')
        return json(res, updates.manifest)
      case 'GET /api/app-update':
        if (!appUpdate) throw new RequestError(404, '업데이트 정보를 사용할 수 없습니다.')
        return json(res, appUpdate.snapshot())
      case 'POST /api/app-update':
        if (!appUpdate) throw new RequestError(404, '업데이트 정보를 사용할 수 없습니다.')
        return json(res, appUpdate.install())
      case 'POST /api/updates/tablet-link':
      case 'GET /api/updates/android.apk':
        if (!updates || !tabletPort || !isTablet)
          throw new RequestError(403, '메인 태블릿에서만 업데이트할 수 있습니다.')
        if (req.method === 'POST') {
          if (req.headers['transfer-encoding'] || Number(req.headers['content-length']) > 0)
            throw new RequestError(400, '설치 주소는 요청 본문 없이 발급하세요.')
          return json(res, updates.issueTablet(deviceKey))
        }
        return updates.download(req, res)
      case 'POST /api/pairing':
        if (!pairingPort || !isTablet || deviceKey)
          throw new RequestError(403, `${hostName}의 메인 QR 코드로만 등록할 수 있습니다.`)
        return json(res, pairings.register())
      case 'DELETE /api/pairing':
        if (!deviceKey) throw new RequestError(403, '등록한 기기에서만 연결을 지울 수 있습니다.')
        pairings.remove(deviceKey)
        updates?.revokeTablet(deviceKey)
        return json(res, { ok: true })
      case 'POST /api/choose-app':
        try {
          return json(res, await controllers.chooseApp())
        } catch (e) {
          throw new RequestError(
            400,
            typeof e?.message === 'string' &&
            /^(?:[가-힣]|Mac |macOS |Windows\b)/.test(e.message) &&
            !/[\r\n]/.test(e.message)
              ? e.message.slice(0, 200)
              : `${hostName}에서 연결할 앱을 선택하세요.`,
          )
        }
      case 'GET /api/team':
        return json(res, team.summary(participant))
      case 'GET /api/invitations':
        return json(res, team.invitation(query.get('id')))
      case 'POST /api/invitations':
        return json(res, team.invite((await readShared())?.name))
      case 'DELETE /api/invitations':
        team.revoke((await readShared())?.id)
        return res.writeHead(204).end()
      case 'POST /api/board':
        return json(res, team.start(await readShared(64 * MiB)))
      case 'DELETE /api/board':
        team.stop((await readShared())?.id)
        return res.writeHead(204).end()
      case 'GET /api/board':
        return json(res, team.base(query.get('id')))
      case 'GET /api/layers':
        return json(res, team.layers(query.get('board'), query.get('owner')))
      case 'PUT /api/layers':
        return json(res, team.update(await readShared(16 * MiB), participant))
      case 'GET /api/workspace': {
        checkConnection()
        const state = await workspace.read(query, host, res)
        if (res.destroyed) return
        authorize(req)
        checkConnection()
        if (!state) return res.writeHead(204).end()
        return json(res, state)
      }
      case 'PUT /api/workspace':
        return json(res, workspace.update(await readWorkspace(64 * MiB), host))
      case 'PUT /api/workspace-preview':
        workspace.updatePreview(await readWorkspace(8 * MiB))
        return res.writeHead(204).end()
      case 'POST /api/text': {
        if (attaching) throw new RequestError(429, '이전 붙여넣기가 끝나면 다시 시도하세요.')
        attaching = true
        try {
          const data = await readShared(48 * 1024)
          const value = data?.text
          if (
            typeof value !== 'string' ||
            !value.trim() ||
            [...value].length > 8000 ||
            !value.isWellFormed() ||
            value.includes('\0')
          )
            throw new RequestError(400, '요청 문구를 8,000자 이내로 작성하세요.')
          if (data.autoPaste !== autoPaste || (autoPaste && destination() !== t3))
            throw new RequestError(409, '붙여넣기 설정을 확인하세요. 문구는 T3 Code에만 입력할 수 있습니다.')
          try {
            return json(res, await pasteText(value, { autoPaste }))
          } catch {
            throw new RequestError(500, `문구를 ${hostName}에 복사하지 못했습니다.`)
          }
        } finally {
          attaching = false
        }
      }
      case 'GET /api/displays': {
        const screens = await display.list()
        authorize(req)
        return json(res, screens)
      }
      case 'POST /api/display': {
        const data = !connection && displays?.appWindow ? await readJSON(req) : await readShared()
        if (connection !== guestKey) throw new RequestError(409, '기기 연결을 다시 확인하세요.')
        const selected = await display.open(data?.id)
        return selected ? json(res, selected) : res.writeHead(204).end()
      }
      case 'DELETE /api/display': {
        const data = await readShared()
        if (!data?.session) throw new RequestError(400, '모니터 표시 상태를 확인하세요.')
        await display.stop(data.session)
        return res.writeHead(204).end()
      }
      case 'DELETE /api/display-frame':
      case 'POST /api/display-frame':
      case 'PUT /api/display-frame': {
        if (!isTablet) throw new RequestError(403, '연결된 태블릿에서만 표시할 수 있습니다.')
        const send = display.ticket(req.headers)
        const stale = new RequestError(409, '모니터가 다른 화면을 표시 중이거나 연결이 종료되었습니다.')
        if (!send) throw stale
        const image =
          req.method === 'PUT' ? await readImage(req, 5 * MiB, 'image/jpeg', 'image/png') : undefined
        authorize(req)
        const mode =
          req.method === 'POST'
            ? 'keep'
            : req.method === 'DELETE' && req.headers['x-display-release'] === '1'
              ? 'release'
              : 'update'
        if (!send(mode, image)) throw stale
        return res.writeHead(204).end()
      }
      case 'GET /api/paste-targets': {
        try {
          const running = await listPasteTargets()
          apps = new Map(running.filter((app) => app.id !== t3).map(({ id, name }) => [id, { id, name }]))
          return json(res, [...apps.values()])
        } catch {
          throw new RequestError(
            503,
            `실행 중인 앱을 확인하지 못했습니다. 자동 붙여넣기를 끄면 ${hostName}에 복사할 수 있습니다.`,
          )
        }
      }
      case 'GET /api/windows':
        return json(res, await control.windows())
      case 'DELETE /api/web-session': {
        const data = await readJSON(req)
        if (control.pending || control.info?.kind === 'web')
          throw new RequestError(409, '웹 조작을 종료한 뒤 다시 시도하세요.')
        if (!controllers.clearWebSession) throw new RequestError(404, '웹 로그인 저장소가 없습니다.')
        await controllers.clearWebSession(data?.url)
        return res.writeHead(204).end()
      }
      case 'POST /api/control': {
        const key = guestKey
        const spec = await readJSON(req)
        if (!key || key !== guestKey) throw new RequestError(409, '기기 연결을 먼저 시작하세요.')
        const info = await control.start(spec, [req.socket.localPort, guestPort], true)
        clearFrame()
        return json(res, info)
      }
      case 'PUT /api/control':
      case 'DELETE /api/control': {
        const data = await readJSON(req)
        control.renew(data?.id)
        if (req.method === 'DELETE') control.stop()
        return res.writeHead(204).end()
      }
      case 'POST /api/input': {
        const data = await readJSON(req)
        authorize(req)
        await control.input(data)
        return res.writeHead(204).end()
      }
      case 'POST /api/web-files': {
        const { id, chooser, files } = await readWebFiles(req)
        authorize(req)
        await control.input({ id, chooser }, files)
        return res.writeHead(204).end()
      }
      case 'POST /api/preview': {
        if (rendering) throw new RequestError(429, '이미 화면을 불러오고 있습니다.')
        rendering = true
        try {
          const { bytes } = await readBody(req, 4096, 'application/json')
          const image = await preview(JSON.parse(bytes.toString()), [req.socket.localPort, guestPort])
          res.writeHead(200, { 'Content-Type': 'image/png' }).end(image)
          return
        } catch (error) {
          if (error instanceof RequestError) throw error
          throw new RequestError(
            400,
            `웹 화면을 불러오지 못했습니다. ${hostName}의 localhost 주소와 Chrome 설치 여부를 확인해 주세요.`,
          )
        } finally {
          rendering = false
        }
      }
      case 'POST /api/session': {
        const settings = await readSettings(req)
        const wanted = settings.pasteTarget ?? t3
        const selected =
          wanted === t3
            ? undefined
            : (apps.get(wanted) ?? (pasteTarget?.id === wanted ? pasteTarget : undefined))
        if (settings.enabled && wanted !== t3 && !selected)
          throw new RequestError(400, `${hostName}에서 앱 목록을 불러와 받을 앱을 선택하세요.`)
        if (!settings.enabled) {
          pairings?.clear()
          updates?.clear()
        }
        pasteTarget = settings.enabled ? selected : undefined
        autoPaste = settings.autoPaste
        if (!settings.enabled || !guestKey) {
          clearFrame()
          control.stop()
          void display.stop()
          team.reset()
          workspace.reset()
          guestKey = settings.enabled ? newKey() : undefined
        }
        return json(res, session(req))
      }
      case 'GET /api/status':
        if (participant) return json(res, { sharing: true, participant })
        return json(res, {
          sharing: Boolean(guestKey),
          ...pasteSettings(),
          ...output(),
          ...(deviceKey
            ? { remembered: true, workspaceId }
            : pairingPort && isTablet
              ? { pairable: true, workspaceId }
              : {}),
        })
      case 'PUT /api/frame': {
        if (control.info || control.pending) throw new RequestError(409, '먼저 직접 조작을 종료하세요.')
        const revision = ++nextRevision
        const image = await readImage(req, 15 * MiB, 'image/jpeg', 'image/png')
        // 업로드 도중 화면이 지워졌거나 더 최신 화면이 도착했다면 되살리지 않는다.
        if (revision < currentRevision) throw new RequestError(409, '공유 화면이 변경되었습니다.')
        currentRevision = revision
        frame = { ...image, etag: `"${revision}"` }
        return res.writeHead(204).end()
      }
      case 'DELETE /api/frame':
        clearFrame()
        return res.writeHead(204).end()
      case 'GET /api/frame': {
        const source = control.info
          ? await control.frame(query.get('live') === '1', req.headers['if-none-match'])
          : frame
        authorize(req)
        // Only the tablet's composed workspace goes to the monitor, never the source alone.
        if (!source) return res.writeHead(204).end()
        if (source.stream) res.setHeader('X-Frame-Stream', '1')
        if (source.info && !source.info.viewOnly && !participant) {
          res.setHeader('X-Control-Id', source.info.id)
          res.setHeader('X-Control-Kind', source.info.kind)
          res.setHeader('X-Control-Device', source.info.device)
          if (source.web) res.setHeader('X-Web-State', encodeURIComponent(JSON.stringify(source.web)))
        }
        res.setHeader('ETag', source.etag)
        const tags = req.headers['if-none-match']?.split(',').map((tag) => tag.trim().replace(/^W\//, ''))
        if (tags?.includes(source.etag) || tags?.includes('*')) return res.writeHead(304).end()
        return res
          .writeHead(200, { 'Content-Type': source.type, 'Content-Length': source.bytes.length })
          .end(source.bytes)
      }
      case 'POST /api/attach': {
        if (attaching || performance.now() < nextAttach) {
          res.setHeader('Retry-After', '1')
          throw new RequestError(429, '잠시 후 다시 첨부해 주세요.')
        }
        const expected = req.headers['x-attachment-target'] ?? destination()
        attaching = true
        try {
          const { bytes } = await readImage(req, 20 * MiB, 'image/png')
          authorize(req) // 업로드 중 공유가 중단되면 태블릿의 첨부도 취소한다.
          if (expected !== destination())
            throw new RequestError(
              409,
              '이미지를 받을 앱이 바뀌었습니다. 대상 이름을 확인한 뒤 다시 첨부하세요.',
            )
          nextAttach = performance.now() + 1000
          return json(
            res,
            await Promise.resolve(
              paste(bytes, { autoPaste, ...(autoPaste && pasteTarget && { target: pasteTarget }) }),
            ).catch(() => {
              throw new RequestError(
                500,
                `${hostName} 클립보드 복사에 실패했습니다. ${hostName}의 로그인 상태를 확인하거나 PNG로 저장하세요.`,
              )
            }),
          )
        } finally {
          attaching = false
        }
      }
      default:
        throw new RequestError(404, '요청한 기능을 찾을 수 없습니다.')
    }
  }

  function handler(req, res) {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    res.setHeader('Content-Security-Policy', contentPolicy)
    handle(req, res).catch((error) => {
      if (!req.complete) res.setHeader('Connection', 'close')
      req.resume()
      if (error instanceof RequestError) return json(res, { message: error.message }, error.status)
      json(res, { message: '요청을 처리하지 못했습니다.' }, 500)
    })
  }
  handler.shutdown = () => {
    guestKey = undefined
    workspace.reset()
    return Promise.all([control.stop(), display.stop()])
  }
  return handler
}
