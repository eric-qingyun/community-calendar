import { eventPhase } from './src/eventPhase.js'
// Keep material links, ratings and discussion separate from the public calendar
// payload and the event version used to guard edits and generated artwork.
export function engagementService({ db, sql, check, limit, publicName }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS event_links (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      event TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
      title TEXT NOT NULL, url TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1,
      UNIQUE(event,url)
    );
    CREATE TABLE IF NOT EXISTS event_ratings (
      event TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
      visitor TEXT NOT NULL, score INTEGER NOT NULL CHECK(score BETWEEN 1 AND 5),
      PRIMARY KEY(event,visitor)
    );
    CREATE TABLE IF NOT EXISTS event_comments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      event TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
      visitor TEXT NOT NULL, name TEXT NOT NULL, text TEXT NOT NULL,
      stamp INTEGER NOT NULL, version INTEGER NOT NULL DEFAULT 1
    );
    CREATE INDEX IF NOT EXISTS comments_by_event ON event_comments(event,id);
  `)
  function material(input) {
    const raw = input?.url
    check(
      typeof raw === 'string' &&
        raw.trim().length <= 2048 &&
        /^https?:\/\//i.test(raw.trim()) &&
        !/[\u0000-\u001f\u007f]/.test(raw),
      '请填写完整的 http:// 或 https:// 链接',
    )
    let parsed
    try {
      parsed = new URL(raw.trim())
    } catch {}
    check(
      parsed &&
        ['https:', 'http:'].includes(parsed.protocol) &&
        !parsed.username &&
        !parsed.password,
      '网址无效，请检查链接并移除账号密码',
    )
    const title = input.title ?? ''
    check(
      typeof title === 'string' &&
        title.trim().length <= 60 &&
        !/[\r\n]/.test(title),
      '资料名称最多 60 字',
    )
    return { title: title.trim(), url: raw.trim(), canonical: parsed.href }
  }
  function saveLink(event, body, id) {
    const value = material(body)
    const saved = sql('SELECT id,url FROM event_links WHERE event=?').all(event)
    check(
      !saved.some(
        (link) => link.id !== id && new URL(link.url).href === value.canonical,
      ),
      '这条链接已经添加过了',
      409,
    )
    if (id) {
      const result = sql(
        'UPDATE event_links SET title=?,url=?,version=version+1 WHERE event=? AND id=? AND version=?',
      ).run(value.title, value.url, event, id, body.version)
      check(result.changes, '资料已变动，请刷新后重试', 409)
    } else {
      check(saved.length < 50, '每场活动最多添加 50 条链接')
      sql('INSERT INTO event_links (event,title,url) VALUES (?,?,?)').run(
        event,
        value.title,
        value.url,
      )
    }
  }
  function initialLinks(event, links = []) {
    check(
      Array.isArray(links) && links.length <= 50,
      '请检查资料链接，最多 50 条',
    )
    for (const link of links) saveLink(event, link)
  }
  // A synchronized event can exceed the manual 50-link input limit.
  function importLinks(event, links) {
    check(Array.isArray(links), '请检查资料链接')
    const urls = new Set()
    for (const raw of links) {
      const { title, url, canonical } = material(raw)
      check(!urls.has(canonical), '迁移包中的资料链接重复')
      urls.add(canonical)
      sql('INSERT INTO event_links(event,title,url) VALUES(?,?,?)').run(
        event,
        title,
        url,
      )
    }
  }
  function read(event, visitor, cursor) {
    const before = cursor === null ? Number.MAX_SAFE_INTEGER : Number(cursor)
    check(Number.isSafeInteger(before) && before > 0, '分页参数错误')
    const links = sql(
      'SELECT id,title,url,version FROM event_links WHERE event=? ORDER BY id',
    ).all(event)
    const rating = sql(
      'SELECT count(*) AS count, round(avg(score),1) AS average, max(CASE WHEN visitor=? THEN score END) AS mine FROM event_ratings WHERE event=?',
    ).get(visitor, event)
    const total = sql(
      'SELECT count(*) AS n FROM event_comments WHERE event=?',
    ).get(event).n
    const boundary =
      cursor === null
        ? null
        : sql(
            'SELECT stamp,name,text FROM event_comments WHERE event=? AND id=?',
          ).get(event, before)
    check(cursor === null || boundary, '评论已更新，请刷新页面再试', 409)
    const page =
      sql(`SELECT id,name,text,stamp,version,visitor=? AS mine FROM event_comments WHERE event=?
      AND (stamp,name,text,id)<(?,?,?,?) ORDER BY stamp DESC,name DESC,text DESC,id DESC LIMIT 21`).all(
        visitor,
        event,
        boundary?.stamp ?? Number.MAX_SAFE_INTEGER,
        boundary?.name ?? '',
        boundary?.text ?? '',
        before,
      )
    const comments = page.slice(0, 20).map((c) => ({ ...c, mine: !!c.mine }))
    return {
      links,
      rating,
      comments,
      total,
      next: page.length > 20 ? comments.at(-1).id : null,
    }
  }
  function handle({ event, resource, id, method, visitor, body, cursor }) {
    const row = sql('SELECT content FROM events WHERE id=? AND deleted=0').get(
      event,
    )
    check(row, '活动已删除或不存在', 404)
    if (resource === 'feedback' && method === 'GET' && !id)
      return read(event, visitor, cursor)
    check(visitor, '请允许本站使用 Cookie 后刷新页面', 400)
    check(method !== 'GET', '请求无效', 405)
    limit('interaction:' + visitor, 30)
    if (id)
      check(
        Number.isSafeInteger(id) &&
          Number.isSafeInteger(body.version) &&
          body.version > 0,
        '请刷新页面后重试',
      )
    const create = !id && method === 'POST',
      edit = id && method === 'PUT',
      remove = id && method === 'DELETE'
    if (resource === 'rating' && !id && method === 'PUT') {
      check(
        eventPhase(JSON.parse(row.content)) === 'ended',
        '活动结束后开放评分',
        409,
      )
      const score = body.score
      check(
        Number.isInteger(score) && score >= 1 && score <= 5,
        '请选择 1 至 5 星',
      )
      sql(
        'INSERT INTO event_ratings VALUES (?,?,?) ON CONFLICT(event,visitor) DO UPDATE SET score=excluded.score',
      ).run(event, visitor, score)
    } else if (resource === 'rating' && !id && method === 'DELETE') {
      sql('DELETE FROM event_ratings WHERE event=? AND visitor=?').run(
        event,
        visitor,
      )
    } else if (resource === 'links' && (create || edit)) {
      saveLink(event, body, id)
    } else if (resource === 'links' && remove) {
      const result = sql(
        'DELETE FROM event_links WHERE event=? AND id=? AND version=?',
      ).run(event, id, body.version)
      check(result.changes, '资料已变动，请刷新后重试', 409)
    } else if (resource === 'comments' && (create || edit || remove)) {
      if (id) {
        const existing = sql(
          'SELECT visitor,version FROM event_comments WHERE event=? AND id=?',
        ).get(event, id)
        check(existing, '评论不存在', 404)
        check(existing.visitor === visitor, '仅能管理自己的评论', 403)
        check(
          existing.version === body.version,
          '评论已变动，请刷新后重试',
          409,
        )
      }
      if (remove)
        sql('DELETE FROM event_comments WHERE event=? AND id=?').run(event, id)
      else {
        const name =
          body.name === undefined || body.name === ''
            ? ''
            : publicName(body.name)
        check(
          typeof body.text === 'string' &&
            body.text.trim() &&
            body.text.trim().length <= 1000,
          '请填写 1 至 1000 字的评论',
        )
        if (create) {
          limit('comment:' + visitor, 8)
          sql(
            'INSERT INTO event_comments(event,visitor,name,text,stamp) VALUES(?,?,?,?,?)',
          ).run(event, visitor, name, body.text.trim(), Date.now())
        } else
          sql(
            'UPDATE event_comments SET name=?,text=?,version=version+1 WHERE event=? AND id=?',
          ).run(name, body.text.trim(), event, id)
      }
    } else check(false, '请求无效', 405)
    return read(event, visitor, null)
  }
  return { importLinks, initialLinks, handle, material }
}
