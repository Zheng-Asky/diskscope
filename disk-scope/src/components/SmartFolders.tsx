// Copyright (c) 2026 Asky Zheng. All rights reserved.
// Licensed under the MIT License (see LICENSE).

import { useState } from 'react'
import type { SearchCriteria } from '../search'
import { EMPTY_CRITERIA, hasCriteria } from '../search'
import { useI18n } from '../i18n'

const KEY = 'diskscope.smartFolders'

export interface SmartFolder {
  id: string
  name: string
  criteria: SearchCriteria
}

export function loadSmartFolders(): SmartFolder[] {
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return []
    const v = JSON.parse(raw)
    if (!Array.isArray(v)) return []
    return v.filter((x): x is SmartFolder =>
      !!x && typeof x === 'object' && typeof x.id === 'string' &&
      typeof x.name === 'string' && !!x.criteria && typeof x.criteria === 'object')
      .map((x) => ({ ...x, criteria: { ...EMPTY_CRITERIA, ...x.criteria } }))
  } catch { return [] }
}

export function saveSmartFolders(list: SmartFolder[]) {
  try { localStorage.setItem(KEY, JSON.stringify(list)) } catch { /* ignore */ }
}

interface Props {
  current: SearchCriteria
  folders: SmartFolder[]
  onApply: (c: SearchCriteria) => void
  onSave: (name: string) => void
  onDelete: (id: string) => void
}

export default function SmartFolders({ current, folders, onApply, onSave, onDelete }: Props) {
  const { t } = useI18n()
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
          <button className="smart-main" onClick={() => onApply(f.criteria)} title={t('smart.apply')}>
            <span className="smart-dot">★</span>{f.name}
          </button>
          <button className="smart-del" onClick={() => onDelete(f.id)} title={t('smart.delete')}>×</button>
        </div>
      ))}
      {naming ? (
        <div className="smart-naming">
          <input autoFocus value={name} onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') doSave(); if (e.key === 'Escape') setNaming(false) }}
            placeholder={t('smart.name')} />
          <button className="btn-icon" onClick={doSave} title={t('smart.save')}>✓</button>
        </div>
      ) : (
        <button className="smart-add" onClick={() => setNaming(true)} disabled={!hasCriteria(current)}
          title={hasCriteria(current) ? t('smart.saveHint') : t('smart.needCriteria')}>{t('smart.saveCurrent')}</button>
      )}
    </>
  )
}
