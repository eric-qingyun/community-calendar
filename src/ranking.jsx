import React, { useEffect, useState } from 'react'
import {
  Star,
  CalendarDays,
  UserRound,
  MapPin,
  ChevronRight,
  ChevronLeft,
  X,
  History,
} from 'lucide-react'
import { api, link } from './utils'

export function Rankings({ result, filtered, clear, detail, go, toast }) {
  const [opening, open] = useState('')
  // Keep the list response small. Fetch the complete event only when opened.
  useEffect(() => {
    if (!opening) return
    const controller = new AbortController()
    api('events/' + opening, 'GET', undefined, controller.signal)
      .then((item) => {
        if (!controller.signal.aborted) detail(item)
      })
      .catch((e) => {
        if (!controller.signal.aborted) {
          open('')
          toast(e.message)
        }
      })
    return () => controller.abort()
  }, [opening])
  if (!result)
    return (
      <p className="rankLoading" role="status">
        正在读取往期活动…
      </p>
    )
  const { items, page, pages, total, ranked } = result
  const scored = items.filter((e) => e.rank)
  const unscored = items.filter((e) => !e.rank)
  function rows(events) {
    return (
      <div className="rankRows">
        {events.map((e) => (
          <a
            key={e.id}
            href={link(e)}
            className="rankRow"
            aria-busy={opening === e.id}
            onClick={(ev) => {
              if (ev.ctrlKey || ev.metaKey || ev.shiftKey || ev.altKey) return
              ev.preventDefault()
              open(e.id)
            }}
          >
            {e.rank ? (
              <span
                className="rankNumber"
                data-place={e.rank}
                aria-label={'第 ' + e.rank + ' 名'}
              >
                {String(e.rank).padStart(2, '0')}
              </span>
            ) : (
              <time className="pastDate" dateTime={e.day}>
                <b>{e.day.slice(5).replace('-', '.')}</b>
                {e.day.slice(0, 4)}
              </time>
            )}
            <div className="rankInfo">
              <h3>{e.title}</h3>
              <div className="rankMeta">
                {!!e.rank && (
                  <span>
                    <CalendarDays />
                    {e.day}
                  </span>
                )}
                <span>
                  <MapPin />
                  {[e.communityName, e.location].filter(Boolean).join(' · ')}
                </span>
                {e.host && (
                  <span>
                    <UserRound />
                    {e.host}
                  </span>
                )}
              </div>
              {!!e.tags.length && (
                <div className="rankTags">
                  {e.tags.map((t) => (
                    <span key={t}>#{t}</span>
                  ))}
                </div>
              )}
            </div>
            <div className="rankScore">
              {e.rank ? (
                <>
                  <strong>
                    <Star />
                    {e.average.toFixed(1)}
                  </strong>
                  <small>{e.votes} 人评分</small>
                </>
              ) : (
                <small>暂无评分</small>
              )}
            </div>
            <ChevronRight className="rankArrow" aria-hidden="true" />
          </a>
        ))}
      </div>
    )
  }
  return (
    <div className="rankResults">
      {filtered && (
        <div className="summary">
          找到 {total} 场往期活动{' '}
          <button onClick={clear}>
            清除筛选
            <X />
          </button>
        </div>
      )}
      {!total ? (
        <div className="empty">
          <History />
          <h3>{filtered ? '没有匹配的往期活动' : '暂无往期活动'}</h3>
          <p>
            {filtered ? '换个关键词或标签试试。' : '活动结束后会出现在这里。'}
          </p>
        </div>
      ) : (
        <>
          {!!scored.length && rows(scored)}
          {!!unscored.length && (
            <>
              <div className="unratedHead">
                <h3>
                  待评分活动 <small>{total - ranked} 场</small>
                </h3>
                <p>
                  {ranked
                    ? '按结束时间从近到远排列'
                    : '还没有活动获得评分，进入活动详情页就能打分。'}
                </p>
              </div>
              {rows(unscored)}
            </>
          )}
          {pages > 1 && (
            <nav aria-label="排行榜翻页" className="rankPages">
              <button
                className="border"
                disabled={page === 1}
                onClick={() => go(page - 1)}
              >
                <ChevronLeft />
                上一页
              </button>
              <span>
                {page} / {pages}
              </span>
              <button
                className="border"
                disabled={page === pages}
                onClick={() => go(page + 1)}
              >
                下一页
                <ChevronRight />
              </button>
            </nav>
          )}
        </>
      )}
    </div>
  )
}
