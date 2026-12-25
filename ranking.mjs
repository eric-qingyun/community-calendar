import { beijingClock } from './src/timeline.js'

// Query the full history, independently of the calendar's visible date range.
export function ranking(sql, check, params, now = Date.now()) {
  const { date, time } = beijingClock(now)
  const slug = params.get('community') || ''
  const tag = params.get('tag') || ''
  const query = (params.get('q') || '').trim()
  const requested = Number(params.get('page') ?? 1)
  check(
    Number.isSafeInteger(requested) &&
      requested > 0 &&
      query.length <= 200 &&
      tag.length <= 12 &&
      slug.length <= 30,
    '排行榜筛选参数有误',
  )
  const args = [date, date, time]
  let where = `FROM events e JOIN communities c ON c.slug=json_extract(e.content,'$.community')
    WHERE e.deleted=0 AND (e.day<? OR (e.day=? AND json_extract(e.content,'$.end')<=?))`
  if (slug) {
    where += ' AND c.slug=?'
    args.push(slug)
  }
  if (tag) {
    where +=
      " AND EXISTS(SELECT 1 FROM json_each(e.content,'$.tags') t WHERE t.value=?)"
    args.push(tag)
  }
  if (query) {
    where += ` AND instr(lower(c.name||' '||json_extract(e.content,'$.title')||' '||
      coalesce(json_extract(e.content,'$.host'),'')||' '||coalesce(json_extract(e.content,'$.location'),'')||' '||
      json_extract(e.content,'$.description')||' '||json_extract(e.content,'$.tags')),lower(?))>0`
    args.push(query)
  }
  const size = 20
  const { total, ranked } = sql(`SELECT count(*) AS total,
    count(CASE WHEN EXISTS(SELECT 1 FROM event_ratings r WHERE r.event=e.id) THEN 1 END) AS ranked ${where}`).get(
    ...args,
  )
  const pages = Math.max(1, Math.ceil(total / size))
  const page = Math.min(requested, pages)
  const offset = (page - 1) * size
  // Sort by the unrounded mean. Round only the value shown on the detail page and list.
  const rows = sql(`WITH past AS (
      SELECT e.id,e.rowid AS sequence, e.day,e.content,c.name AS communityName ${where}
    )
    SELECT p.id,p.content,p.communityName,count(r.score) AS votes,round(avg(r.score),1) AS average
    FROM past p LEFT JOIN event_ratings r ON r.event=p.id
    GROUP BY p.id
    ORDER BY avg(r.score) DESC,votes DESC,p.day DESC,json_extract(p.content,'$.end') DESC,p.sequence DESC
    LIMIT ? OFFSET ?`).all(...args, size, offset)
  const items = rows.map(
    ({ id, content, communityName, votes, average }, index) => {
      const { title, day, community, host, location, tags } =
        JSON.parse(content)
      return {
        id,
        title,
        day,
        community,
        communityName,
        host,
        location,
        tags,
        votes,
        average,
        rank: votes ? offset + index + 1 : null,
      }
    },
  )
  return { items, total, ranked, page, pages }
}
