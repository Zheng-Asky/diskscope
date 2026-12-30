// Copyright (c) 2026 Asky Zheng. All rights reserved.
// Licensed under the MIT License (see LICENSE).

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api, DEFAULT_SETTINGS, type AppSettings } from './api'
import type { DriveInfo, DiskHealth, FileNode, ScanResult, Snapshot, DiffEntry, FileCategory, CleanupResult, InstalledApp } from './types'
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
import SettingsPanel from './components/SettingsPanel'
import InstalledAppsPanel from './components/InstalledAppsPanel'

type ViewMode = 'treemap' | 'sunburst' | 'block'

// Find the parent chain of a path in the tree (iterative to avoid stack overflow on deep directories)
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
  const [drivesLoading, setDrivesLoading] = useState(true)
  const [drive, setDrive] = useState('')
  const [health, setHealth] = useState<DiskHealth | null>(null)
  const driveRef = useRef('')
  driveRef.current = drive
  const [result, setResult] = useState<ScanResult | null>(null)
  // Cache scan results by drive: switching drives restores the cached result instantly; unscanned drives show the initial state
  const resultCache = useRef<Record<string, ScanResult>>({})
  const [scanning, setScanning] = useState(false)
  const [scanProgress, setScanProgress] = useState<{ phase: string; files: number; bytes: number; elapsedMs: number } | null>(null)
  const [scanPaused, setScanPaused] = useState(false)
  const [showElevateNotice, setShowElevateNotice] = useState(false)
  const scanningRef = useRef(false)
  scanningRef.current = scanning
  const scanLockRef = useRef(false)
  const [error, setError] = useState('')
  const [toast, setToast] = useState('')

  const [view, setView] = useState<ViewMode>('treemap')
  const [current, setCurrent] = useState<FileNode | null>(null)
  const [breadcrumb, setBreadcrumb] = useState<FileNode[]>([])
  const [selected, setSelected] = useState<FileNode | null>(null)
  const [multiSelected, setMultiSelected] = useState<FileNode[]>([])
  const multiIds = useMemo(() => new Set(multiSelected.map((n) => n.id)), [multiSelected])
  const toggleMultiSelect = useCallback((n: FileNode, additive: boolean) => {
    if (!additive) { setMultiSelected([n]); return }
    setMultiSelected((prev) => prev.some((x) => x.id === n.id)
      ? prev.filter((x) => x.id !== n.id) : [...prev, n])
  }, [])
  const boxSelect = useCallback((nodes: FileNode[]) => setMultiSelected(nodes), [])
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS)
  const [hoverPath, setHoverPath] = useState<string | null>(null)
  const [hoverCategory, setHoverCategory] = useState<FileCategory | null>(null)
  const [filterCategory, setFilterCategory] = useState<FileCategory | null>(null)
  const [query, setQuery] = useState('')
  const [showSearch, setShowSearch] = useState(false)
  const [criteria, setCriteria] = useState<SearchCriteria>({ ...EMPTY_CRITERIA })
  const searchRef = useRef<HTMLInputElement>(null)
  const quickTimer = useRef<number | null>(null)
  // Full-volume search index: reuse while the scan result is unchanged; shared by the search panel and list
  const [ownerVersion, setOwnerVersion] = useState(0)
  const baseIndex: SearchIndex | null = useMemo(() => result ? buildIndex(result.root) : null, [result])
  // IndexEntry holds a live FileNode reference: owner backfill only needs a new index
  // object identity to recompute downstream results, not a full O(n) tree rebuild.
  const searchIndex: SearchIndex | null = useMemo(() => baseIndex ? { ...baseIndex } : null, [baseIndex, ownerVersion])
  // Resolve file owners lazily (batch IPC + SID cache) only when an `owner:` query is active.
  const ownersRequested = useRef<Set<string>>(new Set())
  const ownerResultRef = useRef<ScanResult | null>(null)
  useEffect(() => {
    if (!result || !/\bowner:/i.test(criteria.text)) return
    if (ownerResultRef.current !== result) {
      ownerResultRef.current = result
      ownersRequested.current.clear()
    }
    const entries = searchIndex?.entries || []
    const batch = entries
      .filter((e) => e.node.type !== 'virtual' && !ownersRequested.current.has(e.node.path))
      .slice(0, 4000)
      .map((e) => e.node.path)
    if (batch.length === 0) return
    for (const p of batch) ownersRequested.current.add(p)
    let cancelled = false
    api.resolveOwners(batch).then((map) => {
      if (cancelled) {
        for (const p of batch) ownersRequested.current.delete(p)
        return
      }
      const byPath = new Map(entries.map((e) => [e.lowerPath, e.node]))
      let changed = false
      for (const [p, owner] of Object.entries(map)) {
        const node = byPath.get(p.toLowerCase())
        if (node && node.owner !== owner) { node.owner = owner; changed = true }
      }
      if (changed) setOwnerVersion((v) => v + 1)
    }).catch(() => {
      for (const p of batch) ownersRequested.current.delete(p)
    })
    return () => { cancelled = true }
  }, [result, criteria.text, searchIndex])
  // Resolve the hovered node's category for cross-view legend highlighting (O(1) lookup).
  const pathToCategory = useMemo(() =>
    new Map(searchIndex?.entries.map((e) => [e.node.path, e.node.category]) || []), [searchIndex])
  const hoveredCategory = hoverCategory || (hoverPath ? pathToCategory.get(hoverPath) || null : null)
  const onHoverPath = useCallback((path: string | null) => {
    setHoverPath(path)
    if (path !== null) setHoverCategory(null)
  }, [])

  const [snapshots, setSnapshots] = useState<Snapshot[]>([])
  const [selectedSnapId, setSelectedSnapId] = useState<string | null>(null)
  const [snapMenu, setSnapMenu] = useState<{ id: string; name: string; x: number; y: number } | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<{ id: string; name: string } | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [diff, setDiff] = useState<{ label: string; entries: DiffEntry[] } | null>(null)
  const [compareBase, setCompareBase] = useState<string | null>(null)
  const [undoCount, setUndoCount] = useState(0)
  const [cleanupItems, setCleanupItems] = useState<CleanupItem[]>([])
  const cleanupPathsRef = useRef<Set<string>>(new Set())
  cleanupPathsRef.current = new Set(cleanupItems.map((i) => i.path))
  const [showCleanup, setShowCleanup] = useState(false)
  const [showReport, setShowReport] = useState(false)
  const [showTrend, setShowTrend] = useState(false)
  const [showSchedule, setShowSchedule] = useState(false)
  const [showSettings, setShowSettings] = useState(false)
  const [showApps, setShowApps] = useState(false)
  const [showGovernance, setShowGovernance] = useState(false)
  const [showHelp, setShowHelp] = useState(false)
  const [isAdmin, setIsAdmin] = useState(false)
  const [smartFolders, setSmartFolders] = useState<SmartFolder[]>(() => loadSmartFolders())

  const toastTimer = useRef<number | null>(null)
  const notify = useCallback((msg: string) => {
    setToast(msg)
    if (toastTimer.current !== null) window.clearTimeout(toastTimer.current)
    toastTimer.current = window.setTimeout(() => { setToast(''); toastTimer.current = null }, 4500)
  }, [])
  const rescanTimer = useRef<number | null>(null)
  useEffect(() => () => {
    if (toastTimer.current !== null) window.clearTimeout(toastTimer.current)
    if (quickTimer.current !== null) window.clearTimeout(quickTimer.current)
    if (rescanTimer.current !== null) window.clearTimeout(rescanTimer.current)
  }, [])

  const loadDrives = useCallback(async () => {
    try {
      const data = await api.drives()
      setDrives(data.drives)
      setDrive((prev) => prev || (data.drives.find((d) => d.name === 'C:') || data.drives[0])?.name || '')
    } catch (e) { setError((e as Error).message) }
    finally { setDrivesLoading(false) }
  }, [])

  const loadSnapshots = useCallback(async () => {
    try { setSnapshots((await api.snapshots()).snapshots) } catch { /* no snapshots yet */ }
  }, [])

  // Drive to scan automatically after an elevated restart (consumed once)
  const autoScanRef = useRef<string | null>(null)
  const pendingScanRead = useRef(false)
  const [autoScanTick, setAutoScanTick] = useState(0)

  useEffect(() => {
    let cancelled = false
    let unlisten: (() => void) | null = null
    loadDrives(); loadSnapshots()
    api.getSettings().then((s) => { if (!cancelled) setSettings({ ...DEFAULT_SETTINGS, ...(s || {}) }) }).catch(() => {})
    api.isAdmin().then((v) => { if (!cancelled) setIsAdmin(v) }).catch(() => {})
    api.undoCount().then((n) => { if (!cancelled) setUndoCount(n) }).catch(() => {})
    // After an elevated restart: read the --scan argument and start scanning
    // Consume the one-shot pending scan only once; setDrive alone is a no-op when
    // loadDrives already selected the same letter, so bump a tick to force the auto-scan effect.
    if (!pendingScanRead.current) {
      pendingScanRead.current = true
      api.getPendingScan().then((pending) => {
        if (!pending) return
        autoScanRef.current = pending
        setDrive(pending)
        setAutoScanTick((n) => n + 1)
      }).catch(() => {})
    }
    // Scheduled scan completion event: refresh the snapshot library and notify
    if ('__TAURI_INTERNALS__' in window) {
      import('@tauri-apps/api/event').then(({ listen }) => {
        if (cancelled) return
        listen<{ message: string; fileCount: number }>('scan-scheduled', (e) => {
          loadSnapshots()
          notify(t('status.scheduledDone', { msg: e.payload.message, n: e.payload.fileCount.toLocaleString() }))
        }).then((fn) => { if (cancelled) fn(); else unlisten = fn })
      }).catch(() => {})
    }
    return () => { cancelled = true; if (unlisten) unlisten() }
  }, [loadDrives, loadSnapshots, notify, t])

  // Read-only disk identity / SMART summary for the selected local drive.
  useEffect(() => {
    let cancelled = false
    if (!drive) { setHealth(null); return }
    const kind = drives.find((d) => d.name.toLowerCase() === drive.toLowerCase())?.kind || 'local'
    if (kind !== 'local') { setHealth(null); return }
    api.diskHealth(drive).then((h) => { if (!cancelled) setHealth(h) }).catch(() => { if (!cancelled) setHealth(null) })
    return () => { cancelled = true }
  }, [drive, drives])

  // Apply theme (dark / light / follow system) to the root CSS variables.
  useEffect(() => {
    const root = document.documentElement
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const apply = () => {
      root.dataset.theme = settings.theme === 'system' ? (mq.matches ? 'dark' : 'light') : settings.theme
    }
    apply()
    mq.addEventListener('change', apply)
    return () => mq.removeEventListener('change', apply)
  }, [settings.theme])

  // Switch partition: show cached result immediately if available, otherwise reset to the initial state
  const switchDrive = useCallback((d: string) => {
    if (!d || d === drive) return
    setDrive(d)
    setDiff(null); setSelected(null); setMultiSelected([]); setHoverPath(null); setHoverCategory(null); setFilterCategory(null)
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

  const doScan = useCallback(async (targetDrive?: string, skipElevation = false) => {
    const d = targetDrive || drive
    void api.logUi(`doScan enter d=${d} locked=${scanLockRef.current} skipElevation=${skipElevation}`)
    if (!d || scanLockRef.current) return
    scanLockRef.current = true
    // Keep the selected drive and the scan result in sync when an explicit target drive is passed.
    if (d !== driveRef.current) { driveRef.current = d; setDrive(d) }

    // On-demand elevation: for the Tauri desktop build as a non-admin, Scan shows why
    // administrator rights are needed, then triggers one UAC prompt and restarts.
    // UNC shares and cloud folders are read-only sources and never require elevation.
    const sourceKind = drives.find((x) => x.name.toLowerCase() === d.toLowerCase())?.kind
      || (d.startsWith('\\\\') ? 'unc' : 'local')
    if (!skipElevation && '__TAURI_INTERNALS__' in window && sourceKind === 'local') {
      const admin = await api.isAdmin().catch(() => false)
      void api.logUi(`doScan admin=${admin} sourceKind=${sourceKind}`)
      if (!admin) {
        setShowElevateNotice(true)
        // Let the notice paint before Windows takes focus with the UAC dialog.
        await new Promise<void>((resolve) => window.setTimeout(resolve, 120))
        try {
          notify(t('status.elevating'))
          await api.restartAsAdmin(d)
          // On successful restart the current process exits on the Rust side, so execution never reaches here
          scanLockRef.current = false
          return
        } catch (e) {
          // User canceled UAC or elevation failed: fall back to a standard-privilege scan without blocking
          setShowElevateNotice(false)
          notify(t('status.elevateFailed', { msg: (e as Error).message }))
        }
      }
    }

    setShowElevateNotice(false)
    setScanning(true); setScanProgress(null); setScanPaused(false); setError(''); setDiff(null); setMultiSelected([]); setHoverPath(null); setHoverCategory(null)
    void api.logUi(`doScan invoking scanAsync d=${d}`)
    try {
      const data = await api.scanAsync(d, (p) => {
        setScanProgress({ phase: p.phase, files: p.files, bytes: p.bytes, elapsedMs: p.elapsedMs })
        if (p.paused !== undefined) setScanPaused(p.paused)
      }, () => notify(t('status.scanCancelled')))
      resultCache.current[d] = data
      setResult(data)
      setCurrent(data.root)
      setBreadcrumb([data.root])
      setSelected(null)
      setFilterCategory(null)
      setCriteria({ ...EMPTY_CRITERIA }); setQuery('')
      notify(t('status.scanDone', { n: data.meta.fileCount.toLocaleString(), sec: (data.meta.durationMs / 1000).toFixed(1) }))
      void api.logUi(`doScan done d=${d} files=${data.meta.fileCount}`)
    } catch (e) {
      void api.logUi(`doScan failed d=${d} msg=${(e as Error).message}`)
      if ((e as Error).message !== 'SCAN_CANCELLED') setError((e as Error).message)
    } finally {
      scanLockRef.current = false
      setScanning(false); setScanProgress(null); setScanPaused(false)
    }
  }, [drive, drives, scanning, notify, t])

  // Automatically trigger a scan after an elevated restart once drive is ready
  useEffect(() => {
    if (autoScanRef.current && drive === autoScanRef.current && !scanning) {
      const target = autoScanRef.current
      autoScanRef.current = null
      doScan(target)
    }
  }, [drive, scanning, doScan, autoScanTick])

  const drill = useCallback((n: FileNode) => {
    // Virtual "Other N items" nodes aggregate hidden children: never drill into or open them.
    if (n.type === 'virtual') { setSelected(n); return }
    if (n.type !== 'dir' || !n.children) {
      setSelected(n)
      if (settings.doubleClickAction === 'explore') {
        api.revealInExplorer(n.path).catch((e: Error) => notify(t('insight.openFailed', { msg: e.message })))
      } else if (settings.doubleClickAction !== 'drill') {
        api.openFile(n.path).catch((e: Error) => notify(t('insight.openFailed', { msg: e.message })))
      }
      return
    }
    setCurrent(n)
    setBreadcrumb((b) => b.some((x) => x.path === n.path) ? b : [...b, n])
    setSelected(null)
    setMultiSelected([])
    setFilterCategory(null)
  }, [notify, t, settings.doubleClickAction])

  const gotoCrumb = (idx: number) => {
    setBreadcrumb((b) => b.slice(0, idx + 1))
    setCurrent(breadcrumb[idx])
    setSelected(null)
    setMultiSelected([])
  }

  const goUp = useCallback(() => {
    setBreadcrumb((b) => {
      if (b.length <= 1) return b
      const next = b.slice(0, -1)
      setCurrent(next[next.length - 1])
      setSelected(null)
      setMultiSelected([])
      return next
    })
  }, [])

  // Locate a search result: expand its parent chain and select it
  const locate = useCallback((n: FileNode) => {
    if (!result) return
    const chain = findPathChain(result.root, n.path)
    if (chain) {
      // Files are leaf nodes: show the parent directory contents and select the file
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

  const doUndo = useCallback(async () => {
    try {
      const entry = await api.undoCleanup()
      setUndoCount(await api.undoCount().catch(() => 0))
      notify(t('cleanup.undoDone', { n: entry.succeeded }))
      const target = entry.items.find((i) => i.ok)?.path
      const driveLetter = target && /^[A-Za-z]:/.test(target) ? `${target[0].toUpperCase()}:` : driveRef.current
      if (driveLetter && driveRef.current === driveLetter) doScan(driveLetter)
    } catch (e) {
      notify(t('cleanup.undoFailed', { msg: (e as Error).message }))
    }
  }, [doScan, notify, t])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement
      if (target.tagName === 'INPUT' || target.tagName === 'SELECT') {
        if (e.key === 'Escape') { (target as HTMLInputElement).blur() }
        return
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && undoCount > 0 &&
          !showTrend && !showGovernance && !showReport && !showSchedule && !showSettings && !showApps && !showCleanup && !showHelp) {
        e.preventDefault()
        void doUndo()
        return
      }
      if (e.altKey && e.key === 'ArrowLeft' && !showTrend && !showGovernance && !showReport && !showSchedule && !showSettings && !showApps && !showCleanup && !showHelp) {
        e.preventDefault()
        goUp()
        return
      }
      if (e.key === '/') { e.preventDefault(); setShowSearch(true); window.setTimeout(() => searchRef.current?.focus(), 0) }
      if (e.key === 'Escape') {
        if (deleteTarget) { if (!deleting) setDeleteTarget(null); return }
        if (snapMenu) { setSnapMenu(null); return }
        if (showHelp) { setShowHelp(false); return }
        // A modal handles its own Escape; do not also navigate up in the background view.
        if (showTrend || showGovernance || showReport || showSchedule || showSettings || showApps || showCleanup) return
        goUp()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [goUp, deleteTarget, deleting, snapMenu, showTrend, showGovernance, showReport, showSchedule, showSettings, showApps, showCleanup, showHelp, undoCount, doUndo])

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
      const snapDrive = snap.result?.meta?.drive
      if (snapDrive && /^[A-Za-z]:$/.test(snapDrive)) {
        setDrive(snapDrive)
        resultCache.current[snapDrive] = snap.result
      }
      setResult(snap.result); setCurrent(snap.result.root)
      setBreadcrumb([snap.result.root]); setSelected(null); setMultiSelected([]); setDiff(null)
      setHoverPath(null); setHoverCategory(null); setFilterCategory(null)
      setCriteria({ ...EMPTY_CRITERIA }); setQuery('')
      notify(t('side.snapshotLoaded', { name: snap.name }))
    } catch (e) { notify(t('side.loadFailed', { msg: (e as Error).message })) }
  }

  // Delete a snapshot: execute after confirmation, then refresh and clear selection state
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
        // Snapshot-to-snapshot diff: baseline -> target
        const base = snapshots.find((s) => s.id === compareBase)
        const baseDrive = base?.result?.meta?.drive
        const targetDrive = target.result?.meta?.drive
        if (baseDrive && targetDrive && baseDrive.toLowerCase() !== targetDrive.toLowerCase()) {
          notify(t('side.compareDriveMismatch'))
          return
        }
        data = await api.diff(compareBase, { b: id })
        label = `${base?.name || t('diff.baseline')} → ${target.name}`
      } else {
        // Diff against the current result
        if (!result) { notify(t('side.compareNeedScan')); return }
        const targetDrive = target.result?.meta?.drive
        if (targetDrive && targetDrive.toLowerCase() !== result.meta.drive.toLowerCase()) {
          notify(t('side.compareDriveMismatch'))
          return
        }
        data = await api.diff(id, { current: result })
        label = `${target.name} → ${t('diff.current')}`
      }
      setDiff({ label, entries: data.entries })
      notify(t('side.compareDone', { n: data.entries.length }))
    } catch (e) { notify(t('side.compareFailed', { msg: (e as Error).message })) }
  }

  // Add to cleanup list (batched risk check) — shared for nodes or paths.
  // Virtual "Other N items" nodes represent aggregated children and are never deletable.
  const RISK_BATCH = 200
  const addCleanupItems = useCallback((items: { path: string; name: string; size: number; category: string; nodeType?: FileNode['type'] }[],
    opts?: { allowExternalLocal?: boolean }) => {
    const sourceKind = drives.find((x) => x.name.toLowerCase() === drive.toLowerCase())?.kind
    if (!opts?.allowExternalLocal && (sourceKind === 'unc' || sourceKind === 'cloud')) {
      notify(t('side.readOnly'))
      return
    }
    // External sources (e.g. installed app folders) only accept local drive paths.
    const candidatesPre = opts?.allowExternalLocal
      ? items.filter((n) => /^[A-Za-z]:\\/.test(n.path) && !n.path.includes('..'))
      : items
    const candidates = candidatesPre.filter((n) => n.nodeType !== 'virtual' && !n.path.includes('__others__'))
    if (candidates.length === 0) { notify(t('cleanup.alreadyIn')); setShowCleanup(true); return }
    // Synchronous dedupe via a ref keeps rapid successive adds race-free.
    const added: CleanupItem[] = []
    for (const n of candidates) {
      if (cleanupPathsRef.current.has(n.path)) continue
      cleanupPathsRef.current.add(n.path)
      added.push({ path: n.path, name: n.name, size: n.size, category: n.category, risk: 'checking' })
    }
    if (added.length === 0) { notify(t('cleanup.alreadyIn')); setShowCleanup(true); return }
    setCleanupItems((prev) => [...prev, ...added])
    setShowCleanup(true)
    // One IPC per batch and one state update per batch: avoids O(n^2) renders on large lists.
    void (async () => {
      for (let i = 0; i < added.length; i += RISK_BATCH) {
        const chunk = added.slice(i, i + RISK_BATCH)
        let risks: ('safe' | 'protected')[]
        try { risks = await api.checkRiskBatch(chunk.map((x) => x.path)) }
        catch { risks = chunk.map(() => 'protected' as const) }
        const patch = new Map(chunk.map((x, j) => [x.path, risks[j]]))
        setCleanupItems((prev) => prev.map((it) => patch.has(it.path) ? { ...it, risk: patch.get(it.path)! } : it))
      }
    })()
  }, [drive, drives, notify, t])

  const addCleanup = useCallback((nodes: FileNode[]) => {
    addCleanupItems(nodes.filter((n) => n.type !== 'virtual')
      .map((n) => ({ path: n.path, name: n.name, size: n.total, category: n.category, nodeType: n.type })))
  }, [addCleanupItems])

  const addCleanupByPath = useCallback((paths: string[], bytes: number) => {
    const byPath = new Map(searchIndex?.entries.map((e) => [e.node.path, e.node]) || [])
    addCleanupItems(paths.filter((p) => !p.includes('__others__')).map((p) => {
      const node = byPath.get(p)
      return {
        path: p,
        name: node?.name || p.split('\\').pop() || p,
        size: node ? node.total : (paths.length === 1 ? bytes : Math.round(bytes / paths.length)),
        category: node?.category || 'other',
        nodeType: node?.type,
      }
    }))
  }, [addCleanupItems, searchIndex])

  const addAppLocation = useCallback((app: InstalledApp) => {
    addCleanupItems([{
      path: app.installLocation.trim(),
      name: app.name,
      size: app.estimatedSize,
      category: 'other',
      nodeType: 'dir',
    }], { allowExternalLocal: true })
  }, [addCleanupItems])

  const onCleanupExecuted = async (res: CleanupResult) => {
    notify(t('cleanup.doneToast', { n: res.succeeded, size: formatBytes(res.freedBytes) }))
    setCleanupItems([])
    api.undoCount().then(setUndoCount).catch(() => {})
    // Capture the drive at cleanup time; skip the rescan if the user has switched drives meanwhile.
    const target = drive
    if (res.succeeded > 0) {
      if (rescanTimer.current !== null) window.clearTimeout(rescanTimer.current)
      rescanTimer.current = window.setTimeout(() => {
        rescanTimer.current = null
        if (driveRef.current === target) doScan(target)
      }, 500)
    }
  }

  // Top-bar search box: debounce 150ms into search criteria; Enter applies immediately and opens the advanced panel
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
  const localVolumes = drives.filter((d) => d.kind !== 'unc' && d.kind !== 'cloud' && d.total > 0)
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
          <span className="brand-tag">v0.0.2</span>
        </div>
        <select className="drive-select" value={drive} onChange={(e) => switchDrive(e.target.value)} disabled={scanning || drivesLoading}>
          {drives.length === 0 && <option value="">{drivesLoading ? t('nav.detectingDrives') : t('nav.noDrive')}</option>}
          {drives.map((d) => <option key={d.name} value={d.name}>
            {d.kind === 'unc' ? `[${t('side.kindNet')}] ` : d.kind === 'cloud' ? `[${t('side.kindCloud')}] ` : ''}
            {d.name}{d.total > 0 ? ` · ${formatBytes(d.total - d.free)} / ${formatBytes(d.total)}` : ''}
          </option>)}
        </select>
        <div className="search-wrap">
          <input ref={searchRef} value={query}
            onChange={(e) => onQuickSearch(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') flushQuickSearch() }}
            placeholder={t('nav.searchPlaceholder')} className="search-input" />
        </div>
        <div className="top-actions">
          <button className={`btn ${showSearch ? 'primary' : ''}`} onClick={() => setShowSearch((v) => !v)}>{t('nav.search')}</button>
          <button className="btn primary" onClick={() => doScan()} disabled={scanning || drivesLoading || !drive}>{scanning ? t('nav.scanning') : t('nav.scan')}</button>
          <button className="btn" onClick={saveSnapshot}>{t('nav.saveSnapshot')}</button>
          <button className="btn" onClick={() => setShowReport(true)} disabled={!result}>{t('nav.report')}</button>
          <button className="btn" onClick={() => setShowTrend(true)}>{t('nav.trend')}</button>
          <button className="btn" onClick={() => setShowSchedule(true)}>{t('nav.schedule')}</button>
          <button className="btn" onClick={() => setShowApps(true)}>{t('nav.apps')}</button>
          <button className="btn" onClick={() => setShowSettings(true)}>{t('nav.settings')}</button>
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

      {showElevateNotice && (
        <div className="elevate-banner" role="status">
          <span className="elevate-icon">!</span>
          <span>{t('status.elevatePrompt')}</span>
          <button className="btn btn-sm" onClick={() => { setShowElevateNotice(false); void doScan(drive, true) }}>
            {t('status.scanStandard')}
          </button>
        </div>
      )}

      <div className="layout">
        <aside className="sidebar">
          <div className="side-group">
            <div className="side-title">{t('side.dataSource')}</div>
            {drivesLoading && <div className="side-empty">{t('nav.detectingDrives')}</div>}
            {drives.map((d) => (
              <button key={d.name} className={`side-item ${drive === d.name ? 'active' : ''}`}
                onClick={() => switchDrive(d.name)} disabled={scanning}
                title={resultCache.current[d.name] ? `${d.name} · ${t('side.scanned')}` : `${d.name} · ${t('side.unscanned')}`}>
                <span className={`side-dot c-series-${d.kind === 'cloud' ? 2 : d.kind === 'unc' ? 4 : 1}`} />
                <span className="side-name" title={d.name}>
                  {d.kind === 'unc' && <i className="side-kind">{t('side.kindNet')}</i>}
                  {d.kind === 'cloud' && <i className="side-kind">{t('side.kindCloud')}</i>}
                  {d.name}
                </span>
                <span className="side-sub">{d.total > 0 ? `${((d.total - d.free) / d.total * 100).toFixed(0)}%` : '—'}</span>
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

          {multiSelected.length > 1 && (
            <div className="multi-bar">
              <span>{t('view.multiSelected', {
                n: multiSelected.length,
                size: formatBytes(multiSelected.reduce((s, n) => s + n.total, 0)),
              })}</span>
              <button className="btn btn-sm" onClick={() => { addCleanup(multiSelected); setMultiSelected([]) }}>{t('cleanup.add')}</button>
              <button className="btn btn-sm" onClick={() => setMultiSelected([])}>{t('view.clearSelection')}</button>
            </div>
          )}

          {showSearch && result && (
            <SearchPanel root={result.root} index={searchIndex || undefined} criteria={criteria}
              onCriteriaChange={setCriteria} onLocate={locate} onDrill={drill}
              onCleanup={(n) => addCleanup([n])} scopePath={current?.path}
              onClose={() => setShowSearch(false)} />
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
                <button className="btn primary large" onClick={() => doScan()} disabled={scanning || drivesLoading || !drive}>
                  {scanning ? t('nav.scanning') : drivesLoading ? t('nav.detectingDrives') : t('view.scanDrive', { drive: drive || '' })}
                </button>
              </div>
            ) : view === 'treemap' ? (
              <Treemap root={current || result.root} onSelect={setSelected} onDrill={drill}
                selectedId={selected?.id} hoverPath={hoverPath} onHoverPath={onHoverPath}
                filterCategory={filterCategory} onCleanup={(n) => addCleanup([n])}
                multiSelectedIds={multiIds} onToggleMultiSelect={toggleMultiSelect} onBoxSelect={boxSelect} />
            ) : view === 'block' ? (
              <BlockView root={current || result.root} onSelect={setSelected} onDrill={drill}
                selectedId={selected?.id} hoverPath={hoverPath} onHoverPath={onHoverPath}
                filterCategory={filterCategory} onCleanup={(n) => addCleanup([n])}
                multiSelectedIds={multiIds} onToggleMultiSelect={toggleMultiSelect} />
            ) : (
              <Sunburst root={current || result.root} onSelect={setSelected} onDrill={drill}
                selectedId={selected?.id} hoverPath={hoverPath} onHoverPath={onHoverPath}
                onCleanup={(n) => addCleanup([n])} />
            )}
            {scanning && (
              <div className="scanning-overlay">
                <span>{scanPaused ? t('status.scanPaused') : t('view.scanning')}</span>
                <div className="scan-progress-track"><i className={scanPaused ? 'paused' : ''} /></div>
                {scanProgress && (
                  <span className="scan-progress-text">
                    {t('status.scanProgress', {
                      n: scanProgress.files.toLocaleString(),
                      sec: (scanProgress.elapsedMs / 1000).toFixed(1),
                    })}
                  </span>
                )}
                <button className="btn btn-sm" onClick={() => {
                  const next = !scanPaused
                  void api.pauseScan(next).then((ok) => { if (ok) setScanPaused(next) })
                }}>{scanPaused ? t('nav.resumeScan') : t('nav.pauseScan')}</button>
                <button className="btn btn-sm" onClick={() => void api.cancelScan()}>{t('nav.cancelScan')}</button>
              </div>
            )}
          </div>

          <div className="lower-area">
            <TreeList node={current || result?.root || { id: '', name: '', path: '', type: 'dir', size: 0, total: 0, fileCount: 0, mtime: 0, category: 'other', children: [] }}
              onSelect={setSelected} onDrill={drill} selectedId={selected?.id}
              hoverPath={hoverPath} onHoverPath={onHoverPath}
              filterCategory={filterCategory} criteria={criteria} onCleanup={(n) => addCleanup([n])}
              multiSelectedIds={multiIds} onToggleMultiSelect={toggleMultiSelect} />
            <TypeLegend stats={result?.typeStats || []} active={filterCategory}
              hoverCategory={hoveredCategory} onHoverCategory={setHoverCategory} onToggle={setFilterCategory} />
          </div>

          <div className="volume-strip" aria-label={t('side.dataSource')}>
            {localVolumes.map((d) => {
              const pct = Math.min(100, Math.max(0, ((d.total - d.free) / d.total) * 100))
              return (
                <button key={d.name}
                  className={`vol-item${d.name === drive ? ' active' : ''}`}
                  onClick={() => switchDrive(d.name)} disabled={scanning}
                  title={`${d.name} · ${t('view.usedOf', {
                    used: formatBytes(d.total - d.free),
                    total: formatBytes(d.total),
                    pct: pct.toFixed(0),
                  })}`}>
                  <span className="vol-label">{d.name}</span>
                  <div className="vol-bar"><i className="vol-used c-series-1" style={{ width: `${pct}%` }} /></div>
                  <span className="vol-text">{pct.toFixed(0)}%</span>
                </button>
              )
            })}
            {localVolumes.length === 0 && <span className="vol-text">{drive || '—'}</span>}
          </div>
        </main>

        <aside className="insight-side">
          <InsightPanel selected={selected} result={result} agingDays={settings.agingDays} health={health}
            onOpenGovernance={() => setShowGovernance(true)}
            onCleanup={(paths) => {
              // Find matching nodes in the search index (covers paths pruned from the visible tree)
              const byPath = new Map(searchIndex?.entries.map((e) => [e.node.path, e.node]) || [])
              const nodes = paths.map((p) => byPath.get(p)).filter((n): n is FileNode => !!n)
              if (nodes.length === paths.length) addCleanup(nodes)
              else addCleanupByPath(paths, 0)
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
          onExecuted={onCleanupExecuted}
          undoCount={undoCount} onUndo={doUndo} />
      )}

      {showReport && result && (
        <ReportPanel result={result} diff={diff?.entries || null} onClose={() => setShowReport(false)} />
      )}

      {showGovernance && result && (
        <GovernancePanel result={result} index={searchIndex || undefined} tempExtensions={settings.tempExtensions}
          onClose={() => setShowGovernance(false)}
          onLocate={locate} onCleanupPaths={addCleanupByPath} />
      )}

      {showTrend && (
        <TrendPanel snapshots={snapshots} drive={drive} onClose={() => setShowTrend(false)} onLoad={loadSnap} />
      )}

      {showSchedule && (
        <SchedulePanel drives={drives} drive={drive} onClose={() => setShowSchedule(false)}
          onScheduled={(msg) => notify(msg)} />
      )}

      {showApps && (
        <InstalledAppsPanel onClose={() => setShowApps(false)} onNotify={notify}
          onAddLocation={addAppLocation} />
      )}

      {showSettings && (
        <SettingsPanel onClose={() => setShowSettings(false)} onSaved={notify}
          onApplied={(next) => {
            setSettings(next)
            void loadDrives()
            if (next.minNodeSize !== settings.minNodeSize && result) notify(t('settings.rescanHint'))
          }} />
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

      {/* Snapshot context menu */}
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

      {/* Delete confirmation: show the snapshot name and an explicit irreversibility warning */}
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
