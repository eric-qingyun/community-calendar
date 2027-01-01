import React, { useState, useLayoutEffect, useEffect, useRef } from 'react'
import { MoveHorizontal, Plus } from 'lucide-react'
import { dayOf, weeks } from './utils'
import { layoutDay, beijingClock } from './timeline'

const hours = Array.from({ length: 25 }, (_, hour) => hour)
const percent = (minutes) => (minutes / 1440) * 100 + '%'

export function scrollToMinute(el, minute) {
  if (!el) return
  const track = el.querySelector('.dayTimeline')
  if (!track) return
  el.scrollTop =
    (track.clientHeight * minute) / 1440 - el.clientHeight * 0.3 + 14
}

function useClock() {
  const [clock, setClock] = useState(beijingClock)
  useEffect(() => {
    let timer
    function tick() {
      clearTimeout(timer)
      setClock(beijingClock())
      timer = setTimeout(tick, 60000 - (Date.now() % 60000) + 25)
    }
    tick()
    document.addEventListener('visibilitychange', tick)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [])
  return clock
}

function Timeline({ events, card, calendar, focus, clock, loaded }) {
  const { items, maxColumns } = layoutDay(events)
  // Below ten minutes the proportional block cannot fit a line of text.
  const brief = items.filter(({ start, end }) => end - start < 10)
  const current = clock.date === focus
  const positioned = useRef(false)
  useLayoutEffect(() => {
    if (positioned.current || (!current && !loaded)) return
    positioned.current = true
    scrollToMinute(
      calendar.current,
      current ? clock.minute : (items[0]?.start ?? 540),
    )
  }, [calendar, current, loaded, clock.minute, items])
  const [wide, setWide] = useState(false)
  useLayoutEffect(() => {
    const el = calendar.current
    const update = () => setWide(el.scrollWidth > el.clientWidth + 1)
    update()
    if (!window.ResizeObserver) return
    const observer = new ResizeObserver(update)
    observer.observe(el)
    return () => observer.disconnect()
  }, [maxColumns, calendar])
  return (
    <>
      {brief.length > 0 && (
        <div className="briefEvents" aria-label="短时活动">
          {brief.map((item) => card(item.event, items.indexOf(item)))}
        </div>
      )}
      {items.length > 0 && (
        <details className="dayList">
          <summary>查看完整日程 · {items.length} 场</summary>
          <div>{items.map(({ event }, i) => card(event, i))}</div>
        </details>
      )}
      {wide && (
        <div className="dayHint">
          <MoveHorizontal />
          左右滑动查看同时段活动
        </div>
      )}
      <div
        role="region"
        aria-label="当天活动时间轴"
        tabIndex={0}
        className="dayScroll"
        ref={calendar}
      >
        <div className="dayTimeline" style={{ '--lanes': maxColumns }}>
          {hours.map((hour) => (
            <React.Fragment key={hour}>
              {hour < 24 && (
                <div
                  className={hour === 23 ? 'hourMark finalMark' : 'hourMark'}
                  style={{ gridRow: hour + 1 }}
                />
              )}
              <div
                className={'hourLabel' + (hour === 24 ? ' lastHour' : '')}
                style={{
                  gridRow: Math.min(hour + 1, 24),
                  opacity:
                    current && Math.abs(clock.minute - hour * 60) < 15 ? 0 : 1,
                }}
              >
                {String(hour).padStart(2, '0')}:00
              </div>
            </React.Fragment>
          ))}
          {current && (
            <>
              <div
                className="nowLine"
                aria-hidden="true"
                style={{ top: percent(clock.minute) }}
              />
              <div
                className="nowClock"
                style={{ '--elapsed': clock.minute / 60 }}
              >
                <time aria-label={'北京时间 ' + clock.time}>{clock.time}</time>
              </div>
            </>
          )}
          {items.map(({ event, start, end, group, column }, i) => {
            const width = 100 / group.columns.length
            return (
              <div
                key={event.id}
                className={
                  'daySlot' +
                  (group.columns.length === 1 ? ' solo' : '') +
                  (end - start < 25
                    ? ' tiny'
                    : end - start < 48
                      ? ' short'
                      : '')
                }
                style={{
                  gridColumn: 2,
                  top: percent(start),
                  height: percent(end - start),
                  marginLeft: width * column + '%',
                  width: width + '%',
                }}
              >
                {card(event, i)}
              </div>
            )
          })}
        </div>
      </div>
    </>
  )
}
export function DayView({
  days,
  focus,
  setFocus,
  loaded,
  events,
  card,
  create,
  calendar,
  filtered,
}) {
  const clock = useClock()
  return (
    <div className="dayView">
      <div className="dayStrip" aria-label="选择日期">
        {days.map((d) => (
          <button
            key={d}
            aria-label={d}
            aria-pressed={d === focus}
            aria-current={d === clock.date ? 'date' : undefined}
            onClick={() => setFocus(d)}
          >
            周{weeks[dayOf(d)]}
            <strong>{Number(d.slice(8))}</strong>
          </button>
        ))}
      </div>
      {loaded && !events.length && (
        <div className="dayEmpty">
          当天暂无{filtered ? '匹配的' : ''}活动
          <button onClick={() => create()}>
            <Plus />
            添加活动
          </button>
        </div>
      )}
      <Timeline
        key={focus}
        {...{ events, card, calendar, focus, clock, loaded }}
      />
    </div>
  )
}
