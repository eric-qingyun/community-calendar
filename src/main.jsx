import Transfer from './Transfer.jsx'
import { SyncLocations } from './Sync.jsx'
import { Database } from 'lucide-react'
import React, { useState as state, useEffect as effect, useRef } from 'react'
import { createRoot } from 'react-dom/client'
import {
  Plus,
  Ellipsis,
  Trophy,
  ChevronUp,
  Share2,
  MoveHorizontal,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  X,
  MapPin,
  Search,
  Tags,
  Check,
  Settings2,
  Clock,
  Sun,
  Sunrise,
  Moon,
  Flame,
  Image,
  Trash2,
  Pencil,
  Link2,
  CalendarDays,
  UsersRound,
  ArrowLeft,
  UserRound,
  List,
} from 'lucide-react'
import {
  today,
  parts,
  part,
  oneHourLater,
  date,
  dayOf,
  add,
  first,
  next,
  weeks,
  md,
  link,
  lunar,
  api,
} from './utils'
import { Poster, Providers } from './poster'
import './style.css'
import { ImportForm, Participation, DraftRoster, ManagePeople } from './import'
import { Engagement, InitialLinks } from './engagement'
import { DayView, scrollToMinute } from './day'
import { beijingClock } from './timeline'
import { eventPhase } from './eventPhase'
import { Rankings } from './ranking'
import { Schedule } from './schedule'
const defaults = [
  '分享会',
  '户外',
  '运动',
  '聚餐',
  '读书',
  '工作坊',
  '游戏',
  '音乐',
]
const communityName = (all, id) =>
  id ? all.find((c) => c.slug === id)?.name || id : '全部社区'
function Modal({ title, close, children }) {
  const ref = useRef()
  effect(() => {
    const d = ref.current
    d.showModal()
    document.body.style.overflow = 'hidden'
    return () => {
      d.close()
      document.body.style.overflow = ''
    }
  }, [])
  return (
    <dialog
      ref={ref}
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
      aria-label={title}
    >
      <div className="dialogtop">
        <h2>{title}</h2>
        <button aria-label="关闭" onClick={close}>
          <X />
        </button>
      </div>
      <section>{children}</section>
    </dialog>
  )
}
// Let shorter columns accept the next event while retaining chronological DOM order.
function Feed({ children, jump, onPositioned }) {
  const root = useRef(null)
  React.useLayoutEffect(() => {
    const grid = root.current
    if (!window.ResizeObserver) return
    const setSpan = (card) => {
      card.style.gridRowEnd = 'span ' + Math.ceil((card.offsetHeight + 20) / 4)
    }
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) setSpan(entry.target)
    })
    for (const card of grid.children) {
      setSpan(card)
      observer.observe(card)
    }
    grid.classList.add('measured')
    return () => observer.disconnect()
  }, [children])
  // Measure the masonry rows before positioning. Consume the request once so
  // background refreshes and returning from details leave the reader in place.
  React.useLayoutEffect(() => {
    if (!jump) return
    const cards = [...root.current.querySelectorAll('.post')]
    const target = cards.find((card) => card.dataset.day >= jump)
    target?.scrollIntoView({ block: 'start' })
    onPositioned()
  }, [jump, onPositioned])
  return (
    <div className="feed" ref={root}>
      {children}
    </div>
  )
}
function initialView() {
  const view = new URLSearchParams(location.search).get('view')
  if (view === 'feed') return '信息流'
  if (view === 'ranking' || history.state?.ranking) return '排行榜'
  if (view === 'month') return '月'
  if (view === 'week') return '周'
  if (view === 'day') return '日'
  // Some in-app browsers omit client hints. A small touch screen is a
  // fallback, independent of orientation or a desktop window's width.
  const phone =
    navigator.userAgentData?.mobile ||
    /iPhone|iPod|Windows Phone|Android.*Mobile|HarmonyOS.*Mobile/i.test(
      navigator.userAgent,
    ) ||
    (navigator.maxTouchPoints > 0 &&
      matchMedia('(pointer: coarse)').matches &&
      Math.min(screen.width, screen.height) <= 600)
  return phone ? '日' : '月'
}
function initialDay() {
  const sharedDate = new URLSearchParams(location.search).get('date')
  if (
    /^20\d{2}-\d{2}-\d{2}$/.test(sharedDate) &&
    Number.isFinite(+date(sharedDate)) &&
    add(sharedDate, 0) === sharedDate
  )
    return sharedDate
  return today()
}
function useEventPhase(event) {
  const [revision, tick] = state(0)
  const phase = event && eventPhase(event)
  const boundary =
    phase === 'upcoming' ? event.start : phase === 'live' ? event.end : null
  const day = event?.day
  effect(() => {
    if (!day || !boundary) return
    const update = () => tick((n) => n + 1)
    const delay = Date.parse(day + 'T' + boundary + ':00+08:00') - Date.now()
    // Recheck distant events daily to stay within the browser timer range.
    const timer = setTimeout(update, Math.max(0, Math.min(delay, 86400000)))
    document.addEventListener('visibilitychange', update)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', update)
    }
  }, [day, boundary, revision])
  return phase
}

function Participants({ item, update }) {
  const [expanded, expand] = state(false)
  const names = item.participants || []
  const limit = 6
  return (
    <div className="participants detailBlock">
      <div className="panelHead">
        <h3>
          <UsersRound />
          参与人 <small>{item.count} 人</small>
        </h3>
        <button className="textAction" onClick={update}>
          更新参与人
        </button>
      </div>
      {!item.count ? (
        <p>暂无报名</p>
      ) : (
        <div className="peopleList" id="peopleList">
          {(expanded ? names : names.slice(0, limit)).map((name) => (
            <span key={name}>{name}</span>
          ))}
          {!!item.anonymous && <small>{item.anonymous} 人未留名</small>}
        </div>
      )}
      {names.length > limit && (
        <button
          className="togglePeople"
          aria-controls="peopleList"
          aria-expanded={expanded}
          onClick={() => expand(!expanded)}
        >
          {expanded ? (
            <>
              收起名单
              <ChevronUp />
            </>
          ) : (
            <>
              查看全部 {item.count} 人<ChevronDown />
            </>
          )}
        </button>
      )}
    </div>
  )
}

