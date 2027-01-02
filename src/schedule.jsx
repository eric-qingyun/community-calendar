import React, { useEffect, useState } from 'react'
import { Download, Share2, CalendarDays, List } from 'lucide-react'
import { shareRange, shortcuts } from './shareRange'
import QRCode from 'qrcode'
import { add, api, dayOf, weeks, part, parts } from './utils'

const ink = '#171714',
  paper = '#f9f6ed',
  blue = '#184bd7',
  red = '#ef4025',
  yellow = '#ffc20a'
const family = 'px Arial,"PingFang SC","Microsoft YaHei",sans-serif'
function wrap(ctx, text, width) {
  if (!text) return []
  const lines = []
  let line = ''
  for (const ch of text) {
    if (line && ctx.measureText(line + ch).width > width) {
      lines.push(line)
      line = ''
    }
    line += ch
  }
  lines.push(line)
  return lines
}
// Group by local calendar date. Keep entire cards together across page breaks.
function gridPages({ start, end, week, community }, events, names, g, font) {
  const byWeek = !week
  const limit = 6700,
    cell = 260,
    rail = byWeek ? 0 : 112
  const first = add(start, -dayOf(start))
  const dates = Array.from({ length: 7 }, (_, i) => add(first, i))
  const rows = []
  if (byWeek) {
    for (let d = first; d <= end; d = add(d, 7))
      rows.push({ dates: dates.map((_, i) => add(d, i)) })
  } else parts.forEach((period, k) => rows.push({ dates, period, k }))
  const pages = [{ height: 0, rows: [] }]
  const byDay = new Map()
  for (const event of events) {
    if (!byDay.has(event.day)) byDay.set(event.day, [])
    byDay.get(event.day).push(event)
  }
  for (const row of rows) {
    const pending = row.dates.map((day) =>
      (byDay.get(day) || [])
        .filter((e) => byWeek || part(e) === row.k)
        .map((e, i) => {
          font(30, 800)
          const heading = wrap(g, e.title, 214)
          font(23, 500)
          const info = wrap(
            g,
            [!community && names[e.community], e.location]
              .filter(Boolean)
              .join(' · '),
            214,
          )
          return {
            e,
            i,
            heading,
            info,
            h: 65 + heading.length * 39 + info.length * 31,
          }
        }),
    )
    let more = false
    do {
      let height = byWeek ? 142 : 236
      const cells = pending.map((queue) => {
        let used = byWeek ? 66 : 16
        const cards = []
        while (queue.length && used + queue[0].h + 12 <= limit) {
          const card = queue.shift()
          cards.push(card)
          used += card.h + 12
        }
        if (!cards.length && queue.length)
          throw Error('活动内容过长，请选择长图版。')
        height = Math.max(height, used + 4)
        return cards
      })
      let page = pages.at(-1)
      if (page.height + height > limit) {
        page = { height: 0, rows: [] }
        pages.push(page)
      }
      page.rows.push({ ...row, more, cells, height })
      page.height += height
      more = true
    } while (pending.some((q) => q.length))
  }
  return { pages, cell, rail, dates }
}
function drawGrid(
  { week, custom, start, end, community, title },
  events,
  names,
  { pages, cell, rail, dates },
  i,
  { canvas, g, box, label, art, qr },
) {
  const byWeek = !week
  const page = pages[i],
    left = 64,
    gridWidth = cell * 7 + rail
  canvas.width = gridWidth + left * 2
  canvas.height = page.height + 774
  const w = canvas.width
  box(paper, 0, 0, w, canvas.height)
  box(ink, 0, 0, w, 94)
  label(
    community ? names[community] : '全部社区',
    left,
    63,
    40,
    800,
    paper,
    1100,
  )
  g.textAlign = 'right'
  label(
    custom
      ? 'CALENDAR   /   活动日历'
      : byWeek
        ? 'MONTHLY   /   月历'
        : 'WEEKLY   /   周历',
    w - left,
    62,
    32,
    800,
    yellow,
  )
  g.textAlign = 'left'
  g.drawImage(art, w - 760, 94, 760, 228)
  label(title, left, 224, byWeek ? 100 : 76, 900, ink, w - 860)
  label('共 ' + events.length + ' 场活动', left + 4, 297, 39, 700, blue)
  const Y = 366,
    top = Y + 88
  box(ink, left - 2, Y - 2, gridWidth + 4, page.height + 92)
  function cellBox(x, y, width, height, bg) {
    box(bg, x + 1, y + 1, width - 2, height - 2)
  }
  if (rail) cellBox(left, Y, rail, 88, yellow)
  g.textAlign = 'center'
  if (rail) label('时段', left + rail / 2, Y + 57, 30, 800)
  dates.forEach((d, c) => {
    const x = left + rail + c * cell
    cellBox(x, Y, cell, 88, c >= 5 ? '#ffe4d9' : '#ebe9df')
    label(
      '周' + weeks[c] + (byWeek ? '' : '  ' + d.slice(5).replace('-', '.')),
      x + cell / 2,
      Y + 57,
      35,
      800,
      c >= 5 ? '#ba321b' : ink,
    )
  })
  g.textAlign = 'left'
  let y = top
  for (const { dates: ds, period, cells, height, more } of page.rows) {
    if (rail) {
      cellBox(left, y, rail, height, '#f1efe5')
      g.textAlign = 'center'
      label(period, left + rail / 2, y + height / 2 + 10, 32, 800)
      if (more) label('续', left + rail / 2, y + height / 2 + 50, 24, 600)
      g.textAlign = 'left'
    }
    cells.forEach((cards, c) => {
      const x = left + rail + c * cell,
        d = ds[c]
      const outside = d < start || d > end
      cellBox(x, y, cell, height, outside ? '#edebe3' : '#fffefa')
      if (byWeek && !outside) {
        label(
          custom ? d.slice(5).replace('-', '.') : String(+d.slice(8)),
          x + 16,
          y + 46,
          40,
          800,
          c >= 5 ? '#c73518' : ink,
        )
        if (more && cards.length) label('续', x + 140, y + 42, 23, 600)
      }
      let cy = y + (byWeek ? 66 : 16)
      for (const { e, i, heading, info, h } of cards) {
        const color = (c + i + (period ? parts.indexOf(period) : 0)) % 3
        box(['#e1e9ff', '#fff0bc', '#ffe3d9'][color], x + 10, cy, cell - 20, h)
        box([blue, yellow, red][color], x + 10, cy, 6, h)
        label(e.start + '–' + e.end, x + 25, cy + 35, 26, 700, ink, 212)
        let line = cy + 77
        for (const s of heading) {
          label(s, x + 25, line, 30, 800, ink, 214)
          line += 39
        }
        for (const s of info) {
          label(s, x + 25, line - 4, 23, 500, '#47453f', 214)
          line += 31
        }
        cy += h + 12
      }
    })
    y += height
  }
  box(red, left, y + 102, 44, 44)
  label('微信扫码查看日历并报名', left + 72, y + 145, 54, 800)
  label(
    '活动日历    /    北京时间  UTC+8' +
      (pages.length > 1
        ? '     ·     第 ' + (i + 1) + ' / ' + pages.length + ' 张'
        : ''),
    left,
    y + 219,
    33,
    600,
    '#514f47',
  )
  g.drawImage(qr, w - left - 264, y + 28)
}

