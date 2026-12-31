import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';

const rootDir = path.resolve(import.meta.dirname, '..');
const electronExe = path.join(rootDir, 'node_modules', 'electron', 'dist', 'electron.exe');
const tmpRunnerDir = path.join(rootDir, '.tmp-e2e-runner');
const outPdfPath = path.join(tmpRunnerDir, 'exported-ui.pdf');

fs.mkdirSync(tmpRunnerDir, { recursive: true });

const runnerMain = `
const { app, BrowserWindow, protocol, session } = require('electron');
const path = require('path');
const fs = require('fs');

const distDir = ${JSON.stringify(path.join(rootDir, 'dist'))};
const outPdfPath = ${JSON.stringify(outPdfPath)};

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'app',
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true },
  },
]);

function getMimeType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  const map = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.mjs': 'application/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.wasm': 'application/wasm',
    '.gz': 'application/octet-stream',
  };
  return map[ext] || 'application/octet-stream';
}

app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
    const url = details.url || '';
    const isAllowed =
      url.startsWith('app://') ||
      url.startsWith('data:') ||
      url.startsWith('blob:') ||
      url.startsWith('devtools://');
    callback({ cancel: !isAllowed });
  });

  protocol.handle('app', async (request) => {
    const reqUrl = new URL(request.url);
    let relPath = decodeURIComponent(reqUrl.pathname);
    if (!relPath || relPath === '/') relPath = '/index.html';
    const resolved = path.resolve(distDir, '.' + relPath);
    const data = await fs.promises.readFile(resolved);
    return new Response(data, { headers: { 'Content-Type': getMimeType(resolved) } });
  });

  // Worst case requested: 1280x720 window with Windows scaling 150% (zoomFactor 1.5 => ~853x480 CSS px)
  const win = new BrowserWindow({
    width: 1280,
    height: 720,
    useContentSize: true,
    show: false,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      webSecurity: true,
      zoomFactor: 1.5,
    },
  });

  session.defaultSession.on('will-download', (_event, item) => {
    item.setSavePath(outPdfPath);
    item.once('done', (_e, state) => {
      console.log('E2E_DOWNLOAD_STATE:' + state);
      app.exit(state === 'completed' ? 0 : 1);
    });
  });

  await win.loadURL('app://local/index.html');

  const script = \`(async () => {
    const sleep = (ms) => new Promise(r => setTimeout(r, ms));
    await sleep(400);

    // 00. New layout: sidebar entries, credits, no GB-limit claim, theme switch persisted
    const bodyText0 = document.body.innerText;
    for (const lbl of ['Unisci', 'Lettore', 'Scansiona', 'Anteprima', 'Strumenti', 'Crediti', 'VS2-byte & G.P']) {
      if (!bodyText0.includes(lbl)) throw new Error('Missing UI label: ' + lbl);
    }
    if (/Nessun limite|Senza limiti/i.test(bodyText0)) throw new Error('GB-limit claim still visible');
    const lightBtn = Array.from(document.querySelectorAll('button')).find(b => b.textContent && b.textContent.trim() === 'Chiaro');
    lightBtn.click();
    await sleep(150);
    if (document.documentElement.getAttribute('data-theme') !== 'light' || localStorage.getItem('aontas_theme') !== 'light') {
      throw new Error('Light theme not applied/persisted');
    }
    const darkBtn = Array.from(document.querySelectorAll('button')).find(b => b.textContent && b.textContent.trim() === 'Scuro');
    darkBtn.click();
    await sleep(150);
    if (document.documentElement.getAttribute('data-theme') !== 'dark') throw new Error('Dark theme not applied');
    const primaryBtn = Array.from(document.querySelectorAll('button')).find(b => b.textContent && b.textContent.includes('Converti & Unisci in PDF'));
    const r = primaryBtn.getBoundingClientRect();
    if (r.bottom > window.innerHeight || r.top < 0) throw new Error('Primary button not visible in viewport');
    // 0. Quick E2E check of new "Scansiona" section with mixed image + OCR offline
    const navButtons = Array.from(document.querySelectorAll('button'));
    const scanTabBtn = navButtons.find(b => b.textContent && b.textContent.trim() === 'Scansiona');
    if (!scanTabBtn) throw new Error('Scansiona tab button not found');
    scanTabBtn.click();
    await sleep(250);

    // Create an image canvas with bold text "CIAO MONDO 2026" on a clear document rectangle
    const cnv = document.createElement('canvas');
    cnv.width = 640;
    cnv.height = 480;
    const ctx = cnv.getContext('2d');
    ctx.fillStyle = '#1e293b';
    ctx.fillRect(0, 0, 640, 480);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(60, 50, 520, 380);
    ctx.fillStyle = '#000000';
    ctx.font = 'bold 44px Arial, sans-serif';
    ctx.fillText('CIAO MONDO', 120, 220);
    const imgBlob = await new Promise(r => cnv.toBlob(r, 'image/png'));

    const activeView = () => document.querySelector('[data-active-view="true"]') || document;
    const scanFileInput = activeView().querySelector('input[type="file"]');
    const scanDt = new DataTransfer();
    scanDt.items.add(new File([imgBlob], 'scansione_prova.png', { type: 'image/png' }));
    scanFileInput.files = scanDt.files;
    scanFileInput.dispatchEvent(new Event('change', { bubbles: true }));

    for (let i = 0; i < 30; i++) {
      await sleep(200);
      if (activeView().innerText.includes('Tutte (1)')) break;
    }
    if (!activeView().innerText.includes('Tutte (1)')) {
      throw new Error('Scanner did not ingest image page automatically');
    }

    // Enable local offline OCR and run recognition inside Electron (with outbound network blocked!)
    const allCbs = Array.from(activeView().querySelectorAll('input[type="checkbox"]'));
    const ocrToggle = allCbs[1];
    ocrToggle.click();
    await sleep(150);

    const runOcrBtn = Array.from(activeView().querySelectorAll('button')).find(b => b.textContent && b.textContent.includes('Riconosci testo ora'));
    if (!runOcrBtn) throw new Error('Run OCR button not found');
    runOcrBtn.click();

    for (let i = 0; i < 60; i++) {
      await sleep(250);
      if (activeView().innerText.includes('1/1 già lette')) break;
    }
    if (!activeView().innerText.includes('1/1 già lette')) {
      throw new Error('Local offline OCR in Electron did not complete');
    }

    // Switch back to Unisci & Converti to verify AES-256 export flow remains 100% intact
    const mergeTabBtn = Array.from(document.querySelectorAll('nav button')).find(b => b.textContent && b.textContent.includes('Unisci'));
    mergeTabBtn.click();
    await sleep(250);

    // 1. Add a file to the first <input type="file"> (ConversionHub)
    const fileInput = activeView().querySelector('input[type="file"]');
    const dt = new DataTransfer();
    dt.items.add(new File(['Testo segreto interfaccia Electron'], 'documento.txt', { type: 'text/plain' }));
    fileInput.files = dt.files;
    fileInput.dispatchEvent(new Event('change', { bubbles: true }));
    await sleep(200);

    // 2. Click "Sicurezza" tab
    const buttons = Array.from(activeView().querySelectorAll('button'));
    const secBtn = buttons.find(b => b.textContent && b.textContent.trim() === 'Sicurezza');
    if (!secBtn) throw new Error('Sicurezza tab not found');
    secBtn.click();
    await sleep(150);

    // 3. Enable "Protezione con Password" checkbox (second checkbox in Security tab)
    const checkboxes = Array.from(activeView().querySelectorAll('input[type="checkbox"]'));
    const pwdToggle = checkboxes[1];
    if (!pwdToggle) throw new Error('Password checkbox not found');
    pwdToggle.click();
    await sleep(150);

    // 4. Try converting with empty password -> must show error and NO download button
    const getConvertBtn = () => Array.from(activeView().querySelectorAll('button')).find(b => b.textContent && b.textContent.includes('Converti & Unisci in PDF'));
    const convBtn1 = getConvertBtn();
    if (!convBtn1) throw new Error('Convert button not found');
    convBtn1.click();
    await sleep(250);

    const hasDownloadBefore = Array.from(activeView().querySelectorAll('button')).some(b => b.textContent && b.textContent.includes('Scarica PDF'));
    if (hasDownloadBefore) throw new Error('Download button appeared with empty password!');
    if (!activeView().innerText.includes('inserisci una password')) {
      throw new Error('Expected empty password error message in UI');
    }

    // 5. Type password using native React value setter
    const pwdInput = activeView().querySelector('input[type="password"]');
    if (!pwdInput) throw new Error('Password input not found');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(pwdInput, 'TestE2E_AES256!');
    pwdInput.dispatchEvent(new Event('input', { bubbles: true }));
    pwdInput.dispatchEvent(new Event('change', { bubbles: true }));
    await sleep(150);

    // 6. Click Convert & wait for Scarica PDF
    getConvertBtn().click();
    let dlBtn = null;
    for (let i = 0; i < 40; i++) {
      await sleep(200);
      dlBtn = Array.from(document.querySelectorAll('button')).find(b => b.textContent && b.textContent.includes('Scarica PDF'));
      if (dlBtn) break;
    }
    if (!dlBtn) throw new Error('Scarica PDF button did not appear');
    dlBtn.click();
  })();\`;

  try {
    await win.webContents.executeJavaScript(script, true);
  } catch (err) {
    console.error('E2E_SCRIPT_ERROR:', err);
    app.exit(1);
  }
});
`;

