import { createHash, randomUUID } from 'node:crypto'

// The public tables keep local ids (in particular the browser's registration
// key). Only uid, timestamp, source and the public value cross a site boundary.
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
const linkId = (url) =>
  createHash('sha256').update(new URL(url).href).digest('hex')
const retention = 30 * 86400000
const fields = [
  'title',
  'description',
  'host',
  'location',
  'day',
  'start',
  'end',
  'tags',
]
const identity = ['community', 'title', 'day', 'start', 'end', 'location']
const kinds = ['event', 'roster', 'vote', 'rating', 'comment', 'link']
function valid(ok) {
  if (!ok) throw Error('Invalid sync record')
}

export function syncStore({
  db,
  sql,
  clean,
  roster,
  publicName,
  engagement,
  transaction,
  replaceRoster,
  enabled,
}) {
  db.exec(`
    CREATE INDEX IF NOT EXISTS active_events_day ON events(day) WHERE deleted=0;
    CREATE TABLE IF NOT EXISTS sync_edits(event TEXT,kind TEXT,ref TEXT,stamp INTEGER,PRIMARY KEY(event,kind,ref));
    CREATE TABLE IF NOT EXISTS sync_fields(event TEXT,field TEXT,stamp INTEGER,source TEXT,PRIMARY KEY(event,field));
    CREATE TABLE IF NOT EXISTS sync_life(event TEXT PRIMARY KEY,deletedAt INTEGER,stamp INTEGER,source TEXT);
    CREATE TABLE IF NOT EXISTS sync_aliases(alias TEXT PRIMARY KEY,event TEXT,lineage TEXT);
    CREATE INDEX IF NOT EXISTS aliases_target ON sync_aliases(event);
    CREATE TABLE IF NOT EXISTS sync_legacy(event TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS sync_origins(event TEXT PRIMARY KEY,lineage TEXT);
    CREATE TABLE IF NOT EXISTS sync_events(
      seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE, community TEXT, lineage TEXT);
    CREATE TABLE IF NOT EXISTS sync_parts(
      event TEXT, kind TEXT, uid TEXT, ref TEXT, stamp INTEGER, source TEXT, data TEXT,
      PRIMARY KEY(event,kind,uid));
    CREATE TABLE IF NOT EXISTS sync_dirty(event TEXT PRIMARY KEY, stamp INTEGER);
    CREATE TABLE IF NOT EXISTS sync_removals(
      event TEXT, kind TEXT, ref TEXT, PRIMARY KEY(event,kind,ref));
    INSERT OR IGNORE INTO sync_dirty SELECT id,0 FROM events;
    INSERT OR IGNORE INTO sync_dirty SELECT event,0 FROM sync_parts
      WHERE kind='event' AND data IS NOT NULL AND NOT EXISTS
        (SELECT 1 FROM events WHERE id=sync_parts.event);
  `)
  // Only an operation performed by this application is evidence of removal.
  // Temporary triggers belong to this connection; the resulting intent is
  // persistent, in the same transaction as the mutation, even across a crash.
  for (const [table, action, kind, ref] of [
    ['votes', 'DELETE', 'vote', 'OLD.visitor'],
    ['event_ratings', 'DELETE', 'rating', 'OLD.visitor'],
    ['event_comments', 'DELETE', 'comment', 'OLD.id'],
    ['event_links', 'DELETE', 'link', 'OLD.url'],
    ['event_links', 'UPDATE', 'link', 'OLD.url'],
    ['events', 'UPDATE', 'event', "''"],
  ]) {
    const event = table === 'events' ? 'OLD.id' : 'OLD.event'
    const condition =
      table === 'events'
        ? 'OLD.deleted=0 AND NEW.deleted=1'
        : action === 'UPDATE'
          ? 'OLD.url != NEW.url'
          : '1'
    db.exec(`CREATE TEMP TRIGGER removal_${table}_${action} AFTER ${action} ON ${table}
      WHEN ${condition} AND EXISTS (SELECT 1 FROM sync_parts WHERE event=${event})
      BEGIN INSERT OR IGNORE INTO sync_removals VALUES(${event},'${kind}',${ref}); END;`)
  }
  const source = randomUUID()
  const now = "CAST(unixepoch('subsec')*1000 AS INTEGER)"
  // Persist edit time in the same transaction, even between two polls or restarts.
  db.exec(`CREATE TEMP TRIGGER life_change AFTER UPDATE OF deleted ON events
    WHEN OLD.deleted != NEW.deleted BEGIN
      UPDATE covers SET version=NEW.version WHERE event=NEW.id;
      INSERT INTO sync_life VALUES(NEW.id,CASE WHEN NEW.deleted THEN ${now} ELSE 0 END,${now},'${source}')
      ON CONFLICT(event) DO UPDATE SET deletedAt=excluded.deletedAt,
        stamp=max(excluded.stamp,stamp+1),source=excluded.source; END;`)
  for (const field of fields) {
    db.exec(`CREATE TEMP TRIGGER field_${field} AFTER UPDATE OF content ON events
      WHEN json_extract(OLD.content,'$.${field}') IS NOT json_extract(NEW.content,'$.${field}')
      BEGIN INSERT INTO sync_edits VALUES(NEW.id,'field','${field}',${now})
      ON CONFLICT(event,kind,ref) DO UPDATE SET stamp=excluded.stamp; END;`)
  }
  const components = {
    events: ['event'],
    rosters: ['roster'],
    votes: ['vote', 'visitor'],
    vote_names: ['vote', 'visitor'],
    event_comments: ['comment', 'id'],
    event_ratings: ['rating', 'visitor'],
    event_links: ['link', 'url'],
  }
  // Queued by the same transaction as a local edit (including ZIP import).
  // On restart compare existing rows too, in case sync was switched off.
  for (const table of [
    'events',
    'rosters',
    'votes',
    'vote_names',
    'event_ratings',
    'event_comments',
    'event_links',
  ]) {
    for (const action of ['INSERT', 'UPDATE', 'DELETE']) {
      const ref =
        (action === 'DELETE' ? 'OLD.' : 'NEW.') +
        (table === 'events' ? 'id' : 'event')
      const [kind, key] = components[table]
      const refKey = key ? (action === 'DELETE' ? 'OLD.' : 'NEW.') + key : "''"
      db.exec(`CREATE TEMP TRIGGER dirty_${table}_${action} AFTER ${action} ON ${table}
        BEGIN INSERT INTO sync_edits VALUES(${ref},'${kind}',${refKey},${now})
          ON CONFLICT(event,kind,ref) DO UPDATE SET stamp=excluded.stamp;
          INSERT INTO sync_dirty VALUES(${ref},CAST(unixepoch('subsec')*1000 AS INTEGER))
          ON CONFLICT(event) DO UPDATE SET stamp=excluded.stamp; END;`)
    }
  }
  const current = sql('SELECT * FROM sync_events WHERE id=?')
  const changed = sql(
    'INSERT OR REPLACE INTO sync_events(id,community,lineage) VALUES(?,?,?)',
  )
  const parts = sql('SELECT * FROM sync_parts WHERE event=?')
  const save = sql(
    'INSERT OR REPLACE INTO sync_parts(event,kind,uid,ref,stamp,source,data) VALUES(?,?,?,?,?,?,?)',
  )
  const removed = sql('SELECT kind,ref FROM sync_removals WHERE event=?')
  const clearRemoved = sql('DELETE FROM sync_removals WHERE event=?')
  const clearDirty = sql('DELETE FROM sync_dirty WHERE event=?')
  function clear(id) {
    sql('DELETE FROM sync_edits WHERE event=?').run(id)
    clearRemoved.run(id)
    clearDirty.run(id)
  }
  function intact(ok) {
    if (!ok)
      throw Object.assign(Error('本站同步记录不完整，已暂停同步'), {
        code: 'SYNC_GAP',
        status: 503,
      })
  }
  const eventRow = sql('SELECT content,version,deleted FROM events WHERE id=?')
  const localRows = {
    vote: sql(
      'SELECT v.visitor ref,n.name FROM votes v LEFT JOIN vote_names n USING(event,visitor) WHERE v.event=? ORDER BY v.rowid',
    ),
    rating: sql(
      'SELECT visitor ref,score FROM event_ratings WHERE event=? ORDER BY rowid',
    ),
    comment: sql(
      'SELECT id ref,name,text,stamp FROM event_comments WHERE event=? ORDER BY id',
    ),
    link: sql(
      'SELECT id ref,title,url FROM event_links WHERE event=? ORDER BY id',
    ),
  }
  const rank = (x, y) =>
    x.stamp - y.stamp ||
    (x.source === y.source ? 0 : x.source > y.source ? 1 : -1)

  const life = sql('SELECT deletedAt,stamp,source FROM sync_life WHERE event=?')
  const fieldRows = sql(
    'SELECT field,stamp,source FROM sync_fields WHERE event=? ORDER BY field',
  )
  const putField = sql('INSERT OR REPLACE INTO sync_fields VALUES(?,?,?,?)')
  const legacy = sql('SELECT 1 FROM sync_legacy WHERE event=?')
  const origin = sql('SELECT lineage FROM sync_origins WHERE event=?')
  const aliases = sql(
    'SELECT alias,lineage FROM sync_aliases WHERE event=? ORDER BY alias',
  )
  const alias = sql('SELECT event,lineage FROM sync_aliases WHERE alias=?')
  const resolve = (id) => alias.get(id)?.event ?? id
  function capture(id, time, exporting = false) {
    const row = eventRow.get(id)
    intact(row)
    const value = JSON.parse(row.content)
    const prior = current.get(id)
    const active = prior || enabled(value.community)
    if (!active && !exporting && !origin.get(id)) return clearDirty.run(id)
    const edits = new Map(
      sql('SELECT kind,ref,stamp FROM sync_edits WHERE event=?')
        .all(id)
        .map((x) => [
          x.kind + ':' + (x.kind === 'link' ? linkId(x.ref) : x.ref),
          x.stamp,
        ]),
    )
    const state = life.get(id)
    const permanent = row.deleted && !state?.deletedAt
    valid(!prior || prior.community === value.community)
    const previous = new Map(
      parts.all(id).map((x) => [x.kind + ':' + x.ref, x]),
    )
    const removals = new Set(
      removed
        .all(id)
        .map(
          ({ kind, ref }) => kind + ':' + (kind === 'link' ? linkId(ref) : ref),
        ),
    )
    if (prior || previous.size) {
      const main = previous.get('event:')
      intact(main)
      if (row.deleted)
        intact(main.data === null || state?.deletedAt || removals.has('event:'))
      else intact(main.data !== null)
    }
    let dirty = !prior || gaps.has(id) || (state && edits.has('event:'))
    const base = previous.get('event:')
    if (!permanent) {
      const before = base?.data && JSON.parse(base.data)
      const clocks = new Map(fieldRows.all(id).map((x) => [x.field, x]))
      for (const key of fields) {
        const old = clocks.get(key) || base
        if (
          !before ||
          JSON.stringify(before[key]) !== JSON.stringify(value[key])
        )
          putField.run(
            id,
            key,
            Math.max(
              edits.get('field:' + key) ||
                edits.get('event:') ||
                time ||
                Date.now(),
              (old?.stamp || 0) + 1,
            ),
            source,
          )
        else if (!clocks.has(key))
          putField.run(id, key, base.stamp, base.source)
      }
    }
    function note(kind, ref, body) {
      const key = kind + ':' + ref
      const old = previous.get(key)
      if (kind === 'vote' && body?.name === null && old?.data)
        intact(JSON.parse(old.data).name === null)
      previous.delete(key)
      const data = body === null ? null : JSON.stringify(body)
      if (old && old.data === data) return
      const uid =
        old?.uid ??
        (kind === 'link'
          ? ref
          : ['roster', 'event'].includes(kind)
            ? ''
            : randomUUID())
      save.run(
        id,
        kind,
        uid,
        ref,
        Math.max(edits.get(key) || time || Date.now(), (old?.stamp || 0) + 1),
        source,
        data,
      )
      dirty = true
    }
    note('event', '', permanent ? null : clean(value))
    if (!permanent) {
      const list = sql('SELECT names FROM rosters WHERE event=?').get(id)
      if (list) note('roster', '', JSON.parse(list.names))
      for (const [kind, stmt] of Object.entries(localRows)) {
        for (const { ref, ...body } of stmt.all(id))
          note(kind, kind === 'link' ? linkId(body.url) : String(ref), body)
      }
      for (const old of previous.values()) {
        if (old.data === null) continue
        intact(removals.has(old.kind + ':' + old.ref))
        note(old.kind, old.ref, null)
      }
    } else {
      sql("DELETE FROM sync_parts WHERE event=? AND kind!='event'").run(id)
    }
    if (dirty && active)
      changed.run(
        id,
        value.community,
        prior?.lineage ?? origin.get(id)?.lineage ?? id,
      )
    else if (!active)
      sql('INSERT OR IGNORE INTO sync_origins VALUES(?,?)').run(id, id)
    clear(id)
  }

  const gaps = new Map()
  function isolate(fn) {
    db.exec('SAVEPOINT sync_item')
    try {
      const result = fn()
      db.exec('RELEASE sync_item')
      return result
    } catch (e) {
      db.exec('ROLLBACK TO sync_item; RELEASE sync_item')
      throw e
    }
  }
  // The tombstone records the deletion, not the day a replica woke up.
  function purge(id, community) {
    for (const table of [
      'event_links',
      'event_comments',
      'event_ratings',
      'vote_names',
      'votes',
      'rosters',
      'covers',
      'sync_fields',
      'sync_life',
      'sync_parts',
    ])
      sql('DELETE FROM ' + table + ' WHERE event=?').run(id)
    sql('DELETE FROM history WHERE id=?').run(id)
    sql(
      "UPDATE events SET content=json_object('community',?),day=NULL WHERE id=?",
    ).run(community, id)
    clear(id)
  }
  function expire() {
    const expired = sql(
      'SELECT event,stamp,source FROM sync_life WHERE deletedAt>0 AND deletedAt<=?',
    ).all(Date.now() - retention)
    if (!expired.length) return
    transaction(() => {
      for (const { event: id, stamp, source: writer } of expired) {
        const row = eventRow.get(id)
        if (!row?.deleted) continue
        const prior = current.get(id)
        const community = JSON.parse(row.content).community
        purge(id, community)
        save.run(id, 'event', '', '', stamp, writer, null)
        if (prior) changed.run(id, prior.community, prior.lineage)
      }
    })
  }
  // Old versions could hide an expired remote event without scrubbing its body.
  const stale =
    sql(`SELECT p.event, e.content FROM sync_parts p JOIN events e ON e.id=p.event
    WHERE p.kind='event' AND p.data IS NULL AND e.deleted=1 AND json_valid(e.content)
    AND json_extract(e.content,'$.title') IS NOT NULL`).all()
  if (stale.length)
    transaction(() => {
      for (const { event, content } of stale) {
        const main = parts.all(event).find((p) => p.kind === 'event')
        purge(event, JSON.parse(content).community)
        save.run(event, 'event', '', '', main.stamp, main.source, null)
      }
    })
  function flush() {
    expire()
    if (!sql('SELECT 1 FROM sync_dirty LIMIT 1').get()) return
    transaction(() => {
      for (const { event, stamp } of sql('SELECT * FROM sync_dirty').all())
        try {
          isolate(() => capture(event, stamp))
          gaps.delete(event)
        } catch (e) {
          const community =
            current.get(event)?.community ||
            sql(
              "SELECT CASE WHEN json_valid(content) THEN json_extract(content,'$.community') END slug FROM events WHERE id=?",
            ).get(event)?.slug
          gaps.set(event, {
            community,
            id: event,
            reason: e.code === 'SYNC_GAP' ? 'missing' : 'invalid',
          })
        }
    })
  }
  function snapshot({ id, community, lineage }) {
    // Preserve distinct identifiers for duplicates that predate the input guard.
    const row = eventRow.get(id)
    const sibling = row && !row.deleted && match(JSON.parse(row.content), id)
    return {
      id,
      community,
      lineage,
      ...(sibling ? { separate: true } : {}),
      legacy: !!legacy.get(id),
      fields: fieldRows.all(id),
      life: life.get(id),
      aliases: aliases.all(id),
      items: parts.all(id).map(({ kind, uid, stamp, source, data }) => ({
        kind,
        uid,
        stamp,
        source,
        value: data === null ? null : JSON.parse(data),
      })),
    }
  }

  function normalize({ kind, uid, stamp, source, value: v }, community) {
    valid(
      kinds.includes(kind) &&
        typeof uid === 'string' &&
        (kind === 'link'
          ? /^[a-f0-9]{64}$/.test(uid)
          : ['event', 'roster'].includes(kind)
            ? uid === ''
            : uuid.test(uid)) &&
        typeof source === 'string' &&
        uuid.test(source) &&
        Number.isSafeInteger(stamp) &&
        stamp > 0 &&
        stamp < Date.now() + 86400000,
    )
    if (v === null) {
      valid(kind !== 'roster')
      return null
    }
    switch (kind) {
      case 'event':
        valid(v.community === community)
        return clean(v)
      case 'roster':
        return roster(v)
      case 'vote':
        return { name: v.name === null ? null : publicName(v.name) }
      case 'rating':
        valid(Number.isInteger(v.score) && v.score >= 1 && v.score <= 5)
        return { score: v.score }
      case 'comment':
        valid(
          Number.isSafeInteger(v.stamp) &&
            v.stamp >= 0 &&
            v.stamp < 4102444800000 &&
            typeof v.text === 'string' &&
            v.text.trim() &&
            v.text.length <= 1000,
        )
        return {
          name: v.name === '' ? '' : publicName(v.name),
          text: v.text,
          stamp: v.stamp,
        }
      case 'link': {
        const { title, url } = engagement.material(v)
        valid(linkId(url) === uid)
        return { title, url }
      }
    }
  }
  function writeEvent(id, v) {
    const old = eventRow.get(id)
    if (old) {
      sql('INSERT INTO history VALUES(?,?,?,?)').run(
        id,
        old.version,
        old.content,
        Date.now(),
      )
      sql('UPDATE events SET day=?,content=?,version=version+1 WHERE id=?').run(
        v.day,
        JSON.stringify(v),
        id,
      )
      sql('DELETE FROM covers WHERE event=?').run(id)
    } else {
      sql('INSERT INTO events VALUES(?,?,1,?,0)').run(
        id,
        v.day,
        JSON.stringify(v),
      )
    }
  }

  function apply(id, kind, uid, v, old) {
    const visitor = old?.ref ?? 'sync:' + uid
    switch (kind) {
      case 'event':
        writeEvent(id, v)
        return ''
      case 'roster':
        replaceRoster(id, v)
        return ''
      case 'vote':
        if (v === null)
          sql('DELETE FROM votes WHERE event=? AND visitor=?').run(id, visitor)
        else {
          sql('INSERT OR IGNORE INTO votes VALUES(?,?)').run(id, visitor)
          if (v.name === null)
            sql('DELETE FROM vote_names WHERE event=? AND visitor=?').run(
              id,
              visitor,
            )
          else
            sql('INSERT OR REPLACE INTO vote_names VALUES(?,?,?)').run(
              id,
              visitor,
              v.name,
            )
        }
        return visitor
      case 'rating':
        if (v === null)
          sql('DELETE FROM event_ratings WHERE event=? AND visitor=?').run(
            id,
            visitor,
          )
        else
          sql('INSERT OR REPLACE INTO event_ratings VALUES(?,?,?)').run(
            id,
            visitor,
            v.score,
          )
        return visitor
      case 'comment':
        if (v === null) {
          if (old)
            sql('DELETE FROM event_comments WHERE event=? AND id=?').run(
              id,
              old.ref,
            )
          return old?.ref ?? uid
        }
        if (old) {
          sql(
            'UPDATE event_comments SET name=?,text=?,stamp=?,version=version+1 WHERE event=? AND id=?',
          ).run(v.name, v.text, v.stamp, id, old.ref)
          return old.ref
        }
        return String(
          sql(
            'INSERT INTO event_comments(event,visitor,name,text,stamp) VALUES(?,?,?,?,?)',
          ).run(id, visitor, v.name, v.text, v.stamp).lastInsertRowid,
        )
      case 'link': {
        const link = localRows.link.all(id).find((x) => linkId(x.url) === uid)
        if (v === null) {
          if (link) sql('DELETE FROM event_links WHERE id=?').run(link.ref)
        } else if (link)
          sql(
            'UPDATE event_links SET title=?,url=?,version=version+1 WHERE id=?',
          ).run(v.title, v.url, link.ref)
        else
          sql('INSERT INTO event_links(event,title,url) VALUES(?,?,?)').run(
            id,
            v.title,
            v.url,
          )
        return uid
      }
    }
  }
  function validClock(x) {
    valid(
      x &&
        uuid.test(x.source) &&
        Number.isSafeInteger(x.stamp) &&
        x.stamp > 0 &&
        x.stamp < Date.now() + 86400000,
    )
  }
  const duplicate =
    sql(`SELECT id FROM events WHERE deleted=0 AND day=? AND id<>? AND json_valid(content)
    AND ${identity.map((key) => "json_extract(content,'$." + key + "')=?").join(' AND ')} ORDER BY id LIMIT 1`)
  function match(value, exclude = '') {
    return duplicate.get(value.day, exclude, ...identity.map((k) => value[k]))
      ?.id
  }
  // Stable local URLs, even after a duplicate changes its title or moves in time.
  function merge({
    id: remote,
    community,
    lineage,
    items,
    fields: clocks = [],
    life: state,
    aliases: others = [],
    legacy: incomingLegacy = false,
    separate = false,
  }) {
    valid(
      uuid.test(remote) &&
        uuid.test(lineage) &&
        Array.isArray(items) &&
        Array.isArray(others) &&
        Array.isArray(clocks),
    )
    const main = items.find((x) => x.kind === 'event')
    valid(main && (main.value !== null || items.length === 1))
    const value = normalize(main, community)
    const ids = [{ alias: remote, lineage }, ...others]
    const known = new Set()
    for (const entry of ids) {
      valid(uuid.test(entry.alias) && uuid.test(entry.lineage))
      const target = resolve(entry.alias)
      if (current.get(target) || eventRow.get(target)) known.add(target)
    }
    if (known.size > 1) return false
    const id =
      [...known][0] ||
      (!separate && value && !state?.deletedAt && match(value)) ||
      remote
    const prior = current.get(id)
    if (
      gaps.has(id) ||
      (!prior && eventRow.get(id)) ||
      (prior && prior.community !== community)
    )
      return false
    const localLegacy = !!legacy.get(id)
    // Two legacy replicas with the same lineage already share an event.
    // Only align rows from independent imports while the public identity agrees.
    const bothLegacy = localLegacy && incomingLegacy
    const legacyValue =
      bothLegacy &&
      prior &&
      value &&
      JSON.parse(eventRow.get(id)?.content ?? 'null')
    const sameIdentity =
      legacyValue && identity.every((k) => legacyValue[k] === value[k])
    const reconcile =
      value &&
      prior &&
      remote === id &&
      (Boolean(incomingLegacy) !== localLegacy ||
        (bothLegacy && (prior.lineage !== lineage || sameIdentity)))
    if (reconcile) {
      const before = JSON.parse(eventRow.get(id)?.content ?? 'null')
      if (!before || identity.some((k) => before[k] !== value[k])) return false
    }
    let joined = false,
      dirty = false
    for (const entry of ids) {
      const local = entry.alias === id ? prior : alias.get(entry.alias)
      if (
        local &&
        local.lineage !== entry.lineage &&
        !(reconcile && entry.alias === id)
      )
        return false
    }
    const oldParts = new Map(parts.all(id).map((x) => [x.kind + x.uid, x]))
    const oldMain = oldParts.get('event')
    const oldLife = life.get(id)
    if (state) {
      validClock(state)
      valid(
        Number.isSafeInteger(state.deletedAt) &&
          state.deletedAt >= 0 &&
          state.deletedAt <= state.stamp,
      )
    }
    // Only a newer explicit lifecycle change can supersede a purge.
    if (
      oldMain?.data === null &&
      value !== null &&
      (!state || rank(state, oldMain) <= 0)
    )
      return id
    if (value === null && oldLife && rank(oldLife, main) > 0) return id
    for (const entry of ids) {
      if (entry.alias === id || alias.get(entry.alias)) continue
      sql('INSERT INTO sync_aliases VALUES(?,?,?)').run(
        entry.alias,
        id,
        entry.lineage,
      )
      joined = !!prior
      dirty = true
    }
    // Old ZIPs lack stable ids for comments, votes and ratings. Match identical
    // public rows one-for-one, preserving the original browser's local reference.
    if (!prior && incomingLegacy && value)
      sql('INSERT OR IGNORE INTO sync_legacy VALUES(?)').run(id)
    const adoptOrigin = reconcile && localLegacy && !incomingLegacy
    if (reconcile) {
      const useRemote =
        adoptOrigin ||
        (localLegacy && incomingLegacy && main.source > oldMain.source)
      const candidates = new Map()
      for (const row of oldParts.values()) {
        if (!['vote', 'comment', 'rating'].includes(row.kind) || !row.data)
          continue
        const key = row.kind + row.data
        if (!candidates.has(key)) candidates.set(key, [])
        candidates.get(key).push(row)
      }
      items = items.map((item) => {
        if (!['vote', 'comment', 'rating'].includes(item.kind) || !item.value)
          return item
        const found = candidates
          .get(item.kind + JSON.stringify(normalize(item, community)))
          ?.pop()
        if (!found || found.uid === item.uid) return item
        if (!useRemote)
          return {
            ...item,
            uid: found.uid,
            stamp: found.stamp,
            source: found.source,
          }
        valid(!oldParts.has(item.kind + item.uid))
        sql(
          'UPDATE sync_parts SET uid=? WHERE event=? AND kind=? AND uid=?',
        ).run(item.uid, id, item.kind, found.uid)
        oldParts.delete(found.kind + found.uid)
        oldParts.set(item.kind + item.uid, found)
        dirty = true
        return item
      })
      if (adoptOrigin) {
        sql('DELETE FROM sync_legacy WHERE event=?').run(id)
        sql('INSERT OR REPLACE INTO sync_origins VALUES(?,?)').run(id, lineage)
        dirty = true
      }
    }
    if (value) {
      const local = oldMain && JSON.parse(oldMain.data)
      const oldFields = new Map(fieldRows.all(id).map((x) => [x.field, x]))
      const remoteFields = new Map(clocks.map((c) => [c.field, c]))
      const result = { ...value }
      const winners = new Map()
      for (const key of fields) {
        const before = oldFields.get(key) || oldMain
        const other = remoteFields.get(key) || main
        validClock(other)
        if (local && rank(before, other) >= 0) {
          result[key] = local[key]
          winners.set(key, before)
        } else winners.set(key, other)
      }
      // Competing edits to opposite ends of a time interval may invert it.
      if (result.end <= result.start) {
        const takeLocal =
          rank(winners.get('start'), winners.get('end')) > 0
            ? result.start === local.start
            : result.end === local.end
        for (const key of ['start', 'end']) {
          result[key] = (takeLocal ? local : value)[key]
          winners.set(
            key,
            takeLocal
              ? oldFields.get(key) || oldMain
              : remoteFields.get(key) || main,
          )
        }
      }
      for (const [key, clock] of winners) {
        if (!oldFields.has(key) || rank(clock, oldFields.get(key)) !== 0) {
          putField.run(id, key, clock.stamp, clock.source)
          dirty = true
        }
      }
      const data = JSON.stringify(clean(result))
      const winner = oldMain?.data && rank(oldMain, main) >= 0 ? oldMain : main
      if (oldMain?.data !== data) writeEvent(id, result)
      if (oldMain?.data !== data || winner !== oldMain) {
        save.run(id, 'event', '', '', winner.stamp, winner.source, data)
        dirty = true
      }
    } else if (!oldMain || oldMain.data !== null || rank(main, oldMain) > 0) {
      if (eventRow.get(id)) {
        sql('UPDATE events SET deleted=1,version=version+1 WHERE id=?').run(id)
        purge(id, community)
      }
      save.run(id, 'event', '', '', main.stamp, main.source, null)
      dirty = true
    }
    const seen = new Set()
    for (const part of items) {
      const { kind, uid } = part
      let { stamp, source: writer } = part
      let body = normalize(part, community)
      const key = kind + uid
      valid(!seen.has(key))
      seen.add(key)
      if (kind === 'event') continue
      const old = oldParts.get(key)
      if (old) {
        if (kind === 'roster' && joined) {
          const priorNames = JSON.parse(old.data)
          body = roster(
            rank(part, old) > 0
              ? [...body, ...priorNames]
              : [...priorNames, ...body],
          )
          stamp = Math.max(stamp, old.stamp) + 1
          writer = source
        } else {
          if (kind === 'comment' && old.data === null && body !== null) continue
          if (
            !(kind === 'comment' && old.data !== null && body === null) &&
            rank(part, old) <= 0
          )
            continue
        }
      }
      const data = body === null ? null : JSON.stringify(body)
      const ref =
        old && old.data === data ? old.ref : apply(id, kind, uid, body, old)
      save.run(id, kind, uid, ref, stamp, writer, data)
      dirty = true
    }
    if (value && state && (!oldLife || rank(state, oldLife) > 0)) {
      const deleted = Number(!!state.deletedAt)
      sql(
        'UPDATE events SET deleted=?,version=version+1 WHERE id=? AND deleted!=?',
      ).run(deleted, id, deleted)
      sql('INSERT OR REPLACE INTO sync_life VALUES(?,?,?,?)').run(
        id,
        state.deletedAt,
        state.stamp,
        state.source,
      )
      dirty = true
    }
    if (dirty)
      changed.run(
        id,
        community,
        adoptOrigin ? lineage : (prior?.lineage ?? lineage),
      )
    clear(id)
    return id
  }
  function trash(slug) {
    expire()
    return sql(`SELECT id,version,day,deletedAt,json_extract(content,'$.title') title,json_extract(content,'$.community') community
      FROM events JOIN sync_life ON event=id WHERE deleted=1 AND deletedAt>?
      AND (?='' OR json_extract(content,'$.community')=?) ORDER BY deletedAt DESC`)
      .all(Date.now() - retention, slug, slug)
      .map((row) => ({ ...row, expires: row.deletedAt + retention }))
  }
  function restore(id, version) {
    const state = life.get(id)
    if (!state?.deletedAt || state.deletedAt <= Date.now() - retention)
      return false
    const row = eventRow.get(id)
    if (row?.deleted && match(JSON.parse(row.content)))
      throw Object.assign(
        Error('已有同名、同时间、同地点的活动，请先调整现有活动后再恢复。'),
        { status: 409 },
      )
    return (
      sql(
        'UPDATE events SET deleted=0,version=version+1 WHERE id=? AND deleted=1 AND version=?',
      ).run(id, version).changes === 1
    )
  }
  // A ZIP carries only public, per-record identifiers. Neither visitor keys
  // nor local primary keys, peer credentials or deleted content are exported.
  function metadata(id, people) {
    isolate(() => capture(id, 0, true))
    const rows = parts.all(id)
    const state = life.get(id)
    const meta = {
      ...(state && !state.deletedAt ? { life: state } : {}),
      aliases: aliases.all(id),
      removals: rows
        .filter((r) => r.data === null && (people || r.kind !== 'vote'))
        .map(({ kind, uid, source, stamp }) => ({ kind, uid, source, stamp })),
      legacy: !!legacy.get(id),
      lineage: current.get(id)?.lineage ?? origin.get(id).lineage,
      fields: fieldRows.all(id),
    }
    for (const kind of [
      'vote',
      'rating',
      'comment',
      'link',
      'event',
      'roster',
    ]) {
      if (!people && ['roster', 'vote'].includes(kind)) continue
      const byRef = new Map(
        rows
          .filter((x) => x.kind === kind && x.data !== null)
          .map((x) => [x.ref, x]),
      )
      const refs = localRows[kind]
        ? localRows[kind]
            .all(id)
            .map((x) => (kind === 'link' ? linkId(x.url) : String(x.ref)))
        : ['']
      meta[kind] = refs
        .map((ref) => byRef.get(ref))
        .filter(Boolean)
        .map(({ uid, stamp, source }) => ({ uid, stamp, source }))
    }
    return meta
  }
  function seed(id, meta) {
    if (!meta || meta.legacy) sql('INSERT INTO sync_legacy VALUES(?)').run(id)
    if (!meta) {
      // Do not give imported text precedence just because the import ran later.
      sql('INSERT INTO sync_origins VALUES(?,?)').run(id, id)
      capture(id, 0, true)
      sql('UPDATE sync_fields SET stamp=1 WHERE event=?').run(id)
      sql('UPDATE sync_parts SET stamp=1 WHERE event=?').run(id)
      return
    }
    valid(uuid.test(meta.lineage))
    sql('INSERT INTO sync_origins VALUES(?,?)').run(id, meta.lineage)
    capture(id, 0, true)
    if (meta.life) {
      validClock(meta.life)
      valid(meta.life.deletedAt === 0)
      sql('INSERT INTO sync_life VALUES(?,0,?,?)').run(
        id,
        meta.life.stamp,
        meta.life.source,
      )
    }
    for (const entry of meta.aliases ?? []) {
      valid(
        uuid.test(entry.alias) &&
          uuid.test(entry.lineage) &&
          !eventRow.get(entry.alias) &&
          !current.get(entry.alias) &&
          !alias.get(entry.alias),
      )
      sql('INSERT INTO sync_aliases VALUES(?,?,?)').run(
        entry.alias,
        id,
        entry.lineage,
      )
    }
    for (const clock of meta.fields) {
      validClock(clock)
      valid(fields.includes(clock.field))
      putField.run(id, clock.field, clock.stamp, clock.source)
    }
    const rows = parts.all(id)
    for (const kind of kinds) {
      if (!meta[kind]?.length) continue
      const refs = localRows[kind]
        ? localRows[kind]
            .all(id)
            .map((x) => (kind === 'link' ? linkId(x.url) : String(x.ref)))
        : ['']
      valid(refs.length === meta[kind].length)
      const byRef = new Map(
        rows.filter((x) => x.kind === kind).map((x) => [x.ref, x]),
      )
      const seen = new Set()
      refs.forEach((ref, i) => {
        const { uid, source, stamp } = meta[kind][i]
        const row = byRef.get(ref)
        valid(row && !seen.has(uid))
        seen.add(uid)
        normalize(
          { kind, uid, source, stamp, value: JSON.parse(row.data) },
          JSON.parse(eventRow.get(id).content).community,
        )
        sql(
          'UPDATE sync_parts SET uid=?,stamp=?,source=? WHERE event=? AND kind=? AND ref=?',
        ).run(uid, stamp, source, id, kind, ref)
      })
    }
    for (const { kind, uid, stamp, source: writer } of meta.removals ?? []) {
      valid(['vote', 'comment', 'link', 'rating'].includes(kind))
      normalize({ kind, uid, stamp, source: writer, value: null })
      valid(
        !sql('SELECT 1 FROM sync_parts WHERE event=? AND kind=? AND uid=?').get(
          id,
          kind,
          uid,
        ),
      )
      const ref = kind === 'link' ? uid : 'sync:' + uid
      save.run(id, kind, uid, ref, stamp, writer, null)
    }
  }
  return {
    match,
    flush,
    snapshot,
    merge,
    isolate,
    gaps,
    resolve,
    trash,
    restore,
    metadata,
    seed,
    expire,
  }
}