async function renderSchedule(props, events, names, grid) {
  const { start, end, community, title, fullMonth, daily, custom } = props
  const canvas = document.createElement('canvas')
  const g = canvas.getContext('2d')
  const url = new URL('/' + community, location.origin)
  url.searchParams.set('view', daily ? 'day' : props.week ? 'week' : 'month')
  url.searchParams.set('date', start)
  const qr = await QRCode.toCanvas(url.href, {
    width: grid ? 264 : 224,
    margin: 4,
  })
  const art = new Image()
  art.src = '/art.svg'
  await art.decode()
  function box(color, x, y, w, h) {
    g.fillStyle = color
    g.fillRect(x, y, w, h)
  }
  function font(size, weight) {
    g.font = weight + ' ' + size + family
  }
  function label(s, x, y, size, weight = 600, color = ink, width = 960) {
    font(size, weight)
    g.fillStyle = color
    g.fillText(s, x, y, width)
  }
  // Keep complete events together if the schedule exceeds a mobile canvas.
  function listPages() {
    const pages = [{ height: 0, rows: [] }]
    let prev = '',
      dayIndex = -1
    for (const e of events) {
      if (e.day !== prev) dayIndex++
      font(43, 800)
      const heading = wrap(g, e.title, 722)
      font(31, 500)
      const info = wrap(
        g,
        [!community && names[e.community], e.location]
          .filter(Boolean)
          .join('  /  '),
        720,
      )
      const h = Math.max(160, heading.length * 55 + info.length * 42 + 101)
      let page = pages.at(-1)
      if (page.height + h > 13000) {
        page = { height: 0, rows: [] }
        pages.push(page)
      }
      page.rows.push({ e, heading, info, h, dayIndex })
      page.height += h
      prev = e.day
    }
    return pages
  }
  const layout = grid ? gridPages(props, events, names, g, font) : null
  const pages = grid ? layout.pages : listPages()
  const files = []
  for (const [i, page] of pages.entries()) {
    if (grid)
      drawGrid(props, events, names, layout, i, {
        canvas,
        g,
        box,
        label,
        art,
        qr,
      })
    else {
      canvas.width = 1080
      canvas.height = page.height + 664
      const bottom = canvas.height - 272
      box(paper, 0, 0, 1080, canvas.height)
      box(ink, 0, 0, 1080, 100)
      label(
        community ? names[community] : '全部社区',
        54,
        66,
        40,
        800,
        paper,
        660,
      )
      label(
        daily
          ? 'DAILY  /  日程'
          : custom
            ? 'CALENDAR  /  活动日历'
            : fullMonth
              ? 'MONTHLY  /  月历'
              : 'WEEKLY  /  周历',
        725,
        63,
        30,
        700,
        yellow,
        304,
      )
      g.drawImage(art, 576, 128, 504, 151)
      label(
        daily
          ? '当天活动一览'
          : custom
            ? '活动一览'
            : fullMonth
              ? '月度活动一览'
              : '每周活动一览',
        52,
        225,
        76,
        900,
        ink,
        490,
      )
      label(title, 55, 325, 43, 800, blue, 710)
      const count = events.length + ' 场活动'
      font(36, 700)
      label(count, 1024 - g.measureText(count).width, 324, 36, 700)
      let y = 370
      for (const { e, heading, info, h, dayIndex } of page.rows) {
        const bg = [yellow, blue, red][dayIndex % 3],
          fg = bg === yellow ? ink : '#fff'
        box(bg, 48, y, 188, h)
        box(ink, 48, y, 984, 3)
        const center = y + h / 2
        label(
          e.day.slice(5).replace('-', '.'),
          75,
          center - 2,
          50,
          900,
          fg,
          145,
        )
        label('周' + weeks[dayOf(e.day)], 106, center + 46, 33, 700, fg)
        label(e.start + ' – ' + e.end, 272, y + 54, 34, 700, blue)
        let baseline = y + 114
        for (const line of heading) {
          label(line, 272, baseline, 43, 800, ink, 722)
          baseline += 55
        }
        for (const line of info) {
          label(line, 272, baseline - 5, 31, 500, '#514f47', 722)
          baseline += 42
        }
        y += h
      }
      box(ink, 48, y, 984, 4)
      box(red, 55, bottom + 93, 39, 39)
      label('微信扫码查看日历并报名', 116, bottom + 130, 43, 800, ink, 645)
      label(
        '北京时间  UTC+8' +
          (pages.length > 1
            ? '    /    ' + (i + 1) + ' of ' + pages.length
            : ''),
        56,
        bottom + 191,
        30,
        500,
      )
      g.drawImage(qr, 804, bottom + 24)
    }
    const blob = await new Promise((resolve) =>
      canvas.toBlob(resolve, 'image/png'),
    )
    if (!blob) throw new Error('当前浏览器无法生成长图，请换浏览器重试')
    files.push(
      new File(
        [blob],
        (names[community] || '全部社区') +
          '-' +
          start +
          (daily ? '日程' : custom ? '至' + end : fullMonth ? '月历' : '周历') +
          (daily ? '' : grid ? '-日历版' : '-长图版') +
          (pages.length > 1 ? '-' + (i + 1) : '') +
          '.png',
        { type: blob.type },
      ),
    )
  }
  canvas.width = canvas.height = 1
  return files
}

