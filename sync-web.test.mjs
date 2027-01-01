import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { request } from 'node:http'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'

// Injected only into the two temporary processes. All DNS and outbound HTTPS
// calls are simulated. The real HTTP handlers run on separate loopback ports.
const preload = `
import dns from 'node:dns/promises'
import https from 'node:https'
import http from 'node:http'
const ports = JSON.parse(process.env.TEST_PORTS)
dns.lookup = async host => {
  if (!Object.hasOwn(ports, host)) throw Error('Unexpected hostname')
  return [{address:'93.184.216.34', family:4}]
}
https.request = (url, options, callback) => {
  if (url.protocol !== 'https:' || !Object.hasOwn(ports, url.hostname)) throw Error('Unexpected URL')
  return http.request({
    hostname:'127.0.0.1', port:ports[url.hostname], path:url.pathname + url.search,
    method:options.method, signal:options.signal,
    headers:{...options.headers, host:url.hostname, 'x-real-ip':'192.0.2.1'}
  }, callback)
}
// Hold periodic polling until the first exchange has completed. Approval
// must trigger both directions without waiting for the first minute tick.
let ticking = false
process.on('message', message => {
  if (message === 'tick') ticking = true
  if (message?.remap) Object.assign(ports, message.remap)
})
const regular = globalThis.setInterval
globalThis.setInterval = (fn, ms, ...args) => ms === 60000
  ? regular(() => { if (ticking) fn(...args) }, 125)
  : regular(fn, ms, ...args)
`

async function port() {
  const socket = createServer().listen(0, '127.0.0.1')
  await once(socket, 'listening')
  const number = socket.address().port
  await new Promise((resolve) => socket.close(resolve))
  return number
}
async function eventually(check) {
  const deadline = Date.now() + 5000
  for (;;) {
    try {
      return await check()
    } catch (error) {
      if (Date.now() >= deadline) throw error
      await delay(50)
    }
  }
}

function site(t, host, ports, backup) {
  const dir = mkdtempSync(join(tmpdir(), 'calendar-websync-'))
  const origin = 'https://' + host
  if (backup) copyFileSync(backup, join(dir, 'events.db'))
  const child = spawn(
    process.execPath,
    [
      '--import',
      'data:text/javascript;base64,' + Buffer.from(preload).toString('base64'),
      'server.mjs',
    ],
    {
      cwd: new URL('.', import.meta.url),
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
      env: {
        PORT: ports[host],
        DATA_DIR: dir,
        TRUST_NGINX: '1',
        TEST_PORTS: JSON.stringify(ports),
      },
    },
  )
  async function stop() {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit')
      child.kill()
      await exited
    }
  }
  t.after(async () => {
    await stop()
    rmSync(dir, { recursive: true, force: true })
  })
  async function call(
    path,
    body,
    method = body ? 'POST' : 'GET',
    expected = 200,
  ) {
    const payload = JSON.stringify(body)
    const req = request({
      hostname: '127.0.0.1',
      port: ports[host],
      path: '/api/' + path,
      method,
      signal: AbortSignal.timeout(2000),
      headers: {
        host,
        cookie: '__Host-calendar-id=' + 'c'.repeat(64),
        origin,
        'x-real-ip': '192.0.2.2',
        'content-length': Buffer.byteLength(payload ?? ''),
        'content-type': 'application/json',
      },
    })
    req.end(payload)
    const [res] = await once(req, 'response')
    let text = ''
    for await (const chunk of res.setEncoding('utf8')) text += chunk
    assert.equal(res.statusCode, expected, path + ': ' + text)
    if (path === 'sync/status')
      assert.doesNotMatch(text, /token|secret|[a-f\d]{64}/i)
    return JSON.parse(text)
  }
  const status = async () => (await call('sync/status'))[0]
  const list = () => call('events?from=2098-01-01&to=2098-01-31')
  const add = (community, title) =>
    call('events', {
      community,
      title,
      day: '2098-01-01',
      start: '13:00',
      end: '14:00',
      tags: [],
      description: '测试活动',
    })
  const titles = async () => (await list()).events.map((e) => e.title).sort()
  return {
    origin,
    port: ports[host],
    call,
    status,
    list,
    titles,
    add,
    async crash() {
      const ended = once(child, 'exit')
      child.kill('SIGKILL')
      await ended
    },
    tick: () => child.send('tick'),
    changeAddress: (remap) => child.send({ remap }),
    async snapshot() {
      await stop()
      const db = new DatabaseSync(join(dir, 'events.db'))
      db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
      db.close()
      return join(dir, 'events.db')
    },
  }
}

