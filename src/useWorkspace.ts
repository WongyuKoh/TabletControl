import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Device } from './example'
import { request, reason, type Link } from './Link'
import { withItems } from './layers'
import { hydrate, layerAssets, uid, type Doc, type Layer } from './model'

type Page = { doc: Doc; device: Device; live: boolean }
type Update = {
  version: number
  previewVersion: number
  paired: boolean
  preview: Layer | null
  previewClient?: string
  baseId: string
  base?: Doc['base']
  layers: Layer[]
  name: string
  webControl?: string
  pristine?: boolean
  sample?: boolean
  device: Device
  live: boolean
}
type Channel = {
  change: (page: Page) => void
  draft: (layer?: Layer) => void
}
const same = (a: Page, b: Page) => a.doc === b.doc && a.device === b.device && a.live === b.live

// The server normalizes optional flags and property order. A live-mode change alone is not an undo step.
function sameLayers(a: Layer[], b: Layer[]): boolean {
  return a === b || (a.length === b.length && a.every((layer, i) => sameLayer(layer, b[i])))
}

// A reconnect supplies new objects even when this is the exact saved drawing.
export function sameWork(a: Doc, b: Doc) {
  return (
    a.name === b.name &&
    a.webControl === b.webControl &&
    a.base.width === b.base.width &&
    a.base.height === b.base.height &&
    a.base.src === b.base.src &&
    sameLayers(a.layers, b.layers)
  )
}

export function sameLayer(a: Layer, b: Layer) {
  if (a === b) return true
  return (Object.keys({ ...a, ...b }) as (keyof Layer)[]).every((key) => {
    if (key === 'items') return sameLayers(a.items ?? [], b.items ?? [])
    if (key === 'asset') return a.asset?.src === b.asset?.src
    if (key === 'points') return JSON.stringify(a.points) === JSON.stringify(b.points)
    return (a[key] ?? false) === (b[key] ?? false)
  })
}

export function workspaceLimit(layers: Layer[]) {
  if (layers.length > 1000) return '동기화할 수 있는 레이어는 최대 1,000개입니다.'
  let pixels = 0,
    points = 0,
    items = 0
  for (const layer of layers) {
    items += layer.items?.length ?? 0
    for (const mark of layer.items ?? [layer]) {
      if (mark.asset) pixels += mark.asset.width * mark.asset.height
      if (mark.points) points += mark.points.length
    }
  }
  if (items > 10000) return '그리기 레이어의 항목은 총 10,000개까지 동기화할 수 있습니다.'
  if (pixels > 12000000) return '이미지 레이어가 너무 큽니다. 크기를 줄이거나 일부를 삭제하세요.'
  if (points > 120000) return '펜 입력이 너무 많습니다. 일부 레이어를 삭제한 후 다시 그리세요.'
}

// Preserve concurrent additions and edits by layer ID, including deletes and local reordering.
// A different source image has its own coordinate system, so never mix layers across captures.
function merge(previous: Page, local: Page, remote: Page) {
  if (same(previous, local)) return remote
  if (local.doc.base !== previous.doc.base) return local
  if (remote.doc.base !== previous.doc.base) return remote
  const next = {
    ...remote,
    device: local.device !== previous.device ? local.device : remote.device,
    live: local.live !== previous.live ? local.live : remote.live,
  }
  if (local.doc.layers === previous.doc.layers) return next
  const layers = mergeLayers(previous.doc.layers, local.doc.layers, remote.doc.layers)
  return { ...next, doc: { ...remote.doc, pristine: false, layers } }
}

function mergeLayers(previous: Layer[], local: Layer[], remote: Layer[]): Layer[] {
  if (local === previous) return remote
  if (remote === previous) return local
  const before = new Map(previous.map((layer) => [layer.id, layer]))
  const incoming = new Map(remote.map((layer) => [layer.id, layer]))
  const mine = new Map(local.map((layer) => [layer.id, layer]))
  const kept = previous.filter((layer) => mine.has(layer.id))
  const reordered = local.filter((layer) => before.has(layer.id)).some((l, i) => kept[i]?.id !== l.id)
  const order = reordered ? [...mine.keys(), ...incoming.keys()] : [...incoming.keys(), ...mine.keys()]
  const layers: Layer[] = []
  for (const id of new Set(order)) {
    const layer = mine.get(id)
    const original = before.get(id)
    const other = incoming.get(id)
    if (!layer && original) continue
    if (layer && layer !== original && other && (layer.items || other.items)) {
      // The first mark keeps its ID when a layer becomes a drawing or undo turns it back.
      const prior = original?.items ?? (original ? [original] : [])
      const marks = layer.items ?? [layer]
      const items = mergeLayers(prior, marks, other.items ?? [other])
      layers.push(sameLayers(items, marks) ? layer : withItems(layer, items))
      continue
    }
    const chosen = layer && layer !== original ? layer : other
    if (chosen) layers.push(chosen)
  }
  return layers
}

