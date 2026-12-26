// Copyright (c) 2026 Asky Zheng. All rights reserved.
// Licensed under the MIT License (see LICENSE).

// Electron 原型壳：内嵌扫描服务 + 加载 Vite 前端
// 后续替换 Tauri 时，前端 src/ 无需改动，只换这一层与扫描引擎。
const { app, BrowserWindow, shell } = require('electron')
const path = require('node:path')

let server = null

function startServer() {
  try {
    const { server: s } = require('../server/scan-server.cjs')
    server = s
  } catch (e) {
    console.error('[diskscope] 扫描服务启动失败:', e.message)
  }
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1100,
    minHeight: 700,
    title: 'DiskScope · 磁盘空间分析',
    backgroundColor: '#14171c',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
    },
  })

  const devUrl = process.env.DISKSCOPE_URL || 'http://127.0.0.1:5173'
  win.loadURL(devUrl)

  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url)
    return { action: 'deny' }
  })
}

app.whenReady().then(() => {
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