test('网页配对两站，确认后立即双向合并，切换范围后补传，断开保留已有数据', async (t) => {
  const one = 'one.calendar-demo.org',
    two = 'two.calendar-demo.org'
  const [p, q] = await Promise.all([port(), port()])
  const ports = { [one]: p, [two]: q }
  const a = site(t, one, ports),
    b = site(t, two, ports)
  await eventually(async () => {
    for (const server of [a, b])
      assert.deepEqual(await server.call('sync/status'), [])
  })
  for (const [server, slug, name, local] of [
    [a, 'lake', '湖畔', '茶社'],
    [b, 'hill', '山下', '书社'],
  ]) {
    await server.call('communities', { slug, name })
    await server.call('communities', { slug: 'walk', name: '散步小组' })
    await server.call('communities', { slug: 'club', name: local })
    await server.add(slug, name)
    await server.add('walk', name + '散步')
    await server.add('club', local)
  }
  const inspected = await a.call('sync/inspect', { url: b.origin + '/hill' })
  assert.equal(inspected.suggested, 'hill')
  await a.call('sync/connect', { url: b.origin, scope: '*' })
  const outgoing = await a.status(),
    incoming = await b.status()
  assert.equal(outgoing.state, 'pending')
  assert.equal(incoming.state, 'incoming')
  for (const server of [a, b]) assert.equal((await server.titles()).length, 3)
  await b.call('sync/approve', { id: incoming.id })
  const shared = ['湖畔', '湖畔散步', '山下', '山下散步']
  await eventually(async () => {
    for (const [server, local] of [
      [a, '茶社'],
      [b, '书社'],
    ]) {
      assert.deepEqual(await server.titles(), [...shared, local].sort())
      const { communities } = await server.list()
      assert.equal(communities.filter((c) => c.slug === 'walk').length, 1)
      assert.equal(communities.find((c) => c.slug === 'club').name, local)
      const status = await server.status()
      assert.equal(status.state, 'conflict')
      assert.match(status.conflicts.join(' '), /club/)
    }
  })
  a.tick()
  b.tick()
  await a.call('sync/scope', { id: outgoing.id, scope: ['walk'] })
  await eventually(async () => {
    for (const server of [a, b]) {
      const row = await server.status()
      assert.deepEqual(row.scope, ['walk'])
      assert.deepEqual(row.effective, ['walk'])
      assert.equal(row.state, 'ok')
    }
  })
  await a.add('lake', '划艇')
  await b.add('hill', '登山')
  await a.add('walk', '晨间散步')
  await b.add('walk', '晚间散步')
  shared.push('晨间散步', '晚间散步')
  await eventually(async () => {
    assert.deepEqual(await a.titles(), [...shared, '茶社', '划艇'].sort())
    assert.deepEqual(await b.titles(), [...shared, '书社', '登山'].sort())
  })
  await b.call('sync/scope', { id: incoming.id, scope: '*' })
  shared.push('登山', '划艇')
  await eventually(async () => {
    assert.deepEqual(await a.titles(), [...shared, '茶社'].sort())
    assert.deepEqual(await b.titles(), [...shared, '书社'].sort())
  })
  await a.call('sync/remove', { id: outgoing.id })
  await a.add('walk', '本地甲')
  await b.add('walk', '本地乙')
  await eventually(async () => {
    assert.deepEqual(await a.call('sync/status'), [])
    const other = await b.status()
    assert.ok(!other || ['retry', 'auth'].includes(other.state))
  })
  assert.deepEqual(await a.titles(), [...shared, '茶社', '本地甲'].sort())
  assert.deepEqual(await b.titles(), [...shared, '书社', '本地乙'].sort())
})

