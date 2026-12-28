import { randomUUID, randomBytes } from 'node:crypto'
import { RequestError } from './control.mjs'

const main = { id: 'main', name: '메인' }
const bad = () => new RequestError(400, '공유할 화면과 레이어 형식을 확인하세요.')
const stale = () => new RequestError(409, '공동 편집 화면이 변경되었습니다. 다시 열어 주세요.')
const line = ['pen', 'marker', 'eraser', 'arrow', 'line', 'ruler']
const image = ['image', 'bucket', 'mosaic']
const primitiveKinds = [...line, ...image, 'text', 'ellipse', 'rect']
const styledKinds = ['line', 'arrow', 'rect', 'ellipse']
const lineStyles = ['solid', 'dashed', 'dotted']
const finite = (n) => Number.isFinite(n) && Math.abs(n) <= 1e6
const string = (v, limit) => typeof v === 'string' && v.length <= limit
const validLayerId = (id) => string(id, 96) && /^[\w-]+$/.test(id)

// Only canvas PNGs and bounded, editable shape data cross the client boundary.
export function picture(input, validPng) {
  const { src, width, height } = input ?? {}
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width < 1 ||
    height < 1 ||
    width > 4096 ||
    height > 4096 ||
    width * height > 8500000 ||
    typeof src !== 'string' ||
    !src.startsWith('data:image/png;base64,')
  )
    throw bad()
  const bytes = Buffer.from(src.slice(22), 'base64')
  if (!validPng(bytes) || bytes.readUInt32BE(16) !== width || bytes.readUInt32BE(20) !== height) throw bad()
  return { src: 'data:image/png;base64,' + bytes.toString('base64'), width, height }
}

export function validateLayers(list, validPng) {
  if (!Array.isArray(list) || list.length > 1000) throw bad()
  let itemsLeft = 10000
  let pointsLeft = 120000
  let pixelsLeft = 12000000

  function layerFields(item, ids) {
    const { id, name, kind, x, y, w, h, originalW, originalH, angle, opacity, size, color } = item ?? {}
    if (
      !validLayerId(id) ||
      ids.has(id) ||
      (item.rectangular !== undefined && (kind !== 'eraser' || typeof item.rectangular !== 'boolean')) ||
      !string(name, 512) ||
      ![x, y, w, h, originalW, originalH, angle, opacity, size].every(finite) ||
      Math.min(w, h, originalW, originalH, size) <= 0 ||
      size > 200 ||
      opacity < 0 ||
      opacity > 1 ||
      !string(color, 7) ||
      !/^#[a-f0-9]{6}$/i.test(color)
    )
      throw bad()
    ids.add(id)
    const result = { id, name, kind, x, y, w, h, originalW, originalH, angle, opacity, size, color }
    for (const key of ['hidden', 'locked', 'fill', 'pressure']) result[key] = item[key] === true
    return result
  }

  function primitive(item, ids, inDrawing = false) {
    const result = layerFields(item, ids)
    const { kind, points, text, targetLayerId } = item
    if (!primitiveKinds.includes(kind)) throw bad()
    if (item.skewX !== undefined) {
      if (!finite(item.skewX) || kind === 'ruler') throw bad()
      result.skewX = item.skewX
    }
    if (styledKinds.includes(kind)) {
      const { lineStyle, dashGap } = item
      if (lineStyle !== undefined) {
        if (!lineStyles.includes(lineStyle)) throw bad()
        result.lineStyle = lineStyle
      }
      if (dashGap !== undefined) {
        if (!Number.isInteger(dashGap) || dashGap < 1 || dashGap > 100) throw bad()
        result.dashGap = dashGap
      }
    }
    if (kind === 'ruler' && (inDrawing || targetLayerId !== undefined || points?.length !== 2)) throw bad()
    if (targetLayerId !== undefined) {
      if (!validLayerId(targetLayerId)) throw bad()
      result.targetLayerId = targetLayerId
    }
    if (item.rectangular) {
      if (!inDrawing || points !== undefined) throw bad()
      result.rectangular = true
    } else if (line.includes(kind)) {
      if (
        !Array.isArray(points) ||
        !points.length ||
        (pointsLeft -= points.length) < 0 ||
        points.some((p) => !Array.isArray(p) || p.length !== 3 || !p.every(finite) || p[2] < 0 || p[2] > 1)
      )
        throw bad()
      if (kind === 'ruler') {
        const [start, end] = points
        if (start[0] === end[0] && start[1] === end[1]) throw bad()
      }
      result.points = points
    } else if (image.includes(kind)) {
      const asset = picture(item.asset, validPng)
      if ((pixelsLeft -= asset.width * asset.height) < 0) throw bad()
      result.asset = asset
    } else if (kind === 'text') {
      if (!string(text, 500)) throw bad()
      result.text = text
    }
    return result
  }

  const ids = new Set()
  return list.map((item) => {
    if (item?.kind !== 'drawing') return primitive(item, ids)
    const result = layerFields(item, ids)
    if (!Array.isArray(item.items) || (itemsLeft -= item.items.length) < 0) throw bad()
    const childIds = new Set()
    result.items = item.items.map((child) => primitive(child, childIds, true))
    return result
  })
}

