import { eventPhase } from './src/eventPhase.js'
import test from 'node:test'
import { lunarLabel, lunar } from './src/utils.js'
import { DatabaseSync } from 'node:sqlite'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'

test('lunar numeric, written and unsupported days', () => {
  for (const day of ['10', '初十', '10日', '１０'])
    assert.equal(lunarLabel(day, '十一月'), '初十')
  for (const day of ['1', '初一'])
    assert.equal(lunarLabel(day, '十一月'), '十一月')
  for (const day of [undefined, 'NaN', '31', '', 0])
    assert.equal(lunarLabel(day, '十一月'), '')
  assert.equal(lunar('2026-12-18'), '初十')
})

async function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'board-'))
  const port = 20000 + Math.floor(Math.random() * 30000)
  const proc = spawn(process.execPath, ['server.mjs'], {
    env: {
      PATH: process.env.PATH,
      PORT: port,
      DATA_DIR: dir,
      TRUST_NGINX: 1,
      CALENDAR_SECRET: randomBytes(32).toString('hex'),
    },
  })
  t.after(async () => {
    if (proc.exitCode == null) {
      proc.kill()
      await once(proc, 'exit')
    }
    rmSync(dir, { recursive: true, force: true })
  })
  await once(proc.stdout, 'data')
  const id = () => '__Host-calendar-id=' + randomBytes(32).toString('hex')
  const alice = id(),
    bob = id()
  const call = async (
    path,
    method = 'GET',
    body,
    code = 200,
    ip = '192.0.2.1',
    cookie = alice,
  ) => {
    const res = await fetch('http://127.0.0.1:' + port + '/api/' + path, {
      method,
      headers: { 'content-type': 'application/json', 'x-real-ip': ip, cookie },
      body: JSON.stringify(body),
    })
    const data = await res.json()
    assert.equal(res.status, code, JSON.stringify(data))
    return data
  }
  const event = {
    title: 'A',
    host: 'Amy',
    community: 'demo',
    description: 'event',
    tags: ['分享'],
    day: '2098-12-20',
    start: '13:00',
    end: '16:00',
  }
  return { dir, call, id, event, alice, bob, port }
}

test('isolated calendar and shared providers', async (t) => {
  const { dir, call, id, event, alice, bob, port } = await setup(t)
  await call('communities', 'POST', { name: '二号', slug: 'two' })
  await call('events', 'POST', { ...event, end: '10:00' }, 400)
  const a = await call('events', 'POST', event),
    path = 'events/' + a.id
  await call('events', 'POST', { ...event, community: 'two' })
  const list = await call('events?from=2098-12-01&to=2098-12-31')
  assert.equal(list.events.length, 2)
  assert.equal(list.communities.length, 2)
  for (const cookie of ['', '__Host-calendar-id=bad'])
    await call(
      path + '/vote',
      'PUT',
      { mine: true, name: '甲' },
      400,
      undefined,
      cookie,
    )
  for (let i = 0; i < 2; i++)
    assert.equal(
      (await call(path + '/vote', 'PUT', { mine: true, name: '甲' })).count,
      1,
    )
  const get = (cookie, ip) => call(path, 'GET', undefined, 200, ip, cookie)
  const vote = (cookie, mine, ip) =>
    call(
      path + '/vote',
      'PUT',
      {
        mine,
        name:
          cookie === alice
            ? '甲'
            : cookie === bob
              ? '乙'
              : cookie.slice(-20).replace(/1/g, 'x'),
      },
      200,
      ip,
      cookie,
    )
  assert.equal((await get(bob)).mine, false)
  assert.equal((await vote(alice, true, '192.0.2.2')).count, 1)
  assert.equal((await vote(bob, true)).count, 2)
  assert.equal((await vote(alice, false, '192.0.2.2')).count, 1)
  assert.equal((await get(bob)).mine, true)
  assert.equal((await get(alice)).mine, false)
  assert.equal((await vote(alice, false)).count, 1)
  assert.equal((await vote(bob, false)).count, 0)
  await call(path + '/vote', 'PUT', { mine: true }, 400)
  await vote(alice, true)
  const sync = (names, revision, code = 200) =>
    call(path + '/roster', 'PUT', { names, revision }, code)
  const withList = await sync(['甲', '丙', '丙', ' Test User ', 'test user'], 0)
  assert.deepEqual(withList.participants, ['甲', '丙', 'Test User'])
  assert.equal(withList.count, 3)
  assert.equal(withList.mine, true)
  await sync(['过期'], 0, 409)
  assert.deepEqual((await sync(['丙'], 1)).participants, ['丙', '甲'])
  const updatedRoster = await sync(['丙', '小叶'], 2)
  await call(path, 'PUT', { ...withList, removeNames: ['甲'] }, 409)
  const removed = await call(path, 'PUT', {
    ...updatedRoster,
    removeNames: ['丙', '甲'],
  })
  assert.equal(removed.mine, false)
  assert.deepEqual(removed.participants, ['小叶'])
  assert.deepEqual(removed.roster, ['小叶'])
  assert.equal((await sync([], 4)).count, 0)
  await vote(alice, false)
  const db = new DatabaseSync(join(dir, 'events.db'))
  db.prepare('INSERT INTO votes VALUES (?,?)').run(a.id, 'a'.repeat(64))
  assert.equal((await vote(alice, false)).count, 1)
  assert.equal((await get(alice)).mine, false)
  for (let i = 0; i < 50; i++)
    assert.equal((await vote(id(), true)).count, i + 2)
  assert.equal(
    db.prepare('SELECT COUNT(*) n FROM votes WHERE visitor IS NULL').get().n,
    0,
  )
  db.close()
  const edited = await call(path, 'PUT', { ...a, title: 'B' })
  assert.equal(edited.version, 2)
  await call(path, 'PUT', a, 409)
  await call(
    path + '/cover',
    'POST',
    {
      provider: 'private',
      url: 'https://127.0.0.1',
      model: 'fake',
      key: 'fake',
    },
    400,
  )
  const provider = {
    url: 'https://example.org',
    model: 'my-mock-model',
    key: 'not-a-real-key',
  }
  const analyzer = await call('analysis-providers', 'POST', provider)
  const analysisPath = 'analysis-providers/' + analyzer.id
  assert.deepEqual(await call('analysis-providers'), [analyzer])
  assert.deepEqual(await call('providers'), [])

  await call(
    'analyze',
    'POST',
    {
      text: '演示',
      provider: 'private',
      ...provider,
      url: 'https://127.0.0.1',
    },
    400,
  )
  await call(analysisPath, 'PUT', { name: '更新', renameOnly: true })
  await call(analysisPath, 'DELETE', {})
  await call('analyze', 'POST', { text: '演示' }, 503)
  const row = await call('providers', 'POST', provider)
  const p = 'providers/' + row.id
  assert.deepEqual(await call('providers'), [{ sharer: '', id: row.id }])
  await call(p, 'PUT', { name: '改名', url: 'https://example.net' }, 400)
  await call(p, 'PUT', { sharer: '新共享者', sharerOnly: true })
  await call(p, 'PUT', { ...provider, name: '新的' })
  assert.deepEqual(await call('providers'), [
    { sharer: '新共享者', id: row.id },
  ])
  for (const file of ['events.db', 'events.db-wal']) {
    const bytes = readFileSync(join(dir, file))
    for (const secret of [provider.key, provider.model, provider.url])
      assert(!bytes.includes(secret))
  }
  await call(p, 'DELETE', {})
  assert.deepEqual(await call('providers'), [])
  await call(path, 'DELETE', edited)
  await call(path, 'GET', undefined, 404)
})