export function useWorkspace(
  link: Link,
  doc: Doc,
  device: Device,
  receive: (page: Page, initial: boolean) => void,
  showWorkspace: () => void,
  notify: (message: string) => void,
) {
  const { host, live, session, participant } = link
  const token = session.enabled && !participant ? session.token : ''
  const channel = useRef<Channel | undefined>(undefined)
  const latest = useRef({ doc, device, live, receive, showWorkspace, notify })
  latest.current = { doc, device, live, receive, showWorkspace, notify }
  const [preview, setPreview] = useState<{ doc: Doc; layer: Layer }>()
  const [loaded, setLoaded] = useState('')
  const [error, setError] = useState('')
  const draft = useCallback((layer?: Layer) => channel.current?.draft(layer), [])

  useLayoutEffect(() => {
    channel.current?.change({ doc, device, live })
  }, [doc, device, live])

  useEffect(() => {
    setLoaded('')
    setPreview(undefined)
    setError('')
    if (!token) return
    const client = uid()
    const lifetime = new AbortController()
    const { signal } = lifetime
    let reading: AbortController | undefined
    let retry = 0
    let baseId = ''
    let version = 0
    let previewVersion = 0
    let joined = false
    let current: Page = latest.current
    let confirmed: Page | undefined
    let rejected: Doc | undefined
    let drawing: Layer | undefined
    let sent: Layer | undefined
    let committing: Layer | undefined
    let previewReady = false
    let sending = false
    let timer = 0
    let renewal = 0

    // Coalesce moves behind one request. Renew a stationary stroke before the relay's 4s expiry.
    function schedulePreview() {
      if ((!previewReady && !committing) || sending || timer || signal.aborted) return
      clearTimeout(renewal)
      const next = committing ?? drawing
      if (next !== sent) timer = window.setTimeout(previewNext, next ? 32 : 0)
      else if (next) renewal = window.setTimeout(previewNext, 1500)
    }

    async function previewNext() {
      timer = 0
      const next = committing ?? drawing
      if ((!previewReady && !committing) || (!next && !sent) || signal.aborted) return
      sent = next
      sending = true
      try {
        await request(
          'workspace-preview',
          token,
          'PUT',
          { version, client, workspaceId: session.workspaceId, preview: sent ?? null },
          undefined,
          signal,
        )
      } catch {
        // The committed document is sent independently and retried on failure.
      } finally {
        sending = false
        schedulePreview()
      }
    }

    channel.current = {
      change(page) {
        if (same(page, current)) return
        if (host && joined && !current.live && page.live) latest.current.showWorkspace()
        // A document PUT clears its preview atomically. Only cancellations need a separate null.
        previewReady = false
        drawing = undefined
        current = page
        if (confirmed || rejected) reading?.abort()
      },
      draft(layer) {
        drawing = layer
        schedulePreview()
      },
    }

    async function write(page: Page) {
      const { base, layers, name, webControl, pristine, sample } = page.doc
      const limit = workspaceLimit(layers)
      if (limit) throw Object.assign(Error(limit), { status: 400 })
      const response = await request(
        'workspace',
        token,
        'PUT',
        {
          version,
          client,
          workspaceId: session.workspaceId,
          device: page.device,
          live: page.live,
          name,
          layers,
          webControl,
          pristine,
          sample,
          ...(base === confirmed?.doc.base ? { baseId } : { base }),
        },
        undefined,
        signal,
      )
      const saved = await response.json()
      if (signal.aborted) return
      version = saved.version
      baseId = saved.baseId
      confirmed = page
      sent = undefined
      rejected = undefined
      setPreview(undefined)
      setLoaded(token)
    }

    async function accept(update: Update) {
      if (update.paired && host && (!joined || (!current.live && update.live))) latest.current.showWorkspace()
      joined = update.paired
      if (host && !update.version) setLoaded(token)
      const layer = update.previewClient !== client ? (update.preview ?? undefined) : undefined
      const previewAssets = layer ? layerAssets([layer]) : []
      if (update.version > version) {
        previewReady = false
        sent = undefined
        const base = update.baseId === baseId ? confirmed?.doc.base : update.base
        if (!base) throw Error('원본 화면을 다시 불러오는 중입니다.')
        await hydrate([base, ...layerAssets(update.layers), ...previewAssets])
        if (signal.aborted) return
        // Finishing the local gesture can commit another change. Merge it against the same revision.
        while (drawing && !signal.aborted) await new Promise((resolve) => setTimeout(resolve, 30))
        if (signal.aborted) return
        const { name, layers, webControl, sample, pristine, device, live } = update
        const received = { base, name, layers, webControl, sample, pristine }
        const previous = confirmed
        const sameDoc =
          previous &&
          base === previous.doc.base &&
          name === previous.doc.name &&
          webControl === previous.doc.webControl &&
          sample === previous.doc.sample &&
          pristine === previous.doc.pristine &&
          sameLayers(layers, previous.doc.layers)
        const remote = { doc: sameDoc ? previous.doc : received, device, live }
        const next = previous ? merge(previous, current, remote) : remote
        if (
          previous &&
          previous.doc !== current.doc &&
          next === remote &&
          remote.doc.base !== previous.doc.base
        )
          latest.current.notify(
            '다른 기기에서 새 화면을 열었습니다. 이전 작업은 실행 취소로 복원할 수 있습니다.',
          )
        baseId = update.baseId
        version = update.version
        confirmed = remote
        current = next
        latest.current.receive(next, !previous)
        setLoaded(token)
      } else if (previewAssets.length) {
        await hydrate(previewAssets)
        if (signal.aborted) return
      }
      previewVersion = update.previewVersion
      setPreview(layer && confirmed ? { doc: confirmed.doc, layer } : undefined)
    }

    // A single writer and reader share the version cursor. Local input interrupts only an idle read.
    async function sync() {
      let initial = true
      let refresh = false
      while (!signal.aborted) {
        const page = current
        const writing =
          !initial && !refresh && page.doc !== rejected && (confirmed ? !same(page, confirmed) : host)
        try {
          if (writing) {
            // A slow save may outlive the preview. Keep only this stroke on the confirmed base alive.
            if (sent && !page.live && page.doc.base === confirmed?.doc.base) {
              committing = sent
              schedulePreview()
            }
            await write(page)
          } else {
            // Resume only once all pending writes have settled, even if the pen hasn't moved.
            if (!previewReady && !refresh && confirmed && same(page, confirmed)) {
              previewReady = true
              schedulePreview()
            }
            const query = new URLSearchParams({
              version: String(version),
              baseId,
              previewVersion: String(previewVersion),
              paired: joined ? '1' : '0',
            })
            reading = new AbortController()
            const path = initial || refresh ? 'workspace' : 'workspace?' + query
            const response = await request(path, token, 'GET', undefined, undefined, reading.signal)
            const update: Update | undefined = response.status === 204 ? undefined : await response.json()
            if (signal.aborted) return
            reading = undefined
            if (update) await accept(update)
            initial = refresh = false
          }
          if (!signal.aborted && !rejected) setError('')
        } catch (e) {
          if (signal.aborted) return
          if (reading?.signal.aborted) continue
          if (writing && e instanceof Error && 'status' in e) {
            if (e.status === 409) {
              refresh = true
              continue
            }
            if (e.status === 400 || e.status === 413) {
              // Keep receiving changes. Only a different document can repair a rejected payload.
              rejected = page.doc
              setError(reason(e))
              continue
            }
          }
          setPreview(undefined)
          setError(reason(e))
          await new Promise((resolve) => {
            retry = window.setTimeout(resolve, 1200)
          })
        } finally {
          committing = undefined
          reading = undefined
        }
      }
    }
    void sync()
    return () => {
      channel.current = undefined
      lifetime.abort()
      reading?.abort()
      clearTimeout(timer)
      clearTimeout(renewal)
      clearTimeout(retry)
    }
  }, [token, session.pairKey, session.workspaceId, host])

  return {
    draft,
    preview: preview?.doc === doc ? preview.layer : undefined,
    error,
    loading: link.initializing || (!!token && loaded !== token),
  }
}
