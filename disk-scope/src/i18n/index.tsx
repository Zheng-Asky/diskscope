// Copyright (c) 2026 Asky Zheng. All rights reserved.
// Licensed under the MIT License (see LICENSE).

import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { zhCN, type MessageKey, type Messages } from './zh-CN'
import en from './en'
import zhTW from './zh-TW'
import ja from './ja'
import ko from './ko'
import de from './de'
import fr from './fr'
import es from './es'
import ptBR from './pt-BR'
import ru from './ru'

export type Locale = 'zh-CN' | 'zh-TW' | 'en' | 'ja' | 'ko' | 'de' | 'fr' | 'es' | 'pt-BR' | 'ru'
export type { MessageKey }

export const LOCALES: { code: Locale; name: string; native: string }[] = [
  { code: 'zh-CN', name: 'Chinese (Simplified)', native: '简体中文' },
  { code: 'zh-TW', name: 'Chinese (Traditional)', native: '繁體中文' },
  { code: 'en', name: 'English', native: 'English' },
  { code: 'ja', name: 'Japanese', native: '日本語' },
  { code: 'ko', name: 'Korean', native: '한국어' },
  { code: 'de', name: 'German', native: 'Deutsch' },
  { code: 'fr', name: 'French', native: 'Français' },
  { code: 'es', name: 'Spanish', native: 'Español' },
  { code: 'pt-BR', name: 'Portuguese (Brazil)', native: 'Português (BR)' },
  { code: 'ru', name: 'Russian', native: 'Русский' },
]

const DICTIONARIES: Record<Locale, Messages> = {
  'zh-CN': zhCN,
  'zh-TW': zhTW,
  en,
  ja,
  ko,
  de,
  fr,
  es,
  'pt-BR': ptBR,
  ru,
}

const STORAGE_KEY = 'diskscope.locale'

export function detectLocale(): Locale {
  try {
    const saved = localStorage.getItem(STORAGE_KEY) as Locale | null
    if (saved && saved in DICTIONARIES) return saved
  } catch { /* ignore when storage is unavailable */ }
  const nav = (typeof navigator !== 'undefined' ? navigator.language : '') || ''
  const lower = nav.toLowerCase()
  if (lower.startsWith('zh')) {
    if (/tw|hk|mo|hant/.test(lower)) return 'zh-TW'
    return 'zh-CN'
  }
  const exact = LOCALES.find((l) => l.code.toLowerCase() === lower)
  if (exact) return exact.code
  const prefix = LOCALES.find((l) => l.code.split('-')[0].toLowerCase() === lower.split('-')[0])
  return prefix ? prefix.code : 'en'
}

let activeLocale: Locale = detectLocale()
let activeDict: Messages = DICTIONARIES[activeLocale]

function applyLocale(locale: Locale) {
  activeLocale = locale
  activeDict = DICTIONARIES[locale]
  try { localStorage.setItem(STORAGE_KEY, locale) } catch { /* ignore */ }
  if (typeof document !== 'undefined') document.documentElement.lang = locale
}
applyLocale(activeLocale)

/** Also callable from non-React modules (e.g. report generation, governance rules) */
export function t(key: MessageKey, vars?: Record<string, string | number>): string {
  let s = activeDict[key] ?? zhCN[key] ?? key
  if (vars) {
    for (const [k, v] of Object.entries(vars)) s = s.split(`{${k}}`).join(String(v))
  }
  return s
}

export function getLocale(): Locale { return activeLocale }

export function formatDate(ts: number): string {
  if (!ts) return '—'
  return new Date(ts).toLocaleString(activeLocale, {
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit',
  })
}

interface I18nValue {
  locale: Locale
  setLocale: (l: Locale) => void
  t: typeof t
  formatDate: typeof formatDate
}

const I18nContext = createContext<I18nValue>({
  locale: activeLocale, setLocale: applyLocale, t, formatDate,
})

export function I18nProvider({ children }: { children: ReactNode }) {
  const [locale, setLocaleState] = useState<Locale>(() => activeLocale)

  const setLocale = (l: Locale) => {
    applyLocale(l)
    setLocaleState(l)
  }

  useEffect(() => {
    if (typeof document !== 'undefined') document.documentElement.lang = locale
  }, [locale])

  const value = useMemo<I18nValue>(() => ({ locale, setLocale, t, formatDate }), [locale])
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>
}

export function useI18n(): I18nValue { return useContext(I18nContext) }