import { splitRelay, relayParticipants } from './src/relay.js'
import { analysisService } from './analysis.mjs'
test('extract the last roster without losing numbered agenda or importing the sender', () => {
  const a = splitRelay(
    '群消息发送者\n#接龙\n明天下午1点出发到科技馆参观展览 科普展活动\n\n1. 示例甲\n2. 示例乙\n3. 示例丙  凑个二车\n4. Test User\n5. 示例丁 (有第二辆吗)\n6. Example7🌵',
  )
  assert.equal(a.host, '示例甲')
  assert.deepEqual(a.names, [
    '示例甲',
    '示例乙',
    '示例丙',
    'Test User',
    '示例丁',
    'Example7🌵',
  ])
  assert(!a.text.includes('示例乙'))
  const intro =
    '主题：社区阅读分享\n分享内容：\n1. 阅读习惯\n2. 如何选择书籍？\n3. 分享阅读体验。\n探讨内容：如何组织读书会？\n时间:明晚12.19 19:00 开始\n地点:社区大厅'
  const b = splitRelay('#接龙\n' + intro + '\n\n1. 讲者甲\n2. 读者乙\n3. XX')
  assert.equal(b.text, intro)
  assert.equal(b.host, '讲者甲')
  assert.deepEqual(relayParticipants(b), ['读者乙', 'XX'])
  assert.deepEqual(relayParticipants(b, '讲者甲'), ['读者乙', 'XX'])
  assert.deepEqual(relayParticipants(b, '其他人'), ['讲者甲', '读者乙', 'XX'])
  assert.deepEqual(relayParticipants(splitRelay('#接龙\n1. 主持人')), [])
  assert.equal(splitRelay(intro).names.length, 0)
  assert.deepEqual(splitRelay('１、张三\r\n２）李四').names, ['张三', '李四'])
})
test('analysis fallback on upstream failure or invalid JSON, allowlist fields', async () => {
  const env = {
    CALENDAR_SECRET: randomBytes(32).toString('hex'),
    ANALYSIS_MODELS: 'model1,model2,model3',
    ANALYSIS_API_KEY: 'local',
    ANALYSIS_API_URL: 'https://example.com/v1/chat/completions',
  }
  const db = new DatabaseSync(':memory:')
  const seen = []
  const service = analysisService(
    (s) => db.prepare(s),
    async (url, key, { model }) => {
      seen.push(model)
      if (model === 'model1') throw Error('provider failure')
      const content =
        model === 'model2'
          ? 'bad'
          : JSON.stringify({
              title: '分享',
              day: '2026-12-19',
              start: '19:00',
              key: 'secret',
              id: 'forged',
            })
      return JSON.stringify({ choices: [{ message: { content } }] })
    },
    env,
    (n) => n - 1,
  )
  const result = await service.analyze({ text: '分享' })
  assert.deepEqual(seen, ['model1', 'model2', 'model3'])
  assert.equal(result.end, '20:00')
  assert.equal(result.autoEnd, true)
  assert(!result.key && !result.id)
  const fallback = await service.analyze({
    provider: 'private',
    url: 'https://example.org',
    key: 'fake',
    model: 'model1',
    text: '读书会',
  })
  assert.equal(fallback.title, '分享')
  assert.deepEqual(seen.slice(3), ['model1', 'model1', 'model2', 'model3'])
  db.close()
})

test('shared analysis retries only the last temporary failure, without leaking errors', async () => {
  const env = {
    CALENDAR_SECRET: randomBytes(32).toString('hex'),
    ANALYSIS_MODELS: 'one,two,three',
    ANALYSIS_API_KEY: 'fake',
    ANALYSIS_API_URL: 'https://example.com/v1/chat/completions',
  }
  const db = new DatabaseSync(':memory:')
  const seen = []
  let mode = 'temporary'
  const service = analysisService(
    (s) => db.prepare(s),
    async (url, key, { model }) => {
      seen.push(model)
      if (model !== 'three' || mode === 'unavailable')
        throw Object.assign(Error('sensitive-upstream-error'), {
          upstreamStatus: 503,
          unavailable: true,
        })
      if (mode === 'auth')
        throw Object.assign(Error('sensitive-upstream-error'), {
          upstreamStatus: 401,
        })
      if (mode === 'temporary' && seen.length === 3)
        throw Object.assign(Error('timeout'), { name: 'AbortError' })
      if (mode === 'bad')
        return JSON.stringify({
          choices: [{ message: { content: 'missing json' } }],
        })
      return JSON.stringify({
        choices: [
          {
            message: {
              content: [
                {
                  type: 'text',
                  text:
                    '<think>hidden {}</think> 结果如下：' +
                    JSON.stringify({ title: '参观展览', start: '13:00' }),
                },
              ],
            },
          },
        ],
      })
    },
    env,
    (n) => n - 1,
  )
  const ask = () =>
    service.analyze({
      text: '明天下午1点出发到科技馆参观展览 科普展活动',
    })
  assert.equal((await ask()).start, '13:00')
  assert.deepEqual(seen, ['one', 'two', 'three', 'three'])
  for (const [cause, match, n] of [
    ['unavailable', /没有可用的模型渠道/, 3],
    ['auth', /授权失败/, 3],
    ['bad', /返回内容无法识别/, 4],
  ]) {
    mode = cause
    seen.length = 0
    await assert.rejects(
      ask(),
      (err) =>
        err.status === 502 &&
        match.test(err.message) &&
        !err.message.includes('sensitive'),
    )
    assert.equal(seen.length, n)
  }
  db.close()
})

