import { app, BrowserWindow, ipcMain, protocol, screen, session } from 'electron';
import path from 'path';
import fs from 'fs';

// Register privileged offline app:// scheme before app.whenReady()
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'app',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
    },
  },
]);

// 1. Portable data directory handling
const portableDir = process.env.PORTABLE_EXECUTABLE_DIR || (
  fs.existsSync(path.join(path.dirname(process.execPath), 'AontasData')) ? path.dirname(process.execPath) : null
);

if (portableDir) {
  const customUserData = path.join(portableDir, 'AontasData');
  if (!fs.existsSync(customUserData)) {
    try {
      fs.mkdirSync(customUserData, { recursive: true });
    } catch {
      // ignore
    }
  }
  app.setPath('userData', customUserData);
}

// 2. Command-line file handling
let initialFilePath: string | null = null;

function extractPdfPath(args: string[]): string | null {
  for (const arg of args) {
    if (arg && typeof arg === 'string') {
      const clean = arg.replace(/^"|"$/g, '');
      if (clean.toLowerCase().endsWith('.pdf') && fs.existsSync(clean)) {
        return clean;
      }
    }
  }
  return null;
}

initialFilePath = extractPdfPath(process.argv);

// 3. Single Instance Lock
const gotTheLock = app.requestSingleInstanceLock();

let mainWindow: BrowserWindow | null = null;

if (!gotTheLock) {
  app.quit();
} else {
  app.on('second-instance', (_event, commandLine) => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();

      const newFile = extractPdfPath(commandLine);
      if (newFile && fs.existsSync(newFile)) {
        try {
          const stats = fs.statSync(newFile);
          const fileName = path.basename(newFile);
          const buffer = fs.readFileSync(newFile);
          mainWindow.webContents.send('file-opened', {
            available: true,
            filePath: newFile,
            fileName,
            size: stats.size,
            base64: buffer.toString('base64'),
          });
        } catch (err) {
          console.error('Errore invio file alla seconda istanza:', err);
        }
      }
    }
  });

  app.whenReady().then(() => {
    const distDir = resolveDistDir();

    // Serve local dist/ via app://local/ without any HTTP server or network
    protocol.handle('app', async (request) => {
      try {
        const reqUrl = new URL(request.url);
        let relPath = decodeURIComponent(reqUrl.pathname);
        if (!relPath || relPath === '/') relPath = '/index.html';
        const resolved = path.resolve(distDir, '.' + relPath);
        if (!resolved.startsWith(distDir) || !fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) {
          const fallback = path.join(distDir, 'index.html');
          const data = await fs.promises.readFile(fallback);
          return new Response(data, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
        }
        const data = await fs.promises.readFile(resolved);
        return new Response(data, { headers: { 'Content-Type': getMimeType(resolved) } });
      } catch {
        return new Response('Not Found', { status: 404 });
      }
    });

    // Block all outbound network requests at session level (100% offline privacy)
    session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
      const url = details.url || '';
      const isAllowed =
        url.startsWith('app://') ||
        url.startsWith('data:') ||
        url.startsWith('blob:') ||
        url.startsWith('devtools://');
      callback({ cancel: !isAllowed });
    });

    createWindow();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createWindow();
      }
    });
  });
}

function getMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  const map: Record<string, string> = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.mjs': 'application/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.webmanifest': 'application/manifest+json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.ico': 'image/x-icon',
    '.wasm': 'application/wasm',
    '.bcmap': 'application/octet-stream',
    '.pfb': 'application/octet-stream',
    '.ttf': 'font/ttf',
    '.icc': 'application/vnd.iccprofile',
    '.gz': 'application/octet-stream',
  };
  return map[ext] || 'application/octet-stream';
}

function getAppIcon(): string {
  const candidates = [
    path.join(__dirname, '..', 'public', 'icon.ico'),
    path.join(process.resourcesPath, 'icon.ico'),
    path.join(app.getAppPath(), 'public', 'icon.ico'),
    path.join(__dirname, 'icon.ico'),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return '';
}

function resolveDistDir(): string {
  const possiblePaths = [
    path.join(app.getAppPath(), '..', 'app.asar.unpacked', 'dist'),
    path.join(process.resourcesPath, 'app.asar.unpacked', 'dist'),
    path.join(__dirname, '..', 'dist'),
    path.join(app.getAppPath(), 'dist'),
    path.join(process.resourcesPath, 'dist'),
  ];
  return possiblePaths.find((p) => fs.existsSync(path.join(p, 'index.html'))) || path.join(__dirname, '..', 'dist');
}

function createWindow() {
  const iconPath = getAppIcon();
  const workArea = screen.getPrimaryDisplay().workAreaSize;
  const initialWidth = Math.min(1380, Math.max(820, workArea.width - 24));
  const initialHeight = Math.min(860, Math.max(520, workArea.height - 24));

  mainWindow = new BrowserWindow({
    width: initialWidth,
    height: initialHeight,
    minWidth: 800,
    minHeight: 480,
    title: 'AontasPDF',
    icon: iconPath || undefined,
    backgroundColor: '#0f1115',
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
      webSecurity: true,
      sandbox: true,
    },
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show();
  });

  // Deny all new windows and external navigation
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith('app://')) {
      event.preventDefault();
    }
  });

  mainWindow.loadURL('app://local/index.html');

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

// IPC Handlers
ipcMain.handle('get-initial-file', () => {
  if (initialFilePath && fs.existsSync(initialFilePath)) {
    try {
      const stats = fs.statSync(initialFilePath);
      const fileName = path.basename(initialFilePath);
      const buffer = fs.readFileSync(initialFilePath);
      return {
        available: true,
        filePath: initialFilePath,
        fileName,
        size: stats.size,
        base64: buffer.toString('base64'),
      };
    } catch (e: any) {
      return { available: false, error: e.message };
    }
  }
  return { available: false };
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
