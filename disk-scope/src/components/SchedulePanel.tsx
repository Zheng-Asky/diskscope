// Copyright (c) 2026 Asky Zheng. All rights reserved.
// Licensed under the MIT License (see LICENSE).

import { useEffect, useState } from 'react'
import type { DriveInfo, ScheduleConfig } from '../types'
import { api } from '../api'
import { useI18n } from '../i18n'

const KEY = 'diskscope.schedule'

interface Props {
  drives: DriveInfo[]
  drive: string
  onClose: () => void
  onScheduled: (message: string) => void
}

const DEFAULT: ScheduleConfig = { enabled: false, drive: 'C:', interval: 'daily', hour: 3, minute: 0 }

export default function SchedulePanel({ drives, drive, onClose, onScheduled }: Props) {
  const { t } = useI18n()
  const [cfg, setCfg] = useState<ScheduleConfig>(() => {
    try {
      const raw = localStorage.getItem(KEY)
      return raw ? { ...DEFAULT, ...JSON.parse(raw) } : { ...DEFAULT, drive }
    } catch { return { ...DEFAULT, drive } }
  })
  const [running, setRunning] = useState(false)

  useEffect(() => {
    api.scheduleStatus().then(setRunning).catch(() => {})
  }, [])

  const apply = async () => {
    try {
      const ok = await api.configureSchedule(cfg)
      setRunning(ok)
      localStorage.setItem(KEY, JSON.stringify(cfg))
      onScheduled(ok ? t('sched.enabled') : t('sched.disabled'))
    } catch (e) {
      onScheduled(t('sched.failed', { msg: (e as Error).message }))
    }
  }

  const set = (patch: Partial<ScheduleConfig>) => setCfg((c) => ({ ...c, ...patch }))

  return (
    <div className="modal-mask" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h3>{t('sched.title')}</h3>
        <p>{t('sched.desc')}</p>

        <div className="sched-row">
          <label className="sched-check">
            <input type="checkbox" checked={cfg.enabled} onChange={(e) => set({ enabled: e.target.checked })} />
            {t('sched.enable')}
          </label>
          <span className={running ? 'sched-on' : 'sched-off'}>{running ? t('sched.running') : t('sched.stopped')}</span>
        </div>

        <div className="sched-row">
          <label>{t('sched.drive')}
            <select className="sp-select" value={cfg.drive} onChange={(e) => set({ drive: e.target.value })}>
              {drives.map((d) => <option key={d.name} value={d.name}>{d.name}</option>)}
            </select>
          </label>
          <label>{t('sched.interval')}
            <select className="sp-select" value={cfg.interval} onChange={(e) => set({ interval: e.target.value })}>
              <option value="daily">{t('sched.daily')}</option>
              <option value="weekly">{t('sched.weekly')}</option>
              <option value="monthly">{t('sched.monthly')}</option>
              <option value="hours:6">{t('sched.h6')}</option>
              <option value="hours:12">{t('sched.h12')}</option>
              <option value="hours:24">{t('sched.h24')}</option>
            </select>
          </label>
        </div>

        <div className="sched-row">
          <label>{t('sched.time')}
            <input type="number" min={0} max={23} className="sp-input sp-small" value={cfg.hour}
              onChange={(e) => set({ hour: Math.min(23, Math.max(0, +e.target.value)) })} /> {t('sched.hour')}
            <input type="number" min={0} max={59} className="sp-input sp-small" value={cfg.minute}
              onChange={(e) => set({ minute: Math.min(59, Math.max(0, +e.target.value)) })} /> {t('sched.minute')}
          </label>
        </div>

        <div className="sched-note">{t('sched.note')}</div>

        <div className="modal-actions">
          <button className="btn" onClick={onClose}>{t('sched.close')}</button>
          <button className="btn primary" onClick={apply}>{t('sched.apply')}</button>
        </div>
      </div>
    </div>
  )
}
