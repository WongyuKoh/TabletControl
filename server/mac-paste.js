// macOS의 osascript로 실행하는 JavaScript for Automation 스크립트.
ObjC.import('AppKit')
ObjC.import('ApplicationServices')

const t3 = 'com.t3tools.t3code'

function isRegularApp(app) {
  // JXA는 64비트 NSApplicationActivationPolicyRegular를 문자열로 반환하기도 한다.
  return app && [0, '0'].includes(app.activationPolicy) && !app.isTerminated
}

function listTargets() {
  const apps = $.NSWorkspace.sharedWorkspace.runningApplications
  const targets = []
  for (let i = 0; i < apps.count; i++) {
    const app = apps.objectAtIndex(i)
    if (!isRegularApp(app)) continue
    targets.push({ id: ObjC.unwrap(app.bundleIdentifier), name: ObjC.unwrap(app.localizedName) })
  }
  return JSON.stringify(targets)
}

function attribute(element, key) {
  const ref = Ref()
  const error = $.AXUIElementCopyAttributeValue(element, $(key), ref)
  if (error === 0) return ref[0]
  // 선택 속성이 없을 때와 보호 여부 등을 조회하지 못했을 때를 구분한다.
  if (error === -25205 || error === -25212) return null // kAXErrorAttributeUnsupported, kAXErrorNoValue
  throw new Error('Mac 입력란의 접근성 속성을 확인하지 못했습니다.')
}

function value(element, key) {
  const ref = attribute(element, key)
  return ref == null ? null : ObjC.unwrap(ObjC.castRefToObject(ref))
}

function isInput(field, pid, targetId) {
  const owner = Ref()
  if (!field || $.AXUIElementGetPid(field, owner) !== 0 || owner[0] !== pid) return false
  if (!['AXTextArea', 'AXTextField'].includes(value(field, 'AXRole'))) return false
  if (![true, 1].includes(value(field, 'AXEnabled')) || ![true, 1].includes(value(field, 'AXFocused'))) return false
  if (value(field, 'AXSubrole') === 'AXSecureTextField' ||
      value(field, 'AXContainsProtectedContent') || value(field, 'AXProtectedContent')) return false
  const editable = value(field, 'AXIsEditable')
  if (editable != null && ![true, 1].includes(editable)) return false
  if (targetId.toLowerCase() !== t3) return true
  // ChatComposer의 aria-label은 Message 또는 Message <대화 제목>이다.
  const label = value(field, 'AXDescription') || value(field, 'AXTitle')
  return /^(Message|메시지)(\s|$)/.test(label)
}

function postPaste(board, changeCount, targetId) {
  const workspace = $.NSWorkspace.sharedWorkspace
  const front = workspace.frontmostApplication
  if (!targetId || !isRegularApp(front) || ObjC.unwrap(front.bundleIdentifier) !== targetId) return 'focus'
  const pid = front.processIdentifier
  if (!Number.isInteger(pid) || pid <= 0) return 'focus'

  ObjC.bindFunction('CGPreflightPostEventAccess', ['bool', []])
  if (!$.AXIsProcessTrusted() || !$.CGPreflightPostEventAccess()) return 'permission'
  const app = $.AXUIElementCreateApplication(pid)
  $.AXUIElementSetMessagingTimeout(app, 0.5)
  const field = attribute(app, 'AXFocusedUIElement')
  if (!isInput(field, pid, targetId)) return 'focus'

  const down = $.CGEventCreateKeyboardEvent(null, 9, true) // kVK_ANSI_V
  const up = $.CGEventCreateKeyboardEvent(null, 9, false)
  $.CGEventSetFlags(down, Number($.kCGEventFlagMaskCommand))
  $.CGEventSetFlags(up, Number($.kCGEventFlagMaskCommand))

  // 같은 입력란도 상태가 바뀔 수 있다. 마지막으로 확인한 앱의 PID에만 이벤트를 보낸다.
  if (!isInput(field, pid, targetId)) return 'focus'
  const current = attribute(app, 'AXFocusedUIElement')
  if (!current || !$.CFEqual(current, field)) return 'focus'
  const active = workspace.frontmostApplication
  if (!isRegularApp(active) || active.processIdentifier !== pid ||
      ObjC.unwrap(active.bundleIdentifier) !== targetId) return 'focus'
  if (board.changeCount !== changeCount) return 'changed'
  $.CGEventPostToPid(pid, down)
  $.CGEventPostToPid(pid, up)
  return 'posted'
}

function run(args) {
  if (args[0] === 'list') return listTargets()
  const text = args[0] === 'copy-text' || args[0] === 'paste-text'
  const data = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile
  if (!text) {
    const source = $.CGImageSourceCreateWithData(data, null)
    if ($.CGImageSourceGetStatus(source) !== 0 || $.CGImageSourceGetCount(source) < 1 ||
        ObjC.unwrap(ObjC.castRefToObject($.CGImageSourceGetType(source))) !== 'public.png') return 'invalid'
  }

  const board = $.NSPasteboard.generalPasteboard
  const changeCount = board.clearContents
  // NSPasteboardTypeString은 표준 입력과 같은 UTF-8 일반 텍스트다.
  if (!board.setDataForType(data, text ? $.NSPasteboardTypeString : $.NSPasteboardTypePNG)) return 'failed'
  $.NSFileHandle.fileHandleWithStandardOutput.writeData($('copied\n').dataUsingEncoding($.NSUTF8StringEncoding))
  if (args[0] === 'paste-text') return postPaste(board, changeCount, t3)
  if (args[0] === 'paste') return postPaste(board, changeCount, args[1])
}
