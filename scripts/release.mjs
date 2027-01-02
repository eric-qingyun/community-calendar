// Maintainer only. Run after a clean build and passing tests, outside CI logs.
import { createHash, sign } from 'node:crypto'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { homedir } from 'node:os'
import { unpack, verifyRelease } from '../deploy/updater.mjs'

export function packageRelease(base, version, notes, key, manual = true) {
  const read = (file) => readFileSync(join(base, file), 'utf8')
  const files = { 'server.mjs': read('release/server.mjs') }
  for (const file of [
    'index.html',
    'mark.svg',
    'art.svg',
    ...readdirSync(join(base, 'dist/assets'))
      .filter((name) => /^[\w-]+\.(css|js)$/.test(name))
      .sort()
      .map((name) => 'assets/' + name),
  ]) {
    files['dist/' + file] = read('dist/' + file)
  }
  const bytes = Buffer.from(JSON.stringify(files))
  const payload = JSON.stringify({
    project: 'community-calendar',
    version,
    notes,
    manual,
    minVersion: '1.1.0',
    node: 22,
    schema: 1,
    pair: 2,
    sync: 2,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  })
  return {
    manifest: {
      payload,
      signature: sign(null, Buffer.from(payload), key).toString('base64'),
    },
    bytes,
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const [, , policy, notesFile] = process.argv
  if (!['--compatible', '--operator-only'].includes(policy) || !notesFile)
    throw Error('请选择 --compatible 或 --operator-only 并提供发行说明文件路径')
  const version = JSON.parse(readFileSync('package.json')).version
  const notes = readFileSync(notesFile, 'utf8').trim()
  const key = readFileSync(
    join(homedir(), '.config/community-calendar/release-ed25519.pem'),
  )
  const { manifest, bytes } = packageRelease(
    '.',
    version,
    notes,
    key,
    policy === '--compatible',
  )
  const metadata = verifyRelease(manifest)
  unpack(metadata, bytes)
  writeFileSync('release/calendar-manifest.json', JSON.stringify(manifest))
  writeFileSync('release/calendar-bundle.json', bytes)
  console.log(version, metadata.sha256)
}
