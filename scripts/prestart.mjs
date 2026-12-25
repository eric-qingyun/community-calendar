// npm start should also work on a fresh ZIP download without dist/.
import { existsSync } from 'node:fs'
import { execFileSync } from 'node:child_process'

if (!existsSync(new URL('../dist/index.html', import.meta.url))) {
  console.log('首次运行，正在构建网页…')
  execFileSync(process.execPath, [process.env.npm_execpath, 'run', 'build'], {
    stdio: 'inherit',
  })
}
