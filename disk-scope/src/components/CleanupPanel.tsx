// Copyright (c) 2026 Asky Zheng. All rights reserved.
// Licensed under the MIT License (see LICENSE).

import { useState } from 'react'
import type { CleanupResult } from '../types'
import { formatBytes } from '../types'
import { api } from '../api'
import { useI18n } from '../i18n'
import { useEscape } from '../useEscape'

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
  undoCount: number
  onUndo: () => Promise<void>
}

export default function CleanupPanel({ items, onRemove, onClear, onClose, onExecuted,
  undoCount, onUndo }: Props) {
  const { t } = useI18n()
  const [executing, setExecuting] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [execError, setExecError] = useState('')
  const [result, setResult] = useState<CleanupResult | null>(null)
  useEscape(() => {
    if (executing) return
    if (confirming) setConfirming(false)
    else onClose()
  })

  const safeItems = items.filter((i) => i.risk === 'safe')
  const protectedItems = items.filter((i) => i.risk === 'protected')
  const totalBytes = safeItems.reduce((s, i) => s + i.size, 0)
  const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window

  const execute = async () => {
    if (executing || safeItems.length === 0) return
    setExecuting(true)
    setExecError('')
    try {
      const res = await api.cleanup(safeItems.map((i) => i.path))
      // Browser demo backend does not report freed space; estimate locally from the list size
      if (!res.toRecycleBin && res.freedBytes === 0) {
        res.freedBytes = safeItems.reduce((s, i) => s + i.size, 0)
      }
      setResult(res)
      onExecuted(res)
    } catch (e) {
      setExecError(t('cleanup.execFailed', { msg: (e as Error).message }))
    } finally {
      setExecuting(false)
      setConfirming(false)
    }
  }

  if (result) {
    return (
      <div className="modal-mask" onClick={onClose}>
        <div className="modal" onClick={(e) => e.stopPropagation()}>
          <h3>{t('cleanup.result')}</h3>
          <div className="cleanup-summary-box">
            <div className="cs-stat"><span>{t('cleanup.succeeded')}</span><b className="ok">{result.succeeded}</b></div>
            <div className="cs-stat"><span>{t('cleanup.failed')}</span><b className={result.failed ? 'bad' : ''}>{result.failed}</b></div>
            <div className="cs-stat"><span>{t('cleanup.freed')}</span><b className="ok">{formatBytes(result.freedBytes)}</b></div>
          </div>
          <div className="cleanup-note">
            {result.toRecycleBin ? t('cleanup.noteBin') : (isTauri ? t('cleanup.notePermanent') : t('cleanup.noteDemo'))}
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
            {undoCount > 0 && (
              <button className="btn" onClick={() => void onUndo().then(onClose)}>{t('cleanup.undo')}</button>
            )}
            <button className="btn primary" onClick={onClose}>{t('cleanup.done')}</button>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="modal-mask" onClick={onClose}>
      <div className="modal modal-wide" onClick={(e) => e.stopPropagation()}>
        <h3>{t('cleanup.title')}</h3>
        <p>{isTauri ? t('cleanup.descTauri') : t('cleanup.descDemo')}</p>

        {items.length === 0 ? (
          <div className="cleanup-empty">{t('cleanup.empty')}</div>
        ) : (
          <>
            <div className="cleanup-list">
              {items.map((it) => (
                <div key={it.path} className={`cleanup-item ${it.risk}`}>
                  <span className="cleanup-risk">
                    {it.risk === 'checking' ? '…' : it.risk === 'protected' ? t('cleanup.protected') : t('cleanup.safe')}
                  </span>
                  <span className="cleanup-name" title={it.path}>{it.name}</span>
                  <span className="cleanup-size">{formatBytes(it.size)}</span>
                  <button className="btn-icon" onClick={() => onRemove(it.path)} title={t('cleanup.remove')}>×</button>
                </div>
              ))}
            </div>

            <div className="cleanup-summary">
              <span>{t('cleanup.summary', { n: safeItems.length, size: formatBytes(totalBytes) })}</span>
              {protectedItems.length > 0 && <span className="cleanup-warn">{t('cleanup.warnProtected', { n: protectedItems.length })}</span>}
            </div>

            {execError && <div className="cleanup-warn">{execError}</div>}

            {confirming ? (
              <div className="confirm-box">
                <div className="confirm-title">{t('cleanup.confirmTitle')}</div>
                <div>{t('cleanup.confirmBody', { n: safeItems.length, size: formatBytes(totalBytes) })}</div>
                <div className="confirm-actions">
                  <button className="btn" onClick={() => setConfirming(false)}>{t('cleanup.cancel')}</button>
                  <button className="btn primary" onClick={execute} disabled={executing}>
                    {executing ? t('cleanup.executing') : t('cleanup.confirmMove')}
                  </button>
                </div>
              </div>
            ) : (
              <div className="modal-actions">
                <button className="btn" onClick={onClose}>{t('cleanup.close')}</button>
                <button className="btn" onClick={onClear}>{t('cleanup.clearList')}</button>
                <button className="btn primary" onClick={() => setConfirming(true)}
                  disabled={safeItems.length === 0 || executing}>{t('cleanup.execute')}</button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  )
}
