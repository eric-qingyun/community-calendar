// Start as the calendar's existing unprivileged systemd user. No shell,
// systemctl, network listener, or remote executable path is exposed.
import { fork } from 'node:child_process'
import { readFileSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { setTimeout as sleep } from 'node:timers/promises'
import { once } from 'node:events'
import { Manager } from './updater.mjs'

export function run({ base, source, publicKey }) {
  const data = resolve(process.env.DATA_DIR || 'data')
  const current = JSON.parse(readFileSync(join(base, 'package.json'))).version
  const manager = new Manager({ data, current, source, publicKey })
  let app,
    switching = false,
    closing = false
  const port = Number(process.env.PORT || 3487)
  function start(dir) {
    const service = fork(join(dir || base, 'server.mjs'), [], {
      execArgv: [],
      env: { ...process.env, DATA_DIR: data, CALENDAR_MANAGED: '1' },
    })
    app = service
    service.on('exit', () => {
      if (!switching && !closing && app === service) process.exit(1)
    })
    service.on('message', (request) => {
      if (app !== service || !service.connected || !request?.id) return
      const { id, action, version } = request
      try {
        if (action === 'check') void manager.check()
        else if (action === 'install') {
          if (switching) throw Error('busy')
          manager.reserve(version)
          setTimeout(() => upgrade().catch(() => process.exit(1)), 800)
        } else if (action !== 'status') throw Error('unsupported')
        service.send({ id, status: manager.status() })
      } catch {
        service.send({ id, error: true })
      }
    })
    return service
  }
  async function stop() {
    if (!app || app.exitCode !== null || app.signalCode !== null) return
    const exit = once(app, 'exit')
    app.kill()
    const timer = setTimeout(() => app.kill('SIGKILL'), 4000)
    try {
      await exit
    } finally {
      clearTimeout(timer)
    }
  }
  async function healthy(service, version) {
    for (let i = 0; i < 40; i++) {
      await sleep(200)
      if (service.exitCode !== null || service.signalCode !== null) break
      try {
        const get = (path) =>
          fetch('http://127.0.0.1:' + port + path, {
            headers: { 'X-Real-IP': '127.0.0.1' },
            signal: AbortSignal.timeout(1200),
          })
        const res = await get('/api/system/version')
        if ((await res.json()).current !== version) throw Error('wrong version')
        const page = await get('/')
        if (!page.ok || !(await page.text()).includes('id="root"'))
          throw Error('homepage')
        if (!Array.isArray((await (await get('/api/v1/events')).json()).events))
          throw Error('events')
        await sleep(500)
        if (service.exitCode === null && service.signalCode === null) return
        break
      } catch (e) {
        if (e.cause?.code !== 'ECONNREFUSED') throw e
      }
    }
    throw Error('health')
  }
  async function upgrade() {
    switching = true
    const old = app
    const ok = await manager.install(async (dir, version) => {
      await stop()
      await healthy(start(dir), version)
    })
    if (!ok && (old !== app || !old.connected)) {
      await stop()
      start(manager.dir)
    }
    switching = false
    if (!app.connected) process.exit(1)
  }
  async function close() {
    if (closing) return
    closing = true
    await stop()
    if (manager.dir) rmSync(manager.dir, { recursive: true, force: true })
    process.exit(0)
  }
  process.on('SIGTERM', close)
  process.on('SIGINT', close)
  start(manager.dir)
  void manager.check()
  setInterval(() => manager.check(), 86400000).unref()
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  process.umask(0o077)
  run({ base: fileURLToPath(new URL('../', import.meta.url)) })
}
