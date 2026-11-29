import { ipcMain, BrowserWindow } from 'electron'
import { spawn, ChildProcess } from 'child_process'
import { dirname } from 'path'
import { Game, getGames, updateGame } from './library'
import { buildWrapCommand } from './saves/ludusavi'

const running = new Map<string, { startedAt: number; child: ChildProcess; wrapped: boolean }>()
/** Games whose launch is still resolving (ludusavi lookup); prevents double-spawn */
const launching = new Set<string>()

function isStillRunning(child: ChildProcess): boolean {
  return child.exitCode === null && !child.killed
}

/** Tells every window that a game started or stopped, so cards update live. */
function broadcastRunning(id: string, value: boolean): void {
  for (const win of BrowserWindow.getAllWindows()) {
    win.webContents.send('games:running', id, value)
  }
}

/**
 * Kills a game together with everything it spawned. `child.kill()` alone only
 * terminates the wrapper/launcher exe, while the actual game keeps running.
 */
function killProcessTree(child: ChildProcess): void {
  if (process.platform === 'win32' && child.pid) {
    const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
      stdio: 'ignore',
      windowsHide: true
    })
    killer.on('error', () => child.kill())
    return
  }
  child.kill()
}

/**
 * Launches a game and tracks the session.
 * When cloud saves are enabled and ludusavi knows the game, the game is started
 * through `ludusavi wrap`: restore happens before launch, backup right after exit.
 * On process exit: playtime += session duration, lastPlayedAt updated,
 * and the renderer is notified so it can refresh.
 */
async function launchGame(id: string, getWindow: () => BrowserWindow | null): Promise<boolean> {
  if (running.has(id)) return true
  // a second click / gamepad press while the first launch is still resolving
  // (the ludusavi lookup can take seconds) must not spawn the game twice;
  // report success — the first launch owns the window/tracking
  if (launching.has(id)) return true
  launching.add(id)
  try {
    return await startGameProcess(id, getWindow)
  } finally {
    launching.delete(id)
  }
}

/** Actual launch; `launchGame` guards against concurrent starts. */
async function startGameProcess(
  id: string,
  getWindow: () => BrowserWindow | null
): Promise<boolean> {
  const game = getGames().find((g) => g.id === id)
  if (!game) return false

  // Try the ludusavi wrap launch (restore -> game -> backup)
  let target: { exe: string; args: string[] } = { exe: game.exePath, args: game.args ?? [] }
  let wrapped = false
  try {
    const wrap = await buildWrapCommand(id)
    if (wrap) {
      target = wrap
      wrapped = true
      getWindow()?.webContents.send('saves:status', {
        stage: 'launch',
        gameName: game.name,
        ok: true,
        message: 'восстановление сохранений перед запуском…'
      })
    }
  } catch {
    // fall back to a plain launch
  }

  const reportFailure = (message: string): void => {
    getWindow()?.webContents.send('saves:status', {
      stage: 'launch',
      gameName: game.name,
      ok: false,
      message
    })
  }

  const startedAt = Date.now()
  let child: ChildProcess
  try {
    child = spawn(target.exe, target.args, {
      // an empty workDir means "run from the game folder", not from the launcher
      cwd: game.workDir || dirname(game.exePath),
      detached: true,
      stdio: 'ignore'
    })
  } catch (e) {
    reportFailure(`не удалось запустить игру: ${e instanceof Error ? e.message : String(e)}`)
    return false
  }

  // spawn() reports a missing exe / access error asynchronously. Wait for the
  // OS to confirm the process before claiming success — otherwise the window
  // was minimized and the card looked "running" for a game that never started.
  const started = await new Promise<boolean>((resolve) => {
    function cleanup(): void {
      child.off('spawn', onSpawn)
      child.off('error', onError)
    }
    function onSpawn(): void {
      cleanup()
      resolve(true)
    }
    function onError(err: Error): void {
      cleanup()
      reportFailure(`не удалось запустить игру: ${err.message}`)
      resolve(false)
    }
    child.once('spawn', onSpawn)
    child.once('error', onError)
  })
  if (!started) return false

  child.unref()
  running.set(id, { startedAt, child, wrapped })
  broadcastRunning(id, true)

  // Some games spawn the real game and the launcher exe exits immediately.
  // We detect a quick exit and still record a minimal session.
  child.on('exit', () => {
    const entry = running.get(id)
    if (!entry || entry.child !== child) return
    running.delete(id)
    broadcastRunning(id, false)
    const playedSeconds = Math.max(1, Math.round((Date.now() - startedAt) / 1000))
    const current = getGames().find((g) => g.id === id)
    if (current) {
      updateGame(id, {
        playtimeSeconds: (current.playtimeSeconds ?? 0) + playedSeconds,
        lastPlayedAt: startedAt
      })
    }
    const win = getWindow()
    if (entry.wrapped) {
      // ludusavi wrap performs the post-exit backup before it terminates
      win?.webContents.send('saves:status', {
        stage: 'launch',
        gameName: game.name,
        ok: true,
        message: 'сохранения скопированы после выхода'
      })
    }
    win?.webContents.send('games:changed')
  })

  // rare post-start error: keep the tracking map consistent
  child.on('error', (err) => {
    const entry = running.get(id)
    if (!entry || entry.child !== child) return
    running.delete(id)
    broadcastRunning(id, false)
    reportFailure(`игра завершилась с ошибкой: ${err.message}`)
  })

  return true
}

export function registerRunnerIpc(ipc: typeof ipcMain, getWindow: () => BrowserWindow | null): void {
  ipc.handle('games:launch', async (event, id: string) => {
    const started = await launchGame(id, getWindow)
    if (started) {
      const win = BrowserWindow.fromWebContents(event.sender)
      // Minimize so the game takes over the screen — but NOT in Big Picture:
      // there the fullscreen launcher is what the user is streaming.
      if (win && !win.isFullScreen()) win.minimize()
    }
    return started
  })

  ipc.handle('games:isRunning', (_event, id: string) => {
    const entry = running.get(id)
    return entry ? isStillRunning(entry.child) : false
  })

  ipc.handle('games:stop', (_event, id: string) => {
    const entry = running.get(id)
    if (!entry || !isStillRunning(entry.child)) return false
    killProcessTree(entry.child)
    return true
  })
}
