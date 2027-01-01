// Only the final numbered block is a roster. Preserve numbered talk outlines.
function entry(line) {
  const match = line
    .trim()
    .match(/^([0-9０-９]{1,4})(?:[.、．)）:：]\s*|\s+)(.*)$/u)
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
    .replace(/\s+[^\s]+[?？]$/u, '')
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
  const agenda =
    /^(?:开场|主持人介绍|嘉宾介绍|自我介绍|签到入场|活动介绍|圆桌|自由交流|互动问答|主题分享|分组讨论|总结|休息|合影|如何|为什么|什么是|认识作者|精读|讨论感想|自带|凭票|领取|注意事项|\d{1,2}[:：点])/
  const heading = /(?:内容|议程|流程|安排|提纲|问题|主题|事项|环节)\s*[:：]?$/
  const numbered = lines.map((line) =>
    /^\s*\d{1,2}[.．]\d{1,2}(?:\s|日|号|$)/.test(line) ? null : entry(line),
  )
  const uncertain = (reason) => ({
    text: '',
    names: [],
    host: '',
    warning: reason,
  })
  const repeated =
    '检测到多段编号，请在议程前单独写一行“议程：”，并将接龙名单放在最后。'
  let start = -1
  for (let i = 0; i < lines.length; i++) {
    const first = numbered[i]
    if (first?.number !== 1) continue
    const before = lines.slice(0, i).join('\n').trim()
    if (start !== -1) return uncertain(repeated)
    if (heading.test(before)) continue
    if (
      !first.name ||
      agenda.test(first.name) ||
      /[。；：]|^\d+\s*[月日点:：]/.test(first.name)
    )
      continue
    start = i
  }
  if (start === -1) {
    if (numbered.some(Boolean) && !lines.some((l) => heading.test(l.trim())))
      return uncertain(
        '无法确定编号内容是议程还是名单。议程前请单独写一行“议程：”，接龙名单请从 1 开始编号。',
      )
    const review =
      numbered.some(Boolean) ||
      /(?:^|\n)\s*[①-⑳]|(?:^|\n)\s*[（(]\d+[）)]/u.test(text)
    return { text, host: '', names: [], ...(review ? { review: true } : {}) }
  }
  const intro = lines.slice(0, start).join('\n').trim()
  const roster = []
  let end = start,
    note = false
  for (let i = start; i < lines.length; i++) {
    const person = numbered[i]
    if (!person) continue
    if (person.number !== roster.length + 1 || !person.name)
      return uncertain('名单存在空行号或编号不连续，请核对序号后重试。')
    if (lines.slice(end + 1, i).some((l) => l.trim())) note = true
    const name = nickname(person.name)
    if (
      !name ||
      name.length > 40 ||
      /[。；！？?]$/.test(name) ||
      agenda.test(name)
    )
      return uncertain(
        '请检查名单，每个序号只保留一个昵称，议程前请单独写一行“议程：”。',
      )
    roster.push(name)
    end = i
  }
  const names = uniqueNames(roster)
  const footer = lines
    .slice(end + 1)
    .join('\n')
    .trim()
  if (
    footer &&
    !/^(?:备注|补充|通知|时间|地点|提示|注意)[：:][^\n]+$/.test(footer)
  )
    note = true
  const ambiguous =
    numbered.slice(0, start).some(Boolean) ||
    (!marker && intro && !/接龙|报名/.test(intro)) ||
    note
  return {
    text: [intro, footer].filter(Boolean).join('\n'),
    host: names[0],
    names,
    ...(ambiguous ? { review: true } : {}),
  }
}

// An existing event may receive a participants-only list, without the host.
export function relayParticipants(relay, host = relay.host) {
  return relay.host && nameKey(relay.host) === nameKey(host || '')
    ? relay.names.slice(1)
    : relay.names
}
