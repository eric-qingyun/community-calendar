import { randomUUID, randomBytes } from 'node:crypto'
import { syncOrigin, publicRequest } from './sync-public.mjs'

const protocol = 'community-calendar/pair-2'
const slug = (x) =>
  typeof x === 'string' &&
  /^[a-z][a-z0-9-]{1,29}$/.test(x) &&
  !['assets', 'api'].includes(x)
const key = () => randomBytes(32).toString('hex')
function check(ok, message = '请检查同步设置', status = 400) {
  if (!ok) throw Object.assign(Error(message), { status })
}
export function scopeOf(value) {
  check(
    value === '*' ||
      (Array.isArray(value) &&
        value.length > 0 &&
        value.length <= 150 &&
        value.every(slug)),
    '请选择全部社区或至少一个指定社区',
  )
  return value === '*' ? value : [...new Set(value)].sort()
}
function publicCommunities(rows) {
  check(Array.isArray(rows) && rows.length <= 5000, '未找到可连接的活动日历')
  return rows.map(({ slug: id, name }) => {
    check(
      slug(id) && typeof name === 'string' && name.trim() && name.length <= 20,
    )
    return { slug: id, name }
  })
}

// A sends a single-use random challenge to B. B must fetch the pairing
// credential from A over verified HTTPS. A visitor never handles either key.
export function webPairs({
  sql,
  db,
  communities,
  request = publicRequest,
  changed = () => {},
  managed = () => false,
}) {
  db.exec(`CREATE TABLE IF NOT EXISTS sync_peers(
    id TEXT PRIMARY KEY, url TEXT UNIQUE, token TEXT UNIQUE, state TEXT, scope TEXT, revision TEXT, created INTEGER
  )`)
  sql("INSERT OR IGNORE INTO config VALUES ('sync_site',?)").run(randomUUID())
  const site = sql("SELECT value FROM config WHERE key='sync_site'").get().value
  const invites = new Map()
  const rows = () => sql('SELECT * FROM sync_peers ORDER BY rowid').all()
  const find = (id) => sql('SELECT * FROM sync_peers WHERE id=?').get(id)
  const available = (url) => {
    check(
      !managed(url) && !sql('SELECT 1 FROM sync_peers WHERE url=?').get(url),
      '已连接或已收到对方的申请，请刷新列表查看。',
      409,
    )
    check(rows().length < 30, '连接较多，请先清理不用的连接。')
  }
  function add(url, state, token, scope, revision) {
    available(url)
    const id = randomUUID()
    sql('INSERT INTO sync_peers VALUES(?,?,?,?,?,?,?)').run(
      id,
      url,
      token,
      state,
      JSON.stringify(scope),
      revision,
      Date.now(),
    )
    changed()
    return id
  }
  function setScope(id, scope, revision) {
    sql('UPDATE sync_peers SET scope=?,revision=? WHERE id=?').run(
      JSON.stringify(scopeOf(scope)),
      revision,
      id,
    )
    changed()
  }
  function adopt(peer, settings, accept) {
    const row = find(peer.id)
    if (!row || row.state === 'incoming') return false
    check(
      typeof settings?.revision === 'string' &&
        /^\d{13}:[0-9a-f-]{36}$/.test(settings.revision),
    )
    check(Number(settings.revision.slice(0, 13)) < Date.now() + 86400000)
    scopeOf(settings.scope)
    accept()
    if (row.state === 'pending') {
      sql("UPDATE sync_peers SET state='active' WHERE id=?").run(row.id)
    }
    if (settings.revision <= row.revision) return false
    setScope(row.id, settings.scope, settings.revision)
    return true
  }
  function target(raw, origin) {
    const url = syncOrigin(raw)
    check(url !== syncOrigin(origin), '请填写另一台服务器上的日历网址。')
    return url
  }
  async function inspect(raw, origin) {
    const url = target(raw, origin)
    const info = await request(url, 'info')
    check(
      info?.protocol === protocol,
      '对方还没有开启双向同步，请先更新日历版本。',
    )
    check(info.site !== site, '请填写另一台服务器上的日历网址。')
    const list = publicCommunities(info.communities)
    const suggested = new URL(raw).pathname.split('/')[1]
    check(
      !suggested || list.some((c) => c.slug === suggested),
      '对方没有这个社区，请检查网址后缀。',
    )
    return { url, communities: list, suggested }
  }
  function peers() {
    return rows()
      .filter((r) => r.state !== 'incoming')
      .map((r) => ({
        id: r.id,
        url: r.url,
        confirmed:r.state==='active',
        token: r.token,
        communities: JSON.parse(r.scope),
        revision: r.revision,
      }))
  }
  function status() {
    return rows().map((r) => ({
      id: r.id,
      url: r.url,
      scope: JSON.parse(r.scope),
      state: r.state === 'active' ? 'waiting' : r.state,
      managed: false,
    }))
  }
  async function route({
    origin,
    action,
    method = 'GET',
    query = {},
    token,
    body = {},
  }) {
    if (action === 'status' && method === 'GET') return status()
    if (action === 'info' && method === 'GET')
      return { protocol, site, communities: publicCommunities(communities()) }
    if (action === 'handshake' && method === 'GET') {
      const invite = invites.get(token)
      check(invite && invite.url === query.to, '连接请求无效或已过期。', 403)
      invites.delete(token)
      return {
        protocol,
        site,
        token: invite.token,
        scope: invite.scope,
        revision: invite.revision,
      }
    }
    check(method === 'POST', '请求方式不支持', 405)
    if (action === 'inspect') return inspect(body.url, origin)
    if (action === 'connect') {
      const { url } = await inspect(body.url, origin)
      available(url)
      const scope = scopeOf(body.scope),
        revision = Date.now() + ':' + site
      const challenge = key(),
        secret = key()
      invites.set(challenge, { url, token: secret, scope, revision })
      try {
        const reply = await request(url, 'handshake', {
          token: challenge,
          body: { from: syncOrigin(origin) },
        })
        check(
          reply?.ok && !invites.has(challenge),
          '双向验证没有完成，请检查两个域名能否互访。',
        )
        add(url, 'pending', secret, scope, revision)
      } finally {
        invites.delete(challenge)
      }
      return { ok: true }
    }
    if (action === 'handshake' && body.disconnect === true) {
      check(
        typeof token === 'string' && /^[0-9a-f]{64}$/.test(token),
        '无效连接请求',
        403,
      )
      if (sql('DELETE FROM sync_peers WHERE token=?').run(token).changes)
        changed()
      return { ok: true }
    }
    if (action === 'handshake') {
      check(
        typeof token === 'string' && /^[0-9a-f]{64}$/.test(token),
        '无效连接请求',
        403,
      )
      const url = target(body.from, origin)
      available(url)
      const invite = await request(url, 'handshake', {
        query: { to: syncOrigin(origin) },
        token,
      })
      check(
        invite?.protocol === protocol &&
          invite.site !== site &&
          typeof invite.token === 'string' &&
          /^[a-f0-9]{64}$/.test(invite.token) &&
          typeof invite.revision === 'string' &&
          /^\d{13}:[0-9a-f-]{36}$/.test(invite.revision),
        '无法验证对方的连接请求。',
      )
      add(url, 'incoming', invite.token, scopeOf(invite.scope), invite.revision)
      return { ok: true }
    }
    const row = typeof body.id === 'string' && find(body.id)
    check(row, '找不到连接，请刷新列表。', 404)
    if (action === 'approve') {
      check(row.state === 'incoming', '该申请已经处理过了。', 409)
      sql("UPDATE sync_peers SET state='active' WHERE id=?").run(row.id)
    } else if (action === 'remove') {
      sql('DELETE FROM sync_peers WHERE id=?').run(row.id)
      changed()
      // Revocation is immediate here even if the other calendar is offline.
      await request(row.url, 'handshake', {
        token: row.token,
        body: { disconnect: true },
      }).catch(() => {})
      return { ok: true }
    } else if (action === 'scope') {
      check(row.state === 'active', '双方确认后才可以修改范围。')
      setScope(
        row.id,
        body.scope,
        Math.max(Date.now(), Number(row.revision.split(':')[0]) + 1) +
          ':' +
          site,
      )
      return { ok: true }
    } else check(false, '未找到同步操作', 404)
    changed()
    return { ok: true }
  }
  return {
    route,
    peers,
    status,
    adopt,
    awaiting: (token) =>
      !!(
        token &&
        sql("SELECT 1 FROM sync_peers WHERE state='incoming' AND token=?").get(
          token,
        )
      ),
  }
}
