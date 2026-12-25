import { useState } from 'react'
import type { CleanupResult } from '../types'
import { formatBytes } from '../types'
import { api } from '../api'

export interface CleanupItem {
  path: string
  name: string
  size: number
  category: string
  risk: 'safe' | 'protected' | 'checking'
}

interface Props {
  items: CleanupItem[]
  onRemove: (path: string) => void
  onClear: () => void
  onClose: () => void
  onExecuted: (result: CleanupResult) => void
}

export default function CleanupPanel({ items, onRemove, onClear, onClose, onExecuted }: Props) {
  const [executing, setExecuting] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [result, setResult] = useState<CleanupResult | null>(null)

  const safeItems = items.filter((i) => i.risk === 'safe')
  const protectedItems = items.filter((i) => i.risk === 'protected')
  const totalBytes = safeItems.reduce((s, i) => s + i.size, 0)
  const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window

  const execute = async () => {
    setExecuting(true)
    try {
      const res = await api.cleanup(safeItems.map((i) => i.path))
      // 浏览器演示模式后端不返回释放空间，用清单大小本地估算
      if (!res.toRecycleBin && res.freedBytes === 0) {
        res.freedBytes = safeItems.reduce((s, i) => s + i.size, 0)
      }
      setResult(res)
      onExecuted(res)
    } finally {
      setExecuting(false)
      setConfirming(false)
    }
  }

  if (result) {
    return (
      <div className="modal-mask" onClick={onClose}>
        <div className="modal" onClick={(e) => e.stopPropagation()}>
          <h3>清理结果</h3>
          <div className="cleanup-summary-box">
            <div className="cs-stat"><span>成功</span><b className="ok">{result.succeeded}</b></div>
            <div className="cs-stat"><span>失败</span><b className={result.failed ? 'bad' : ''}>{result.failed}</b></div>
            <div className="cs-stat"><span>释放空间</span><b className="ok">{formatBytes(result.freedBytes)}</b></div>
          </div>
          <div className="cleanup-note">
            {result.toRecycleBin
              ? '文件已移入回收站，如需还原请到回收站恢复。'
              : '浏览器演示模式：未执行真实删除。'}
          </div>
          <div className="modal-list">
            {result.items.map((it) => (
              <div key={it.path} className={`cleanup-log-row ${it.ok ? 'ok' : 'bad'}`}>
                <span>{it.ok ? '✓' : '✕'}</span>
                <span className="cleanup-log-path" title={it.path}>{it.path}</span>
                <span>{it.message}</span>
              </div>
            ))}
          </div>
          <div className="modal-actions">
            <button className="btn primary" onClick={onClose}>完成</button>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="modal-mask" onClick={onClose}>
      <div className="modal modal-wide" onClick={(e) => e.stopPropagation()}>
        <h3>清理清单</h3>
        <p>
          {isTauri
            ? '确认后文件将移入回收站（可还原）。受保护的系统目录不可清理。'
            : '浏览器演示模式：不会真实删除文件，仅演示流程。'}
        </p>

        {items.length === 0 ? (
          <div className="cleanup-empty">清单为空。在图中或文件详情里点「加入清理清单」添加项目。</div>
        ) : (
          <>
            <div className="cleanup-list">
              {items.map((it) => (
                <div key={it.path} className={`cleanup-item ${it.risk}`}>
                  <span className="cleanup-risk">
                    {it.risk === 'checking' ? '…' : it.risk === 'protected' ? '保护' : '安全'}
                  </span>
                  <span className="cleanup-name" title={it.path}>{it.name}</span>
                  <span className="cleanup-size">{formatBytes(it.size)}</span>
                  <button className="btn-icon" onClick={() => onRemove(it.path)} title="移除">×</button>
                </div>
              ))}
            </div>

            <div className="cleanup-summary">
              <span>可清理 {safeItems.length} 项 · 预计释放 <b>{formatBytes(totalBytes)}</b></span>
              {protectedItems.length > 0 && <span className="cleanup-warn">{protectedItems.length} 项受保护，将跳过</span>}
            </div>

            {confirming ? (
              <div className="confirm-box">
                <div className="confirm-title">⚠ 确认清理</div>
                <div>即将把 <b>{safeItems.length}</b> 项移入回收站，释放约 <b>{formatBytes(totalBytes)}</b>。</div>
                <div className="confirm-actions">
                  <button className="btn" onClick={() => setConfirming(false)}>取消</button>
                  <button className="btn primary" onClick={execute} disabled={executing}>
                    {executing ? '执行中…' : '确认移入回收站'}
                  </button>
                </div>
              </div>
            ) : (
              <div className="modal-actions">
                <button className="btn" onClick={onClose}>关闭</button>
                <button className="btn" onClick={onClear}>清空清单</button>
                <button className="btn primary" onClick={() => setConfirming(true)}
                  disabled={safeItems.length === 0 || executing}>执行清理</button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  )
}
