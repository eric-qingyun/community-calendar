import { today, first, next, add, dayOf, md, weeks, date } from './utils.js'

export function shortcuts(now = today()) {
  const monday = add(now, -dayOf(now))
  return [
    ['今天', now, now],
    ['本周', monday, add(monday, 6)],
    ['上周', add(monday, -7), add(monday, -1)],
    ['本月', first(now), add(next(now), -1)],
    ['上月', next(now, -1), add(first(now), -1)],
  ]
}
export function shareRange(start, end) {
  if (!start || !end) return { error: '请选择开始日期和结束日期。' }
  if (
    ![start, end].every(
      (s) =>
        /^20\d\d-\d\d-\d\d$/.test(s) &&
        Number.isFinite(+date(s)) &&
        add(s, 0) === s,
    )
  )
    return { error: '请选择 2000 至 2099 年内的有效日期。' }
  if (start > end) return { error: '结束日期不能早于开始日期。' }
  if (end > add(start, 365))
    return { error: '一次最多分享 366 天，请缩短日期范围。' }
  const daily = start === end
  const week = dayOf(start) === 0 && end === add(start, 6)
  const fullMonth = start === first(start) && end === add(next(start), -1)
  const year = (s) => s.slice(0, 4) + '年'
  const title =
    year(start) +
    (daily
      ? md(start) + ' 周' + weeks[dayOf(start)]
      : fullMonth
        ? +start.slice(5, 7) + '月'
        : md(start) +
          ' – ' +
          (year(start) === year(end) ? '' : year(end)) +
          md(end))
  return {
    start,
    end,
    daily,
    week,
    fullMonth,
    title,
    custom: !daily && !week && !fullMonth,
  }
}
