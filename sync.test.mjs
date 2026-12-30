import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'

const key = () => randomBytes(32).toString('hex')
const range = 'events?from=2098-04-01&to=2098-04-30'
const event = {
  community: 'walk',
  title: '散步',
  description: '沿河散步',
  tags: ['户外'],
  day: '2098-04-10',
  start: '13:00',
  end: '14:00',
}
const peer = (site, token, communities = '*') => ({
  url: site.url,
  token,
  communities,
})

async function eventually(check) {
  const deadline = Date.now() + 8000
  for (;;) {
    try {
      return await check()
    } catch (error) {
      if (Date.now() >= deadline) throw error
      await delay(100)
    }
  }
}

// Each process keeps its own database, cookie, port and secrets across restarts.
async function site(t) {
  const socket = createServer().listen(0, '127.0.0.1')
  await once(socket, 'listening')
  const port = socket.address().port
  await new Promise((resolve) => socket.close(resolve))
  const url = 'http://127.0.0.1:' + port
  const dir = mkdtempSync(join(tmpdir(), 'calendar-sync-'))
  const config = join(dir, 'peers.json')
  const secret = key()
  const cookie = 'calendar-id=' + key()
  let child

  async function stop() {
    if (!child || child.exitCode !== null || child.signalCode !== null) return
    const exited = once(child, 'exit')
    child.kill()
    await exited
  }
  t.after(async () => {
    await stop()
    rmSync(dir, { recursive: true, force: true })
  })

  async function call(path, method = 'GET', body, expected = 200) {
    const response = await fetch(url + '/api/' + path, {
      method,
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(2000),
    })
    const data = await response.json()
    assert.equal(
      response.status,
      expected,
      method + ' ' + path + ': ' + JSON.stringify(data),
    )
    return data
  }
  async function start(peers) {
    const env = {
      PATH: process.env.PATH,
      PORT: port,
      DATA_DIR: dir,
      CALENDAR_SECRET: secret,
    }
    if (peers) {
      writeFileSync(config, JSON.stringify({ intervalSeconds: 1, peers }), {
        mode: 0o600,
      })
      env.CALENDAR_SYNC_FILE = config
    }
    child = spawn(process.execPath, ['server.mjs'], {
      cwd: new URL('.', import.meta.url),
      env,
    })
    let log = ''
    child.stderr.on('data', (chunk) => {
      log += chunk
    })
    child.stdout.resume()
    await eventually(async () => {
      assert.equal(child.exitCode, null, log)
      await call(range)
    })
  }
  return { url, start, stop, call }
}

test('sync applies both peer scopes, relays changes, and includes new communities with *', async (t) => {
  const [a, b, c] = await Promise.all([site(t), site(t), site(t)])
  const ab = key(),
    bc = key()
  // Bootstrap A from a populated, previously standalone deployment.
  await a.start()
  await a.call('communities', 'POST', { slug: 'walk', name: '散步小组' })
  await a.call('communities', 'POST', { slug: 'books', name: '读书会' })
  const first = await a.call('events', 'POST', event)
  const books = await a.call('events', 'POST', { ...event, community: 'books' })
  await a.stop()

  await Promise.all([
    a.start([peer(b, ab)]),
    b.start([peer(a, ab, ['walk']), peer(c, bc)]),
    c.start([peer(b, bc)]),
  ])
  await c.call('communities', 'POST', { slug: 'hike', name: '登山小组' })
  const hike = await c.call('events', 'POST', { ...event, community: 'hike' })
  await eventually(async () => {
    assert.equal((await c.call('events/' + first.id)).title, event.title)
    assert.equal((await b.call('events/' + hike.id)).community, 'hike')
    const query = 'sync/locations?community=walk&event=' + first.id
    // C also holds the activity, but A can directly verify B only.
    const known = async (s) =>
      (await s.call(query)).filter(x => x.verified).map(x => x.url).sort()
    assert.deepEqual(await known(a), [b.url])
    assert.deepEqual(await known(b), [a.url, c.url].sort())
    assert.deepEqual(await known(c), [b.url])
    assert.deepEqual(await a.call('sync/locations?community=books'), [])
  })
  const path = 'events/' + first.id
  await c.call(path, 'PUT', { ...(await c.call(path)), title: '傍晚散步' })
  await eventually(async () => {
    assert.equal((await a.call(path)).title, '傍晚散步')
  })
  for (const site of [b, c]) {
    const { events, communities } = await site.call(range)
    assert.deepEqual(
      events.map((row) => row.id).sort(),
      [first.id, hike.id].sort(),
    )
    assert.ok(!communities.some((row) => row.slug === 'books'))
    await site.call('events/' + books.id, 'GET', undefined, 404)
  }
  assert.ok(
    !(await a.call(range)).communities.some((row) => row.slug === 'hike'),
  )
  await a.call('events/' + hike.id, 'GET', undefined, 404)
})

