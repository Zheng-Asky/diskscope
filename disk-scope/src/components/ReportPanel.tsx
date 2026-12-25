import { useEffect, useRef, useState } from 'react'
import type { ScanResult, DiffEntry } from '../types'
import { api } from '../api'

interface Props {
  result: ScanResult
  diff: DiffEntry[] | null
  onClose: () => void
}

function download(content: string, filename: string, mime: string) {
  const blob = new Blob([content], { type: mime })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  URL.revokeObjectURL(url)
}

export default function ReportPanel({ result, diff, onClose }: Props) {
  const [html, setHtml] = useState('')
  const [busy, setBusy] = useState(false)
  const printRef = useRef<HTMLIFrameElement>(null)

  useEffect(() => {
    let alive = true
    api.htmlReport(result, diff || undefined).then((h) => { if (alive) setHtml(h) })
    return () => { alive = false }
  }, [result, diff])

  const timestamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')
  const base = `DiskScope-${result.meta.drive.replace(':', '')}-${timestamp}`

  const exportHtml = () => {
    download(html, `${base}.html`, 'text/html;charset=utf-8')
  }

  const exportCsv = async () => {
    setBusy(true)
    try {
      const csv = await api.csvReport(result)
      // BOM 头，Excel 打开中文不乱码
      download('\ufeff' + csv, `${base}-files.csv`, 'text/csv;charset=utf-8')
    } finally { setBusy(false) }
  }

  const exportPdf = () => {
    const frame = printRef.current
    if (!frame || !frame.contentWindow) return
    const win = frame.contentWindow as Window
    win.focus()
    // 延后一点确保 iframe 文档就绪
    win.print()
  }

  return (
    <div className="modal-mask" onClick={onClose}>
      <div className="modal modal-report" onClick={(e) => e.stopPropagation()}>
        <div className="report-head">
          <h3>报告中心</h3>
          <div className="report-actions">
            <button className="btn btn-sm" onClick={exportHtml} disabled={!html}>导出 HTML</button>
            <button className="btn btn-sm" onClick={exportPdf} disabled={!html}>打印 / 另存 PDF</button>
            <button className="btn btn-sm" onClick={exportCsv} disabled={busy}>{busy ? '生成中…' : '导出 CSV'}</button>
            <button className="btn-icon" onClick={onClose} title="关闭">×</button>
          </div>
        </div>
        <div className="report-tip">
          PDF 导出：点击「打印 / 另存 PDF」后，在弹出的打印对话框中选择「另存为 PDF」。
        </div>
        <iframe ref={printRef} className="report-frame" srcDoc={html} title="报告预览" />
      </div>
    </div>
  )
}
