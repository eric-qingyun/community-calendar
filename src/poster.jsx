import React, { useState, useEffect, useRef } from 'react'
import { modelList, modelNames } from './models'
import QRCode from 'qrcode'
import {
  Pencil,
  Plus,
  Trash2,
  Download,
  Sparkles,
  ArrowLeft,
  ZoomIn,
  X,
} from 'lucide-react'
import { link, api, dayOf, weeks } from './utils'

const personalConfigs = { image: [], analysis: [] }
let personalId = 0
// Compact adjacent credentials for transport only. Each entry remains independently editable.
function personalPayload(kind) {
  const entries = []
  for (const { url, key, model } of personalConfigs[kind]) {
    const last = entries.at(-1)
    if (last && last.url === url && last.key === key) last.model += ',' + model
    else entries.push({ url, key, model })
  }
  const [first, ...alternatives] = entries
  return alternatives.length ? { ...first, alternatives } : first
}
export const personalAnalysis = () => personalPayload('analysis')
const blank = { url: '', key: '', model: '' }
function Fields({ value, set, analysis, credentials }) {
  const count = modelNames(value.model).length
  return (
    <>
      {[
        ['url', '接口地址', 'https://example.com/v1'],
        ['model', '模型名称', analysis ? '填写分析模型' : '填写生图模型'],
        ['key', 'API Key', '输入新的密钥'],
      ]
        .filter(([k]) => credentials || k === 'model')
        .map(([k, title, hint]) =>
          k === 'model' && value.id ? (
            <label key={k}>
              {title}
              <input
                required
                spellCheck={false}
                autoComplete="off"
                autoCapitalize="none"
                placeholder={hint}
                value={value.model}
                onChange={(ev) => set({ ...value, model: ev.target.value })}
              />
            </label>
          ) : k === 'model' ? (
            <label key={k}>
              <span className="modelHeading">
                {title}
                <small>共 {count} 个</small>
              </span>
              <textarea
                rows={3}
                required
                placeholder={hint}
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                value={value.model}
                onChange={(ev) => set({ ...value, model: ev.target.value })}
              />
              <small>
                可用逗号或换行批量添加，重复项自动合并。保存后每个模型可单独管理。
              </small>
            </label>
          ) : (
            <label key={k}>
              {title}
              <input
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                autoComplete="off"
                required
                type={k === 'key' ? 'password' : k === 'url' ? 'url' : 'text'}
                placeholder={hint}
                value={value[k]}
                onChange={(ev) =>
                  set({
                    ...value,
                    [k]: ev.target.value.trim(),
                  })
                }
              />
            </label>
          ),
        )}
      {credentials && (
        <p>
          支持兼容 OpenAI 的 HTTPS 接口。只填域名时自动补全{' '}
          {analysis ? '/v1/chat/completions' : '/v1/images/generations'}。
        </p>
      )}
    </>
  )
}
function ProviderSelect({ kind, provider, pick, list, busy }) {
  const personal = personalConfigs[kind]
  const selected = personal.length
    ? 'private'
    : list.some((row) => row.id === provider)
      ? provider
      : 'shared'
  function choose(value) {
    if (personal.length) {
      const i = personal.findIndex((v) => String(v.id) === value)
      if (i > 0) personal.unshift(...personal.splice(i, 1))
      pick('private')
    } else pick(value)
  }
  return (
    <label>
      {kind === 'analysis' ? 'AI 分析使用的接口' : 'AI 生图使用的接口'}
      <select
        value={selected}
        disabled={
          busy || (personal.length ? personal.length === 1 : !list.length)
        }
        onChange={(e) => choose(e.target.value)}
      >
        {personal.length ? (
          personal.map((v, i) => (
            <option key={v.id} value={i ? String(v.id) : 'private'}>
              {v.model} · 个人
            </option>
          ))
        ) : (
          <>
            <option value="shared">
              {list.length
                ? '随机使用共享 API'
                : busy
                  ? '正在加载…'
                  : '暂无共享 API'}
            </option>
            {list.map((p) => (
              <option key={p.id} value={p.id}>
                {p.models?.[0] || '模型未配置'} · {p.sharer || '匿名'}
              </option>
            ))}
          </>
        )}
      </select>
    </label>
  )
}
export function Providers(props) {
  const [kind, setKind] = useState('image')
  return (
    <>
      <div className="modeBar">
        {['image', 'analysis'].map((k) => (
          <button
            key={k}
            disabled={props.busy}
            aria-pressed={kind === k}
            onClick={() => setKind(k)}
          >
            {k === 'image' ? '生图 API' : '分析 API'}
          </button>
        ))}
      </div>
      <ProviderPanel key={kind} kind={kind} {...props} />
    </>
  )
}
function ModelRow({ endpoint, item, personal = false, edit }) {
  const model = item.model || '配置不可用'
  const analysis = endpoint === 'analysis-providers'
  const [result, setResult] = useState(null)
  const [pending, wait] = useState(false)
  const [confirm, ask] = useState(false)
  async function test(confirmed = false) {
    if (pending) return
    if (!analysis && !confirmed) {
      ask(true)
      return
    }
    ask(false)
    wait(true)
    setResult(null)
    try {
      setResult(
        await api(
          endpoint + '/test',
          'POST',
          personal
            ? {
                provider: 'private',
                url: item.url,
                key: item.key,
                model,
                position: 1,
              }
            : { provider: item.id, position: 1 },
        ),
      )
    } catch (error) {
      setResult({
        ok: false,
        status: error.status,
        message:
          error instanceof TypeError
            ? '无法连接活动日历，请检查网络后重试。'
            : error.message,
      })
    } finally {
      wait(false)
    }
  }
  const label = personal ? model : model + ' · ' + (item.sharer || '匿名')
  return (
    <div className="modelTest">
      <div className="probeLine">
        <span className="probeLabel">
          <span className="probeName">{model}</span>
          {!personal && (
            <span className="probeSharer"> · {item.sharer || '匿名'}</span>
          )}
        </span>
        <div className="modelActions">
          <button
            type="button"
            title={'单独测试 ' + label}
            className="probeAction"
            disabled={pending || !item.model}
            onClick={() => test()}
          >
            {pending ? '测试中…' : result ? '重测' : '测试'}
          </button>
          <button
            type="button"
            title="编辑模型"
            aria-label={'编辑 ' + label}
            disabled={pending}
            onClick={() => edit(personal ? 'personal' : 'edit', item)}
          >
            <Pencil />
          </button>
          <button
            type="button"
            title="删除模型"
            aria-label={'删除 ' + label}
            className="danger"
            disabled={pending}
            onClick={() => edit(personal ? 'removePersonal' : 'remove', item)}
          >
            <Trash2 />
          </button>
        </div>
      </div>
      {confirm && (
        <div className="probeConfirm">
          测试会实际生成一张示例图，消耗所选接口的额度
          {!personal ? '，并计入免费次数' : ''}。图片不会保存。
          <div className="row">
            <button type="button" onClick={() => ask(false)}>
              取消
            </button>
            <button
              type="button"
              className="probeAction"
              onClick={() => test(true)}
            >
              确认测试
            </button>
          </div>
        </div>
      )}
      {result && (
        <div
          role="status"
          className={'probeDetail ' + (result.ok ? 'passed' : 'error')}
        >
          {result.ok ? '成功' : '失败'}
          {result.ms != null && ' · ' + result.ms + ' ms'} ·{' '}
          {result.status ? 'HTTP ' + result.status + ' · ' : ''}
          {result.ok
            ? analysis
              ? '已解析活动样例'
              : '已生成并读取示例图'
            : result.message}
        </div>
      )}
    </div>
  )
}
function ProviderPanel({ run, busy, toast, kind, apiChoices, chooseProvider }) {
  const analysis = kind === 'analysis',
    endpoint = analysis ? 'analysis-providers' : 'providers'
  const personal = personalConfigs[kind]
  const provider = apiChoices[kind]
  const pick = (value) => chooseProvider(kind, value)
  const [list, setList] = useState([]),
    [mode, setMode] = useState(''),
    [value, set] = useState(blank),
    [replace, toggle] = useState(false)
  const removing = mode === 'remove' || mode === 'removePersonal'
  const local = mode === 'personal' || mode === 'removePersonal'
  const load = () =>
    api(endpoint + '?models=1').then((rows) => {
      setList(rows)
      if (
        !personal.length &&
        provider !== 'shared' &&
        !rows.some((r) => r.id === provider)
      )
        pick('shared')
    })
  useEffect(() => {
    run(load)
  }, [])
  function edit(m, v) {
    setMode(m)
    set({ ...blank, ...v })
    toggle(false)
  }
  function save(ev) {
    ev.preventDefault()
    run(async () => {
      const { id, sharer, url, key } = value
      const model = removing ? '' : modelList(value.model)
      if (id && model.includes(','))
        throw Error('编辑时只能填写一个模型，请用添加按钮新增模型。')
      if (local) {
        const next = personal.slice()
        const index = next.findIndex((v) => v.id === id)
        if (removing) next.splice(index, 1)
        else if (id) next[index] = { id, url, key, model }
        else {
          for (const name of model.split(',')) {
            if (
              !next.some(
                (v) => v.model === name && v.url === url && v.key === key,
              )
            )
              next.push({ id: ++personalId, url, key, model: name })
          }
        }
        personalConfigs[kind] = next
        pick(next.length ? 'private' : 'shared')
      } else {
        await api(
          endpoint + (id ? '/' + id : ''),
          removing ? 'DELETE' : id ? 'PUT' : 'POST',
          removing
            ? {}
            : id && !replace
              ? { sharer, model, keepCredentials: true }
              : { sharer, url, key, model },
        )
        await load()
      }
      edit('')
      toast(removing ? '已删除该模型' : '已保存')
    })
  }
  return mode ? (
    <form onSubmit={save} autoComplete="off">
      <button type="button" onClick={() => edit('')}>
        <ArrowLeft />
        返回列表
      </button>
      {removing ? (
        <>
          <h3>确认删除「{value.model || '配置不可用'}」？</h3>
          <p>
            {local
              ? '只移除本页的这个个人模型。'
              : '共享者 · ' +
                (value.sharer || '匿名') +
                '。删除后所有人都将无法使用这条共享配置。'}
            其他模型不受影响。
          </p>
        </>
      ) : (
        <>
          {local ? (
            <p>
              仅本页有效，刷新即清空。个人模型全部失败后，活动内容会转给共享接口，个人密钥不会转发给共享方。
            </p>
          ) : (
            <>
              <label>
                共享者名称（选填，公开）
                <input
                  maxLength={24}
                  placeholder="姓名或昵称，留空为匿名"
                  value={value.sharer || ''}
                  onChange={(ev) => set({ ...value, sharer: ev.target.value })}
                />
              </label>
              <p>
                共享者和模型名称会公开。地址与密钥加密保存。任何人都能使用额度、修改或删除配置，建议使用限额密钥。
              </p>
              {value.id && (
                <label className="row">
                  <input
                    type="checkbox"
                    checked={replace}
                    onChange={(e) => toggle(e.target.checked)}
                  />
                  为此模型更换地址和密钥
                </label>
              )}
            </>
          )}
          <Fields
            analysis={analysis}
            value={value}
            set={set}
            credentials={local || !value.id || replace}
          />
        </>
      )}
      <button
        disabled={busy}
        className={'primary ' + (removing ? 'redbg' : '')}
      >
        {removing
          ? '确认删除'
          : value.id
            ? '保存修改'
            : local
              ? '本页使用'
              : '确认共享'}
      </button>
    </form>
  ) : (
    <>
      <ProviderSelect {...{ kind, provider, pick, list, busy }} />
      <p>
        优先使用个人模型。未配置或全部失败时，随机尝试共享模型。
        {analysis ? '活动正文' : '活动名称、标签和部分简介'}
        会发送给实际调用的接口。
      </p>
      <p>测试只向该模型发送固定样例，会消耗接口额度。</p>
      <hr />
      <div className="provider">
        <h3>个人 API</h3>
        <button className="border" onClick={() => edit('personal')}>
          <Plus />
          添加个人 API
        </button>
      </div>
      <p>仅本页有效，刷新即清空。</p>
      {personal.length > 0 && (
        <div className="modelTests">
          {personal.map((item) => (
            <ModelRow key={item.id} {...{ item, endpoint, edit }} personal />
          ))}
        </div>
      )}
      <hr />
      <div className="provider">
        <h3>共享 API</h3>
        <button className="border" onClick={() => edit('share')}>
          <Plus />
          添加共享 API
        </button>
      </div>
      <p>任何人均可使用和管理。接口地址和密钥不公开。</p>
      <div className="modelTests">
        {list.map((row) => (
          <ModelRow
            key={row.id}
            endpoint={endpoint}
            item={{ id: row.id, model: row.models?.[0], sharer: row.sharer }}
            edit={edit}
          />
        ))}
      </div>
    </>
  )
}
async function poster(e, name, blob) {
  const canvas = document.createElement('canvas')
  canvas.width = 1080
  canvas.height = 1
  const g = canvas.getContext('2d'),
    black = '#181714',
    red = '#f14227'
  function rect(color, x, y, w, h) {
    g.fillStyle = color
    g.fillRect(x, y, w, h)
  }
  function font(size, weight = 600) {
    g.font = weight + ' ' + size + 'px Arial,"PingFang SC",sans-serif'
  }
  function text(s, x, y, max = 944, color = black) {
    g.fillStyle = color
    g.fillText(s, x, y, max)
  }
  const segmenter =
    typeof Intl.Segmenter === 'function'
      ? new Intl.Segmenter('zh', { granularity: 'grapheme' })
      : null
  function wrap(value, width = 944) {
    const result = []
    for (const paragraph of value
      .replace(/\r\n?/g, '\n')
      .replace(/\t/g, '    ')
      .split('\n')) {
      const chars = segmenter
        ? Array.from(segmenter.segment(paragraph), (a) => a.segment)
        : Array.from(paragraph)
      let line = ''
      for (const ch of chars) {
        if (line && g.measureText(line + ch).width > width) {
          result.push(line)
          line = ''
        }
        line += ch
      }
      result.push(line)
    }
    return result
  }
  // Measure with the final fonts before resizing. Resizing resets canvas state.
  const blocks = []
  // The illustration determines the poster height. Never cut source pixels to fit a banner.
  const illustration = blob ? await createImageBitmap(blob) : null
  const artHeight = illustration
    ? Math.max(1, Math.round((1080 * illustration.height) / illustration.width))
    : 470
  const artBottom = 116 + artHeight
  let y = artBottom + 52
  function block(value, size, weight, leading, after, color = black) {
    if (!value) return
    font(size, weight)
    const rows = wrap(value)
    blocks.push({ rows, size, weight, leading, color, top: y })
    y += rows.length * leading + after
  }
  block(
    e.title,
    e.title.length > 24 ? 62 : 76,
    900,
    e.title.length > 24 ? 80 : 94,
    24,
  )
  block(
    (blob ? e.day + '   周' + weeks[dayOf(e.day)] + '    /    ' : '') +
      e.start +
      ' – ' +
      e.end,
    38,
    700,
    55,
    12,
    '#1849cb',
  )
  block(
    [e.location, e.host && '发起人 · ' + e.host]
      .filter(Boolean)
      .join('   /   '),
    34,
    600,
    51,
    0,
  )
  y += 36
  block(e.description, 36, 400, 57, 48)
  font(30)
  const tags = e.tags.length
    ? wrap(e.tags.map((t) => '#' + t).join('   '), 645)
    : []
  const footer = Math.max(310, tags.length * 43 + 135)
  const rule = Math.max(artBottom + 634, y),
    height = rule + footer
  // Keep unusually tall images within mobile canvas limits without dropping lines.
  const scale = Math.min(1, 14000 / height)
  canvas.width = Math.ceil(1080 * scale)
  canvas.height = Math.ceil(height * scale)
  g.scale(scale, scale)
  rect('#f9f6ed', 0, 0, 1080, height)
  rect(black, 0, 0, 1080, 116)
  font(40, 800)
  text(name, 62, 74, 540, 'white')
  font(28, 700)
  text('COMMUNITY  /  EVENT', 706, 70, 320, '#ffbf04')
  if (illustration) {
    try {
      g.drawImage(illustration, 0, 116, 1080, artHeight)
    } finally {
      illustration.close()
    }
  } else {
    const img = new Image()
    img.src = '/art.svg'
    await img.decode()
    g.drawImage(img, 0, 116, 1080, 324)
    rect('#ffc20b', 0, 440, 1080, 146)
    font(80, 900)
    text(e.day.replaceAll('-', '.'), 65, 542)
    font(48)
    text('周' + weeks[dayOf(e.day)], 865, 532)
  }
  rect(black, 0, artBottom, 1080, 5)
  for (const { rows, size, weight, leading, color, top } of blocks) {
    font(size, weight)
    rows.forEach((line, i) =>
      text(line, 68, top + size + i * leading, 944, color),
    )
  }
  rect(black, 60, rule, 960, 4)
  const qr = await QRCode.toCanvas(link(e), {
    margin: 4,
    width: 264,
    errorCorrectionLevel: 'M',
  })
  const middle = rule + Math.floor(footer / 2)
  g.imageSmoothingEnabled = false
  g.drawImage(qr, 760, middle - 132)
  const callout = middle + Math.round((tags.length * 43) / 2) + 20
  font(30)
  tags.forEach((line, i) =>
    text(line, 68, callout - 92 - (tags.length - i - 1) * 43, 645),
  )
  rect(red, 68, callout - 38, 44, 44)
  font(42, 800)
  text('微信扫码查看详情并报名', 142, callout, 590)
  const src = canvas.toDataURL('image/png')
  canvas.width = canvas.height = 1
  if (src === 'data:,')
    throw new Error('当前设备无法导出超长图片，请用电脑重试')
  return src
}
function PosterPreview({ src }) {
  const zoom = useRef(null)
  return (
    <>
      <button
        className="posterFit"
        type="button"
        aria-label="放大查看海报"
        onClick={() => {
          zoom.current.showModal()
          zoom.current.scrollTop = 0
        }}
      >
        <img className="preview" src={src} alt="活动海报" />
        <span>
          <ZoomIn />
          放大查看
        </span>
      </button>
      <dialog
        className="posterZoom"
        ref={zoom}
        aria-label="海报大图"
        onCancel={(ev) => ev.stopPropagation()}
      >
        <div className="dialogtop">
          <h2>海报大图</h2>
          <button
            type="button"
            aria-label="关闭大图"
            onClick={() => zoom.current.close()}
          >
            <X />
          </button>
        </div>
        <img src={src} alt="活动海报大图" />
      </dialog>
    </>
  )
}
export function Poster({ e, name, run, busy, back, provider, pick }) {
  const [list, setList] = useState([]),
    [src, setSrc] = useState('')
  useEffect(() => {
    run(async () => {
      const saved = e.importedCover
        ? await api('events/' + e.id + '/cover').catch(() => null)
        : null
      setSrc(await poster(e, name, saved).catch(() => poster(e, name)))
      const rows = await api('providers?models=1')
      setList(rows)
      if (provider !== 'private' && !rows.some((r) => r.id === provider))
        pick('shared')
    })
  }, [])
  return (
    <>
      <div className="posterLayout">
        {src ? <PosterPreview src={src} /> : <div role="status">正在排版…</div>}
        <div className="posterSettings">
          <button className="posterBack" onClick={back}>
            <ArrowLeft />
            活动详情
          </button>
          <ProviderSelect kind="image" {...{ provider, pick, list, busy }} />
          <p>
            优先使用个人接口。未配置或失败时，会将活动名、标签及部分简介发送给共享接口。微信内可长按图片保存。
          </p>
          <div className="actions">
            <button
              className="border"
              disabled={busy || (provider !== 'private' && !list.length)}
              onClick={() =>
                run(async () => {
                  const img = await api('events/' + e.id + '/cover', 'POST', {
                    provider,
                    ...(provider === 'private' ? personalPayload('image') : {}),
                  })
                  setSrc(await poster(e, name, img))
                })
              }
            >
              <Sparkles />
              {busy ? '生成中…' : '生成 AI 配图'}
            </button>
            {src && (
              <a className="primary" download={e.title + '.png'} href={src}>
                <Download />
                保存海报
              </a>
            )}
          </div>
        </div>
      </div>
    </>
  )
}