test('原域名更换机器并恢复 SQLite 后，另一站无需重新配对，停机期间的新增活动也能补齐', async (t) => {
  const aName = 'old.calendar-demo.org',
    bName = 'peer.calendar-demo.org'
  const ports = { [aName]: await port(), [bName]: await port() }
  const a = site(t, aName, ports),
    b = site(t, bName, ports)
  await eventually(async () => {
    await a.list()
    await b.list()
  })
  await a.call('communities', { name: '山间茶会', slug: 'teatime' })
  const saved = await a.add('teatime', '出发前')
  await b.call('sync/connect', {
    url: a.origin + '/teatime',
    scope: ['teatime'],
  })
  await a.call('sync/approve', { id: (await a.status()).id })
  await eventually(async () => {
    assert.equal((await a.status()).state, 'ok')
    assert.equal((await b.status()).state, 'ok')
    assert.equal((await b.list()).events[0].id, saved.id)
  })
  const id = (await b.status()).id
  const backup = await a.snapshot()
  await b.add('teatime', '迁移期间')
  const newPort = await port()
  const replacement = site(t, aName, { ...ports, [aName]: newPort }, backup)
  b.changeAddress({ [aName]: newPort })
  b.tick()
  replacement.tick()
  await eventually(async () =>
    assert.deepEqual(await replacement.titles(), ['出发前', '迁移期间']),
  )
  await replacement.add('teatime', '抵达后')
  await eventually(async () => {
    assert.equal((await b.status()).id, id)
    assert.equal((await b.status()).state, 'ok')
    assert.deepEqual(await b.titles(), ['出发前', '迁移期间', '抵达后'].sort())
  })
})

test('两站同时编辑同一活动后收敛，删除不复活，其他社区的同编号活动不被覆盖', async (t) => {
  const one = 'one.calendar-demo.org',
    two = 'two.calendar-demo.org'
  const ports = { [one]: await port(), [two]: await port() }
  const a = site(t, one, ports),
    b = site(t, two, ports)
  await eventually(async () => {
    await a.list()
    await b.list()
  })
  for (const site of [a, b])
    await site.call('communities', { slug: 'tea', name: '茶会' })
  await b.call('communities', { slug: 'play', name: '戏剧' })
  const original = await a.add('tea', '原始记录')
  const data = await a.call('transfer', { action: 'export', slug: 'tea' })
  data.communities = [{ slug: 'play', name: '戏剧' }]
  Object.assign(data.events[0], {
    community: 'play',
    title: '不同社区的同编号记录',
  })
  await b.call('transfer', { action: 'import', data })
  const edit = await a.add('tea', '两站共同修改')
  const del = await a.add('tea', '准备删除')
  const path = 'events/' + edit.id
  const pathDel = 'events/' + del.id
  await a.call('sync/connect', { url: b.origin, scope: ['tea'] })
  await b.call('sync/approve', { id: (await b.status()).id })
  await eventually(async () => {
    assert.equal((await b.status()).state, 'conflict')
    assert.equal((await b.call('events/' + original.id)).community, 'play')
    assert.equal((await b.call(path)).title, edit.title)
    assert.equal((await a.status()).state, 'conflict')
  })
  await b.call(path, { ...(await b.call(path)), community: 'play' }, 'PUT', 409)
  await a.call(path, { ...(await a.call(path)), title: '甲版' }, 'PUT')
  await a.call(pathDel, { version: del.version }, 'DELETE')
  await delay(20)
  await b.call(path, { ...(await b.call(path)), title: '乙版' }, 'PUT')
  await b.call(
    pathDel,
    { ...(await b.call(pathDel)), title: '旧副本编辑' },
    'PUT',
  )
  a.tick()
  b.tick()
  await eventually(async () => {
    for (const s of [a, b]) {
      assert.equal((await s.call(path)).title, '乙版')
      await s.call(pathDel, undefined, 'GET', 404)
    }
    assert.equal(
      (await b.call('events/' + original.id)).title,
      '不同社区的同编号记录',
    )
  })
})

const one = 'first.calendar-demo.org',
  two = 'second.calendar-demo.org'
