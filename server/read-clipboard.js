// macOS JavaScript for Automation. 웹에서 복사할 때는 내용 없이 변경 번호만 확인한다.
ObjC.import('AppKit')

function snapshot(board, since) {
  const change = String(board.changeCount)
  if (since === 'mark' || since === change) return { change }

  const item = { change }
  const types = ObjC.deepUnwrap(board.types) || []
  if (types.includes('public.utf8-plain-text') || types.includes('public.url')) {
    const type = types.includes('public.utf8-plain-text') ? $.NSPasteboardTypeString : $.NSPasteboardTypeURL
    const value = board.stringForType(type)
    if (!value.isNil()) item.text = value.js
  } else if (types.includes('public.png') || types.includes('public.tiff')) {
    const isPNG = types.includes('public.png')
    let data = board.dataForType(isPNG ? $.NSPasteboardTypePNG : $.NSPasteboardTypeTIFF)
    if (!data.isNil() && Number(data.length) <= 64 * 1024 * 1024) {
      if (!isPNG) {
        const bitmap = $.NSBitmapImageRep.imageRepWithData(data)
        data = bitmap.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $({}))
      }
      if (!data.isNil() && Number(data.length) <= 15 * 1024 * 1024)
        item.png = data.base64EncodedStringWithOptions(0).js
    }
  }
  if (String(board.changeCount) !== change) throw Error('clipboard changed')
  return item
}

function run(args) {
  return JSON.stringify(snapshot($.NSPasteboard.generalPasteboard, args[0]))
}
