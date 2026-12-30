import { randomBytes } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

function origin(value, label) {
  if (/^https?:\/\/[^/?#@\\\s]+\/?$/.test(value) && URL.canParse(value)) {
    const url = new URL(value)
    if (
      url.protocol === 'https:' ||
      ['localhost', '127.0.0.1'].includes(url.hostname)
    )
      return url.origin
  }
  throw Error(
    `${label}请填写 HTTPS 根网址，不带账号、社区路径或参数。仅本机调试允许 HTTP。`,
  )
}

function scope(value) {
  if (value === 'all') return '*'
  const slugs = value.split(',').map((s) => s.trim())
  if (
    slugs.some(
      (s) => !/^[a-z][a-z0-9-]{1,29}$/.test(s) || ['api', 'assets'].includes(s),
    )
  )
    throw Error(
      '同步范围请填 all 或用英文逗号分隔的社区网址后缀，例如 book-club,film。',
    )
  return [...new Set(slugs)]
}

function pair(args) {
  if (args.length < 3 || args.length > 4 || args[3] === '')
    throw Error(
      '用法：node scripts/pair.mjs <本站根网址> <对方根网址> <all 或 slug1,slug2> [新目录]',
    )
  const a = origin(args[0], '本站')
  const b = origin(args[1], '对方')
  if (a === b) throw Error('请填写两个不同的站点。')
  const communities = scope(args[2])
  const dir = resolve(args[3] ?? 'data/sync-pair')
  const token = randomBytes(32).toString('hex')
  try {
    mkdirSync(dirname(dir), { recursive: true, mode: 0o700 })
    mkdirSync(dir, { mode: 0o700 })
    const save = (file, data) =>
      writeFileSync(join(dir, file), data, { flag: 'wx', mode: 0o600 })
    save('.gitignore', '*\n')
    for (const [file, url] of [
      ['a.json', b],
      ['b.json', a],
    ]) {
      const config = {
        intervalSeconds: 60,
        peers: [{ url, token, communities }],
      }
      save(file, JSON.stringify(config, null, 2) + '\n')
    }
  } catch (error) {
    if (error.code === 'EEXIST')
      throw Error('目标已存在。为避免覆盖配置，请指定一个新目录。')
    throw Error('生成失败，请检查目录写入权限和剩余空间，换一个新目录重试。')
  }
  console.log(
    args[3]
      ? '已在指定目录生成配对文件。'
      : '已在 data/sync-pair/ 生成配对文件。',
  )
  console.log(
    '本站用 a.json，对方用 b.json。分别设置 CALENDAR_SYNC_FILE 指向对应文件并重启服务。',
  )
  console.log(
    '已有配置时，将新文件中 peers 的条目追加到原配置，勿覆盖其他连接。',
  )
  console.log(
    '仅向对应站点管理员安全传递文件。切勿公开 token、提交到 Git 或放入网站公开目录。',
  )
}

try {
  pair(process.argv.slice(2))
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
