import React, { useState } from 'react'
import { api, today } from './utils'
import { zipSync, strToU8, strFromU8 } from 'fflate'
import { Download, Upload } from 'lucide-react'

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
  const [imp, setImp] = useState(false),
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
          e.ratings.length,
          e.comments.length,
          ...(people
            ? [
                [...new Set([...e.roster, ...e.votes.filter(Boolean)])].join(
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
            width: [4, 8, 11].includes(i) ? 40 : 16,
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
        {['导出数据', '导入数据'].map((t, i) => (
          <button
            key={t}
            aria-pressed={imp === !!i}
            disabled={busy || done}
            className={imp === !!i ? 'primary' : 'border'}
            onClick={() => {
              setImp(!!i)
              msg('')
              set(null)
            }}
          >
            {i ? <Upload /> : <Download />}
            {t}
          </button>
        ))}
      </div>
      {done ? (
        <button className="primary" onClick={() => location.reload()}>
          刷新查看日历
        </button>
      ) : imp ? (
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
                新增社区 {preview.stats.communities} 个 · 新增活动{' '}
                {preview.stats.added} 场<br />
                重复 {preview.stats.duplicate} 场 · 冲突{' '}
                {preview.stats.conflict} 场<br />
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
          <p>ZIP 可迁移活动、资料链接、评分和评论。Excel 仅含活动清单。</p>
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
