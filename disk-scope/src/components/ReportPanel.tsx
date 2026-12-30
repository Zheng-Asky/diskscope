// Copyright (c) 2026 Asky Zheng. All rights reserved.
// Licensed under the MIT License (see LICENSE).

import { useEffect, useRef, useState } from 'react'
import type { ScanResult, DiffEntry, CleanupLogEntry } from '../types'
import { formatBytes, formatDate } from '../types'
import { generateHtmlReport, generateCsvReport, generateJsonReport, generateCleanupLogCsv, generateEfuReport, type ReportTemplate } from '../report'
import { api } from '../api'
import { useI18n, type MessageKey } from '../i18n'
import { useEscape } from '../useEscape'

interface Props {
  result: ScanResult
  diff: DiffEntry[] | null
  onClose: () => void
}

function download(content: string, filename: string, mime: string): () => void {
  const blob = new Blob([content], { type: mime })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  // WebView2 may start the download asynchronously; delay URL revocation.
  const timer = window.setTimeout(() => URL.revokeObjectURL(url), 60000)
  return () => { window.clearTimeout(timer); URL.revokeObjectURL(url) }
}

export default function ReportPanel({ result, diff, onClose }: Props) {
  const { t } = useI18n()
  const [tab, setTab] = useState<'report' | 'audit'>('report')
  const [template, setTemplate] = useState<ReportTemplate>('standard')
  const [html, setHtml] = useState('')
  const [busy, setBusy] = useState(false)
  const [logs, setLogs] = useState<CleanupLogEntry[]>([])
  const printRef = useRef<HTMLIFrameElement>(null)
  useEscape(onClose)
  const revokeFns = useRef<(() => void)[]>([])
  useEffect(() => () => {
    // Revoke any blob URL still pending when the panel closes, not just its timer.
    for (const fn of revokeFns.current) fn()
  }, [])
  const triggerDownload = (content: string, filename: string, mime: string) => {
    revokeFns.current.push(download(content, filename, mime))
  }

  // Generate reports in the frontend so HTML / CSV always match the current UI language
  useEffect(() => {
    setHtml(generateHtmlReport(result, diff || undefined, template))
  }, [result, diff, template])

  useEffect(() => {
    if (tab === 'audit') api.cleanupLog().then(setLogs).catch(() => setLogs([]))
  }, [tab])

  const d = new Date()
  const p2 = (n: number) => String(n).padStart(2, '0')
  const timestamp = `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}-${p2(d.getHours())}-${p2(d.getMinutes())}-${p2(d.getSeconds())}`
  const base = `DiskScope-${result.meta.drive.replace(':', '')}-${timestamp}`

  const exportHtml = () => {
    triggerDownload(html, `${base}-${template}.html`, 'text/html;charset=utf-8')
  }

  const exportJson = () => {
    triggerDownload(generateJsonReport(result, diff || undefined), `${base}.json`, 'application/json;charset=utf-8')
  }

  const exportCsv = async () => {
    setBusy(true)
    try {
      // Yield once so the busy indicator paints before walking a large tree for CSV generation.
      await new Promise<void>((resolve) => window.setTimeout(resolve, 0))
      const csv = generateCsvReport(result)
      triggerDownload('\ufeff' + csv, `${base}-files.csv`, 'text/csv;charset=utf-8')
    } finally { setBusy(false) }
  }

  const exportEfu = () => {
    triggerDownload('\ufeff' + generateEfuReport(result), `${base}.efu`, 'text/csv;charset=utf-8')
  }

  const exportLog = () => {
    triggerDownload('\ufeff' + generateCleanupLogCsv(logs), 'DiskScope-cleanup-log.csv', 'text/csv;charset=utf-8')
  }

  const exportPdf = () => {
    const frame = printRef.current
    if (!frame || !frame.contentWindow) return
    const win = frame.contentWindow as Window
    win.focus()
    win.print()
  }

  const orderedLogs = [...logs].reverse()
  const actionLabel: Record<string, MessageKey> = {
    cleanup: 'report.auditCleanup', undo: 'report.auditUndo',
  }

  return (
    <div className="modal-mask" onClick={onClose}>
      <div className="modal modal-report" onClick={(e) => e.stopPropagation()}>
        <div className="report-head">
          <h3>{t('report.title')}</h3>
          <div className="report-tabs">
            <button className={tab === 'report' ? 'active' : ''} onClick={() => setTab('report')}>{t('report.preview')}</button>
            <button className={tab === 'audit' ? 'active' : ''} onClick={() => setTab('audit')}>{t('report.auditTab')}</button>
          </div>
          <div className="report-actions">
            {tab === 'report' ? (
              <>
                <select className="sp-input sp-small" aria-label={t('report.template')} value={template}
                  onChange={(e) => setTemplate(e.target.value as ReportTemplate)}>
                  <option value="standard">{t('report.tplStandard')}</option>
                  <option value="compact">{t('report.tplCompact')}</option>
                  <option value="diff" disabled={!diff}>{t('report.tplDiff')}</option>
                </select>
                <button className="btn btn-sm" onClick={exportHtml} disabled={!html}>{t('report.exportHtml')}</button>
                <button className="btn btn-sm" onClick={exportPdf} disabled={!html}>{t('report.printPdf')}</button>
                <button className="btn btn-sm" onClick={exportCsv} disabled={busy}>{busy ? t('report.generating') : t('report.exportCsv')}</button>
                <button className="btn btn-sm" onClick={exportJson}>{t('report.exportJson')}</button>
                <button className="btn btn-sm" onClick={exportEfu}>{t('report.exportEfu')}</button>
              </>
            ) : (
              <>
                <button className="btn btn-sm" onClick={() => api.cleanupLog().then(setLogs).catch(() => {})}>{t('side.load')}</button>
                <button className="btn btn-sm" onClick={exportLog} disabled={logs.length === 0}>{t('report.auditExport')}</button>
              </>
            )}
            <button className="btn-icon" onClick={onClose} title={t('report.close')}>×</button>
          </div>
        </div>
        {tab === 'report' ? (
          <>
            <div className="report-tip">{t('report.tip')}</div>
            <iframe ref={printRef} className="report-frame" srcDoc={html} title={t('report.preview')} />
          </>
        ) : (
          <div className="audit-list">
            {orderedLogs.length === 0 && <div className="gov-empty">{t('report.auditEmpty')}</div>}
            {orderedLogs.map((e) => (
              <div key={e.id} className="audit-batch">
                <div className="audit-batch-head">
                  <span className={`badge ${e.action === 'undo' ? 'badge-warn' : ''}`}>{t(actionLabel[e.action] || 'report.auditCleanup')}</span>
                  <span className="audit-date">{formatDate(e.at)}</span>
                  <span>{t('report.auditItems')}: {e.succeeded} / {e.failed}</span>
                  <span>{t('cleanup.freed')}: {formatBytes(e.freedBytes)}</span>
                </div>
                {e.items.map((it, i) => (
                  <div key={`${e.id}-${i}`} className={`cleanup-log-row ${it.ok ? 'ok' : 'bad'}`}>
                    <span>{it.ok ? '✓' : '✕'}</span>
                    <span className="cleanup-log-path" title={it.path}>{it.path}</span>
                    <span>{it.message}</span>
                  </div>
                ))}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
