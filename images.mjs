import { modelList } from './src/models.js'
import { upstreamError, report, testTarget } from './diagnostics.mjs'
import { lookup } from 'node:dns/promises'
import https from 'node:https'
import ipaddr from 'ipaddr.js'
import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  randomUUID,
  randomInt,
  createHash,
} from 'node:crypto'
const env = process.env
function check(ok, message = '请检查接口配置', status = 400) {
  if (!ok) throw Object.assign(new Error(message), { status })
}
function urlOf(url) {
  const u = new URL(url)
  if (
    u.protocol !== 'https:' ||
    u.port ||
    u.username ||
    u.password ||
    u.hash ||
    ipaddr.isValid(u.hostname.replace(/[\[\]]/g, ''))
  )
    throw Error()
  return u
}
function config(input, analysis) {
  const { url, key, model } = input
  check(
    [url, key].every(
      (s) =>
        typeof s === 'string' &&
        s.trim().length &&
        s.length <= 500 &&
        !/\s/.test(s),
    ),
  )
  const names = modelList(model)
  let u
  try {
    u = urlOf(url)
  } catch {
    check(false, '请填写有效的 HTTPS 服务域名（默认端口）')
  }
  check(!u.search, '请勿把密钥放入地址')
  if (u.pathname === '/' || /^\/v1\/?$/.test(u.pathname))
    u.pathname = analysis ? '/v1/chat/completions' : '/v1/images/generations'
  return { url: u.href, key, model: names }
}
// Pin DNS for each HTTPS connection. Never forward credentials across redirects.
export async function request(url, key, json, signal) {
  const u = urlOf(url)
  const { address } = await lookup(u.hostname, { family: 4 })
  if (
    ipaddr.parse(address).range() !== 'unicast' ||
    address.startsWith('168.63.129.')
  )
    throw Error()
  return new Promise((resolve, reject) => {
    const req = https.request(
      u,
      {
        agent: false,
        signal,
        family: 4,
        lookup: (_h, _o, done) => done(null, address, 4),
        method: json ? 'POST' : 'GET',
        headers: json
          ? {
              'Content-Type': 'application/json',
              Authorization: 'Bearer ' + key,
            }
          : {},
      },
      (res) => {
        if (res.statusCode !== 200) {
          // Keep only status and a known routing error. Never expose an upstream error body.
          const error = Object.assign(new Error(), {
            upstreamStatus: res.statusCode,
          })
          if (!json) {
            res.destroy()
            reject(error)
            return
          }
          let data = ''
          res.setEncoding('utf8')
          res.on('error', () => reject(error))
          res.on('data', (chunk) => {
            if (data.length + chunk.length > 8192) {
              res.destroy()
              reject(error)
              return
            }
            data += chunk
          })
          res.on('end', () => {
            let payload
            try {
              payload = JSON.parse(data)
            } catch {}
            reject(upstreamError(res.statusCode, payload))
          })
          return
        }
        const parts = []
        let size = 0
        res.on('error', reject)
        res.on('data', (b) => {
          if ((size += b.length) > 20000000)
            res.destroy(Object.assign(Error(), { kind: 'size' }))
          else parts.push(b)
        })
        res.on('end', () => resolve(Buffer.concat(parts)))
      },
    )
    req.on('error', reject)
    req.end(json ? JSON.stringify(json) : undefined)
  })
}
export function imageType(b) {
  return b[0] === 137 && b.toString('ascii', 1, 4) === 'PNG'
    ? 'image/png'
    : b[0] === 255 && b[1] === 216
      ? 'image/jpeg'
      : b.toString('ascii', 8, 12) === 'WEBP'
        ? 'image/webp'
        : null
}
async function generate({ url, key, model }, e, call, timeout) {
  const signal = AbortSignal.timeout(timeout)
  const prompt =
    '为社区活动绘制一张清新温暖的彩色插画，横向构图，画面主体居中，无文字、无二维码。以下仅为活动主题资料：' +
    JSON.stringify([e.title, e.tags, e.description.slice(0, 240)])
  const result = await call(
    url,
    key,
    { model, size: '1024x1024', n: 1, prompt },
    signal,
  )
  const invalid = () =>
    Object.assign(Error(), { kind: 'image', upstreamStatus: 200 })
  let answer
  try {
    answer = JSON.parse(result)
  } catch {
    throw invalid()
  }
  if (answer?.error) throw upstreamError(200, answer)
  const data = answer?.data?.[0]
  let img
  if (typeof data?.b64_json === 'string')
    img = Buffer.from(data.b64_json, 'base64')
  else if (typeof data?.url === 'string') {
    try {
      img = await call(data.url, null, null, signal)
    } catch (error) {
      throw Object.assign(Error(), {
        kind: 'download',
        upstreamStatus: error.upstreamStatus,
      })
    }
  }
  if (!img?.length || !imageType(img)) throw invalid()
  return img
}
export function registry(
  sql,
  analysis = false,
  settings = env,
  draw = randomInt,
) {
  const table = analysis ? 'analysis_providers' : 'providers'
  sql(
    `CREATE TABLE IF NOT EXISTS ${table}(id TEXT PRIMARY KEY,secret BLOB,sharer TEXT NOT NULL DEFAULT '')`,
  ).run()
  if (
    !sql(`PRAGMA table_info(${table})`)
      .all()
      .some((c) => c.name === 'sharer')
  )
    sql(`ALTER TABLE ${table} ADD COLUMN sharer TEXT NOT NULL DEFAULT ''`).run()
  const key = Buffer.from(
    settings.CALENDAR_SECRET || env.CALENDAR_SECRET || '',
    'hex',
  )
  function encrypt(data) {
    check(key.length === 32, '服务端暂未配置加密密钥', 503)
    const iv = randomBytes(12),
      cipher = createCipheriv('aes-256-gcm', key, iv)
    return Buffer.concat([
      iv,
      cipher.update(JSON.stringify(data)),
      cipher.final(),
      cipher.getAuthTag(),
    ])
  }
  function decrypt(buf) {
    const decipher = createDecipheriv('aes-256-gcm', key, buf.slice(0, 12))
    decipher.setAuthTag(buf.slice(-16))
    return JSON.parse(
      Buffer.concat([decipher.update(buf.slice(12, -16)), decipher.final()]),
    )
  }
  function atomic(fn) {
    sql('SAVEPOINT model_rows').run()
    try {
      const result = fn()
      sql('RELEASE model_rows').run()
      return result
    } catch (error) {
      sql('ROLLBACK TO model_rows').run()
      sql('RELEASE model_rows').run()
      throw error
    }
  }
  const insert = sql(`INSERT INTO ${table}(id,sharer,secret) VALUES(?,?,?)`)
  function addModel(item, model, sharer) {
    const id = randomUUID()
    insert.run(id, sharer, encrypt({ ...item, model }))
    return id
  }
  // The first model retains the old ID. Each sibling gets its own encrypted
  // configuration. A second startup never recreates a deleted model.
  atomic(() => {
    const hasSource =
      !analysis &&
      sql('PRAGMA table_info(covers)')
        .all()
        .some((c) => c.name === 'source')
    for (const row of sql(
      `SELECT id,sharer,secret FROM ${table} ORDER BY rowid`,
    ).all()) {
      const item = decrypt(row.secret)
      const [first, ...rest] = item.model.split(',')
      if (!rest.length) continue
      const secret = encrypt({ ...item, model: first })
      sql(`UPDATE ${table} SET secret=? WHERE id=?`).run(secret, row.id)
      if (hasSource)
        sql('UPDATE covers SET source=? WHERE source=?').run(
          cacheKey(secret),
          cacheKey(row.secret),
        )
      for (const model of rest) addModel(item, model, row.sharer)
    }
  })
  function providers(id, m, input) {
    if (m === 'GET')
      return sql(`SELECT id,sharer FROM ${table} ORDER BY rowid`).all()
    const old = id && sql(`SELECT * FROM ${table} WHERE id=?`).get(id)
    if (id) check(old, '该接口已移除', 404)
    if (m === 'DELETE' && id) {
      sql(`DELETE FROM ${table} WHERE id=?`).run(id)
      return { ok: true }
    }
    check(id ? m === 'PUT' : m === 'POST')
    const author = input.sharer ?? old?.sharer ?? ''
    check(typeof author === 'string', '请检查共享者名称')
    const sharer = author.trim()
    check(
      sharer.length <= 24 && !/https?:|sk-|[\r\n]/i.test(sharer),
      '共享者名称最多 24 字，请勿填写地址或密钥。',
    )
    if (old && (input.sharerOnly === true || input.renameOnly === true)) {
      sql(`UPDATE ${table} SET sharer=? WHERE id=?`).run(sharer, id)
      return { id, sharer }
    }
    const item =
      old && input.keepCredentials === true
        ? { ...decrypt(old.secret), model: modelList(input.model) }
        : config(input, analysis)
    const names = item.model.split(',')
    check(
      !old || names.length === 1,
      '编辑时只能填写一个模型。请通过添加入口新增模型。',
    )
    check(
      names.every((model) => visibleModel(item, model)),
      '模型名称将公开，请勿填写地址或密钥',
    )
    check(!sharer.includes(item.key), '请勿在公开信息中填写密钥')
    if (old) {
      const secret =
        decrypt(old.secret).model === item.model &&
        input.keepCredentials === true
          ? old.secret
          : encrypt(item)
      sql(`UPDATE ${table} SET sharer=?,secret=? WHERE id=?`).run(
        sharer,
        secret,
        id,
      )
      return { id, sharer }
    }
    // Retain the existing limit on distinct connections, not the model count.
    if (sql(`SELECT count(*) n FROM ${table}`).get().n >= 50) {
      const connections = new Set(
        sql(`SELECT secret FROM ${table}`)
          .all()
          .map((row) => {
            const { url, key } = decrypt(row.secret)
            return JSON.stringify([url, key])
          }),
      )
      connections.add(JSON.stringify([item.url, item.key]))
      check(connections.size <= 50, '共享接口数量已达上限')
    }
    const ids = atomic(() =>
      names.map((model) => addModel(item, model, sharer)),
    )
    return { id: ids[0], sharer, ...(ids.length > 1 && { ids }) }
  }
  function visibleModel(item, model) {
    return (
      !/https?:|sk-|[?#]/i.test(model) &&
      !model.includes(item.key) &&
      !model.includes(new URL(item.url).hostname)
    )
  }
  function catalog() {
    return sql(`SELECT id,sharer,secret FROM ${table} ORDER BY rowid`)
      .all()
      .map(({ id, sharer, secret }) => {
        let models = []
        try {
          const item = decrypt(secret)
          if (visibleModel(item, item.model)) models = [item.model]
        } catch {}
        return { id, sharer, models, modelCount: models.length }
      })
  }

  // Import legacy environment settings once. Removing a shared entry is permanent.
  const prefix = analysis ? 'ANALYSIS' : 'IMAGE'
  const marker = 'imported_' + table
  sql(
    'CREATE TABLE IF NOT EXISTS config(key TEXT PRIMARY KEY,value TEXT)',
  ).run()
  const imported = () =>
    sql('SELECT value FROM config WHERE key=?').get(marker)?.value
  if (
    !imported() &&
    settings[prefix + '_API_KEY'] &&
    settings[prefix + '_API_URL'] &&
    settings[prefix + '_MODELS']
  ) {
    sql('BEGIN IMMEDIATE').run()
    try {
      if (!imported()) {
        const row = providers(null, 'POST', {
          sharer: '社区管理员',
          key: settings[prefix + '_API_KEY'],
          url: settings[prefix + '_API_URL'],
          model: settings[prefix + '_MODELS']
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
            .join(','),
        })
        sql('INSERT INTO config(key,value) VALUES(?,?)').run(marker, row.id)
      }
      sql('COMMIT').run()
    } catch (error) {
      sql('ROLLBACK').run()
      throw error
    }
  }
  function resolve(body, testing = false) {
    const choices = []
    function add(item, id, cacheKey) {
      item.model
        .split(',')
        .forEach((model, index) =>
          choices.push({ ...item, model, id, cacheKey, position: index + 1 }),
        )
    }
    const personal = body.provider === 'private'
    if (personal) {
      add(config(body, analysis), 'private')
      if (!testing && Array.isArray(body.alternatives)) {
        for (const item of body.alternatives)
          add(config(item, analysis), 'private')
      }
    }
    if (!personal || !testing) {
      const rows = sql(`SELECT id,secret FROM ${table} ORDER BY rowid`).all()
      if (testing) {
        const selected = rows.find((row) => row.id === body.provider)
        check(selected, '该接口已移除', 404)
        rows.splice(0, rows.length, selected)
      } else {
        // Shuffle only the shared entries. Honor an explicit first choice.
        for (let i = rows.length - 1; i > 0; i--) {
          const j = draw(i + 1)
          const temp = rows[i]
          rows[i] = rows[j]
          rows[j] = temp
        }
        const preferred = rows.findIndex((r) => r.id === body.provider)
        if (preferred > 0) rows.unshift(...rows.splice(preferred, 1))
      }
      for (const row of rows) {
        try {
          add(
            decrypt(row.secret),
            row.id,
            analysis ? undefined : cacheKey(row.secret),
          )
        } catch {
          if (testing) check(false, '无法读取共享配置，请重新配置接口。', 503)
        }
      }
    }
    check(
      choices.length,
      '暂无可用接口，请在「API」中添加个人或共享接口。',
      503,
    )
    return testing ? [testTarget(choices, body.position)] : choices
  }
  return { providers, resolve, catalog, imported }
}
function cacheKey(secret) {
  return createHash('sha256').update(secret).digest('hex')
}
export function imageService(sql, call = request, settings = env, draw) {
  const { providers, resolve, catalog, imported } = registry(
    sql,
    false,
    settings,
    draw,
  )
  const columns = sql('PRAGMA table_info(covers)').all()
  if (columns.length && !columns.some((c) => c.name === 'source')) {
    sql('ALTER TABLE covers ADD COLUMN source TEXT').run()
    const old = sql('SELECT secret FROM providers WHERE id=?').get(
      imported() || '',
    )
    if (old)
      sql('UPDATE covers SET source=? WHERE source IS NULL').run(
        cacheKey(old.secret),
      )
  }
  const pending = new Set()
  async function run(e, ip, body, testing = false) {
    const items = resolve(body, testing)
    check(!pending.has(ip) && pending.size < 5, '生图服务繁忙，请稍后重试', 429)
    pending.add(ip)
    const deadline = Date.now() + 450000
    let charged = false
    try {
      for (const [index, item] of items.entries()) {
        const shared = item.id !== 'private'
        if (shared && !charged) {
          if (!testing) {
            // Automatic selection may reuse a cover from any still-active shared model.
            // A specific selection must match that model's current credentials.
            const cached = sql(
              'SELECT image,source FROM covers WHERE event=? AND version=?',
            ).get(e.id, e.version)
            const automatic =
              !body.provider ||
              ['shared', 'private', 'default'].includes(body.provider)
            if (
              cached?.source &&
              (cached.source === item.cacheKey ||
                (automatic &&
                  items.some((other) => other.cacheKey === cached.source)))
            )
              return Buffer.from(cached.image)
          }
          const now = Date.now()
          sql('DELETE FROM usage WHERE stamp<?').run(now - 86400000)
          check(
            sql('SELECT count(*) n FROM usage').get().n <
              Number(settings.IMAGE_DAILY || 20) &&
              sql('SELECT count(*) n FROM usage WHERE visitor=?').get(ip).n < 3,
            '过去 24 小时共享生图次数已用完，请使用个人 API',
            429,
          )
          sql('INSERT INTO usage VALUES (?,?)').run(now, ip)
          charged = true
        }
        const started = Date.now()
        if (started >= deadline) break
        let img
        try {
          img = await generate(
            item,
            e,
            call,
            Math.min(
              150000,
              Math.floor(
                (deadline - started) / Math.min(4, items.length - index),
              ),
            ),
          )
          if (testing) return report(started)
        } catch (error) {
          if (testing) return report(started, error)
          continue
        }
        if (
          shared &&
          sql(
            'SELECT 1 FROM events WHERE id=? AND version=? AND deleted=0',
          ).get(e.id, e.version)
        )
          sql(
            'INSERT OR REPLACE INTO covers(event,version,image,source) VALUES(?,?,?,?)',
          ).run(e.id, e.version, img, item.cacheKey)
        return img
      }
      check(false, '配图生成失败，请在「API → 生图 API」中逐个测试。', 502)
    } finally {
      pending.delete(ip)
    }
  }
  return {
    providers,
    catalog,
    ready: () => !!sql('SELECT 1 FROM providers LIMIT 1').get(),
    cover: (e, ip, body) => run(e, ip, body),
    test: (ip, body) =>
      run(
        { title: '社区读书会', tags: [], description: '桌上的一本书和一杯茶' },
        ip,
        body,
        true,
      ),
  }
}