test('one-hour AI defaults respect explicit times and same-day limits', async () => {
  const db = new DatabaseSync(':memory:')
  let data
  const service = analysisService(
    (s) => db.prepare(s),
    async () =>
      JSON.stringify({
        choices: [
          {
            message: {
              content: JSON.stringify({ title: '社区活动', ...data }),
            },
          },
        ],
      }),
    {
      CALENDAR_SECRET: randomBytes(32).toString('hex'),
      ANALYSIS_MODELS: 'test',
      ANALYSIS_API_KEY: 'test-key',
      ANALYSIS_API_URL: 'https://example.org',
    },
  )
  for (const [start, end, expected, auto] of [
    ['15:00', undefined, '16:00', true],
    ['09:25', '', '10:25', true],
    ['00:05', null, '01:05', true],
    ['22:59', '', '23:59', true],
    ['23:00', '', '', true],
    ['23:35', '', '', true],
    ['15:00', '17:40', '17:40', false],
    ['22:30', '00:10', '00:10', false],
    ['', '', '', false],
  ]) {
    data = { start, end }
    const result = await service.analyze({ text: '时间测试' })
    assert.equal(result.end, expected)
    assert.equal(result.autoEnd, auto)
  }
  db.close()
})

import { layoutDay, beijingClock } from './src/timeline.js'
test('day layout reuses free columns, splits only overlapping groups and sorts by start', () => {
  const times = [
    ['15:00', '16:00'],
    ['10:00', '11:00'],
    ['09:00', '12:00'],
    ['10:05', '10:10'],
    ['11:00', '11:30'],
    ['12:00', '12:01'],
  ]
  const { items, maxColumns } = layoutDay(
    times.map(([start, end]) => ({ start, end })),
  )
  assert.equal(maxColumns, 3)
  assert.deepEqual(
    items.map((x) => x.column),
    [0, 1, 2, 1, 0, 0],
  )
  assert.deepEqual(
    items.map((x) => x.group.columns.length),
    [3, 3, 3, 3, 1, 1],
  )
  assert.equal(layoutDay([]).items.length, 0)
})

test('Beijing clock crosses midnight independently of browser timezone', () => {
  assert.deepEqual(beijingClock(Date.parse('2026-12-19T15:59:59Z')), {
    date: '2026-12-19',
    time: '23:59',
    minute: 1439,
  })
  assert.deepEqual(beijingClock(Date.parse('2026-12-19T16:00:00Z')), {
    date: '2026-12-20',
    time: '00:00',
    minute: 0,
  })
})

test('activity links, one score per browser, comment ownership and pagination', async (t) => {
  const { call, id, event, alice, bob } = await setup(t)
  event.day = '2001-12-20'
  const link = { title: '录音', url: 'https://example.org' }
  await call(
    'events',
    'POST',
    { ...event, links: [link, { url: 'javascript:alert(1)' }] },
    400,
  )
  assert.equal(
    (await call('events?from=2001-12-01&to=2001-12-31')).events.length,
    0,
  )
  const a = await call('events', 'POST', { ...event, links: [link] })
  const path = 'events/' + a.id
  const send = (
    suffix,
    method = 'GET',
    body,
    status = 200,
    cookie = alice,
    ip,
  ) => call(path + '/' + suffix, method, body, status, ip, cookie)
  const first = await send('feedback')
  assert.equal(first.links[0].title, '录音')
  const row = first.links[0],
    target = 'links/' + row.id
  await send('links', 'POST', { url: 'https://example.org/' }, 409)
  await send('links', 'POST', { url: 'https://user:pwd@example.org' }, 400)
  await send('links', 'POST', { url: 'file:///tmp/foo' }, 400)
  await send('links', 'POST', { url: 'https://example.org/audio' })
  const changed = await send(target, 'PUT', { ...row, title: '讲义' }, 200, bob)
  assert.equal(changed.links[0].title, '讲义')
  await send(target, 'DELETE', { version: 1 }, 409)
  assert.equal((await send(target, 'DELETE', { version: 2 })).links.length, 1)
  await send('rating', 'PUT', { score: 3 }, 400, '')
  for (const score of [0, 6, 1.1, '5'])
    await send('rating', 'PUT', { score }, 400)
  await send('rating', 'PUT', { score: 5 })
  await send('rating', 'PUT', { score: 2 })
  assert.deepEqual(
    (await send('rating', 'PUT', { score: 5 }, 200, bob)).rating,
    { mine: 5, average: 3.5, count: 2 },
  )
  assert.equal((await send('feedback')).rating.mine, 2)
  assert.deepEqual((await send('rating', 'DELETE', {})).rating, {
    mine: null,
    count: 1,
    average: 5,
  })
  await send('comments', 'POST', { text: ' ' }, 400)
  const c = (await send('comments', 'POST', { text: '<hello>' })).comments[0]
  assert.ok(c.mine)
  assert.equal(c.name, '')
  assert.ok(!('visitor' in c))
  assert.equal(
    (await send('feedback', 'GET', undefined, 200, bob)).comments[0].mine,
    false,
  )
  const comment = 'comments/' + c.id
  for (const m of ['PUT', 'DELETE']) await send(comment, m, c, 403, bob)
  const edited = await send(comment, 'PUT', {
    ...c,
    name: '访客甲',
    text: '赞',
  })
  assert.equal(edited.comments[0].text, '赞')
  await send(comment, 'DELETE', c, 409)
  assert.equal((await send(comment, 'DELETE', { version: 2 })).total, 0)
  for (let i = 0; i < 21; i++)
    await send('comments', 'POST', { text: String(i) }, 200, id(), '192.0.2.6')
  const page = await send('feedback')
  assert.equal(page.comments.length, 20)
  assert.equal(page.total, 21)
  assert.equal(
    (await send('feedback?before=' + page.next)).comments[0].text,
    '0',
  )
  await call('events', 'POST', event, 409)
  const b = await call('events', 'POST', { ...event, title: '另一场' })
  assert.deepEqual(await call('events/' + b.id + '/feedback'), {
    links: [],
    rating: { count: 0, average: null, mine: null },
    comments: [],
    total: 0,
    next: null,
  })
  const updated = await call(path, 'PUT', { ...a, title: '新标题' })
  assert.deepEqual(await send('feedback'), page)
  await call(path, 'DELETE', updated)
  await send('feedback', 'GET', undefined, 404)
  await send('comments', 'POST', { text: '赞' }, 404)
})

test('Beijing event boundaries and changes to the scheduled time', async (t) => {
  const { event, call } = await setup(t)
  const phase = (time) =>
    eventPhase(event, Date.parse(event.day + 'T' + time + 'Z'))
  assert.equal(phase('04:59:59'), 'upcoming')
  assert.equal(phase('05:00:00'), 'live')
  assert.equal(phase('07:59:59'), 'live')
  assert.equal(phase('08:00:00'), 'ended')
  const a = await call('events', 'POST', event)
  const path = 'events/' + a.id
  await call(path + '/rating', 'PUT', { score: 4 }, 409)
  await call(path + '/vote', 'PUT', { mine: true, name: '小林' })
  await call(path + '/comments', 'POST', { text: '可以现场参加吗？' })
  await call(path, 'PUT', { ...a, day: '2001-12-10' })
  await call(path + '/vote', 'PUT', { mine: true, name: '小林' }, 409)
  const result = await call(path + '/rating', 'PUT', { score: 4 })
  assert.equal(result.rating.average, 4)
  assert.equal(result.comments.length, 1)
})