export function validateBoard(name, device) {
  if (!string(name, 512) || !['web', 'desktop', 'tablet', 'phone', 'original'].includes(device)) throw bad()
}

export function createTeam(validPng) {
  const guests = new Map()
  const members = () => [main, ...guests.values()]
  let board
  const group = (id) => board?.groups.get(id) ?? { version: 0, layers: [] }
  function current(id) {
    if (!board || board.id !== id) throw stale()
    return board
  }
  return {
    reset() {
      guests.clear()
      board = undefined
    },
    member: (token) => guests.get(token),
    invite(name) {
      if (!string(name, 24) || !name.trim() || /[\p{Cc}\p{Bidi_Control}]/u.test(name))
        throw new RequestError(400, '참여자 이름을 24자 이내로 입력하세요.')
      name = name.trim()
      if (members().some((m) => m.name === name)) throw new RequestError(409, '이미 사용 중인 이름입니다.')
      if (guests.size >= 8) throw new RequestError(409, '참여자는 최대 8명까지 초대할 수 있습니다.')
      const key = randomBytes(32).toString('base64url')
      const member = { id: randomUUID(), name }
      guests.set(key, member)
      return { ...member, key }
    },
    invitation(id) {
      for (const [key, guest] of guests) if (guest.id === id) return { ...guest, key }
      throw new RequestError(404, '이미 초대가 해제되었습니다.')
    },
    revoke(id) {
      for (const [key, guest] of guests) {
        if (guest.id === id) {
          guests.delete(key)
          board?.groups.delete(id)
          return
        }
      }
      throw new RequestError(404, '이미 초대가 해제되었습니다.')
    },
    summary(member = main) {
      return {
        self: member.id,
        people: members().map((person) => {
          const { version, layers } = group(person.id)
          return { ...person, version, count: layers.length }
        }),
        ...(board && { board: { id: board.id, name: board.name, device: board.device } }),
      }
    },
    start(data) {
      if (board) throw new RequestError(409, '기존 공동 편집을 종료한 후 다시 시작하세요.')
      const { base, name, device, layers } = data ?? {}
      validateBoard(name, device)
      board = {
        id: randomUUID(),
        name,
        device,
        base: picture(base, validPng),
        groups: new Map([[main.id, { version: 1, layers: validateLayers(layers, validPng) }]]),
      }
      return this.summary()
    },
    stop(id) {
      current(id)
      board = undefined
    },
    base: (id) => current(id).base,
    layers(id, owner) {
      current(id)
      if (!members().some((person) => person.id === owner)) throw stale()
      return group(owner)
    },
    update(data, member = main) {
      const { board: id, version, layers } = data ?? {}
      const { groups } = current(id)
      if (Object.keys(data).some((key) => !['board', 'version', 'layers'].includes(key))) throw bad()
      if (version !== group(member.id).version)
        throw new RequestError(
          409,
          '다른 기기에서 내 레이어를 수정했습니다. PNG를 저장하고 공동 편집을 다시 여세요.',
        )
      groups.set(member.id, { version: version + 1, layers: validateLayers(layers, validPng) })
      return { version: version + 1 }
    },
  }
}
