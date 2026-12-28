import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import { EventEmitter } from 'node:events'
import { readFile } from 'node:fs/promises'
import { win32 } from 'node:path'
import { fileURLToPath } from 'node:url'
import { crc32 } from 'node:zlib'
import test from 'node:test'
import { listPasteTargets, paste, pasteText } from '../server/paste.mjs'
import { readWindowsClipboard } from '../server/windows/clipboard.mjs'

const script = fileURLToPath(new URL('../server/windows/clipboard.ps1', import.meta.url))
const powershell = win32.join(
  process.env.SystemRoot || 'C:\\Windows',
  'System32',
  'WindowsPowerShell',
  'v1.0',
  'powershell.exe',
)
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
)

function paddedPng(size) {
  const text = Buffer.alloc(size - png.length, 0x78)
  text.writeUInt32BE(text.length - 12)
  text.write('tEXtNote\0', 4, 'ascii')
  text.writeUInt32BE(crc32(text.subarray(4, -4)), text.length - 4)
  return Buffer.concat([png.subarray(0, -12), text, png.subarray(-12)])
}

function fakePowerShell(t, response = 'copied') {
  const calls = []
  t.mock.method(childProcess, 'execFile', (file, args, options, callback) => {
    const call = { file, args, options }
    calls.push(call)
    const stdin = new EventEmitter()
    stdin.end = (data) => {
      call.data = data
      queueMicrotask(() => callback(null, response))
    }
    return { stdin }
  })
  return calls
}

test('Windows PNG·UTF-8 텍스트는 PowerShell 표준 입력으로 전달하고 다른 앱에 키를 보내지 않는다', async (t) => {
  const calls = fakePowerShell(t)
  const image = await paste(png, {
    platform: 'win32',
    autoPaste: true,
    target: { id: 'com.example.editor', name: '편집기' },
  })
  assert.deepEqual(image, {
    status: 'copied',
    message: 'Windows 클립보드에 이미지를 복사했습니다. 원하는 입력창에서 Ctrl+V로 붙여넣으세요.',
  })
  const text = await pasteText(' 한글 👋\n두 줄 ', { platform: 'win32', autoPaste: true })
  assert.match(text.message, /Windows 클립보드에 텍스트.*Ctrl\+V/)
  assert.deepEqual(await listPasteTargets({ platform: 'win32' }), [])
  assert.equal(calls.length, 2)
  for (const [index, call] of calls.entries()) {
    assert.equal(call.file, powershell)
    assert.deepEqual(call.args, [
      '-NoProfile',
      '-NonInteractive',
      '-STA',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      script,
      index === 0 ? 'copy-png' : 'copy-text',
    ])
    assert.equal(call.options.shell, false)
    assert.equal(call.options.windowsHide, true)
    assert.equal(call.options.encoding, 'utf8')
    assert.equal(call.options.timeout, 12000)
    assert.equal(call.options.maxBuffer, 4096)
    assert.equal(
      call.data.toString('base64'),
      (index === 0 ? png : Buffer.from(' 한글 👋\n두 줄 ')).toString('base64'),
    )
  }
})

test('20MB PNG를 표준 입력에 그대로 전달하고 한도를 넘으면 실행하지 않는다', async (t) => {
  const calls = fakePowerShell(t)
  const image = paddedPng(20 * 1024 * 1024)
  assert.equal((await paste(image, { platform: 'win32' })).status, 'copied')
  assert.equal(calls[0].data.length, image.length)
  assert.equal(calls[0].data.compare(image), 0)
  await assert.rejects(
    paste(Buffer.concat([image.subarray(0, -12), Buffer.alloc(1), image.subarray(-12)]), {
      platform: 'win32',
    }),
    /20MB/,
  )
  assert.equal(calls.length, 1)
})

test('Windows 복사 실패와 잘못된 PNG는 안전한 한국어 문구로 거절한다', async (t) => {
  const calls = fakePowerShell(t, 'invalid')
  await assert.rejects(paste(png, { platform: 'win32' }), /올바른 PNG/)
  await assert.rejects(pasteText('텍스트', { platform: 'win32' }), /Windows 클립보드/)
  t.mock.method(childProcess, 'execFile', (_file, _args, _options, callback) => {
    const stdin = new EventEmitter()
    stdin.end = () => callback(Error('내부 경로와 명령행'))
    return { stdin }
  })
  await assert.rejects(pasteText('텍스트', { platform: 'win32' }), {
    message: 'Windows 클립보드에 텍스트를 복사하지 못했습니다. Windows의 로그인 상태를 확인해 주세요.',
  })
  assert.equal(calls.length, 2)
})