test('all-time rankings use ratings, tie-breaks, filters, pagination and current event status', async (t) => {
  const { event, call, bob } = await setup(t)
  const list = (qs = '') => call('ranking?' + qs)
  await call('communities', 'POST', { slug: 'sz', name: '深圳' })
  const add = (title, day, extras = {}) =>
    call('events', 'POST', { ...event, title, day, ...extras })
  const a = await add('戏剧', '2001-01-01', { roster: ['不应出现在榜单'] })
  const b = await add('音乐', '2020-12-22', { community: 'sz', tags: ['音乐'] })
  const c = await add('AI 读书会', '2021-01-05', { description: '阅读分享' })
  const d = await add('户外', '2002-05-10')
  const e = await add('分享', '2003-01-02')
  await add('未来活动', '2099-01-01')
  assert.deepEqual(
    (await list()).items.map((x) => x.id),
    [c.id, b.id, e.id, d.id, a.id],
  )
  const rate = (ev, score, cookie) =>
    call(
      'events/' + ev.id + '/rating',
      'PUT',
      { score },
      200,
      undefined,
      cookie,
    )
  await rate(a, 5)
  await rate(b, 5)
  await rate(b, 3, bob)
  await rate(c, 4)
  await rate(d, 4)
  const r = await list()
  assert.equal(r.total, 5)
  assert.equal(r.ranked, 4)
  assert.deepEqual(
    r.items.map((x) => [x.id, x.average, x.votes, x.rank]),
    [
      [a.id, 5, 1, 1],
      [b.id, 4, 2, 2],
      [c.id, 4, 1, 3],
      [d.id, 4, 1, 4],
      [e.id, null, 0, null],
    ],
  )
  assert(!JSON.stringify(r).includes('不应出现在榜单'))
  assert.deepEqual(
    (await list('community=demo&tag=分享')).items.map((i) => i.id),
    [a.id, c.id, d.id, e.id],
  )
  assert.equal((await list('q=ai')).items[0].id, c.id)
  assert.equal((await list('q=深圳')).items[0].id, b.id)
  assert.equal((await list('q=阅读')).total, 1)
  assert.equal((await list('q=无匹配')).total, 0)
  await rate(a, 1)
  assert.equal((await list()).items[0].id, b.id)
  await call('events/' + b.id + '/rating', 'DELETE', {})
  assert.equal((await list()).items[0].id, c.id)
  await call('events/' + d.id, 'DELETE', d)
  await call('events/' + c.id, 'PUT', { ...c, day: '2099-06-01' })
  assert.equal((await list()).total, 3)
  for (let i = 0; i < 20; i++)
    await call(
      'events',
      'POST',
      { ...event, day: '2000-01-01', title: '其他' + i },
      200,
      '192.0.2.' + (i + 10),
    )
  const page = await list('page=2')
  assert.equal(page.pages, 2)
  assert.equal(page.items.length, 3)
  assert.equal((await list('page=999')).page, 2)
  await call('ranking?page=-1', 'GET', undefined, 400)
})

import { imageService } from './images.mjs'
import { failureType, upstreamError } from './diagnostics.mjs'
test('per-model tests run one fixed example, without fallback, secrets or image cache', async (t) => {
  const db = new DatabaseSync(':memory:')
  const sql = (s) => db.prepare(s)
  const previous = process.env.CALENDAR_SECRET
  process.env.CALENDAR_SECRET = randomBytes(32).toString('hex')
  t.after(() => {
    db.close()
    if (previous === undefined) delete process.env.CALENDAR_SECRET
    else process.env.CALENDAR_SECRET = previous
  })
  db.exec('CREATE TABLE usage(stamp INTEGER,visitor TEXT)')
  const seen = []
  const settings = {}
  for (const kind of ['IMAGE', 'ANALYSIS']) {
    settings[kind + '_API_KEY'] = 'secret-key'
    settings[kind + '_API_URL'] = 'https://example.org'
    settings[kind + '_MODELS'] = 'secret-a,secret-b,secret-c'
  }
  const call = async (url, key, payload) => {
    assert.equal(key, 'secret-key')
    assert(!JSON.stringify(payload).includes('user-input'))
    seen.push(payload.model)
    if (payload.model === 'secret-b')
      throw upstreamError(503, {
        error: {
          code: 'model_not_found',
          message: 'secret-key https://example.org',
        },
      })
    if (payload.model === 'secret-c') return '{}'
    return JSON.stringify(
      payload.messages
        ? { choices: [{ message: { content: '{"title":"读书会"}' } }] }
        : {
            data: [
              {
                b64_json: Buffer.from([137, 80, 78, 71, 1]).toString('base64'),
              },
            ],
          },
    )
  }
  for (const image of [false, true]) {
    const service = (image ? imageService : analysisService)(
      sql,
      call,
      settings,
    )
    const probe = (body) =>
      image ? service.test('ip', body) : service.test(body)
    const config = {
      name: '社区测试',
      key: 'secret-key',
      url: 'https://example.org',
      model: 'secret-a,secret-b,secret-c',
    }
    const shared = service.providers(null, 'POST', config)
    const first = service.catalog()[0]
    assert.equal(first.sharer, '社区管理员')
    assert.deepEqual(
      service.catalog().map((r) => r.models),
      [
        ['secret-a'],
        ['secret-b'],
        ['secret-c'],
        ['secret-a'],
        ['secret-b'],
        ['secret-c'],
      ],
    )
    for (const provider of [
      service.catalog()[1].id,
      'private',
      shared.ids[1],
    ]) {
      const body = {
        provider,
        text: 'user-input',
        ...(provider === 'private'
          ? config
          : { model: 'user-input', key: 'bad' }),
      }
      seen.length = 0
      await assert.rejects(probe({ ...body, position: 4 }), { status: 400 })
      const result = await probe({
        ...body,
        position: provider === 'private' ? 2 : 1,
      })
      assert.deepEqual(seen, ['secret-b'])
      assert.equal(result.ok, false)
      assert.equal(result.status, 503)
      assert.equal(result.kind, 'unavailable')
      assert(!/secret|example\.org/.test(JSON.stringify(result)))
    }
    const good = await probe({ provider: first.id, position: 1 })
    assert.equal(good.ok, true)
    assert.equal(good.status, 200)
    const invalid = await probe({ provider: 'private', ...config, position: 3 })
    assert.equal(invalid.kind, image ? 'image' : 'format')
    if (image) {
      await assert.rejects(probe({ provider: first.id, position: 1 }), {
        status: 429,
      })
      assert.equal(sql('SELECT count(*) n FROM usage').get().n, 3)
    } else {
      seen.length = 0
      await service.analyze({
        provider: 'private',
        ...config,
        model: 'secret-b,secret-a',
        text: '读书会',
      })
      assert.deepEqual(seen, ['secret-b', 'secret-a'])
    }
  }
})
test('provider errors keep actionable categories only', () => {
  for (const [status, code, kind] of [
    [401, '', 'auth'],
    [403, '', 'permission'],
    [429, '', 'rate'],
    [429, 'insufficient_quota', 'quota'],
    [503, 'model_not_found', 'unavailable'],
    [200, 'invalid_api_key', 'auth'],
    [404, '', 'endpoint'],
    [504, '', 'timeout'],
    [502, '', 'server'],
  ]) {
    assert.equal(failureType(upstreamError(status, { error: { code } })), kind)
  }
  assert.equal(failureType({ code: 'ENOTFOUND' }), 'dns')
  assert.equal(failureType({ code: 'CERT_HAS_EXPIRED' }), 'tls')
})
test('model catalog and tests enforce provider and position on both routes', async (t) => {
  const { call } = await setup(t)
  for (const path of ['analysis-providers', 'providers']) {
    const config = {
      name: '测试',
      url: 'https://example.org',
      key: 'secret',
      model: 'private-a，private-b',
    }
    config.sharer = '署名'
    const item = await call(path, 'POST', config)
    assert.equal(item.sharer, '署名')
    assert.deepEqual(await call(path + '?models=1'), [
      ...item.ids.map((id, i) => ({
        id,
        sharer: '署名',
        modelCount: 1,
        models: ['private-' + (i ? 'b' : 'a')],
      })),
    ])
    await call(path + '/test', 'POST', { provider: item.id, position: 3 }, 400)
    await call(
      path + '/test',
      'POST',
      { provider: 'private', ...config, position: 0 },
      400,
    )
    await call(
      path + '/test',
      'POST',
      { provider: 'missing', position: 1 },
      404,
    )
    await call(
      path + '/test',
      'POST',
      { provider: 'private', ...config, url: 'https://127.0.0.1', position: 1 },
      400,
    )
  }
})

