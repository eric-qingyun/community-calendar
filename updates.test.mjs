import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { mkdtempSync, rmSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import * as updater from './deploy/updater.mjs'
import { packageRelease } from './scripts/release.mjs'
const { privateKey, publicKey } = generateKeyPairSync('ed25519')
function signed(version = '1.2.0', fields = {}, script = 'export default 1') {
  const files = {
    'server.mjs': script,
    'dist/index.html': '<div id="root">new page</div>',
    'dist/art.svg': 'a',
    'dist/mark.svg': 'b',
    'dist/assets/index-abc.js': 'script',
    'dist/assets/index-x.css': 'style',
  }
  const bytes = Buffer.from(JSON.stringify(files))
  const payload = JSON.stringify({
    version,
    project: 'community-calendar',
    minVersion: '1.0.0',
    node: 22,
    schema: 1,
    sync: 2,
    pair: 2,
    manual: true,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    notes: '新版',
    ...fields,
  })
  return {
    manifest: {
      payload,
      signature: sign(null, Buffer.from(payload), privateKey).toString(
        'base64',
      ),
    },
    bytes,
  }
}
test('a modified manifest or package cannot be installed', () => {
  const { manifest, bytes } = signed()
  const release = updater.verifyRelease(manifest, publicKey)
  assert.equal(release.version, '1.2.0')
  assert.throws(() =>
    updater.verifyRelease(
      { ...manifest, payload: manifest.payload + ' ' },
      publicKey,
    ),
  )
  assert.throws(() =>
    updater.unpack(release, Buffer.concat([bytes, Buffer.from(' ')])),
  )
  assert.equal(
    updater.unpack(release, bytes)['dist/index.html'],
    '<div id="root">new page</div>',
  )
})
test('only newer stable and compatible releases can replace a site', () => {
  for (const fields of [
    { manual: false },
    { schema: 2 },
    { pair: 3 },
    { sync: 1 },
    { minVersion: '1.1.1' },
    { node: 99 },
    { version: '1.0.9' },
    { version: '1.1.0' },
    { version: '2.0.0-rc' },
  ])
    assert.equal(
      updater.eligible(
        JSON.parse(signed('1.2.0', fields).manifest.payload),
        '1.1.0',
      ),
      false,
    )
  assert.equal(
    updater.eligible(JSON.parse(signed('1.10.0').manifest.payload), '1.9.0'),
    true,
  )
})
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'calendar-update-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const db = new DatabaseSync(join(dir, 'events.db'))
  db.exec("CREATE TABLE events(id TEXT); INSERT INTO events VALUES('kept')")
  db.close()
  return dir
}
test('confirmed release needs a unique request and retains a verified SQLite snapshot', async (t) => {
  const data = fixture(t)
  const pkg = signed()
  const manager = new updater.Manager({
    data,
    current: '1.1.0',
    publicKey,
    source: async (name) => (name === 'manifest' ? pkg.manifest : pkg.bytes),
  })
  await manager.check()
  assert.equal(manager.status().available, true)
  assert.throws(() => manager.reserve('1.3.0'))
  manager.reserve('1.2.0')
  assert.throws(() => manager.reserve('1.2.0'))
  await manager.install(async (dir) =>
    assert.equal(
      readFileSync(join(dir, 'dist/index.html'), 'utf8'),
      '<div id="root">new page</div>',
    ),
  )
  assert.equal(manager.status().current, '1.2.0')
  assert.throws(() => manager.reserve('1.2.0'))
  const backup = new DatabaseSync(join(data, 'updates', 'before.db'), {
    readOnly: true,
  })
  assert.equal(backup.prepare('select id from events').get().id, 'kept')
  backup.close()
  const restart = new updater.Manager({ data, current: '1.1.0', publicKey })
  assert.equal(restart.status().current, '1.2.0')
})
test('failed health check selects old program and persists a cooldown across restarts', async (t) => {
  const data = fixture(t),
    pkg = signed()
  const options = {
    data,
    current: '1.1.0',
    publicKey,
    source: async (name) => (name === 'manifest' ? pkg.manifest : pkg.bytes),
  }
  const manager = new updater.Manager(options)
  await manager.check()
  manager.reserve('1.2.0')
  await manager.install(async () => {
    throw Error('health')
  })
  assert.equal(manager.status().current, '1.1.0')
  assert.ok(manager.status().retryAt > Date.now())
  const restart = new updater.Manager(options)
  await restart.check()
  assert.throws(() => restart.reserve('1.2.0'))
  assert.equal(restart.status().current, '1.1.0')
  assert.ok(existsSync(join(data, 'events.db')))
})

import { spawn } from 'node:child_process'
import { setTimeout as pause } from 'node:timers/promises'
import { buildSync } from 'esbuild'
import { writeFileSync } from 'node:fs'
import { once } from 'node:events'
import { createServer } from 'node:net'
import metadata from './package.json' with { type: 'json' }