async function pair(t) {
  const ports = { [one]: await port(), [two]: await port() }
  const a = site(t, one, ports),
    b = site(t, two, ports)
  await eventually(async () => {
    await a.list()
    await b.list()
  })
  await a.call('communities', { slug: 'hiking', name: '小山队' })
  const saved = await a.add('hiking', '甲站的活动')
  const path = 'events/' + saved.id
  await a.call(path + '/vote', { mine: true, name: '小豆' }, 'PUT')
  await a.call(path + '/links', {
    title: '路线',
    url: 'https://example.org/route',
  })
  const query = 'sync/locations?community=hiking&event=' + saved.id
  assert.deepEqual(await a.call(query), [])
  await a.call('sync/connect', { url: b.origin, scope: '*' })
  a.tick()
  b.tick()
  await delay(400)
  assert.equal((await a.status()).state, 'pending')
  assert.equal((await b.status()).state, 'incoming')
  assert.deepEqual(await b.titles(), [])
  assert.deepEqual(await a.call(query), [])
  await b.call('sync/approve', { id: (await b.status()).id })
  await eventually(async () => {
    assert.deepEqual((await b.call(path)).participants, ['小豆'])
    assert.equal((await b.call(path + '/feedback')).links.length, 1)
    assert.equal((await a.status()).state, 'ok')
    assert.equal((await b.status()).state, 'ok')
    const locations = await a.call(query)
    assert.equal(locations.length, 1)
    assert.equal(locations[0].url, b.origin)
    assert.equal(locations[0].verified, true)
    assert.equal(
      (await b.call('sync/locations?community=hiking'))[0].verified,
      true,
    )
    assert.deepEqual(Object.keys(locations[0]).sort(), [
      'last',
      'state',
      'url',
      'verified',
    ])
  })
  await eventually(async () =>
    assert.equal((await b.call(query))[0].registrations, true),
  )
  return { ports, a, b, path }
}
test('A 突然停机，原域名重建空库，B 保留数据并能继续编辑及回传', async (t) => {
  const { ports, a, b, path } = await pair(t)
  await a.crash()
  await eventually(async () => assert.equal((await b.status()).state, 'retry'))
  assert.deepEqual((await b.call(path)).participants, ['小豆'])
  const newEvent = await b.add('hiking', '停机时的活动')
  assert.equal(
    (await b.call('sync/locations?community=hiking&event=' + newEvent.id))[0]
      .verified,
    false,
  )
  await b.call(path, { ...(await b.call(path)), title: '在乙站编辑' }, 'PUT')
  const reset = site(t, one, ports)
  await eventually(async () => assert.equal((await b.status()).state, 'auth'))
  assert.deepEqual(await reset.titles(), [])
  assert.deepEqual(await reset.call('sync/status'), [])
  const titles = ['在乙站编辑', '停机时的活动'].sort()
  assert.deepEqual(await b.titles(), titles)
  await b.call('sync/remove', { id: (await b.status()).id })
  await reset.call('sync/connect', { url: b.origin, scope: '*' })
  assert.deepEqual(await reset.titles(), [])
  await b.call('sync/approve', { id: (await b.status()).id })
  reset.tick()
  await eventually(async () => {
    for (const s of [reset, b]) {
      assert.equal(
        (
          await s.call('sync/locations?community=hiking&event=' + newEvent.id)
        )[0].verified,
        true,
      )
      assert.deepEqual(await s.titles(), titles)
      assert.deepEqual((await s.call(path)).participants, ['小豆'])
      assert.equal((await s.call(path + '/feedback')).links.length, 1)
      assert.equal((await s.status()).state, 'ok')
    }
  })
})
test('另一个情形，原站保留配对记录但缺失全部业务数据和同步历史', async (t) => {
  const { ports, a, b, path } = await pair(t)
  const snap = await a.snapshot()
  const db = new DatabaseSync(snap)
  db.exec(
    'PRAGMA foreign_keys=ON; DELETE FROM events; DELETE FROM sync_events; DELETE FROM sync_parts; DELETE FROM sync_dirty; DELETE FROM communities',
  )
  db.close()
  const reset = site(t, one, ports, snap)
  reset.tick()
  await eventually(async () => {
    for (const s of [reset, b]) {
      assert.deepEqual(await s.titles(), ['甲站的活动'])
      assert.deepEqual((await s.call(path)).participants, ['小豆'])
      assert.equal((await s.call(path + '/feedback')).links.length, 1)
      assert.equal((await s.status()).state, 'ok')
    }
  })
})
test('只隔离受损活动，正常活动继续双向同步', async (t) => {
  const { ports, a, b, path } = await pair(t)
  const snap = await a.snapshot()
  const db = new DatabaseSync(snap)
  db.exec('PRAGMA foreign_keys=ON; DELETE FROM votes; DELETE FROM event_links')
  db.close()
  const reset = site(t, one, ports, snap)
  reset.tick()
  await eventually(async () => {
    assert.equal((await reset.status()).state, 'incomplete')
    assert.equal((await b.status()).state, 'conflict')
  })
  assert.deepEqual((await b.call(path)).participants, ['小豆'])
  assert.equal((await b.call(path + '/feedback')).links.length, 1)
  assert.equal(
    (await reset.call('sync/locations?community=hiking'))[0].verified,
    false,
  )
  await b.add('hiking', '乙站依然可以正常发布')
  assert.equal((await b.titles()).length, 2)
  await reset.add('hiking', '甲站其他活动')
  await eventually(async () => {
    assert.equal((await reset.titles()).length, 3)
    assert.deepEqual(await reset.titles(), await b.titles())
  })
})