test('short shared relay fails over quickly, single probes never fall back', async (t) => {
  const timeouts = []
  const original = AbortSignal.timeout
  t.mock.method(AbortSignal, 'timeout', (ms) => {
    timeouts.push(ms)
    return original(ms)
  })
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const service = analysisService(
    (s) => db.prepare(s),
    async (url, key, { model }) => {
      if (model !== 'c') throw Object.assign(Error(), { name: 'AbortError' })
      return JSON.stringify({
        choices: [{ message: { content: '{"title":"读书会"}' } }],
      })
    },
    {
      CALENDAR_SECRET: randomBytes(32).toString('hex'),
      ANALYSIS_MODELS: 'a,b,c',
      ANALYSIS_API_KEY: 'fake',
      ANALYSIS_API_URL: 'https://example.org',
    },
    (n) => n - 1,
  )
  await service.analyze({ text: '明天下午读书会' })
  await service.analyze({ text: '长'.repeat(501) })
  assert.equal(
    (await service.test({ provider: service.catalog()[1].id, position: 1 }))
      .kind,
    'timeout',
  )
  assert.deepEqual(timeouts, [12000, 12000, 75000, 35000, 35000, 75000, 20000])
})

test('shared migration persists once, names are public and editing the sharer preserves credentials', async (t) => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const sql = (s) => db.prepare(s)
  db.exec(
    'CREATE TABLE analysis_providers(id TEXT PRIMARY KEY,name TEXT UNIQUE,secret BLOB)',
  )
  const settings = {
    CALENDAR_SECRET: randomBytes(32).toString('hex'),
    ANALYSIS_API_KEY: 'example-key',
    ANALYSIS_API_URL: 'https://example.com',
    ANALYSIS_MODELS: 'one,two,three,deepseek-v4.1-flash',
  }
  const open = () =>
    analysisService(
      sql,
      async (url, key, { model }) => {
        assert.equal(key, settings.ANALYSIS_API_KEY)
        assert.equal(model, 'deepseek-v4.1-flash')
        return '{"choices":[{"message":{"content":"{\\"title\\":\\"ok\\"}"}}]}'
      },
      settings,
    )
  const service = open()
  const row = service.catalog()[0]
  assert.deepEqual(
    service.catalog().flatMap((r) => r.models),
    settings.ANALYSIS_MODELS.split(','),
  )
  assert.equal(row.sharer, '社区管理员')
  assert(!JSON.stringify(row).includes('example'))
  service.providers(row.id, 'PUT', {
    name: '分享',
    sharer: '小明',
    renameOnly: true,
  })
  assert.equal(open().catalog()[0].sharer, '小明')
  assert(
    (await open().test({ provider: service.catalog()[3].id, position: 1 })).ok,
  )
  service.providers(row.id, 'DELETE', {})
  assert.equal(open().catalog().length, 3)
  for (const r of open().catalog()) service.providers(r.id, 'DELETE', {})
  assert.deepEqual(open().catalog(), [])
  await assert.rejects(open().analyze({ text: '测试' }), { status: 503 })
})

test('personal then shuffled shared fallback keeps provider keys separate, with one image quota charge', async (t) => {
  for (const image of [false, true]) {
    const db = new DatabaseSync(':memory:')
    t.after(() => db.close())
    db.exec(`CREATE TABLE usage(stamp INTEGER,visitor TEXT);
      CREATE TABLE covers(event TEXT PRIMARY KEY,version INTEGER,image BLOB);
      CREATE TABLE events(id TEXT,version INTEGER,deleted INTEGER);
      INSERT INTO events VALUES('id1',1,0)`)
    const seen = []
    const settings = { CALENDAR_SECRET: randomBytes(32).toString('hex') }
    const service = (image ? imageService : analysisService)(
      (s) => db.prepare(s),
      async (url, key, json) => {
        const name = json.model
        seen.push([name, key, new URL(url).hostname])
        if (seen.length < 4)
          throw upstreamError(503, { error: { code: 'model_not_found' } })
        return JSON.stringify(
          image
            ? { data: [{ b64_json: 'iVBORw==' }] }
            : {
                choices: [
                  { message: { content: JSON.stringify({ title: '读书会' }) } },
                ],
              },
        )
      },
      settings,
    )
    const entry = (name) => ({
      name,
      url: 'https://' + name + '.example.org',
      model: name,
      key: 'credential-' + name,
    })
    for (const name of ['alpha', 'beta', 'gamma'])
      service.providers(null, 'POST', { ...entry(name), sharer: '测试' })
    const body = { provider: 'private', ...entry('mine'), text: '读书会' }
    if (image)
      await service.cover(
        {
          id: 'id1',
          version: 1,
          title: '读书会',
          tags: [],
          description: '测试',
        },
        'ip',
        body,
      )
    else await service.analyze(body)
    assert.equal(seen[0][0], 'mine')
    assert.deepEqual(seen.map((x) => x[0]).sort(), [
      'alpha',
      'beta',
      'gamma',
      'mine',
    ])
    for (const [name, key, host] of seen) {
      assert.equal(key, 'credential-' + name)
      assert.equal(host, name + '.example.org')
    }
    assert.equal(
      db.prepare('SELECT count(*) n FROM usage').get().n,
      image ? 1 : 0,
    )
  }
})

