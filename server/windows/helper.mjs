import childProcess from 'node:child_process'
import os from 'node:os'
import { win32 } from 'node:path'

const MiB = 1024 * 1024
export const deadline = 15_000

export function requireWindows(message) {
  if (os.platform() !== 'win32') throw Object.assign(new Error(message), { code: 'platform' })
}

class HelperError extends Error {}

export function helperError(messages, code) {
  if (typeof code !== 'string' || !Object.hasOwn(messages, code)) code = 'helper'
  return Object.assign(new HelperError(messages[code]), { code })
}

function executable() {
  return win32.join(
    process.env.SystemRoot || 'C:\\Windows',
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'powershell.exe',
  )
}

function args(script, mode, op, params = []) {
  // -File과 개별 인자만 사용한다. 사용자 입력을 PowerShell 코드나 셸 명령으로 해석하지 않는다.
  return [
    '-NoLogo',
    '-NoProfile',
    '-NonInteractive',
    '-STA',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    script,
    '-Mode',
    mode,
    '-Op',
    op,
    ...params,
  ]
}

const decoder = new TextDecoder('utf-8', { fatal: true })
function parse(text) {
  const reply = JSON.parse(text)
  if (!reply || typeof reply !== 'object' || typeof reply.op !== 'string') throw new Error()
  return reply
}

export async function runHelper({ script, mode, failure }, op, timeout = deadline) {
  const text = await new Promise((resolve, reject) => {
    try {
      childProcess.execFile(
        executable(),
        args(script, mode, op),
        {
          windowsHide: true,
          shell: false,
          encoding: 'utf8',
          timeout,
          killSignal: 'SIGKILL',
          maxBuffer: 4 * MiB,
        },
        (error, output) => {
          if (error) reject(failure(error.killed && !error.code ? 'timeout' : 'helper'))
          else resolve(output)
        },
      )
    } catch {
      reject(failure('helper'))
    }
  })
  let reply
  try {
    reply = parse(text)
    if (reply.op !== op) throw new Error()
  } catch {
    throw failure('helper')
  }
  if (Object.hasOwn(reply, 'error')) throw failure(reply.error)
  return reply
}

export function startHelper({ script, mode, failure }, params, { maxLine = 8192, onExit } = {}) {
  let child
  try {
    child = childProcess.spawn(executable(), args(script, mode, 'open', params), {
      windowsHide: true,
      shell: false,
      stdio: ['pipe', 'pipe', 'ignore'],
    })
  } catch {
    throw failure('helper')
  }
  let stopped = false
  let kill
  let chunks = []
  let size = 0
  const pending = new Map()
  const exited = new Promise((resolve) =>
    child.once('close', () => {
      stop(failure('closed'), false)
      clearTimeout(kill)
      resolve()
      onExit?.()
    }),
  )

  function stop(error, terminate = true) {
    if (stopped) return
    stopped = true
    for (const { timer, reject } of pending.values()) {
      clearTimeout(timer)
      reject(error)
    }
    pending.clear()
    chunks = []
    size = 0
    if (terminate) {
      // 먼저 EOF를 보내 창을 닫고 진행 중인 드래그가 버튼을 놓도록 한다.
      kill = setTimeout(() => child.kill('SIGKILL'), 2000)
      child.stdin.end()
    }
  }

  function failed() {
    stop(failure('helper'))
  }
  child.on('error', failed)
  child.stdin.on('error', failed)
  child.stdout.on('error', failed)
  child.stdout.on('data', (chunk) => {
    let offset = 0
    while (!stopped && offset < chunk.length) {
      const end = chunk.indexOf(10, offset)
      const part = chunk.subarray(offset, end === -1 ? chunk.length : end)
      size += part.length
      if (size > maxLine) return failed()
      chunks.push(part)
      if (end === -1) return
      try {
        const reply = parse(decoder.decode(Buffer.concat(chunks, size)))
        chunks = []
        size = 0
        const request = pending.get(reply.op)
        if (!request) return failed()
        if (Object.hasOwn(reply, 'error')) request.reject(failure(reply.error))
        else request.resolve(request.decode(reply))
        clearTimeout(request.timer)
        pending.delete(reply.op)
      } catch (error) {
        stop(error instanceof HelperError ? error : failure('helper'))
      }
      offset = end + 1
    }
  })

  return {
    request(op, { write, decode = (reply) => reply, timeout = deadline, coalesce = false } = {}) {
      if (stopped) return Promise.reject(failure('closed'))
      if (pending.has(op)) return coalesce ? pending.get(op).promise : Promise.reject(failure('input'))
      const request = {
        ...Promise.withResolvers(),
        decode,
        timer: setTimeout(() => stop(failure('timeout')), timeout),
      }
      pending.set(op, request)
      try {
        write?.(child.stdin)
      } catch {
        failed()
      }
      return request.promise
    },
    get stopped() {
      return stopped
    },
    async close() {
      stop(failure('closed'))
      await exited
    },
  }
}
