import React, { useEffect, useRef, useState } from 'react'
import { ArrowUpRight, ChevronDown, Globe2, RefreshCw } from 'lucide-react'
import { api } from './utils'

const labels = {
  incoming: '待你确认',
  pending: '待对方确认',
  waiting: '正在连接',
  ok: '已同步',
  confirming: '待对方接收',
  retry: '等待重试',
  incomplete: '个别活动异常',
  auth: '连接失效',
  conflict: '部分冲突',
  empty: '范围不重合',
  catchingUp: '正在同步',
}
const hints = {
  pending: '请到对方日历的「数据管理 → 双向同步」确认连接。',
  confirming: '正在等待对方确认已接收本站更新。',
  retry: '暂时连不上对方，恢复后会自动补同步。',
  incomplete:
    '本站有记录异常缺失。请联系部署者核对数据库和备份，避免把缺失同步到其他站点。',
  auth: '请与对方核对连接是否仍有效。',
  conflict: '部分数据未同步，请核对社区名称、网址后缀和活动来源。',
  empty: '两站没有共同选择的社区，请调整同步范围。',
}
const warning =
  '任一站点的访客都能修改两站的同步范围。活动、报名名单、评分、评论和资料链接随之同步，可经其他站点继续同步。删除后 30 天内可恢复。请只连接可信的日历。'
const matching =
  '两站现有和今后新增的社区都会双向同步。名称和网址后缀相同的社区自动匹配，缺少的自动创建，遇到冲突会提示。'

export function SyncLocations({ slug, event, all }) {
  const [choice, choose] = useState(slug || all?.[0]?.slug)
  const [open, toggle] = useState(false)
  const [result, update] = useState(null)
  const community = all ? choice : slug
  const path = '/' + community + (event ? '/event/' + event : '')
  const rows = result?.path === path ? result.rows : null
  const failed = result?.path === path && result.failed
  useEffect(() => {
    if (!community || (all && !open)) return
    const ctrl = new AbortController()
    const query = new URLSearchParams({ community })
    if (event) query.set('event', event)
    async function read() {
      if (document.hidden) return
      try {
        const data = await api(
          'sync/locations?' + query,
          'GET',
          undefined,
          ctrl.signal,
        )
        if (!ctrl.signal.aborted) update({ path, rows: data })
      } catch {
        if (!ctrl.signal.aborted) update({ path, failed: true })
      }
    }
    read()
    const timer = setInterval(read, open ? 15000 : 60000)
    document.addEventListener('visibilitychange', read)
    return () => {
      ctrl.abort()
      clearInterval(timer)
      document.removeEventListener('visibilitychange', read)
    }
  }, [path, open, community, event, !!all])
  if (!community) return null
  const verified = rows?.filter((r) => r.verified).length || 0
  const count = rows?.length || 0
  const status = (r) =>
    r.verified
      ? '已核实'
      : r.state === 'ok'
        ? '待核实'
        : labels[r.state] || '待核实'
  return (
    <details
      className="siteList"
      onToggle={(e) => toggle(e.currentTarget.open)}
    >
      <summary>
        <Globe2 />
        {all ? '按社区查看同步站点' : '同步站点'}
        {!all && (
          <small>
            {failed
              ? '暂时无法查询'
              : !rows
                ? '正在查询…'
                : !count
                  ? '未连接其他站点'
                  : '已核实 ' +
                    (verified + 1) +
                    ' 个（含本站）' +
                    (count > verified
                      ? ' · ' + (count - verified) + ' 个待核实'
                      : '')}
          </small>
        )}
        <ChevronDown />
      </summary>
      {open && (
        <div className="siteContent">
          {all && (
            <select
              aria-label="查看社区同步站点"
              value={community}
              onChange={(e) => choose(e.target.value)}
            >
              {all.map((c) => (
                <option key={c.slug} value={c.slug}>
                  {c.name}
                </option>
              ))}
            </select>
          )}
          {event && count > 0 && (
            <p>
              在其他站点报过名？请用报名时的浏览器打开下方原站点，查看或取消报名。
            </p>
          )}
          <div className="siteEntry">
            <a href={path}>
              {location.host}
              <ArrowUpRight />
            </a>
            <b>本站</b>
          </div>
          {rows?.map((r) => (
            <div key={r.url} className="siteEntry">
              {r.verified ? (
                <a href={r.url + path} target="_blank" rel="noreferrer">
                  {new URL(r.url).host}
                  <ArrowUpRight />
                </a>
              ) : (
                <strong>{new URL(r.url).host}</strong>
              )}
              <b className={r.verified ? 'isVerified' : 'unverified'}>
                {status(r)}
              </b>
              {r.last && (
                <small>
                  {r.registrations && '此站有网页报名 · '}
                  上次同步 ·{' '}
                  {new Date(r.last).toLocaleString('zh-CN', {
                    timeZone: 'Asia/Shanghai',
                  })}
                </small>
              )}
            </div>
          ))}
          <p>
            {failed
              ? '暂时无法查询，请稍后重试。'
              : !rows
                ? '正在查询…'
                : !count
                  ? '当前社区没有直接连接其他站点。'
                  : '仅显示与本站直接连接的站点。已核实表示上次同步时对方返回了' +
                    (event ? '这场活动' : '这个社区') +
                    '。删除会同步，请另存历史备份。'}
          </p>
        </div>
      )}
    </details>
  )
}

