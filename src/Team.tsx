import { useLayoutEffect, useRef, useState } from 'react'
import { QRCodeSVG } from 'qrcode.react'
import {
  Camera,
  ChevronDown,
  ChevronRight,
  Copy,
  Eye,
  EyeOff,
  GitBranch,
  GitPullRequestArrow,
  Link2,
  LogOut,
  PenLine,
  RefreshCw,
  Square,
  UserPlus,
  UserRoundMinus,
} from 'lucide-react'
import { Button, Modal } from './controls'
import { InvitationTabs, invitationUrl, macInvitation } from './Invitation'
import { request, reason, type Link } from './Link'
import { StrokeIcon } from './Inspector'
import type { Layer } from './model'
import type { Team } from './useTeam'
import './team.css'

type Invite = { key: string; name: string; id: string }
export function TeamDialog({
  link,
  team,
  close,
  connect,
  freeze,
}: {
  link: Link
  team: Team
  close: () => void
  connect: () => void
  freeze?: () => Promise<void>
}) {
  const { session, host, participant } = link
  const app = host ? macInvitation : undefined
  const [joining, setJoining] = useState(false)
  const [address, setAddress] = useState('')
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [invite, setInvite] = useState<Invite>()
  const invitation = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (invite) invitation.current?.scrollIntoView({ block: 'nearest' })
  }, [invite])
  const [path, setPath] = useState(0)
  const [copied, setCopied] = useState(false)
  const [confirm, setConfirm] = useState('')
  const { summary } = team
  const addresses = [
    ...(session.origin ? [session.origin] : []),
    ...session.urls.map((url) => new URL(url).origin),
    'http://localhost:' + session.guestPort,
  ]
  const url = (addresses[path] ?? addresses[0]) + '/#key=' + invite?.key
  async function run(fn: () => Promise<void>) {
    setBusy(true)
    setError('')
    try {
      await fn()
    } catch (e) {
      setError(reason(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal title="화면 공유" close={close}>
      <fieldset disabled={busy} className="team">
        {app && (
          <InvitationTabs
            label="내 화면 공유"
            joining={joining}
            select={(join) => {
              setJoining(join)
              setError('')
            }}
          />
        )}
        {joining && app ? (
          <form
            className="join-invitation"
            onSubmit={(e) => {
              e.preventDefault()
              void run(async () => {
                await app.postMessage(invitationUrl(address.trim()).href)
                close()
              })
            }}
          >
            <p>받은 초대 링크를 붙여넣으세요. 지금 작업은 그대로 두고 새 창에서 참여합니다.</p>
            <input
              aria-label="참여자 초대 링크"
              placeholder="참여자 초대 링크"
              type="password"
              autoComplete="off"
              autoFocus
              value={address}
              onChange={(e) => setAddress(e.target.value)}
            />
            <Button
              type="submit"
              label="참여하기"
              icon={Link2}
              className="primary"
              disabled={!address.trim()}
            >
              {busy ? '연결 중…' : '참여하기'}
            </Button>
          </form>
        ) : !session.enabled ? (
          <>
            <p>
              연결을 켜고 참여자별 초대 링크를 만드세요. 참여자는 공유 화면을 보고 캡처하거나 본인 레이어를
              편집할 수 있습니다.
            </p>
            <Button
              label="공유 연결 켜기"
              className="primary"
              icon={Link2}
              onClick={() => run(() => link.configure(true, true))}
            >
              공유 연결 켜기
            </Button>
          </>
        ) : (
          <>
            <div className="row">
              <strong>{participant ? participant.name + ' · 참여자' : '메인 · 조작 권한 있음'}</strong>
              {!link.live && (
                <Button
                  label="실시간 화면 보기"
                  icon={Camera}
                  onClick={() => {
                    link.setLive(true)
                    close()
                  }}
                >
                  실시간 보기
                </Button>
              )}
            </div>
            <div className="team-board">
              <strong>{summary?.board ? '공동 편집 · ' + summary.board.name : '공동 편집'}</strong>
              {summary?.board ? (
                <>
                  <p className="small">
                    {participant && !team.active
                      ? '공동 편집을 열면 지금 작업 중인 화면이 바뀝니다. 필요한 개인 작업은 먼저 PNG로 저장하세요.'
                      : '각자 자신의 레이어에 그립니다. 다른 사람의 그림은 레이어 패널에서 필요한 항목만 가져와 수정하세요.'}
                  </p>
                  {!team.active ? (
                    <Button
                      icon={GitBranch}
                      label="공동 편집 열기"
                      className="primary"
                      onClick={() =>
                        run(async () => {
                          await team.join()
                          close()
                        })
                      }
                    >
                      공동 편집 열기
                    </Button>
                  ) : (
                    <Button
                      icon={LogOut}
                      label="혼자 편집하기"
                      disabled={team.unsaved && !team.error}
                      onClick={() => {
                        team.leave()
                        close()
                      }}
                    >
                      내 레이어로 혼자 편집하기
                    </Button>
                  )}
                  {!participant && (
                    <Button
                      label={confirm === 'board' ? '공동 편집 종료 확인' : '공동 편집 종료'}
                      icon={Square}
                      className="stop"
                      onClick={() => {
                        if (confirm !== 'board') return setConfirm('board')
                        void run(async () => {
                          await team.stop()
                          setConfirm('')
                        })
                      }}
                    >
                      {confirm === 'board' ? '서버의 공동 편집본 삭제 확인' : '공동 편집 종료'}
                    </Button>
                  )}
                  {confirm === 'board' && (
                    <p className="small">
                      각자 가져온 항목과 본인 레이어만 남습니다. 필요한 수정안을 먼저 가져오거나 PNG로
                      저장하세요.
                    </p>
                  )}
                </>
              ) : participant ? (
                <p className="small">
                  메인이 공동 편집을 시작하면 여기서 참여할 수 있습니다. 실시간 화면에서 펜을 누르면 개인
                  캡처에 그릴 수 있습니다.
                </p>
              ) : link.live ? (
                <>
                  <p className="small">
                    함께 그릴 장면을 먼저 고정하세요. 화면을 확인한 뒤 공동 편집을 시작할 수 있습니다.
                  </p>
                  <Button
                    label="공유할 장면 고정"
                    className="primary"
                    icon={Camera}
                    disabled={!freeze}
                    onClick={() => freeze && run(freeze)}
                  >
                    공유할 장면 고정
                  </Button>
                </>
              ) : (
                <>
                  <p className="small">
                    초대받은 사람이 이 화면에 함께 그릴 수 있습니다. 원본과 숨긴 레이어까지 모두 공유하므로
                    시작하기 전에 확인하세요.
                  </p>
                  <Button
                    label="현재 화면으로 공동 편집 시작"
                    icon={PenLine}
                    className="primary"
                    onClick={() =>
                      run(async () => {
                        await team.start()
                        close()
                      })
                    }
                  >
                    현재 화면으로 공동 편집 시작
                  </Button>
                </>
              )}
            </div>
            {host && (
              <>
                <div className="row">
                  <strong>참여자 초대</strong>
                  <Button icon={Link2} label="공유할 웹 또는 앱 선택" onClick={connect}>
                    웹 · 앱 선택
                  </Button>
                </div>
                <p className="small">
                  한 사람에게 링크 하나를 보내세요. 초대가 유지되는 동안 이후에 연결한 화면도 보입니다. 서비스
                  조작과 T3 Code 입력은 메인만 할 수 있습니다.
                </p>
                <div className="row">
                  <input
                    aria-label="참여자 이름"
                    maxLength={24}
                    placeholder="참여자 이름"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                  />
                  <Button
                    label="초대 링크 만들기"
                    icon={UserPlus}
                    disabled={!name.trim()}
                    onClick={() =>
                      run(async () => {
                        setInvite(
                          await (await request('invitations', session.token, 'POST', { name })).json(),
                        )
                        setCopied(false)
                        setName('')
                        team.refresh()
                      })
                    }
                  >
                    링크 만들기
                  </Button>
                </div>
                {invite && (
                  <div className="invite" ref={invitation}>
                    <QRCodeSVG value={url} size={128} marginSize={2} />
                    <div>
                      <strong>{invite.name} · 참여자 전용</strong>
                      <p className="small">
                        태블릿 앱으로 스캔하거나 브라우저에서 링크를 여세요. Mac 앱에서는 화면 공유 → 초대
                        링크로 참여를 선택하세요.
                      </p>
                      <select
                        aria-label="초대 연결 경로"
                        value={path}
                        onChange={(e) => {
                          setPath(+e.target.value)
                          setCopied(false)
                        }}
                      >
                        {addresses.map((address, i) => (
                          <option key={address} value={i}>
                            {address.includes('://localhost:') ? 'USB · ' : ''}
                            {new URL(address).host}
                          </option>
                        ))}
                      </select>
                      <input
                        type="text"
                        readOnly
                        aria-label="참여자 초대 주소"
                        value={url}
                        onFocus={(e) => e.currentTarget.select()}
                      />
                      <Button
                        label="초대 주소 복사"
                        icon={Copy}
                        onClick={() =>
                          run(async () => {
                            if (!navigator.clipboard) throw Error('주소를 선택해 직접 복사해 주세요.')
                            await navigator.clipboard.writeText(url)
                            setCopied(true)
                          })
                        }
                      >
                        {copied ? '복사됨' : '초대 주소 복사'}
                      </Button>
                    </div>
                  </div>
                )}
              </>
            )}
            {summary?.people
              .filter((p) => p.id !== 'main')
              .map((p) => (
                <div className="row person" key={p.id}>
                  <span>
                    {p.name} · {p.count}개
                  </span>
                  {host && (
                    <div className="row">
                      <Button
                        icon={Link2}
                        label={p.name + ' 초대 주소 보기'}
                        onClick={() =>
                          run(async () => {
                            setInvite(await (await request('invitations?id=' + p.id, session.token)).json())
                            setCopied(false)
                            setConfirm('')
                          })
                        }
                      />
                      <Button
                        icon={UserRoundMinus}
                        className="stop"
                        label={p.name + ' 초대 해제'}
                        onClick={() =>
                          run(async () => {
                            if (confirm !== p.id) return setConfirm(p.id)
                            await request('invitations', session.token, 'DELETE', { id: p.id })
                            if (invite?.id === p.id) setInvite(undefined)
                            setConfirm('')
                            team.refresh()
                          })
                        }
                      >
                        {confirm === p.id ? '레이어 삭제 및 해제 확인' : '초대 해제'}
                      </Button>
                    </div>
                  )}
                </div>
              ))}
          </>
        )}
      </fieldset>
      {(error || team.error) && <p role="alert">{error || team.error}</p>}
    </Modal>
  )
}

export function People({ team, take }: { team: Team; take: (layers: Layer[]) => void }) {
  const [marked, setMarked] = useState<string[]>([])
  const [expanded, setExpanded] = useState<string[]>([])
  function visibility(id: string, name: string, initial = false) {
    const hidden = team.hidden.includes(id) !== initial
    return (
      <Button
        label={(hidden ? '표시 · ' : '숨기기 · ') + name}
        icon={hidden ? EyeOff : Eye}
        onClick={() => team.toggle(id)}
      />
    )
  }
  return (
    <div className="people">
      {team.error && (
        <Button icon={RefreshCw} label="동기화 다시 시도" onClick={team.retry}>
          {team.error} · 재시도
        </Button>
      )}
      {team.groups.map((person) => {
        const { id, name, layers } = person
        const open = expanded.includes(id)
        const selected = layers.filter((l) => marked.includes(id + '/' + l.id))
        function copy(items: Layer[]) {
          take(items)
          const keys = items.map((l) => id + '/' + l.id)
          setMarked((old) => old.filter((key) => !keys.includes(key)))
          team.hideCopied(id, items)
        }
        return (
          <div key={id}>
            <div className="person-row">
              <Button
                label={name + ' 레이어'}
                icon={open ? ChevronDown : ChevronRight}
                aria-expanded={open}
                onClick={() => setExpanded(open ? expanded.filter((v) => v !== id) : [...expanded, id])}
              >
                <span>{name}</span>
                <small>{layers.length}</small>
              </Button>
              {visibility(id, name + ' 레이어')}
            </div>
            {open &&
              [...layers].reverse().map((l) => {
                const key = id + '/' + l.id
                return (
                  <div className="person-row entry" key={l.id}>
                    <label>
                      <input
                        type="checkbox"
                        aria-label={'선택 · ' + name + ' · ' + l.name}
                        checked={marked.includes(key)}
                        onChange={(e) =>
                          setMarked(e.target.checked ? [...marked, key] : marked.filter((v) => v !== key))
                        }
                      />
                      {l.asset ? (
                        <img alt="" src={l.asset.src} />
                      ) : l.points && l.points.length > 1 ? (
                        <StrokeIcon item={l} />
                      ) : (
                        <i style={{ background: l.color }} />
                      )}
                      <span>{l.name}</span>
                    </label>
                    {visibility(key, name + ' · ' + l.name, l.hidden)}
                    <Button
                      label={'가져오기 · ' + name + ' · ' + l.name}
                      icon={GitPullRequestArrow}
                      onClick={() => copy([l])}
                    />
                  </div>
                )
              })}
            {open && layers.length > 0 && (
              <Button
                label={name + (selected.length ? ' 선택 레이어 가져오기' : ' 레이어 전체 가져오기')}
                className="take-all"
                icon={GitBranch}
                onClick={() => {
                  if (selected.length) copy(selected)
                  else {
                    take(layers)
                    if (!team.hidden.includes(id)) team.toggle(id)
                  }
                }}
              >
                {selected.length ? selected.length + '개 가져오기' : '전체 가져오기'}
              </Button>
            )}
          </div>
        )
      })}
      <div className="person-row self">
        <strong>{team.name} · 내 레이어</strong>
        <small>{team.error ? '동기화 오류' : team.unsaved ? '저장 중' : '동기화됨'}</small>
        {team.summary && visibility(team.summary.self, '내 레이어')}
      </div>
    </div>
  )
}
