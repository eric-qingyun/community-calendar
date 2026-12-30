import dns from 'node:dns/promises'
import https from 'node:https'
import { isIPv4 } from 'node:net'
import ipaddr from 'ipaddr.js'

const MiB = 1024 * 1024
const reserved =
  /(?:^|\.)(?:localhost|local|localdomain|internal|invalid|test|example|home|corp|lan|private|onion|alt|arpa|example\.(?:com|net|org|edu))$/

export class SyncError extends Error {
  constructor(message, status = 502) {
    super(message)
    this.status = status
  }
}

export function syncOrigin(raw) {
  // Reject credentials, encoded paths and dot segments before URL normalization.
  const invalid = new SyncError(
    '请填写公开的 HTTPS 日历首页或社区网址，不要附加参数。',
    400,
  )
  if (typeof raw !== 'string' || raw.length > 512) throw invalid
  const match =
    /^https:\/\/[\p{L}\p{M}0-9.-]+(?::443)?(?:\/([a-z][a-z0-9-]{1,29}\/?)?)?$/u.exec(
      raw,
    )
  if (!match || /^(?:api|assets)\/?$/.test(match[1]) || !URL.canParse(raw))
    throw invalid
  const { hostname, origin } = new URL(raw)
  if (
    hostname.length > 253 ||
    !/\.(?:[a-z]{2,63}|xn--[a-z0-9-]+)$/.test(hostname) ||
    hostname
      .split('.')
      .some((label) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) ||
    reserved.test(hostname)
  )
    throw invalid
  return origin
}

async function readJSON(res, limit) {
  if (res.statusCode < 200 || res.statusCode >= 300) {
    res.destroy()
    throw new SyncError(
      '对方日历未接受请求，请检查网址和配对状态。',
      res.statusCode,
    )
  }
  if (!/^application\/json(?:;|$)/i.test(res.headers['content-type'] || '')) {
    res.destroy()
    throw new SyncError('对方没有返回有效的日历数据。')
  }
  let size = 0
  const parts = []
  for await (const chunk of res) {
    if ((size += chunk.length) > limit)
      throw new SyncError('对方返回的数据过大。')
    parts.push(chunk)
  }
  try {
    return JSON.parse(Buffer.concat(parts, size).toString())
  } catch {
    throw new SyncError('对方没有返回有效的日历数据。')
  }
}

export async function publicRequest(
  origin,
  endpoint,
  { query = {}, token, body } = {},
) {
  if (!['info', 'handshake', 'feed'].includes(endpoint))
    throw new SyncError('不支持该同步操作。', 400)
  const url = new URL('/api/sync/' + endpoint, syncOrigin(origin))
  const signal = AbortSignal.timeout(endpoint === 'feed' ? 30000 : 10000)
  try {
    url.search = new URLSearchParams(query)
    const headers = { Accept: 'application/json', 'Cache-Control': 'no-store' }
    if (token) headers.Authorization = 'Bearer ' + token
    const payload = JSON.stringify(body)
    if (body !== undefined) {
      if (Buffer.byteLength(payload) > MiB)
        throw new SyncError('同步请求过大。', 413)
      headers['Content-Type'] = 'application/json'
    }
    const addresses = await Promise.race([
      dns.lookup(url.hostname, { family: 4, all: true }),
      new Promise((_, reject) =>
        signal.addEventListener('abort', reject, { once: true }),
      ),
    ])
    if (
      !addresses.length ||
      addresses.some(
        ({ address }) =>
          !isIPv4(address) ||
          ipaddr.parse(address).range() !== 'unicast' ||
          address.startsWith('168.63.129.'),
      )
    )
      throw new SyncError('该日历没有可用的公网 IPv4 地址。')

    // Pin the validated address while keeping the original hostname for TLS.
    return await new Promise((resolve, reject) => {
      const req = https.request(
        url,
        {
          agent: false,
          family: 4,
          rejectUnauthorized: true,
          signal,
          lookup: (_host, _opts, done) => done(null, addresses[0].address, 4),
          method: body === undefined ? 'GET' : 'POST',
          headers,
        },
        (res) => resolve(readJSON(res, endpoint === 'feed' ? 16 * MiB : MiB)),
      )
      req.on('error', reject)
      req.end(payload)
    })
  } catch (error) {
    if (error instanceof SyncError) throw error
    throw new SyncError(
      signal.aborted
        ? '连接对方日历超时，请稍后重试。'
        : '无法连接对方日历，请检查网址或稍后重试。',
    )
  }
}
