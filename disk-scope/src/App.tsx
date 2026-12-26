// Copyright (c) 2026 Asky Zheng. All rights reserved.
// Licensed under the MIT License (see LICENSE).

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api } from './api'
import type { DriveInfo, FileNode, ScanResult, Snapshot, DiffEntry, FileCategory, CleanupResult } from './types'
import { CATEGORY_COLOR_INDEX, formatBytes, formatDate } from './types'
import { EMPTY_CRITERIA, buildIndex, type SearchCriteria, type SearchIndex } from './search'
import { useI18n, LOCALES, type Locale, type MessageKey } from './i18n'
import Treemap from './components/Treemap'
import Sunburst from './components/Sunburst'
import BlockView from './components/BlockView'
import TreeList from './components/TreeList'
import TypeLegend from './components/TypeLegend'
import InsightPanel from './components/InsightPanel'
import SearchPanel from './components/SearchPanel'
import CleanupPanel, { type CleanupItem } from './components/CleanupPanel'
import ReportPanel from './components/ReportPanel'
import GovernancePanel from './components/GovernancePanel'
import SmartFolders, { loadSmartFolders, saveSmartFolders, type SmartFolder } from './components/SmartFolders'
import TrendPanel from './components/TrendPanel'
import SchedulePanel from './components/SchedulePanel'

type ViewMode = 'treemap' | 'sunburst' | 'block'

// 在树中查找某路径的父节点链（迭代式，避免深目录递归爆栈）
function findPathChain(root: FileNode, targetPath: string): FileNode[] | null {
  const stack: { node: FileNode; chain: FileNode[] }[] = [{ node: root, chain: [root] }]
  while (stack.length) {
    const { node, chain } = stack.pop()!
    if (node.path === targetPath) return chain
    if (node.children) {
      for (let i = node.children.length - 1; i >= 0; i--) {
        stack.push({ node: node.children[i], chain: [...chain, node.children[i]] })
      }
    }
  }
  return null
}

