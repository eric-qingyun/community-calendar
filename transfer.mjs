import { randomUUID } from 'node:crypto'
export function transfer({
  sql,
  store,
  db,
  clean,
  check,
  publicName,
  roster,
  replaceRoster,
  engagement,
  imageType,
  validDay,
}) {
  const q = (s, ...args) => sql(s).all(...args)
  function record(id, people, art) {
    const votes = q(
      'SELECT n.name FROM votes v LEFT JOIN vote_names n ON v.visitor=n.visitor AND n.event=v.event WHERE v.event=? ORDER BY v.rowid',
      id,
    ).map((x) => x.name)
    const img = art && sql('SELECT image FROM covers WHERE event=?').get(id)
    return {
      roster: people
        ? JSON.parse(
            sql('SELECT names FROM rosters WHERE event=?').get(id)?.names ||
              '[]',
          )
        : [],
      votes: people ? votes : [],
      links: q(
        'SELECT title,url FROM event_links WHERE event=? ORDER BY id',
        id,
      ),
      ratings: q(
        'SELECT score FROM event_ratings WHERE event=? ORDER BY rowid',
        id,
      ).map((x) => x.score),
      comments: q(
        'SELECT name,text,stamp FROM event_comments WHERE event=? ORDER BY id',
        id,
      ),
      cover: img ? Buffer.from(img.image).toString('base64') : '',
    }
  }
  const countRecords = (e) =>
    e.votes.length + e.comments.length + e.ratings.length + e.roster.length
  function download(p) {
    const { slug, from, to, people, art } = p
    check(
      (!from || validDay(from)) &&
        (!to || validDay(to)) &&
        (!from || !to || from <= to),
    )
    const communities = q(
      "SELECT slug,name FROM communities WHERE ?='' OR slug=?",
      slug,
      slug,
    )
    check(communities.length, '社区不存在')
    check(communities.length <= 500, '社区超过 500 个，请选择单个社区分批导出')
    let total = 0
    const events = []
    let size = 0
    for (const row of sql(
      "SELECT id,content FROM events WHERE deleted=0 AND day BETWEEN ? AND ? AND (?='' OR json_extract(content,'$.community')=?) ORDER BY day,json_extract(content,'$.start')",
    ).iterate(from || '2000-01-01', to || '2099-12-31', slug, slug)) {
      check(events.length < 5000, '活动超过 5000 场，请按日期分批导出')
      const item = {
        id: row.id,
        origin: store().metadata(row.id, people),
        ...clean(JSON.parse(row.content)),
        ...record(row.id, people, art),
      }
      // Derived only on export. Imports still use individual scores from older ZIPs.
      const sum = item.ratings.reduce((total, score) => total + score, 0)
      item.averageRating = item.ratings.length
        ? Math.round((10 * sum) / item.ratings.length) / 10
        : null
      total += countRecords(item)
      check(
        total <= 50000,
        '名单与互动记录超过 50000 条，请缩小范围或取消勾选名单',
      )
      size += Buffer.byteLength(JSON.stringify(item))
      check(size < 30 * 1024 * 1024, '数据超过 30 MB，请缩小日期范围或取消配图')
      events.push(item)
    }
    return {
      format: 'community-calendar/1',
      communities,
      events,
      people: !!people,
      art: !!art,
    }
  }
  function upload(data, commit) {
    const counts = { added: 0, duplicate: 0, conflict: 0, communities: 0 }
    function conflict(item, reason) {
      counts.conflict++
      counts.conflicts ??= []
      counts.conflicts.push({
        title: item.title,
        day: item.day,
        start: item.start,
        community: item.community,
        reason,
      })
    }
    db.exec('BEGIN IMMEDIATE')
    try {
      check(
        data.format === 'community-calendar/1' &&
          Array.isArray(data.communities) &&
          Array.isArray(data.events),
        '请选择本站导出的迁移包',
      )
      check(
        data.events.length <= 5000 && data.communities.length <= 500,
        '请分批导入，每次最多 500 个社区和 5000 场活动',
      )
      let total = 0
      const allowed = new Set()
      const addedHere = new Set()
      for (const { slug, name } of data.communities) {
        check(
          typeof slug === 'string' &&
            /^[a-z][a-z0-9-]{1,29}$/.test(slug) &&
            !['api', 'assets'].includes(slug) &&
            typeof name === 'string' &&
            name.trim() === name &&
            name.length &&
            name.length <= 20,
        )
        const row = sql('SELECT * FROM communities WHERE slug=? OR name=?').get(
          slug,
          name,
        )
        check(
          !row || (row.slug === slug && row.name === name),
          '社区名称或网址冲突，请先核对社区',
        )
        if (!row) {
          sql('INSERT INTO communities VALUES(?,?)').run(slug, name)
          counts.communities++
        }
        allowed.add(slug)
      }
      for (const e of data.events) {
        const { id } = e
        check(
          typeof id === 'string' &&
            /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id) &&
            allowed.has(e.community),
        )
        const item = clean(e)
        if (!e.origin || e.origin.legacy)
          counts.legacy = (counts.legacy || 0) + 1
        if (
          store().resolve(id) !== id ||
          sql(
            "SELECT 1 FROM sync_parts WHERE event=? AND kind='event' AND data IS NULL",
          ).get(id)
        ) {
          conflict(item, '原编号已合并或已删除')
          continue
        }
        const prev = sql('SELECT content,deleted FROM events WHERE id=?').get(
          id,
        )
        if (prev) {
          const same =
            !prev.deleted &&
            JSON.stringify(clean(JSON.parse(prev.content))) ===
              JSON.stringify(item) &&
            Object.entries(record(id, data.people, data.art)).every(
              ([k, v]) => JSON.stringify(v) === JSON.stringify(e[k]),
            )
          if (same) counts.duplicate++
          else conflict(item, '相同编号的活动已变更或删除')
          continue
        }
        const similar = store().match(item)
        if (similar && !addedHere.has(similar)) {
          conflict(item, '已有同名、同时间、同地点的活动')
          continue
        }
        sql('INSERT INTO events(id,day,version,content) VALUES (?,?,1,?)').run(
          id,
          item.day,
          JSON.stringify(item),
        )
        engagement.importLinks(id, e.links ?? [])
        if (e.roster?.length || !e.origin || e.origin.roster?.length)
          replaceRoster(id, roster(e.roster))
        check([e.votes, e.comments, e.ratings].every(Array.isArray))
        total += countRecords(e)
        check(total <= 50000, '报名、评分和评论数量过多，请分批导入')
        for (const name of e.votes) {
          const v = randomUUID()
          sql('INSERT INTO votes VALUES(?,?)').run(id, v)
          if (name !== null)
            sql('INSERT INTO vote_names VALUES(?,?,?)').run(
              id,
              v,
              publicName(name),
            )
        }
        for (const score of e.ratings) {
          check(Number.isInteger(score) && score >= 1 && score <= 5)
          sql('INSERT INTO event_ratings VALUES(?,?,?)').run(
            id,
            randomUUID(),
            score,
          )
        }
        for (const { name, text, stamp } of e.comments) {
          check(
            typeof text === 'string' &&
              text.trim() &&
              text.length <= 1000 &&
              Number.isSafeInteger(stamp) &&
              stamp >= 0 &&
              stamp < 4102444800000,
          )
          sql(
            'INSERT INTO event_comments(event,visitor,name,text,stamp) VALUES(?,?,?,?,?)',
          ).run(
            id,
            randomUUID(),
            name === '' ? '' : publicName(name),
            text,
            stamp,
          )
        }
        if (e.cover) {
          check(typeof e.cover === 'string')
          const img = Buffer.from(e.cover, 'base64')
          check(imageType(img), '配图格式无效')
          sql(
            "INSERT INTO covers(event,version,image,source) VALUES(?,1,?,'import')",
          ).run(id, img)
        }
        store().seed(id, e.origin)
        addedHere.add(id)
        if (similar) counts.similar = (counts.similar || 0) + 1
        counts.added++
      }
      db.exec(commit ? 'COMMIT' : 'ROLLBACK')
      return counts
    } catch (err) {
      db.exec('ROLLBACK')
      check(false, err.status ? err.message : '迁移包内容无效')
    }
  }
  return { download, upload }
}
