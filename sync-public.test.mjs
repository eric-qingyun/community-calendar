import assert from 'node:assert/strict'
import dns from 'node:dns/promises'
import { EventEmitter } from 'node:events'
import https from 'node:https'
import { Readable } from 'node:stream'
import test from 'node:test'
import { publicRequest, syncOrigin } from './sync-public.mjs'

const site = 'https://calendar-demo.org'
const publicIP = '93.184.216.34'

test('同步地址仅允许 HTTPS 根域名或社区链接', () => {
  assert.equal(syncOrigin('https://CALENDAR-demo.org:443/book-club/'), site)
  assert.equal(syncOrigin(site + '/'), site)
  assert.equal(
    syncOrigin('https://社区.中国'),
    new URL('https://社区.中国').origin,
  )
  for (const host of [
    '127.0.0.1',
    '[::1]',
    '127.1',
    '0x7f000001',
    'x.localhost',
    'calendar.local',
    'fake.example.org',
    'foo.test',
    'one',
    'a..com',
    'a-.com',
    'user@a.org',
    'a.org:8080',
  ])
    assert.throws(() => syncOrigin('https://' + host), { status: 400 })
  for (const part of [
    '?',
    '#',
    '/x',
    '/api',
    '/assets/',
    '/slug?key',
    '/s1/..',
    '/%2e/',
    '//',
    '\\book',
  ]) {
    assert.throws(() => syncOrigin(site + part), { status: 400 })
  }
  assert.throws(() => syncOrigin('http://calendar-demo.org'), { status: 400 })
})

test('拒绝非公网、混合解析和未支持的端点，不建立连接', async (t) => {
  const request = t.mock.method(https, 'request', () => {
    throw Error()
  })
  let address
  t.mock.method(dns, 'lookup', async () => [{ address: publicIP }, { address }])
  for (address of [
    '127.0.0.1',
    '169.254.169.254',
    '100.100.100.200',
    '168.63.129.16',
    '10.1.2.3',
    '192.168.1.1',
    '172.17.1.3',
    '::1',
    '192.0.2.1',
  ]) {
    await assert.rejects(publicRequest(site, 'info'), /公网/)
  }
  await assert.rejects(publicRequest(site, '../elsewhere'), { status: 400 })
  assert.equal(request.mock.callCount(), 0)
})

function mockPeer(t, response) {
  t.mock.method(dns, 'lookup', async () => [{ address: publicIP, family: 4 }])
  const seen = []
  t.mock.method(https, 'request', (url, options, onResponse) => {
    const req = new EventEmitter()
    req.end = (payload) => {
      seen.push({ url, options, payload })
      const {
        code = 200,
        type = 'application/json; charset=utf-8',
        data = '{}',
      } = response
      onResponse(
        Object.assign(Readable.from([Buffer.from(data)]), {
          statusCode: code,
          headers: { 'content-type': type, location: '/other' },
        }),
      )
    }
    return req
  })
  return seen
}

test('保留 TLS 主机名，固定已校验的地址，令牌只放在授权头', async (t) => {
  const seen = mockPeer(t, { data: '{"ok":true}' })
  assert.deepEqual(
    await publicRequest(site, 'feed', { query: { after: 1 }, token: 'secret' }),
    { ok: true },
  )
  await publicRequest(site, 'handshake', { body: { a: 2 } })
  const [{ url, options }, post] = seen
  assert.equal(url.href, site + '/api/sync/feed?after=1')
  assert.equal(options.headers.Authorization, 'Bearer secret')
  assert.equal(options.agent, false)
  assert.equal(options.rejectUnauthorized, true)
  options.lookup(url.hostname, {}, (err, address) =>
    assert.equal(address, publicIP),
  )
  assert.equal(post.options.method, 'POST')
  assert.equal(post.payload, '{"a":2}')
})

test('不跟随跳转，不回显上游错误，校验响应的类型及大小', async (t) => {
  const response = { code: 302, data: 'not json, secret' }
  const seen = mockPeer(t, response)
  await assert.rejects(publicRequest(site, 'info'), { status: 302 })
  assert.equal(seen.length, 1)
  response.code = 401
  await assert.rejects(
    publicRequest(site, 'feed'),
    (e) => e.status === 401 && !e.message.includes('secret'),
  )
  response.code = 200
  await assert.rejects(publicRequest(site, 'info'), /有效的日历数据/)
  response.type = 'text/html'
  response.data = '{}'
  await assert.rejects(publicRequest(site, 'info'), /有效的日历数据/)
  response.type = 'application/json'
  response.data = ' '.repeat(1024 * 1024 + 1)
  await assert.rejects(publicRequest(site, 'info'), /数据过大/)
})
