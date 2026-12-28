// Copyright (c) 2026 Asky Zheng. All rights reserved.
// Licensed under the MIT License (see LICENSE).

import { useEffect, useRef, useState } from 'react'
import type { ScanResult, DiffEntry } from '../types'
import { generateHtmlReport, generateCsvReport } from '../report'
import { useI18n } from '../i18n'
import { useEscape } from '../useEscape'

interface Props {
  result: ScanResult
  diff: DiffEntry[] | null
  onClose: () => void
}

function download(content: string, filename: string, mime: string): number {
  const blob = new Blob([content], { type: mime })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  // WebView2 may start the download asynchronously; delay URL revocation.
  return window.setTimeout(() => URL.revokeObjectURL(url), 60000)
}

export default function ReportPanel({ result, diff, onClose }: Props) {
  const { t } = useI18n()
  const [html, setHtml] = useState('')
  const [busy, setBusy] = useState(false)
  const printRef = useRef<HTMLIFrameElement>(null)
  useEscape(onClose)
  const revokeTimers = useRef<number[]>([])
  useEffect(() => () => {
    for (const id of revokeTimers.current) window.clearTimeout(id)
  }, [])
  const triggerDownload = (content: string, filename: string, mime: string) => {
    revokeTimers.current.push(download(content, filename, mime))
  }

  // Generate reports in the frontend so HTML / CSV always match the current UI language
  useEffect(() => {
    setHtml(generateHtmlReport(result, diff || undefined))
  }, [result, diff])

  const d = new Date()
  const p2 = (n: number) => String(n).padStart(2, '0')
  const timestamp = `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}-${p2(d.getHours())}-${p2(d.getMinutes())}-${p2(d.getSeconds())}`
  const base = `DiskScope-${result.meta.drive.replace(':', '')}-${timestamp}`

  const exportHtml = () => {
    triggerDownload(html, `${base}.html`, 'text/html;charset=utf-8')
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

  const exportPdf = () => {
    const frame = printRef.current
    if (!frame || !frame.contentWindow) return
    const win = frame.contentWindow as Window
    win.focus()
    win.print()
  }

  return (
    <div className="modal-mask" onClick={onClose}>
      <div className="modal modal-report" onClick={(e) => e.stopPropagation()}>
        <div className="report-head">
          <h3>{t('report.title')}</h3>
          <div className="report-actions">
            <button className="btn btn-sm" onClick={exportHtml} disabled={!html}>{t('report.exportHtml')}</button>
            <button className="btn btn-sm" onClick={exportPdf} disabled={!html}>{t('report.printPdf')}</button>
            <button className="btn btn-sm" onClick={exportCsv} disabled={busy}>{busy ? t('report.generating') : t('report.exportCsv')}</button>
            <button className="btn-icon" onClick={onClose} title={t('report.close')}>×</button>
          </div>
        </div>
        <div className="report-tip">
          {t('report.tip')}
        </div>
        <iframe ref={printRef} className="report-frame" srcDoc={html} title={t('report.preview')} />
      </div>
    </div>
  )
}