test('live update worker rejects duplicate install, preserves community, and rolls back a broken launch', async (t) => {
  assert.ok(existsSync('deploy/run-calendar.mjs'))
  const data = mkdtempSync(join(tmpdir(), 'site-test-'))
  const tcp = createServer().listen(0, '127.0.0.1')
  await once(tcp, 'listening')
  const port = tcp.address().port
  tcp.close()
  const base = 'http://127.0.0.1:' + port
  const version = '99.0.0'
  const app = buildSync({
    entryPoints: ['server.mjs'],
    write: false,
    bundle: true,
    platform: 'node',
    format: 'esm',
  }).outputFiles[0].text.replaceAll(
    JSON.stringify(metadata.version),
    JSON.stringify(version),
  )
  const script = `import {run} from './deploy/run-calendar.mjs'
 import {readFileSync} from 'node:fs'
 import {createPublicKey} from 'node:crypto'
 run({base:process.cwd(),source:async name=>{
 const {bytes,manifest}=JSON.parse(readFileSync(process.env.DATA_DIR+'/fixture.json'))
 return name==='manifest'?manifest:Buffer.from(bytes.data)
 },publicKey:createPublicKey(${JSON.stringify(publicKey.export({ type: 'spki', format: 'pem' }))})})`
  let proc
  const stop = async () => {
    if (proc?.exitCode === null && proc.signalCode === null) {
      proc.kill()
      await once(proc, 'exit')
    }
  }
  t.after(async () => {
    await stop()
    rmSync(data, { recursive: true, force: true })
  })
  const api = async (path = 'system/update', body) => {
    const r = await fetch(base + '/api/' + path, {
      method: body ? 'POST' : 'GET',
      headers: { origin: base, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    return [r.status, await r.json()]
  }
  const wait = async (predicate) => {
    for (let i = 0; i < 160; i++) {
      if (proc.exitCode !== null) throw Error('runner exited')
      const [, state] = await api().catch(() => [])
      if (state && predicate(state)) return state
      await pause(100)
    }
    throw Error('calendar did not become ready')
  }
  const start = async (pkg) => {
    writeFileSync(join(data, 'fixture.json'), JSON.stringify(pkg))
    proc = spawn(process.execPath, ['--input-type=module', '-e', script], {
      env: { PATH: process.env.PATH, DATA_DIR: data, PORT: port },
      stdio: 'inherit',
    })
    return wait((s) => s.available)
  }
  assert.equal(
    (await start(signed(version, {}, app))).current,
    metadata.version,
  )
  assert.equal(
    (await api('communities', { slug: 'garden', name: '花园' }))[0],
    200,
  )
  const request = { action: 'install', version }
  assert.equal((await api('system/update', request))[0], 202)
  assert.equal((await api('system/update', request))[0], 409)
  await wait((s) => s.current === version && !s.busy)
  await stop()
  assert.equal(
    (await start(signed('99.1.0', {}, 'process.exit(1)'))).current,
    version,
  )
  assert.equal(
    (await api('system/update', { action: 'install', version: '99.1.0' }))[0],
    202,
  )
  const restored = await wait((s) => s.last?.ok === false)
  assert.equal(restored.current, version)
  assert.ok(
    (await api('events?from=2025-01-01&to=2025-01-02'))[1].communities.some(
      (c) => c.slug === 'garden',
    ),
  )
})

test('packaging includes only deployed assets and the signed metadata matches the downloaded program', async (t) => {
  const dir = fixture(t)

  const { mkdirSync } = await import('node:fs')
  mkdirSync(join(dir, 'dist', 'assets'), { recursive: true })
  mkdirSync(join(dir, 'release'))
  for (const name of [
    'dist/index.html',
    'dist/assets/main.js',
    'dist/mark.svg',
    'dist/art.svg',
    'release/server.mjs',
    'dist/.env',
    'dist/assets/debug.map',
  ])
    writeFileSync(join(dir, name), name)
  const { manifest, bytes } = packageRelease(
    dir,
    '1.1.0',
    '新版说明',
    privateKey,
  )
  const release = updater.verifyRelease(manifest, publicKey)
  const unpacked = updater.unpack(release, bytes)
  assert.equal(release.version, '1.1.0')
  assert.equal(unpacked['server.mjs'], 'release/server.mjs')
  assert.equal(unpacked['dist/assets/main.js'], 'dist/assets/main.js')
  assert.ok(
    !JSON.stringify(unpacked).includes('.env') &&
      !JSON.stringify(unpacked).includes('debug.map'),
  )
})

test('a changed release after confirmation and an invalid database both stop activation', async (t) => {
  for (const mode of ['replaced', 'broken']) {
    const data = fixture(t)
    let pkg = signed()
    const manager = new updater.Manager({
      data,
      current: '1.1.0',
      publicKey,
      source: async (name) => (name === 'manifest' ? pkg.manifest : pkg.bytes),
    })
    await manager.check()
    manager.reserve('1.2.0')
    if (mode === 'replaced') pkg = signed('1.3.0')
    else writeFileSync(join(data, 'events.db'), 'bad sqlite file')
    let started = false
    await manager.install(async () => {
      started = true
    })
    assert.equal(started, false)
    assert.equal(manager.status().current, '1.1.0')
    assert.equal(manager.status().last.ok, false)
    assert.ok(!existsSync(join(data, 'updates', 'active.json')))
  }
})

test('a stepwise upgrade still starts after rebooting from an older base', async (t) => {
  const data = fixture(t)
  let pkg = signed('1.2.0')
  const options = {
    data,
    current: '1.1.0',
    publicKey,
    source: async (name) => (name === 'manifest' ? pkg.manifest : pkg.bytes),
  }
  for (const version of ['1.2.0', '1.3.0']) {
    const m = new updater.Manager(options)
    if (version === '1.3.0') pkg = signed(version, { minVersion: '1.2.0' })
    await m.check()
    m.reserve(version)
    await m.install(async () => {})
  }
  const restart = new updater.Manager(options)
  assert.equal(restart.status().current, '1.3.0')
})
