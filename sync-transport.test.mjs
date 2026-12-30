import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startSync } from './sync-transport.mjs'

const token = randomBytes(32).toString('hex')
const peer = {
  url: 'https://calendar.example.org',
  token,
  communities: ['demo'],
}
function config(t, peers = [peer], intervalSeconds = 60) {
  const dir = mkdtempSync(join(tmpdir(), 'calendar-sync-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'sync.json')
  writeFileSync(file, JSON.stringify({ peers, intervalSeconds }))
  return { CALENDAR_SYNC_FILE: file }
}

async function get(handler, key = token, method = 'GET') {
  const response = {
    writeHead(code, headers) {
      this.code = code
      assert.match(headers['Cache-Control'], /no-store/)
    },
    end(body) {
      assert.ok(!body.includes(token))
      this.data = JSON.parse(body)
    },
  }
  await handler(
    {
      method,
      url: '/api/sync?since=3',
      headers: { authorization: 'Bearer ' + key },
    },
    response,
  )
  return response
}

test('同步默认关闭，明文远程地址、令牌复用及错误范围均拒绝启动', async (t) => {
  assert.equal((await get(startSync({ env: {} }))).code, 404)
  for (const env of [
    config(t, [{ ...peer, url: 'http://calendar.example.org' }]),
    config(t, [{ ...peer, url: 'https://' + token + '@calendar.example.org' }]),
    config(t, [peer, { ...peer, url: 'https://other.example.org' }]),
    config(t, [{ ...peer, communities: [] }]),
    config(t, [{ ...peer, token: 'weak' }]),
    config(t, [peer], 0),
  ]) {
    assert.throws(
      () => startSync({ env }),
      (e) => !e.message.includes(token),
    )
  }
})

test('凭证只对应一个节点，未授权请求和异常均不暴露数据', async (t) => {
  const other = {
    url: 'http://127.0.0.1:3000',
    token: randomBytes(32).toString('hex'),
    communities: '*',
  }
  const handler = startSync({
    env: config(t, [peer, other]),
    pull() {},
    serve(p, query) {
      if (p.url === peer.url) throw Error(token)
      return { scope: p.communities, ...query }
    },
  })
  t.after(handler.stop)
  assert.equal((await get(handler, 'invalid')).code, 401)
  assert.equal((await get(handler, token, 'POST')).code, 405)
  assert.equal((await get(handler)).code, 400)
  assert.deepEqual((await get(handler, other.token)).data, {
    scope: '*',
    since: '3',
  })
})

test('先回调配置，立即拉取，拒绝跳转和超限响应，不并发拉取同一节点', async (t) => {
  const responses = [
    Response.json({ cursor: '3' }),
    new Response(null, { status: 302 }),
    new Response(new Uint8Array(16 * 1024 * 1024 + 1)),
  ]
  const fetch = t.mock.method(globalThis, 'fetch', async () =>
    responses.shift(),
  )
  let tick, seen, pending
  t.mock.method(globalThis, 'setInterval', (f) => {
    tick = f
    return { unref() {} }
  })
  const calls = []
  startSync({
    env: config(t, [{ ...peer, url: peer.url + '/' }]),
    onConfig(peers) {
      seen = peers
    },
    async pull(p, request) {
      calls.push([seen, p])
      pending = request({ since: '2' })
      await pending.catch(() => {})
    },
  })
  await tick()
  assert.deepEqual(calls, [[[peer], peer]])
  assert.deepEqual(await pending, { cursor: '3' })
  await new Promise((resolve) => setImmediate(resolve))
  const [url, options] = fetch.mock.calls[0].arguments
  assert.equal(String(url), peer.url + '/api/sync?since=2')
  assert.equal(options.headers.Authorization, 'Bearer ' + token)
  assert.equal(options.redirect, 'error')
  await tick()
  await assert.rejects(pending, { status: 302 })
  await tick()
  await assert.rejects(pending, /过大/)
})
