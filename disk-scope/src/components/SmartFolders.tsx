import { useState } from 'react'
import type { SearchCriteria } from '../search'
import { hasCriteria } from '../search'

const KEY = 'diskscope.smartFolders'

export interface SmartFolder {
  id: string
  name: string
  criteria: SearchCriteria
}

export function loadSmartFolders(): SmartFolder[] {
  try {
    const raw = localStorage.getItem(KEY)
    return raw ? JSON.parse(raw) : []
  } catch { return [] }
}

export function saveSmartFolders(list: SmartFolder[]) {
  try { localStorage.setItem(KEY, JSON.stringify(list)) } catch { /* 忽略 */ }
}

interface Props {
  current: SearchCriteria
  folders: SmartFolder[]
  onApply: (c: SearchCriteria) => void
  onSave: (name: string) => void
  onDelete: (id: string) => void
}

export default function SmartFolders({ current, folders, onApply, onSave, onDelete }: Props) {
  const [naming, setNaming] = useState(false)
  const [name, setName] = useState('')

  const doSave = () => {
    const n = name.trim()
    if (!n) return
    onSave(n)
    setName(''); setNaming(false)
  }

  return (
    <>
      {folders.map((f) => (
        <div key={f.id} className="smart-item">
          <button className="smart-main" onClick={() => onApply(f.criteria)} title="套用此筛选">
            <span className="smart-dot">★</span>{f.name}
          </button>
          <button className="smart-del" onClick={() => onDelete(f.id)} title="删除">×</button>
        </div>
      ))}
      {naming ? (
        <div className="smart-naming">
          <input autoFocus value={name} onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') doSave(); if (e.key === 'Escape') setNaming(false) }}
            placeholder="名称" />
          <button className="btn-icon" onClick={doSave} title="保存">✓</button>
        </div>
      ) : (
        <button className="smart-add" onClick={() => setNaming(true)} disabled={!hasCriteria(current)}
          title={hasCriteria(current) ? '保存当前检索条件' : '请先设置检索条件'}>+ 保存当前检索</button>
      )}
    </>
  )
}
