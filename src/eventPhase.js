// All event dates and times are supplied in Beijing time, including on non-Chinese devices.
export function eventPhase({ day, start, end }, now = Date.now()) {
  const at = (time) => Date.parse(day + 'T' + time + ':00+08:00')
  if (now >= at(end)) return 'ended'
  if (now >= at(start)) return 'live'
  return 'upcoming'
}
