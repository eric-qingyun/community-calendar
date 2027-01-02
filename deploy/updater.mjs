// This module and the trust key are installed by the operator, outside the web
// root. Downloaded packages cannot replace the updater or its trust policy.
import { createHash, verify } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statfsSync,
  statSync,
  writeFileSync,
  appendFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const key = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEALpmy0CVjo83aiXRmEjt043KeR2Lgd4RiyNg5pPecIB0=
-----END PUBLIC KEY-----`
const root = 'https://github.com/eric-qingyun/community-calendar/releases/'
const maxBytes = 8 * 1024 * 1024
const stable = (v) =>
  typeof v === 'string' &&
  /^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/.test(v)
function compare(a, b) {
  const left = a.split('.').map(Number),
    right = b.split('.').map(Number)
  return left[0] - right[0] || left[1] - right[1] || left[2] - right[2]
}
export function eligible(r, current) {
  return (
    stable(current) &&
    stable(r.version) &&
    stable(r.minVersion) &&
    compare(r.version, current) > 0 &&
    compare(current, r.minVersion) >= 0 &&
    compatible(r)
  )
}
function compatible(r) {
  return (
    r.schema === 1 &&
    r.pair === 2 &&
    r.sync === 2 &&
    r.manual === true &&
    Number.isInteger(r.node) &&
    r.node <= Number(process.versions.node.split('.')[0])
  )
}
export function verifyRelease({ payload, signature }, publicKey = key) {
  if (
    typeof payload !== 'string' ||
    payload.length > 16000 ||
    !verify(
      null,
      Buffer.from(payload),
      publicKey,
      Buffer.from(signature, 'base64'),
    )
  )
    throw Error('signature')
  const r = JSON.parse(payload)
  if (
    r.project !== 'community-calendar' ||
    !stable(r.version) ||
    !stable(r.minVersion) ||
    !/^[0-9a-f]{64}$/.test(r.sha256) ||
    typeof r.notes !== 'string' ||
    r.notes.length > 3000
  )
    throw Error('metadata')
  return r
}
export function unpack(r, bytes) {
  if (
    bytes.length > maxBytes ||
    createHash('sha256').update(bytes).digest('hex') !== r.sha256
  )
    throw Error('digest')
  const files = JSON.parse(bytes)
  if (
    Object.keys(files).length > 100 ||
    !files['server.mjs'] ||
    !files['dist/index.html']
  )
    throw Error('missing files')
  for (const [name, body] of Object.entries(files)) {
    if (
      !/^(server\.mjs|dist\/(index\.html|art\.svg|mark\.svg|assets\/[\w-]+\.(js|css)))$/.test(
        name,
      ) ||
      typeof body !== 'string'
    )
      throw Error('invalid package')
  }
  return files
}
async function github(name) {
  const manifest = name === 'manifest'
  if (!manifest && !stable(name)) throw Error('version')
  const response = await fetch(
    root +
      (manifest
        ? 'latest/download/calendar-manifest.json'
        : 'download/v' + name + '/calendar-bundle.json'),
    { signal: AbortSignal.timeout(30000) },
  )
  if (!response.ok) throw Error('download')
  const chunks = []
  let n = 0
  for await (const chunk of response.body) {
    if ((n += chunk.length) > (manifest ? 32768 : maxBytes)) throw Error('size')
    chunks.push(chunk)
  }
  const bytes = Buffer.concat(chunks)
  return manifest ? JSON.parse(bytes) : bytes
}
function save(path, obj) {
  const file = path + '.next'
  rmSync(file, { force: true })
  writeFileSync(file, JSON.stringify(obj), {
    flag: 'wx',
    mode: 0o600,
    flush: true,
  })
  renameSync(file, path)
}
function snapshot(data, home) {
  const path = join(data, 'events.db')
  const { bavail, bsize } = statfsSync(home)
  if (bavail * bsize < statSync(path).size * 2 + 128 * 1024 * 1024)
    throw Error('space')
  const temp = join(home, 'before.tmp')
  rmSync(temp, { force: true })
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    db.prepare('VACUUM INTO ?').run(temp)
  } finally {
    db.close()
  }
  const backup = new DatabaseSync(temp, { readOnly: true })
  try {
    if (
      backup.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok' ||
      !backup.prepare('SELECT count(*) FROM events').get()
    )
      throw Error('backup')
  } finally {
    backup.close()
  }
  renameSync(temp, join(home, 'before.db'))
}
function materialize(files) {
  const dir = mkdtempSync(join(tmpdir(), 'calendar-release-'))
  try {
    mkdirSync(join(dir, 'dist', 'assets'), { recursive: true })
    for (const [name, body] of Object.entries(files))
      writeFileSync(join(dir, name), body, { flag: 'wx' })
    return dir
  } catch (e) {
    rmSync(dir, { recursive: true, force: true })
    throw e
  }
}
export class Manager {
  constructor({ data, current, source = github, publicKey = key }) {
    this.data = data
    this.current = current
    this.publicKey = publicKey
    this.source = source
    const home = (this.home = join(data, 'updates'))
    mkdirSync(home, { mode: 0o700, recursive: true })
    this.state = join(home, 'state.json')
    this.active = join(home, 'active.json')
    this.info = existsSync(this.state)
      ? JSON.parse(readFileSync(this.state))
      : {}
    if (existsSync(this.active)) {
      const { manifest, body } = JSON.parse(readFileSync(this.active))
      const r = verifyRelease(manifest, publicKey)
      if (compare(r.version, current) > 0) {
        // minVersion applies to the upgrade step, not subsequent cold starts.
        if (!compatible(r))
          throw Error('Installed package incompatible with base')
        this.dir = materialize(unpack(r, Buffer.from(body)))
        this.current = r.version
      }
    }
    if (this.info.pending) {
      const ok = this.info.pending === this.current
      this.finish(ok, ok ? '更新完成' : '更新中断，已保留原版本')
    }
  }
  status() {
    const r = this.latest
    return {
      enabled: true,
      current: this.current,
      latest: r?.version,
      notes: r?.notes,
      newer: !!r && compare(r.version, this.current) > 0,
      available: !!r && eligible(r, this.current),
      busy: !!this.info.pending,
      checking: !!this.checking,
      checked: this.checked,
      error: this.error,
      retryAt: this.info.retryAt || 0,
      last: this.info.last,
    }
  }
  async check() {
    if (this.info.pending || this.checking || Date.now() - this.checked < 60000)
      return
    this.checking = true
    try {
      const manifest = await this.source('manifest')
      this.latest = verifyRelease(manifest, this.publicKey)
      this.manifest = manifest
      this.error = ''
    } catch {
      this.latest = null
      this.error = '无法获取或验证官方版本，请稍后重试。'
    } finally {
      this.checked = Date.now()
      this.checking = false
    }
  }
  reserve(version) {
    const state = this.status()
    if (
      !state.available ||
      state.checking ||
      state.busy ||
      state.latest !== version ||
      state.retryAt > Date.now()
    )
      throw Error('unavailable')
    const next = { ...this.info, pending: version }
    save(this.state, next)
    this.info = next
  }
  finish(ok, message) {
    const last = { at: Date.now(), version: this.info.pending, ok, message }
    this.info = { last, retryAt: ok ? 0 : Date.now() + 30 * 60000 }
    save(this.state, this.info)
    appendFileSync(
      join(this.home, 'history.jsonl'),
      JSON.stringify(last) + '\n',
      { mode: 0o600 },
    )
    console.log('calendar update', JSON.stringify(last))
  }
  async install(activate) {
    if (!this.info.pending || this.running) throw Error('not reserved')
    this.running = true
    let candidate,
      committed = false,
      message = '官方版本复核或下载校验失败，未更换程序'
    const next = join(this.home, 'candidate.json')
    try {
      const manifest = await this.source('manifest')
      const r = verifyRelease(manifest, this.publicKey)
      if (
        r.version !== this.info.pending ||
        manifest.payload !== this.manifest.payload ||
        !eligible(r, this.current)
      )
        throw Error('changed')
      const bytes = await this.source(r.version)
      const files = unpack(r, bytes)
      message = '安装空间不足或数据库备份失败，未更换程序'
      snapshot(this.data, this.home)
      candidate = materialize(files)
      save(next, { manifest, body: bytes.toString('utf8') })
      message = '新版本启动或健康检查失败，正在恢复原版本'
      const previous = this.dir
      await activate(candidate, r.version)
      renameSync(next, this.active)
      committed = true
      this.dir = candidate
      this.current = r.version
      if (previous) rmSync(previous, { recursive: true, force: true })
    } catch (e) {
      console.error('calendar update step failed', e.code || e.name)
    } finally {
      this.running = false
      if (!committed && candidate)
        rmSync(candidate, { recursive: true, force: true })
      this.finish(committed, committed ? '更新完成' : message)
    }
    return committed
  }
}