test('修改链接和主动取消报名即使在同步前重启仍按原意传给对方', async (t) => {
  const { ports, a, b, path } = await pair(t)
  const bSnap = await b.snapshot()
  const [link] = (await a.call(path + '/feedback')).links
  await a.call(
    path + '/links/' + link.id,
    { ...link, url: 'https://example.org/new' },
    'PUT',
  )
  await a.call(path + '/vote', { mine: false }, 'PUT')
  const aSnap = await a.snapshot()
  const a2 = site(t, one, ports, aSnap),
    b2 = site(t, two, ports, bSnap)
  a2.tick()
  b2.tick()
  await eventually(async () => {
    for (const s of [a2, b2]) {
      assert.equal((await s.status()).state, 'ok')
      assert.deepEqual((await s.call(path)).participants, [])
      assert.deepEqual(
        (await s.call(path + '/feedback')).links.map((l) => l.url),
        ['https://example.org/new'],
      )
    }
  })
})
async function separate(t) {
  const ports = { [one]: await port(), [two]: await port() }
  const a = site(t, one, ports),
    b = site(t, two, ports)
  await eventually(async () => {
    await a.list()
    await b.list()
  })
  for (const s of [a, b])
    await s.call('communities', { slug: 'books', name: '夜读' })
  const connect = async () => {
    await a.call('sync/connect', { url: b.origin, scope: ['books'] })
    await b.call('sync/approve', { id: (await b.status()).id })
  }
  return { a, b, connect }
}
test('等待确认不锁定，确认后独立合并字段，报名不覆盖正文，等待对方收到才显示同步成功', async (t) => {
  const { a, b } = await separate(t)
  const event = await a.add('books', '夜读')
  const path = 'events/' + event.id
  await a.call('sync/connect', { url: b.origin, scope: ['books'] })
  assert.ok(!(await a.call(path)).syncBound)
  await b.call('sync/approve', { id: (await b.status()).id })
  await eventually(async () => {
    assert.equal((await a.status()).state, 'ok')
    assert.equal((await b.status()).state, 'ok')
  })
  await delay(450)
  const first = await a.call(path),
    second = await b.call(path)
  assert.equal(first.syncBound, true)
  await a.call(
    path,
    { ...first, title: '甲标题', description: '新介绍' },
    'PUT',
  )
  await delay(25)
  await b.call(path, { ...second, title: '乙标题', location: '大厅' }, 'PUT')
  await delay(25)
  await a.call(path + '/vote', { mine: true, name: '小文' }, 'PUT')
  assert.equal((await a.status()).state, 'confirming')
  a.tick()
  b.tick()
  await eventually(async () => {
    for (const s of [a, b]) {
      const e = await s.call(path)
      assert.deepEqual(
        [e.title, e.description, e.location, e.count],
        ['乙标题', '新介绍', '大厅', 1],
      )
      assert.equal((await s.status()).state, 'ok')
    }
  })
})
test('同社区同名同时间同地点合并，保留旧链接、跨站互动和名单，删除后由对方恢复', async (t) => {
  const { a, b, connect } = await separate(t)
  const paths = []
  for (const [s, n] of [
    [a, '甲'],
    [b, '乙'],
  ]) {
    const e = await s.call('events', {
      community: 'books',
      title: '读书会',
      day: '2020-04-01',
      start: '09:00',
      end: '10:00',
      location: '书房',
      roster: [n, '小明'],
      tags: [],
      description: '读书',
    })
    const path = 'events/' + e.id
    paths.push(path)
    await s.call(path + '/comments', { text: n })
    await s.call(path + '/rating', { score: s === a ? 3 : 5 }, 'PUT')
    await s.call(path + '/links', { title: n, url: s.origin + '/notes' })
  }
  await connect()
  a.tick()
  b.tick()
  async function verify() {
    for (const s of [a, b]) {
      assert.equal(
        (await s.call('events?from=2020-04-01&to=2020-04-01&community=books'))
          .events.length,
        1,
      )
      for (const path of paths) {
        const e = await s.call(path)
        assert.deepEqual(e.participants.sort(), ['甲', '小明', '乙'].sort())
        const f = await s.call(path + '/feedback')
        assert.deepEqual(
          [f.comments.length, f.links.length, f.rating.count, f.rating.average],
          [2, 2, 2, 4],
        )
      }
      assert.equal((await s.status()).state, 'ok')
    }
  }
  await eventually(verify)
  const e = await a.call(paths[0])
  await a.call(paths[0], { version: e.version }, 'DELETE')
  await eventually(async () => {
    assert.equal((await b.call('trash?community=books')).length, 1)
  })
  const [row] = await b.call('trash')
  assert.equal(row.expires - row.deletedAt, 30 * 86400000)
  await b.call('trash/restore', row)
  await b.call('trash/restore', row, 'POST', 409)
  await eventually(verify)
  assert.deepEqual(await a.call('trash'), [])
})
test('ZIP 保留来源，配对后不重复添加评分评论报名，旧包提示核对', async (t) => {
  const { a, b, connect } = await separate(t)
  const event = await a.add('books', '晨读'),
    path = 'events/' + event.id
  await a.call(path + '/vote', { mine: true, name: '小豆' }, 'PUT')
  await a.call(path + '/comments', { text: '集合' }, 'POST')
  const data = await a.call('transfer', {
    action: 'export',
    slug: 'books',
    people: true,
  })
  assert.ok(data.events[0].origin.lineage)
  assert.doesNotMatch(JSON.stringify(data), /browser:|visitor|token|secret/)
  const legacy = structuredClone(data)
  delete legacy.events[0].origin
  assert.equal(
    (await b.call('transfer', { action: 'preview', data: legacy })).legacy,
    1,
  )
  assert.equal((await b.call('transfer', { action: 'import', data })).added, 1)
  await connect()
  a.tick()
  b.tick()
  await eventually(async () => {
    for (const s of [a, b]) {
      assert.equal((await s.status()).state, 'ok')
      assert.equal((await s.call(path + '/feedback')).comments.length, 1)
    }
  })
  await a.call(path + '/vote', { mine: false }, 'PUT')
  await eventually(async () => assert.equal((await b.call(path)).count, 0))
})
test('旧版 ZIP 再连接原站时沿用原报名和互动，不重复计数', async (t) => {
  const { a, b, connect } = await separate(t)
  const e = await a.add('books', '茶会'),
    path = 'events/' + e.id
  await a.call(path + '/comments', { text: '欢迎' })
  await a.call(path + '/vote', { name: '豆子', mine: true }, 'PUT')
  const data = await a.call('transfer', {
    action: 'export',
    slug: 'books',
    people: true,
  })
  delete data.events[0].origin
  await b.call('transfer', { action: 'import', data })
  await connect()
  a.tick()
  b.tick()
  await eventually(async () => {
    for (const s of [a, b]) {
      assert.equal((await s.status()).state, 'ok')
      assert.equal((await s.call(path + '/feedback')).comments.length, 1)
    }
  })
  await a.call(path + '/vote', { mine: false }, 'PUT')
  await eventually(async () => assert.equal((await b.call(path)).count, 0))
})
test('到期活动清理正文和个人互动，不再允许恢复，也不会被旧包重新导入', async (t) => {
  const ports = { [one]: await port() }
  const a = site(t, one, ports)
  await eventually(() => a.list())
  await a.call('communities', { slug: 'books', name: '读书' })
  const e = await a.add('books', '晨读'),
    path = 'events/' + e.id
  await a.call(path + '/comments', { text: '集合' })
  const data = await a.call('transfer', {
    action: 'export',
    slug: 'books',
    people: true,
  })
  await a.call(path, { version: e.version }, 'DELETE')
  const [row] = await a.call('trash')
  const snap = await a.snapshot()
  const db = new DatabaseSync(snap)
  db.exec('UPDATE sync_life SET deletedAt=1')
  db.close()
  const b = site(t, one, ports, snap)
  await eventually(async () => assert.deepEqual(await b.call('trash'), []))
  await b.call('trash/restore', row, 'POST', 409)
  assert.equal(
    (await b.call('transfer', { action: 'import', data })).conflict,
    1,
  )
  const after = new DatabaseSync(await b.snapshot())
  assert.equal(
    after.prepare('SELECT count(*) n FROM event_comments').get().n,
    0,
  )
  assert.equal(
    after.prepare('SELECT content FROM events').get().content,
    '{"community":"books"}',
  )
  after.close()
})

