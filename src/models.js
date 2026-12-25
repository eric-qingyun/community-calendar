// The browser and server use the same ordering for display, tests and fallback.
export function modelNames(raw) {
  if (typeof raw !== 'string') return []
  return [
    ...new Set(
      raw
        .split(/[,，\r\n]+/)
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  ]
}

export function modelList(raw) {
  const names = modelNames(raw)
  if (!names.length)
    throw Object.assign(new Error('请至少填写一个模型名称。'), { status: 400 })
  if (names.some((name) => /\s/.test(name) || name.length > 500))
    throw Object.assign(
      new Error(
        '每个模型名称最多 500 个字符，不能含空格。请用逗号或换行分隔。',
      ),
      { status: 400 },
    )
  return names.join(',')
}
