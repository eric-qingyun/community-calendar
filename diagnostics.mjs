// Only these local descriptions cross the API boundary. Never echo provider payloads.
export const failures = {
  unavailable: '没有可用的模型渠道，请检查模型名称、密钥分组和模型权限。',
  auth: '接口授权失败，请检查密钥是否正确或已过期。',
  permission: '访问被拒绝，请检查密钥权限和服务商的访问限制。',
  quota: '接口额度不足，请检查余额和密钥限额。',
  rate: '接口请求过于频繁，请稍后再试。',
  timeout: '响应超时，请稍后重试。',
  server: '上游服务暂时不可用，请稍后重试。',
  endpoint: '接口路径或请求方式不匹配，请检查接口地址。',
  redirect: '接口发生重定向，请填写最终的 HTTPS 地址。',
  rejected: '服务未接受请求，请检查模型和接口格式。',
  connection: '无法连接服务，请检查服务地址和网络。',
  dns: '无法解析服务域名，请核对域名和公网 IPv4 解析。',
  tls: 'HTTPS 证书校验失败，请检查服务证书和域名。',
  format: '返回内容无法识别为活动信息，请检查模型是否支持返回活动 JSON。',
  image: '返回内容中没有可用的 PNG、JPEG 或 WebP 图片，请检查生图接口格式。',
  download: '已收到图片地址，但下载失败，请检查图片链接是否可公开访问。',
  size: '上游响应超过 20 MB，请减小返回内容。',
}
export function upstreamError(status, payload) {
  const cause = payload?.error
  const detail = [
    cause?.code,
    cause?.type,
    typeof cause === 'string' ? cause : cause?.message,
  ]
    .join(' ')
    .slice(0, 4096)
  let kind
  if (
    /insufficient_quota|quota_exceeded|insufficient_balance|余额不足|额度不足|配额不足|billing_hard_limit/i.test(
      detail,
    )
  )
    kind = 'quota'
  else if (
    /model_not_found|no available channel|无可用渠道|无可用的模型渠道/i.test(
      detail,
    )
  )
    kind = 'unavailable'
  else if (/invalid_api_key|invalid_token|无效的令牌/i.test(detail))
    kind = 'auth'
  else if (/rate_limit_exceeded|rate_limit_error/i.test(detail)) kind = 'rate'
  else if (status === 200) kind = 'rejected'
  return Object.assign(new Error(), { upstreamStatus: status, kind })
}
export function failureType(error, received) {
  if (error.unavailable) return 'unavailable'
  if (Object.hasOwn(failures, error.kind)) return error.kind
  const status = error.upstreamStatus
  if (status === 401) return 'auth'
  if (status === 403) return 'permission'
  if (status === 402) return 'quota'
  if (status === 429) return 'rate'
  if (status === 404 || status === 405) return 'endpoint'
  if (status >= 300 && status < 400) return 'redirect'
  if (
    status === 408 ||
    status === 504 ||
    ['AbortError', 'TimeoutError'].includes(error.name) ||
    error.code === 'ETIMEDOUT'
  )
    return 'timeout'
  if (status >= 500) return 'server'
  if (status) return 'rejected'
  if (['ENOTFOUND', 'EAI_AGAIN', 'ENODATA'].includes(error.code)) return 'dns'
  if (
    /^(ERR_TLS|CERT_|DEPTH_ZERO|UNABLE_TO_VERIFY|UNABLE_TO_GET_ISSUER|SELF_SIGNED)/.test(
      error.code,
    )
  )
    return 'tls'
  return received ? 'format' : 'connection'
}
export function testTarget(items, position) {
  if (!Number.isInteger(position) || position < 1 || position > items.length)
    throw Object.assign(Error('请刷新接口列表并选择有效的模型序号。'), {
      status: 400,
    })
  return items[position - 1]
}
export function report(started, error, received = false) {
  const kind = error ? failureType(error, received) : 'ok'
  return {
    ok: !error,
    ms: Date.now() - started,
    status: error ? error.upstreamStatus || (received ? 200 : 0) : 200,
    kind,
    message: error ? failures[kind] : '测试成功',
  }
}