test('a replica accepts local writes offline and reconciles registrations, feedback and deletes on reconnect', async (t) => {
  const [a, b] = await Promise.all([site(t), site(t)])
  const token = key()
  const startA = () => a.start([peer(b, token)])
  await Promise.all([startA(), b.start([peer(a, token)])])
  await a.call('communities', 'POST', { slug: 'walk', name: '散步小组' })
  const future = await a.call('events', 'POST', { ...event, roster: ['小雨'] })
  const past = await a.call('events', 'POST', { ...event, day: '2020-04-10' })
  const path = 'events/' + future.id
  const done = 'events/' + past.id
  await a.call(path + '/vote', 'PUT', { mine: true, name: '小林' })
  await a.call(done + '/rating', 'PUT', { score: 3 })
  await eventually(async () => {
    const local = await b.call(path)
    assert.deepEqual(local.participants, ['小雨', '小林'])
    assert.equal(local.mine, false)
    assert.deepEqual((await b.call(done + '/feedback')).rating, {
      mine: null,
      average: 3,
      count: 1,
    })
  })
  await a.stop()
  const local = await b.call(path)
  await b.call(path + '/roster', 'PUT', {
    revision: local.rosterRevision,
    names: ['小文'],
  })
  await b.call(path + '/vote', 'PUT', { mine: true, name: '阿木' })
  const created = await b.call('events', 'POST', { ...event, title: '晨读' })
  await b.call(done + '/rating', 'PUT', { score: 5 })
  const {
    comments: [comment],
  } = await b.call(done + '/comments', 'POST', { text: '欢迎再来' })
  await b.call(done + '/links', 'POST', {
    title: '讲义',
    url: 'https://example.org/notes',
  })
  await startA()
  await eventually(async () => {
    assert.equal((await a.call('events/' + created.id)).title, '晨读')
    const update = await a.call(path)
    assert.equal(update.mine, true)
    assert.deepEqual(
      update.participants.sort(),
      ['小文', '小林', '阿木'].sort(),
    )
    const { comments, rating, links } = await a.call(done + '/feedback')
    assert.deepEqual(rating, { count: 2, average: 4, mine: 3 })
    assert.equal(comments.length, 1)
    assert.equal(comments[0].mine, false)
    assert.equal(comments[0].text, '欢迎再来')
    assert.equal(links[0]?.url, 'https://example.org/notes')
  })
  const {
    comments: [remote],
    links: [link],
  } = await a.call(done + '/feedback')
  await a.call(
    done + '/comments/' + remote.id,
    'DELETE',
    { version: remote.version },
    403,
  )
  await a.call(done + '/links/' + link.id, 'DELETE', { version: link.version })
  await a.call(path + '/vote', 'PUT', { mine: false })
  await b.call(done + '/comments/' + comment.id, 'DELETE', {
    version: comment.version,
  })
  await b.call(done + '/rating', 'DELETE', {})
  await eventually(async () => {
    for (const site of [a, b]) {
      const current = await site.call(path)
      assert.deepEqual(current.participants, ['小文', '阿木'])
      assert.equal(current.mine, site === b)
      const feedback = await site.call(done + '/feedback')
      assert.equal(feedback.total, 0)
      assert.equal(feedback.links.length, 0)
      assert.deepEqual(feedback.rating, {
        count: 1,
        average: 3,
        mine: site === a ? 3 : null,
      })
    }
  })
  await a.call(path, 'DELETE', { version: (await a.call(path)).version })
  await eventually(() => b.call(path, 'GET', undefined, 404))
})
