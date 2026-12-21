import { Link2, Users } from 'lucide-react'
import { Button } from './controls'

type InvitationHandler = { postMessage: (address: string) => Promise<unknown> }
type MacWindow = Window & { webkit?: { messageHandlers?: { joinInvitation?: InvitationHandler } } }

// Only the Mac app's local editor has this handler. An invited window is a regular guest.
export const macInvitation = (window as MacWindow).webkit?.messageHandlers?.joinInvitation

export function invitationUrl(value: string) {
  const invalid = Error('받은 참여자 초대 링크 전체를 붙여넣으세요.')
  if (!URL.canParse(value)) throw invalid
  const url = new URL(value)
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    !/^#key=[\w-]{43}$/.test(url.hash)
  )
    throw invalid
  return url
}

export function InvitationTabs({
  label,
  joining,
  select,
}: {
  label: string
  joining: boolean
  select: (join: boolean) => void
}) {
  return (
    <div className="source-tabs invitation-tabs" role="group" aria-label="연결 방식">
      <Button label={label} icon={Users} active={!joining} onClick={() => select(false)}>
        {label}
      </Button>
      <Button label="초대 링크로 참여" icon={Link2} active={joining} onClick={() => select(true)}>
        초대 링크로 참여
      </Button>
    </div>
  )
}
