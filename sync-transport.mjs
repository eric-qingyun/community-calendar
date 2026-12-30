import { timingSafeEqual } from 'node:crypto'
import { readFileSync } from 'node:fs'

const maxBytes = 16 * 1024 * 1024

function config(file) {
  let data
  try {
    data = JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    throw Error('无法读取 CALENDAR_SYNC_FILE，请检查文件权限和 JSON 格式')
  }
  const { intervalSeconds = 60, peers } = data ?? {}
  if (
    !Number.isInteger(intervalSeconds) ||
    intervalSeconds < 1 ||
    intervalSeconds > 3600
  )
    throw Error('同步间隔 intervalSeconds 应为 1 至 3600 的整数')
  if (!Array.isArray(peers) || !peers.length)
    throw Error('同步配置需要非空 peers 数组')

  const origins = new Set()
  const keys = new Set()
  for (const [i, entry] of peers.entries()) {
    function check(ok, field) {
      if (!ok) throw Error(`同步配置第 ${i + 1} 项的 ${field} 无效或重复`)
    }
    const { url, token, communities } = entry ?? {}
    check(
      typeof url === 'string' &&
        /^https?:\/\/[^/?#@\\\s]+\/?$/.test(url) &&
        URL.canParse(url),
      'url',
    )
    const u = new URL(url)
    check(
      u.protocol === 'https:' ||
        ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname),
      'url',
    )
    check(!origins.has(u.origin), 'url')
    check(
      typeof token === 'string' &&
        /^[a-f0-9]{64,4096}$/i.test(token) &&
        !keys.has(token.toLowerCase()),
      'token',
    )
    check(
      communities === '*' ||
        (Array.isArray(communities) &&
          communities.length &&
          communities.every(
            (s) =>
              typeof s === 'string' &&
              /^[a-z][a-z0-9-]{1,29}$/.test(s) &&
              !['assets', 'api'].includes(s),
          ) &&
          new Set(communities).size === communities.length),
      'communities',
    )
    origins.add(u.origin)
    keys.add(token.toLowerCase())
    peers[i] = { url: u.origin, token, communities }
  }
  return { intervalSeconds, peers }
}

async function requestPage(peer, query) {
  const url = new URL('/api/sync', peer.url)
  url.search = new URLSearchParams(query)
  const response = await fetch(url, {
    headers: {
      Authorization: 'Bearer ' + peer.token,
      Accept: 'application/json',
    },
    signal: AbortSignal.timeout(30000),
    redirect: 'error',
    cache: 'no-store',
  })
  if (response.status !== 200) {
    await response.body?.cancel()
    throw Object.assign(Error('同步请求失败'), { status: response.status })
  }
  // Limit decoded bytes even when a proxy compresses or chunks the response.
  const chunks = []
  let bytes = 0
  for await (const part of response.body) {
    if ((bytes += part.length) > maxBytes) throw Error('同步响应过大')
    chunks.push(part)
  }
  return JSON.parse(Buffer.concat(chunks, bytes).toString())
}

function send(res, status, body = '{}') {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
  })
  res.end(body)
}

export function startSync({ serve, pull, onConfig, env = process.env }) {
  if (!env.CALENDAR_SYNC_FILE) return async (_, res) => send(res, 404)
  const { intervalSeconds, peers } = config(env.CALENDAR_SYNC_FILE)
  onConfig?.(peers)
  const timers = peers.map((peer, i) => {
    let busy = false,
      failed = false
    async function poll() {
      if (busy) return
      busy = true
      try {
        await pull(peer, (query) => requestPage(peer, query))
        if (failed) console.info(`同步节点 ${i + 1} 已恢复`)
        failed = false
      } catch (err) {
        const status = Number.isInteger(err?.status)
          ? 'HTTP ' + err.status
          : '请检查连接和数据'
        if (!failed)
          console.warn(`同步节点 ${i + 1} 拉取失败，${status}，将自动重试`)
        failed = true
      } finally {
        busy = false
      }
    }
    poll()
    return setInterval(poll, intervalSeconds * 1000).unref()
  })

  async function handle(req, res) {
    if (req.method !== 'GET') return send(res, 405)
    const auth = Buffer.from(req.headers.authorization || '')
    const peer = peers.find(({ token }) => {
      const expected = Buffer.from('Bearer ' + token)
      return expected.length === auth.length && timingSafeEqual(auth, expected)
    })
    if (!peer) return send(res, 401)
    try {
      const query = new URL(req.url, 'http://localhost').searchParams
      const body = JSON.stringify(serve(peer, Object.fromEntries(query)))
      if (Buffer.byteLength(body) > maxBytes) return send(res, 413)
      return send(res, 200, body)
    } catch (err) {
      const code = err?.status
      return send(
        res,
        Number.isInteger(code) && code >= 400 && code < 600 ? code : 400,
      )
    }
  }
  handle.stop = () => timers.forEach(clearInterval)
  return handle
}
