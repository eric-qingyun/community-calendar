import React, { useState, useEffect, useRef } from 'react'
import {
  Star,
  Link2,
  ArrowUpRight,
  MessageSquare,
  Ellipsis,
  Plus,
  Pencil,
  Trash2,
  X,
} from 'lucide-react'
import { api, today } from './utils'

const emptyLink = { title: '', url: '' }
function LinkFields({ link, change }) {
  return (
    <>
      <label>
        资料名称（选填）
        <input
          maxLength={60}
          placeholder="例如 现场录音、分享讲义"
          value={link.title}
          onChange={(e) => change({ ...link, title: e.target.value })}
        />
      </label>
      <label>
        资料链接
        <input
          required
          type="url"
          maxLength={2048}
          inputMode="url"
          autoCapitalize="none"
          placeholder="https://"
          value={link.url}
          onChange={(e) => change({ ...link, url: e.target.value })}
        />
      </label>
    </>
  )
}
export function InitialLinks({ links = [], change }) {
  return (
    <div className="initialLinks">
      <div className="panelHead">
        <b>活动资料（选填）</b>
        <button
          type="button"
          className="addMaterial"
          disabled={links.length >= 50}
          onClick={() => change([...links, emptyLink])}
        >
          <Plus />
          添加链接
        </button>
      </div>
      {links.map((link, i) => (
        <div className="draftLink" key={i}>
          <div className="panelHead">
            <b>资料 {i + 1}</b>
            <button
              type="button"
              aria-label={'移除资料 ' + (i + 1)}
              onClick={() => change(links.filter((_, j) => i !== j))}
            >
              <X />
            </button>
          </div>
          <LinkFields
            link={link}
            change={(value) =>
              change(links.map((l, j) => (i === j ? value : l)))
            }
          />
        </div>
      ))}
      {!!links.length && <p>请确认链接可公开分享，并检查文件访问权限。</p>}
    </div>
  )
}

function DialogForm({ mode, row, submit, busy, error }) {
  const [draft, setDraft] = useState(
    row || (mode === '添加链接' ? emptyLink : { name: '', text: '' }),
  )
  const link = mode.endsWith('链接')
  const remove = mode.startsWith('删除')
  const action = remove
    ? '确认删除'
    : row
      ? '保存修改'
      : link
        ? '保存链接'
        : '发表评论'
  return (
    <form
      onSubmit={(ev) => {
        ev.preventDefault()
        const body = remove
          ? { version: row.version }
          : link
            ? {
                version: row?.version,
                url: draft.url.trim(),
                title: draft.title.trim(),
              }
            : {
                version: row?.version,
                name: draft.name.trim(),
                text: draft.text.trim(),
              }
        submit(
          (link ? 'links' : 'comments') + (row ? '/' + row.id : ''),
          remove ? 'DELETE' : row ? 'PUT' : 'POST',
          body,
        )
      }}
    >
      {remove ? (
        <>
          <b>{link ? '确定从活动移除这条链接？' : '确定删除这条评论？'}</b>
          <div className="entryText">
            {link ? row.title || row.url : row.text}
          </div>
          {link && <p>已连接的站点也会移除这条链接，原文件不受影响。</p>}
        </>
      ) : link ? (
        <>
          <LinkFields link={draft} change={setDraft} />
          <p>
            可粘贴录音、文档或网盘的分享链接。链接公开可见，请确认已获授权并检查访问权限。
          </p>
        </>
      ) : (
        <>
          <label>
            昵称（选填）
            <input
              maxLength={40}
              placeholder="留空则匿名发表"
              value={draft.name}
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
            />
          </label>
          <label>
            评论内容
            <textarea
              required
              rows={5}
              maxLength={1000}
              placeholder="分享你的感受，或提出问题…"
              value={draft.text}
              onChange={(e) => setDraft({ ...draft, text: e.target.value })}
            />
          </label>
          <p>评论公开可见。可用当前浏览器修改或删除自己的评论。</p>
        </>
      )}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      <button
        className={'primary' + (remove ? ' redbg' : '')}
        disabled={busy || (!remove && !(link ? draft.url : draft.text).trim())}
      >
        {busy ? '正在提交…' : action}
      </button>
    </form>
  )
}

