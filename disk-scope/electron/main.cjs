// Copyright (c) 2026 Asky Zheng. All rights reserved.
// Licensed under the MIT License (see LICENSE).

// Electron prototype shell: embeds the scan service + loads the Vite frontend
// When switching to Tauri, src/ needs no changes — only this shell and the scan engine are replaced.
const { app, BrowserWindow, session, shell } = require('electron')
const path = require('node:path')

const CSP = "default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval'; " +
  "style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; " +
  "connect-src 'self' http://127.0.0.1:* ws://127.0.0.1:*; " +
  "object-src 'none'; base-uri 'self'"

let server = null

function startServer() {
  try {
    const { server: s } = require('../server/scan-server.cjs')
    server = s
  } catch (e) {
    console.error('[diskscope] Failed to start scan service:', e.message)
  }
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1100,
    minHeight: 700,
    title: 'DiskScope · Disk Space Analyzer',
    backgroundColor: '#14171c',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
    },
  })

  const devUrl = process.env.DISKSCOPE_URL || 'http://127.0.0.1:5173'
  win.loadURL(devUrl)

  // Restrict in-window navigation to the exact local origin (prefix checks can be bypassed)
  let allowedOrigin = ''
  try { allowedOrigin = new URL(devUrl).origin } catch (_) { /* fall through: deny all */ }
  win.webContents.on('will-navigate', (e, url) => {
    let origin = ''
    try { origin = new URL(url).origin } catch (_) { /* malformed URL */ }
    if (!allowedOrigin || origin !== allowedOrigin) e.preventDefault()
  })

  win.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const u = new URL(url)
      if ((u.protocol === 'https:' || u.protocol === 'http:') && u.hostname) {
        shell.openExternal(u.toString())
      }
    } catch { /* reject malformed URLs */ }
    return { action: 'deny' }
  })
}

app.whenReady().then(() => {
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    callback({ responseHeaders: { ...details.responseHeaders, 'Content-Security-Policy': [CSP] } })
  })
  startServer()
  createWindow()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (server) server.close()
  if (process.platform !== 'darwin') app.quit()
})
