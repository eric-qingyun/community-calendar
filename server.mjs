import metadata from './package.json' with { type: 'json' }
import { updateRequest } from './update-client.mjs'
import { publicFeed } from './public-feed.mjs'
import { calendarSync } from './sync.mjs'
import { transfer } from './transfer.mjs'
import { ranking } from './ranking.mjs'
import { eventPhase } from './src/eventPhase.js'
import { engagementService } from './engagement.mjs'
import { uniqueNames, nameKey } from './src/relay.js'
import { analysisService } from './analysis.mjs'
import { imageService, imageType } from './images.mjs'
import http from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { randomUUID, randomBytes, createHmac } from 'node:crypto'
import { mkdirSync, readFileSync, existsSync } from 'node:fs'
import { join, extname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isIP } from 'node:net'

const env = process.env,
  dir = env.DATA_DIR || './data',
  root = fileURLToPath(new URL('./dist/', import.meta.url))
mkdirSync(dir, { recursive: true, mode: 0o700 })
const db = new DatabaseSync(join(dir, 'events.db'))
db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000;
CREATE TABLE IF NOT EXISTS config(key TEXT PRIMARY KEY,value TEXT);
CREATE TABLE IF NOT EXISTS events(id TEXT PRIMARY KEY, day TEXT, version INTEGER, content TEXT, deleted INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS votes(event TEXT REFERENCES events(id) ON DELETE CASCADE, visitor TEXT, PRIMARY KEY(event,visitor));
CREATE TABLE IF NOT EXISTS vote_names(event TEXT, visitor TEXT, name TEXT NOT NULL,
 PRIMARY KEY(event,visitor), FOREIGN KEY(event,visitor) REFERENCES votes(event,visitor) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS rosters(event TEXT PRIMARY KEY REFERENCES events(id) ON DELETE CASCADE,
 names TEXT NOT NULL, revision INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS usage(stamp INTEGER, visitor TEXT);
CREATE TABLE IF NOT EXISTS history(id TEXT, version INTEGER, content TEXT, stamp INTEGER);
CREATE TABLE IF NOT EXISTS covers(event TEXT PRIMARY KEY, version INTEGER, image BLOB);
`)
const sql = (s) => db.prepare(s)
sql("INSERT OR IGNORE INTO config VALUES ('salt',?)").run(
  randomBytes(32).toString('hex'),
)
const salt = sql("SELECT value FROM config WHERE key='salt'").get().value
// A host-only, persistent cookie keeps registration independent of the network.
const secure = env.TRUST_NGINX === '1'
const cookieName = secure ? '__Host-calendar-id' : 'calendar-id'
function browserId(req) {
  const pair = (req.headers.cookie || '')
    .split(';')
    .map((s) => s.trim())
    .find((s) => s.startsWith(cookieName + '='))
  const token = pair?.slice(cookieName.length + 1)
  return token && /^[a-f0-9]{64}$/.test(token) ? token : null
}
function registrationKey(token) {
  // Legacy IP digests still count, but cannot be claimed by another WiFi user.
  return token
    ? 'browser:' + createHmac('sha256', salt).update(token).digest('hex')
    : null
}
const analysis = analysisService(sql)
const images = imageService(sql)
const { cover } = images
db.exec(
  "CREATE TABLE IF NOT EXISTS communities(slug TEXT PRIMARY KEY,name TEXT UNIQUE); INSERT INTO communities SELECT 'demo','示例社区' WHERE NOT EXISTS (SELECT 1 FROM communities);",
)
const communities = () => sql('SELECT * FROM communities ORDER BY rowid').all()
const eventTags = (slug = '') =>
  sql(
    "SELECT DISTINCT t.value tag FROM events e,json_each(e.content,'$.tags') t WHERE e.deleted=0 AND (?='' OR json_extract(e.content,'$.community')=?) ORDER BY e.rowid DESC LIMIT 100",
  )
    .all(slug, slug)
    .map((x) => x.tag)
const limits = new Map()
setInterval(() => {
  for (const [key, val] of limits)
    if (val.until < Date.now()) limits.delete(key)
}, 60000).unref()
function check(ok, error = '输入内容有误', status = 400) {
  if (!ok) throw Object.assign(new Error(error), { status })
}
function limit(key, n, ttl = 60000) {
  let entry = limits.get(key)
  if (!entry || entry.until < Date.now()) {
    entry = { n: 0, until: Date.now() + ttl }
    limits.set(key, entry)
  }
  check(++entry.n <= n, '操作太频繁，请稍后再试', 429)
}
function validDay(s) {
  return (
    typeof s === 'string' &&
    /^20\d\d-\d\d-\d\d$/.test(s) &&
    Number.isFinite(Date.parse(s)) &&
    new Date(s).toISOString().slice(0, 10) === s
  )
}
function clean(body) {
  const str = (s, max, min = 1) => {
    check(
      typeof s === 'string' && s.trim().length >= min && s.trim().length <= max,
    )
    return s.trim()
  }
  const { day, start, end, tags } = body
  check(
    validDay(day) &&
      [start, end].every(
        (x) => typeof x === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(x),
      ) &&
      end > start,
    '请填写同一天内有效的起止时间',
  )
  check(Array.isArray(tags) && tags.length <= 5, '最多选择 5 个标签')
  check(
    typeof body.community === 'string' &&
      sql('SELECT 1 FROM communities WHERE slug=?').get(body.community),
    '请先选择社区',
  )
  return {
    host: str(body.host || '', 40, 0),
    community: body.community,
    title: str(body.title, 50),
    description: str(body.description, 1500),
    location: str(body.location || '', 100, 0),
    day,
    start,
    end,
    tags: [...new Set(tags.map((t) => str(t, 12)))],
  }
}
function publicName(name) {
  check(
    typeof name === 'string' &&
      name.trim() &&
      name.trim().length <= 40 &&
      !/[\r\n]|1[3-9]\d{9}/.test(name),
    '请填写 40 字以内的姓名或昵称，请勿包含手机号',
  )
  return name.trim()
}
function roster(names) {
  check(Array.isArray(names), '请检查参与人名单')
  return uniqueNames(names.map(publicName))
}
const select = `SELECT e.*,
 (SELECT json_group_array(n.name ORDER BY v.rowid) FROM votes v LEFT JOIN vote_names n ON n.event=v.event AND n.visitor=v.visitor WHERE v.event=e.id) AS online,
 (SELECT names FROM rosters WHERE event=e.id) AS roster,
 (SELECT revision FROM rosters WHERE event=e.id) AS rosterRevision,
 EXISTS(SELECT 1 FROM votes v WHERE v.event=e.id AND visitor=?) AS mine FROM events e WHERE deleted=0`
function event(r) {
  const online = JSON.parse(r.online),
    roster = JSON.parse(r.roster || '[]')
  const anonymous = online.filter((n) => n === null).length
  const participants = uniqueNames([...roster, ...online.filter(Boolean)])
  const content = JSON.parse(r.content)
  return {
    id: r.id,
    version: r.version,
    ...content,
    ...(sync.bound(r.id, content.community) ? { syncBound: true } : {}),
    participants,
    peopleVersion: createHmac('sha256', salt)
      .update(JSON.stringify([online, roster, r.rosterRevision]))
      .digest('hex'),
    anonymous,
    roster,
    rosterRevision: r.rosterRevision || 0,
    count: participants.length + anonymous,
    mine: !!r.mine,
  }
}
function transaction(fn) {
  db.exec('BEGIN IMMEDIATE')
  try {
    fn()
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}
function find(id, visitor) {
  const row = sql(select + ' AND id=?').get(visitor, id)
  check(row, '活动已删除或不存在', 404)
  return event(row)
}
async function bodyOf(req, max = 16384) {
  check(
    req.headers['content-type']?.split(';')[0] === 'application/json',
    '请求格式错误',
    415,
  )
  let buf = [],
    n = 0
  for await (const part of req) {
    n += part.length
    check(n <= max, '内容太长', 413)
    buf.push(part)
  }
  let data
  try {
    data = JSON.parse(Buffer.concat(buf))
  } catch {}
  check(data && typeof data === 'object')
  return data
}
function replaceRoster(id, names) {
  sql(
    'INSERT INTO rosters VALUES (?,?,1) ON CONFLICT(event) DO UPDATE SET names=excluded.names,revision=revision+1',
  ).run(id, JSON.stringify(names))
}
function removePeople(e, body) {
  const removals = roster(body.removeNames ?? [])
  const unnamed = body.removeUnnamed ?? 0
  if (!removals.length && unnamed === 0) return
  check(
    body.peopleVersion === e.peopleVersion,
    '名单已变动，请刷新后重新核对参与人',
    409,
  )
  check(Number.isInteger(unnamed) && unnamed >= 0 && unnamed <= e.anonymous)
  const keys = new Set(removals.map(nameKey))
  const remove = sql('DELETE FROM votes WHERE event=? AND visitor=?')
  const rows = sql('SELECT name,visitor FROM vote_names WHERE event=?').all(
    e.id,
  )
  for (const row of rows)
    if (keys.has(nameKey(row.name))) remove.run(e.id, row.visitor)
  if (unnamed)
    sql(
      'DELETE FROM votes WHERE rowid IN (SELECT v.rowid FROM votes v LEFT JOIN vote_names n ON n.event=v.event AND n.visitor=v.visitor WHERE v.event=? AND n.name IS NULL ORDER BY v.rowid LIMIT ?)',
    ).run(e.id, unnamed)
  replaceRoster(
    e.id,
    e.roster.filter((n) => !keys.has(nameKey(n))),
  )
}
function checkDuplicate(item, ownId) {
  const other = sync.store.match(item, ownId)
  check(
    !other,
    '这个社区已有同名、同时间、同地点的活动，请查看已有活动或调整名称、时间或地点。',
    409,
  )
}
function update(e, body, method) {
  check(e.version === body.version, '活动已经被其他人更新，请刷新后重试', 409)
  const fresh = method === 'PUT' ? clean(body) : null
  check(
    !fresh || fresh.community === e.community || !e.syncBound,
    '已同步的活动不能直接更换社区，请在目标社区新建活动。',
    409,
  )
  db.exec('BEGIN IMMEDIATE')
  try {
    if (fresh) {
      checkDuplicate(fresh, e.id)
      removePeople(e, body)
    }
    if (fresh && JSON.stringify(fresh) === JSON.stringify(clean(e))) {
      db.exec('COMMIT')
      return
    }
    sql(
      'INSERT INTO history SELECT id,version,content,? FROM events WHERE id=?',
    ).run(Date.now(), e.id)
    if (fresh)
      sql(
        'UPDATE events SET day=?, content=?,version=version+1 WHERE id=?',
      ).run(fresh.day, JSON.stringify(fresh), e.id)
    else
      sql('UPDATE events SET deleted=1, version=version+1 WHERE id=?').run(e.id)
    if (fresh) sql('DELETE FROM covers WHERE event=?').run(e.id)
    db.exec('COMMIT')
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }
}
const engagement = engagementService({ db, sql, check, limit, publicName })
const migration = transfer({
  store: () => sync.store,
  sql,
  db,
  clean,
  check,
  publicName,
  roster,
  replaceRoster,
  engagement,
  imageType,
  validDay,
})
const sync = calendarSync({
  db,
  sql,
  clean,
  roster,
  publicName,
  transaction,
  replaceRoster,
  engagement,
  communities,
})
const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
}
http
  .createServer(async (req, res) => {
    const send = (
      data,
      type = 'application/json; charset=utf-8',
      status = 200,
    ) => {
      res.writeHead(status, {
        'Content-Type': type,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
        'Content-Security-Policy':
          "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'",
      })
      res.end(Buffer.isBuffer(data) ? data : JSON.stringify(data))
    }
    try {
      const u = new URL(req.url, 'http://localhost'),
        path = u.pathname.replace(
          /^\/api\/events\/([a-f0-9-]{36})(?=\/|$)/,
          (_, id) => '/api/events/' + sync.store.resolve(id),
        ),
        m = req.method
      if (!path.startsWith('/api/')) {
        const file = join(
          root,
          /^\/[a-z0-9-]+\/event\/[0-9a-f-]{36}\/?$/.test(path) ||
            /^\/[a-z0-9-]*\/?$/.test(path)
            ? 'index.html'
            : path,
        )
        check(
          (m === 'GET' || m === 'HEAD') &&
            file.startsWith(root) &&
            Object.hasOwn(types, extname(file)) &&
            existsSync(file),
          '页面不存在',
          404,
        )
        if (m === 'GET' && extname(file) === '.html') {
          const token = browserId(req) || randomBytes(32).toString('hex')
          res.setHeader(
            'Set-Cookie',
            cookieName +
              '=' +
              token +
              '; Path=/; Max-Age=31536000; HttpOnly; SameSite=Lax' +
              (secure ? '; Secure' : ''),
          )
        }
        return send(readFileSync(file), types[extname(file)])
      }
      const raw =
        env.TRUST_NGINX === '1'
          ? req.headers['x-real-ip']
          : req.socket.remoteAddress
      check(isIP(raw), '地址无效')
      const ip = createHmac('sha256', salt).update(raw).digest('hex')
      const visitor = registrationKey(browserId(req))
      if (path === '/api/v1/events') {
        res.setHeader('Access-Control-Allow-Origin', '*')
        res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS')
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type')
        res.setHeader('Allow', 'GET, OPTIONS')
        limit('feed:' + ip, 120)
        if (m === 'OPTIONS') return send(null, undefined, 204)
        check(m === 'GET', '订阅接口仅支持读取', 405)
        return send(publicFeed(sql, check, validDay, u.searchParams))
      }
      limit('all' + ip, 900)
      if (path === '/api/system/version' && m === 'GET')
        return send({ current: metadata.version })
      if (path === '/api/system/update') {
        check(m === 'GET' || m === 'POST', '只允许查看和确认更新', 405)
        let action = 'status',
          version
        if (m === 'POST') {
          check(
            req.headers.origin ===
              (secure ? 'https://' : 'http://') + req.headers.host,
            '请从本站操作',
            403,
          )
          limit('update:' + ip, 20)
          const request = await bodyOf(req, 512)
          action = request.action
          version = request.version
          check(
            (action === 'check' && Object.keys(request).length === 1) ||
              (action === 'install' &&
                typeof version === 'string' &&
                Object.keys(request).length === 2),
          )
        }
        const result = await updateRequest(action, version, metadata.version)
        return send(result, undefined, action === 'install' ? 202 : 200)
      }
      if (path === '/api/sync') return await sync.handle(req, res)
      if (path === '/api/sync/status' && m === 'GET') return send(sync.status())
      if (path === '/api/sync/locations' && m === 'GET')
        return send(
          sync.locations(
            u.searchParams.get('community'),
            u.searchParams.get('event'),
          ),
        )
      let body
      if (m !== 'GET') {
        check(
          !req.headers.origin ||
            req.headers.origin === 'https://' + req.headers.host ||
            (!env.TRUST_NGINX &&
              req.headers.origin === 'http://' + req.headers.host),
          '来源无效',
          403,
        )
        if (m === 'PUT' && /^\/api\/events\/[a-f0-9-]{36}\/vote$/.test(path)) {
          limit('votes:' + ip, 180)
          check(visitor, '请允许本站使用 Cookie，刷新页面后再报名。', 400)
          limit('votes:' + visitor, 20)
        } else if (
          /^\/api\/events\/[a-f0-9-]{36}\/(rating|comments)(?:\/[1-9]\d*)?$/.test(
            path,
          )
        ) {
          // Allow a room of attendees on one network to respond together.
          limit('feedback:' + ip, 180)
        } else limit('write' + ip, 40)
        if (path === '/api/transfer' && m === 'POST') {
          limit('transfer' + ip, 12)
          const request = await bodyOf(req, 32 * 1024 * 1024)
          if (request.action === 'export')
            return send(migration.download(request))
          check(['preview', 'import'].includes(request.action))
          return send(
            migration.upload(request.data, request.action === 'import'),
          )
        }
        body = await bodyOf(req)
      }
      if (path === '/api/trash' && m === 'GET')
        return send(sync.store.trash(u.searchParams.get('community') || ''))
      if (path === '/api/trash/restore' && m === 'POST') {
        check(typeof body.id === 'string' && Number.isInteger(body.version))
        check(
          sync.store.restore(body.id, body.version),
          '活动已恢复、已过期或已更新，请重新查看回收站。',
          409,
        )
        return send(find(body.id, visitor))
      }
      if (path === '/api/providers/test' && m === 'POST') {
        limit('image' + ip, 8)
        return send(await images.test(ip, body))
      }
      if (path.startsWith('/api/sync/')) {
        const action = path.slice('/api/sync/'.length)
        if (!secure)
          return send(
            { error: '请部署到独立的 HTTPS 域名后连接其他站点。' },
            undefined,
            400,
          )
        if (['connect', 'inspect', 'handshake'].includes(action))
          limit('pair:' + ip, 30)
        if (
          ['inspect', 'connect', 'approve', 'remove', 'scope'].includes(action)
        )
          check(
            m === 'POST' &&
              req.headers.origin === 'https://' + req.headers.host,
            '请从本站打开数据管理。',
            403,
          )
        const auth = req.headers.authorization || ''
        try {
          return send(
            await sync.route({
              action,
              method: m,
              origin: 'https://' + req.headers.host,
              query: Object.fromEntries(u.searchParams),
              body,
              token: auth.startsWith('Bearer ') ? auth.slice(7) : undefined,
            }),
          )
        } catch (err) {
          if (err.status >= 300 && err.status < 400)
            return send({ error: '请使用对方日历的最终网址。' }, undefined, 502)
          throw err
        }
      }
      if (
        ['/api/analyze', '/api/analysis-providers/test'].includes(path) &&
        m === 'POST'
      ) {
        limit('analysis:' + ip, 20)
        if (visitor) limit('analysis:' + visitor, 6)
        return send(
          await (path === '/api/analyze'
            ? analysis.analyze(body)
            : analysis.test(body)),
        )
      }
      const providerPath = path.match(
        /^\/api\/(analysis-)?providers(?:\/([0-9a-f-]{36}))?$/,
      )
      if (providerPath) {
        if (m !== 'GET') limit('providers' + ip, 10)
        const service = providerPath[1] ? analysis : images
        if (
          m === 'GET' &&
          !providerPath[2] &&
          u.searchParams.get('models') === '1'
        )
          return send(service.catalog())
        const manage = service.providers
        return send(manage(providerPath[2], m, body))
      }
      if (path === '/api/communities' && m === 'POST') {
        limit('community' + ip, 3, 3600000)
        const name = body.name?.trim(),
          slug = body.slug
        check(
          name &&
            name.length <= 20 &&
            typeof slug === 'string' &&
            /^[a-z][a-z0-9-]{1,29}$/.test(slug) &&
            !['assets', 'api'].includes(slug),
          '请输入有效的社区名和网址',
        )
        check(
          !sql('SELECT 1 FROM communities WHERE name=? OR slug=?').get(
            name,
            slug,
          ),
          '名称或网址已存在',
        )
        sql('INSERT INTO communities VALUES(?,?)').run(slug, name)
        return send({ name, slug })
      }
      if (path === '/api/ranking' && m === 'GET') {
        return send({
          ...ranking(sql, check, u.searchParams),
          tags: eventTags(u.searchParams.get('community') || ''),
          communities: communities(),
          ready: images.ready(),
        })
      }
      const interaction = path.match(
        /^\/api\/events\/([a-f0-9-]{36})\/(feedback|links|rating|comments)(?:\/([1-9]\d*))?$/,
      )
      if (interaction) {
        const [, event, resource, entry] = interaction
        return send(
          engagement.handle({
            event,
            resource,
            id: entry ? Number(entry) : undefined,
            method: m,
            visitor,
            body,
            cursor: u.searchParams.get('before'),
          }),
        )
      }
      const route = path.match(
        /^\/api\/events(?:\/([a-f0-9-]{36})(?:\/(vote|cover|roster))?)?$/,
      )
      check(route, '路径不存在', 404)
      const [, id, action] = route
      if (m === 'GET') {
        if (id) {
          const item = find(id, visitor)
          if (action === 'cover') {
            const row = sql(
              "SELECT image FROM covers WHERE event=? AND source='import'",
            ).get(id)
            check(row, '无配图', 404)
            const img = Buffer.from(row.image)
            return send(img, imageType(img))
          }
          return send({
            ...item,
            importedCover: !!sql(
              "SELECT 1 FROM covers WHERE event=? AND source='import'",
            ).get(id),
          })
        }
        const from = u.searchParams.get('from'),
          to = u.searchParams.get('to')
        check(
          validDay(from) &&
            validDay(to) &&
            to >= from &&
            Date.parse(to) - Date.parse(from) <= 45 * 86400000,
        )
        const community = u.searchParams.get('community') || ''
        const events = sql(
          select +
            " AND day BETWEEN ? AND ? AND (?='' OR json_extract(e.content,'$.community')=?) ORDER BY day,json_extract(content,'$.start'),e.rowid",
        )
          .all(visitor, from, to, community, community)
          .map(event)
        return send({
          events,
          tags: eventTags(community),
          ready: images.ready(),
          communities: communities(),
        })
      }
      if (!id && m === 'POST') {
        limit('new' + ip, 12)
        const item = clean(body),
          key = randomUUID()
        checkDuplicate(item)
        const names = roster(body.roster ?? [])
        transaction(() => {
          sql(
            'INSERT INTO events(id,day,version,content) VALUES (?,?,1,?)',
          ).run(key, item.day, JSON.stringify(item))
          engagement.initialLinks(key, body.links)
          if (names.length)
            sql('INSERT INTO rosters VALUES (?,?,1)').run(
              key,
              JSON.stringify(names),
            )
        })
        return send(find(key, visitor))
      }
      const e = find(id, visitor)
      if (action === 'vote' && m === 'PUT') {
        check(typeof body.mine === 'boolean')
        if (body.mine) {
          check(eventPhase(e) !== 'ended', '活动已结束，无法报名', 409)
          const name = publicName(body.name)
          transaction(() => {
            sql('INSERT OR IGNORE INTO votes VALUES (?,?)').run(id, visitor)
            sql('INSERT OR IGNORE INTO vote_names VALUES (?,?,?)').run(
              id,
              visitor,
              name,
            )
          })
        } else
          sql('DELETE FROM votes WHERE event=? AND visitor=?').run(id, visitor)
      } else if (action === 'roster' && m === 'PUT') {
        check(
          body.revision === e.rosterRevision,
          '接龙名单已更新，请刷新页面再导入',
          409,
        )
        const names = roster(body.names)
        replaceRoster(id, names)
      } else if (action === 'cover' && m === 'POST') {
        limit('image' + ip, 8)
        const img = await cover(e, ip, body)
        return send(img, imageType(img))
      } else if (!action && (m === 'PUT' || m === 'DELETE')) {
        if (m === 'DELETE') limit('delete' + ip, 6)
        update(e, body, m)
        if (m === 'DELETE') return send({ ok: true })
      } else check(false, '请求无效', 405)
      send(find(id, visitor))
    } catch (err) {
      if (!err.status) console.error('request error', err.code || err.name)
      send(
        { error: err.status ? err.message : '服务暂时不可用' },
        undefined,
        err.status || 500,
      )
    }
  })
  .on('error', (error) => {
    if (error.code !== 'EADDRINUSE') throw error
    console.error(
      '端口 ' +
        error.port +
        ' 已被占用，请关闭已运行的实例或设置其他 PORT。详见 README。',
    )
    process.exit(1)
  })
  .listen(Number(env.PORT || 3487), '127.0.0.1', function () {
    console.log(
      '活动日历已启动，本机访问 http://127.0.0.1:' + this.address().port + '/',
    )
  })
