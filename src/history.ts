import type { Device } from './example'
import type { Doc, Layer } from './model'

export type Page = { doc: Doc; device: Device; selection?: string }
// Only a change of source can restore a whole page. Ordinary steps retain just
// the affected layers, and their stacking context only when it changed.
type LayerStep = {
  ids: Set<string>
  layers: Layer[]
  order?: string[]
  selection?: string
  pristine?: Layer[]
  restore: boolean
}
type Step = { page: Page; ids?: never } | LayerStep
export type History = { current: Page; back: Step[]; forward: Step[]; immediate?: Step }
const layerLimit = 70
const totalLimit = 4 * layerLimit

export function selectLayer(h: History, selection?: string): History {
  return { ...h, current: { ...h.current, selection }, immediate: undefined }
}

function snapshot(page: Page, ids: Set<string>, positioned: boolean, restore: boolean): Step {
  const { doc, selection } = page
  return {
    ids,
    layers: doc.layers.filter((l) => ids.has(l.id)),
    order: positioned ? doc.layers.map((l) => l.id) : undefined,
    selection,
    pristine: doc.pristine ? doc.layers : undefined,
    restore,
  }
}

function intersects(a: Set<string>, b: Set<string>) {
  for (const id of a) if (b.has(id)) return true
  return false
}

// An edit branches only the affected layers. A later compound redo depending
// on a discarded step must go too, including steps on its other members.
function keepIndependent(forward: Step[], edited: Set<string>) {
  const dropped = new Set(edited)
  const kept: Step[] = []
  for (let i = forward.length - 1; i >= 0; i--) {
    const step = forward[i]
    if (!step.ids) break
    if (step.restore || intersects(step.ids, dropped)) {
      for (const id of step.ids) dropped.add(id)
    } else kept.push(step)
  }
  return kept.reverse()
}

function append(back: Step[], step: Step) {
  // Keep a busy layer from consuming every other layer's history.
  const id = step.ids?.size === 1 ? step.ids.values().next().value : undefined
  let count = 0
  if (id) {
    for (let i = back.length - 1; i >= 0; i--) {
      const prior = back[i].ids
      if (!prior) break
      if (prior.has(id) && ++count === layerLimit) {
        back = back.filter((s, j) => j > i || !s.ids?.has(id))
        break
      }
    }
  }
  return [...back, step].slice(-totalLimit)
}

export function record(
  h: History,
  current: Page,
  options: { merge?: boolean; remoteEqual?: (a: Layer, b: Layer) => boolean } = {},
): History {
  const prev = h.current
  if (prev.doc.base !== current.doc.base) {
    const step = { page: prev }
    return { current, back: append(h.back, step), forward: [], immediate: step }
  }
  const before = prev.doc.layers
  const after = current.doc.layers
  const old = new Map(before.map((l) => [l.id, l]))
  const next = new Map(after.map((l) => [l.id, l]))
  const positions = new Set<string>()
  const edits = new Set<string>()
  for (const l of before) {
    const other = next.get(l.id)
    if (!other) positions.add(l.id)
    else if (l !== other && !options.remoteEqual?.(l, other)) edits.add(l.id)
  }
  for (const l of after) if (!old.has(l.id)) positions.add(l.id)
  if (!positions.size && before.some((l, i) => l.id !== after[i].id)) {
    // Moving one layer shifts its neighbours without editing them.
    const moved = current.selection
    const omit = (l: Layer) => l.id !== moved
    const rest = after.filter(omit)
    if (moved && before.filter(omit).every((l, i) => l.id === rest[i].id)) positions.add(moved)
    else
      before.forEach((l, i) => {
        if (l.id !== after[i].id) positions.add(l.id)
      })
  }
  const ids = new Set([...positions, ...edits])
  if (!ids.size) return { ...h, current }
  const last = h.back.at(-1)
  let back = h.back
  let immediate: Step | undefined
  // A sync update may batch independent strokes with a structural action.
  if (options.remoteEqual) {
    for (const id of edits) {
      if (!positions.has(id)) back = append(back, snapshot(prev, new Set([id]), false, false))
    }
  }
  const group = options.remoteEqual ? positions : ids
  const merge = options.merge && last?.ids?.size === 1 && ids.size === 1 && intersects(last.ids, ids)
  if (group.size && !merge) {
    const removed = !after.some((l) => group.has(l.id))
    const step = snapshot(prev, group, !!positions.size, removed)
    back = append(back, step)
    if (removed && (!options.remoteEqual || !prev.selection || group.has(prev.selection))) immediate = step
  }
  return { current, back, forward: keepIndependent(h.forward, ids), immediate }
}