test('legacy covers are reused for the original shared configuration only', async (t) => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  db.exec(`CREATE TABLE covers(event TEXT PRIMARY KEY,version INTEGER,image BLOB);
    INSERT INTO covers VALUES ('one',1,x'89504E47');
    CREATE TABLE usage(stamp INTEGER,visitor TEXT);
    CREATE TABLE events(id TEXT,version INTEGER,deleted INTEGER);
    INSERT INTO events VALUES ('one',1,0)`)
  const settings = {
    CALENDAR_SECRET: randomBytes(32).toString('hex'),
    IMAGE_API_KEY: 'test-key',
    IMAGE_API_URL: 'https://example.com',
    IMAGE_MODELS: 'first',
  }
  let calls = 0
  const service = imageService(
    (s) => db.prepare(s),
    async () => {
      calls++
      return JSON.stringify({ data: [{ b64_json: 'iVBORw==' }] })
    },
    settings,
  )
  const e = {
    id: 'one',
    version: 1,
    title: '阅读',
    description: '简介',
    tags: [],
  }
  await service.cover(e, 'ip', {})
  assert.equal(calls, 0)
  const item = service.catalog()[0]
  assert.equal(item.sharer, '社区管理员')
  service.providers(item.id, 'PUT', {
    name: item.name,
    key: 'replaced-key',
    model: 'second',
    url: 'https://example.org',
  })
  await service.cover(e, 'ip', {})
  assert.equal(calls, 1)
  assert.equal(service.catalog().length, 1)
})

for (const api of ['providers', 'analysis-providers'])
  test(
    api + ' accepts unnamed overlapping model lists beyond 500 characters',
    async (t) => {
      const { call } = await setup(t)
      const models = Array.from({ length: 50 }, (_, i) => 'model-long-' + i)
      const input = {
        key: 'mock-credential',
        url: 'https://example.org',
        model: models.join(', ') + '， model-long-3\n',
      }
      const first = await call(api, 'POST', { ...input, sharer: '小林' })
      const second = await call(api, 'POST', input)
      assert.notEqual(first.id, second.id)
      assert.equal(second.sharer, '')
      assert.deepEqual(
        await call(api + '?models=1'),
        [first, second].flatMap((p) =>
          p.ids.map((id, i) => ({
            id,
            sharer: p.sharer,
            models: [models[i]],
            modelCount: 1,
          })),
        ),
      )
      await call(api + '/' + first.id, 'DELETE', {})
      assert.equal((await call(api)).length, 99)
      await call(
        api + '/' + second.id,
        'PUT',
        { ...input, model: 'bad,batch' },
        400,
      )
      await call(api + '/' + second.id, 'PUT', {
        keepCredentials: true,
        model: 'added',
        sharer: '新名字',
      })
      const entries = await call(api + '?models=1')
      assert.deepEqual(entries.find((r) => r.id === second.id).models, [
        'added',
      ])
      assert.deepEqual(entries.find((r) => r.id === second.ids[1]).models, [
        models[1],
      ])
      assert.deepEqual(
        entries.find((r) => r.id === first.ids[1]).sharer,
        '小林',
      )
      await call(api, 'POST', { ...input, model: ' ,，\n  ' }, 400)
    },
  )
test('private and shared image and analysis providers honor high model positions and stop on success', async (t) => {
  const models = Array.from({ length: 40 }, (_, i) => 'catalog-model-' + i)
  const config = {
    model: models.join('，\n'),
    key: 'test-credential',
    url: 'https://example.org',
  }
  for (const image of [false, true]) {
    const db = new DatabaseSync(':memory:')
    t.after(() => db.close())
    db.exec(
      'CREATE TABLE usage(stamp INTEGER,visitor TEXT);CREATE TABLE covers(event TEXT PRIMARY KEY,version INTEGER,image BLOB);CREATE TABLE events(id TEXT,version INTEGER,deleted INTEGER)',
    )
    const seen = []
    const service = (image ? imageService : analysisService)(
      (s) => db.prepare(s),
      async (url, key, { model }) => {
        seen.push(model)
        if (model !== models[38])
          throw upstreamError(503, { error: { code: 'model_not_found' } })
        return JSON.stringify(
          image
            ? { data: [{ b64_json: 'iVBORw==' }] }
            : {
                choices: [
                  { message: { content: JSON.stringify({ title: '成功' }) } },
                ],
              },
        )
      },
      { CALENDAR_SECRET: randomBytes(32).toString('hex') },
      (n) => n - 1,
    )
    const row = service.providers(null, 'POST', config)
    for (const body of [
      { ...config, provider: 'private' },
      { provider: row.id },
    ]) {
      seen.length = 0
      const probe =
        body.provider === 'private'
          ? { ...body, position: 39 }
          : { provider: row.ids[38], position: 1 }
      assert(
        (await (image ? service.test('ip', probe) : service.test(probe))).ok,
      )
      assert.deepEqual(seen, [models[38]])
      seen.length = 0
      if (image)
        await service.cover(
          {
            id: 'one',
            version: 1,
            title: '阅读',
            description: '简介',
            tags: [],
          },
          'ip',
          body,
        )
      else await service.analyze({ ...body, text: '阅读' })
      assert.deepEqual(seen, models.slice(0, 39))
    }
  }
})

test('editing, testing and removing one model leaves sibling credentials intact after restart', async (t) => {
  for (const image of [true, false]) {
    const db = new DatabaseSync(':memory:')
    t.after(() => db.close())
    db.exec('CREATE TABLE usage(stamp INTEGER,visitor TEXT)')
    const seen = []
    const settings = { CALENDAR_SECRET: randomBytes(32).toString('hex') }
    const open = () =>
      (image ? imageService : analysisService)(
        (s) => db.prepare(s),
        async (url, key, { model }) => {
          seen.push([new URL(url).hostname, key, model])
          return JSON.stringify(
            image
              ? { data: [{ b64_json: 'iVBORw==' }] }
              : { choices: [{ message: { content: '{"title":"读书"}' } }] },
          )
        },
        settings,
      )
    const service = open()
    const {
      ids: [first, second],
    } = service.providers(null, 'POST', {
      key: 'original-key',
      url: 'https://example.org',
      model: 'alpha,beta',
      sharer: '小林',
    })
    service.providers(first, 'PUT', {
      keepCredentials: true,
      model: 'renamed',
      sharer: '小王',
    })
    const probe = async (provider) => {
      const body = { provider, position: 1 }
      const instance = open()
      assert(
        (await (image ? instance.test('ip', body) : instance.test(body))).ok,
      )
    }
    await probe(first)
    service.providers(first, 'PUT', {
      key: 'replacement-key',
      url: 'https://example.net',
      model: 'third',
    })
    await probe(first)
    service.providers(first, 'DELETE', {})
    await probe(second)
    assert.deepEqual(seen, [
      ['example.org', 'original-key', 'renamed'],
      ['example.net', 'replacement-key', 'third'],
      ['example.org', 'original-key', 'beta'],
    ])
    assert.deepEqual(open().catalog(), [
      { id: second, sharer: '小林', models: ['beta'], modelCount: 1 },
    ])
  }
})

