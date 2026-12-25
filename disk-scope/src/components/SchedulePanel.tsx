import { useEffect, useState } from 'react'
import type { DriveInfo, ScheduleConfig } from '../types'
import { api } from '../api'

const KEY = 'diskscope.schedule'

interface Props {
  drives: DriveInfo[]
  drive: string
  onClose: () => void
  onScheduled: (message: string) => void
}

const DEFAULT: ScheduleConfig = { enabled: false, drive: 'C:', interval: 'daily', hour: 3, minute: 0 }

export default function SchedulePanel({ drives, drive, onClose, onScheduled }: Props) {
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
      onScheduled(ok ? '定时扫描已启用' : '定时扫描已停用')
    } catch (e) {
      onScheduled(`配置失败：${(e as Error).message}`)
    }
  }

  const set = (patch: Partial<ScheduleConfig>) => setCfg((c) => ({ ...c, ...patch }))

  return (
    <div className="modal-mask" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h3>定时扫描</h3>
        <p>按计划自动扫描并保存快照。桌面版在后台线程执行，完成后弹出通知；浏览器模式仅保存配置（不真正执行）。</p>

        <div className="sched-row">
          <label className="sched-check">
            <input type="checkbox" checked={cfg.enabled} onChange={(e) => set({ enabled: e.target.checked })} />
            启用定时扫描
          </label>
          <span className={running ? 'sched-on' : 'sched-off'}>{running ? '● 运行中' : '○ 未运行'}</span>
        </div>

        <div className="sched-row">
          <label>磁盘
            <select className="sp-select" value={cfg.drive} onChange={(e) => set({ drive: e.target.value })}>
              {drives.map((d) => <option key={d.name} value={d.name}>{d.name}</option>)}
            </select>
          </label>
          <label>周期
            <select className="sp-select" value={cfg.interval} onChange={(e) => set({ interval: e.target.value })}>
              <option value="daily">每天</option>
              <option value="weekly">每周</option>
              <option value="monthly">每月</option>
              <option value="hours:6">每 6 小时</option>
              <option value="hours:12">每 12 小时</option>
              <option value="hours:24">每 24 小时</option>
            </select>
          </label>
        </div>

        <div className="sched-row">
          <label>时间
            <input type="number" min={0} max={23} className="sp-input sp-small" value={cfg.hour}
              onChange={(e) => set({ hour: Math.min(23, Math.max(0, +e.target.value)) })} /> 时
            <input type="number" min={0} max={59} className="sp-input sp-small" value={cfg.minute}
              onChange={(e) => set({ minute: Math.min(59, Math.max(0, +e.target.value)) })} /> 分
          </label>
        </div>

        <div className="sched-note">
          说明：调度器每 30 秒检查一次，在设定时间（前后 2 分钟内）触发扫描。进程退出后调度停止，下次启动需重新启用（配置本身保存在本机）。
        </div>

        <div className="modal-actions">
          <button className="btn" onClick={onClose}>关闭</button>
          <button className="btn primary" onClick={apply}>应用设置</button>
        </div>
      </div>
    </div>
  )
}
