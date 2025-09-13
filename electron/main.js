// Electron main process integrating existing server logic via IPC (ESM)
// Loads the React app (Vite dev server in dev) and exposes repo functions over IPC.

import { app, BrowserWindow, ipcMain } from 'electron';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Suppress noisy Chromium DevTools console spam (e.g., 'Autofill.enable' and devtools fetch errors)
// Enable by default; set SUPPRESS_DEVTOOLS_NOISE=0 to disable suppression.
if (process.env.SUPPRESS_DEVTOOLS_NOISE !== '0') {
  try {
    // 0=INFO,1=WARNING,2=ERROR,3=FATAL — set to FATAL to hide most DevTools chatter
    app.commandLine.appendSwitch('log-level', '3');
    // Also disable Autofill server communication to reduce related protocol noise
    app.commandLine.appendSwitch('disable-features', 'AutofillServerCommunication');
  } catch {}
}

// Use the existing server modules via dynamic import
async function importServerModules() {
  const base = path.join(__dirname, '..', 'server', 'src');
  const toUrl = (p) => pathToFileURL(p).href;
  const mod = await import(toUrl(path.join(base, 'repo.js')));
  const cfg = await import(toUrl(path.join(base, 'config.js')));
  const ing = await import(toUrl(path.join(base, 'ingest.js')));
  return { repo: mod, config: cfg.config, ingest: ing };
}

let mainWindow;

async function createWindow() {
  // In packaged app, default to userData paths; in dev, use repo defaults or server/.env
  try {
    if (app.isPackaged) {
      const userData = app.getPath('userData');
      if (!process.env.PH_CONFIG_DIR) process.env.PH_CONFIG_DIR = userData;
      if (!process.env.HISTORY_DIR) process.env.HISTORY_DIR = path.join(userData, 'poker-hands-history');
    }
  } catch {}

  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    webPreferences: { 
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
    show: false,
  });

  mainWindow.once('ready-to-show', () => mainWindow.show());

  // Ensure server/.env is loaded by server/src/config.js (dotenv loads from CWD)
  try { process.chdir(path.join(__dirname, '..', 'server')); } catch {}

  // Wire backend modules BEFORE loading the renderer to avoid IPC race
  const { repo, ingest } = await importServerModules();

  // IPC handlers mapping to existing repo functions
  ipcMain.handle('ph:getTournamentFiles', async () => {
    try {
      return await repo.getTournamentsByFiles();
    } catch (e) {
      console.error('[IPC ph:getTournamentFiles] failed:', e);
      return [];
    }
  });

  ipcMain.handle('ph:getPlayerStats', async (_evt, args) => {
    return await repo.getPlayerStats({
      tournamentId: args?.tournamentId ?? null,
      tournamentNumber: args?.tournamentNumber ?? null,
      currentTableOnly: !!args?.currentTableOnly,
      baseTournamentId: args?.baseTournamentId ?? null,
      buyinMin: args?.buyinMin ?? null,
      buyinMax: args?.buyinMax ?? null,
      threebetStreet: args?.street ?? 'PREFLOP',
    });
  });

  ipcMain.handle('ph:getThreebetPositions', async (_evt, args) => {
    return await repo.getThreeBetByPosition({
      playerId: Number(args?.playerId),
      tournamentId: Number(args?.tournamentId),
    });
  });


  ipcMain.handle('ph:getCurrentTable', async (_evt, args) => {
    return await repo.getCurrentTable(Number(args?.tournamentId));
  });

  ipcMain.handle('ph:getChipsSeries', async (_evt, args) => {
    return await repo.getPlayerChipsSeries({
      tournamentId: Number(args?.tournamentId),
      playerId: Number(args?.playerId),
    });
  });

  // Start watcher and forward live events to renderer as IPC
  await ingest.startWatcher({
    emit: (event, payload) => {
      if (event === 'hand:new') {
        mainWindow?.webContents?.send('hand:new', payload);
      }
    }
  });

  // Now load the renderer URL (handlers are ready)
  const devUrl = process.env.VITE_DEV_SERVER_URL || 'http://localhost:5173';
  const isDev = !!process.env.ELECTRON_DEV;
  if (isDev) {
    await mainWindow.loadURL(devUrl);
  } else {
    await mainWindow.loadFile(path.join(__dirname, '..', 'web', 'dist', 'index.html'));
  }
}

app.whenReady().then(createWindow);

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});