test('random selection reuses a cached cover, explicit model selection generates its own', async (t) => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  db.exec(
    "CREATE TABLE usage(stamp INTEGER,visitor TEXT);CREATE TABLE covers(event TEXT PRIMARY KEY,version INTEGER,image BLOB);CREATE TABLE events(id TEXT,version INTEGER,deleted INTEGER);INSERT INTO events VALUES ('one',1,0)",
  )
  const seen = []
  const service = imageService(
    (s) => db.prepare(s),
    async (_, key, { model }) => {
      seen.push(model)
      return JSON.stringify({ data: [{ b64_json: 'iVBORw==' }] })
    },
    { CALENDAR_SECRET: randomBytes(32).toString('hex') },
    () => 0,
  )
  const { ids } = service.providers(null, 'POST', {
    key: 'original-key',
    url: 'https://example.org',
    model: 'alpha,beta',
  })
  const e = {
    id: 'one',
    version: 1,
    title: '阅读',
    description: '简介',
    tags: [],
  }
  for (const provider of [ids[0], 'shared', ids[1]])
    await service.cover(e, 'ip', { provider })
  assert.deepEqual(seen, ['alpha', 'beta'])
})

test('public transfer previews, rolls back errors, preserves records and skips existing events', async (t) => {
  const a = await setup(t),
    b = await setup(t)
  const e = await a.call('events', 'POST', {
    ...a.event,
    roster: ['甲'],
    links: [{ title: '资料', url: 'https://example.org' }],
  })
  const path = 'events/' + e.id
  await a.call(path + '/vote', 'PUT', { mine: true, name: '乙' })
  await a.call(path, 'PUT', { ...e, day: '2020-01-01' })
  await a.call(path + '/comments', 'POST', { text: '很棒' })
  await a.call(path + '/rating', 'PUT', { score: 5 })
  const data = await a.call('transfer', 'POST', {
    action: 'export',
    slug: a.event.community,
    people: true,
    art: true,
  })
  assert.equal(data.events.length, 1)
  assert(!JSON.stringify(data).includes('visitor'))
  const send = (action, data, status = 200) =>
    b.call('transfer', 'POST', { action, data }, status)
  assert.equal((await send('preview', data)).added, 1)
  await b.call(path, 'GET', undefined, 404)
  await send('import', { ...data, events: [...data.events, {}] }, 400)
  await b.call(path, 'GET', undefined, 404)
  assert.equal((await send('import', data)).added, 1)
  assert.equal((await send('import', data)).duplicate, 1)
  assert.deepEqual((await b.call(path)).participants, ['甲', '乙'])
  assert.deepEqual(
    await b.call('transfer', 'POST', {
      action: 'export',
      slug: '',
      people: true,
      art: true,
    }),
    data,
  )
  data.events[0].title = '修改'
  assert.equal((await send('import', data)).conflict, 1)
  assert.equal((await b.call(path)).title, e.title)
})
test('接龙识别不吞掉名单后的通知，不把分享提纲当名单', () => {
  assert.deepEqual(
    splitRelay('#接龙\n明晚七点分享会\n1. 嘉宾介绍\n2. 圆桌问答').names,
    [],
  )
  assert.deepEqual(
    splitRelay('#接龙\n读书会\n1 小甲\n2 小乙\n\n补充：请带一本书'),
    { text: '读书会\n补充：请带一本书', names: ['小甲', '小乙'], host: '小甲' },
  )
})

test('接龙分离跨行备注，缺号不允许覆盖名单，议程不变成姓名', () => {
  const r = splitRelay(
    '#接龙\n读书会\n1. 小齐\n2. 小东\n我会带书\n3. 小西\n4. 小南',
  )
  assert.deepEqual(r.names, ['小齐', '小东', '小西', '小南'])
  assert.equal(r.text, '读书会')
  assert.equal(r.review, true)
  assert.ok(splitRelay('1. 甲\n3. 乙').warning)
  assert.equal(
    splitRelay('#接龙\n读书会\n1. 甲\n2. 乙 可以带朋友吗？').text,
    '读书会',
  )
  assert.deepEqual(
    splitRelay('读书分享会 19:00\n1. 认识作者\n2. 精读章节\n3. 讨论感想').names,
    [],
  )
  assert.ok(splitRelay('活动\n1. 甲\n2. 乙\n1. 自带水杯\n2. 凭票入场').warning)
})
test('重复活动在新增或编辑时提示，排行榜的标签限定当前社区', async (t) => {
  const { call, event } = await setup(t)
  await call('events', 'POST', event)
  await call('events', 'POST', { ...event, host: '甲' }, 409)
  const other = await call('events', 'POST', { ...event, location: '二楼' })
  await call('events/' + other.id, 'PUT', { ...other, location: '' }, 409)
  await call('communities', 'POST', { slug: 'other', name: '另一个社区' })
  await call('events', 'POST', { ...event, community: 'other', tags: ['独有'] })
  assert.deepEqual(
    (await call('ranking?community=' + event.community)).tags,
    event.tags,
  )
})
test('跨站累积超过 50 条资料可以迁移，同包的历史重名活动保留，导出前检查数量', async (t) => {
  const { call, event, dir } = await setup(t)
  const b = await setup(t)
  const e = await call('events', 'POST', event)
  const db = new DatabaseSync(join(dir, 'events.db'))
  try {
    const stmt = db.prepare(
      "INSERT INTO event_links(event,title,url) VALUES(?,'记录',?)",
    )
    for (let i = 0; i < 52; i++) stmt.run(e.id, 'https://example.org/' + i)
    db.prepare(
      'INSERT INTO events(id,day,version,content) SELECT ?,day,version,content FROM events WHERE id=?',
    ).run('f86c3d9a-aaaa-4444-bbbb-111112222233', e.id)
    const pack = await call('transfer', 'POST', { action: 'export', slug: '' })
    const stats = await b.call('transfer', 'POST', {
      action: 'import',
      data: pack,
    })
    assert.equal(stats.added, 2)
    assert.equal(stats.similar, 1)
    assert.equal(
      (await b.call('events/' + e.id + '/feedback')).links.length,
      52,
    )
    db.exec(
      "WITH RECURSIVE s(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM s WHERE i<500) INSERT INTO communities SELECT 'c'||i,'社区'||i FROM s",
    )
    await call('transfer', 'POST', { action: 'export', slug: '' }, 400)
  } finally {
    db.close()
  }
})

