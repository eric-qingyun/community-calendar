import React, { useState, useEffect, useRef } from 'react'
import { ChevronDown, Sparkles } from 'lucide-react'
import { api } from './utils'
import { personalAnalysis } from './poster'
import { splitRelay, uniqueNames, nameKey, relayParticipants } from './relay'
const listOf = (value) => uniqueNames(value.split(/\r?\n/))
export function RosterField({ value, onChange }) {
  return (
    <label>
      接龙名单（{listOf(value).length} 人）
      <textarea
        rows={5}
        value={value}
        onChange={(ev) => onChange(ev.target.value)}
        placeholder="每行一个姓名或昵称"
      />
      <p>
        请先征得参与人同意，删除联系方式和备注。姓名将公开显示，同名会合并。
      </p>
    </label>
  )
}
export function Participation({ item, signup, busy, submit }) {
  const [name, setName] = useState(''),
    [source, setSource] = useState('')
  const relay = splitRelay(source)
  const people = relayParticipants(relay, item.host || '')
  const oldKeys = new Set((item.roster || []).map(nameKey))
  const newKeys = new Set(people.map(nameKey))
  const added = people.filter((n) => !oldKeys.has(nameKey(n))).length
  const missing = (item.roster || []).filter((n) => !newKeys.has(nameKey(n)))
  const removed = missing.length
  const [checked, confirm] = useState(false)
  const review =
    relay.review || removed >= 3 || (removed > 0 && removed === oldKeys.size)
  const canUpdate = relay.names.length > 0 && added + removed > 0
  return (
    <form
      onSubmit={(ev) => {
        ev.preventDefault()
        if (!busy && (signup ? name.trim() : canUpdate && (!review || checked)))
          submit(
            signup ? 'vote' : 'roster',
            signup
              ? { mine: true, name: name.trim() }
              : { names: people, revision: item.rosterRevision || 0 },
          )
      }}
    >
      <h3>{item.title}</h3>
      {signup ? (
        <>
          <label>
            姓名或昵称
            <input
              required
              maxLength={40}
              placeholder="输入你的姓名或昵称"
              value={name}
              onChange={(ev) => setName(ev.target.value)}
            />
          </label>
          <p>名字将在活动页公开，建议与接龙昵称一致。同名只计一次。</p>
          <button className="primary" disabled={busy || !name.trim()}>
            确认报名
          </button>
        </>
      ) : (
        <>
          <label>
            最新接龙
            <textarea
              rows={5}
              value={source}
              disabled={busy}
              onChange={(ev) => {
                setSource(ev.target.value)
                confirm(false)
              }}
              placeholder="粘贴完整接龙，自动提取编号名单"
            />
          </label>
          {source.trim() &&
            (relay.names.length ? (
              <div className="rosterChanges" role="status">
                {canUpdate ? (
                  <>
                    本次接龙新增 <b>{added}</b> 人，移除 <b>{removed}</b> 人
                  </>
                ) : (
                  '接龙名单没有变化'
                )}
              </div>
            ) : (
              <p role="alert" className="error">
                {relay.warning ||
                  '未识别到名单，请检查接龙是否从「1. 姓名」开始。'}
              </p>
            ))}
          <p>
            请确认参与人同意公开姓名，并在原文中删去联系方式和备注。更新接龙不影响网页报名。
          </p>
          {canUpdate && review && (
            <div className="relayCheck">
              {relay.review && (
                <p>
                  请核对编号与备注。识别到的参与人有{' '}
                  {people.join('、') || '0 人'}。
                </p>
              )}
              {!!removed && <p>将从接龙中移除 {missing.join('、')}</p>}
              <label>
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={(ev) => confirm(ev.target.checked)}
                />
                我已核对本次变更
              </label>
            </div>
          )}
          <button
            className="primary"
            disabled={busy || !canUpdate || (review && !checked)}
          >
            确认更新
          </button>
        </>
      )}
    </form>
  )
}
export function ImportForm({
  raw,
  setRaw,
  provider,
  all,
  community,
  onCommunity,
  apply,
}) {
  const [error, setError] = useState(''),
    [loading, setLoading] = useState(false)
  const [asAgenda, setAgenda] = useState(false)
  const local = React.useMemo(
    () =>
      asAgenda
        ? { text: raw.trim(), names: [], host: '', review: true }
        : splitRelay(raw),
    [raw, asAgenda],
  )
  const active = useRef(null),
    pasted = useRef(false)
  useEffect(() => () => active.current?.abort(), [])
  async function analyze(value, auto = false) {
    if (active.current || !community) return
    const relay = auto ? splitRelay(value) : local
    if (relay.warning || (auto && relay.review)) return
    const { host, text } = relay
    if (!text || text.length > 4000)
      return setError('请粘贴含活动正文的文案，名单以外最多 4000 字。')
    const controller = new AbortController()
    active.current = controller
    setLoading(true)
    setError('')
    try {
      const result = await api(
        'analyze',
        'POST',
        {
          provider,
          text,
          ...(provider === 'private' ? personalAnalysis() : {}),
        },
        controller.signal,
      )
      if (!controller.signal.aborted)
        apply(
          { ...result, host: host || result.host },
          relayParticipants(relay),
        )
    } catch (e) {
      if (!controller.signal.aborted)
        setError(
          e.message === '该接口已移除'
            ? '所选接口已移除，请在右上角「API」重新选择。'
            : e.message,
        )
    } finally {
      active.current = null
      setLoading(false)
    }
  }
  return (
    <form
      onSubmit={(ev) => {
        ev.preventDefault()
        analyze(raw)
      }}
    >
      <label>
        发布社区
        <select
          required
          value={community}
          disabled={loading}
          onChange={(ev) => onCommunity(ev.target.value)}
        >
          <option value="" disabled>
            请选择发布社区
          </option>
          {all.map((c) => (
            <option key={c.slug} value={c.slug}>
              {c.name}
            </option>
          ))}
        </select>
      </label>
      <p>
        首位接龙人为发起人，其余为参与人。浏览器会先分离识别到的名单，只将活动正文发给
        AI。个人接口未配置或调用失败时，正文会发送给共享接口。请勿粘贴敏感信息。
      </p>
      <label>
        活动文案或群接龙
        <textarea
          autoComplete="off"
          rows={8}
          disabled={!community}
          placeholder={
            community ? '在这里粘贴完整接龙或活动文案' : '请先选择发布社区'
          }
          value={raw}
          readOnly={loading}
          onPaste={() => {
            pasted.current = true
          }}
          onChange={(ev) => {
            const value = ev.target.value
            setAgenda(false)
            setRaw(value)
            setError('')
            if (
              (pasted.current ||
                ev.nativeEvent.inputType === 'insertFromPaste') &&
              value.trim()
            )
              analyze(value, true)
            pasted.current = false
          }}
        />
      </label>
      {local.warning && (
        <p className="error" role="alert">
          {local.warning}
        </p>
      )}
      {(local.review || local.warning) && (
        <div className="relayCheck">
          <strong>请核对要交给 AI 的正文</strong>
          <p>
            {local.warning
              ? '已暂停分析，请调整原文或确认全文不含名单。'
              : local.text || '请补充活动正文'}
          </p>
          {local.names.length > 0 && (
            <p>已分离的姓名：{local.names.join('、')}</p>
          )}
          <label>
            <input
              type="checkbox"
              checked={asAgenda}
              onChange={(ev) => setAgenda(ev.target.checked)}
            />
            全文都是活动介绍和议程，不含名单
          </label>
        </div>
      )}
      {local.host && (
        <p className="relaySummary" role="status">
          发起人 · {local.host}　参与人 · {relayParticipants(local).length} 人
        </p>
      )}
      {error && (
        <>
          <p className="error" role="alert">
            {error}
          </p>
          {local.host && (
            <button
              type="button"
              className="border"
              onClick={() =>
                apply(
                  {
                    host: local.host,
                    description: local.text.length <= 1500 ? local.text : '',
                    day: '',
                    start: '',
                    end: '',
                  },
                  relayParticipants(local),
                  true,
                )
              }
            >
              保留接龙信息，手动补充
            </button>
          )}
        </>
      )}
      <button
        className="primary"
        disabled={!community || !raw.trim() || !!local.warning || loading}
      >
        <Sparkles />
        {loading ? '正在分析…' : '分析并填入表单'}
      </button>
      <p>分析结果会填入表单，核对后再发布。</p>
    </form>
  )
}
export function DraftRoster({ names, selected, onChange }) {
  const [value, setValue] = useState(
    (selected.length ? selected : names).join('\n'),
  )
  const [included, setIncluded] = useState(!!selected.length)
  return (
    <div className="draftRoster">
      <label className="row">
        <input
          type="checkbox"
          checked={included}
          onChange={(ev) => {
            setIncluded(ev.target.checked)
            onChange(ev.target.checked ? listOf(value) : [])
          }}
        />
        公开接龙名单（{listOf(value).length} 人）
      </label>
      {included && (
        <RosterField
          value={value}
          onChange={(v) => {
            setValue(v)
            onChange(listOf(v))
          }}
        />
      )}
    </div>
  )
}

