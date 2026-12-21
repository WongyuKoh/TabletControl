import { randomUUID } from 'node:crypto'
import { RequestError } from './control.mjs'
import { picture, validateBoard, validateLayers } from './team.mjs'

const bad = () => new RequestError(400, '편집 문서와 기기 정보를 확인하세요.')
const stale = () => new RequestError(409, '편집 문서가 변경되었습니다. 최신 문서를 확인하세요.')
const initial = () => ({ version: 0, previewVersion: 0, paired: false, preview: null })

export function createWorkspace(validPng) {
  const waiting = new Set()
  let state = initial()
  let document, timer

  function wake() {
    for (const done of waiting) done()
  }

  function checkChange(data) {
    if (
      !Number.isSafeInteger(data?.version) ||
      data.version < 0 ||
      typeof data.client !== 'string' ||
      !/^[\w-]{1,96}$/.test(data.client)
    )
      throw bad()
    if (data.version !== state.version) throw stale()
  }

  function setPreview(preview, client) {
    clearTimeout(timer)
    state.preview = preview
    state.previewVersion++
    if (preview) {
      state.previewClient = client
      timer = setTimeout(() => setPreview(null), 4000)
      timer.unref()
    } else delete state.previewClient
    wake()
  }

  return {
    reset() {
      clearTimeout(timer)
      document = undefined
      state = initial()
      wake()
    },
    async read(query, host, res) {
      if (!host && !state.paired) {
        state.paired = true
        wake()
      }
      const version = query.get('version')
      const unchanged = () =>
        version === String(state.version) &&
        query.get('previewVersion') === String(state.previewVersion) &&
        query.get('paired') === (state.paired ? '1' : '0')
      if (unchanged() && !res.destroyed) {
        await new Promise((resolve) => {
          function done() {
            clearTimeout(timeout)
            waiting.delete(done)
            res.off('close', done)
            resolve()
          }
          const timeout = setTimeout(done, 1000)
          waiting.add(done)
          res.once('close', done)
        })
        if (res.destroyed || unchanged()) return
      }
      if (!document || version === String(state.version)) return { ...state }
      const result = { ...state, ...document }
      if (query.get('baseId') === document.baseId) delete result.base
      return result
    },
    update(data, host) {
      checkChange(data)
      if (!document && !host) throw new RequestError(403, '첫 편집 문서는 Mac에서만 만들 수 있습니다.')
      const { client, base, baseId, name, device, live, layers, webControl, pristine, sample } = data
      validateBoard(name, device)
      if (
        typeof live !== 'boolean' ||
        (webControl !== undefined && typeof webControl !== 'string') ||
        (pristine !== undefined && typeof pristine !== 'boolean') ||
        (sample !== undefined && typeof sample !== 'boolean') ||
        (base === undefined && !document)
      )
        throw bad()
      if (base === undefined && baseId !== document.baseId) throw stale()

      // 검증이 모두 끝난 뒤에만 원본과 레이어를 함께 교체한다.
      document = {
        client,
        baseId: base === undefined ? document.baseId : randomUUID(),
        base: base === undefined ? document.base : picture(base, validPng),
        name,
        device,
        live,
        layers: validateLayers(layers, validPng),
        webControl,
        pristine,
        sample,
      }
      state.version++
      if (state.preview) setPreview(null)
      else wake()
      return { version: state.version, baseId: document.baseId }
    },
    updatePreview(data) {
      checkChange(data)
      if (!document) throw stale()
      const { preview, client } = data
      setPreview(preview === null ? null : validateLayers([preview], validPng)[0], client)
    },
  }
}