export function nextStep(h: History, redo: boolean) {
  const stack = redo ? h.forward : h.back
  const { selection } = h.current
  const newer = new Set<string>()
  for (let i = stack.length - 1; i >= 0; i--) {
    const step = stack[i]
    const latest = i === stack.length - 1
    if (!step.ids) return latest && (!selection || step === h.immediate) ? step : undefined
    // A deleted layer has no row to select. Allow immediate recovery until
    // the user explicitly chooses a layer. This also covers redoing an add.
    if (latest && (step === h.immediate || (!selection && step.restore))) return step
    if (selection && step.ids.has(selection)) {
      // Never overwrite a newer edit to another member of a compound action.
      return intersects(newer, step.ids) ? undefined : step
    }
    for (const id of step.ids) newer.add(id)
  }
}

export function historyTitle(action: string, step: Step | undefined, selected?: Layer) {
  if (!step) return action
  if (!step.ids) return action + ' · ' + step.page.doc.name
  if (step.ids.size > 1) return action + ' · 레이어 ' + step.ids.size + '개'
  return action + ' · ' + (step.layers[0]?.name ?? selected?.name ?? '레이어')
}

function restoreLayers(layers: Layer[], step: LayerStep) {
  const targets = new Map(step.layers.map((l) => [l.id, l]))
  if (!step.order) return layers.map((l) => targets.get(l.id) ?? l)
  const result = layers.filter((l) => !step.ids.has(l.id))
  if (!targets.size) return result
  // Anchor restored layers to surviving neighbours, retaining changes in
  // unrelated layers even if their count or order has changed in the meantime.
  let index = 0
  for (const id of step.order) {
    const target = targets.get(id)
    if (target) result.splice(index++, 0, target)
    else {
      const found = result.findIndex((l) => l.id === id)
      if (found >= 0) index = found + 1
    }
  }
  return result
}

export function travel(h: History, redo: boolean, step: Step): History {
  const from = redo ? h.forward : h.back
  const to = redo ? h.back : h.forward
  const prev = h.current
  let current: Page
  let inverse: Step
  if (!step.ids) {
    current = step.page
    inverse = { page: prev }
  } else {
    const layers = restoreLayers(prev.doc.layers, step)
    const pristine = step.pristine?.length === layers.length && step.pristine.every((l, i) => layers[i] === l)
    const doc = { ...prev.doc, layers, pristine, syncedLayer: undefined }
    const preferred = step.restore ? step.selection : prev.selection
    const selection = layers.some((l) => l.id === preferred)
      ? preferred
      : (layers.find((l) => l.id === step.selection)?.id ??
        (pristine
          ? undefined
          : [...layers]
              .reverse()
              .find((l) => !l.locked && !l.hidden && l.kind !== 'eraser' && l.kind !== 'ruler')?.id))
    current = { ...prev, doc, selection }
    inverse = snapshot(prev, step.ids, !!step.order, !step.layers.length)
  }
  const remaining = from.filter((s) => s !== step)
  const moved = [...to, inverse]
  return redo
    ? { current, back: moved, forward: remaining, immediate: inverse }
    : { current, back: remaining, forward: moved, immediate: inverse }
}