function describe(scope, names) {
  if (!scope) return '等待确认'
  if (scope === '*') return '全部社区（含以后新增的社区）'
  return scope.map((s) => names.get(s) || '/' + s).join('、') || '无'
}

function Scope({ draft, all, busy, cancel, submit }) {
  const [selected, select] = useState(draft.scope === '*' ? [] : draft.scope)
  const [every, setEvery] = useState(draft.scope === '*')
  const ref = useRef(null)
  useEffect(() => {
    ref.current.closest('dialog')?.scrollTo(0, 0)
  }, [])
  const names = new Map(all.map((c) => [c.slug, c.name]))
  for (const { name, slug } of draft.communities) {
    const local = names.get(slug)
    names.set(slug, local && local !== name ? local + ' / ' + name : name)
  }
  for (const s of selected) if (!names.has(s)) names.set(s, s)
  return (
    <div className="syncBox" ref={ref}>
      <div>
        <p>{draft.id ? '修改同步范围' : '连接到'}</p>
        <strong>{draft.url}</strong>
      </div>
      <div className="transferTabs">
        {['全部社区', '指定社区'].map((text, i) => (
          <button
            key={text}
            aria-pressed={every === !i}
            disabled={busy}
            className={every === !i ? 'primary' : 'border'}
            onClick={() => setEvery(!i)}
          >
            {text}
          </button>
        ))}
      </div>
      {every ? (
        <p>{matching}</p>
      ) : (
        <>
          <div
            className="transferExtras syncChecks"
            role="group"
            aria-label="选择同步社区"
          >
            {[...names].map(([s, name]) => (
              <label key={s}>
                <input
                  type="checkbox"
                  checked={selected.includes(s)}
                  disabled={busy}
                  onChange={(e) =>
                    select(
                      e.target.checked
                        ? [...selected, s]
                        : selected.filter((x) => x !== s),
                    )
                  }
                />
                <span>{name}</span>
                <small>/{s}</small>
              </label>
            ))}
          </div>
          <p className={selected.length > 150 ? 'error' : ''}>
            已选 {selected.length} 个社区，最多可选 150 个。
          </p>
        </>
      )}
      {draft.offline && (
        <p>暂时无法读取对方的社区列表，仅显示本站和已选择的社区。</p>
      )}
      <div className="migrationInfo">{warning}</div>
      {draft.id ? (
        <p>移出同步范围的社区仍保留已同步的数据。</p>
      ) : (
        <p>发送后，请到对方日历的「数据管理 → 双向同步」确认一次。</p>
      )}
      <div className="actions">
        <button className="border" disabled={busy} onClick={cancel}>
          {draft.id ? '取消' : '上一步'}
        </button>
        <button
          className="primary"
          disabled={
            busy || (!every && (!selected.length || selected.length > 150))
          }
          onClick={() => submit(every ? '*' : selected)}
        >
          {busy ? '正在提交…' : draft.id ? '保存范围' : '发送申请'}
        </button>
      </div>
    </div>
  )
}

