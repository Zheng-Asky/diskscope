// Copyright (c) 2026 Asky Zheng. All rights reserved.
// Licensed under the MIT License (see LICENSE).

import { useEffect, useMemo, useState } from 'react'
import { api } from '../api'
import type { InstalledApp } from '../types'
import { formatBytes } from '../types'
import { useI18n } from '../i18n'
import { useEscape } from '../useEscape'

interface Props {
  onClose: () => void
  onNotify: (msg: string) => void
  onAddLocation: (app: InstalledApp) => void
}

type SortKey = 'size' | 'name' | 'date'

function formatInstallDate(raw: string): string {
  if (/^\d{8}$/.test(raw)) return `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}`
  return raw || '—'
}

export default function InstalledAppsPanel({ onClose, onNotify, onAddLocation }: Props) {
  const { t } = useI18n()
  const [apps, setApps] = useState<InstalledApp[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [filter, setFilter] = useState('')
  const [sort, setSort] = useState<SortKey>('size')
  const [onlyUninstallable, setOnlyUninstallable] = useState(false)
  const [confirmTarget, setConfirmTarget] = useState<InstalledApp | null>(null)
  const [opening, setOpening] = useState(false)
  const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window

  useEscape(() => {
    if (opening) return
    if (confirmTarget) setConfirmTarget(null)
    else onClose()
  })

  const load = async () => {
    setLoading(true)
    setError('')
    try { setApps(await api.installedApps()) }
    catch (e) { setError((e as Error).message) }
    finally { setLoading(false) }
  }

  useEffect(() => { void load() }, [])

  const visible = useMemo(() => {
    const q = filter.trim().toLowerCase()
    const list = apps.filter((a) =>
      (!onlyUninstallable || a.hasUninstaller) &&
      (!q || a.name.toLowerCase().includes(q) || a.publisher.toLowerCase().includes(q)
        || a.version.toLowerCase().includes(q)))
    return list.sort((a, b) => {
      if (sort === 'name') return a.name.localeCompare(b.name)
      if (sort === 'date') return b.installDate.localeCompare(a.installDate)
      return b.estimatedSize - a.estimatedSize || a.name.localeCompare(b.name)
    })
  }, [apps, filter, onlyUninstallable, sort])

  const totalBytes = useMemo(() => apps.reduce((s, a) => s + a.estimatedSize, 0), [apps])
  const uninstallable = useMemo(() => apps.filter((a) => a.hasUninstaller).length, [apps])

  const openSettings = async () => {
    if (!confirmTarget || opening) return
    setOpening(true)
    setError('')
    try {
      await api.openUninstallSettings()
      onNotify(t('apps.opened'))
      setConfirmTarget(null)
    } catch (e) {
      setError((e as Error).message)
    } finally { setOpening(false) }
  }

  const revealFolder = async (app: InstalledApp) => {
    try { await api.revealInExplorer(app.installLocation) }
    catch (e) { onNotify(t('insight.openFailed', { msg: (e as Error).message })) }
  }

  const copyName = async (name: string) => {
    try {
      await navigator.clipboard.writeText(name)
      onNotify(t('apps.copied'))
    } catch { onNotify(name) }
  }

  const canClean = (app: InstalledApp) =>
    /^[A-Za-z]:\\/.test(app.installLocation.trim()) && !app.installLocation.includes('..')

  return (
    <div className="modal-mask" onClick={onClose}>
      <div className="modal modal-apps" onClick={(e) => e.stopPropagation()}>
        <div className="apps-head">
          <div>
            <h3>{t('apps.title')}</h3>
            <p>{t('apps.desc')}</p>
          </div>
          <button className="btn btn-sm" onClick={() => void load()} disabled={loading}>{t('apps.refresh')}</button>
        </div>

        {!isTauri && apps.length === 0 && !loading ? (
          <div className="apps-empty">{t('apps.desktopOnly')}</div>
        ) : (
          <>
            <div className="apps-toolbar">
              <input className="sp-input apps-search" value={filter}
                onChange={(e) => setFilter(e.target.value)} placeholder={t('apps.search')} />
              <select className="sp-input sp-small" value={sort} onChange={(e) => setSort(e.target.value as SortKey)}>
                <option value="size">{t('apps.sortSize')}</option>
                <option value="name">{t('apps.sortName')}</option>
                <option value="date">{t('apps.sortDate')}</option>
              </select>
              <label className="sched-check">
                <input type="checkbox" checked={onlyUninstallable}
                  onChange={(e) => setOnlyUninstallable(e.target.checked)} />
                {t('apps.onlyUninstallable')}
              </label>
              <span className="apps-stats">
                {t('apps.count', { n: visible.length })} · {t('apps.uninstallable', { n: uninstallable })} ·
                {' '}{t('apps.totalSize', { size: formatBytes(totalBytes) })}
              </span>
            </div>

            {error && <div className="apps-error">{error}</div>}

            {confirmTarget && (
              <div className="confirm-box apps-confirm">
                <div className="confirm-title">{t('apps.confirmTitle', { name: confirmTarget.name })}</div>
                <div>{t('apps.confirmDesc')}</div>
                <div className="confirm-actions">
                  <button className="btn btn-sm" onClick={() => void copyName(confirmTarget.name)}>
                    {t('apps.copyName')}
                  </button>
                  <button className="btn btn-sm" onClick={() => setConfirmTarget(null)} disabled={opening}>
                    {t('cleanup.cancel')}
                  </button>
                  <button className="btn btn-sm primary" onClick={() => void openSettings()} disabled={opening}>
                    {t('apps.openSettings')}
                  </button>
                </div>
              </div>
            )}

            <div className="apps-table">
              <div className="apps-row apps-row-head">
                <span>{t('apps.columnsName')}</span>
                <span>{t('apps.columnsPublisher')}</span>
                <span>{t('apps.columnsSource')}</span>
                <span>{t('apps.columnsDate')}</span>
                <span className="apps-size">{t('apps.columnsSize')}</span>
                <span className="apps-actions">{t('apps.columnsActions')}</span>
              </div>
              <div className="apps-body">
                {loading ? (
                  <div className="apps-empty">{t('apps.loading')}</div>
                ) : visible.length === 0 ? (
                  <div className="apps-empty">{t('apps.empty')}</div>
                ) : visible.map((a) => (
                  <div key={a.id} className="apps-row">
                    <span className="apps-name" title={`${a.name}\n${a.installLocation}`}>
                      <b>{a.name}</b>
                      {a.version && <em>{a.version}</em>}
                    </span>
                    <span className="apps-cell" title={a.publisher}>{a.publisher || '—'}</span>
                    <span className="apps-cell">{a.source}</span>
                    <span className="apps-cell">{formatInstallDate(a.installDate)}</span>
                    <span className="apps-size">{a.estimatedSize > 0 ? formatBytes(a.estimatedSize) : '—'}</span>
                    <span className="apps-actions">
                      <button className="btn btn-sm" disabled={!a.hasUninstaller}
                        onClick={() => { setError(''); setConfirmTarget(a) }}>
                        {t('apps.uninstall')}
                      </button>
                      <button className="btn btn-sm" disabled={!canClean(a)}
                        onClick={() => void revealFolder(a)} title={a.installLocation}>
                        {t('apps.openFolder')}
                      </button>
                      <button className="btn btn-sm" disabled={!canClean(a)}
                        onClick={() => { onClose(); onAddLocation(a) }} title={t('apps.riskHint')}>
                        {t('apps.addCleanup')}
                      </button>
                    </span>
                  </div>
                ))}
              </div>
            </div>

            <div className="modal-actions">
              <button className="btn primary" onClick={onClose}>{t('cleanup.done')}</button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
