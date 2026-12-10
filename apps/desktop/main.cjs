'use strict';

const { app, BrowserWindow, Tray, Menu, nativeImage, globalShortcut, ipcMain, powerSaveBlocker, session, shell } = require('electron');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const log = require('./logger.cjs');

const APP_NAME = 'SohBat';
const DISPLAY_VERSION = '0.1';
const PTT_ACCELERATOR = 'Control+Shift+Space';
const PTT_EVENT = 'sohbat:push-to-talk';

app.setName(APP_NAME);

log.init(app.getPath('userData'));
log.info('app.start', { version: DISPLAY_VERSION, platform: process.platform, packaged: app.isPackaged });

process.on('uncaughtException', (err) => {
  log.error('main.uncaughtException', err);
});
process.on('unhandledRejection', (reason) => {
  log.error('main.unhandledRejection', reason instanceof Error ? reason : { reason: String(reason) });
});
app.on('child-process-gone', (_event, details) => {
  log.error('app.childProcessGone', details);
});

// Keep the renderer (and therefore the LiveKit voice connection) fully alive
// while the window is hidden in the tray.
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');

let mainWindow = null;
let tray = null;
let appIconVariant = 'light';

function appIconPath(variant = appIconVariant) {
  return path.join(__dirname, 'assets', variant === 'dark' ? 'icon-dark.png' : 'icon.png');
}

function loadAppIconVariant() {
  try {
    const saved = JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), 'app-icon.json'), 'utf8'));
    if (saved.variant === 'dark' || saved.variant === 'light') appIconVariant = saved.variant;
  } catch {
    appIconVariant = 'light';
  }
  return appIconVariant;
}

function applyAppIcon(variant) {
  appIconVariant = variant === 'dark' ? 'dark' : 'light';
  try {
    fs.writeFileSync(
      path.join(app.getPath('userData'), 'app-icon.json'),
      JSON.stringify({ variant: appIconVariant }),
    );
  } catch (err) {
    log.warn('appIcon.persistFailed', { error: String(err) });
  }
  const image = nativeImage.createFromPath(appIconPath());
  if (!image.isEmpty()) {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.setIcon(image);
    if (tray && !tray.isDestroyed()) tray.setImage(image.resize({ width: 32, height: 32 }));
  }
  return appIconVariant;
}
let isQuitting = false;
let staticServer = null;
let appUrl = null;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
};

function webDistDir() {
  if (app.isPackaged) return path.join(process.resourcesPath, 'web-dist');
  return path.join(__dirname, '..', 'web', 'dist');
}

// The web build uses absolute asset paths and the API only accepts localhost
// origins, so serve the bundled build from 127.0.0.1 on an ephemeral port.
// 127.0.0.1 is a secure context, so microphone access works.
function startStaticServer() {
  const root = webDistDir();
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      try {
        const url = new URL(req.url, 'http://127.0.0.1');
        let filePath = path.join(root, decodeURIComponent(url.pathname));
        if (!filePath.startsWith(root)) {
          res.writeHead(403).end();
          return;
        }
        if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
          filePath = path.join(root, 'index.html'); // SPA fallback
        }
        const type = MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
        res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-cache' });
        fs.createReadStream(filePath).pipe(res);
      } catch (err) {
        log.error('staticServer.requestFailed', err);
        res.writeHead(500).end();
      }
    });
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      staticServer = server;
      resolve(`http://127.0.0.1:${server.address().port}/`);
    });
  });
}

function showWindow() {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 380,
    minHeight: 560,
    show: false,
    backgroundColor: '#171310',
    title: `SohBat ${DISPLAY_VERSION}`,
    icon: appIconPath(),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // Critical: never throttle timers/audio when hidden in the tray.
      backgroundThrottling: false,
    },
  });

  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.loadURL(appUrl);

  // Closing or minimizing hides to the tray; the renderer and its voice
  // connection keep running. Only tray Quit (or OS quit) actually exits.
  mainWindow.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault();
      mainWindow.hide();
    }
  });
  mainWindow.on('minimize', () => {
    mainWindow.hide();
  });
  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    log.error('renderer.gone', details);
  });
  mainWindow.on('unresponsive', () => log.warn('window.unresponsive'));
  mainWindow.on('responsive', () => log.info('window.responsive'));

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
}

function createTray() {
  const iconPath = appIconPath();
  let image = nativeImage.createFromPath(iconPath);
  if (!image.isEmpty()) image = image.resize({ width: 32, height: 32 });
  tray = new Tray(image);
  tray.setToolTip(`صحبت | SohBat ${DISPLAY_VERSION}`);
  const menu = Menu.buildFromTemplate([
    { label: 'نمایش صحبت', click: showWindow },
    {
      label: 'باز کردن پوشه لاگ‌ها',
      click: () => {
        if (log.logDir) shell.openPath(log.logDir);
      },
    },
    { type: 'separator' },
    {
      label: 'خروج',
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);
  tray.setContextMenu(menu);
  tray.on('click', () => {
    if (mainWindow && mainWindow.isVisible()) mainWindow.hide();
    else showWindow();
  });
  tray.on('double-click', showWindow);
}

function registerPushToTalk() {
  try {
    const ok = globalShortcut.register(PTT_ACCELERATOR, () => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        // Renderer listens via window.sohbatDesktop.onPushToTalk(cb),
        // which also re-dispatches a DOM CustomEvent named PTT_EVENT.
        mainWindow.webContents.send(PTT_EVENT);
      }
    });
    if (!ok) log.warn('shortcut.unavailable', { accelerator: PTT_ACCELERATOR });
  } catch (err) {
    log.error('shortcut.registrationFailed', err);
  }
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', showWindow);

  app.whenReady().then(async () => {
    loadAppIconVariant();
    ipcMain.handle('sohbat:set-app-icon', (_event, variant) => applyAppIcon(variant));
    let callBlockerId = null;
    ipcMain.handle('sohbat:set-call-active', (_event, active) => {
      // Keep the app (and its WebRTC call) from being suspended while the
      // window sits in the tray during a voice call.
      if (active && callBlockerId === null) {
        callBlockerId = powerSaveBlocker.start('prevent-app-suspension');
      } else if (!active && callBlockerId !== null) {
        if (powerSaveBlocker.isStarted(callBlockerId)) powerSaveBlocker.stop(callBlockerId);
        callBlockerId = null;
      }
      return Boolean(active);
    });
    ipcMain.handle('sohbat:open-mic-settings', async () => {
      const url =
        process.platform === 'win32'
          ? 'ms-settings:privacy-microphone'
          : process.platform === 'darwin'
            ? 'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone'
            : null;
      if (!url) return false;
      await shell.openExternal(url);
      return true;
    });
    // Allow microphone (media) only for our own local origin.
    session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => {
      const url = webContents.getURL();
      callback(permission === 'media' && url.startsWith('http://127.0.0.1:'));
    });
    session.defaultSession.setPermissionCheckHandler((webContents, permission, requestingOrigin) => {
      return permission === 'media' && requestingOrigin.startsWith('http://127.0.0.1:');
    });

    appUrl = await startStaticServer();
    log.info('staticServer.listening', { url: appUrl });
    createWindow();
    try {
      createTray();
    } catch (err) {
      log.error('tray.createFailed', err);
    }
    registerPushToTalk();
  });

  // Tray app: no window visible does not mean quit.
  app.on('window-all-closed', () => {});

  app.on('before-quit', () => {
    isQuitting = true;
    globalShortcut.unregisterAll();
    if (staticServer) staticServer.close();
  });
}
