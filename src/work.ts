import { useLayoutEffect, useState } from 'react'
import { devices, type Device } from './example'
import { activeId } from './layers'
import { preparePictures, uid, type Doc } from './model'
import type { History } from './history'

type StoredHistory = Omit<History, 'current'> & { version: 1; device: Device }
type StoredWork = Doc & { history?: StoredHistory; revision?: string }
export type SaveState = 'saving' | 'saved' | 'document' | 'failed'

declare global {
  interface Window {
    tabletControlFlush?: () => Promise<SaveState>
  }
}

let connection: Promise<IDBDatabase> | undefined
function database() {
  if (!connection) {
    connection = new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open('tabletcontrol-studio', 1)
      open.onupgradeneeded = () => open.result.createObjectStore('work')
      open.onsuccess = () => {
        const db = open.result
        db.onversionchange = db.onclose = () => {
          connection = undefined
          db.close()
        }
        resolve(db)
      }
      open.onerror = () => {
        connection = undefined
        reject(open.error)
      }
    })
  }
  return connection
}

function validHistory(value: StoredHistory) {
  if (value.version !== 1 || !Object.hasOwn(devices, value.device)) return false
  const { back, forward, immediate } = value
  if (!Array.isArray(back) || !Array.isArray(forward)) return false
  if (immediate && immediate !== back.at(-1) && immediate !== forward.at(-1)) return false
  return [...back, ...forward].every((step) =>
    step?.ids
      ? step.ids instanceof Set && Array.isArray(step.layers) && (!step.order || Array.isArray(step.order))
      : !!step?.page?.doc?.base?.src && Array.isArray(step.page.doc.layers),
  )
}

// A reload can interrupt even an explicitly committed IndexedDB transaction.
// Keep only the in-flight revision in this tab until the next page loads.
const recoveryKey = 'tabletcontrol-pending'
let committed: { key: string; work: StoredWork } | undefined

// The editor replaces changed layers and steps. Reuse unchanged objects from
// the exact saved revision instead of copying entire screenshots into the tab.
function references(work?: StoredWork) {
  if (!work) return []
  return [work.base, ...work.layers, ...(work.history?.back ?? []), ...(work.history?.forward ?? [])]
}

function checkpoint(workKey: string, work: StoredWork) {
  try {
    const saved = committed?.key === workKey ? committed.work : undefined
    const refs = new Map(references(saved).map((item, i) => [item, i]))
    const data = JSON.stringify({ workKey, revision: saved?.revision, work }, (key, value) => {
      if (value instanceof Set) return [...value]
      if (key === 'immediate' && value) return value === work.history?.back.at(-1) ? 'back' : 'forward'
      if (refs.has(value)) return { ref: refs.get(value) }
      return value
    })
    sessionStorage.setItem(recoveryKey, data)
  } catch {
    // Private browsing and large drawings can exceed the tab's storage limit.
  }
}

function takeCheckpoint(workKey: string, saved?: StoredWork): StoredWork | undefined {
  try {
    const data = sessionStorage.getItem(recoveryKey)
    if (!data) return
    sessionStorage.removeItem(recoveryKey)
    const [navigation] = performance.getEntriesByType('navigation') as PerformanceNavigationTiming[]
    const reloaded = navigation ? navigation.type === 'reload' : performance.navigation?.type === 1
    if (!reloaded) return
    const refs = references(saved)
    const {
      workKey: key,
      revision,
      work,
    } = JSON.parse(data, (key, value) => {
      if (key === 'ids' && Array.isArray(value)) return new Set(value)
      if (Number.isInteger(value?.ref)) return refs[value.ref]
      return value
    })
    if (key !== workKey || revision !== saved?.revision || !work.base?.src || !Array.isArray(work.layers))
      return
    const h = work.history
    if (h.immediate) h.immediate = h.immediate === 'back' ? h.back.at(-1) : h.forward.at(-1)
    if (validHistory(h)) return work
  } catch {
    // A missing or unreadable checkpoint must not prevent normal restoration.
  }
}