function Tools({ row, open, kind }) {
  return (
    <div className="entryTools">
      <button
        aria-label={'编辑' + kind}
        onClick={() => open('编辑' + kind, row)}
      >
        <Pencil />
      </button>
      <button
        className="danger"
        aria-label={'删除' + kind}
        onClick={() => open('删除' + kind, row)}
      >
        <Trash2 />
      </button>
    </div>
  )
}
function Rating({ rating, submit, busy, ended }) {
  const [hover, setHover] = useState(0)
  const value = hover || rating.mine
  if (!ended) return <p className="rateNotice">活动结束后开放评分。</p>
  return (
    <div className="rateBand">
      {rating.count > 0 && (
        <div className="score">
          <strong aria-label={'平均分 ' + rating.average.toFixed(1)}>
            {rating.average.toFixed(1)}
          </strong>
          <div>
            <div className="avgStars" aria-hidden="true">
              {[0, 1, 2, 3, 4].map((i) => (
                <span key={i}>
                  <Star />
                  <span
                    style={{
                      width:
                        Math.min(100, Math.max(0, (rating.average - i) * 100)) +
                        '%',
                    }}
                  >
                    <Star />
                  </span>
                </span>
              ))}
            </div>
            <small>{rating.count} 人评分</small>
          </div>
        </div>
      )}
      <div className="ratePicker">
        <div
          className="stars"
          role="group"
          aria-label="为活动评分"
          onMouseLeave={() => setHover(0)}
        >
          {[1, 2, 3, 4, 5].map((n) => (
            <button
              key={n}
              disabled={busy}
              aria-pressed={n === rating.mine}
              aria-label={n + ' 星'}
              onMouseEnter={() => {
                if (matchMedia('(hover:hover)').matches) setHover(n)
              }}
              onClick={() => {
                setHover(0)
                submit('rating', 'PUT', { score: n })
              }}
            >
              <Star fill={n <= value ? '#ffc10c' : 'none'} />
            </button>
          ))}
        </div>
        <div className="rateText" aria-live="polite">
          {rating.mine
            ? '我的评分 · ' + rating.mine + ' 星'
            : rating.count
              ? '我的评分'
              : '暂无评分，点击星星打分'}
          {rating.mine && (
            <button
              disabled={busy}
              onClick={() => submit('rating', 'DELETE', {})}
            >
              撤销评分
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
// Names are public labels, not account identifiers. No image service or visitor ID is needed.
function CommentAvatar({ name }) {
  const colors = ['var(--blue)', 'var(--red)', 'var(--yellow)', 'var(--ink)']
  let seed = 0
  for (const ch of name.normalize('NFKC'))
    seed = (Math.imul(seed, 31) + ch.codePointAt(0)) >>> 0
  const palette = name ? colors : ['#77756b', '#b6b2a7', '#dedbd0', '#48473f']
  const rotation = (seed % 4) * 90
  const offset = (seed >>> 2) % 4
  const fill = (n) => palette[(offset + n) % 4]
  return (
    <svg className="commentAvatar" aria-hidden="true" viewBox="0 0 40 40">
      <g transform={'rotate(' + rotation + ' 20 20)'}>
        <circle cx="10" cy="10" r="10" fill={fill(0)} />
        <path d="M20 0h20v20H20z" fill={fill(1)} />
        <path d="M0 40L20 20v20Z" fill={fill(2)} />
        <path
          d={
            seed & 16
              ? 'M20 20h20a20 20 0 0 1-20 20Z'
              : 'M20 20a20 20 0 0 1 20 20H20Z'
          }
          fill={fill(3)}
        />
      </g>
    </svg>
  )
}

function CommentActions({ row, open }) {
  const root = useRef(null)
  const [position, setPosition] = useState('')
  useEffect(() => {
    if (!position) return
    function outside(e) {
      if (!root.current?.contains(e.target)) setPosition('')
    }
    function escape(e) {
      if (e.key === 'Escape') {
        setPosition('')
        root.current?.querySelector('button').focus()
      }
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('focusin', outside)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('focusin', outside)
      document.removeEventListener('keydown', escape)
    }
  }, [position])
  function choose(title) {
    setPosition('')
    root.current.querySelector('button').focus({ preventScroll: true })
    open(title, row)
  }
  return (
    <div className="commentActions" ref={root}>
      <button
        aria-label="更多评论操作"
        aria-expanded={!!position}
        onClick={(e) => {
          const rect = e.currentTarget.getBoundingClientRect()
          setPosition(
            position
              ? ''
              : innerHeight - rect.bottom < 112 && rect.top > 112
                ? 'above'
                : 'below',
          )
        }}
      >
        <Ellipsis />
      </button>
      {position && (
        <div className={'menu ' + position}>
          <button onClick={() => choose('编辑评论')}>
            <Pencil />
            编辑评论
          </button>
          <button className="danger" onClick={() => choose('删除评论')}>
            <Trash2 />
            删除评论
          </button>
        </div>
      )}
    </div>
  )
}

function timestamp(ms, year) {
  const date = new Date(ms + 8 * 3600000).toISOString()
  const prefix = date.slice(0, 4) === year ? '' : date.slice(0, 4) + '年'
  return (
    prefix +
    Number(date.slice(5, 7)) +
    '月' +
    Number(date.slice(8, 10)) +
    '日 ' +
    date.slice(11, 16)
  )
}
export function Engagement({ id, ended, Modal, toast }) {
  const base = 'events/' + id + '/'
  const year = today().slice(0, 4)
  const [data, setData] = useState(null),
    [error, setError] = useState(''),
    [dialog, setDialog] = useState(null),
    [busy, setBusy] = useState(false),
    [retry, setRetry] = useState(0)
  const paused = !!dialog || busy || !!data?.expanded
  useEffect(() => {
    if (paused) return
    let disposed = false
    const load = () =>
      api(base + 'feedback')
        .then((value) => {
          if (
            !Array.isArray(value?.links) ||
            !value.rating ||
            !Array.isArray(value.comments)
          )
            throw new Error('活动资料暂时无法读取')
          if (!disposed) {
            setData(value)
            setError('')
          }
        })
        .catch((e) => {
          if (!disposed && !data) setError(e.message)
        })
    if (!data) load()
    const timer = setInterval(() => {
      if (!document.hidden) load()
    }, 60000)
    return () => {
      disposed = true
      clearInterval(timer)
    }
  }, [base, paused, retry, !!data])
  function open(mode, row) {
    setError('')
    setDialog({ mode, row })
  }
  function close() {
    if (!busy) {
      setDialog(null)
      setError('')
    }
  }
  async function submit(path, method, body) {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const next = await api(base + path, method, body)
      if (method === 'GET')
        setData({
          ...next,
          expanded: true,
          comments: [...data.comments, ...next.comments],
        })
      else {
        setData(next)
        setDialog(null)
        toast(
          path === 'rating'
            ? method === 'DELETE'
              ? '评分已撤销'
              : '评分已保存'
            : path.startsWith('links')
              ? method === 'DELETE'
                ? '链接已移除'
                : '链接已保存'
              : method === 'DELETE'
                ? '评论已删除'
                : method === 'POST'
                  ? '评论已发表'
                  : '评论已更新',
        )
      }
    } catch (e) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }
  if (!data)
    return (
      <div className="feedbackWait">
        {error ? (
          <>
            {error}{' '}
            <button
              onClick={() => {
                setError('')
                setRetry(retry + 1)
              }}
            >
              重试
            </button>
          </>
        ) : (
          '正在读取活动资料和评论…'
        )}
      </div>
    )
  return (
    <div className="engagement">
      <div className={'materials detailBlock' + (ended ? ' featured' : '')}>
        <div className="panelHead">
          <h3>
            <Link2 />
            活动资料
          </h3>
          <button
            className="addMaterial"
            disabled={busy}
            onClick={() => open('添加链接')}
          >
            <Plus />
            添加链接
          </button>
        </div>
        {!data.links.length && (
          <p>可以在这里分享活动录音、讲义或相关文件的链接。</p>
        )}
        {data.links.map((row) => {
          const domain = new URL(row.url).host
          return (
            <div className="materialRow" key={row.id}>
              <a
                href={row.url}
                target="_blank"
                rel="noopener noreferrer nofollow ugc"
              >
                <div>
                  <b>
                    {row.title || domain} <ArrowUpRight />
                  </b>
                  <small>{row.title ? domain : row.url}</small>
                </div>
              </a>
              <Tools kind="链接" row={row} open={open} />
            </div>
          )
        })}
      </div>
      <div className="detailBlock reviews">
        <div className="panelHead">
          <h3>
            <Star />
            活动评分
          </h3>
        </div>
        <Rating
          rating={data.rating}
          submit={submit}
          busy={busy}
          ended={ended}
        />
        {!dialog && error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
      </div>
      <div className="detailBlock discussion">
        <div className="panelHead">
          <h3>
            <MessageSquare />
            活动评论 <small>{data.total} 条</small>
          </h3>
          <button
            className="textAction"
            disabled={busy}
            onClick={() => open('写评论')}
          >
            <Pencil />
            写评论
          </button>
        </div>
        {!data.total && <p>还没有评论，来聊聊这场活动吧。</p>}
        {data.comments.map((row) => (
          <div className="commentRow" key={row.id}>
            <CommentAvatar name={row.name || ''} />
            <div className="commentContent">
              <div className="commentBy">
                <b>{row.name || '匿名'}</b>
                {row.mine && <em>我</em>}
                <time dateTime={new Date(row.stamp).toISOString()}>
                  {timestamp(row.stamp, year)}
                  {row.version > 1 ? ' · 已编辑' : ''}
                </time>
              </div>
              <div className="entryText">{row.text}</div>
            </div>
            {row.mine && <CommentActions row={row} open={open} />}
          </div>
        ))}
        {data.next && (
          <button
            className="border moreComments"
            disabled={busy}
            onClick={() => submit('feedback?before=' + data.next, 'GET')}
          >
            加载更多评论
          </button>
        )}
      </div>
      {dialog && (
        <Modal title={dialog.mode} close={close}>
          <DialogForm {...dialog} {...{ submit, busy, error }} />
        </Modal>
      )}
    </div>
  )
}