export function ManagePeople({ item, change }) {
  const [expanded, setExpanded] = useState(false)
  const removed = item.removeNames || [],
    unnamed = item.removeUnnamed || 0
  const toggle = (name, off) =>
    change({
      removeNames: off ? removed.filter((n) => n !== name) : [...removed, name],
    })
  return (
    <div className="managePeople">
      <button
        type="button"
        className="peopleDisclosure"
        aria-expanded={expanded}
        aria-controls="editPeople"
        onClick={() => setExpanded(!expanded)}
      >
        <b>参与人（{item.count - removed.length - unnamed} 人）</b>
        <span>
          {expanded ? '收起' : '展开'}
          <ChevronDown aria-hidden="true" />
        </span>
      </button>
      {removed.length + unnamed > 0 && (
        <p role="status" className="danger">
          待移除 {removed.length + unnamed} 人，保存修改后生效。
        </p>
      )}
      <div id="editPeople" hidden={!expanded}>
        {!removed.length && !unnamed && (
          <p>可移除网页报名和接龙中的参与人，保存修改后生效。</p>
        )}
        <div className="editPeopleList">
          {(item.participants || []).map((name) => {
            const off = removed.includes(name)
            return (
              <div className="row" key={name}>
                <span>{off ? <del>{name}</del> : name}</span>
                <button
                  type="button"
                  className={off ? '' : 'danger'}
                  aria-label={(off ? '撤销移除 ' : '移除 ') + name}
                  onClick={() => toggle(name, off)}
                >
                  {off ? '撤销' : '移除'}
                </button>
              </div>
            )
          })}
          {!!item.anonymous && (
            <div className="row">
              <span>未留名 · {item.anonymous - unnamed} 人</span>
              {unnamed > 0 && (
                <button
                  type="button"
                  onClick={() => change({ removeUnnamed: unnamed - 1 })}
                >
                  撤销
                </button>
              )}
              {unnamed < item.anonymous && (
                <button
                  type="button"
                  className="danger"
                  onClick={() => change({ removeUnnamed: unnamed + 1 })}
                >
                  移除一人
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