test('离线副本清理过期活动不能撤销另一个站点的恢复', async (t) => {
  const { a, b, path, ports } = await pair(t)
  await a.call(path, await a.call(path), 'DELETE')
  await eventually(async () => assert.equal((await b.call('trash')).length, 1))
  const snapshot = await b.snapshot()
  const db = new DatabaseSync(snapshot)
  db.exec('UPDATE sync_life SET deletedAt=1')
  db.close()
  await a.call('trash/restore', (await a.call('trash'))[0])
  await a.call(path, { ...(await a.call(path)), title: '恢复成功' }, 'PUT')
  const restart = site(t, two, ports, snapshot)
  restart.tick()
  await eventually(async () => {
    for (const s of [a, restart]) {
      assert.deepEqual(await s.titles(), ['恢复成功'])
      assert.equal((await s.call(path)).count, 1)
      assert.equal((await s.status()).state, 'ok')
    }
  })
})
test('ZIP 迁移保留已恢复和已撤回的记录，重连旧站不会倒退', async (t) => {
  const { a, b, connect } = await separate(t)
  const first = await a.add('books', '第一场'),
    second = await a.add('books', '第二场')
  const path = 'events/' + second.id
  await a.call(path + '/vote', { mine: true, name: '阿明' }, 'PUT')
  const [comment] = (await a.call(path + '/comments', { text: '取消' }))
    .comments
  await connect()
  await eventually(async () => assert.equal((await b.call(path)).count, 1))
  await a.call('events/' + first.id, first, 'DELETE')
  a.tick()
  b.tick()
  await eventually(async () => assert.equal((await b.call('trash')).length, 1))
  await a.call('sync/remove', { id: (await a.status()).id })
  await a.call('trash/restore', (await a.call('trash'))[0])
  await a.call(path + '/vote', { mine: false }, 'PUT')
  await a.call(path + '/comments/' + comment.id, comment, 'DELETE')
  const data = await a.call('transfer', {
    action: 'export',
    slug: 'books',
    people: true,
  })
  await a.snapshot()
  const c = site(t, one, { [one]: await port(), [two]: Number(b.port) })
  await eventually(() => c.list())
  b.changeAddress({ [one]: c.port })
  assert.equal((await c.call('transfer', { action: 'import', data })).added, 2)
  await c.call('sync/connect', { url: b.origin, scope: ['books'] })
  await b.call('sync/approve', { id: (await b.status()).id })
  c.tick()
  await eventually(async () => {
    for (const s of [c, b]) {
      assert.equal((await s.titles()).length, 2)
      assert.equal((await s.call(path)).count, 0)
      assert.equal((await s.call(path + '/feedback')).total, 0)
      assert.equal((await s.status()).state, 'ok')
    }
  })
})
test('旧版迁移包向空站同步后可以继续改名和报名', async (t) => {
  const { a } = await separate(t)
  const event = await a.add('books', '旧版活动')
  const path = 'events/' + event.id
  const data = await a.call('transfer', { action: 'export', slug: 'books' })
  delete data.events[0].origin
  const { a: target, b: peer, connect: pairSites } = await separate(t)
  await target.call('transfer', { action: 'import', data })
  await pairSites()
  target.tick()
  peer.tick()
  await eventually(async () =>
    assert.deepEqual(await peer.titles(), ['旧版活动']),
  )
  await target.call(
    path,
    { ...(await target.call(path)), title: '改名后' },
    'PUT',
  )
  await peer.call(path + '/vote', { mine: true, name: '乙' }, 'PUT')
  await eventually(async () => {
    assert.deepEqual(await peer.titles(), ['改名后'])
    assert.equal((await target.call(path)).count, 1)
  })
})

