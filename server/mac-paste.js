// macOS의 osascript로 실행하는 JavaScript for Automation 스크립트.
ObjC.import('AppKit')
ObjC.import('ApplicationServices')

function attribute(element, key) {
  const ref = Ref()
  return $.AXUIElementCopyAttributeValue(element, $(key), ref) === 0 ? ref[0] : null
}

function value(element, key) {
  const ref = attribute(element, key)
  return ref ? ObjC.unwrap(ObjC.castRefToObject(ref)) : null
}

function isComposer(field) {
  if (!field || !['AXTextArea', 'AXTextField'].includes(value(field, 'AXRole'))) return false
  if (value(field, 'AXSubrole') === 'AXSecureTextField' ||
      !value(field, 'AXEnabled') || !value(field, 'AXFocused')) return false
  // ChatComposer의 aria-label은 Message 또는 Message <대화 제목>이다.
  const label = value(field, 'AXDescription') || value(field, 'AXTitle')
  return /^(Message|메시지)(\s|$)/.test(label)
}

function postPaste(board, changeCount) {
  const workspace = $.NSWorkspace.sharedWorkspace
  const front = workspace.frontmostApplication
  if (ObjC.unwrap(front.bundleIdentifier) !== 'com.t3tools.t3code') return 'focus'
  const pid = front.processIdentifier
  if (!Number.isInteger(pid) || pid <= 0) return 'focus'

  ObjC.bindFunction('CGPreflightPostEventAccess', ['bool', []])
  if (!$.AXIsProcessTrusted() || !$.CGPreflightPostEventAccess()) return 'permission'
  const app = $.AXUIElementCreateApplication(pid)
  $.AXUIElementSetMessagingTimeout(app, 0.5)
  const field = attribute(app, 'AXFocusedUIElement')
  if (!isComposer(field)) return 'focus'

  const down = $.CGEventCreateKeyboardEvent(null, 9, true) // kVK_ANSI_V
  const up = $.CGEventCreateKeyboardEvent(null, 9, false)
  $.CGEventSetFlags(down, Number($.kCGEventFlagMaskCommand))
  $.CGEventSetFlags(up, Number($.kCGEventFlagMaskCommand))

  // 직전에 포커스와 소유권을 재확인하고, 앱 전환이 일어나도 이벤트는 T3의 PID로만 보낸다.
  const current = attribute(app, 'AXFocusedUIElement')
  if (!current || !$.CFEqual(current, field) || workspace.frontmostApplication.processIdentifier !== pid) return 'focus'
  if (board.changeCount !== changeCount) return 'changed'
  $.CGEventPostToPid(pid, down)
  $.CGEventPostToPid(pid, up)
  return 'posted'
}

function run(args) {
  const data = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile
  const source = $.CGImageSourceCreateWithData(data, null)
  if ($.CGImageSourceGetStatus(source) !== 0 || $.CGImageSourceGetCount(source) < 1 ||
      ObjC.unwrap(ObjC.castRefToObject($.CGImageSourceGetType(source))) !== 'public.png') return 'invalid'

  const board = $.NSPasteboard.generalPasteboard
  const changeCount = board.clearContents
  if (!board.setDataForType(data, $.NSPasteboardTypePNG)) return 'failed'
  $.NSFileHandle.fileHandleWithStandardOutput.writeData($('copied\n').dataUsingEncoding($.NSUTF8StringEncoding))
  if (args[0] === 'paste') return postPaste(board, changeCount)
}
