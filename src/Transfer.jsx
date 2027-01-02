import { uniqueNames } from './relay'
import React, { useState, useEffect } from 'react'
import { api, today } from './utils'
import { zipSync, strToU8, strFromU8 } from 'fflate'
import {
  ArrowLeftRight,
  Download,
  Upload,
  Trash2,
  RefreshCw,
} from 'lucide-react'
import Updates from './Updates.jsx'
import Sync from './Sync.jsx'

const archive = (bytes) => zipSync({ 'calendar.json': bytes }, { level: 0 })
async function read(file) {
  if (file.size > 32 * 1024 * 1024)
    throw Error('迁移包超过 32 MB，请按日期分批导出。')
  // Read only the single stored entry we generate. Never inflate arbitrary archives.
  const bytes = new Uint8Array(await file.arrayBuffer())
  const h = new DataView(bytes.buffer)
  if (
    h.getUint32(0, true) !== 0x04034b50 ||
    h.getUint16(8, true) !== 0 ||
    strFromU8(bytes.slice(30, 43)) !== 'calendar.json'
  )
    throw Error()
  const body = bytes.slice(43, 43 + h.getUint32(18, true))
  const check = archive(body)
  if (
    check.length !== bytes.length ||
    new DataView(check.buffer).getUint32(14, true) !== h.getUint32(14, true)
  )
    throw Error()
  return JSON.parse(strFromU8(body))
}
export default function Transfer({ all, slug }) {
  const [tab, setTab] = useState(0),
    [community, choose] = useState(slug || ''),
    [people, names] = useState(false),
    [art, images] = useState(true),
    [custom, setCustom] = useState(false),
    [from, start] = useState(''),
    [to, end] = useState(''),
    [busy, wait] = useState(false),
    [message, msg] = useState(''),
    [preview, set] = useState(null),
    [done, finish] = useState(false)
  async function run(fn) {
    wait(true)
    msg('')
    try {
      await fn()
    } catch (e) {
      msg(e.message || '文件无效，请使用活动日历导出的原始 ZIP 包。')
    } finally {
      wait(false)
    }
  }
  async function download(excel) {
    const data = await api('transfer', 'POST', {
      action: 'export',
      slug: community,
      people,
      art: art && !excel,
      from,
      to,
    })
    const file = '活动日历-' + (community || '全部社区') + '-' + today()
    if (excel) {
      const { default: write } = await import('write-excel-file/browser')
      const rows = [
        [
          '社区',
          '日期',
          '开始',
          '结束',
          '活动',
          '地点',
          '发起人',
          '标签',
          '简介',
          '平均评分',
          '评分数',
          '评论数',
          ...(people ? ['参与人'] : []),
        ],
        ...data.events.map((e) => [
          all.find((c) => c.slug === e.community)?.name || e.community,
          e.day,
          e.start,
          e.end,
          e.title,
          e.location,
          e.host,
          e.tags.join('、'),
          e.description,
          e.averageRating ?? '',
          e.ratings.length,
          e.comments.length,
          ...(people
            ? [
                uniqueNames([...e.roster, ...e.votes.filter(Boolean)]).join(
                  '、',
                ),
              ]
            : []),
        ]),
      ]
      await write(
        rows.map((r) =>
          r.map((value) => ({
            value,
            type: typeof value === 'number' ? Number : String,
          })),
        ),
        {
          columns: rows[0].map((_, i) => ({
            width: [4, 8, 12].includes(i) ? 40 : 16,
          })),
        },
        { worker: false },
      ).toFile(file + '.xlsx')
    } else {
      const a = document.createElement('a')
      a.href = URL.createObjectURL(
        new Blob([archive(strToU8(JSON.stringify(data)))], {
          type: 'application/zip',
        }),
      )
      a.download = file + '.zip'
      a.click()
      setTimeout(() => URL.revokeObjectURL(a.href), 60000)
    }
    msg('已生成文件，共 ' + data.events.length + ' 场活动。')
  }
  return (
    <div className="migration">
      <div className="transferTabs">
        {['导出数据', '导入数据', '双向同步', '回收站', '系统更新'].map(
          (t, i) => (
            <button
              key={t}
              aria-pressed={tab === i}
              disabled={busy || done}
              className={tab === i ? 'primary' : 'border'}
              onClick={() => {
                setTab(i)
                msg('')
                set(null)
              }}
            >
              {
                [
                  <Download />,
                  <Upload />,
                  <ArrowLeftRight />,
                  <Trash2 />,
                  <RefreshCw />,
                ][i]
              }
              {t}
            </button>
          ),
        )}
      </div>
      {done ? (
        <button className="primary" onClick={() => location.reload()}>
          刷新查看日历
        </button>
      ) : tab === 4 ? (
        <Updates />
      ) : tab === 3 ? (
        <Trash all={all} slug={community} choose={choose} />
      ) : tab === 2 ? (
        <Sync all={all} slug={slug} />
      ) : tab === 1 ? (
        <>
          <p>
            选择原始 ZIP
            文件后可预览变更。确认后只新增社区和活动，跳过重复与冲突项。
          </p>
          <label>
            迁移包（ZIP）
            <input
              type="file"
              accept=".zip"
              disabled={busy}
              onChange={(ev) => {
                const f = ev.target.files[0]
                set(null)
                if (f)
                  run(async () => {
                    const data = await read(f)
                    const stats = await api('transfer', 'POST', {
                      action: 'preview',
                      data,
                    })
                    set({ stats, data })
                  })
              }}
            />
          </label>
          <p>导入后名单和评论将公开显示，原浏览器身份不会迁移。</p>
          {preview && (
            <>
              <div className="migrationInfo">
                {!!preview.stats.similar && (
                  <p>
                    有 {preview.stats.similar}{' '}
                    场与包内其他活动同名、同时间和地点。将按各自的活动编号保留，请在导入后核对。
                  </p>
                )}
                {!!preview.stats.legacy && (
                  <p>
                    有 {preview.stats.legacy}{' '}
                    场活动来自旧版迁移包，缺少来源信息。请先核对，避免与已连接站点的记录重复。
                  </p>
                )}
                新增社区 {preview.stats.communities} 个 · 新增活动{' '}
                {preview.stats.added} 场<br />
                重复 {preview.stats.duplicate} 场 · 冲突{' '}
                {preview.stats.conflict} 场<br />
                {preview.stats.conflicts?.length > 0 && (
                  <details>
                    <summary>查看跳过的冲突活动</summary>
                    {preview.stats.conflicts.map((item, i) => (
                      <p key={i}>
                        /{item.community} · {item.day} {item.start} {item.title}{' '}
                        — {item.reason}
                      </p>
                    ))}
                  </details>
                )}
                {preview.data.communities.map((c) => c.name).join('、')}
              </div>
              <button
                className="primary"
                disabled={
                  busy || !(preview.stats.added + preview.stats.communities)
                }
                onClick={() =>
                  run(async () => {
                    const s = await api('transfer', 'POST', {
                      action: 'import',
                      data: preview.data,
                    })
                    finish(true)
                    msg(
                      '已新增 ' +
                        s.communities +
                        ' 个社区、' +
                        s.added +
                        ' 场活动，跳过 ' +
                        (s.duplicate + s.conflict) +
                        ' 场。',
                    )
                  })
                }
              >
                确认导入
              </button>
            </>
          )}
        </>
      ) : (
        <>
          <label>
            选择社区
            <select value={community} onChange={(e) => choose(e.target.value)}>
              <option value="">全部社区</option>
              {all.map((c) => (
                <option key={c.slug} value={c.slug}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            时间范围
            <select
              value={custom ? 'range' : 'all'}
              onChange={(e) => {
                setCustom(e.target.value === 'range')
                start('')
                end('')
              }}
            >
              <option value="all">全部时间</option>
              <option value="range">自定义日期</option>
            </select>
          </label>
          {custom && (
            <>
              {' '}
              <div className="migrationDates">
                <label>
                  开始日期
                  <input
                    type="date"
                    value={from}
                    onChange={(e) => start(e.target.value)}
                  />
                </label>
                <label>
                  结束日期
                  <input
                    type="date"
                    value={to}
                    onChange={(e) => end(e.target.value)}
                  />
                </label>
              </div>
              <p>
                {from && to && from > to
                  ? '结束日期不能早于开始日期'
                  : '开始或结束日期留空，表示不限。'}
              </p>
            </>
          )}
          <div className="transferExtras">
            <strong>附加内容</strong>
            <label>
              <input
                type="checkbox"
                checked={people}
                onChange={(e) => names(e.target.checked)}
              />
              参与人名单与网页报名
            </label>
            <label>
              <input
                type="checkbox"
                checked={art}
                onChange={(e) => images(e.target.checked)}
              />
              已缓存的活动配图<small>仅 ZIP</small>
            </label>
          </div>
          <p>
            Excel 包含平均评分和评分数，未评分时均分留空。ZIP
            还保留每次打分、评论和资料链接。
          </p>
          <div className="actions">
            <button
              className="primary"
              disabled={busy || !!(from && to && from > to)}
              onClick={() => run(() => download(false))}
            >
              导出 ZIP
            </button>
            <button
              className="border"
              disabled={busy || !!(from && to && from > to)}
              onClick={() => run(() => download(true))}
            >
              导出 Excel
            </button>
          </div>
          <p>
            文件包含发起人等公开信息，请妥善保管。接口配置和浏览器标识不会导出。
          </p>
          <FeedLink key={community} community={community} />
        </>
      )}
      {(busy || message) && (
        <div role="status" className="migrationInfo">
          {busy ? '正在处理…' : message}
        </div>
      )}
    </div>
  )
}

function Trash({ all, slug, choose }) {
  const [rows, setRows] = useState(null),
    [message, setMessage] = useState(''),
    [busy, wait] = useState(false)
  useEffect(() => {
    const ctrl = new AbortController()
    setRows(null)
    setMessage('')
    api(
      'trash?community=' + encodeURIComponent(slug),
      'GET',
      undefined,
      ctrl.signal,
    )
      .then((data) => {
        if (!ctrl.signal.aborted) setRows(data)
      })
      .catch((e) => {
        if (!ctrl.signal.aborted) setMessage(e.message)
      })
    return () => ctrl.abort()
  }, [slug])
  async function restore(row) {
    if (
      !window.confirm(
        '恢复「' +
          row.title +
          '」及其名单、资料和评价？已连接的站点也将同步恢复。',
      )
    )
      return
    wait(true)
    try {
      await api('trash/restore', 'POST', { id: row.id, version: row.version })
      location.reload()
    } catch (e) {
      setMessage(e.message)
      wait(false)
    }
  }
  return (
    <>
      <label>
        选择社区
        <select
          value={slug}
          disabled={busy}
          onChange={(e) => choose(e.target.value)}
        >
          <option value="">全部社区</option>
          {all.map((c) => (
            <option key={c.slug} value={c.slug}>
              {c.name}
            </option>
          ))}
        </select>
      </label>
      <p>活动删除后保留 30 天。恢复时会一并找回报名、资料链接、评分和评论。</p>
      <p role="status">
        {message || (!rows ? '正在读取…' : !rows.length ? '回收站为空。' : '')}
      </p>
      {rows?.map((row) => (
        <div className="trashRow" key={row.id}>
          <div>
            <strong>{row.title}</strong>
            <p>
              {all.find((c) => c.slug === row.community)?.name} · {row.day}
            </p>
            <p>
              {new Date(row.expires).toLocaleString('zh-CN', {
                timeZone: 'Asia/Shanghai',
                hour12: false,
              })}{' '}
              到期
            </p>
          </div>
          <button
            disabled={busy}
            className="border"
            onClick={() => restore(row)}
          >
            恢复
          </button>
        </div>
      ))}
    </>
  )
}

function FeedLink({ community }) {
  const [status, setStatus] = useState('')
  const url = new URL('/api/v1/events', location.origin)
  if (community) url.searchParams.set('community', community)
  return (
    <details className="feedLink">
      <summary>订阅活动数据 · 开放 API</summary>
      <p>
        供网页或小程序只读访问。按上方社区生成链接，默认返回从今天起 30
        天的活动，独立于导出日期。
      </p>
      <input
        aria-label="订阅地址"
        readOnly
        value={url.href}
        onFocus={(e) => e.target.select()}
      />
      <div className="actions">
        <a
          className="border"
          target="_blank"
          rel="noopener noreferrer"
          href={url.href}
        >
          预览 JSON
        </a>
        <button
          className="primary"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(url.href)
              setStatus('已复制订阅地址')
            } catch {
              setStatus('请选中上方网址手动复制')
            }
          }}
        >
          复制订阅地址
        </button>
      </div>
      {status && <p role="status">{status}</p>}
      <p>
        使用 GET 定时读取，无需密钥。可传 from、to
        指定起止日期（YYYY-MM-DD，最多 366 天）。每页 100 场，按 next
        读取后续页，直到返回 null。建议每 5 分钟更新一次。
      </p>
      <p>仅含公开活动信息和评分汇总，不含参与人名单、评论或接口配置。</p>
    </details>
  )
}
