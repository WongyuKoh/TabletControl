import { useEffect, useMemo, useRef, useState } from 'react'
import type { Device } from './example'
import { request, reason, type Link } from './Link'
import { hydrate, type Doc, type Layer, type LayerStack, type Picture } from './model'

type Person = { id: string; name: string; version: number; count: number }
type Summary = {
  self: string
  people: Person[]
  board?: { id: string; name: string; device: Device }
}
type Group = { version: number; layers: Layer[] }
type Room = {
  id: string
  token: string
  base: Picture
  mine: Group
  writing: boolean
  others: Map<string, Group>
}

async function readGroup(token: string, board: string, owner: string, signal?: AbortSignal): Promise<Group> {
  const group: Group = await (
    await request('layers?board=' + board + '&owner=' + owner, token, 'GET', undefined, undefined, signal)
  ).json()
  await hydrate(group.layers.map((l) => l.asset))
  return group
}

export function useTeam(
  link: Link,
  doc: Doc,
  device: Device,
  enter: (doc: Doc, device: Device) => void,
  notify: (s: string) => void,
) {
  const token = link.session.enabled ? link.session.token : ''
  const [summary, setSummary] = useState<Summary>()
  const [room, setRoom] = useState<Room>()
  const [others, setOthers] = useState<Map<string, Group>>(new Map())
  const [hidden, setHidden] = useState<string[]>([])
  const [failure, setFailure] = useState('')
  const [networkError, setNetworkError] = useState('')
  const [saving, setSaving] = useState(false)
  const [revision, refresh] = useState(0)
  const current = useRef({ doc, device, enter, token, notify })
  current.current = { doc, device, enter, token, notify }
  const active = room?.token === token && room.base === doc.base ? room : undefined

  function leave() {
    setRoom(undefined)
    setOthers(new Map())
    setFailure('')
    setSaving(false)
  }
  useEffect(() => {
    if (room && !active) leave()
  }, [room, active])
  useEffect(() => {
    if (!token) {
      setNetworkError('')
      setSummary(undefined)
      return
    }
    let timer = 0
    const controller = new AbortController()
    const { signal } = controller
    async function poll() {
      try {
        if (document.hidden) return
        const state: Summary = await (
          await request('team', token, 'GET', undefined, undefined, signal)
        ).json()
        if (signal.aborted) return
        setSummary((prev) => (JSON.stringify(prev) === JSON.stringify(state) ? prev : state))
        if (active) {
          if (state.board?.id !== active.id) {
            leave()
            current.current.notify('공동 편집이 종료되었습니다. 내 레이어는 이 기기에 남습니다.')
            return
          }
          // Fetch only the groups that changed. Never replace an in-progress local stroke.
          const next = new Map<string, Group>()
          await Promise.all(
            state.people.map(async (person) => {
              if (person.id === state.self) {
                const mine = active.mine
                if (
                  person.version <= mine.version ||
                  active.writing ||
                  current.current.doc.layers !== mine.layers
                )
                  return
                const changed = await readGroup(token, active.id, person.id, signal)
                const latest = current.current
                if (
                  signal.aborted ||
                  active.writing ||
                  active.mine !== mine ||
                  latest.doc.layers !== mine.layers
                )
                  return
                active.mine = changed
                latest.enter({ ...latest.doc, layers: changed.layers }, latest.device)
                return
              }
              const cached = active.others.get(person.id)
              next.set(
                person.id,
                cached?.version === person.version
                  ? cached
                  : await readGroup(token, active.id, person.id, signal),
              )
            }),
          )
          if (signal.aborted) return
          if (
            next.size !== active.others.size ||
            [...next].some(([id, group]) => active.others.get(id) !== group)
          ) {
            active.others = next
            setOthers(next)
          }
        }
        setNetworkError('')
      } catch (e) {
        if (!signal.aborted) setNetworkError(reason(e))
      } finally {
        if (!signal.aborted) timer = window.setTimeout(poll, active ? 650 : 1400)
      }
    }
    void poll()
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [token, active, revision])

  // Coalesce fast edits. Serialize saves and compare the per-user version on the server.
  useEffect(() => {
    if (!active || saving || active.writing || active.mine.layers === doc.layers || failure) return
    const timer = window.setTimeout(async () => {
      active.writing = true
      setSaving(true)
      try {
        const { version } = await (
          await request('layers', token, 'PUT', {
            board: active.id,
            version: active.mine.version,
            layers: doc.layers,
          })
        ).json()
        active.mine = { version, layers: doc.layers }
      } catch (e) {
        if (current.current.doc.base === active.base) setFailure(reason(e))
      } finally {
        active.writing = false
        setSaving(false)
      }
    }, 160)
    return () => clearTimeout(timer)
  }, [token, active, doc.layers, saving, failure])

  function open(state: Summary, base: Picture, mine: Group) {
    if (!state.board || current.current.token !== token) return
    setSummary(state)
    setRoom({ id: state.board.id, token, base, mine, writing: false, others: new Map() })
    setHidden([])
    setOthers(new Map())
    setFailure('')
    enter({ base, name: state.board.name, layers: mine.layers }, state.board.device)
    link.setLive(false)
  }
  async function join() {
    const state: Summary = await (await request('team', token)).json()
    if (!state.board) throw Error('공동 편집이 종료되었습니다.')
    const [base, mine] = await Promise.all([
      request('board?id=' + state.board.id, token).then((r) => r.json()) as Promise<Picture>,
      readGroup(token, state.board.id, state.self),
    ])
    await hydrate([base])
    open(state, base, mine)
  }
  async function start() {
    const state: Summary = await (
      await request('board', token, 'POST', {
        base: doc.base,
        name: doc.name,
        layers: doc.layers,
        device,
      })
    ).json()
    open(state, doc.base, { version: 1, layers: doc.layers })
  }
  async function stop() {
    await request('board', token, 'DELETE', { id: summary?.board?.id })
    leave()
    refresh((n) => n + 1)
  }
  function toggle(id: string) {
    setHidden((old) => (old.includes(id) ? old.filter((v) => v !== id) : [...old, id]))
  }
  function hideCopied(person: string, items: Layer[]) {
    const visibility = new Map(items.map((l) => [person + '/' + l.id, !l.hidden]))
    setHidden((old) => {
      const next = new Set(old)
      for (const [key, hide] of visibility) {
        if (hide) next.add(key)
        else next.delete(key)
      }
      return [...next]
    })
  }
  const groups = useMemo(
    () =>
      active
        ? (summary?.people ?? [])
            .filter((p) => p.id !== summary?.self)
            .map((p) => ({ ...p, layers: others.get(p.id)?.layers ?? [] }))
        : [],
    [active, summary, others],
  )
  const visible = useMemo<LayerStack>(() => {
    if (!active || !summary) return [null]
    return summary.people
      .filter((p) => !hidden.includes(p.id))
      .map((person) => {
        if (person.id === summary.self) return null
        const source = others.get(person.id)?.layers ?? []
        return source.map((l) => (hidden.includes(person.id + '/' + l.id) ? { ...l, hidden: !l.hidden } : l))
      })
  }, [active, summary, others, hidden])
  return {
    summary,
    groups,
    visible,
    hidden,
    toggle,
    hideCopied,
    active: !!active,
    name: link.participant?.name ?? '메인',
    start,
    join,
    stop,
    leave,
    unsaved: !!active && (saving || active.mine.layers !== doc.layers),
    error: failure || networkError,
    retry: () => {
      setFailure('')
      refresh((n) => n + 1)
    },
    refresh: () => refresh((n) => n + 1),
  }
}
export type Team = ReturnType<typeof useTeam>