export function Schedule({ start: initialStart, end: initialEnd, community }) {
  const [[start, end], setRange] = useState([initialStart, initialEnd])
  const [grid, setGrid] = useState(true)
  const range = shareRange(start, end)
  return (
    <>
      <div className="shareDates">
        <div role="group" aria-label="快捷日期" className="quickDates">
          {shortcuts().map(([label, a, b]) => (
            <button
              key={label}
              aria-pressed={a === start && b === end}
              onClick={() => setRange([a, b])}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="migrationDates">
          <label>
            开始日期
            <input
              type="date"
              min="2000-01-01"
              max="2099-12-31"
              value={start}
              onChange={(e) => setRange([e.target.value, end])}
            />
          </label>
          <label>
            结束日期
            <input
              type="date"
              min="2000-01-01"
              max="2099-12-31"
              value={end}
              onChange={(e) => setRange([start, e.target.value])}
            />
          </label>
        </div>
      </div>
      {range.error ? (
        <p role="alert">{range.error}</p>
      ) : (
        <>
          {!range.daily && (
            <div className="modeBar" role="group" aria-label="图片样式">
              <button aria-pressed={grid} onClick={() => setGrid(true)}>
                <CalendarDays />
                日历版
              </button>
              <button aria-pressed={!grid} onClick={() => setGrid(false)}>
                <List />
                长图版
              </button>
            </div>
          )}
          <ScheduleData
            key={[community, start, end].join(':')}
            props={{ ...range, community }}
            grid={!range.daily && grid}
          />
        </>
      )}
    </>
  )
}

function ScheduleData({ props, grid }) {
  const [source, setSource] = useState(null)
  const [message, setMessage] = useState('正在读取活动…')
  const { start, end, community } = props
  useEffect(() => {
    const controller = new AbortController()
    async function load() {
      const query = new URLSearchParams({ from: start, to: end })
      if (community) query.set('community', community)
      let path = '/api/v1/events?' + query
      const items = [],
        names = {}
      while (path) {
        const data = await api(
          path.slice('/api/'.length),
          'GET',
          undefined,
          controller.signal,
        )
        for (const e of data.events) {
          items.push(e)
          names[e.community] = e.communityName
        }
        path = data.next
        if (items.length >= 1000 && path)
          throw Error('活动超过 1000 场，请缩短日期范围，分批分享。')
      }
      if (!items.length)
        return setMessage('这个时段还没有活动，请选择其他日期。')
      setSource({ items, names })
    }
    const timer = setTimeout(
      () =>
        load().catch((e) => {
          if (!controller.signal.aborted) setMessage(e.message)
        }),
      180,
    )
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [start, end, community])
  if (!source) return <p role="status">{message}</p>
  return (
    <SchedulePreview
      key={grid ? 'grid' : 'list'}
      {...{ props, grid, ...source }}
    />
  )
}

function SchedulePreview({ props, grid, items, names }) {
  const [images, setImages] = useState([])
  const [notice, setNotice] = useState('正在生成图片…')
  const [index, setIndex] = useState(0)
  useEffect(() => {
    let disposed = false,
      urls = []
    async function load() {
      const files = await renderSchedule(props, items, names, grid)
      if (disposed) return
      urls = files.map((file) => ({ file, src: URL.createObjectURL(file) }))
      setImages(urls)
      setNotice(
        '共 ' +
          items.length +
          ' 场，包含所选社区在此时段的所有活动。微信内可长按图片保存。',
      )
    }
    load().catch((err) => {
      if (!disposed) setNotice(err.message)
    })
    return () => {
      disposed = true
      urls.forEach((img) => URL.revokeObjectURL(img.src))
    }
  }, [])
  if (!images.length) return <p>{notice}</p>
  const { file, src } = images[index]
  const files = images.map((i) => i.file)
  const canShare = navigator.share && navigator.canShare?.({ files })
  async function share() {
    try {
      await navigator.share({ files })
    } catch (e) {
      if (e.name !== 'AbortError')
        setNotice('当前环境无法直接分享，请先保存图片。')
    }
  }
  return (
    <>
      <a
        className={grid ? 'posterScroll gridPoster' : 'posterScroll'}
        download={file.name}
        href={src}
      >
        <img
          className="preview"
          src={src}
          alt={props.title + (grid ? '活动日历' : '活动一览')}
        />
      </a>
      {images.length > 1 && (
        <div className="row">
          <button disabled={!index} onClick={() => setIndex(index - 1)}>
            上一张
          </button>{' '}
          {index + 1} / {images.length}
          <button
            disabled={index === images.length - 1}
            onClick={() => setIndex(index + 1)}
          >
            下一张
          </button>
        </div>
      )}
      <p>{notice}</p>
      <div className="actions">
        {canShare && (
          <button className="border" onClick={share}>
            <Share2 />
            分享图片
          </button>
        )}
        <a className="primary" download={file.name} href={src}>
          <Download />
          {images.length > 1 ? '保存当前图片' : '保存图片'}
        </a>
      </div>
    </>
  )
}