export async function restoreWork(device: Device, workKey = 'current') {
  const db = await database()
  const saved = await new Promise<StoredWork | undefined>((resolve, reject) => {
    const read = db.transaction('work').objectStore('work').get(workKey)
    read.onsuccess = () => resolve(read.result)
    read.onerror = () => reject(read.error)
  })
  if (saved) committed = { key: workKey, work: saved }
  const recovered = takeCheckpoint(workKey, saved)
  const work = recovered ?? saved
  if (!work) return
  // The v1 store originally held just a Doc. Keep the timeline out of Doc so
  // capturing another page never embeds an entire previous history in a step.
  const { history, activeLayerId, revision, ...doc } = work
  await preparePictures(doc)
  let warn: string | undefined
  if (recovered) {
    try {
      await write(db, workKey, recovered)
    } catch {
      checkpoint(workKey, recovered)
      warn = '마지막 편집을 복원했지만 자동 저장에 실패했습니다. PNG로 저장하세요.'
    }
  }
  const selection = doc.pristine && !activeLayerId ? undefined : activeId(doc.layers, activeLayerId)
  const current = { doc, selection, device }
  if (history && validHistory(history)) {
    const { back, forward, immediate } = history
    return { initial: { current: { ...current, device: history.device }, back, forward, immediate }, warn }
  }
  return {
    initial: { current, back: [], forward: [] },
    warn: history ? '그림은 복원했지만 실행 취소 기록을 읽을 수 없습니다.' : undefined,
  }
}

async function write(db: IDBDatabase, workKey: string, work: StoredWork) {
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction('work', 'readwrite')
    tx.oncomplete = () => resolve()
    tx.onabort = () => reject(tx.error)
    tx.objectStore('work').put(work, workKey)
    // Dispatch the commit now. A navigation can tear down the event loop
    // before IndexedDB's implicit commit at the end of the next task.
    tx.commit?.()
  })
  committed = { key: workKey, work }
}

async function saveWork(work: StoredWork, workKey: string, isLatest: () => boolean): Promise<SaveState> {
  const db = await database()
  // A single structured clone preserves Set, shared strokes and the identity
  // of the immediate restore step. A partial write cannot mix two revisions.
  try {
    await write(db, workKey, work)
    return 'saved'
  } catch {
    // Large deleted screenshots can exceed the storage quota. Protect the drawing first.
    if (!isLatest()) return 'failed'
    const { history, ...doc } = work
    await write(db, workKey, doc)
    return 'document'
  }
}

function writer(workKey: string) {
  let latest: StoredWork | undefined
  let pending: (() => Promise<SaveState>) | undefined
  let active: Promise<SaveState> | undefined
  let last: SaveState = 'saved'
  // Start on the first change, then coalesce edits while a transaction is in flight.
  async function drain() {
    let state: SaveState = 'saved'
    while (pending) {
      const job = pending
      pending = undefined
      state = await job()
    }
    active = undefined
    last = state
    return state
  }
  return {
    save({ current, back, forward, immediate }: History, syncedLayer?: string) {
      const work: StoredWork = {
        ...current.doc,
        syncedLayer,
        activeLayerId: current.selection,
        revision: uid(),
        history: { version: 1, device: current.device, back, forward, immediate },
      }
      latest = work
      let writing: Promise<SaveState> | undefined
      pending = () =>
        (writing ??= saveWork(work, workKey, () => latest === work).catch(() => 'failed' as const))
      return (active ??= drain())
    },
    onPageHide() {
      if (active && latest) checkpoint(workKey, latest)
    },
    async flush() {
      // On pagehide there may be no next task to drain the final queued change.
      // IndexedDB orders this transaction after the current one.
      while (pending || active) {
        if (!active) active = drain()
        await active
      }
      return last
    },
  }
}

export function useAutosave(history: History, dirty: boolean, syncedLayer?: string, workKey = 'current') {
  const [store] = useState(() => writer(workKey))
  const [state, setState] = useState<SaveState>('saved')
  useLayoutEffect(() => {
    const onHide = () => {
      if (document.hidden) void store.flush()
    }
    window.tabletControlFlush = store.flush
    window.addEventListener('pagehide', store.onPageHide)
    window.addEventListener('pagehide', store.flush)
    document.addEventListener('visibilitychange', onHide)
    return () => {
      delete window.tabletControlFlush
      window.removeEventListener('pagehide', store.onPageHide)
      window.removeEventListener('pagehide', store.flush)
      document.removeEventListener('visibilitychange', onHide)
    }
  }, [store])
  useLayoutEffect(() => {
    if (!dirty) return
    let current = true
    setState('saving')
    void store.save(history, syncedLayer).then((result) => {
      if (current) setState(result)
    })
    return () => {
      current = false
    }
  }, [store, dirty, history, syncedLayer])
  return state
}
