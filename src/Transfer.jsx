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
      <div className="actions">
        {['导出数据', '导入数据'].map((t, i) => (
          <button
            key={t}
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
            选择活动日历导出的 ZIP
            文件。仅新增社区和活动，重复或冲突的活动会跳过。导入的名单和评论将公开显示，原浏览器身份不会迁移。
          </p>
          <label>
            选择迁移包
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
            导出范围
            <select value={community} onChange={(e) => choose(e.target.value)}>
              <option value="">全部社区</option>
              {all.map((c) => (
                <option key={c.slug} value={c.slug}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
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
            日期留空导出全部时间。ZIP 用于迁移，含资料链接、评分和评论。Excel
            仅用于查看活动清单。
          </p>
          <label>
            <input
              type="checkbox"
              checked={people}
              onChange={(e) => names(e.target.checked)}
            />{' '}
            包含参与人名单和网页报名
          </label>
          <label>
            <input
              type="checkbox"
              checked={art}
              onChange={(e) => images(e.target.checked)}
            />{' '}
            包含已缓存的活动配图（仅 ZIP）
          </label>
          <p>
            请妥善保管文件。发起人和评论昵称会随活动导出，不含接口配置或浏览器标识。
          </p>
          <div className="actions">
            <button
              className="primary"
              disabled={busy}
              onClick={() => run(() => download(false))}
            >
              导出 ZIP
            </button>
            <button
              className="border"
              disabled={busy}
              onClick={() => run(() => download(true))}
            >
              导出 Excel
            </button>
          </div>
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
