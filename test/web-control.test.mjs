import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { describe, test } from 'node:test'
import { openWeb } from '../server/web-control.mjs'

async function serve(t, handler, sockets = []) {
  const server = createServer(handler).listen(0, '127.0.0.1')
  server.on('upgrade', (req, socket) => {
    sockets.push(req.url)
    socket.end()
  })
  await once(server, 'listening')
  t.after(() => server.close())
  return 'http://127.0.0.1:' + server.address().port
}

// 브라우저의 DOM이나 디버그 포트를 노출하지 않고 테스트 페이지가 관찰한 이벤트만 받는다.
const emptyClipboard = async () => ({ change: '0' })
async function app(
  t,
  device,
  html,
  { request, blockedPorts = [], sockets, readClipboard = emptyClipboard } = {},
) {
  const events = []
  const url = await serve(
    t,
    (req, res) => {
      if (req.url.startsWith('/event?')) {
        events.push(JSON.parse(decodeURIComponent(req.url.slice(7))))
        return res.writeHead(204).end()
      }
      if (request?.(req.url, res)) return
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(`<!doctype html>
      <script>
        function report(...args) {
          fetch('/event?' + encodeURIComponent(JSON.stringify(args)), { method: 'POST', keepalive: true })
        }
      </script>
      ${html}`)
    },
    sockets,
  )
  const web = await openWeb({ url, device }, blockedPorts, readClipboard)
  t.after(() => web.close())
  async function take(name) {
    const index = () => events.findIndex(([type]) => type === name)
    await t.waitFor(() => assert.notEqual(index(), -1, name + ' 이벤트가 없습니다.'), {
      timeout: 3500,
      interval: 10,
    })
    return events.splice(index(), 1)[0].slice(1)
  }
  return { web, take }
}

function jpegSize(bytes) {
  assert.ok(Buffer.isBuffer(bytes))
  assert.equal(bytes.readUInt16BE(), 0xffd8)
  assert.equal(bytes.readUInt16BE(bytes.length - 2), 0xffd9)
  const marker = bytes.indexOf(Buffer.from([0xff, 0xc0]))
  assert.ok(marker > 0)
  return [bytes.readUInt16BE(marker + 7), bytes.readUInt16BE(marker + 5)]
}

test('잘못된 URL과 기기, 관리·태블릿 포트와 기본 포트를 Chrome 실행 전에 거절한다', async () => {
  for (const url of [
    '잘못된 주소',
    'file:///invalid',
    'http://127.0.0.2/',
    'http://user:password@localhost:3000',
    'http://localhost:4173',
    'http://127.0.0.1:4174',
    'http://[::1]',
    'https://localhost:443',
  ]) {
    await assert.rejects(openWeb({ url, device: 'web' }, [4173, 4174, 80, 443]), /localhost 웹 주소/)
  }
  await assert.rejects(openWeb({ url: 'http://localhost:3000', device: 'unknown' }, []), /기기/)
})

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
test(
  'Mac 전용 테스트 보드에서 변경 번호, 원문 공백과 PNG·TIFF를 읽는다',
  { skip: process.platform !== 'darwin' },
  () => {
    const source = readFileSync(new URL('../server/read-clipboard.js', import.meta.url), 'utf8')
    const script =
      source.split('function run(')[0] +
      `
    function run() {
      const board = $.NSPasteboard.pasteboardWithUniqueName
      try {
        board.clearContents
        board.setStringForType($(' 한글 👋\\n두 줄\\n '), $.NSPasteboardTypeString)
        const mark = snapshot(board, 'mark')
        const unchanged = snapshot(board, mark.change)
        const text = snapshot(board, 'read')
        board.clearContents
        const data = $.NSData.alloc.initWithBase64EncodedStringOptions($('${png}'), 0)
        board.setDataForType(data, $.NSPasteboardTypePNG)
        const image = snapshot(board, mark.change)
        board.clearContents
        board.setDataForType($.NSBitmapImageRep.imageRepWithData(data).TIFFRepresentation, $.NSPasteboardTypeTIFF)
        const tiff = snapshot(board, image.change)
        return JSON.stringify({ mark, unchanged, text, image, tiff })
      } finally { board.releaseGlobally }
    }
  `
    const { mark, unchanged, text, image, tiff } = JSON.parse(
      execFileSync('/usr/bin/osascript', ['-l', 'JavaScript'], {
        input: script,
        encoding: 'utf8',
        timeout: 5000,
      }),
    )
    assert.deepEqual(Object.keys(mark), ['change'])
    assert.deepEqual(unchanged, mark)
    assert.equal(text.text, ' 한글 👋\n두 줄\n ')
    assert.equal(image.png, png)
    assert.ok(tiff.png.startsWith('iVBORw0KGgo'))
  },
)