function SignedUp() {
  return (
    <em className="signedUp">
      <Check size={13} />
      已报名
    </em>
  )
}
function scrollToDay(el, day) {
  if (!el || el.scrollWidth <= el.clientWidth) return
  const target = el.querySelectorAll('button.weekday')[dayOf(day)]
  if (!target) return
  const rail = el.querySelector('.weekday.period')
  const left = target.offsetLeft - (rail ? rail.offsetWidth + 1 : 0)
  el.scrollLeft = left
}
function App() {
  const slug = location.pathname.split('/')[1]
  const [now, setNow] = state(today),
    [focus, setFocus] = state(initialDay),
    [view, setView] = state(initialView),
    [feedTarget, setFeedTarget] = state(null),
    [rankPage, setRankPage] = state(1),
    [board, setBoard] = state(null),
    [data, setData] = state({ events: [], communities: [], tags: [] }),
    [filter, setFilter] = state(''),
    [q, setQ] = state(''),
    [popup, pop] = state(''),
    [modal, open] = state(''),
    [apiChoices, setApiChoices] = state({
      image: 'shared',
      analysis: 'shared',
    }),
    [item, setItem] = state(null),
    [rev, reload] = state(0),
    [error, err] = state(''),
    [msg, notify] = state(''),
    [busy, wait] = state(false),
    [failure, fail] = state(''),
    [custom, setCustom] = state([])
  const calendar = useRef(null),
    savedColumn = useRef(null)
  const beforeEdit = useRef(),
    timer = useRef(),
    rankedView = view === '排行榜',
    daily = view === '日',
    month = view !== '周' && !daily,
    anchor = month ? first(focus) : focus,
    from = add(anchor, -dayOf(anchor)),
    last = month ? add(next(focus), -1) : add(from, 6),
    to = add(last, 6 - dayOf(last)),
    days = Array.from(
      { length: 1 + (date(to) - date(from)) / 86400000 },
      (_, i) => add(from, i),
    )
  const all = data.communities,
    name = (id) => communityName(all, id),
    tags = [...new Set([...defaults, ...data.tags, ...custom])],
    events = data.events.filter(
      (e) =>
        (!daily || e.day === focus) &&
        (!slug || e.community === slug) &&
        (!filter || e.tags.includes(filter)) &&
        [
          e.title,
          e.host,
          e.location,
          e.description,
          ...e.tags,
          name(e.community),
        ]
          .join(' ')
          .toLowerCase()
          .includes(q.toLowerCase().trim()),
    ),
    onDay = (d) => events.filter((e) => e.day === d)
  function toast(s) {
    notify(s)
    clearTimeout(timer.current)
    timer.current = setTimeout(() => notify(''), 3300)
  }
  function chooseProvider(kind, provider) {
    setApiChoices((current) => ({ ...current, [kind]: provider }))
  }
  function show(m) {
    if (m === '编辑活动') beforeEdit.current = item
    err('')
    open(m)
    pop('')
  }
  const navigation = useRef(null)
  const [missingPage, setMissingPage] = state('')
  function detail(e) {
    navigation.current?.abort()
    setMissingPage('')
    if (
      calendar.current &&
      (daily || calendar.current.scrollWidth > calendar.current.clientWidth)
    ) {
      savedColumn.current = {
        view,
        from,
        focus,
        offset: calendar.current.scrollLeft,
        top: calendar.current.scrollTop,
      }
    }
    setItem(e)
    show('活动详情')
    if (location.href !== link(e)) {
      if (location.pathname.includes('/event/'))
        history.replaceState(history.state, '', link(e))
      else {
        history.replaceState(
          { scroll: window.scrollY, focus, view },
          '',
          location.href,
        )
        history.pushState({ back: true, ranking: rankedView }, '', link(e))
        window.scrollTo(0, 0)
      }
    }
  }
  function back() {
    if (history.state?.back) history.back()
    else location.assign('/' + item.community)
  }
  const page = location.pathname.includes('/event/')
  const rankPath =
    rankedView && !page
      ? 'ranking?' +
        new URLSearchParams({
          community: slug,
          tag: filter,
          q: q.trim().slice(0, 200),
          page: String(rankPage),
        })
      : ''
  const result = board?.path === rankPath ? board : null
  function jumpToToday() {
    const day = today()
    setNow(day)
    setFocus(day)
    setFeedTarget(day)
  }
  function switchView(v) {
    if (v === '信息流') jumpToToday()
    else setFeedTarget(null)
    if (v === '排行榜' || rankedView) setRankPage(1)
    setView(v)
  }
  const initialCalendar = useRef(true)
  React.useLayoutEffect(() => {
    if (page) return
    const url = new URL(location.href)
    const firstVisit = initialCalendar.current
    initialCalendar.current = false
    if (
      firstVisit &&
      !url.searchParams.has('view') &&
      !url.searchParams.has('date')
    )
      return
    url.searchParams.set(
      'view',
      { 排行榜: 'ranking', 月: 'month', 周: 'week', 日: 'day', 信息流: 'feed' }[
        view
      ],
    )
    if (rankedView) url.searchParams.delete('date')
    else url.searchParams.set('date', focus)
    history.replaceState({ ...history.state, view, focus }, '', url)
  }, [view, focus, page])
  const phase = useEventPhase(page ? item : null)
  const ended = phase === 'ended'
  const basePath = useRef(page ? '/' + slug : location.pathname)
  if (!page) basePath.current = location.pathname + location.search

  React.useLayoutEffect(() => {
    const el = calendar.current
    if (!el) return
    const saved = savedColumn.current
    savedColumn.current = null
    if (daily) {
      if (saved?.view === view && saved.focus === focus) {
        el.scrollTop = saved.top
        el.scrollLeft = saved.offset
      }
      return
    }
    if (saved && saved.view === view && saved.from === from)
      el.scrollLeft = saved.offset
    else scrollToDay(el, focus)
    // Browser chrome and the software keyboard change height during a swipe.
    // Reposition only when the calendar actually changes width.
    let width = el.clientWidth
    const resize = () => {
      if (width === el.clientWidth) return
      width = el.clientWidth
      scrollToDay(el, el.querySelector('.cell.selected')?.dataset.day || focus)
    }
    window.addEventListener('resize', resize)
    return () => window.removeEventListener('resize', resize)
  }, [view, from, page, !!failure])

  function close() {
    if (modal === '编辑活动') setItem(beforeEdit.current)
    show(page ? (missingPage ? '找不到活动' : '活动详情') : '')
  }
  async function run(fn) {
    if (busy) return
    wait(true)
    err('')
    try {
      await fn()
    } catch (e) {
      err(e.message)
    } finally {
      wait(false)
    }
  }
  effect(() => {
    const outside = (e) => {
        if (!e.target.closest('.dropdown')) pop('')
      },
      esc = (e) => {
        if (e.key === 'Escape') pop('')
      }
    document.addEventListener('click', outside)
    document.addEventListener('keydown', esc)
    const tick = setInterval(() => {
      setNow(today())
      if (!document.hidden) reload((r) => r + 1)
    }, 60000)
    function navigate() {
      navigation.current?.abort()
      const controller = new AbortController()
      navigation.current = controller
      setMissingPage('')
      const id = location.pathname.split('/event/')[1]?.split('/')[0]
      if (!id) {
        show('')
        setFocus(history.state?.focus || initialDay())
        setView(history.state?.view || initialView())
        setFeedTarget(null)
        if (history.state?.scroll != null) reload((x) => x + 1)
        const y = history.state?.scroll || 0
        requestAnimationFrame(() => window.scrollTo(0, y))
        return
      }
      if (id)
        api(
          'events/' + encodeURIComponent(id),
          'GET',
          undefined,
          controller.signal,
        )
          .then((e) => {
            if (controller.signal.aborted) return
            if (location.pathname.split('/')[1] !== e.community)
              location.replace(link(e))
            else {
              setFocus(e.day)
              detail(e)
            }
          })
          .catch((e) => {
            if (controller.signal.aborted) return
            setMissingPage(e.message)
            setItem(null)
            show('找不到活动')
            err(e.message)
          })
    }
    navigate()
    const resume = () => {
      if (!document.hidden) reload((r) => r + 1)
    }
    window.addEventListener('pageshow', resume)
    document.addEventListener('visibilitychange', resume)
    window.addEventListener('popstate', navigate)
    return () => {
      navigation.current?.abort()
      window.removeEventListener('popstate', navigate)
      clearInterval(tick)
      window.removeEventListener('pageshow', resume)
      document.removeEventListener('visibilitychange', resume)
      document.removeEventListener('click', outside)
      document.removeEventListener('keydown', esc)
    }
  }, [])
  effect(() => {
    const controller = new AbortController()
    const timer = setTimeout(
      () => {
        api(
          rankPath ||
            'events?from=' +
              from +
              '&to=' +
              to +
              (slug ? '&community=' + encodeURIComponent(slug) : ''),
          'GET',
          undefined,
          controller.signal,
        )
          .then((r) => {
            if (controller.signal.aborted) return
            if (rankPath) {
              const { tags, communities, ready, ...ranking } = r
              setData((current) => ({ ...current, tags, communities, ready }))
              setBoard({ ...ranking, path: rankPath })
            } else setData({ ...r, from, to })
            fail('')
          })
          .catch((e) => {
            if (!controller.signal.aborted) fail(e.message)
          })
      },
      rankPath && q.trim() ? 180 : 0,
    )
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [from, to, rev, rankPath, slug])
  effect(() => {
    if (!page || !item?.id || modal !== '活动详情' || busy) return
    const controller = new AbortController()
    api('events/' + item.id, 'GET', undefined, controller.signal)
      .then((latest) => {
        if (controller.signal.aborted) return
        if (latest.community !== item.community || latest.id !== item.id)
          location.replace(link(latest))
        else setItem(latest)
      })
      .catch((e) => {
        if (controller.signal.aborted) return
        if (e.status === 404) {
          setMissingPage(
            '活动已删除或不存在。最近删除的活动可在「数据管理 → 回收站」中恢复。',
          )
          setItem(null)
          show('找不到活动')
          err(
            '活动已删除或不存在。最近删除的活动可在「数据管理 → 回收站」中恢复。',
          )
        } else err('活动暂时无法刷新，请检查网络。')
      })
    return () => controller.abort()
  }, [rev, page, item?.id, modal, busy])
  effect(() => {
    document.title =
      (page && item
        ? item.title
        : name(slug) + (rankedView ? ' · 活动排行榜' : '')) + ' · 活动日历'
  }, [all, page, item, rankedView, slug])
  function create(day = rankedView ? today() : focus, p = 1) {
    setItem({
      community: slug || 'demo',
      day,
      start: ['09:00', '14:00', '19:00'][p],
      end: ['10:00', '16:00', '21:00'][p],
      host: '',
      tags: [],
      title: '',
      location: '',
      description: '',
    })
    show('添加活动')
  }
  function step(n) {
    setFeedTarget(null)
    setFocus(month ? next(focus, n) : add(focus, daily ? n : 7 * n))
  }
  function save(e) {
    run(async () => {
      const result = await api(
        'events' + (e.id ? '/' + e.id : ''),
        e.id ? 'PUT' : 'POST',
        e.id ? { ...e, participants: undefined, roster: undefined } : e,
      )
      if (
        (slug && slug !== result.community) ||
        (page && item.community !== result.community)
      ) {
        location.assign(link(result))
        return
      }
      setFilter('')
      setQ('')
      reload(rev + 1)
      setFocus(e.day)
      detail(result)
    })
  }
  const refresh = (e) => {
    setItem(e)
    setData((d) => ({
      ...d,
      events: d.events.map((old) => (old.id === e.id ? e : old)),
    }))
    reload(rev + 1)
  }
  const change = (v) => setItem({ ...item, ...v })
  const menu = (id, button, content, label) => (
    <div className="dropdown">
      <button
        aria-expanded={popup === id}
        aria-label={label}
        className={id}
        onClick={() => pop(popup === id ? '' : id)}
      >
        {button}
        {!label && <ChevronDown size={15} />}
      </button>
      {popup === id && <div className="menu">{content}</div>}
    </div>
  )
  function card(e, i, full = false) {
    const place = [name(e.community), e.location].filter(Boolean).join('·')
    let color = ['blue', 'yellow', 'red', 'black'][
      (defaults.indexOf(e.tags[0]) >= 0 ? defaults.indexOf(e.tags[0]) : i) % 4
    ]
    return (
      <a
        href={link(e)}
        title={
          daily
            ? [e.start + '–' + e.end, e.title, place, e.host]
                .filter(Boolean)
                .join(' · ')
            : undefined
        }
        aria-label={daily ? e.start + '–' + e.end + ' ' + e.title : undefined}
        role="link"
        key={e.id}
        className={'event ' + color + (full ? ' full' : '')}
        onClick={(ev) => {
          ev.stopPropagation()
          if (!ev.metaKey && !ev.ctrlKey) {
            ev.preventDefault()
            detail(e)
          }
        }}
      >
        <time>
          {e.start}–{e.end}
        </time>
        <b>{e.title}</b>
        <span className="eventHost">
          <UserRound aria-hidden="true" />
          <span>发起人 · {e.host || '未填写'}</span>
        </span>
        <span className="eventPlace" title={place}>
          <MapPin />
          <span>{place}</span>
        </span>
        {e.tags.length > 0 && (
          <span>{e.tags.map((t) => '#' + t).join(' ')}</span>
        )}
        <span className="attendance">
          <span className="signupCount">
            <UsersRound aria-hidden="true" />
            {e.count} 人报名
          </span>
          {e.mine && <SignedUp />}
        </span>
      </a>
    )
  }
  const title = daily
    ? focus.slice(0, 4) + '年' + md(focus) + ' 周' + weeks[dayOf(focus)]
    : month
      ? focus.slice(0, 4) + '年' + +focus.slice(5, 7) + '月'
      : from.slice(0, 4) +
        '年' +
        md(from) +
        ' – ' +
        (from.slice(0, 4) !== to.slice(0, 4) ? to.slice(0, 4) + '年' : '') +
        md(to)
  return (
    <>
      <header>
        <div className="wrap bar">
          <a className="brand" href="/">
            <img src="/mark.svg" />
            活动日历
          </a>
          {menu(
            'community',
            <>
              <MapPin size={18} />
              <b>{name(page && item ? item.community : slug)}</b>
            </>,
            <>
              {[{ slug: '', name: '全部社区' }, ...all].map((c) => (
                <a
                  key={c.slug}
                  href={'/' + c.slug + (rankedView ? '?view=ranking' : '')}
                >
                  {c.name}
                  {(page && item ? item.community : slug) === c.slug && (
                    <Check size={16} />
                  )}
                </a>
              ))}
              <button className="line" onClick={() => show('添加社区')}>
                <Plus />
                添加社区
              </button>
            </>,
          )}
          <div className="grow" />
          <button
            className="api"
            aria-label="数据管理"
            title="数据管理"
            onClick={() => show('数据管理')}
          >
            <Database />
            <span>数据管理</span>
          </button>
          <button className="api" aria-label="API" onClick={() => show('API')}>
            <Settings2 />
            <span>API</span>
          </button>
          {!page && (!slug || all.some((c) => c.slug === slug)) && (
            <button className="primary" onClick={() => create()}>
              <Plus />
              添加活动
            </button>
          )}
        </div>
      </header>
      {!page && (
        <main className="wrap">
          <div className="hero">
            <div>
              <small>
                {rankedView ? 'EVENT RANKINGS' : 'COMMUNITY CALENDAR'}
              </small>
              <h1>
                {rankedView ? '活动排行榜' : '社区活动日历'}
                <i />
              </h1>
            </div>
            <img src="/art.svg" />
          </div>
          <div className="toolbar">
            {rankedView ? (
              <div className="rankHeading">
                <h2>{q.trim() || filter ? '筛选结果' : '历史总榜'}</h2>
                <p>按平均分从高到低排列，同分时评分人数多的优先</p>
              </div>
            ) : (
              <div className="dates">
                <h2 className={month ? '' : 'weekTitle'}>{title}</h2>
                <div className="switch">
                  <button
                    aria-label={'上一' + (month ? '月' : view)}
                    onClick={() => step(-1)}
                  >
                    <ChevronLeft />
                  </button>
                  <button
                    aria-label={'下一' + (month ? '月' : view)}
                    onClick={() => step(1)}
                  >
                    <ChevronRight />
                  </button>
                </div>
                <button
                  className="border"
                  onClick={() => {
                    if (view === '信息流') {
                      jumpToToday()
                    } else if (daily) {
                      const clock = beijingClock()
                      setFocus(clock.date)
                      scrollToMinute(calendar.current, clock.minute)
                    } else {
                      setFocus(now)
                      scrollToDay(calendar.current, now)
                    }
                  }}
                >
                  今天
                </button>
                {view !== '信息流' && (
                  <button
                    className="border sharePeriod"
                    onClick={() =>
                      show(daily ? '分享日程' : '分享' + view + '历')
                    }
                  >
                    <Share2 />
                    {daily ? '分享日程' : '分享' + view + '历'}
                  </button>
                )}
              </div>
            )}
            <div className="options">
              <div className="search">
                <Search />
                <input
                  placeholder="搜索活动"
                  value={q}
                  maxLength={200}
                  onChange={(e) => {
                    setRankPage(1)
                    setQ(e.target.value)
                  }}
                />
                {q && (
                  <button
                    aria-label="清空搜索"
                    onClick={() => {
                      setRankPage(1)
                      setQ('')
                    }}
                  >
                    <X />
                  </button>
                )}
              </div>
              {menu(
                'tag',
                <>
                  <Tags />
                  <span>{filter || '全部标签'}</span>
                </>,
                ['', ...tags].map((t) => (
                  <button
                    key={t}
                    onClick={() => {
                      setRankPage(1)
                      setFilter(t)
                      pop('')
                    }}
                  >
                    {t || '全部标签'}
                    {t === filter && <Check />}
                  </button>
                )),
              )}
              <div className="switch views">
                {['月', '周', '日', '信息流', '排行榜'].map((v) => (
                  <button
                    key={v}
                    aria-pressed={view === v}
                    className={view === v ? 'active' : ''}
                    onClick={() => switchView(v)}
                  >
                    {v === '信息流' && <List />}
                    {v === '排行榜' && <Trophy />}
                    {v}
                  </button>
                ))}
              </div>
            </div>
          </div>
          {failure ? (
            <button onClick={() => reload(rev + 1)}>
              {failure} · 点击重试
            </button>
          ) : slug && all.length && !all.some((c) => c.slug === slug) ? (
            <a href="/">未找到社区，返回全部社区</a>
          ) : rankedView ? (
            <Rankings
              key={rankPath}
              result={result}
              filtered={!!(filter || q.trim())}
              clear={() => {
                setRankPage(1)
                setQ('')
                setFilter('')
              }}
              detail={(e) => {
                setFocus(e.day)
                detail(e)
              }}
              toast={toast}
              go={(n) => {
                setRankPage(n)
                document.querySelector('.toolbar')?.scrollIntoView()
              }}
            />
          ) : (
            <>
              {(q || filter) && (
                <div className="summary">
                  此时段找到{' '}
                  {
                    events.filter(
                      (e) => !month || first(e.day) === first(focus),
                    ).length
                  }{' '}
                  个活动{' '}
                  <button
                    onClick={() => {
                      setQ('')
                      setFilter('')
                    }}
                  >
                    清除筛选 <X />
                  </button>
                </div>
              )}
              {daily ? (
                <DayView
                  {...{
                    days,
                    focus,
                    setFocus,
                    events,
                    card,
                    create,
                    calendar,
                  }}
                  loaded={data.from <= focus && data.to >= focus}
                  filtered={!!(q || filter)}
                />
              ) : view === '信息流' ? (
                <Feed
                  jump={
                    data.from === from && data.to === to ? feedTarget : null
                  }
                  onPositioned={() => setFeedTarget(null)}
                >
                  {events.filter((e) => first(e.day) === first(focus))
                    .length === 0 && (
                    <div className="empty">
                      <CalendarDays size={38} />
                      <h3>本月暂无{q || filter ? '匹配的' : ''}活动</h3>
                      <button className="primary" onClick={() => create()}>
                        <Plus />
                        添加活动
                      </button>
                    </div>
                  )}
                  {events
                    .filter((e) => first(e.day) === first(focus))
                    .map((e) => (
                      <a
                        href={link(e)}
                        key={e.id}
                        className="post"
                        data-day={e.day}
                        aria-current={e.day === now ? 'date' : undefined}
                        onClick={(ev) => {
                          if (!ev.metaKey && !ev.ctrlKey) {
                            ev.preventDefault()
                            detail(e)
                          }
                        }}
                      >
                        <aside>
                          <strong>{e.day.slice(8)}</strong>周
                          {weeks[dayOf(e.day)]}
                          <time>
                            {e.start}–{e.end}
                          </time>
                          <span>
                            <Flame />
                            {e.count}
                          </span>
                        </aside>
                        <div>
                          {e.day === now && (
                            <span className="feedToday">今天</span>
                          )}
                          <b className="postCommunity">{name(e.community)}</b>{' '}
                          {e.mine && <SignedUp />}
                          <h2>{e.title}</h2>
                          <div className="meta">
                            <UserRound />
                            发起人 · {e.host || '未填写'}
                          </div>
                          {e.location && (
                            <div className="meta">
                              <MapPin />
                              {e.location}
                            </div>
                          )}
                          <div className="description">{e.description}</div>
                          <div className="chips">
                            {e.tags.map((t) => (
                              <span key={t}>#{t}</span>
                            ))}
                          </div>
                        </div>
                      </a>
                    ))}
                </Feed>
              ) : (
                <>
                  <div className="swipeNote">
                    <MoveHorizontal />
                    左右滑动查看更多日期
                  </div>
                  <div
                    className={'calendarScroll' + (month ? '' : ' weekScroll')}
                    ref={calendar}
                    tabIndex={0}
                    role="region"
                    aria-label={title + '活动日历'}
                  >
                    <div className={'grid ' + (month ? '' : 'weekly')}>
                      {!month && (
                        <div className="weekday period">
                          <Clock />
                        </div>
                      )}
                      {[...weeks].map((w, i) => (
                        <button
                          key={w}
                          className={
                            'weekday ' +
                            (i >= 5 ? 'weekend ' : '') +
                            (!month && from && days[i] === now ? 'current' : '')
                          }
                          disabled={month}
                          onClick={() => setFocus(days[i])}
                        >
                          周{w}
                          {!month && <strong>{+days[i].slice(8)}</strong>}
                        </button>
                      ))}
                      {month
                        ? days.map((d) => (
                            <div
                              key={d}
                              data-day={d}
                              className={
                                'cell ' +
                                (d === now ? 'current ' : '') +
                                (d === focus ? 'selected ' : '') +
                                (first(d) !== first(focus) ? 'other' : '')
                              }
                              onClick={() => setFocus(d)}
                            >
                              <div className="celltop">
                                <button
                                  aria-label={d}
                                  onDoubleClick={() => create(d)}
                                >
                                  {+d.slice(8)}
                                </button>
                                <small>{lunar(d)}</small>
                                <button
                                  className="quick"
                                  aria-label={'添加 ' + d}
                                  onClick={(ev) => {
                                    ev.stopPropagation()
                                    create(d)
                                  }}
                                >
                                  <Plus />
                                </button>
                              </div>
                              {onDay(d).map((e, i) => card(e, i))}
                              {d === now &&
                                !onDay(d).length &&
                                !q &&
                                !filter && (
                                  <button
                                    className="invite"
                                    onClick={() => create(d)}
                                  >
                                    <Plus />
                                    添加活动
                                  </button>
                                )}
                            </div>
                          ))
                        : parts.map((p, k) => (
                            <React.Fragment key={p}>
                              <div className="period">
                                {[<Sunrise />, <Sun />, <Moon />][k]}
                                <span>{p}</span>
                              </div>
                              {days.map((d) => (
                                <div
                                  key={d}
                                  data-day={d}
                                  className={
                                    'cell ' +
                                    (d === now ? 'current ' : '') +
                                    (d === focus ? 'selected' : '')
                                  }
                                  onClick={() => setFocus(d)}
                                >
                                  {onDay(d)
                                    .filter((e) => part(e) === k)
                                    .map((e, i) => card(e, i))}
                                  <button
                                    className="quick"
                                    aria-label={'添加 ' + d + p}
                                    onClick={() => create(d, k)}
                                  >
                                    <Plus />
                                  </button>
                                </div>
                              ))}
                            </React.Fragment>
                          ))}
                    </div>
                  </div>
                  <div className="agenda">
                    <div className="row">
                      <b>
                        {md(focus)} 周{weeks[dayOf(focus)]}
                      </b>
                      <button onClick={() => create()}>
                        <Plus />
                        添加活动
                      </button>
                    </div>
                    {onDay(focus).length ? (
                      onDay(focus).map((e, i) => card(e, i, true))
                    ) : (
                      <p>
                        {q || filter ? '当天没有匹配的活动' : '当天暂无活动'}
                      </p>
                    )}
                  </div>
                </>
              )}
            </>
          )}
          {slug && all.some((c) => c.slug === slug) && (
            <SyncLocations slug={slug} />
          )}
          <footer>
            <span>北京时间 · UTC+8</span>
            <span>自由发布 · 无需登录</span>
          </footer>
        </main>
      )}
      {page && (
        <main className="wrap single">
          <button
            className="return"
            onClick={() => (item ? back() : location.assign('/'))}
          >
            <ArrowLeft />
            返回{rankedView ? '排行榜' : view === '信息流' ? '信息流' : '日历'}
          </button>
          {missingPage ? (
            <h2>{missingPage}</h2>
          ) : item ? (
            <article key={item.id}>
              <div className="pattern" />
              <section>
                <div className="eyebrow">
                  <UsersRound />
                  {name(item.community)} {item.mine && <SignedUp />}
                </div>
                <h2 className="title">{item.title}</h2>
                <div className="chips">
                  {item.tags.map((t) => (
                    <span key={t}>#{t}</span>
                  ))}
                </div>
                <div className="eventFacts">
                  <p className="meta eventTime">
                    <CalendarDays />
                    <span>
                      {item.day} 周{weeks[dayOf(item.day)]}　{item.start}–
                      {item.end}
                    </span>
                    {phase === 'live' && <b>进行中</b>}
                  </p>
                  {item.location && (
                    <p className="meta">
                      <MapPin />
                      <span>{item.location}</span>
                    </p>
                  )}
                  <p className="meta">
                    <UserRound />
                    <span>发起人 · {item.host || '未填写'}</span>
                  </p>
                </div>
                <div className="description">{item.description}</div>
                <div className="eventActions">
                  {ended ? (
                    <span className="ended">
                      <Clock />
                      活动已结束
                    </span>
                  ) : (
                    <button
                      disabled={busy}
                      className={item.mine ? 'border' : 'primary'}
                      onClick={() =>
                        item.mine
                          ? run(async () => {
                              const result = await api(
                                'events/' + item.id + '/vote',
                                'PUT',
                                { mine: false },
                              )
                              refresh(result)
                              toast('网页报名已取消')
                            })
                          : show('我要报名')
                      }
                    >
                      <Flame />
                      {item.mine ? '取消报名' : '我要报名'} · {item.count}
                    </button>
                  )}
                  <button className="border" onClick={() => show('活动海报')}>
                    <Image />
                    生成海报
                  </button>
                  <button
                    className="border"
                    onClick={() =>
                      run(async () => {
                        await navigator.clipboard.writeText(link(item))
                        toast('已复制活动链接')
                      })
                    }
                  >
                    <Link2 />
                    复制链接
                  </button>
                  {menu(
                    'moreEvent',
                    <Ellipsis />,
                    <>
                      <button onClick={() => show('编辑活动')}>
                        <Pencil />
                        编辑
                      </button>
                      <button
                        className="danger"
                        onClick={() => show('删除活动')}
                      >
                        <Trash2 />
                        删除
                      </button>
                    </>,
                    '更多操作',
                  )}
                </div>
                {modal === '活动详情' && error && (
                  <p role="alert" className="error">
                    {error}
                  </p>
                )}
                <Participants item={item} update={() => show('更新参与人')} />
                <Engagement
                  id={item.id}
                  ended={ended}
                  Modal={Modal}
                  toast={toast}
                />
                <SyncLocations slug={item.community} event={item.id} />
              </section>
            </article>
          ) : (
            <p>正在加载活动…</p>
          )}
        </main>
      )}
      {modal && !['活动详情', '找不到活动'].includes(modal) && (
        <Modal key={modal} title={modal} close={close}>
          {['我要报名', '更新参与人'].includes(modal) && (
            <Participation
              item={item}
              signup={modal === '我要报名'}
              busy={busy}
              submit={(action, body) =>
                run(async () => {
                  const updated = await api(
                    'events/' + item.id + '/' + action,
                    'PUT',
                    body,
                  )
                  refresh(updated)
                  show('活动详情')
                  toast(action === 'vote' ? '报名成功' : '参与人已更新')
                })
              }
            />
          )}
          {['分享月历', '分享周历', '分享日程'].includes(modal) && (
            <Schedule
              month={month}
              daily={daily}
              start={daily ? focus : month ? first(focus) : from}
              end={daily ? focus : last}
              title={title}
              community={slug}
            />
          )}
          {modal === '添加社区' && (
            <form
              onSubmit={(ev) => {
                ev.preventDefault()
                const body = Object.fromEntries(new FormData(ev.target))
                run(async () => {
                  const c = await api('communities', 'POST', body)
                  location.assign('/' + c.slug)
                })
              }}
            >
              <label>
                社区名称
                <input
                  name="name"
                  required
                  maxLength={20}
                  placeholder="例如 示例社区"
                />
              </label>
              <label>
                社区网址
                <input
                  name="slug"
                  required
                  minLength={2}
                  maxLength={30}
                  pattern="[a-z][a-z0-9\-]{1,29}"
                  placeholder="例如 demo"
                />
              </label>
              <p>
                网址以小写字母开头，可包含数字和连字符。创建后社区将公开显示。
              </p>
              <button className="primary" disabled={busy}>
                创建社区
              </button>
            </form>
          )}
          {['添加活动', '编辑活动'].includes(modal) && (
            <Editor
              {...{ all, item, change, save, tags, busy }}
              analysisProvider={apiChoices.analysis}
              addTag={(t) => setCustom([...custom, t])}
            />
          )}
          {modal === '删除活动' && (
            <>
              <h3>确定删除「{item.title}」？</h3>
              <p>活动将移入回收站，30 天内可恢复。已连接的站点也会同步删除。</p>
              <div className="actions">
                <button className="border" onClick={() => show('活动详情')}>
                  取消
                </button>
                <button
                  className="primary redbg"
                  disabled={busy}
                  onClick={() =>
                    run(async () => {
                      await api('events/' + item.id, 'DELETE', {
                        version: item.version,
                      })
                      location.replace(basePath.current)
                    })
                  }
                >
                  确认删除
                </button>
              </div>
            </>
          )}
          {modal === '数据管理' && (
            <Transfer all={all} slug={page && item ? item.community : slug} />
          )}
          {modal === 'API' && (
            <Providers {...{ run, busy, toast, apiChoices, chooseProvider }} />
          )}
          {modal === '活动海报' && (
            <Poster
              e={item}
              name={name(item.community)}
              provider={apiChoices.image}
              pick={(value) => chooseProvider('image', value)}
              {...{ run, busy }}
              back={() => show('活动详情')}
            />
          )}
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          {msg && <div className="toast">{msg}</div>}
        </Modal>
      )}
      {(!modal || modal === '活动详情') && msg && (
        <div className="toast">{msg}</div>
      )}
    </>
  )
}
function Editor({
  all,
  item: e,
  change,
  save,
  tags,
  busy,
  addTag,
  analysisProvider,
}) {
  const [tag, setTag] = state('')
  const [ai, setAi] = state(!e.id),
    [raw, setRaw] = state(''),
    [selectedCommunity, setSelectedCommunity] = state(
      !!location.pathname.split('/')[1],
    ),
    [draft, setDraft] = state(null)
  const bar = useRef()
  const [openedDay] = state(today)
  function pickCommunity(community) {
    setSelectedCommunity(true)
    change({ community })
  }
  function apply({ autoEnd = false, ...result }, names, manual = false) {
    change({
      ...result,
      day: result.day || openedDay,
      community: e.community,
      roster: names,
    })
    setTag('')
    setDraft({ names, manual, autoEnd, autoDay: !result.day })
    setAi(false)
    bar.current.closest('dialog').scrollTop = 0
  }
  function changeTime(key, value) {
    if (draft?.autoEnd && key === 'start') {
      change({ start: value, end: oneHourLater(value) })
      return
    }
    if (draft?.autoEnd && key === 'end') setDraft({ ...draft, autoEnd: false })
    change({ [key]: value })
  }
  const missing = [
    ['title', '活动名称'],
    ['day', '日期'],
    ['start', '开始时间'],
    ['end', '结束时间'],
    ['description', '活动简介'],
  ]
    .filter(([key]) => !e[key])
    .map(([, label]) => label)
  const invalidTime = e.start && e.end && e.end <= e.start
  function toggle(t) {
    change({
      tags: e.tags.includes(t)
        ? e.tags.filter((v) => v !== t)
        : [...e.tags, t].slice(0, 5),
    })
  }
  function insert() {
    let t = tag.trim().replace(/^#/, '')
    if (!t || e.tags.length >= 5) return
    if (!tags.includes(t)) addTag(t)
    if (!e.tags.includes(t)) toggle(t)
    setTag('')
  }
  return (
    <>
      {!e.id && (
        <div className="modeBar" ref={bar}>
          <button aria-pressed={ai} onClick={() => setAi(true)}>
            AI 添加
          </button>
          <button aria-pressed={!ai} onClick={() => setAi(false)}>
            手动填写
          </button>
        </div>
      )}
      {ai ? (
        <ImportForm
          {...{ raw, setRaw, apply }}
          provider={analysisProvider}
          all={all}
          community={selectedCommunity ? e.community : ''}
          onCommunity={pickCommunity}
        />
      ) : (
        <form
          onSubmit={(ev) => {
            ev.preventDefault()
            const t = tag.trim().replace(/^#/, '')
            save(
              t && !e.tags.includes(t) && e.tags.length < 5
                ? { ...e, tags: [...e.tags, t] }
                : e,
            )
          }}
        >
          {draft && (
            <p role="status" className="reviewNote">
              {draft.manual
                ? '已提取接龙信息，请核对后手动填写。'
                : 'AI 已填写，请核对社区、时间和活动内容。'}
              {draft.autoDay &&
                e.day === openedDay &&
                '未识别到日期，已按 ' + openedDay + ' 填写。'}
              {missing.length ? '请补充' + missing.join('、') + '。' : ''}
            </p>
          )}
          <label>
            所属社区{e.syncBound && '（同步活动不可更换社区）'}
            <select
              disabled={!!e.syncBound}
              required
              value={e.community}
              onChange={(ev) => pickCommunity(ev.target.value)}
            >
              {all.map((c) => (
                <option key={c.slug} value={c.slug}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            活动名称
            <input
              required
              maxLength={50}
              placeholder="给活动起个名字"
              value={e.title}
              onChange={(ev) => change({ title: ev.target.value })}
            />
          </label>
          <div className="times">
            {[
              ['day', '日期'],
              ['start', '开始时间'],
              ['end', '结束时间'],
            ].map(([k, label]) => (
              <label key={k}>
                {label}
                <input
                  type={k === 'day' ? 'date' : 'time'}
                  required
                  value={e[k]}
                  onChange={(ev) => changeTime(k, ev.target.value)}
                />
              </label>
            ))}
          </div>
          {draft?.autoEnd && e.start && (
            <p role="status">
              {e.end
                ? '已按 1 小时填写结束时间，可直接修改。'
                : '按 1 小时计算会跨天，请手动填写当天的结束时间。'}
            </p>
          )}
          <label>
            发起人（选填）
            <input
              maxLength={40}
              placeholder="昵称或小组名"
              value={e.host || ''}
              onChange={(ev) => change({ host: ev.target.value })}
            />
          </label>
          {!!e.id && e.count > 0 && <ManagePeople item={e} change={change} />}
          {!!draft?.names.length && (
            <DraftRoster
              selected={e.roster}
              names={draft.names}
              onChange={(roster) => change({ roster })}
            />
          )}
          <label>
            活动地点（选填）
            <input
              maxLength={100}
              value={e.location}
              placeholder="线下地点或线上会议地址"
              onChange={(ev) => change({ location: ev.target.value })}
            />
          </label>
          <label>
            活动简介
            <textarea
              required
              rows="4"
              maxLength={1500}
              value={e.description}
              placeholder="介绍活动内容、参与方式和注意事项…"
              onChange={(ev) => change({ description: ev.target.value })}
            />
          </label>
          {!e.id && (
            <InitialLinks
              links={e.links}
              change={(links) => change({ links })}
            />
          )}
          <label>活动标签（{e.tags.length}/5）</label>
          <div className="chips">
            {[...new Set([...tags, ...e.tags])].map((t) => (
              <button
                key={t}
                type="button"
                className={e.tags.includes(t) ? 'active' : ''}
                disabled={!e.tags.includes(t) && e.tags.length >= 5}
                onClick={() => toggle(t)}
              >
                {t}
              </button>
            ))}
          </div>
          <div className="row">
            <input
              placeholder="自定义标签"
              maxLength={12}
              value={tag}
              onChange={(ev) => setTag(ev.target.value)}
              onKeyDown={(ev) => {
                if (ev.key === 'Enter' && !ev.nativeEvent.isComposing) {
                  ev.preventDefault()
                  insert()
                }
              }}
            />
            <button type="button" className="border" onClick={insert}>
              添加标签
            </button>
          </div>
          <p>活动公开可见，任何人均可编辑或删除。请勿填写敏感信息。</p>
          <button className="primary" disabled={busy || !!invalidTime}>
            {invalidTime
              ? '结束时间需晚于开始时间'
              : e.id
                ? '保存修改'
                : draft
                  ? '确认并发布'
                  : '发布活动'}
          </button>
        </form>
      )}{' '}
    </>
  )
}
createRoot(document.getElementById('root')).render(<App />)
