function minutes(value) {
  const [h, m] = value.split(':').map(Number)
  return h * 60 + m
}

// Intervals are half-open. Each connected group shares a width, and a
// column is free as soon as its previous activity ends.
export function layoutDay(events) {
  const items = events
    .map((event) => ({
      event,
      start: minutes(event.start),
      end: minutes(event.end),
    }))
    .sort((a, b) => a.start - b.start || b.end - a.end)
  let group = null,
    maxColumns = 1
  for (const item of items) {
    if (!group || item.start >= group.end)
      group = { end: item.end, columns: [] }
    const free = group.columns.findIndex((end) => end <= item.start)
    item.column = free < 0 ? group.columns.length : free
    group.columns[item.column] = item.end
    group.end = Math.max(group.end, item.end)
    item.group = group
    maxColumns = Math.max(maxColumns, group.columns.length)
  }
  return { items, maxColumns }
}

export function beijingClock(ms = Date.now()) {
  const local = new Date(ms + 8 * 3600000).toISOString()
  const time = local.slice(11, 16)
  return { date: local.slice(0, 10), time, minute: minutes(time) }
}
