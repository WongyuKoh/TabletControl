import { createHash, randomBytes } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { RequestError } from './control.mjs'

const secret = () => randomBytes(32).toString('base64url')
const digest = (key) => createHash('sha256').update(key).digest('base64url')
const valid = (key) => typeof key === 'string' && /^[\w-]{43}$/.test(key)
const limit = 64

export function createPairings(directory) {
  const file = join(directory, 'devices.json')
  let serverId = secret()
  let devices = new Set()
  try {
    const data = JSON.parse(readFileSync(file, 'utf8'))
    if (
      !valid(data?.serverId) ||
      !Array.isArray(data.devices) ||
      data.devices.length > limit ||
      !data.devices.every(valid)
    )
      throw new SyntaxError()
    serverId = data.serverId
    devices = new Set(data.devices)
  } catch (error) {
    if (error instanceof SyntaxError) console.warn('저장한 태블릿 연결 정보를 읽을 수 없어 연결을 껐습니다.')
    else if (error.code !== 'ENOENT') throw error
  }

  // Registration and revocation are infrequent. Commit the whole small set before acknowledging either.
  function save(next) {
    const temporary = file + '.' + secret()
    try {
      mkdirSync(directory, { recursive: true, mode: 0o700 })
      writeFileSync(temporary, JSON.stringify({ serverId, devices: [...next] }), {
        mode: 0o600,
        flag: 'wx',
        flush: true,
      })
      renameSync(temporary, file)
      devices = next
    } catch {
      rmSync(temporary, { force: true })
      throw new RequestError(500, 'Mac에 연결 정보를 저장할 수 없습니다. 저장 공간과 폴더 권한을 확인하세요.')
    }
  }

  return {
    serverId,
    get size() {
      return devices.size
    },
    has: (key) => valid(key) && devices.has(digest(key)),
    register() {
      if (devices.size >= limit)
        throw new RequestError(
          409,
          '저장할 수 있는 기기 수를 초과했습니다. Mac에서 연결을 해제하고 다시 시작하세요.',
        )
      const key = secret()
      save(new Set(devices).add(digest(key)))
      return { key, serverId }
    },
    remove(key) {
      const next = new Set(devices)
      if (next.delete(digest(key))) save(next)
    },
    clear() {
      if (devices.size) save(new Set())
    },
  }
}
