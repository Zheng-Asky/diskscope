// Copyright (c) 2026 Asky Zheng. All rights reserved.
// Licensed under the MIT License (see LICENSE).

import { useEffect, useState } from 'react'
import policy from '../../shared/policy.json'
import { api } from '../api'
import { useI18n } from '../i18n'
import { useEscape } from '../useEscape'

export interface AppSettings {
  exclude: string[]
  snapshotRetention: number
  auditLogEnabled: boolean
}

interface Props {
  onClose: () => void
  onSaved: (message: string) => void
}

const DEFAULT: AppSettings = { exclude: [], snapshotRetention: 50, auditLogEnabled: true }
const KEY = 'diskscope.settings'

export default function SettingsPanel({ onClose, onSaved }: Props) {
  const { t } = useI18n()
  const [settings, setSettings] = useState<AppSettings>(DEFAULT)
  const [text, setText] = useState('')
  const [saving, setSaving] = useState(false)
  useEscape(onClose)

  useEffect(() => {
    let cancelled = false
    api.getSettings().then((s) => {
      if (cancelled) return
      const next = { ...DEFAULT, ...(s || {}) }
      setSettings(next)
      setText((next.exclude || []).join('\n'))
    }).catch(() => {})
    return () => { cancelled = true }
  }, [])

  const save = async () => {
    setSaving(true)
    try {
      const exclude = text.split(/[\r\n,]+/).map((x) => x.trim().toLowerCase()).filter(Boolean)
      const next: AppSettings = { ...settings, exclude }
      await api.saveSettings(next)
      try { localStorage.setItem(KEY, JSON.stringify(next)) } catch { /* ignore */ }
      onSaved(t('settings.saved'))
      onClose()
    } finally { setSaving(false) }
  }

  return (
    <div className="modal-mask" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h3>{t('settings.title')}</h3>
        <p>{t('settings.desc')}</p>

        <div className="settings-block">
          <label className="settings-label">{t('settings.baseExclude')}</label>
          <div className="settings-tags">
            {(policy.exclude as string[]).map((name) => <span key={name} className="badge">{name}</span>)}
          </div>
        </div>

        <div className="settings-block">
          <label className="settings-label">{t('settings.exclude')}</label>
          <textarea className="settings-textarea" rows={3} value={text}
            onChange={(e) => setText(e.target.value)} placeholder={t('settings.excludeHint')} />
        </div>

        <div className="settings-row">
          <label className="settings-label">{t('settings.retention')}
            <input type="number" min={0} max={500} className="sp-input sp-small" value={settings.snapshotRetention}
              onChange={(e) => setSettings((s) => ({ ...s, snapshotRetention: Math.min(500, Math.max(0, +e.target.value)) }))} />
          </label>
          <label className="sched-check">
            <input type="checkbox" checked={settings.auditLogEnabled}
              onChange={(e) => setSettings((s) => ({ ...s, auditLogEnabled: e.target.checked }))} />
            {t('settings.audit')}
          </label>
        </div>

        <div className="modal-actions">
          <button className="btn" onClick={onClose}>{t('cleanup.cancel')}</button>
          <button className="btn primary" onClick={() => void save()} disabled={saving}>{t('settings.save')}</button>
        </div>
      </div>
    </div>
  )
}
