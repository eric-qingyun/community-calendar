import { add, today } from './src/utils.js'

// Public responses are independent of cookies. Keep a positive field list so
// changes to the internal event/registration schema cannot expand this feed.
export function publicFeed(sql, check, validDay, params) {
  const community = params.get('community') || ''
  const from = params.get('from') ?? today()
  check(validDay(from), '开始日期无效，请使用 YYYY-MM-DD')
  const to = params.get('to') ?? add(from, 29)
  check(
    validDay(to) && from <= to && to <= add(from, 365),
    '请按顺序选择起止日期，单次最多查询 366 天',
  )
  const page = Number(params.get('page') ?? 1)
  const size = 100
  check(
    Number.isSafeInteger(page * size) && page >= 1 && Number.isInteger(page),
    '页码无效',
  )
  if (community)
    check(
      sql('SELECT 1 FROM communities WHERE slug=?').get(community),
      '社区不存在',
      404,
    )
  const rows = sql(`SELECT e.id, e.content, c.name
    FROM events e JOIN communities c ON c.slug=json_extract(e.content,'$.community')
    WHERE e.deleted=0 AND e.day BETWEEN ? AND ? AND (?='' OR c.slug=?)
    ORDER BY e.day, json_extract(e.content,'$.start'), e.id
    LIMIT ? OFFSET ?`).all(
    from,
    to,
    community,
    community,
    size + 1,
    (page - 1) * size,
  )
  const rating = sql(
    'SELECT round(avg(score),1) AS average, count(*) AS count FROM event_ratings WHERE event=?',
  )
  const events = rows.slice(0, size).map(({ id, content, name }) => {
    const { community, title, day, start, end, location, tags, description } =
      JSON.parse(content)
    return {
      id,
      community,
      communityName: name,
      title,
      day,
      start,
      end,
      location,
      tags,
      description,
      rating: rating.get(id),
      path: '/' + community + '/event/' + id,
    }
  })
  const query = new URLSearchParams({ from, to, page: String(page + 1) })
  if (community) query.set('community', community)
  return {
    timeZone: 'Asia/Shanghai',
    from,
    to,
    page,
    events,
    next: rows.length > size ? '/api/v1/events?' + query : null,
  }
}