test('Windows 클립보드 읽기는 변경 번호와 텍스트·PNG만 반환한다', async (t) => {
  const calls = fakePowerShell(t, JSON.stringify({ change: '42', text: ' 한글 👋\n두 줄 ' }))
  assert.deepEqual(await readWindowsClipboard('41'), { change: '42', text: ' 한글 👋\n두 줄 ' })
  assert.equal(calls[0].data, undefined)
  assert.equal(calls[0].args.at(-1), '41')
  assert.equal(calls[0].options.maxBuffer, 28 * 1024 * 1024)
  for (const since of ['mark', '42']) {
    fakePowerShell(t, JSON.stringify({ change: '42' }))
    assert.deepEqual(await readWindowsClipboard(since), { change: '42' })
  }
  fakePowerShell(t, JSON.stringify({ change: '42', png: png.toString('base64') }))
  assert.deepEqual(await readWindowsClipboard(), { change: '42', png: png.toString('base64') })
  for (const response of ['{"change":-1}', '{"change":"42\\n진단"}', '내부 진단']) {
    fakePowerShell(t, response)
    await assert.rejects(readWindowsClipboard())
  }
})

test('Windows PowerShell 5.1 스크립트는 UTF-8 BOM을 사용하고 명령행·임시 파일을 쓰지 않는다', async () => {
  const source = await readFile(script, 'utf8')
  assert.equal(source.charCodeAt(0), 0xfeff)
  assert.match(source, /\[Console\]::OpenStandardInput\(\)\.CopyTo\(\$payload\)/)
  assert.match(source, /\[Console\]::OpenStandardOutput\(\)/)
  assert.match(source, /GetClipboardSequenceNumber/)
  assert.match(source, /MaxJsonLength = 28MB/)
  assert.match(source, /ReadPng/)
  assert.match(source, /\[System\.Drawing\.Image\]::FromStream\(\$payload, \$false, \$true\)/)
  assert.doesNotMatch(source, /Invoke-Expression|New-TemporaryFile|BinaryFormatter|Set-Content|Out-File/)
})

test('Windows PowerShell 5.1 파서가 배포용 스크립트를 읽는다', { skip: process.platform !== 'win32' }, () => {
  const parse = `
    $tokens = $null
    $errors = $null
    [System.Management.Automation.Language.Parser]::ParseFile($env:TABLET_CLIPBOARD_SCRIPT, [ref]$tokens, [ref]$errors) | Out-Null
    if ($errors) { throw ($errors -join "\n") }
  `
  childProcess.execFileSync(
    powershell,
    ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(parse, 'utf16le').toString('base64')],
    { env: { ...process.env, TABLET_CLIPBOARD_SCRIPT: script }, timeout: 10000, windowsHide: true },
  )
})

// 실제 시스템 클립보드를 바꾸므로 일회용 대화형 Windows 환경에서만 켠다.
test(
  'Windows 클립보드에 복사한 한글·PNG를 실제로 다시 읽는다',
  {
    skip: process.platform !== 'win32' || process.env.TABLET_TEST_WINDOWS_CLIPBOARD !== '1',
    timeout: 45000,
  },
  async () => {
    const text = ' 한글 👋\r\n두 줄 '
    assert.equal((await pasteText(text, { autoPaste: true })).status, 'copied')
    const mark = await readWindowsClipboard('mark')
    assert.deepEqual(await readWindowsClipboard(mark.change), mark)
    assert.deepEqual(await readWindowsClipboard(), { ...mark, text })
    const image = paddedPng(20 * 1024 * 1024)
    assert.equal((await paste(image, { autoPaste: true })).status, 'copied')
    const result = await readWindowsClipboard(mark.change)
    assert.notEqual(result.change, mark.change)
    assert.equal(Buffer.from(result.png, 'base64').compare(image), 0)
  },
)
