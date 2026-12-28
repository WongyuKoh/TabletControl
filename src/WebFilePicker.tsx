import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { FolderOpen, X } from 'lucide-react'
import { Button, Modal } from './controls'
import { reason, request } from './Link'

export type FileRequest = { id: string; client: number; accept: string; multiple: boolean }

export function WebFilePicker({
  chooser,
  target,
  token,
  signal,
  refresh,
  notify,
}: {
  chooser: FileRequest
  target: string
  token: string
  signal: AbortSignal
  refresh: () => void
  notify: (message: string) => void
}) {
  const input = useRef<HTMLInputElement>(null)
  const [error, setError] = useState('')
  const [sending, setSending] = useState(false)

  async function submit(files: File[] = []) {
    if (sending || signal.aborted) return
    if (files.length > 20 || files.reduce((sum, file) => sum + file.size, 0) > 20 * 1024 * 1024) {
      setError('한 번에 파일 20개, 합계 20MB까지 첨부할 수 있습니다.')
      return
    }
    const data = new FormData()
    data.set('id', target)
    data.set('chooser', chooser.id)
    for (const file of files) data.append('file', file)
    setSending(true)
    setError('')
    try {
      await request('web-files', token, 'POST', data, undefined, signal)
    } catch (e) {
      if (signal.aborted) return
      setSending(false)
      if ((e as { status?: number }).status === 409) notify(reason(e))
      else setError(reason(e))
    }
    if (!signal.aborted) refresh()
  }

  const cancel = useEffectEvent((event: Event) => {
    event.stopPropagation()
    void submit()
  })
  useEffect(() => {
    const field = input.current!
    field.addEventListener('cancel', cancel)
    // 응답이 늦거나 WebView가 비동기 호출을 막는 경우에도 버튼을 직접 누를 수 있다.
    if (navigator.userActivation?.isActive && !document.hidden) field.click()
    return () => field.removeEventListener('cancel', cancel)
  }, [])

  return createPortal(
    <Modal title="웹에 파일 첨부" close={() => void submit()}>
      <p>
        선택한 파일을 지금 조작 중인 웹사이트에 전달합니다.{' '}
        {chooser.multiple ? '최대 20개, 합계 20MB' : '파일 한 개, 최대 20MB'}까지 선택할 수 있습니다.
      </p>
      <input
        hidden
        ref={input}
        type="file"
        aria-label="웹 첨부 파일"
        accept={chooser.accept}
        multiple={chooser.multiple}
        onChange={(e) => {
          const files = Array.from(e.target.files ?? [])
          e.target.value = ''
          void submit(files)
        }}
      />
      {error && <p role="alert">{error}</p>}
      <div className="row">
        <Button
          label="파일 선택"
          className="primary"
          icon={FolderOpen}
          disabled={sending}
          onClick={() => input.current?.click()}
        >
          {sending ? '처리 중…' : '파일 선택'}
        </Button>
        <Button label="취소" icon={X} disabled={sending} onClick={() => void submit()}>
          취소
        </Button>
      </div>
    </Modal>,
    document.body,
  )
}
