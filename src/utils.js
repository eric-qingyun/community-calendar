// The calendar only accepts intervals within the same Beijing date.
export function oneHourLater(start) {
  if (!/^(?:[01]\d|2[0-2]):[0-5]\d$/.test(start)) return ''
  return String(Number(start.slice(0, 2)) + 1).padStart(2, '0') + start.slice(2)
}
export const today = () =>
  new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(
    new Date(),
  )
export const date = (s) => new Date(s + 'T12:00:00Z')
export const dayOf = (s) => (date(s).getUTCDay() + 6) % 7
export const add = (s, n) =>
  new Date(+date(s) + 86400000 * n).toISOString().slice(0, 10)
export const first = (s) => s.slice(0, 7) + '-01'
export const next = (s, n = 1) => {
  let d = date(first(s))
  d.setUTCMonth(d.getUTCMonth() + n)
  return d.toISOString().slice(0, 10)
}
export const weeks = '一二三四五六日'
export const md = (s) => +s.slice(5, 7) + '月' + +s.slice(8) + '日'
export const link = (e) =>
  location.origin + '/' + e.community + '/event/' + e.id
const lunarDays =
  '初一 初二 初三 初四 初五 初六 初七 初八 初九 初十 十一 十二 十三 十四 十五 十六 十七 十八 十九 二十 廿一 廿二 廿三 廿四 廿五 廿六 廿七 廿八 廿九 三十'.split(
    ' ',
  )
let chineseCalendar
export function lunarLabel(day, month) {
  // Depending on ICU, the same day may be rendered as "10", "10日" or "初十".
  const value = String(day ?? '')
    .normalize('NFKC')
    .trim()
    .replace(/日$/, '')
  const n = /^\d{1,2}$/.test(value)
    ? Number(value)
    : lunarDays.indexOf(value) + 1
  if (n < 1 || n > 30) return ''
  if (n === 1 && typeof month === 'string' && month.endsWith('月')) return month
  return lunarDays[n - 1]
}
export function lunar(s) {
  try {
    chineseCalendar ??= new Intl.DateTimeFormat('zh-CN-u-ca-chinese', {
      timeZone: 'Asia/Shanghai',
      numberingSystem: 'latn',
      month: 'short',
      day: 'numeric',
    })
    if (chineseCalendar.resolvedOptions().calendar !== 'chinese') return ''
    const parts = chineseCalendar.formatToParts(date(s))
    return lunarLabel(
      parts.find((p) => p.type === 'day')?.value,
      parts.find((p) => p.type === 'month')?.value,
    )
  } catch {
    return ''
  }
}
export async function api(path, method = 'GET', body, signal) {
  const res = await fetch('/api/' + path, {
    method,
    signal,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    cache: 'no-store',
  })
  if (res.status === 413)
    throw new Error('提交内容超过 16 KiB，请缩短文案或模型列表后重试。')
  if (!res.ok)
    throw Object.assign(
      new Error(
        (await res.json().catch(() => ({}))).error || '请求失败，请稍后重试',
      ),
      { status: res.status },
    )
  return res.headers.get('content-type').startsWith('image/')
    ? res.blob()
    : res.json()
}

export const parts = ['上午', '下午', '晚上']
export const part = (e) => (e.start < '12:00' ? 0 : e.start < '18:00' ? 1 : 2)