test('远端到期清理不留互动内容，跨站评论按发表时间排序', async (t) => {
  const { a, b, path, ports } = await pair(t)
  await a.call(path + '/comments', { text: '第一条' })
  await delay(15)
  await b.call(path + '/comments', { text: '第二条' })
  await eventually(async () => {
    for (const s of [a, b])
      assert.deepEqual(
        (await s.call(path + '/feedback')).comments.map((c) => c.text),
        ['第二条', '第一条'],
      )
  })
  const backup = await b.snapshot()
  await a.call(path, await a.call(path), 'DELETE')
  const snap = await a.snapshot()
  const staging = new DatabaseSync(snap)
  staging.exec('UPDATE sync_life SET deletedAt=1')
  staging.close()
  const left = site(t, one, ports, snap)
  const right = site(t, two, ports, backup)
  left.tick()
  right.tick()
  await eventually(async () => {
    assert.deepEqual(await right.titles(), [])
    assert.equal((await right.status()).state, 'ok')
  })
  const db = new DatabaseSync(await right.snapshot())
  try {
    for (const table of [
      'event_links',
      'event_comments',
      'votes',
      'vote_names',
      'history',
      'sync_life',
    ])
      assert.equal(
        db.prepare('SELECT COUNT(*) n FROM ' + table).get().n,
        0,
        table,
      )
    assert.deepEqual(
      JSON.parse(db.prepare('SELECT content FROM events').get().content),
      { community: 'hiking' },
    )
  } finally {
    db.close()
  }
})

