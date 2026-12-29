import { useState, useRef, useEffect, useLayoutEffect } from 'react'
import {
  Undo2,
  Redo2,
  ChevronDown,
  Download,
  Paperclip,
  Crop,
  X,
  Copy,
  BookOpen,
  ImagePlus,
  FileImage,
  Wifi,
  MonitorSmartphone,
  Monitor,
  PanelRight,
  PenLine,
  Pointer,
  Check,
  Camera,
  MousePointer2,
  FilePlus2,
  Lightbulb,
  Trash2,
  Users,
  MessageSquareText,
  Link2,
} from 'lucide-react'
import {
  type Tool,
  type EraserMode,
  type Doc,
  type Layer,
  type Ink,
  type Pt,
  type Rect,
  defaults,
  loadFile,
  label,
  layer,
  layerSpan,
  extract,
  clamp,
  preparePictures,
  exportPng,
  hasInk,
  coverBase,
  uid,
  surface,
  picture,
} from './model'
import { type Device, example } from './example'
import {
  activeId,
  addMark,
  newLayer,
  replaceItem,
  resizeInk,
  separateLayer,
  transformLayer,
  withItems,
} from './layers'
import type { Axis } from './ruler'
import { historyTitle, nextStep, record, selectLayer, travel, type History } from './history'
import { useAutosave } from './work'
import { Board } from './Board'
import { Toolbar, Inspector } from './Inspector'
import { Button, Modal } from './controls'
import { TeamDialog, People } from './Team'
import { useTeam } from './useTeam'
import { Connection, reason, request, useLink, type TabletStartup, type WebSource } from './Link'
import { useLive, changeWebDevice } from './Live'
import { shortcutKey } from './remoteKeyboard'
import { Guide } from './Guide'
import { DesktopUpdateDialog, UpdateDialog, desktopApp } from './TabletUpdates'
import { DisplaySettings } from './DisplaySettings'
import { ProjectionButton } from './Projection'
import { sameLayer, sameWork, useWorkspace, workspaceLimit } from './useWorkspace'

const presets: Partial<Record<Tool, Partial<Ink>>> = {
  marker: { size: 34, opacity: 0.38, color: '#ffd249' },
  eraser: { size: 48 },
  text: { size: 42 },
  arrow: { size: 7 },
}
function selectionFor(doc: Doc, preferred?: string) {
  return doc.pristine && !preferred ? undefined : activeId(doc.layers, preferred)
}
type Dialog =
  | 'file'
  | 'connect'
  | 'text'
  | 'clear'
  | 'help'
  | 'team'
  | 'compose'
  | 'service'
  | 'crop'
  | 'update'
  | 'app-update'

