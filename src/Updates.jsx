import React, { useState, useEffect, useRef } from 'react'
import { api } from './utils'
import { RefreshCw } from 'lucide-react'
import { version } from '../package.json'

export default function Updates() {
  const [state, setState] = useState(null)
  const [error, setError] = useState('')
  const [confirm, setConfirm] = useState('')
  const [waiting, setWaiting] = useState(false)
  const [clock, tick] = useState(Date.now)
  const timer = useRef(),
    seq = useRef(0)
  async function refresh(action, attempt = 0) {
    const id = ++seq.current
    clearTimeout(timer.current)
    setWaiting(true)
    try {
      const info = await api(
        'system/update',
        action ? 'POST' : 'GET',
        action
          ? { action, ...(action === 'install' ? { version: confirm } : {}) }
          : undefined,
      )
      if (id !== seq.current) return
      setState(info)
      setError('')
      tick(Date.now())
      if (info.busy || info.checking)
        timer.current = setTimeout(() => refresh(), 1600)
    } catch (e) {
      if (id !== seq.current) return
      if (!action && attempt < 8) {
        setError('正在重新连接日历…')
        timer.current = setTimeout(() => refresh(undefined, attempt + 1), 1800)
      } else {
        setError(e.message)
        setState(null)
      }
    } finally {
      if (id === seq.current) {
        setWaiting(false)
        setConfirm('')
      }
    }
  }
  useEffect(() => {
    refresh()
    const interval = setInterval(() => tick(Date.now()), 10000)
    return () => {
      seq.current++
      clearTimeout(timer.current)
      clearInterval(interval)
    }
  }, [])
  if (!state)
    return (
      <>
        <p role="status">{error || '正在读取版本…'}</p>
        {error && (
          <button className="border" onClick={() => refresh()}>
            重新连接
          </button>
        )}
      </>
    )
  const {
    enabled,
    current,
    latest,
    checked,
    last,
    checking,
    busy,
    newer,
    available,
    retryAt,
  } = state
  const reload = current !== version
  const blocked = busy || checking || waiting
  const cooldown = Math.ceil((retryAt - clock) / 60000)
  const headline = !enabled
    ? '未启用网页更新'
    : busy
      ? '正在更新，请稍候…'
      : checking
        ? '正在检查新版本…'
        : state.error
          ? '暂时无法检查版本'
          : newer
            ? '发现新版本'
            : '已是最新版本'
  return (
    <div className="updatePanel">
      <div className="releaseStatus" role="status">
        <strong>{headline}</strong>
        <div>
          当前版本 v{current}
          {latest && newer && <b> → v{latest}</b>}
        </div>
      </div>
      {error && <p role="alert">{error}</p>}
      {!enabled ? (
        <p>请由部署者在服务器上安装并启用更新组件。日历可继续使用。</p>
      ) : (
        <>
          {state.error && <p>{state.error}</p>}
          {state.notes && (
            <div>
              <strong>{newer ? '新版内容' : '本版内容'}</strong>
              <p className="releaseNotes">{state.notes}</p>
            </div>
          )}
          {newer && !available && (
            <p role="alert">
              此版本需要部署者核对运行环境、数据库或同步协议，无法通过网页更新。
            </p>
          )}
          {available && (
            <p>
              兼容当前数据库和同步协议。更新前会自动备份，启动检查失败会恢复旧版程序。
            </p>
          )}
          {busy && <p>仅重启本站日历。页面会自动重新连接，请勿重复操作。</p>}
          {last && !busy && (
            <p>
              最近操作 · {new Date(last.at).toLocaleString('zh-CN')} · v
              {last.version} {last.message}
            </p>
          )}
          {cooldown > 0 && <p>更新失败后暂停重试，还需约 {cooldown} 分钟。</p>}
          {reload && !busy ? (
            <button className="primary" onClick={() => location.reload()}>
              刷新页面
            </button>
          ) : confirm ? (
            <>
              <div className="migrationInfo">
                确定安装 v{confirm}{' '}
                吗？本站所有社区将一起更新，日历会短暂中断。请先保存正在编辑的内容。
              </div>
              <div className="actions">
                <button
                  className="border"
                  disabled={blocked}
                  onClick={() => setConfirm('')}
                >
                  暂不更新
                </button>
                <button
                  className="primary"
                  disabled={blocked}
                  onClick={() => refresh('install')}
                >
                  确认更新
                </button>
              </div>
            </>
          ) : (
            <div className="actions">
              <button
                className="border"
                disabled={blocked || clock - checked < 60000}
                onClick={() => refresh('check')}
              >
                <RefreshCw />
                检查更新
              </button>
              {available && (
                <button
                  className="primary"
                  disabled={blocked || cooldown > 0}
                  onClick={() => setConfirm(latest)}
                >
                  立即更新
                </button>
              )}
            </div>
          )}
          {checked && (
            <p>
              上次检查 · {new Date(checked).toLocaleString('zh-CN')}
              <br />
              每天自动检查，确认后才会安装。两次检查至少间隔 1 分钟。
            </p>
          )}
        </>
      )}
    </div>
  )
}