test('同一来源的历史重复活动保持独立编号，删除一场不会误删另一场', async (t) => {
  const { a, b, connect } = await separate(t)
  const { a: source } = await separate(t)
  await source.add('books', '同一时间')
  const data = await source.call('transfer', {
    action: 'export',
    slug: 'books',
    people: true,
  })
  const first = data.events[0]
  const other = '87e52221-4444-4444-8888-499999999999'
  data.events.push({
    ...first,
    id: other,
    origin: undefined,
    host: '乙',
    roster: ['小乙'],
  })
  await a.call('transfer', { action: 'import', data })
  await connect()
  a.tick()
  b.tick()
  await eventually(async () => {
    assert.equal((await b.titles()).length, 2)
    assert.equal((await b.status()).state, 'ok')
  })
  await a.call('events/' + first.id, { version: 1 }, 'DELETE')
  await eventually(async () => {
    assert.equal((await b.titles()).length, 1)
    assert.deepEqual((await b.call('events/' + other)).participants, ['小乙'])
  })
})
test('跨站合并后的备用链接随迁移包保留', async (t) => {
  const { a, b, connect } = await separate(t)
  const left = await a.add('books', '双站读书会')
  const right = await b.add('books', '双站读书会')
  await connect()
  a.tick()
  b.tick()
  await eventually(async () =>
    assert.equal((await a.call('events/' + right.id)).id, left.id),
  )
  const pack = await a.call('transfer', { action: 'export', slug: 'books' })
  const { a: target } = await separate(t)
  await target.call('transfer', { action: 'import', data: pack })
  assert.equal((await target.call('events/' + right.id)).id, left.id)
})