export default function Sync({ all, slug }) {
  const [url, setUrl] = useState('')
  const [draft, edit] = useState(null)
  const [peers, setPeers] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [statusError, setStatusError] = useState('')
  const [reading, setReading] = useState(false)
  const request = useRef(null)
  const names = new Map(all.map((c) => [c.slug, c.name]))
  const address = url.includes('://') ? url.trim() : 'https://' + url.trim()
  async function refresh() {
    request.current?.abort()
    const current = (request.current = new AbortController())
    try {
      setReading(true)
      const rows = await api('sync/status', 'GET', undefined, current.signal)
      if (current.signal.aborted) return
      setPeers(rows)
      setStatusError('')
    } catch (e) {
      if (!current.signal.aborted) setStatusError(e.message)
    } finally {
      if (!current.signal.aborted) setReading(false)
    }
  }
  useEffect(() => {
    refresh()
    const timer = setInterval(() => {
      if (!document.hidden) refresh()
    }, 5000)
    return () => {
      clearInterval(timer)
      request.current?.abort()
    }
  }, [])
  async function run(fn) {
    setBusy(true)
    setError('')
    try {
      await fn()
    } catch (e) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }
  function choose(peer) {
    run(async () => {
      if (peer) {
        const info =
          !peer.managed &&
          (await api('sync/inspect', 'POST', { url: peer.url }).catch(
            () => null,
          ))
        edit({
          ...peer,
          communities: info?.communities || [],
          offline: !info && !peer.managed,
        })
      } else {
        const info = await api('sync/inspect', 'POST', { url: address })
        const first = info.suggested || slug
        edit({ ...info, scope: first ? [first] : [] })
      }
    })
  }
  function matchAll(peer) {
    const target = peer ? peer.url : address
    if (
      !window.confirm(
        '一键匹配全部社区？\n' +
          target +
          '\n\n' +
          warning +
          '\n现有和今后新增的社区都会加入。' +
          (peer ? '' : '请到对方日历确认一次。'),
      )
    )
      return
    if (peer) return post('scope', { id: peer.id, scope: '*' })
    post('connect', { url: target, scope: '*' })
  }
  function post(action, body) {
    run(async () => {
      await api('sync/' + action, 'POST', body)
      if (action === 'connect') setUrl('')
      edit(null)
      await refresh()
    })
  }
  function peerRow(peer) {
    const { id, state, url, last, scope, effective, managed } = peer
    const incoming = state === 'incoming',
      pending = state === 'pending'
    const remove = incoming ? '拒绝' : pending ? '取消申请' : '断开连接'
    const changed =
      effective != null && describe(effective, names) !== describe(scope, names)
    return (
      <div className="syncPeer" key={id}>
        <div className="syncLine">
          <strong>{url}</strong>
          <span
            className={
              state === 'ok'
                ? 'blue'
                : incoming || pending
                  ? 'yellow'
                  : hints[state]
                    ? 'red'
                    : ''
            }
          >
            {labels[state] || '正在连接'}
          </span>
        </div>
        <p>同步范围 · {describe(scope, names)}</p>
        {changed && <p>实际同步 · {describe(effective, names)}</p>}
        {!!last && (
          <p>
            上次同步 ·{' '}
            {new Date(last).toLocaleString('zh-CN', {
              timeZone: 'Asia/Shanghai',
              hour12: false,
            })}
          </p>
        )}
        {hints[state] && <p>{hints[state]}</p>}
        {!!peer.conflicts?.length && (
          <ul className="syncConflicts">
            {peer.conflicts.map((text, i) => (
              <li key={i}>{text}</li>
            ))}
          </ul>
        )}
        {incoming && <div className="migrationInfo">{warning}</div>}
        {managed && <p>此连接由服务器预设，只能在此修改范围。</p>}
        <div className="syncTools">
          {!managed && (
            <button
              className="danger"
              disabled={busy}
              onClick={() => {
                if (
                  window.confirm(
                    remove +
                      '？\n' +
                      url +
                      '\n' +
                      (pending || incoming
                        ? '对方将无法通过此申请连接本站。'
                        : '两站将停止同步，已同步的数据会保留。'),
                  )
                )
                  post('remove', { id })
              }}
            >
              {remove}
            </button>
          )}
          {!incoming && !pending && scope !== '*' && (
            <button
              className="primary"
              disabled={busy}
              onClick={() => matchAll(peer)}
            >
              一键匹配全部社区
            </button>
          )}
          {incoming ? (
            <button
              className="primary"
              disabled={busy}
              onClick={() => post('approve', { id })}
            >
              确认连接
            </button>
          ) : (
            !pending && (
              <button
                className="border"
                disabled={busy}
                onClick={() => choose(peer)}
              >
                修改范围
              </button>
            )
          )}
        </div>
      </div>
    )
  }
  return (
    <div className="syncBox">
      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
      {draft ? (
        <Scope
          all={all}
          draft={draft}
          busy={busy}
          cancel={() => {
            edit(null)
            setError('')
          }}
          submit={(scope) =>
            draft.id
              ? post('scope', { id: draft.id, scope })
              : post('connect', { url: draft.url, scope })
          }
        />
      ) : (
        <>
          <form
            noValidate
            onSubmit={(e) => {
              e.preventDefault()
              if (url.trim() && !busy) choose()
            }}
          >
            <label>
              对方日历网址
              <input
                type="url"
                inputMode="url"
                maxLength={512}
                autoCapitalize="none"
                spellCheck={false}
                placeholder="粘贴日历首页或社区网址"
                required
                disabled={busy}
                value={url}
                onChange={(e) => {
                  setUrl(e.target.value)
                  setError('')
                }}
              />
            </label>
            <div className="syncConnect">
              <button
                type="button"
                className="primary"
                disabled={busy || !url.trim()}
                onClick={() => matchAll()}
              >
                一键匹配全部社区
              </button>
              <button className="border" disabled={busy || !url.trim()}>
                选择社区
              </button>
            </div>
            {busy && <p role="status">正在处理…</p>}
            <p>
              发送申请后，到对方日历的「数据管理 →
              双向同步」确认一次。网址后缀相同也要先连接。
            </p>
            <p>选择全部后，{matching}</p>
          </form>
          {all.length > 0 && <SyncLocations all={all} slug={slug} />}
          <div className="syncLine">
            <strong>站点连接{peers?.length ? ' · ' + peers.length : ''}</strong>
            <button disabled={reading || busy} onClick={refresh}>
              <RefreshCw />
              刷新状态
            </button>
          </div>
          {statusError && (
            <p role="alert" className="error">
              {statusError}
            </p>
          )}
          {!statusError && !peers?.length && (
            <p>{peers ? '还没有连接其他站点。' : '正在读取连接…'}</p>
          )}
          {peers?.filter((p) => p.state === 'incoming').map(peerRow)}
          {peers?.filter((p) => p.state !== 'incoming').map(peerRow)}
        </>
      )}
    </div>
  )
}
