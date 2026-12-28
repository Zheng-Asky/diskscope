// Copyright (c) 2026 Asky Zheng. All rights reserved.
// Licensed under the MIT License (see LICENSE).

import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'

// The local API token is exchanged through a user-local file, never via /api/health.
// Vite injects it into the dev bundle; the local scan server reads the same file.
const TOKEN_FILE = fileURLToPath(new URL('./node_modules/.cache/diskscope-local-token', import.meta.url))

function loadOrCreateToken(): string {
  if (process.env.DISKSCOPE_TOKEN) return process.env.DISKSCOPE_TOKEN
  try {
    const existing = fs.readFileSync(TOKEN_FILE, 'utf8').trim()
    if (/^[a-f0-9]{32,}$/.test(existing)) return existing
  } catch (_) { /* not created yet */ }
  const token = crypto.randomBytes(24).toString('hex')
  try {
    fs.mkdirSync(path.dirname(TOKEN_FILE), { recursive: true })
    fs.writeFileSync(TOKEN_FILE, token, { mode: 0o600 })
  } catch (_) { /* server will generate one */ }
  return token
}

export default defineConfig(({ command }) => ({
  plugins: [react()],
  define: {
    __DISKSCOPE_LOCAL_TOKEN__: JSON.stringify(command === 'serve' ? loadOrCreateToken() : ''),
  },
  base: './',
  server: {
    host: '127.0.0.1',
    port: 5173,
    proxy: {
      '/api': 'http://127.0.0.1:5188',
    },
  },
}))