const chrome = existsSync('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')
describe('Mac Chrome에서 localhost 직접 조작', { concurrency: true, skip: !chrome }, () => {
  test('같은 페이지에서 기기를 전환하면 반응형 CSS와 DPR, 터치 좌표가 함께 바뀐다', async (t) => {
    const { web, take } = await app(
      t,
      'web',
      `
      <meta name="viewport" content="width=device-width, initial-scale=1">
      <style>
        body { --layout: wide }
        @media (max-width:1100px) { body { --layout: medium } }
        @media (max-width:600px) { body { --layout: small } }
      </style>
      <textarea style="font-size:18px"></textarea>
      <script>
        const field = document.querySelector('textarea')
        field.focus()
        history.pushState({}, '', '/draft?step=2')
        onpointerdown = e => report('point', location.pathname + location.search, field.value,
          innerWidth, innerHeight, devicePixelRatio, navigator.maxTouchPoints,
          getComputedStyle(document.body).getPropertyValue('--layout').trim(),
          e.pointerType, e.clientX, e.clientY)
      </script>`,
    )
    await web.input({ type: 'text', text: '작성 중' })
    for (const [device, width, height, dpr, layout] of [
      ['phone', 390, 844, 2, 'small'],
      ['tablet', 1024, 1366, 2, 'medium'],
      ['desktop', 1440, 900, 1, 'wide'],
      ['web', 1440, 900, 1, 'wide'],
    ]) {
      await web.input({ type: 'device', device })
      const [bytes] = await Promise.all([web.frame(), web.input({ type: 'tap', x: 0.5, y: 0.5 })])
      assert.deepEqual(jpegSize(bytes), [width * dpr, height * dpr])
      assert.deepEqual(await take('point'), [
        '/draft?step=2',
        '작성 중',
        width,
        height,
        dpr,
        dpr === 2 ? 1 : 0,
        layout,
        dpr === 2 ? 'touch' : 'mouse',
        width / 2,
        height / 2,
      ])
    }
    await assert.rejects(web.input({ type: 'device', device: 'original' }), /웹 입력/)
  })

  test('화면을 반복해서 받아도 입력 포커스와 한국어·키 입력 상태가 유지된다', async (t) => {
    const { web, take } = await app(
      t,
      'desktop',
      `
      <style>textarea { position:fixed; inset:0; width:100%; height:100% }</style>
      <textarea></textarea>
      <script>
        const field = document.querySelector('textarea')
        field.oninput = () => report('input', field.value)
        field.ondblclick = () => report('double')
        field.oncontextmenu = e => { e.preventDefault(); report('secondary') }
        field.onpointerup = e => report('up', e.clientX, e.clientY)
      </script>`,
    )
    const center = { x: 0.5, y: 0.5 }
    const before = await web.frame()
    assert.deepEqual(jpegSize(before), [1440, 900])
    await web.input({ type: 'tap', ...center })
    assert.deepEqual(await take('up'), [720, 450])
    await Promise.all([web.frame(), web.input({ type: 'text', text: '서울' })])
    assert.deepEqual(await take('input'), ['서울'])
    await web.input({ type: 'key', key: 'ArrowLeft' })
    await web.input({ type: 'key', key: 'Backspace' })
    assert.deepEqual(await take('input'), ['울'])
    await web.frame()
    await web.input({ type: 'text', text: '겨' })
    assert.deepEqual(await take('input'), ['겨울'])
    assert.ok(!before.equals(await web.frame()))
    await web.input({ type: 'drag', ...center, toX: 0.75, toY: 0.8, duration: 80 })
    assert.deepEqual(await take('up'), [1080, 720])
    await web.input({ type: 'double', ...center })
    await take('double')
    await web.input({ type: 'secondary', ...center })
    await take('secondary')
    for (const event of [
      { type: 'key', key: 'Meta+V' },
      { type: 'shortcut', key: 'Meta+V' },
      { type: 'shortcut', key: 'quit' },
      { type: 'tap', x: -0.1, y: 1 },
      { type: 'drag', ...center, toX: NaN, toY: 1, duration: 30 },
      { type: 'scroll', ...center, dx: Infinity, dy: 0 },
      { type: 'text', text: 42 },
      { type: 'unknown' },
    ])
      await assert.rejects(web.input(event), /웹 입력/)
    await Promise.all([web.close(), web.close()])
    await assert.rejects(web.frame(), /종료/)
    await assert.rejects(web.input({ type: 'tap', ...center }), /종료/)
  })

  test('웹 세션 안에서 여러 줄을 복사·잘라내기·붙여넣기하고 실행 취소·다시 실행한다', async (t) => {
    const original = '한글\n두 줄'
    const { web, take } = await app(
      t,
      'desktop',
      `
      <meta name="viewport" content="width=device-width, initial-scale=1">
      <textarea style="font-size:18px">${original}</textarea>
      <script>
        const field = document.querySelector('textarea')
        field.focus()
        let previous = field.value
        field.oninput = () => {
          if (field.value !== previous) report('input', field.value)
          previous = field.value
        }
        field.onpaste = e => report('paste', e.clipboardData.getData('text/plain'))
        field.onkeydown = e => report('key-' + e.key)
      </script>`,
    )
    const shortcut = (key) => web.input({ type: 'shortcut', key })
    await shortcut('selectAll')
    await shortcut('copy')
    await web.input({ type: 'device', device: 'phone' })
    await web.input({ type: 'key', key: 'ArrowRight' })
    await shortcut('paste')
    assert.deepEqual(await take('paste'), [original])
    assert.deepEqual(await take('input'), [original + original])
    await shortcut('undo')
    assert.deepEqual(await take('input'), [original])
    await shortcut('redo')
    assert.deepEqual(await take('input'), [original + original])
    await shortcut('selectAll')
    await shortcut('cut')
    assert.deepEqual(await take('input'), [''])
    await shortcut('undo')
    assert.deepEqual(await take('input'), [original + original])
    await shortcut('redo')
    assert.deepEqual(await take('input'), [''])
    await shortcut('paste')
    assert.deepEqual(await take('paste'), [original + original])
    assert.deepEqual(await take('input'), [original + original])
    for (const key of ['Home', 'Delete', 'End', 'PageUp', 'PageDown']) {
      await web.input({ type: 'key', key })
      await take('key-' + key)
    }
  })

  test('편집기의 복사 이벤트를 처리하고 비밀번호와 다른 세션의 텍스트는 복사하지 않는다', async (t) => {
    const field = `
      <div contenteditable="true">메모</div>
      <input type="password" value="비밀">
      <script>
        const editor = document.querySelector('div')
        const password = document.querySelector('input')
        editor.focus()
        editor.oncopy = e => {
          e.preventDefault()
          e.clipboardData.setData('text/plain', '편집기 복사')
        }
        editor.onkeydown = e => { if (e.key === 'Escape') report('value', editor.textContent) }
        password.onkeydown = e => {
          if (e.key === 'Escape') {
            report('password', password.value)
            editor.focus()
          }
        }
      </script>`
    const first = await app(t, 'web', field)
    await first.web.input({ type: 'shortcut', key: 'copy' })
    await first.web.input({ type: 'key', key: 'Tab' })
    await first.web.input({ type: 'shortcut', key: 'selectAll' })
    await first.web.input({ type: 'shortcut', key: 'cut' })
    await first.web.input({ type: 'key', key: 'Escape' })
    assert.deepEqual(await first.take('password'), ['비밀'])
    await first.web.input({ type: 'shortcut', key: 'selectAll' })
    await first.web.input({ type: 'shortcut', key: 'paste' })
    await first.web.input({ type: 'key', key: 'Escape' })
    assert.deepEqual(await first.take('value'), ['편집기 복사'])
    const second = await app(t, 'web', field)
    await assert.rejects(second.web.input({ type: 'shortcut', key: 'paste' }), /복사한 뒤/)
    await second.web.input({ type: 'key', key: 'Escape' })
    assert.deepEqual(await second.take('value'), ['메모'])
  })

  test('명시적 붙여넣기로만 Mac과 웹 중 최근 복사한 내용을 전달하고 Mac 변경과 오류를 처리한다', async (t) => {
    const initial = '  맥에서\n복사 👋\n'
    let item = { change: '1', text: initial }
    const calls = []
    const { web, take } = await app(
      t,
      'desktop',
      `
      <textarea>웹</textarea>
      <script>
        const box = document.querySelector('textarea')
        box.focus()
        let previous = box.value
        box.oninput = () => {
          if (previous !== box.value) report('input', box.value)
          previous = box.value
        }
        box.onpaste = e => {
          const file = e.clipboardData.files[0]
          if (file) {
            e.preventDefault()
            report('image', file.type, file.size)
          }
        }
      </script>`,
      {
        async readClipboard(since) {
          calls.push(since)
          if (!item) throw Error('내부 진단 정보')
          if (since === 'mark' || item.change === since) return { change: item.change }
          return item
        },
      },
    )
    const shortcut = (key) => web.input({ type: 'shortcut', key })
    await web.frame()
    await shortcut('selectAll')
    assert.deepEqual(calls, [])
    await shortcut('paste')
    assert.deepEqual(await take('input'), [initial])
    await shortcut('selectAll')
    await web.input({ type: 'text', text: '웹 복사' })
    assert.deepEqual(await take('input'), ['웹 복사'])
    await shortcut('selectAll')
    await shortcut('copy')
    await web.input({ type: 'key', key: 'ArrowRight' })
    await shortcut('paste')
    assert.deepEqual(await take('input'), ['웹 복사웹 복사'])
    assert.deepEqual(calls, [undefined, 'mark', '1'])
    item = { change: '2', text: '새 Mac 복사' }
    await shortcut('selectAll')
    await shortcut('paste')
    assert.deepEqual(await take('input'), ['새 Mac 복사'])
    item = { change: '3', png }
    await shortcut('paste')
    assert.deepEqual(await take('image'), ['image/png', Buffer.from(png, 'base64').length])
    item = { change: '4' }
    await assert.rejects(shortcut('paste'), /복사한 뒤/)
    item = undefined
    await assert.rejects(shortcut('paste'), {
      message: 'Mac 클립보드를 읽지 못했습니다. 복사한 뒤 다시 시도하세요.',
    })
  })

  test('입력 대상을 고르기 전에는 Mac 클립보드를 읽지 않으며 읽는 중 포커스가 바뀌어도 전달하지 않는다', async (t) => {
    const read = t.mock.fn(async () => {
      await web.input({ type: 'key', key: 'Tab' })
      return { change: '2', text: '전달 금지' }
    })
    const { web, take } = await app(
      t,
      'desktop',
      `
      <input><input><script>
        let pasted = false
        onpaste = () => pasted = true
        onkeydown = e => { if (e.key === 'Escape') report('paste', pasted) }
      </script>`,
      { readClipboard: read },
    )
    const paste = () => web.input({ type: 'shortcut', key: 'paste' })
    await assert.rejects(paste(), /입력란/)
    assert.equal(read.mock.callCount(), 0)
    await web.input({ type: 'key', key: 'Tab' })
    await assert.rejects(paste(), /바뀌었습니다/)
    await web.input({ type: 'key', key: 'Escape' })
    assert.deepEqual(await take('paste'), [false])
  })

  test('휴대폰의 축소된 페이지에서 CSS 픽셀로 스크롤하고 현재 화면을 터치한다', async (t) => {
    const { web, take } = await app(
      t,
      'phone',
      `
      <style>body { margin:0; height:5000px; touch-action:none }</style>
      <script>
        report('device', devicePixelRatio, visualViewport.width)
        onscroll = () => report('scroll', scrollY)
        onpointerdown = e => report('start', e.pointerType, Math.round(e.pageX), Math.round(e.pageY))
        onpointerup = e => report('end', e.pointerType, Math.round(e.clientX), Math.round(e.clientY))
      </script>`,
    )
    assert.deepEqual(await take('device'), [2, 980])
    await web.input({ type: 'scroll', x: 0.25, y: 0.25, dx: 0, dy: 250 })
    assert.deepEqual(await take('scroll'), [250])
    await web.input({ type: 'tap', x: 0.5, y: 0.5 })
    assert.deepEqual(await take('start'), ['touch', 490, 1310])
    assert.deepEqual(await take('end'), ['touch', 490, 1060])
    await Promise.all([
      web.input({ type: 'drag', x: 0.25, y: 0.25, toX: 0.75, toY: 0.75, duration: 100 }),
      web.frame(),
    ])
    assert.deepEqual(await take('start'), ['touch', 245, 780])
    assert.deepEqual(await take('end'), ['touch', 735, 1591])
    await web.input({ type: 'device', device: 'desktop' })
    await web.input({ type: 'tap', x: 0.5, y: 0.5 })
    assert.deepEqual(await take('end'), ['mouse', 720, 450])
    await web.input({ type: 'device', device: 'phone' })
    assert.deepEqual(jpegSize(await web.frame()), [780, 1688])
    await web.input({ type: 'tap', x: 0.5, y: 0.5 })
    assert.deepEqual(await take('end'), ['touch', 490, 1060])
  })

  test('태블릿 DPR을 유지하고 같은 출처의 링크와 뒤로·앞으로·새로고침을 처리한다', async (t) => {
    const { web, take } = await app(
      t,
      'tablet',
      `
      <meta name="viewport" content="width=device-width, initial-scale=1">
      <a href="/redirect" style="position:fixed;inset:0">이동</a>
      <script>
        onpageshow = () => {
          const count = Number(sessionStorage.getItem('visits')) + 1
          sessionStorage.setItem('visits', count)
          report('load', location.pathname, devicePixelRatio, count)
        }
      </script>`,
      {
        request: (path, res) => path === '/redirect' && res.writeHead(302, { Location: '/next' }).end(),
      },
    )
    assert.deepEqual(await take('load'), ['/', 2, 1])
    assert.deepEqual(jpegSize(await web.frame()), [2048, 2732])
    await web.input({ type: 'tap', x: 0.5, y: 0.5 })
    assert.deepEqual(await take('load'), ['/next', 2, 2])
    for (const [type, path, count] of [
      ['back', '/', 3],
      ['forward', '/next', 4],
      ['reload', '/next', 5],
    ]) {
      await web.input({ type })
      assert.deepEqual(await take('load'), [path, 2, count])
    }
  })

  test('첫 문서가 허용 목록 밖의 다른 로컬 출처로 이동하면 세션을 열지 않는다', async (t) => {
    const hit = t.mock.fn()
    const other = await serve(t, (req, res) => {
      hit()
      res.end()
    })
    const url = await serve(t, (req, res) => res.writeHead(302, { Location: other }).end())
    await assert.rejects(openWeb({ url, device: 'web' }, []), /화면을 열지 못했습니다/)
    assert.equal(hit.mock.callCount(), 0)
  })

  test('선택한 포트의 WebSocket만 허용하고 다른 포트 요청과 리디렉션, 팝업을 막는다', async (t) => {
    const requests = []
    const sockets = []
    const other = await serve(
      t,
      (req, res) => {
        requests.push(req.url)
        res.end()
      },
      requests,
    )
    const { web, take } = await app(
      t,
      'web',
      `
      <button style="position:fixed;inset:0">탭</button>
      <script>
        const connect = url => new Promise(resolve => new WebSocket(url).onerror = resolve)
        Promise.allSettled([
          connect('ws://' + location.host + '/dev'),
          connect('${other.replace('http:', 'ws:')}/socket'),
          fetch('${other}/api'),
          fetch('/redirect'),
        ])
          .then(() => report('done', window.open('/popup') === null))
        let count = 0
        document.querySelector('button').onclick = () => {
          if (++count === 1) location.href = '${other}/away'
          else if (count === 2) location.href = '/redirect'
          else report('stay', location.pathname)
        }
      </script>`,
      {
        sockets,
        blockedPorts: [Number(new URL(other).port)],
        request(path, res) {
          if (path === '/redirect') return res.writeHead(302, { Location: other + '/away' }).end()
          if (path === '/popup') {
            requests.push(path)
            return res.end('팝업')
          }
        },
      },
    )
    assert.deepEqual(await take('done'), [true])
    for (let i = 0; i < 3; i++) {
      await web.input({ type: 'tap', x: 0.5, y: 0.5 })
      await web.frame()
    }
    assert.deepEqual(await take('stay'), ['/'])
    assert.deepEqual(sockets, ['/dev'])
    assert.deepEqual(requests, [])
  })
})
