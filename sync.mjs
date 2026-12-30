import { randomUUID, createHash } from 'node:crypto'
import { webPairs, scopeOf } from './sync-pair.mjs'
import { publicRequest, SyncError } from './sync-public.mjs'
import { startSync } from './sync-transport.mjs'
import { syncStore } from './sync-store.mjs'

const protocol = 'community-calendar/sync-2'
const slugOK = (s) =>
  typeof s === 'string' &&
  /^[a-z][a-z0-9-]{1,29}$/.test(s) &&
  !['api', 'assets'].includes(s)
const allows = (scope, slug) => scope === '*' || scope.includes(slug)
function expect(ok) {
  if (!ok) throw Error('Invalid sync page')
}

export function calendarSync(options) {
  const { sql, transaction, db } = options
  const boot = randomUUID()
  const request = options.request ?? publicRequest
  const managed = new Map()
  const web = new Map()
  const fresh = () => ({
    state: 'waiting',
    last: null,
    scope: null,
    after: 0,
    epoch: '',
    conflicts: [],
    ack: -1,
    rejected: false,
    matched: new Set(),
    copies: new Set(),
    registrations: new Set(),
  })
  const digest = (s) => createHash('sha256').update(s).digest('hex')
  const progress = new Map()
  const store = syncStore({ ...options, enabled })
  function enabled(slug) {
    for (const peer of progress.keys())
      if (peer.confirmed !== false && allows(peer.communities, slug))
        return true
    return false
  }
  // A stopped pairing can be resumed later. An already replicated activity
  // must never silently cross a different community's sharing boundary.
  function bound(id, slug) {
    return enabled(slug) || !!tracked?.get(id)
  }
  let tracked
  function onConfig(peers) {
    for (const peer of peers) {
      const id = 'file-' + digest(peer.url).slice(0, 20)
      const limit = peer.communities
      const saved = sql('SELECT value FROM config WHERE key=?').get(id)
      if (saved) peer.communities = restrict(limit, JSON.parse(saved.value))
      managed.set(id, { peer, limit })
      progress.set(peer, fresh())
    }
  }
  function restrict(limit, scope) {
    return limit === '*'
      ? scope
      : scope === '*'
        ? limit
        : limit.filter((x) => scope.includes(x))
  }
  function confirm(peer) {
    if (peer.confirmed !== false) return
    peer.confirmed = true
    db.exec('INSERT OR IGNORE INTO sync_dirty SELECT id,0 FROM events')
  }
  function serve(peer, q) {
    if (q.protocol !== protocol)
      throw Object.assign(Error('请升级同步协议'), { status: 426 })
    confirm(peer)
    const requested = q.scope === '*' ? '*' : q.scope?.split(',')
    expect(requested === '*' || requested?.every(slugOK))
    const local = peer.communities
    const scope = restrict(local, requested)
    const epoch = digest(boot + JSON.stringify(scope))
    const after = q.epoch === epoch ? Number(q.after) : 0
    expect(Number.isSafeInteger(after) && after >= 0)
    const cursor = progress.get(peer)
    if (
      cursor &&
      (!cursor.scope || JSON.stringify(scope) === JSON.stringify(cursor.scope))
    ) {
      cursor.ack = q.epoch === epoch ? after : -1
      cursor.rejected = q.epoch === epoch && q.rejected === '1'
    }
    store.flush()
    const communities = sql('SELECT slug,name FROM communities')
      .all()
      .filter((x) => allows(scope, x.slug))
    const rows = sql(`SELECT * FROM sync_events WHERE seq>? AND
        (?=1 OR community IN (SELECT value FROM json_each(?)))
        ORDER BY seq LIMIT 51`).all(
      after,
      Number(scope === '*'),
      JSON.stringify(scope),
    )
    const page = {
      protocol,
      epoch,
      scope,
      communities,
      events: [],
      skipped: [],
      next: after,
      more: false,
    }
    let size = 0
    for (const row of rows) {
      let data
      try {
        if (store.gaps.has(row.id)) throw Error()
        data = store.snapshot(row)
        data.hasLocalSignups = !!sql(
          "SELECT 1 FROM votes WHERE event=? AND visitor LIKE 'browser:%' LIMIT 1",
        ).get(row.id)
      } catch {
        page.skipped.push({
          community: row.community,
          id: row.id,
          reason: 'invalid',
        })
        page.next = row.seq
        continue
      }
      const bytes = Buffer.byteLength(JSON.stringify(data))
      if (bytes > 12 * 1024 * 1024) {
        page.skipped.push({ community: row.community, id: row.id })
        page.next = row.seq
        continue
      }
      if (
        page.events.length &&
        (size + bytes > 8 * 1024 * 1024 || page.events.length === 50)
      ) {
        page.more = true
        break
      }
      page.events.push(data)
      size += bytes
      page.next = row.seq
    }
    return page
  }

  function receive(peer, page, cursor) {
    const { scope, communities, events, next, more } = page
    expect(
      page.protocol === protocol &&
        typeof page.epoch === 'string' &&
        page.epoch &&
        typeof more === 'boolean' &&
        Number.isSafeInteger(next) &&
        next >= 0 &&
        Array.isArray(events) &&
        events.length <= 50 &&
        Array.isArray(communities),
    )
    const prev = page.epoch === cursor.epoch ? cursor.after : 0
    const skipped = page.skipped ?? []
    expect(Array.isArray(skipped) && skipped.length <= 51)
    expect(
      events.length || skipped.length ? next > prev : !more && next === prev,
    )
    expect(
      scope === '*'
        ? peer.communities === '*'
        : Array.isArray(scope) &&
            scope.every((s) => slugOK(s) && allows(peer.communities, s)),
    )
    const valid = new Set(),
      received = new Set()
    const observed = new Map(),
      registrations = new Set()
    const conflicts = new Set(
      page.epoch === cursor.epoch ? cursor.conflicts : [],
    )
    // Capture local edits made while the GET was in flight before comparing.
    store.flush()
    transaction(() => {
      for (const { slug, name } of communities) {
        expect(
          slugOK(slug) &&
            allows(scope, slug) &&
            typeof name === 'string' &&
            name.trim() === name &&
            name.length &&
            name.length <= 20 &&
            !received.has(slug),
        )
        received.add(slug)
        const old = sql('SELECT * FROM communities WHERE slug=? OR name=?').get(
          slug,
          name,
        )
        if (old && (old.slug !== slug || old.name !== name)) {
          conflicts.add(
            '/' +
              slug +
              '（本站 ' +
              old.name +
              ' /' +
              old.slug +
              '，对方 ' +
              name +
              '）',
          )
          continue
        }
        if (!old) sql('INSERT INTO communities VALUES(?,?)').run(slug, name)
        valid.add(slug)
      }
      for (const { community, id, reason } of skipped) {
        expect(
          received.has(community) &&
            typeof id === 'string' &&
            /^[a-f0-9-]{36}$/.test(id),
        )
        conflicts.add(
          '/' +
            community +
            ' 活动 ' +
            id +
            (reason === 'invalid'
              ? ' 对方记录不完整，请核对备份。'
              : ' 数据超过 12 MiB，请精简活动资料。'),
        )
        observed.set(id, false)
      }
      for (const event of events) {
        const community = event?.community
        if (!received.has(community)) {
          conflicts.add('活动缺少有效社区，请核对对方数据。')
          continue
        }
        if (!valid.has(community)) continue
        const label = '/' + community + ' 活动 ' + String(event.id).slice(0, 36)
        for (const msg of conflicts)
          if (msg.startsWith(label + ' ')) conflicts.delete(msg)
        try {
          const id = store.isolate(() => store.merge(event))
          if (!id) {
            conflicts.add(
              label + ' 编号、来源或本地记录冲突，请核对迁移包和备份。',
            )
            observed.set(store.resolve(event.id), false)
            continue
          }
          if (event.hasLocalSignups === true) registrations.add(id)
          observed.set(
            id,
            !event.life?.deletedAt &&
              event.items.find((p) => p.kind === 'event').value !== null,
          )
        } catch {
          conflicts.add(
            label + ' 格式异常，已跳过。请在来源站检查时间、名单和资料链接。',
          )
          if (typeof event.id === 'string')
            observed.set(store.resolve(event.id), false)
        }
      }
    })
    // Only committed records actually returned by this direct peer count.
    // A new epoch requires a fresh scan, including after a restart or scope change.
    if (page.epoch !== cursor.epoch) {
      cursor.copies.clear()
      cursor.registrations.clear()
    }
    for (const [id, present] of observed) {
      if (present && registrations.has(id)) cursor.registrations.add(id)
      else cursor.registrations.delete(id)
      if (present) cursor.copies.add(id)
      else cursor.copies.delete(id)
    }
    Object.assign(cursor, {
      state: more ? 'catchingUp' : cursor.state,
      after: next,
      epoch: page.epoch,
      scope,
      conflicts: [...conflicts],
      matched: valid,
    })
  }
  async function pull(peer, request) {
    const cursor = progress.get(peer)
    try {
      for (let i = 0; i < 20; i++) {
        const sent = cursor.epoch + ':' + cursor.after
        const page = await request({
          protocol,
          rejected: cursor.conflicts.length ? '1' : '0',
          after: cursor.after,
          epoch: cursor.epoch,
          scope: peer.communities === '*' ? '*' : peer.communities.join(','),
        })
        // A visitor may have disconnected or changed scope during this GET.
        if (progress.get(peer) !== cursor) return
        if (page.protocol !== protocol)
          throw Object.assign(Error('同步版本不兼容'), { status: 426 })
        if (peer.revision) {
          if (
            pairs.adopt(peer, page.settings, () => {
              confirm(peer)
              receive(peer, page, cursor)
            })
          )
            return
        } else receive(peer, page, cursor)
        // The next request acknowledges only a committed page, never a sent response.
        if (!page.more && sent !== cursor.epoch + ':' + cursor.after) continue
        if (!page.more) {
          cursor.problem = ''
          cursor.state = cursor.conflicts.length
            ? 'conflict'
            : cursor.scope.length === 0
              ? 'empty'
              : 'ok'
          cursor.last = Date.now()
          return
        }
      }
      cursor.state = 'catchingUp'
    } catch (error) {
      cursor.problem =
        error.status === 426
          ? '同步版本不同，请将两站升级到同一版本。'
          : error.status === 425
            ? '等待对方确认连接。'
            : error instanceof SyncError && error.status === 502
              ? error.message
              : error.status
                ? '对方返回 HTTP ' +
                  Number(error.status) +
                  '，请检查域名、服务和配对状态。'
                : '连接超时、网络不可达或响应格式不正确，请核对对方 HTTPS 服务。'
      cursor.state =
        error.code === 'SYNC_GAP'
          ? 'incomplete'
          : [401, 403].includes(error.status)
            ? 'auth'
            : 'retry'
      throw error
    }
  }
  const pairs = webPairs({
    ...options,
    request,
    changed: refresh,
    managed: (url) => [...managed.values()].some((x) => x.peer.url === url),
  })
  const handle = startSync({ onConfig, serve, pull })
  tracked = sql('SELECT 1 FROM sync_events WHERE id=?')
  // A deletion may reach this site before its initial copy. Do not let a
  // later ZIP import restore that id as an unrelated local record.
  db.exec(`CREATE TEMP TRIGGER prevent_resurrection BEFORE INSERT ON events
      WHEN EXISTS (SELECT 1 FROM sync_parts WHERE event=NEW.id AND kind='event' AND data IS NULL)
      BEGIN SELECT RAISE(ABORT,'Deleted synced event'); END;`)

  // A website connection survives IP address changes. Resolve the hostname
  // again on each HTTPS request, keeping the credential only in SQLite.
  function refresh() {
    const list = pairs.peers()
    for (const [id, old] of web) {
      if (!list.some((p) => p.id === id && p.revision === old.revision)) {
        web.delete(id)
        progress.delete(old)
      }
    }
    for (const peer of list) {
      if (web.has(peer.id)) continue
      web.set(peer.id, peer)
      progress.set(peer, fresh())
      queueMicrotask(() => poll(peer))
      // Complete the first round even when the two initial GETs crossed.
      setTimeout(() => {
        if (progress.has(peer) && peer.confirmed) poll(peer)
      }, 300).unref()
    }
    // Newly selected communities can already have data on either side.
    db.exec('INSERT OR IGNORE INTO sync_dirty SELECT id,0 FROM events')
  }
  async function poll(peer) {
    const cursor = progress.get(peer)
    if (!cursor || cursor.busy) return
    cursor.busy = true
    try {
      await pull(peer, (query) =>
        request(peer.url, 'feed', { query, token: peer.token }),
      )
    } catch {
      // pull sets the status for the UI. Keep the local site available.
    } finally {
      cursor.busy = false
    }
  }
  function checked(cursor, scope, event = null) {
    const gaps = [...store.gaps.values()].filter(
      (x) => allows(scope, x.community) && (!event || event === x.id),
    )
    if (gaps.length) return 'incomplete'
    if (cursor.state !== 'ok') return cursor.state
    if (cursor.rejected) return 'conflict'
    const pending = sql(
      `SELECT 1 FROM sync_events WHERE seq>? AND (?=1 OR community IN (SELECT value FROM json_each(?))) AND (? IS NULL OR id=?) LIMIT 1`,
    ).get(
      cursor.ack,
      Number(scope === '*'),
      JSON.stringify(scope),
      event,
      event,
    )
    if (
      cursor.ack < 0 ||
      pending ||
      (!event &&
        sql('SELECT slug FROM communities')
          .all()
          .some(({ slug }) => allows(scope, slug) && !cursor.matched.has(slug)))
    )
      return 'confirming'
    return 'ok'
  }
  function report(row, peer) {
    const cursor = progress.get(peer)
    if (!cursor) return row
    const { last, state, scope, conflicts } = cursor
    const pending = row.state === 'pending' && state !== 'auth'
    return {
      ...row,
      last,
      state: pending ? 'pending' : checked(cursor, scope ?? peer.communities),
      effective: scope,
      conflicts: [
        ...conflicts,
        ...(cursor.problem ? [cursor.problem] : []),
        ...(cursor.rejected
          ? ['对方有未接收的记录，请查看对方的同步详情。']
          : []),
        ...[...store.gaps.values()]
          .filter((x) => allows(scope ?? peer.communities, x.community))
          .map(
            (x) =>
              '/' +
              x.community +
              ' 活动 ' +
              x.id +
              (x.reason === 'missing'
                ? ' 记录缺失，请从备份核对恢复。'
                : ' 格式异常，请检查活动内容。'),
          ),
      ],
    }
  }
  function status() {
    store.flush()
    const result = pairs.status().map((r) => report(r, web.get(r.id)))
    for (const [id, { peer }] of managed) {
      result.push(
        report(
          { id, url: peer.url, scope: peer.communities, managed: true },
          peer,
        ),
      )
    }
    return result
  }
  const visible = sql(`SELECT 1 FROM events WHERE id=? AND deleted=0
      AND json_extract(content,'$.community')=?`)
  function locations(slug, event) {
    if (!slugOK(slug) || (event !== null && !visible.get(event, slug)))
      throw Object.assign(Error('找不到社区或活动'), { status: 404 })
    store.flush()
    const active = new Set(
      pairs
        .status()
        .filter((r) => r.state === 'waiting')
        .map((r) => r.id),
    )
    const result = []
    for (const [id, peer] of [
      ...web,
      ...Array.from(managed, ([id, entry]) => [id, entry.peer]),
    ]) {
      if (!managed.has(id) && !active.has(id)) continue
      const cursor = progress.get(peer)
      if (
        !cursor ||
        !allows(peer.communities, slug) ||
        (cursor.scope !== null && !allows(cursor.scope, slug))
      )
        continue
      const { last, matched, copies } = cursor
      const state = checked(cursor, [slug], event)
      const verified =
        (state === 'ok' || state === 'conflict') &&
        matched.has(slug) &&
        (event === null || copies.has(event))
      result.push({
        url: peer.url,
        verified,
        last,
        state,
        ...(verified && event && cursor.registrations.has(event)
          ? { registrations: true }
          : {}),
      })
    }
    return result
  }
  async function route(message) {
    const { action, method, body, token, query } = message
    if (action === 'status' && method === 'GET') return status()
    if (action === 'feed' && method === 'GET') {
      const peer = [...web.values()].find((p) => p.token === token)
      if (!peer)
        throw Object.assign(Error('连接尚未确认或已断开'), {
          status: pairs.awaiting(token) ? 425 : 401,
        })
      const page = serve(peer, query)
      // The first authenticated request from the accepting site completes
      // both sides of the pairing without waiting for the next interval.
      if (
        pairs.status().some((r) => r.id === peer.id && r.state === 'pending')
      ) {
        queueMicrotask(() => poll(peer))
        setTimeout(() => poll(peer), 300).unref()
      }
      return {
        ...page,
        settings: { scope: peer.communities, revision: peer.revision },
      }
    }
    if (action === 'scope' && method === 'POST' && managed.has(body.id)) {
      const { peer, limit } = managed.get(body.id)
      const scope = restrict(limit, scopeOf(body.scope))
      if (!scope.length)
        throw Object.assign(Error('所选范围不在服务器允许的社区内'), {
          status: 400,
        })
      sql('INSERT OR REPLACE INTO config VALUES(?,?)').run(
        body.id,
        JSON.stringify(scope),
      )
      peer.communities = scope
      progress.set(peer, fresh())
      refresh()
      return { ok: true }
    }
    return pairs.route(message)
  }
  store.expire()
  refresh()
  const timer = setInterval(() => {
    store.expire()
    for (const p of web.values()) poll(p)
  }, 60000).unref()
  return {
    handle,
    bound,
    store,
    route,
    status,
    locations,
    stop() {
      clearInterval(timer)
      handle.stop?.()
    },
    pollAll() {
      return Promise.all([...web.values()].map(poll))
    },
  }
}