export default function App() {
  const { t, locale, setLocale } = useI18n()
  const [drives, setDrives] = useState<DriveInfo[]>([])
  const [drive, setDrive] = useState('')
  const [result, setResult] = useState<ScanResult | null>(null)
  // 按盘符缓存扫描结果：切换盘符时立即恢复该盘结果，未扫过的盘显示初始态
  const resultCache = useRef<Record<string, ScanResult>>({})
  const [scanning, setScanning] = useState(false)
  const [error, setError] = useState('')
  const [toast, setToast] = useState('')

  const [view, setView] = useState<ViewMode>('treemap')
  const [current, setCurrent] = useState<FileNode | null>(null)
  const [breadcrumb, setBreadcrumb] = useState<FileNode[]>([])
  const [selected, setSelected] = useState<FileNode | null>(null)
  const [filterCategory, setFilterCategory] = useState<FileCategory | null>(null)
  const [query, setQuery] = useState('')
  const [showSearch, setShowSearch] = useState(false)
  const [criteria, setCriteria] = useState<SearchCriteria>({ ...EMPTY_CRITERIA })
  const searchRef = useRef<HTMLInputElement>(null)
  const quickTimer = useRef<number | null>(null)
  // 全盘检索索引：扫描结果不变则复用，检索面板与列表共用同一索引
  const searchIndex: SearchIndex | null = useMemo(() => result ? buildIndex(result.root) : null, [result])

  const [snapshots, setSnapshots] = useState<Snapshot[]>([])
  const [selectedSnapId, setSelectedSnapId] = useState<string | null>(null)
  const [snapMenu, setSnapMenu] = useState<{ id: string; name: string; x: number; y: number } | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<{ id: string; name: string } | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [diff, setDiff] = useState<{ label: string; entries: DiffEntry[] } | null>(null)
  const [compareBase, setCompareBase] = useState<string | null>(null)
  const [cleanupItems, setCleanupItems] = useState<CleanupItem[]>([])
  const [showCleanup, setShowCleanup] = useState(false)
  const [showReport, setShowReport] = useState(false)
  const [showTrend, setShowTrend] = useState(false)
  const [showSchedule, setShowSchedule] = useState(false)
  const [showGovernance, setShowGovernance] = useState(false)
  const [showHelp, setShowHelp] = useState(false)
  const [isAdmin, setIsAdmin] = useState(false)
  const [smartFolders, setSmartFolders] = useState<SmartFolder[]>(() => loadSmartFolders())

  const notify = useCallback((msg: string) => {
    setToast(msg)
    window.setTimeout(() => setToast(''), 4500)
  }, [])

  const loadDrives = useCallback(async () => {
    try {
      const data = await api.drives()
      setDrives(data.drives)
      if (!drive && data.drives.length) {
        const c = data.drives.find((d) => d.name === 'C:') || data.drives[0]
        setDrive(c.name)
      }
    } catch (e) { setError((e as Error).message) }
  }, [drive])

  const loadSnapshots = useCallback(async () => {
    try { setSnapshots((await api.snapshots()).snapshots) } catch { /* 首次无快照 */ }
  }, [])

  // 提权重启后自动执行的扫描盘符（一次性）
  const autoScanRef = useRef<string | null>(null)

  useEffect(() => {
    loadDrives(); loadSnapshots()
    api.isAdmin().then(setIsAdmin).catch(() => setIsAdmin(false))
    // 提权重启后：读取 --scan 参数，自动扫描
    api.getPendingScan().then((pending) => {
      if (pending) {
        autoScanRef.current = pending
        switchDrive(pending)
      }
    }).catch(() => {})
    // 定时扫描完成事件：刷新快照库并提示
    if ('__TAURI_INTERNALS__' in window) {
      import('@tauri-apps/api/event').then(({ listen }) => {
        listen<{ message: string; fileCount: number }>('scan-scheduled', (e) => {
          loadSnapshots()
          notify(t('status.scheduledDone', { msg: e.payload.message, n: e.payload.fileCount.toLocaleString() }))
        })
      }).catch(() => {})
    }
  }, [])

  // 切换分区：有缓存立即显示该盘扫描结果，未扫描则清空到初始态
  const switchDrive = useCallback((d: string) => {
    if (!d || d === drive) return
    setDrive(d)
    setDiff(null); setSelected(null); setFilterCategory(null)
    setCriteria({ ...EMPTY_CRITERIA }); setQuery('')
    setError('')
    const cached = resultCache.current[d]
    if (cached) {
      setResult(cached)
      setCurrent(cached.root)
      setBreadcrumb([cached.root])
    } else {
      setResult(null)
      setCurrent(null)
      setBreadcrumb([])
    }
  }, [drive])

  const doScan = useCallback(async (targetDrive?: string) => {
    const d = targetDrive || drive
    if (!d || scanning) return

    // 按需提权：Tauri 桌面版、非管理员时，点扫描触发一次系统 UAC 并重启
    if ('__TAURI_INTERNALS__' in window) {
      const admin = await api.isAdmin().catch(() => false)
      if (!admin) {
        try {
          notify(t('status.elevating'))
          await api.restartAsAdmin(d)
          // 重启成功后当前进程会被 Rust 端 exit，这里不会继续执行
          return
        } catch (e) {
          // 用户取消 UAC 或提权失败：降级为普通权限扫描，不阻断
          notify(t('status.elevateFailed', { msg: (e as Error).message }))
        }
      }
    }

    setScanning(true); setError(''); setDiff(null)
    try {
      const data = await api.scan(d)
      resultCache.current[d] = data
      setResult(data)
      setCurrent(data.root)
      setBreadcrumb([data.root])
      setSelected(null)
      setFilterCategory(null)
      setCriteria({ ...EMPTY_CRITERIA }); setQuery('')
      notify(t('status.scanDone', { n: data.meta.fileCount.toLocaleString(), sec: (data.meta.durationMs / 1000).toFixed(1) }))
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setScanning(false)
    }
  }, [drive, scanning, notify, t])

  // 提权重启后，drive 就绪时自动触发扫描
  useEffect(() => {
    if (autoScanRef.current && drive === autoScanRef.current && !scanning) {
      const target = autoScanRef.current
      autoScanRef.current = null
      doScan(target)
    }
  }, [drive, scanning, doScan])

  const drill = useCallback((n: FileNode) => {
    if (n.type !== 'dir' || !n.children) {
      setSelected(n)
      api.openFile(n.path).catch((e: Error) => notify(t('insight.openFailed', { msg: e.message })))
      return
    }
    setCurrent(n)
    setBreadcrumb((b) => [...b, n])
    setSelected(null)
    setFilterCategory(null)
  }, [notify, t])

  const gotoCrumb = (idx: number) => {
    setBreadcrumb((b) => b.slice(0, idx + 1))
    setCurrent(breadcrumb[idx])
    setSelected(null)
  }

  const goUp = useCallback(() => {
    setBreadcrumb((b) => {
      if (b.length <= 1) return b
      const next = b.slice(0, -1)
      setCurrent(next[next.length - 1])
      return next
    })
  }, [])

  // 定位到搜索结果：展开其父链并选中
  const locate = useCallback((n: FileNode) => {
    if (!result) return
    const chain = findPathChain(result.root, n.path)
    if (chain) {
      // 文件是叶子节点：显示其父目录内容，选中该文件
      const parentIsFile = n.type === 'file'
      const viewChain = parentIsFile ? chain.slice(0, -1) : chain
      setBreadcrumb(viewChain)
      setCurrent(viewChain[viewChain.length - 1])
      setSelected(n)
      setView('block')
      notify(t('insight.located', { name: n.name }))
    } else {
      setSelected(n)
      notify(t('insight.selectedNode', { name: n.name }))
    }
  }, [result, notify, t])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement
      if (target.tagName === 'INPUT' || target.tagName === 'SELECT') {
        if (e.key === 'Escape') { (target as HTMLInputElement).blur() }
        return
      }
      if (e.key === '/') { e.preventDefault(); setShowSearch(true); window.setTimeout(() => searchRef.current?.focus(), 0) }
      if (e.key === 'Escape') {
        if (deleteTarget) { if (!deleting) setDeleteTarget(null); return }
        if (snapMenu) { setSnapMenu(null); return }
        goUp()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [goUp, deleteTarget, deleting, snapMenu])

  const saveSnapshot = async () => {
    if (!result) return notify(t('side.scanFirst'))
    try {
      await api.saveSnapshot(`${t('side.snapshots')} ${new Date().toLocaleString(locale)}`, result)
      await loadSnapshots()
      notify(t('side.snapshotSaved'))
    } catch (e) { notify(t('side.saveFailed', { msg: (e as Error).message })) }
  }

  const loadSnap = async (id: string) => {
    try {
      const snap = await api.loadSnapshot(id)
      setResult(snap.result); setCurrent(snap.result.root)
      setBreadcrumb([snap.result.root]); setSelected(null); setDiff(null)
      setCriteria({ ...EMPTY_CRITERIA }); setQuery('')
      notify(t('side.snapshotLoaded', { name: snap.name }))
    } catch (e) { notify(t('side.loadFailed', { msg: (e as Error).message })) }
  }

  // 删除快照：二次确认后执行，成功后刷新并清理选中态
  const doDeleteSnap = async () => {
    if (!deleteTarget || deleting) return
    setDeleting(true)
    try {
      await api.deleteSnapshot(deleteTarget.id)
      const next = snapshots.filter((s) => s.id !== deleteTarget.id)
      setSnapshots(next)
      if (selectedSnapId === deleteTarget.id) setSelectedSnapId(null)
      if (compareBase === deleteTarget.id) setCompareBase(null)
      if (diff?.label.includes(deleteTarget.name)) setDiff(null)
      notify(t('side.snapshotDeleted', { name: deleteTarget.name }))
      setDeleteTarget(null)
    } catch (e) {
      notify(t('side.deleteFailed', { msg: (e as Error).message }))
    } finally {
      setDeleting(false)
    }
  }

  const compare = async (id: string) => {
    const target = snapshots.find((s) => s.id === id)
    if (!target) return
    try {
      let data: { entries: DiffEntry[] }
      let label: string
      if (compareBase && compareBase !== id) {
        // 快照互比：基准 → 目标
        const base = snapshots.find((s) => s.id === compareBase)
        data = await api.diff(compareBase, { b: id })
        label = `${base?.name || t('diff.baseline')} → ${target.name}`
      } else {
        // 与当前结果对比
        if (!result) { notify(t('side.compareNeedScan')); return }
        data = await api.diff(id, { current: result })
        label = `${target.name} → ${t('diff.current')}`
      }
      setDiff({ label, entries: data.entries })
      notify(t('side.compareDone', { n: data.entries.length }))
    } catch (e) { notify(t('side.compareFailed', { msg: (e as Error).message })) }
  }

  // 加入清理清单（异步检查风险）—— 通用：节点或路径
  const addCleanupItems = useCallback((items: { path: string; name: string; size: number; category: string }[]) => {
    const fresh = items.filter((n) => !cleanupItems.some((i) => i.path === n.path))
    if (fresh.length === 0) { notify(t('cleanup.alreadyIn')); setShowCleanup(true); return }
    const added: CleanupItem[] = fresh.map((n) => ({ ...n, risk: 'checking' }))
    setCleanupItems((prev) => [...prev, ...added])
    setShowCleanup(true)
    added.forEach(async (item) => {
      try {
        const risk = await api.checkRisk(item.path)
        setCleanupItems((prev) => prev.map((i) => i.path === item.path ? { ...i, risk } : i))
      } catch {
        setCleanupItems((prev) => prev.map((i) => i.path === item.path ? { ...i, risk: 'protected' } : i))
      }
    })
  }, [cleanupItems, notify, t])

  const addCleanup = useCallback((nodes: FileNode[]) => {
    addCleanupItems(nodes.map((n) => ({ path: n.path, name: n.name, size: n.total, category: n.category })))
  }, [addCleanupItems])

  const addCleanupByPath = useCallback((paths: string[], bytes: number) => {
    addCleanupItems(paths.map((p) => ({
      path: p, name: p.split('\\').pop() || p,
      size: paths.length === 1 ? bytes : Math.round(bytes / paths.length),
      category: 'other',
    })))
  }, [addCleanupItems])

  const onCleanupExecuted = async (res: CleanupResult) => {
    notify(t('cleanup.doneToast', { n: res.succeeded, size: formatBytes(res.freedBytes) }))
    setCleanupItems([])
    // 清理后自动重新扫描刷新视图
    if (res.succeeded > 0) window.setTimeout(() => doScan(), 500)
  }

  // 顶栏搜索框：防抖 150ms 同步到检索条件，回车立即生效并打开高级检索面板
  const onQuickSearch = (value: string) => {
    setQuery(value)
    if (quickTimer.current !== null) window.clearTimeout(quickTimer.current)
    quickTimer.current = window.setTimeout(() => {
      setCriteria((c) => ({ ...c, text: value }))
      quickTimer.current = null
    }, 150)
  }
  const flushQuickSearch = () => {
    if (quickTimer.current !== null) window.clearTimeout(quickTimer.current)
    quickTimer.current = null
    setCriteria((c) => ({ ...c, text: query }))
    setShowSearch(true)
  }

  const usedBytes = result?.meta.totalBytes || 0
  const driveInfo = drives.find((d) => d.name === drive)
  const volumePct = driveInfo ? ((driveInfo.total - driveInfo.free) / driveInfo.total) * 100 : 0
  const selectedCount = cleanupItems.filter((i) => i.risk === 'safe').length
  const diffLabels: Record<DiffEntry['kind'], MessageKey> = {
    added: 'diff.added', grown: 'diff.grown', shrunk: 'diff.shrunk', removed: 'diff.removed',
  }

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark">DS</span>
          <span className="brand-name">DiskScope</span>
          <span className="brand-tag">v0.0.1</span>
        </div>
        <select className="drive-select" value={drive} onChange={(e) => switchDrive(e.target.value)} disabled={scanning}>
          {drives.length === 0 && <option value="">{t('nav.noDrive')}</option>}
          {drives.map((d) => <option key={d.name} value={d.name}>{d.name} · {formatBytes(d.total - d.free)} / {formatBytes(d.total)}</option>)}
        </select>
        <div className="search-wrap">
          <input ref={searchRef} value={query}
            onChange={(e) => onQuickSearch(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') flushQuickSearch() }}
            placeholder={t('nav.searchPlaceholder')} className="search-input" />
        </div>
        <div className="top-actions">
          <button className={`btn ${showSearch ? 'primary' : ''}`} onClick={() => setShowSearch((v) => !v)}>{t('nav.search')}</button>
          <button className="btn primary" onClick={() => doScan()} disabled={scanning}>{scanning ? t('nav.scanning') : t('nav.scan')}</button>
          <button className="btn" onClick={saveSnapshot}>{t('nav.saveSnapshot')}</button>
          <button className="btn" onClick={() => setShowReport(true)} disabled={!result}>{t('nav.report')}</button>
          <button className="btn" onClick={() => setShowTrend(true)}>{t('nav.trend')}</button>
          <button className="btn" onClick={() => setShowSchedule(true)}>{t('nav.schedule')}</button>
          <button className="btn cleanup-entry" onClick={() => setShowCleanup(true)}>
            {t('nav.cleanupList')}{selectedCount > 0 && <span className="badge-count">{selectedCount}</span>}
          </button>
          <button className="btn" onClick={() => setShowHelp(true)}>{t('nav.help')}</button>
          <select className="lang-select" aria-label={t('nav.language')} value={locale}
            onChange={(e) => setLocale(e.target.value as Locale)}>
            {LOCALES.map((l) => <option key={l.code} value={l.code}>{l.native}</option>)}
          </select>
        </div>
      </header>

      {error && <div className="error-bar">{error}</div>}

      <div className="layout">
        <aside className="sidebar">
          <div className="side-group">
            <div className="side-title">{t('side.dataSource')}</div>
            {drives.map((d) => (
              <button key={d.name} className={`side-item ${drive === d.name ? 'active' : ''}`}
                onClick={() => switchDrive(d.name)} disabled={scanning}
                title={resultCache.current[d.name] ? `${d.name} · ${t('side.scanned')}` : `${d.name} · ${t('side.unscanned')}`}>
                <span className="side-dot c-series-1" /><span>{d.name}</span>
                <span className="side-sub">{((d.total - d.free) / d.total * 100).toFixed(0)}%</span>
                {resultCache.current[d.name] && <span className="side-scanned" title={t('side.scannedMark')}>✓</span>}
              </button>
            ))}
          </div>
          <div className="side-group">
            <div className="side-title">{t('side.smartFilter')}</div>
            <button className={`side-item ${filterCategory === null ? 'active' : ''}`} onClick={() => setFilterCategory(null)}>
              <span className="side-dot c-series-9" />{t('side.all')}
            </button>
            {(['video', 'image', 'document', 'archive', 'code', 'system'] as FileCategory[]).map((c) => (
              <button key={c} className={`side-item ${filterCategory === c ? 'active' : ''}`} onClick={() => setFilterCategory(c)}>
                <span className={`side-dot c-series-${CATEGORY_COLOR_INDEX[c]}`} />{t(`category.${c}` as MessageKey)}
              </button>
            ))}
          </div>
          <div className="side-group">
            <div className="side-title">{t('side.smartFolders')}</div>
            <SmartFolders
              current={criteria}
              folders={smartFolders}
              onApply={(c) => { setCriteria(c); setQuery(c.text); setShowSearch(true); notify(t('side.appliedSmart')) }}
              onSave={(name) => {
                const next = [...smartFolders, { id: `${Date.now()}`, name, criteria: { ...criteria } }]
                setSmartFolders(next); saveSmartFolders(next); notify(t('side.saved', { name }))
              }}
              onDelete={(id) => {
                const next = smartFolders.filter((f) => f.id !== id)
                setSmartFolders(next); saveSmartFolders(next)
              }}
            />
          </div>
          <div className="side-group">
            <div className="side-title">{t('side.snapshots')} <span className="side-count">{snapshots.length}</span></div>
            {snapshots.length === 0 && <div className="side-empty">{t('side.noSnapshots')}</div>}
            {snapshots.map((s) => (
              <div key={s.id} className={`snap-item${selectedSnapId === s.id ? ' selected' : ''}${compareBase === s.id ? ' base' : ''}`}
                onContextMenu={(e) => { e.preventDefault(); setSnapMenu({ id: s.id, name: s.name, x: e.clientX, y: e.clientY }) }}>
                <button className="snap-main" onClick={() => setSelectedSnapId(selectedSnapId === s.id ? null : s.id)}
                  onDoubleClick={() => loadSnap(s.id)} title={t('side.snapHint')}>
                  <span className="snap-dot" />{s.name}
                </button>
                <button className={`snap-base${compareBase === s.id ? ' on' : ''}`}
                  onClick={() => setCompareBase(compareBase === s.id ? null : s.id)}
                  title={compareBase === s.id ? t('side.unsetBase') : t('side.setBase')}>{t('side.base')}</button>
                <button className="snap-diff" onClick={() => compare(s.id)}
                  title={compareBase && compareBase !== s.id ? t('side.compareWithBase') : t('side.compareWithCurrent')}>{t('side.compare')}</button>
              </div>
            ))}
            {selectedSnapId && snapshots.find((s) => s.id === selectedSnapId) && (() => {
              const s = snapshots.find((x) => x.id === selectedSnapId)!
              return (
                <div className="snap-detail">
                  <div className="snap-detail-name" title={s.name}>{s.name}</div>
                  <div className="snap-detail-row"><span>{t('side.drive')}</span><b>{s.result?.meta?.drive || '—'}</b></div>
                  <div className="snap-detail-row"><span>{t('side.time')}</span><b>{formatDate(s.createdAt)}</b></div>
                  <div className="snap-detail-row"><span>{t('side.used')}</span><b>{formatBytes(s.result?.meta?.totalBytes || 0)}</b></div>
                  <div className="snap-detail-row"><span>{t('side.files')}</span><b>{s.result?.meta?.fileCount?.toLocaleString() || 0}</b></div>
                  <div className="snap-detail-actions">
                    <button className="btn btn-sm" onClick={() => loadSnap(s.id)}>{t('side.load')}</button>
                    <button className="btn btn-sm" onClick={() => compare(s.id)}>{t('side.compare')}</button>
                  </div>
                </div>
              )
            })()}
          </div>
        </aside>

        <main className="main">
          <div className="crumbbar">
            <button className="btn-icon" onClick={goUp} disabled={breadcrumb.length <= 1} title={t('view.up')}>‹</button>
            {breadcrumb.map((b, idx) => (
              <span key={b.id} className="crumb-seg">
                {idx > 0 && <span className="crumb-sep">›</span>}
                <button className="crumb-link" onClick={() => gotoCrumb(idx)}>{b.name}</button>
              </span>
            ))}
            {breadcrumb.length === 0 && <span className="crumb-text">{t('view.notScanned')}</span>}
            <span className="crumb-spacer" />
            {result && <span className="crumb-meta">{result.meta.fileCount.toLocaleString()} {t('view.files')} · {formatBytes(usedBytes)}</span>}
          </div>

          {showSearch && result && (
            <SearchPanel root={result.root} index={searchIndex || undefined} criteria={criteria}
              onCriteriaChange={setCriteria} onLocate={locate} onClose={() => setShowSearch(false)} />
          )}

          <div className="view-tabs">
            <button className={view === 'treemap' ? 'active' : ''} onClick={() => setView('treemap')}>{t('view.treemap')}</button>
            <button className={view === 'block' ? 'active' : ''} onClick={() => setView('block')}>{t('view.block')}</button>
            <button className={view === 'sunburst' ? 'active' : ''} onClick={() => setView('sunburst')}>{t('view.sunburst')}</button>
            <span className="view-hint">{view === 'treemap' ? t('view.hintTreemap') : t('view.hintOther')}</span>
          </div>

          {diff && (
            <div className="diff-panel">
              <div className="diff-head">
                <span>{t('diff.changes', { label: diff.label })}</span>
                {diff.entries.length > 0 && (
                  <span className="diff-summary">
                    {(['added', 'grown', 'shrunk', 'removed'] as const).map((k) => {
                      const n = diff.entries.filter((e) => e.kind === k).length
                      return n > 0 ? <i key={k} className={`diff-sum ${k}`}>{t(diffLabels[k])} {n}</i> : null
                    })}
                  </span>
                )}
                <button className="btn-icon" onClick={() => setDiff(null)}>×</button>
              </div>
              <div className="diff-list">
                {diff.entries.slice(0, 60).map((e) => (
                  <div key={e.path} className={`diff-row ${e.kind}`}>
                    <span className="diff-kind">{t(diffLabels[e.kind])}</span>
                    <span className="diff-name" title={e.path}>{e.name}</span>
                    <span className="diff-delta">{e.delta > 0 ? '+' : ''}{formatBytes(e.delta)}</span>
                  </div>
                ))}
                {diff.entries.length === 0 && <div className="insight-empty">{t('diff.noChanges')}</div>}
              </div>
            </div>
          )}

          <div className="viz-area" onContextMenu={(e) => e.preventDefault()}>
            {!result ? (
              <div className="welcome">
                <div className="welcome-icon">◫</div>
                <h2>{t('view.welcomeTitle')}</h2>
                <p>{t('view.welcomeDesc')}</p>
                <button className="btn primary large" onClick={() => doScan()} disabled={scanning || !drive}>
                  {scanning ? t('nav.scanning') : t('view.scanDrive', { drive: drive || '' })}
                </button>
              </div>
            ) : view === 'treemap' ? (
              <Treemap root={current || result.root} onSelect={setSelected} onDrill={drill}
                selectedId={selected?.id} filterCategory={filterCategory} onCleanup={(n) => addCleanup([n])} />
            ) : view === 'block' ? (
              <BlockView root={current || result.root} onSelect={setSelected} onDrill={drill}
                selectedId={selected?.id} filterCategory={filterCategory} onCleanup={(n) => addCleanup([n])} />
            ) : (
              <Sunburst root={current || result.root} onSelect={setSelected} onDrill={drill}
                selectedId={selected?.id} onCleanup={(n) => addCleanup([n])} />
            )}
            {scanning && result && <div className="scanning-overlay">{t('view.scanning')}</div>}
          </div>

          <div className="lower-area">
            <TreeList node={current || result?.root || { id: '', name: '', path: '', type: 'dir', size: 0, total: 0, fileCount: 0, mtime: 0, category: 'other', children: [] }}
              onSelect={setSelected} onDrill={drill} selectedId={selected?.id}
              filterCategory={filterCategory} criteria={criteria} onCleanup={(n) => addCleanup([n])} />
            <TypeLegend stats={result?.typeStats || []} active={filterCategory} onToggle={setFilterCategory} />
          </div>

          <div className="volume-strip">
            <span className="vol-label">{drive || '—'}</span>
            <div className="vol-bar"><i className="vol-used c-series-1" style={{ width: `${volumePct}%` }} /></div>
            <span className="vol-text">{t('view.usedOf', {
              used: formatBytes(driveInfo ? driveInfo.total - driveInfo.free : 0),
              total: formatBytes(driveInfo?.total || 0),
              pct: volumePct.toFixed(0),
            })}</span>
          </div>
        </main>

        <aside className="insight-side">
          <InsightPanel selected={selected} result={result}
            onOpenGovernance={() => setShowGovernance(true)}
            onCleanup={(paths) => {
              // 从 result 树里找到对应节点（用路径匹配）
              const nodes: FileNode[] = []
              const find = (n: FileNode) => {
                if (paths.includes(n.path)) nodes.push(n)
                if (n.children) n.children.forEach(find)
              }
              if (result) find(result.root)
              addCleanup(nodes.length ? nodes : [])
            }}
            onLocate={locate} />
        </aside>
      </div>

      <footer className="statusbar">
        <span className={scanning ? 'status-dot busy' : 'status-dot'} />
        <span>{scanning ? t('status.scanning') : result ? t('status.readySec', { sec: result.meta.durationMs / 1000 < 1 ? '<1' : (result.meta.durationMs / 1000).toFixed(1) }) : t('status.ready')}</span>
        <span>{t('status.engine', { engine: result?.meta.engine || t('status.pending') })}</span>
        <span className={isAdmin ? 'status-admin' : 'status-normal'}>
          {isAdmin ? t('status.admin') : t('status.standard')}
        </span>
        <span className="status-spacer" />
        {result?.meta.truncated && <span className="status-warn">{t('status.truncated')}</span>}
        <span>{result ? t('status.lastScan', { time: formatDate(result.meta.scannedAt) }) : t('view.notScanned')}</span>
        <span>{t('status.shortcuts')}</span>
      </footer>

      {showCleanup && (
        <CleanupPanel items={cleanupItems}
          onRemove={(path) => setCleanupItems((p) => p.filter((i) => i.path !== path))}
          onClear={() => setCleanupItems([])}
          onClose={() => setShowCleanup(false)}
          onExecuted={onCleanupExecuted} />
      )}

      {showReport && result && (
        <ReportPanel result={result} diff={diff?.entries || null} onClose={() => setShowReport(false)} />
      )}

      {showGovernance && result && (
        <GovernancePanel result={result} onClose={() => setShowGovernance(false)}
          onLocate={locate} onCleanupPaths={addCleanupByPath} />
      )}

      {showTrend && (
        <TrendPanel snapshots={snapshots} onClose={() => setShowTrend(false)} onLoad={loadSnap} />
      )}

      {showSchedule && (
        <SchedulePanel drives={drives} drive={drive} onClose={() => setShowSchedule(false)}
          onScheduled={(msg) => notify(msg)} />
      )}

      {showHelp && (
        <div className="modal-mask" onClick={() => setShowHelp(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3>{t('help.title')}</h3>
            <ul className="help-list">
              <li>{t('help.scan')}</li>
              <li>{t('help.views')}</li>
              <li>{t('help.drill')}</li>
              <li>{t('help.search')}</li>
              <li>{t('help.cleanup')}</li>
              <li>{t('help.snapshot')}</li>
              <li>{t('help.gov')}</li>
              <li>{t('help.smart')}</li>
              <li>{t('help.trend')}</li>
              <li>{t('help.schedule')}</li>
              <li>{t('help.report')}</li>
              <li>{t('help.admin')}</li>
              <li>{t('help.keys')}</li>
            </ul>
            <div className="modal-actions">
              <button className="btn primary" onClick={() => setShowHelp(false)}>{t('help.gotIt')}</button>
            </div>
          </div>
        </div>
      )}

      {/* 快照右键菜单 */}
      {snapMenu && (
        <>
          <div className="ctx-mask" onClick={() => setSnapMenu(null)} onContextMenu={(e) => { e.preventDefault(); setSnapMenu(null) }} />
          <div className="ctx-menu" style={{ left: snapMenu.x, top: snapMenu.y }}>
            <button className="ctx-item danger" onClick={() => {
              setDeleteTarget({ id: snapMenu.id, name: snapMenu.name }); setSnapMenu(null)
            }}>{t('snapDel.delete')}</button>
          </div>
        </>
      )}

      {/* 删除二次确认：明确显示快照名 + 不可恢复警告 */}
      {deleteTarget && (
        <div className="modal-mask" onClick={() => !deleting && setDeleteTarget(null)}>
          <div className="modal confirm-delete" onClick={(e) => e.stopPropagation()}>
            <h3>{t('snapDel.title')}</h3>
            <p>{t('snapDel.prompt', { name: deleteTarget.name })}</p>
            <div className="confirm-warn">{t('snapDel.warn')}</div>
            <div className="confirm-actions">
              <button className="btn" disabled={deleting} onClick={() => setDeleteTarget(null)}>{t('snapDel.cancel')}</button>
              <button className="btn danger-solid" disabled={deleting} onClick={doDeleteSnap}>
                {deleting ? t('snapDel.deleting') : t('snapDel.confirm')}
              </button>
            </div>
          </div>
        </div>
      )}

      {toast && <div className="toast">{toast}</div>}
    </div>
  )
}
