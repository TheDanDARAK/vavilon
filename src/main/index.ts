import { app, BrowserWindow, ipcMain, net, protocol, shell } from 'electron'
import { join, extname, isAbsolute } from 'path'
import { existsSync } from 'fs'
import { cpSync } from 'fs'
import { pathToFileURL } from 'url'
import { registerLibraryIpc, ensureDailyBackup } from './library'
import { registerMetadataIpc } from './metadata'
import { registerRunnerIpc } from './runner'
import { registerProfileIpc } from './profile'
import {
  startAchievementWatcher,
  stopAchievementWatcher,
  registerAchievementsIpc
} from './achievements/watcher'
import { registerGbeSetupIpc } from './achievements/gbeSetup'
import { registerSavesIpc, registerGeneralIpc } from './saves/saveIpc'
import { registerStoreIpc } from './store'
import { registerTorrentsIpc } from './torrents'
import { registerUpdatesIpc } from './updates'
import { registerCoversIpc } from './covers'
import { registerAutoUpdateIpc, startUpdater, stopUpdater } from './autoUpdate'
import { applyAutostart } from './saves/saveSettings'
import { createTray, shouldHideToTray, markQuitting } from './tray'

// Must be registered before app ready: serves local files (covers, icons) to the renderer
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'media',
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true }
  }
])

let mainWindow: BrowserWindow | null = null

/**
 * Big Picture / gamepad mode. Enabled with `--bigpicture` so it can be added as
 * a separate application in Sunshine (remote play): the launcher starts
 * fullscreen and is driven entirely by a gamepad.
 * Mutable: leaving the mode must also affect a window that is recreated later.
 */
let bigPicture = process.argv.includes('--bigpicture') || process.argv.includes('--big-picture')

/**
 * App data lives in %APPDATA%\vavilon. One-time migration from the old
 * dev-era folder (%APPDATA%\my-launcher) so nothing from the library is lost.
 */
function setupUserData(): void {
  const appData = app.getPath('appData')
  const newDir = join(appData, 'vavilon')
  const oldDir = join(appData, 'my-launcher')
  const hasNew = existsSync(join(newDir, 'library.json'))
  const hasOld = existsSync(join(oldDir, 'library.json'))
  if (!hasNew && hasOld) {
    cpSync(oldDir, newDir, { recursive: true })
  }
  app.setPath('userData', newDir)
}

function registerMediaProtocol(): void {
  protocol.handle('media', (request) => {
    const url = new URL(request.url)
    // media://local/<encodeURIComponent(absolute path)>
    const filePath = decodeURIComponent(url.pathname.replace(/^\/+/, ''))
    // Hardening: only image files may cross this bridge (covers live in userData,
    // achievement icons inside game folders — so a location whitelist would
    // break imported profiles; an extension whitelist blocks reading
    // documents, archives and executables even if the renderer is compromised).
    if (!isAbsolute(filePath) || !MEDIA_IMAGE_EXTENSIONS.has(extname(filePath).toLowerCase())) {
      return new Response('Forbidden', { status: 403 })
    }
    return net.fetch(pathToFileURL(filePath).toString())
  })
}

const MEDIA_IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.ico', '.bmp'])

function createWindow(hidden = false): void {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 940,
    minHeight: 640,
    backgroundColor: '#0f1115',
    autoHideMenuBar: true,
    title: 'Vavilon',
    // Big Picture takes the whole screen so Sunshine streams a console-like UI
    fullscreen: bigPicture,
    fullscreenable: true,
    // shown on ready-to-show unless the app was started by the login item
    show: !hidden || bigPicture,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      // the preload only uses ipcRenderer + contextBridge, so the sandbox
      // costs nothing and keeps the renderer out of Node
      sandbox: true
    }
  })

  if (hidden) {
    // never leave a blank hidden window if loading fails
    mainWindow.webContents.once('did-fail-load', () => mainWindow?.show())
  }

  mainWindow.on('closed', () => {
    mainWindow = null
  })

  // Close-to-tray: closing the window keeps the launcher (and watchdog) alive
  mainWindow.on('close', (event) => {
    if (shouldHideToTray()) {
      event.preventDefault()
      mainWindow?.hide()
    }
  })

  // Open external links in the default browser, not inside the app.
  // Only http(s) is allowed: a description link must never hand arbitrary
  // protocols (file:, steam:, custom handlers) to the OS.
  mainWindow.webContents.setWindowOpenHandler((details) => {
    if (/^https?:\/\//i.test(details.url)) void shell.openExternal(details.url)
    return { action: 'deny' }
  })

  // Keep the app window on the app itself. Without this a link inside a store
  // description would navigate the window to a remote page — and that page
  // would still receive the preload bridge (window.api).
  mainWindow.webContents.on('will-navigate', (event, url) => {
    const current = mainWindow?.webContents.getURL()
    if (url === current) return
    event.preventDefault()
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
  })

  if (process.env.ELECTRON_RENDERER_URL) {
    const url = new URL(process.env.ELECTRON_RENDERER_URL)
    if (bigPicture) url.searchParams.set('bigpicture', '1')
    void mainWindow.loadURL(url.toString())
  } else {
    void mainWindow.loadFile(
      join(__dirname, '../renderer/index.html'),
      bigPicture ? { query: { bigpicture: '1' } } : undefined
    )
  }
}

// Single instance: a second copy would race the first on the same library.json
// (the achievement watcher rewrites it every few seconds).
if (app.requestSingleInstanceLock()) {
  // A second launch was attempted — bring the existing window up instead.
  app.on('second-instance', () => {
    const win = mainWindow ?? BrowserWindow.getAllWindows()[0]
    if (win) {
      if (win.isMinimized()) win.restore()
      win.show()
      win.focus()
    } else {
      createWindow()
    }
  })

  app.whenReady().then(() => {
    setupUserData()
    ensureDailyBackup()
    registerMediaProtocol()
    registerLibraryIpc(ipcMain)
    registerMetadataIpc(ipcMain)
    registerRunnerIpc(ipcMain, () => mainWindow)
    registerProfileIpc(ipcMain)
    registerAchievementsIpc()
    registerGbeSetupIpc()
    registerSavesIpc(() => mainWindow)
    registerGeneralIpc()
    registerStoreIpc(ipcMain)
    registerTorrentsIpc(ipcMain)
    registerUpdatesIpc()
    registerCoversIpc()
    registerAutoUpdateIpc()

    ipcMain.handle('app:openDataDir', async () => {
      await shell.openPath(app.getPath('userData'))
      return true
    })

    /** Leaves Big Picture mode: drop fullscreen and reload the normal UI. */
    ipcMain.handle('bigpicture:exit', () => {
      const win = mainWindow
      if (!win) return false
      bigPicture = false
      win.setFullScreen(false)
      if (process.env.ELECTRON_RENDERER_URL) {
        const url = new URL(process.env.ELECTRON_RENDERER_URL)
        void win.loadURL(url.toString())
      } else {
        void win.loadFile(join(__dirname, '../renderer/index.html'))
      }
      return true
    })

    createWindow(process.argv.includes('--hidden'))
    createTray()
    applyAutostart()
    startAchievementWatcher()
    startUpdater()

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
  })
} else {
  app.quit()
}

app.on('before-quit', () => {
  markQuitting()
  stopAchievementWatcher()
  stopUpdater()
})

app.on('window-all-closed', () => {
  // with close-to-tray the window is hidden rather than destroyed, so this
  // only fires on a real close — quitting is correct in every case
  app.quit()
})
