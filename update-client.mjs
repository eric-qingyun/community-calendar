import { randomUUID } from 'node:crypto'
const requests = new Map()
const managed = process.env.CALENDAR_MANAGED === '1' && !!process.send
if (managed) {
  process.on('disconnect', () => process.exit(1))
  process.on('message', (message) => requests.get(message?.id)?.(message))
}
export async function updateRequest(action, version, current) {
  const fail = (error, status) => Object.assign(Error(error), { status })
  if (!managed) {
    if (action === 'status') return { enabled: false, current }
    throw fail('本机尚未启用更新组件', 409)
  }
  if (requests.size >= 40) throw fail('请稍后重试', 429)
  const id = randomUUID()
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      requests.delete(id)
      reject(fail('更新组件暂未响应', 503))
    }, 5000)
    requests.set(id, (msg) => {
      clearTimeout(timer)
      requests.delete(id)
      if (msg.error)
        reject(fail('版本不可更新、正在操作或处于冷却期，请重新检查', 409))
      else resolve(msg.status)
    })
    process.send({ id, action, version })
  })
}