export function App({ initial, warn, tablet }: { initial: History; warn?: string; tablet?: TabletStartup }) {
  const [history, setHistory] = useState(initial)
  const { doc, device, selection } = history.current
  const undo = nextStep(history, false)
  const redo = nextStep(history, true)
  const [message, setMessage] = useState(warn || '')
  const toast = useRef(0)
  function notify(text: string, duration = 5800) {
    setMessage(text)
    clearTimeout(toast.current)
    toast.current = window.setTimeout(() => setMessage(''), duration)
  }
  const link = useLink(notify, tablet)
  const [displayRequested, setDisplayOpen] = useState(
    () => new URLSearchParams(location.search).get('settings') === 'display',
  )
  const displayOpen = displayRequested && !link.participant
  function displaySettings() {
    setDisplayOpen(true)
  }
  const displayControls = !link.participant && (
    <>
      <Button
        label="화면 설정"
        icon={Monitor}
        onClick={displaySettings}
        className={'output-settings ' + (link.session.output ? 'output-on' : '')}
        title={link.session.output ? '화면 설정 · ' + link.session.output.name : '화면 설정'}
      >
        <span>화면 설정</span>
      </Button>
      <ProjectionButton projection={link.projection} />
    </>
  )
  const [guideOpen, setGuideOpen] = useState(false)
  function guide() {
    setGuideOpen(true)
  }
  const [dialog, setDialog] = useState<Dialog>()
  const [cropArea, setCropArea] = useState<Rect>()
  const [region, setRegion] = useState<Rect>()
  const cropping = dialog === 'crop'
  const cropLabel = link.copyOnly ? '부분 복사' : '부분 첨부'
  const [tool, setTool] = useState<Tool>(() => {
    const current = doc.layers.find((l) => l.id === selection)
    if (current?.kind === 'ruler') return 'ruler'
    return current && separateLayer(current.kind) ? 'select' : 'pen'
  })
  const [picking, setPicking] = useState(false)
  const [axis, setAxis] = useState<Axis>('free')
  const [rulerPreview, setRulerPreview] = useState<Layer>()
  // The current layer remains the pen and undo target when the canvas selection is cleared.
  const [focus, setFocus] = useState<'layer' | 'none' | { layer: string; id: string }>('layer')
  // Selecting a row can expose resize handles without changing the current brush.
  const [resizeTarget, setResizeTarget] = useState<Layer>()
  const [eraserMode, setEraserMode] = useState<EraserMode>(() =>
    localStorage.getItem('eraserMode') === 'layer' ? 'layer' : 'area',
  )
  const [penErasing, setPenErasing] = useState(false)
  const [palette, setPalette] = useState(presets)
  const ink = { ...defaults, ...palette[tool] }
  const selected = doc.layers.find((l) => l.id === selection)
  const focusedMark =
    tool === 'select' &&
    selected &&
    !selected.locked &&
    !selected.hidden &&
    typeof focus === 'object' &&
    focus.layer === selected.id
      ? selected.items?.find((item) => item.id === focus.id)
      : undefined
  // A tap can target one mark's stroke settings without changing the layer move/delete controls.
  const selectedText = focusedMark?.kind === 'text' ? focusedMark : undefined
  const selectedObject =
    tool === 'select' && focus !== 'layer' && !focusedMark ? undefined : (selectedText ?? selected)
  const selectedMark =
    focusedMark ??
    (selectedObject?.items
      ? selectedObject.items.length === 1
        ? selectedObject.items[0]
        : undefined
      : selectedObject)
  const drawingLayer = useRef<string | undefined>(undefined)
  useLayoutEffect(() => {
    if (!selected || !separateLayer(selected.kind)) drawingLayer.current = selected?.id
  }, [selected])
  function select(id?: string, markId?: string) {
    setFocus(id && markId ? { layer: id, id: markId } : 'layer')
    if (id === selection && !history.immediate) return
    lastPatch.current.key = ''
    dirty.current = true
    setHistory((h) => selectLayer(h, id))
  }
  const [penOnly, setPenOnly] = useState(() => localStorage.getItem('penOnly') === '1')
  const [copyMode, setCopyMode] = useState(false)
  const [tolerance, setTolerance] = useState(22)
  const [original, setOriginal] = useState(false)
  useLayoutEffect(() => {
    setRegion(undefined)
    setPicking(false)
  }, [tool, doc, selection, device, cropping, original, link.live])
  useLayoutEffect(() => setResizeTarget(undefined), [doc, device, cropping, link.live])
  const [wide, setWide] = useState(false)
  const [panel, setPanel] = useState(() => innerWidth >= 760)
  const panelVisible = panel && !wide
  function togglePanel() {
    setPanel(true)
    setWide(panelVisible)
  }
  useEffect(() => {
    const mq = matchMedia('(min-width:760px)')
    const listener = () => setPanel(mq.matches)
    mq.addEventListener('change', listener)
    return () => mq.removeEventListener('change', listener)
  }, [])
  const [busy, setBusy] = useState(false)
  const [text, setText] = useState('')
  const [draft, setDraft] = useState('')
  const [response, setResponse] = useState('')
  const [target, setTarget] = useState<{ point: Pt; old?: Layer }>({ point: [0, 0, 0.5] })
  const file = useRef<HTMLInputElement>(null)
  const adding = useRef(false)
  const dirty = useRef(false)
  const team = useTeam(
    link,
    doc,
    device,
    (next, frame, resume) => {
      dirty.current = true
      lastPatch.current.key = ''
      setHistory((prev) => {
        if (resume && sameWork(prev.current.doc, next))
          return { ...prev, current: { doc: next, device: frame, selection: prev.current.selection } }
        const current = {
          doc: next,
          device: frame,
          selection:
            next.layers === doc.layers
              ? selection
              : selectionFor(next, next.base === doc.base ? selection : undefined),
        }
        return { back: [], current, forward: [] }
      })
      setOriginal(false)
      setTool('pen')
    },
    notify,
  )
  const workspace = useWorkspace(
    link,
    doc,
    device,
    (page, initial) => {
      link.setLive(page.live)
      if (page.doc === doc && page.device === device) return
      if (link.host || !initial) dirty.current = true
      lastPatch.current.key = ''
      setHistory((prev) => {
        const current = {
          doc: page.doc,
          device: page.device,
          selection: selectionFor(page.doc, prev.current.selection),
        }
        if (!initial) return record(prev, current, { remoteEqual: sameLayer })
        return sameWork(prev.current.doc, page.doc)
          ? { ...prev, current }
          : { back: [], current, forward: [] }
      })
      setOriginal(false)
    },
    () => setDialog((open) => (open === 'connect' ? undefined : open)),
    notify,
  )
  const live = useLive(link, team, guide, capture, notify)
  const [switching, setSwitching] = useState(false)
  // Keep one-shot URLs local to this tab, out of saved documents and shared boards.
  const captureUrls = useRef(new WeakMap<Doc['base'], string>())
  const canvas = useRef<HTMLCanvasElement>(null)
  const [copiedLayer, setCopiedLayer] = useState<Layer>()
  const canWrite =
    link.session.enabled && !link.participant && (!link.session.autoPaste || !link.session.pasteTarget)
  const shortcut = link.host && !link.session.control && !link.sharing && link.shortcuts[0]
  const lastPatch = useRef({ key: '', time: 0 })
  useEffect(() => {
    localStorage.setItem('device', device)
  }, [device])
  const saveState = useAutosave(history, dirty.current, team.syncedLayer, tablet?.workKey)
  const offered = useRef(0)
  const offeredAppUpdate = useRef('')
  useEffect(() => {
    if (!link.version?.newer) {
      if (dialog === 'update') setDialog(undefined)
      return
    }
    const code = link.version.available.versionCode
    if (offered.current >= code || workspace.loading || guideOpen || displayOpen || dialog) return
    offered.current = code
    setDialog('update')
  }, [link.version, workspace.loading, guideOpen, displayOpen, dialog])
  useEffect(() => {
    const update = link.appUpdate
    if (!desktopApp || !update?.available || !update.latestVersion) return
    if (offeredAppUpdate.current === update.latestVersion) return
    if (workspace.loading || guideOpen || displayOpen || dialog) return
    offeredAppUpdate.current = update.latestVersion
    setDialog('app-update')
  }, [link.appUpdate, workspace.loading, guideOpen, displayOpen, dialog])
  const saveError =
    saveState === 'failed'
      ? '자동 저장에 실패했습니다. PNG로 저장하세요.'
      : saveState === 'document'
        ? '그림은 저장했지만 실행 취소 기록을 저장하지 못했습니다.'
        : undefined
  useEffect(() => {
    if (saveError) notify(saveError)
  }, [saveError])
  function commit(next: Doc, id?: string, frame = device, merge = false) {
    if ((team.active || (link.session.enabled && !link.participant)) && next.layers !== doc.layers) {
      const limit = workspaceLimit(next.layers)
      if (limit) return notify(limit)
    }
    lastPatch.current.key = ''
    dirty.current = true
    const current = {
      doc: { ...next, pristine: false, syncedLayer: undefined },
      device: frame,
      selection: id,
    }
    setHistory((prev) => record(prev, current, { merge }))
    setOriginal(false)
    return true
  }
  function addLayer() {
    const empty = newLayer(doc.layers)
    commit({ ...doc, layers: [...doc.layers, empty] }, empty.id)
    if (['select', 'hand', 'region', 'eraser', 'picker', 'ruler'].includes(tool)) setTool('pen')
  }
  function canDraw() {
    if (selected?.locked) notify('잠긴 레이어입니다. 잠금을 풀거나 다른 레이어를 선택하세요.')
    else if (selected?.hidden) notify('숨긴 레이어입니다. 표시하거나 다른 레이어를 선택하세요.')
    else if (selected?.kind === 'eraser')
      notify('기존 지우개에는 그릴 수 없습니다. 다른 레이어를 선택하세요.')
    else if (selected?.kind === 'ruler') notify('그릴 레이어를 선택하거나 새 레이어를 추가하세요.')
    else return true
    return false
  }
  const regionDisabled =
    !team.visible.includes(null) ||
    (selected
      ? !!selected.locked ||
        !!selected.hidden ||
        selected.kind === 'eraser' ||
        selected.kind === 'ruler' ||
        selected.items?.length === 0
      : doc.layers.length !== 0)
  function deleteRegion() {
    if (!region || tool !== 'region' || original || regionDisabled) return
    if (selected) {
      if (!hasInk(selected, region)) return notify('선택한 레이어의 이 영역에는 지울 내용이 없습니다.')
      const cut = { ...layer('eraser', region), rectangular: true, name: '선택 영역 삭제' }
      commit({ ...doc, layers: addMark(doc.layers, cut, selected.id) }, selected.id)
    } else {
      // A source image stays intact. As with moving a screen region, cover its old position.
      const cover = coverBase(doc.base, region)
      commit({ ...doc, layers: [...doc.layers, cover] }, cover.id)
    }
  }
  function take(items: Layer[]) {
    const copies = items.map((l) => ({
      ...l,
      id: uid(),
      locked: false,
      hidden: items.length === 1 ? false : l.hidden,
    }))
    commit({ ...doc, layers: [...doc.layers, ...copies] }, copies.at(-1)?.id)
    choose('select')
    notify('내 레이어에 ' + copies.length + '개를 복사했습니다. 이 화면에서 원래 항목은 숨겼습니다.')
  }
  async function quickConnect() {
    if (!shortcut) return
    setBusy(true)
    try {
      if (!link.session.enabled) await link.configure(true, true)
      await link.beginControl(shortcut)
      link.setLive(true)
    } catch (e) {
      notify(reason(e))
    } finally {
      setBusy(false)
    }
  }
  async function writeDraft() {
    if (!canWrite || !draft.trim()) return
    setBusy(true)
    try {
      const result = await (
        await request('text', link.session.token, 'POST', { text: draft, autoPaste: link.session.autoPaste })
      ).json()
      setResponse(result.message)
    } catch (e) {
      setResponse(reason(e))
    } finally {
      setBusy(false)
    }
  }
  async function moveHistory(forward: boolean) {
    const step = forward ? redo : undo
    if (!step) return
    const next = travel(history, forward, step)
    if (team.active || (link.session.enabled && !link.participant)) {
      const limit = workspaceLimit(next.current.doc.layers)
      if (limit) return notify(limit)
    }
    const loading = preparePictures(next.current.doc)
    if (loading) {
      try {
        await loading
      } catch {
        return notify('이전에 저장한 이미지를 불러오지 못했습니다.')
      }
    }
    lastPatch.current.key = ''
    dirty.current = true
    setHistory((prev) => (prev === history ? next : prev))
    setOriginal(false)
  }
  function close() {
    setDialog(undefined)
  }
  function change(i: Partial<Ink>) {
    if (i.color) setPicking(false)
    setPalette((prev) => ({ ...prev, [tool]: { ...prev[tool], ...i } }))
  }
  function pick(color: string) {
    setPicking(false)
    if (
      tool === 'select' &&
      selectedObject &&
      !selectedObject.locked &&
      !selectedObject.hidden &&
      (selectedObject.items ?? [selectedObject]).some(
        (l) => !l.asset && l.kind !== 'eraser' && l.kind !== 'ruler',
      )
    ) {
      patch({ color })
    } else if (['pen', 'marker', 'text', 'line', 'arrow', 'rect', 'ellipse', 'bucket'].includes(tool)) {
      change({ color })
    } else {
      setPalette((p) => ({ ...p, pen: { ...p.pen, color } }))
      choose('pen')
    }
  }
  function patch(change: Partial<Layer>, l = selected) {
    if (!l) return
    const single = Object.keys(change).length === 1
    const strokeEdit = single && ('size' in change || 'lineStyle' in change || 'dashGap' in change)
    const styling = strokeEdit || (single && ('opacity' in change || 'color' in change))
    const child =
      styling && l === selected && l.items ? (strokeEdit ? selectedMark : selectedText) : undefined
    if (strokeEdit && (l.hidden || l.locked || (l.items && !child))) return
    const key = l.id + '/' + (child?.id ?? '') + Object.keys(change).join()
    const time = performance.now()
    const merge =
      styling &&
      !('lineStyle' in change) &&
      key === lastPatch.current.key &&
      time - lastPatch.current.time < 420
    const subject = child ?? l
    if (strokeEdit && (change.size === subject.size || change.dashGap === (subject.dashGap ?? 12))) return
    const next = single && change.size != null ? resizeInk(subject, change.size) : { ...subject, ...change }
    const updated = child ? replaceItem(l, next) : next
    if (!child && l.items && change.color && !change.items)
      updated.items = l.items.map((item) =>
        item.asset || item.kind === 'eraser' ? item : { ...item, color: updated.color },
      )
    commit({ ...doc, layers: doc.layers.map((v) => (v.id === l.id ? updated : v)) }, selection, device, merge)
    lastPatch.current = { key, time }
  }
  function move(offset: number, item = selected) {
    if (!item || item.locked || !offset) return
    const from = doc.layers.indexOf(item)
    const to = from + offset
    if (from < 0 || to < 0 || to >= doc.layers.length) return
    const layers = [...doc.layers]
    layers.splice(from, 1)
    layers.splice(to, 0, item)
    if (!commit({ ...doc, layers }, item.id) || item === selected) return
    setFocus('layer')
    if (separateLayer(item.kind) && tool !== 'ruler') setTool('select')
  }
  function copySelection(cut = false) {
    if (region) {
      if (cut) return notify('영역을 옮기려면 상자 안을 끌어주세요.')
      if (!canvas.current) return
      try {
        // The marquee and handles are DOM overlays, outside the rendered pixels.
        setCopiedLayer(extract(canvas.current, region, 'copy')[0])
      } catch (error) {
        return notify(reason(error))
      }
    } else {
      if (!selected || !selectedObject) return
      if (cut && selected.locked) return notify('잠긴 레이어는 잘라낼 수 없습니다.')
      setCopiedLayer(
        selectedText ? { ...selectedText, opacity: selectedText.opacity * selected.opacity } : selectedObject,
      )
      if (cut) removeSelection()
    }
    const subject = region ? '영역을' : selectedObject?.kind === 'text' ? '텍스트를' : '레이어를'
    notify(subject + (cut ? ' 잘라냈습니다.' : ' 복사했습니다.'), 1400)
  }
  function duplicate(source = selected, point?: Pt) {
    if (!source) return
    // Keep rotated copies in view. At an edge, offset a button paste back into the image.
    const span = layerSpan(source)
    function place(start: number, size: number, span: number, limit: number, target?: number) {
      const center = start + size / 2
      const desired = target ?? center + (center + 24 + span / 2 <= limit ? 24 : -24)
      const inset = Math.min(span, limit) / 2
      return clamp(desired, inset, limit - inset) - size / 2
    }
    const l = transformLayer(source, {
      ...source,
      id: uid(),
      x: place(source.x, source.w, span.w, doc.base.width, point?.[0]),
      y: place(source.y, source.h, span.h, doc.base.height, point?.[1]),
      locked: false,
      hidden: false,
      name: source.name.slice(0, 509) + ' 복사',
    })
    if (!commit({ ...doc, layers: [...doc.layers, l] }, l.id)) return
    choose('select')
    return l
  }
  function pasteSelection(point?: Pt) {
    if (!copiedLayer) return
    const placed = duplicate(copiedLayer, point)
    // Repeated pastes start from the previous copy without accumulating name suffixes.
    if (placed) setCopiedLayer({ ...placed, name: copiedLayer.name })
  }
  function remove(item = selected) {
    if (!item || item.locked) return
    const layers = doc.layers.filter((l) => l.id !== item.id)
    commit({ ...doc, layers }, selection === item.id ? activeId(layers) : selection)
  }
  function removeSelection() {
    if (!selectedObject) return
    if (tool === 'select') setFocus('none')
    if (!selectedText || !selected?.items) return remove()
    patch(
      withItems(
        selected,
        selected.items.filter((item) => item !== selectedText),
      ),
    )
  }
  function openFile(add: boolean) {
    adding.current = add
    close()
    file.current?.click()
  }
  function choose(t: Tool) {
    setResizeTarget(undefined)
    setOriginal(false)
    if (t === 'picker' && tool !== 'picker') return setPicking(!picking)
    setPicking(false)
    if (t === 'image') return openFile(true)
    setTool(t)
    setFocus('layer')
    if (
      selected &&
      separateLayer(selected.kind) &&
      !separateLayer(t) &&
      !['hand', 'select', 'picker'].includes(t) &&
      (selected.kind === 'ruler' || (t !== 'eraser' && t !== 'region'))
    ) {
      const candidates = doc.layers.filter((l) => !separateLayer(l.kind) && l.kind !== 'eraser')
      const last = candidates.find((l) => l.id === drawingLayer.current)
      select(last?.id ?? (doc.sample ? undefined : activeId(candidates)))
    } else if (t === 'region') {
      const target = activeId(doc.layers, selection)
      if (target) select(target)
    }
  }
  async function capture(blob: Blob, name: string, d?: Device, source?: WebSource, nextTool: Tool = 'pen') {
    const base = await loadFile(blob)
    const ratio = base.width / base.height
    const frame =
      d ??
      (ratio < 0.61
        ? 'phone'
        : ratio < 0.87
          ? 'tablet'
          : ratio > 1.4 && ratio < 1.75
            ? 'desktop'
            : 'original')
    if (source && 'url' in source) captureUrls.current.set(base, source.url)
    const webControl = source && 'id' in source ? source.id : undefined
    commit({ base, name, layers: [], webControl }, undefined, frame)
    setTool(nextTool)
    setFocus('layer')
  }
  async function importPicture(f: File, add: boolean) {
    try {
      if (!add && !team.active) return await capture(f, f.name)
      const asset = await loadFile(f)
      const k = Math.min(1, (doc.base.width * 0.7) / asset.width, (doc.base.height * 0.7) / asset.height)
      const w = asset.width * k,
        h = asset.height * k
      const l = {
        ...layer('image', { w, h, x: (doc.base.width - w) / 2, y: (doc.base.height - h) / 2 }),
        asset,
        name: f.name,
      }
      commit({ ...doc, layers: [...doc.layers, l] }, l.id)
      choose('select')
    } catch {
      notify('이미지를 읽을 수 없습니다. PNG 또는 JPEG 파일을 선택하세요.')
    }
  }
  async function onDevice(d: Device) {
    if (d === device || switching) return
    const url = captureUrls.current.get(doc.base)
    const source: WebSource | undefined = doc.webControl ? { id: doc.webControl } : url ? { url } : undefined
    if (source && d !== 'original' && !team.active) {
      setSwitching(true)
      try {
        let response: Response
        if ('id' in source) {
          // Only the source explicitly confirmed for this capture may be resized.
          if (!link.session.enabled || link.participant)
            throw Error('Mac에 다시 연결한 뒤 화면 조작을 시작하세요.')
          await changeWebDevice(link.session.token, source.id, d)
          response = await request('frame', link.session.token)
          if (
            response.headers.get('X-Control-Id') !== source.id ||
            response.headers.get('X-Control-Device') !== d
          )
            throw Error('조작할 화면이 바뀌었습니다. 화면 조작에서 확인하세요.')
        } else {
          response = await request('preview', link.session.token, 'POST', { url: source.url, device: d })
        }
        await capture(await response.blob(), doc.name, d, source)
        if (doc.layers.length)
          notify('새 기기 화면을 가져왔습니다. 실행 취소로 이전 그림을 복원할 수 있습니다.')
      } catch (e) {
        notify(reason(e))
      } finally {
        setSwitching(false)
      }
      return
    }
    if (doc.pristine && !warn) {
      const fresh = await example(d)
      setHistory({ back: [], forward: [], current: { doc: fresh, device: d } })
    } else setHistory((h) => ({ ...h, current: { ...h.current, device: d } }))
  }
  function addText(point: Pt, old?: Layer) {
    setTarget({ point, old })
    setText(old?.text || '')
    setDialog('text')
  }
  function confirmText() {
    if (!text.trim()) return
    const {
      point: [x, y],
      old,
    } = target
    const style = old
      ? { size: old.size, opacity: old.opacity, pressure: old.pressure, fill: old.fill, color: old.color }
      : { ...defaults, ...palette.text }
    const l = label(text.trim(), x, y, style)
    if (old) {
      const replacement = {
        ...old,
        ...l,
        id: old.id,
        angle: old.angle,
        w: (l.w * old.w) / old.originalW,
        h: (l.h * old.h) / old.originalH,
      }
      if (selected?.items) patch(replaceItem(selected, replacement))
      else patch(replacement, old)
    } else if (!commit({ ...doc, layers: [...doc.layers, l] }, l.id)) return
    choose('select')
    if (old && selected?.items) setFocus({ layer: selected.id, id: old.id })
    close()
  }
  function ensureAttachmentConnection() {
    if (link.participant || original || busy) return false
    if (link.session.token && link.session.enabled) return true
    setDialog('connect')
    return false
  }
  function startCrop() {
    if (!ensureAttachmentConnection()) return
    setMessage('')
    setCropArea(undefined)
    setDialog('crop')
  }
  useEffect(() => {
    setDialog((current) => (current === 'crop' ? undefined : current))
  }, [doc.base, link.session.token, link.session.enabled, link.live])
  async function send(action: 'download' | 'attach' | 'crop') {
    if (action === 'crop' && !cropArea) return
    if (action !== 'download' && !ensureAttachmentConnection()) return
    setBusy(true)
    try {
      const png = await exportPng(doc, team.visible, action === 'crop' ? cropArea : undefined)
      if (action === 'download') {
        const url = URL.createObjectURL(png)
        const a = document.createElement('a')
        a.href = url
        a.download = doc.name.replace(/\.[^.]+$/, '') + '-수정안.png'
        a.click()
        window.setTimeout(() => URL.revokeObjectURL(url), 30000)
      } else {
        notify((await link.attach(png)).message)
        if (action === 'crop') close()
      }
    } catch (e) {
      notify(reason(e))
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => {
    if (workspace.loading) return
    function keydown(e: KeyboardEvent) {
      if (cropping && e.key === 'Escape' && !busy) close()
      if (
        displayOpen ||
        guideOpen ||
        dialog ||
        link.live ||
        switching ||
        e.isComposing ||
        e.defaultPrevented ||
        (e.target instanceof HTMLElement &&
          (e.target.isContentEditable || e.target.matches('input,textarea,select')))
      )
        return
      const key = shortcutKey(e)
      if (e.metaKey || e.ctrlKey) {
        if (e.altKey) return
        if ((key === 'c' || key === 'x') && !e.shiftKey && (region || selectedObject) && !original) {
          e.preventDefault()
          return copySelection(key === 'x')
        }
        if (key === 'v' && !e.shiftKey && copiedLayer && !original) {
          e.preventDefault()
          return pasteSelection()
        }
        if (!['z', 'y', 'd', 's', 'o'].includes(key)) return
        e.preventDefault()
        if (key === 'z' || key === 'y') moveHistory(e.shiftKey || key === 'y')
        if (key === 'd' && selectedObject) duplicate(selectedObject)
        if (key === 's' && !original) void send('download')
        if (key === 'o' && !team.active) openFile(false)
      } else if (key === 'escape') {
        if (picking) return setPicking(false)
        if (region) return setRegion(undefined)
        setResizeTarget(undefined)
        if (tool === 'select') setFocus('none')
        setWide(false)
        setOriginal(false)
      } else if (key === 'backspace' || key === 'delete') {
        e.preventDefault()
        if (original || e.repeat) return
        if (tool === 'region') return deleteRegion()
        if (tool === 'ruler' && selected?.kind !== 'ruler') return
        removeSelection()
      } else if (key === 'f' && !e.repeat) {
        e.preventDefault()
        togglePanel()
      } else {
        const shortcuts: Record<string, Tool> = {
          p: 'pen',
          v: 'select',
          r: 'rect',
          h: 'hand',
          t: 'text',
          a: 'arrow',
          e: 'eraser',
          i: 'picker',
          m: 'region',
          u: 'ruler',
          b: 'bucket',
        }
        if (shortcuts[key]) choose(shortcuts[key])
      }
    }
    function paste(e: ClipboardEvent) {
      const f = e.clipboardData?.files[0]
      if (!displayOpen && !guideOpen && !dialog && !link.live && !switching && f?.type.startsWith('image/')) {
        e.preventDefault()
        void importPicture(f, false)
      }
    }
    function clearLayer() {
      setCopiedLayer(undefined)
    }
    window.addEventListener('copy', clearLayer)
    window.addEventListener('cut', clearLayer)
    window.addEventListener('blur', clearLayer)
    window.addEventListener('keydown', keydown)
    window.addEventListener('paste', paste)
    return () => {
      window.removeEventListener('copy', clearLayer)
      window.removeEventListener('cut', clearLayer)
      window.removeEventListener('blur', clearLayer)
      window.removeEventListener('keydown', keydown)
      window.removeEventListener('paste', paste)
    }
  })
  return (
    <div
      ref={link.projection.root}
      className={'app ' + (wide ? 'wide ' : '') + (panel ? 'show-panel ' : '')}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault()
        if (live || switching || workspace.loading || cropping) return
        const f = e.dataTransfer.files[0]
        if (f?.type.startsWith('image/')) void importPicture(f, false)
      }}
    >
      <input
        hidden
        ref={file}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/avif"
        onChange={(e) => {
          const f = e.target.files?.[0]
          if (f) void importPicture(f, adding.current)
          e.target.value = ''
        }}
      />
      {cropping && (
        <header className="top crop-bar">
          <Crop size={20} aria-hidden />
          <strong>{cropLabel}</strong>
          <div className="crop-hint" role="status">
            {cropArea ? (
              <>
                {cropArea.w} × {cropArea.h} px
                <span>다시 드래그하면 범위가 바뀝니다.</span>
              </>
            ) : penOnly ? (
              '펜으로 영역을 드래그하세요.'
            ) : (
              '영역을 드래그하세요.'
            )}
          </div>
          <Button label="부분 선택 취소" icon={X} onClick={close} disabled={busy}>
            <span>취소</span>
          </Button>
          <Button
            label={'선택 영역을 ' + link.attachLabel}
            className="primary crop-confirm"
            icon={link.copyOnly ? Copy : Paperclip}
            disabled={busy || !cropArea}
            onClick={() => send('crop')}
          >
            <span>{busy ? '처리 중' : link.attachLabel}</span>
          </Button>
        </header>
      )}
      <header
        className="top"
        hidden={cropping}
        inert={switching || workspace.loading}
        aria-hidden={workspace.loading || undefined}
      >
        {live ? (
          <>
            <div className="brand">
              <img src="/icon.svg" alt="TabletControl" />
              <span>TabletControl</span>
            </div>
            <strong className="live-title">{live.title}</strong>
            <div className="spacer" />
          </>
        ) : (
          <>
            <button className="brand" aria-label="파일 메뉴" onClick={() => setDialog('file')}>
              <img src="/icon.svg" alt="" />
              <span>TabletControl</span>
            </button>
            <b />
            <button className="filename" aria-label="화면 가져오기" onClick={() => setDialog('file')}>
              <span>{doc.name}</span>
              {doc.sample && <small>예시</small>}
              <ChevronDown size={16} />
            </button>
            <div className="history">
              <Button
                label="실행 취소"
                title={historyTitle('실행 취소', undo, selected)}
                icon={Undo2}
                disabled={!undo}
                onClick={() => moveHistory(false)}
              />
              <Button
                label="다시 실행"
                title={historyTitle('다시 실행', redo, selected)}
                icon={Redo2}
                disabled={!redo}
                onClick={() => moveHistory(true)}
              />
            </div>
            <div className="spacer" />
            <Button
              label="펜 전용 모드"
              icon={penOnly ? PenLine : Pointer}
              active={penOnly}
              title={penOnly ? '펜 전용 · 손가락 그리기 켜기' : '손가락 그리기 · 펜 전용으로 전환'}
              className="stylus"
              onClick={() => {
                setPenOnly(!penOnly)
                localStorage.setItem('penOnly', penOnly ? '0' : '1')
                if (penOnly) choose(tool === 'marker' ? 'marker' : 'pen')
                notify(
                  penOnly
                    ? '한 손가락으로 그리세요. 두 손가락으로 확대하거나 이동하세요.'
                    : '펜으로만 그립니다. 손가락으로 화면을 이동하세요.',
                )
              }}
            >
              <span>{penOnly ? '펜 전용' : '손가락 그리기'}</span>
            </Button>
          </>
        )}
        {!live?.waiting && (
          <Button label="연결 가이드" className="guide-button" icon={BookOpen} onClick={guide}>
            <span>연결 가이드</span>
          </Button>
        )}
        {displayControls}
        {live && link.host && (
          <Button label="기기 연결" icon={Wifi} className="connected" onClick={() => setDialog('connect')} />
        )}
        {live ? (
          live.actions
        ) : (
          <>
            {link.session.enabled &&
              (link.lastControl || (link.session.control && !link.session.control.viewOnly) ? (
                <Button
                  label="화면 조작"
                  className="resume"
                  icon={MousePointer2}
                  onClick={() => link.setLive(true)}
                >
                  <span>화면 조작</span>
                </Button>
              ) : (
                <Button label="공유 화면" icon={Camera} onClick={() => link.setLive(true)} />
              ))}
            <Button
              label="기기 연결"
              icon={link.session.enabled ? Wifi : MonitorSmartphone}
              className={link.session.enabled ? 'connected' : ''}
              onClick={() => setDialog('connect')}
            >
              <span>
                {link.participant ? (
                  <span className="participant-name">{link.participant.name} · 참여자</span>
                ) : link.session.control?.viewOnly ? (
                  '공유 중'
                ) : link.session.control ? (
                  '조작 관리'
                ) : link.sharing ? (
                  '공유 중'
                ) : link.session.enabled ? (
                  link.host ? (
                    '연결 관리'
                  ) : (
                    '컴퓨터 연결됨'
                  )
                ) : link.host ? (
                  '태블릿 연결'
                ) : (
                  'Mac 연결'
                )}
              </span>
            </Button>
            <b />
            <Button
              label="PNG 저장"
              icon={Download}
              disabled={busy || original}
              onClick={() => send('download')}
            />
            {canWrite && (
              <Button
                label="T3 Code 문구 작성"
                className="compose"
                icon={MessageSquareText}
                disabled={busy}
                onClick={() => {
                  setResponse('')
                  setDialog('compose')
                }}
              />
            )}
            {!link.participant && (
              <>
                <Button
                  label={cropLabel}
                  className="crop-start"
                  icon={Crop}
                  disabled={busy || original}
                  onClick={startCrop}
                >
                  <span>{cropLabel}</span>
                </Button>
                <Button
                  label={link.attachLabel}
                  title={'전체 화면을 ' + link.attachLabel}
                  icon={link.copyOnly ? Copy : Paperclip}
                  className="primary attach"
                  disabled={busy || original}
                  onClick={() => send('attach')}
                >
                  <span>{busy ? '처리 중' : link.attachLabel}</span>
                </Button>
              </>
            )}
          </>
        )}
        <Button
          label="속성 패널"
          icon={PanelRight}
          active={panelVisible}
          onClick={() => {
            setPanel(wide || !panel)
            setWide(false)
          }}
        />
      </header>
      <div
        className={cropping ? 'body cropping' : 'body'}
        inert={switching || workspace.loading || (cropping && busy)}
        aria-hidden={workspace.loading || undefined}
      >
        <Toolbar
          tool={live ? undefined : penErasing ? 'eraser' : picking ? 'picker' : tool}
          eraserMode={eraserMode}
          setEraserMode={(mode) => {
            setEraserMode(mode)
            localStorage.setItem('eraserMode', mode)
          }}
          disabled={live && !live.canFreeze}
          choose={live ? (next) => void live.freeze(next) : choose}
        />
        <Board
          canvas={canvas}
          copySelection={() => copySelection()}
          pasteSelection={
            copiedLayer &&
            !switching &&
            !live &&
            !original &&
            !dialog &&
            !guideOpen &&
            !displayOpen &&
            !picking
              ? pasteSelection
              : undefined
          }
          live={live}
          eraserMode={eraserMode}
          eraserInk={{ ...defaults, ...palette.eraser }}
          setPenErasing={setPenErasing}
          crop={cropping ? { area: cropArea, select: setCropArea } : undefined}
          region={{ area: region, select: setRegion, remove: deleteRegion, disabled: regionDisabled }}
          removeSelected={removeSelection}
          axis={axis}
          onMeasure={setRulerPreview}
          selectedObject={selectedObject}
          showResizeHandles={!!resizeTarget && resizeTarget === selected && !region && !picking}
          clearSelection={() => setFocus('none')}
          switching={switching}
          groups={team.visible}
          actions={
            <>
              {link.host && !shortcut && !link.session.control && !link.sharing && (
                <Button
                  label="서비스 연결"
                  className="quick"
                  icon={Link2}
                  onClick={() => setDialog('service')}
                >
                  <span>서비스 연결</span>
                </Button>
              )}
              {shortcut && (
                <Button
                  label="바로 연결"
                  className="quick"
                  disabled={busy}
                  icon={Link2}
                  title={'바로 연결 · ' + (shortcut.kind === 'web' ? shortcut.url : shortcut.name)}
                  onClick={() => void quickConnect()}
                >
                  <span>바로 연결</span>
                </Button>
              )}
              {(link.host || link.session.enabled) && (
                <Button
                  label="화면 공유"
                  active={!!team.summary?.board || (team.summary?.people.length ?? 0) > 1}
                  className={'collab' + (team.error ? ' warning' : '')}
                  icon={Users}
                  onClick={() => setDialog('team')}
                >
                  <span>
                    {team.error
                      ? '동기화 확인'
                      : team.active
                        ? '공동 편집'
                        : team.summary?.board
                          ? '공동 편집 열기'
                          : '화면 공유'}
                  </span>
                  {(team.summary?.people.length ?? 0) > 1 && team.summary?.people.length}
                </Button>
              )}
            </>
          }
          onPaint={link.projection.paint}
          onPreview={workspace.draft}
          remotePreview={workspace.preview}
          {...{
            doc,
            commit,
            tool: picking ? 'picker' : tool,
            choose,
            device,
            onDevice,
            ink,
            penOnly,
            copyMode,
            tolerance,
            selected,
            select,
            canDraw,
            addText,
            original,
            setOriginal,
            panelVisible,
            togglePanel,
          }}
          pick={pick}
        />
        {panelVisible &&
          (live ? (
            live.inspector
          ) : (
            <Inspector
              picking={picking}
              onPickColor={() => choose('picker')}
              axis={axis}
              setAxis={setAxis}
              rulerPreview={rulerPreview}
              selectedObject={selectedObject}
              selectedMark={selectedMark}
              people={team.active && <People team={team} take={take} />}
              eraserMode={eraserMode}
              {...{
                tool,
                ink,
                change,
                doc,
                selected,
                patch,
                move,
                duplicate: () => duplicate(),
                remove,
                clear: () => setDialog('clear'),
                copyMode,
                setCopyMode,
                tolerance,
                setTolerance,
              }}
              select={(l) => {
                select(l.id)
                if (separateLayer(l.kind) && tool !== 'ruler') setTool('select')
                setResizeTarget(tool !== 'ruler' && !l.locked && !l.hidden ? l : undefined)
                setOriginal(false)
              }}
              add={addLayer}
              addImage={() => openFile(true)}
              edit={(item) => addText([item.x, item.y, 0.5], item)}
            />
          ))}
      </div>
      {workspace.loading && (
        <div className="workspace-loading" role="status">
          <p>{workspace.error || 'Mac에서 작업을 불러오는 중…'}</p>
          {!link.initializing && !link.host && (
            <Button label="연결 끊기" icon={Link2} onClick={link.forget}>
              연결 끊기
            </Button>
          )}
        </div>
      )}
      {workspace.error && !workspace.loading && !message && (
        <div className="toast" role="alert">
          동기화 지연 · {workspace.error}
        </div>
      )}
      {message && (
        <button role="status" className="toast" onClick={() => setMessage('')}>
          {message}
        </button>
      )}
      {dialog === 'update' && link.version?.newer && (
        <UpdateDialog
          info={link.version}
          issueLink={link.tabletInstaller}
          close={close}
          saving={saveState === 'saving'}
          failed={saveState === 'failed'}
        />
      )}
      {dialog === 'app-update' && desktopApp && link.appUpdate?.available && (
        <DesktopUpdateDialog
          state={link.appUpdate}
          close={close}
          install={link.installAppUpdate}
          saving={saveState === 'saving'}
          failed={saveState === 'failed'}
        />
      )}
      {(dialog === 'connect' || dialog === 'service') && (
        <Connection
          showUpdate={() => setDialog('update')}
          direct={dialog === 'service'}
          {...{ link, close, capture, device, guide, displaySettings }}
        />
      )}
      {dialog === 'team' && (
        <TeamDialog
          freeze={live?.canFreeze ? live.freeze : undefined}
          link={link}
          team={team}
          close={close}
          connect={() => setDialog('connect')}
        />
      )}
      {dialog === 'compose' && (
        <Modal title="T3 Code 문구 작성" close={close}>
          <p>
            요청 문구는 참여자에게 보이지 않습니다.{' '}
            {link.copyOnly
              ? 'Mac에 복사한 뒤 원하는 입력창에 붙여넣으세요.'
              : 'Mac에서 T3 Code 채팅 입력창을 선택하세요.'}{' '}
            메시지는 직접 전송하세요.
          </p>
          <textarea
            aria-label="T3 Code 요청 문구"
            placeholder="수정할 내용과 이유를 적어 주세요"
            autoFocus
            value={draft}
            maxLength={8000}
            onChange={(e) => {
              setDraft(e.target.value)
              setResponse('')
            }}
          />
          <Button
            className="primary"
            icon={MessageSquareText}
            label={link.copyOnly ? '문구 복사' : 'T3 Code에 문구 붙여넣기'}
            disabled={busy || !canWrite || !draft.trim()}
            onClick={() => void writeDraft()}
          >
            {link.copyOnly ? '문구 복사' : 'T3 Code에 문구 붙여넣기'}
          </Button>
          {!canWrite ? (
            <p role="alert">기기 연결과 T3 Code 붙여넣기 설정을 확인하세요.</p>
          ) : (
            response && <p role="status">{response}</p>
          )}
        </Modal>
      )}
      {displayOpen && (
        <DisplaySettings
          token={link.session.token}
          host={link.host}
          desktop={link.session.desktop}
          screenId={link.session.screenId}
          enabled={link.session.enabled}
          output={link.session.output}
          onChange={link.setOutput}
          close={() => setDisplayOpen(false)}
          connect={() => {
            setDisplayOpen(false)
            setDialog('connect')
          }}
        />
      )}
      {guideOpen && (
        <Guide
          close={() => setGuideOpen(false)}
          connect={() => {
            setGuideOpen(false)
            link.setLive(false)
            setDialog('connect')
          }}
          guestPort={
            link.session.guestPort || (location.protocol === 'http:' && Number(location.port)) || 4174
          }
        />
      )}
      {dialog === 'file' && (
        <Modal title="화면 가져오기" close={close}>
          <div className="file-menu">
            <Button label="Mac 화면 연결" icon={MonitorSmartphone} onClick={() => setDialog('connect')}>
              Mac 화면 연결
            </Button>
            <Button
              disabled={team.active}
              label="이미지 열기"
              icon={FileImage}
              onClick={() => openFile(false)}
            >
              이미지 열기
            </Button>
            <Button label="이미지 겹치기" icon={ImagePlus} onClick={() => openFile(true)}>
              이미지 겹치기
            </Button>
            <Button
              disabled={team.active}
              label="빈 화면 만들기"
              icon={FilePlus2}
              onClick={() => {
                const c = surface(doc.base.width, doc.base.height),
                  ctx = c.getContext('2d')!
                ctx.fillStyle = '#fff'
                ctx.fillRect(0, 0, c.width, c.height)
                commit({ base: picture(c), name: '새 디자인', layers: [] })
                setTool('pen')
                setFocus('layer')
                close()
              }}
            >
              빈 화면 만들기
            </Button>
            <Button
              label="모든 표시 지우기"
              icon={Trash2}
              disabled={!doc.layers.length}
              onClick={() => setDialog('clear')}
            >
              모든 표시 지우기
            </Button>
            <Button label="연결 가이드" icon={BookOpen} onClick={guide}>
              연결 가이드
            </Button>
            {!link.participant && (
              <Button label="화면 설정" icon={Monitor} onClick={displaySettings}>
                화면 설정
              </Button>
            )}
            <Button label="사용 방법" icon={Lightbulb} onClick={() => setDialog('help')}>
              사용 방법
            </Button>
          </div>
          <p>
            {saveError ??
              (saveState === 'saved'
                ? '이 기기에 마지막 작업 하나가 자동 저장됩니다. 앱을 다시 열어도 레이어별 실행 취소와 다시 실행 기록이 남습니다.'
                : '저장 중입니다.')}
          </p>
        </Modal>
      )}
      {dialog === 'clear' && (
        <Modal title="레이어를 전체 삭제할까요?" close={close}>
          <p>
            {doc.layers.some((item) => item.locked) && '잠근 레이어를 포함해 '}
            {team.active ? '내 레이어' : '편집 레이어'} {doc.layers.length}개를 삭제합니다.
            {team.active ? ' 원본과 다른 참여자의 레이어는 유지됩니다.' : ' 원본 화면은 유지됩니다.'}
            {' 실행 취소로 되돌릴 수 있습니다.'}
          </p>
          <Button
            label="모두 지우기"
            icon={Trash2}
            className="primary"
            disabled={!doc.layers.length}
            onClick={() => {
              commit({ ...doc, layers: [] })
              close()
            }}
          >
            모두 지우기
          </Button>
        </Modal>
      )}
      {dialog === 'help' && (
        <Modal title="사용 방법" close={close}>
          <p>
            ① Mac에서 웹 또는 앱 조작을 시작하세요. 태블릿에서 직접 조작하다가 펜 버튼으로 화면을 고정하고,
            화면 조작을 눌러 돌아갑니다.
          </p>
          <p>
            ② 펜과 도형은 선택한 레이어에 계속 쌓입니다. 오른쪽 +로 새 레이어를 만들거나 이름을 눌러 옮겨
            가세요. 실행 취소와 다시 실행은 선택한 레이어에만 적용됩니다. 레이어를 삭제한 직후에는 실행 취소로
            복원할 수 있습니다.
          </p>
          <p>
            ③ 상단에서 손가락 그리기와 펜 전용을 전환하세요. 펜 전용일 때는 한 손가락으로 화면을 이동합니다.
            두 손가락으로는 어느 모드에서나 확대하거나 이동할 수 있습니다.
          </p>
          <p>
            ④ Mac에서 이미지를 받을 앱의 입력창을 클릭한 뒤 태블릿에서 첨부하세요. 클립보드의 내용이 이미지로
            바뀝니다. 메시지는 직접 전송하세요.
          </p>
          <p>
            굵기와 글자 크기는 숫자를 눌러 입력하거나 −와 +로 조절하세요. 직선·화살표·도형은 파선이나 점선을
            고르면 간격도 조절할 수 있습니다. 그린 뒤에는 선택 · 이동으로 바꿀 선을 누르세요.
          </p>
          <p>F 패널 접기·펼치기 · V 선택 · M 영역 선택 · U 자 · P 펜 · E 지우개 · T 텍스트</p>
          <p>
            Ctrl 또는 ⌘를 누른 채로 C 복사 · X 잘라내기 · V 붙여넣기 · Z 실행 취소 · Shift+Z 다시 실행 · D
            복제 · S PNG 저장을 사용할 수 있습니다. 복사와 잘라내기는 선택한 텍스트나 레이어에 적용됩니다.
          </p>
        </Modal>
      )}
      {dialog === 'text' && (
        <Modal title={target.old ? '텍스트 수정' : '텍스트 추가'} close={close}>
          <textarea
            aria-label="텍스트 내용"
            data-initial-focus
            value={text}
            maxLength={500}
            placeholder="화면에 표시할 문구"
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && !e.nativeEvent.isComposing) confirmText()
            }}
          />
          <Button
            label="텍스트 적용"
            className="primary full"
            icon={Check}
            disabled={!text.trim()}
            onClick={confirmText}
          >
            적용
          </Button>
        </Modal>
      )}
    </div>
  )
}