import { shareRange, shortcuts } from './src/shareRange.js'

test('share periods cover Monday to Sunday, custom spans, year boundaries and leap months', () => {
  assert.deepEqual(shortcuts('2027-01-03').slice(1), [
    ['本周', '2026-12-28', '2027-01-03'],
    ['上周', '2026-12-21', '2026-12-27'],
    ['本月', '2027-01-01', '2027-01-31'],
    ['上月', '2026-12-01', '2026-12-31'],
  ])
  assert.ok(shareRange('2024-02-01', '2024-02-29').fullMonth)
  assert.ok(shareRange('2026-12-28', '2027-01-03').week)
  assert.ok(shareRange('2026-12-31', '2026-12-31').daily)
  const custom = shareRange('2026-12-31', '2027-02-03')
  assert.ok(custom.custom)
  assert.equal(custom.title, '2026年12月31日 – 2027年2月3日')
  for (const start of ['', '2026-02-29', '2027-03-01', '2024-01-01'])
    assert.ok(shareRange(start, '2027-02-03').error)
})

test('public subscriptions allow cross-origin reads only, exclude names and match exported scores', async (t) => {
  const { call, event, bob, port } = await setup(t)
  const a = await call('events', 'POST', {
    ...event,
    day: '2020-01-01',
    roster: ['甲'],
  })
  const b = await call('events', 'POST', { ...event, day: '2020-03-01' })
  await call('communities', 'POST', { name: '其他社区', slug: 'other' })
  await call('events', 'POST', { ...event, community: 'other', day: b.day })
  const path = 'events/' + a.id
  await call(path + '/rating', 'PUT', { score: 5 })
  await call(path + '/rating', 'PUT', { score: 4 }, 200, '192.0.2.1', bob)
  await call(path + '/comments', 'POST', { text: '不属于订阅内容' })
  const query =
    'v1/events?from=' + a.day + '&to=' + b.day + '&community=' + event.community
  const result = await call(query)
  assert.deepEqual(
    result.events.map((e) => e.id),
    [a.id, b.id],
  )
  const [rated, blank] = result.events
  assert.deepEqual(rated.rating, { average: 4.5, count: 2 })
  assert.deepEqual(blank.rating, { average: null, count: 0 })
  assert.equal(rated.path, '/' + event.community + '/event/' + a.id)
  assert.deepEqual(
    Object.keys(rated).sort(),
    [
      'id',
      'community',
      'communityName',
      'title',
      'day',
      'start',
      'end',
      'location',
      'tags',
      'description',
      'rating',
      'path',
    ].sort(),
  )
  const data = await call('transfer', 'POST', {
    action: 'export',
    slug: event.community,
    people: false,
    art: false,
  })
  assert.deepEqual(
    data.events.map((e) => e.averageRating),
    [4.5, null],
  )
  assert.deepEqual(data.events[0].ratings, [5, 4])
  const base = 'http://127.0.0.1:' + port + '/api/'
  for (const [url, method, status, cors] of [
    [query, 'GET', 200, '*'],
    [query, 'OPTIONS', 204, '*'],
    [query, 'POST', 405, '*'],
    [path, 'GET', 200, null],
  ]) {
    const r = await fetch(base + url, {
      method,
      headers: { 'x-real-ip': '192.0.2.4', origin: 'https://example.org' },
    })
    assert.equal(r.status, status)
    assert.equal(r.headers.get('access-control-allow-origin'), cors)
    assert.equal(r.headers.has('set-cookie'), false)
    if (url === query && method === 'GET')
      assert.deepEqual(await r.json(), result)
  }
  await call('events/' + b.id, 'DELETE', b)
  assert.equal((await call(query)).events.length, 1)
  for (const bad of [
    'from=2020-02-30',
    'from=2020-01-01&to=2021-01-01',
    'page=0',
    'page=2.5',
    'from=2020-03-02&to=2020-01-01',
  ])
    await call('v1/events?' + bad, 'GET', undefined, 400)
  await call('v1/events?community=missing', 'GET', undefined, 404)
})
test('public subscription next link includes dates and community for all pages', async (t) => {
  const { call, dir, event } = await setup(t)
  const db = new DatabaseSync(join(dir, 'events.db'))
  const insert = db.prepare(
    'INSERT INTO events(id,day,version,content) VALUES(?,?,1,?)',
  )
  for (let i = 0; i < 101; i++)
    insert.run(crypto.randomUUID(), event.day, JSON.stringify(event))
  db.close()
  const a = await call(
    'v1/events?from=' + event.day + '&community=' + event.community,
  )
  assert.equal(a.events.length, 100)
  assert.ok(a.next.includes('community=' + event.community))
  const b = await call(a.next.slice(5))
  assert.equal(b.to, a.to)
  assert.equal(b.from, a.from)
  assert.equal(b.next, null)
  assert.equal(new Set([...a.events, ...b.events].map((e) => e.id)).size, 101)
})

test('unmanaged calendar shows the running version and never installs via a web request', async (t) => {
  const { call, port } = await setup(t)
  const state = await call('system/update')
  assert.match(state.current, /^\d+\.\d+\.\d+$/)
  assert.equal(state.enabled, false)
  await call('system/update', 'POST', { action: 'check' }, 403)
  const base = '127.0.0.1:' + port
  for (const [body, status] of [
    [{ action: 'install', version: '2.0.0', url: 'https://example.org' }, 400],
    [{ action: 'install', version: '2.0.0' }, 409],
  ]) {
    const r = await fetch('http://' + base + '/api/system/update', {
      method: 'POST',
      headers: {
        origin: 'https://' + base,
        'x-real-ip': '192.0.2.2',
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
    })
    assert.equal(r.status, status)
  }
})

test('upgrades preserve existing communities without injecting the demo community', async (t) => {
  const { dir, event, call } = await setup(t)
  const db = new DatabaseSync(join(dir, 'events.db'))
  db.prepare(
    "UPDATE communities SET slug='garden', name='花园' WHERE slug=?",
  ).run(event.community)
  db.close()
  const proc = spawn(process.execPath, ['server.mjs'], {
    env: { PATH: process.env.PATH, PORT: '0', DATA_DIR: dir },
  })
  await once(proc.stdout, 'data')
  proc.kill()
  await once(proc, 'exit')
  const result = await call('events?from=2026-06-01&to=2026-06-02')
  assert.deepEqual(
    result.communities.map((c) => c.slug),
    ['garden'],
  )
})
