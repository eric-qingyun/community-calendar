// Only the final numbered block is a roster. Preserve numbered talk outlines.
function entry(line) {
  const match = line.trim().match(/^([0-9０-９]{1,4})[.、．)）:：]\s*(.*)$/u)
  return (
    match && {
      number: Number(match[1].normalize('NFKC')),
      name: match[2].trim(),
    }
  )
}
function nickname(line) {
  return line
    .replace(
      /\s*(?:\+1|[（(]?(?:有第|停车|凑个|搭车|求拼|求搭|开车带|可带车|到场时间|备注[:：]).*|1[3-9]\d{9}.*)$/u,
      '',
    )
    .trim()
}
export function nameKey(name) {
  return name.normalize('NFKC').toLowerCase().replace(/\s+/g, '')
}
export function uniqueNames(names) {
  const result = new Map()
  for (const name of names) {
    const key = nameKey(name)
    if (key && !result.has(key)) result.set(key, name.trim())
  }
  return [...result.values()]
}
export function splitRelay(raw) {
  const source = raw.replace(/\r\n?/g, '\n').trim()
  const marker = source.match(/(?:^|\n)\s*[#＃]\s*接龙/)
  const text = marker
    ? source.slice(marker.index + marker[0].length).trim()
    : source
  const lines = text.split('\n')
  for (let i = lines.length - 1; i >= 0; i--) {
    const first = entry(lines[i])
    if (first?.number !== 1 || !first.name) continue
    const intro = lines.slice(0, i).join('\n').trim()
    if (
      /(?:内容|议程|流程|安排|提纲|问题|主题|事项|环节)\s*[:：]?$/.test(intro)
    )
      continue
    const rest = lines
      .slice(i + 1)
      .map(entry)
      .filter(Boolean)
    if (rest.length && rest[0].number <= 1) continue
    if (
      !marker &&
      !rest.length &&
      i &&
      lines[i - 1].trim() &&
      !/接龙|报名/.test(intro)
    )
      continue
    if (/[。；：]|^\d+\s*[月日点:：]/.test(first.name)) continue
    const names = uniqueNames(
      [first, ...rest].map((item) => nickname(item.name)),
    )
    return { text: intro, host: names[0] || '', names }
  }
  return { text, host: '', names: [] }
}

// An existing event may receive a participants-only list, without the host.
export function relayParticipants(relay, host = relay.host) {
  return relay.host && nameKey(relay.host) === nameKey(host || '')
    ? relay.names.slice(1)
    : relay.names
}
