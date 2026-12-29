// Copyright (c) 2026 Asky Zheng. All rights reserved.
// Licensed under the MIT License (see LICENSE).

import { useEffect, useState } from 'react'
import policy from '../../shared/policy.json'
import { api, DEFAULT_SETTINGS, parseUncRoots, parseCloudRoots, type AppSettings } from '../api'
import { useI18n } from '../i18n'
import { useEscape } from '../useEscape'

interface Props {
  onClose: () => void
  onSaved: (message: string) => void
  onApplied?: (settings: AppSettings) => void
}

const KEY = 'diskscope.settings'

export default function SettingsPanel({ onClose, onSaved, onApplied }: Props) {
  const { t } = useI18n()
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS)
  const [excludeText, setExcludeText] = useState('')
  const [tempText, setTempText] = useState('')
  const [uncText, setUncText] = useState('')
  const [cloudText, setCloudText] = useState('')
  const [saving, setSaving] = useState(false)
  useEscape(onClose)

  useEffect(() => {
    let cancelled = false
    api.getSettings().then((s) => {
      if (cancelled) return
      const next = { ...DEFAULT_SETTINGS, ...(s || {}) }
      setSettings(next)
      setExcludeText((next.exclude || []).join('\n'))
      setTempText((next.tempExtensions || []).join(', '))
      setUncText((next.uncRoots || []).join('\n'))
      setCloudText((next.cloudRoots || []).join('\n'))
    }).catch(() => {})
    return () => { cancelled = true }
  }, [])

  const save = async () => {
    setSaving(true)
    try {
      const exclude = excludeText.split(/[\r\n,]+/).map((x) => x.trim().toLowerCase()).filter(Boolean)
      const tempExtensions = tempText.split(/[\r\n,]+/).map((x) => x.trim().toLowerCase().replace(/^\./, '')).filter(Boolean)
      const uncRoots = parseUncRoots(uncText)
      const cloudRoots = parseCloudRoots(cloudText)
      const next: AppSettings = { ...settings, exclude, tempExtensions, uncRoots, cloudRoots }
      await api.saveSettings(next)
      try { localStorage.setItem(KEY, JSON.stringify(next)) } catch { /* ignore */ }
      onApplied?.(next)
      onSaved(t('settings.saved'))
      onClose()
    } finally { setSaving(false) }
  }

  const num = (v: string, max: number) => Math.min(max, Math.max(0, Number(v) || 0))

  return (
    <div className="modal-mask" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h3>{t('settings.title')}</h3>
        <p>{t('settings.desc')}</p>

        <div className="settings-row">
          <label className="settings-label">{t('settings.theme')}
            <select className="sp-input sp-small" value={settings.theme}
              onChange={(e) => setSettings((s) => ({ ...s, theme: e.target.value as AppSettings['theme'] }))}>
              <option value="dark">{t('settings.themeDark')}</option>
              <option value="light">{t('settings.themeLight')}</option>
              <option value="system">{t('settings.themeSystem')}</option>
            </select>
          </label>
          <label className="settings-label">{t('settings.aging')}
            <input type="number" min={1} max={3650} className="sp-input sp-small" value={settings.agingDays}
              onChange={(e) => setSettings((s) => ({ ...s, agingDays: num(e.target.value, 3650) || 1 }))} />
          </label>
        </div>

        <div className="settings-row">
          <label className="settings-label">{t('settings.minNodeSize')}
            <input type="number" min={0} max={1048576} className="sp-input sp-small" value={Math.round(settings.minNodeSize / 1024)}
              onChange={(e) => setSettings((s) => ({ ...s, minNodeSize: num(e.target.value, 1048576) * 1024 }))} />
          </label>
          <label className="settings-label">{t('settings.retention')}
            <input type="number" min={0} max={500} className="sp-input sp-small" value={settings.snapshotRetention}
              onChange={(e) => setSettings((s) => ({ ...s, snapshotRetention: num(e.target.value, 500) }))} />
          </label>
        </div>

        <div className="settings-row">
          <label className="sched-check">
            <input type="checkbox" checked={settings.auditLogEnabled}
              onChange={(e) => setSettings((s) => ({ ...s, auditLogEnabled: e.target.checked }))} />
            {t('settings.audit')}
          </label>
        </div>

        <div className="settings-row">
          <label className="settings-label">{t('settings.doubleClick')}
            <select className="sp-input sp-small" value={settings.doubleClickAction}
              onChange={(e) => setSettings((s) => ({ ...s, doubleClickAction: e.target.value as AppSettings['doubleClickAction'] }))}>
              <option value="open">{t('settings.doubleOpen')}</option>
              <option value="explore">{t('settings.doubleExplore')}</option>
              <option value="drill">{t('settings.doubleDrill')}</option>
            </select>
          </label>
        </div>

        <div className="settings-block">
          <label className="settings-label">{t('settings.baseExclude')}</label>
          <div className="settings-tags">
            {(policy.exclude as string[]).map((name) => <span key={name} className="badge">{name}</span>)}
          </div>
        </div>

        <div className="settings-block">
          <label className="settings-label">{t('settings.exclude')}</label>
          <textarea className="settings-textarea" rows={2} value={excludeText}
            onChange={(e) => setExcludeText(e.target.value)} placeholder={t('settings.excludeHint')} />
        </div>

        <div className="settings-block">
          <label className="settings-label">{t('settings.tempExtensions')}</label>
          <textarea className="settings-textarea" rows={2} value={tempText}
            onChange={(e) => setTempText(e.target.value)} placeholder={t('settings.tempHint')} />
        </div>

        <div className="settings-block">
          <label className="settings-label">{t('settings.uncRoots')}</label>
          <textarea className="settings-textarea" rows={2} value={uncText}
            onChange={(e) => setUncText(e.target.value)} placeholder={t('settings.uncHint')} />
        </div>

        <div className="settings-block">
          <label className="settings-label">{t('settings.cloudRoots')}</label>
          <textarea className="settings-textarea" rows={2} value={cloudText}
            onChange={(e) => setCloudText(e.target.value)} placeholder={t('settings.cloudHint')} />
          <div className="settings-note">{t('settings.readOnlyNote')}</div>
        </div>

        <div className="modal-actions">
          <button className="btn" onClick={onClose}>{t('cleanup.cancel')}</button>
          <button className="btn primary" onClick={() => void save()} disabled={saving}>{t('settings.save')}</button>
        </div>
      </div>
    </div>
  )
}
