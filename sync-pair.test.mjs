import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { webPairs } from './sync-pair.mjs'

const one = 'https://one.calendar-demo.org'
const two = 'https://two.calendar-demo.org'
const list = [
  { slug: 'demo', name: '示例社区' },
  { slug: 'walk', name: '散步小组' },
]

// Route all server-to-server calls in process, including the callback that
// proves the sender actually requested this pairing. Never make real requests.
function network(t) {
  const sites = new Map()
  const sent = []
  async function request(origin, action, { query, token, body } = {}) {
    const target = sites.get(origin)
    if (!target) throw Object.assign(Error('站点离线'), { status: 502 })
    const message = {
      origin,
      action,
      method: body ? 'POST' : 'GET',
      query,
      token,
      body,
    }
    sent.push(message)
    return target.route(message)
  }
  function site(origin) {
    const db = new DatabaseSync(':memory:')
    t.after(() => db.close())
    db.exec('CREATE TABLE config(key TEXT PRIMARY KEY,value TEXT)')
    function restart() {
      sites.set(
        origin,
        webPairs({
          db,
          sql: (s) => db.prepare(s),
          communities: () => list,
          request,
        }),
      )
    }
    restart()
    return {
      restart,
      call: (action, body) => request(origin, action, { body }),
      peers: () => sites.get(origin).peers(),
    }
  }
  return { a: site(one), b: site(two), request, sites, sent }
}

test('用社区网址发起配对，双方确认后密钥相同，重启保留，公开状态不含凭证', async (t) => {
  const { a, b, request, sent } = network(t)
  assert.deepEqual(await a.call('inspect', { url: two + '/walk' }), {
    url: two,
    suggested: 'walk',
    communities: list,
  })
  const reply = await a.call('connect', { url: two, scope: ['walk'] })
  const challenge = sent.find((x) => x.action === 'handshake' && x.body).token
  const [outgoing] = await a.call('status')
  const [incoming] = await b.call('status')
  assert.equal(outgoing.state, 'pending')
  assert.equal(outgoing.url, two)
  assert.equal(incoming.state, 'incoming')
  assert.equal(incoming.url, one)
  assert.deepEqual(incoming.scope, ['walk'])
  assert.deepEqual(b.peers(), [])
  await assert.rejects(b.call('scope', { id: incoming.id, scope: '*' }), {
    status: 400,
  })
  await assert.rejects(b.call('connect', { url: one, scope: '*' }), {
    status: 409,
  })
  await assert.rejects(
    request(one, 'handshake', { token: challenge, query: { to: two } }),
    { status: 403 },
  )

  await b.call('approve', { id: incoming.id })
  const [local] = a.peers()
  const [remote] = b.peers()
  assert.match(local.token, /^[0-9a-f]{64}$/)
  assert.equal(remote.token, local.token)
  assert.notEqual(local.token, challenge)
  assert.deepEqual(remote.communities, ['walk'])
  for (const value of [
    reply,
    outgoing,
    incoming,
    await a.call('info'),
    await b.call('status'),
  ]) {
    assert.ok(!JSON.stringify(value).includes(local.token))
    assert.ok(!JSON.stringify(value).includes(challenge))
  }
  a.restart()
  b.restart()
  assert.deepEqual(a.peers(), [local])
  assert.deepEqual(b.peers(), [remote])
  await assert.rejects(b.call('approve', { id: incoming.id }), { status: 409 })
  await b.call('scope', { id: incoming.id, scope: '*' })
  assert.equal(b.peers()[0].communities, '*')
  await b.call('scope', { id: incoming.id, scope: ['walk', 'demo', 'walk'] })
  assert.deepEqual(b.peers()[0].communities, ['demo', 'walk'])
  await assert.rejects(b.call('scope', { id: incoming.id, scope: [] }), {
    status: 400,
  })
  assert.deepEqual(b.peers()[0].communities, ['demo', 'walk'])

  await b.call('remove', { id: incoming.id })
  assert.deepEqual(await a.call('status'), [])
  for (const site of [a, b]) {
    site.restart()
    assert.deepEqual(site.peers(), [])
    assert.deepEqual(await site.call('status'), [])
  }
  await b.call('connect', { url: one, scope: '*' })
  await a.call('approve', { id: (await a.call('status'))[0].id })
  assert.equal(a.peers()[0].token, b.peers()[0].token)
  assert.notEqual(a.peers()[0].token, local.token)
})

test('拒绝同站及其别名、无效范围、无效握手与未完成的双向验证', async (t) => {
  const { a, b, request, sites } = network(t)
  const alias = 'https://alias.calendar-demo.org'
  sites.set(alias, sites.get(one))
  for (const url of [one, one + '/walk', alias, two + '/unknown']) {
    await assert.rejects(a.call('connect', { url, scope: '*' }), {
      status: 400,
    })
  }
  for (const scope of [null, 'demo', [], ['*'], ['api'], ['a/b'], [123]]) {
    await assert.rejects(a.call('connect', { url: two, scope }), {
      status: 400,
    })
  }
  await assert.rejects(
    request(two, 'handshake', {
      token: randomBytes(32).toString('hex'),
      body: { from: one },
    }),
    { status: 403 },
  )
  const fake = 'https://other.calendar-demo.org'
  sites.set(fake, {
    route: (msg) => (msg.action === 'info' ? b.call('info') : { ok: true }),
  })
  await assert.rejects(a.call('connect', { url: fake, scope: '*' }), {
    status: 400,
  })
  for (const site of [a, b]) {
    assert.deepEqual(await site.call('status'), [])
    assert.deepEqual(site.peers(), [])
  }
})
