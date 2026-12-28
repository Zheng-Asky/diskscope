// Copyright (c) 2026 Asky Zheng. All rights reserved.
// Licensed under the MIT License (see LICENSE).

import { useEffect, useState } from 'react'
import type { DriveInfo, ScheduleConfig } from '../types'
import { api } from '../api'
import { useI18n } from '../i18n'
import { useEscape } from '../useEscape'

const KEY = 'diskscope.schedule'
const VALID_INTERVALS = ['daily', 'weekly', 'monthly', 'hours:6', 'hours:12', 'hours:24']
const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const

interface Props {
  drives: DriveInfo[]
  drive: string
  onClose: () => void
  onScheduled: (message: string) => void
}

const DEFAULT: ScheduleConfig = {
  enabled: false, drive: 'C:', interval: 'daily', hour: 3, minute: 0, weekday: 1, dayOfMonth: 1,
}

function loadConfig(drive: string): ScheduleConfig {
  const base = { ...DEFAULT, drive }
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return base
    const v = JSON.parse(raw)
    if (!v || typeof v !== 'object') return base
    const hour = Number.isInteger(v.hour) ? Math.min(23, Math.max(0, v.hour)) : base.hour
    const minute = Number.isInteger(v.minute) ? Math.min(59, Math.max(0, v.minute)) : base.minute
    return {
      enabled: Boolean(v.enabled),
      drive: typeof v.drive === 'string' && /^[A-Za-z]:$/.test(v.drive.trim()) ? v.drive.trim().toUpperCase() : base.drive,
      interval: typeof v.interval === 'string' && VALID_INTERVALS.includes(v.interval) ? v.interval : base.interval,
      hour, minute,
      weekday: Number.isInteger(v.weekday) ? Math.min(6, Math.max(0, v.weekday)) : base.weekday,
      dayOfMonth: Number.isInteger(v.dayOfMonth) ? Math.min(31, Math.max(1, v.dayOfMonth)) : base.dayOfMonth,
    }
  } catch { return base }
}

export default function SchedulePanel({ drives, drive, onClose, onScheduled }: Props) {
  const { t } = useI18n()
  const [cfg, setCfg] = useState<ScheduleConfig>(() => loadConfig(drive))
  const [running, setRunning] = useState(false)
  useEscape(onClose)

  useEffect(() => {
    let cancelled = false
    // Rust-persisted configuration is the source of truth, so UI and restored scheduler always agree.
    api.scheduleConfig().then((saved) => {
      if (!cancelled && saved) setCfg({ ...DEFAULT, ...saved })
    }).catch(() => {})
    api.scheduleStatus().then((v) => { if (!cancelled) setRunning(v) }).catch(() => {})
    return () => { cancelled = true }
  }, [])

  const apply = async () => {
    try {
      const ok = await api.configureSchedule(cfg)
      setRunning(ok)
      try { localStorage.setItem(KEY, JSON.stringify(cfg)) } catch { /* storage unavailable */ }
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
          {cfg.interval === 'weekly' && (
            <label>{t('sched.weekday')}
              <select className="sp-select" value={cfg.weekday ?? 1}
                onChange={(e) => set({ weekday: Number(e.target.value) })}>
                {WEEKDAYS.map((k, i) => <option key={k} value={i}>{t(`sched.${k}`)}</option>)}
              </select>
            </label>
          )}
          {cfg.interval === 'monthly' && (
            <label>{t('sched.dayOfMonth')}
              <input type="number" min={1} max={31} className="sp-input sp-small" value={cfg.dayOfMonth ?? 1}
                onChange={(e) => set({ dayOfMonth: Math.min(31, Math.max(1, +e.target.value)) })} />
            </label>
          )}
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