fs.writeFileSync(path.join(tmpRunnerDir, 'main.cjs'), runnerMain, 'utf8');

try {
  await new Promise((resolve, reject) => {
    const child = spawn(electronExe, [path.join(tmpRunnerDir, 'main.cjs')], {
      stdio: 'inherit',
    });
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error('Electron E2E test timed out'));
    }, 30000);
    child.on('exit', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(`Electron E2E exited with code ${code}`));
    });
  });

  assert.ok(fs.existsSync(outPdfPath), 'Exported PDF file was not saved');
  const pdfBytes = new Uint8Array(fs.readFileSync(outPdfPath));
  const rawLatin1 = Buffer.from(pdfBytes).toString('latin1');
  assert.ok(rawLatin1.includes('/Encrypt'), 'UI-exported PDF missing /Encrypt');
  assert.ok(rawLatin1.includes('/V 5'), 'UI-exported PDF missing /V 5 (AES-256)');
  assert.ok(rawLatin1.includes('/R 6'), 'UI-exported PDF missing /R 6 (AES-256)');
  assert.ok(rawLatin1.includes('/AESV3'), 'UI-exported PDF missing /AESV3 (AES-256)');

  await assert.rejects(
    async () => {
      await pdfjsLib.getDocument({ data: pdfBytes.slice() }).promise;
    },
    (err) => err.name === 'PasswordException'
  );

  const unlocked = await pdfjsLib.getDocument({
    data: pdfBytes.slice(),
    password: 'TestE2E_AES256!',
  }).promise;
  const page = await unlocked.getPage(1);
  const tc = await page.getTextContent();
  const text = tc.items.map((i) => ('str' in i ? i.str : '')).join(' ');
  assert.ok(text.includes('Testo segreto interfaccia Electron'), 'Unlocked PDF text mismatch');

  console.log('PASS [E2E Electron UI]: Empty password blocked, AES-256 PDF exported from UI & verified');
} finally {
  fs.rmSync(tmpRunnerDir, { recursive: true, force: true });
}
