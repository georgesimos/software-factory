import { BrowserWindow, session } from 'electron';
import { createHash } from 'node:crypto';
import type { TypeBox } from './spec-confirm.ts';

// A typed confirmation (Electron's message box has no text field): a small modal window of main's own, on its own in-memory
// session, loading a fixed page with no remote content. The text it shows is set as textContent, never parsed as HTML; what
// was typed is read back by main when the page retitles itself "ok". The page under it can't reach it: no IPC, no preload.
const SCRIPT = "const t=(x)=>{document.title=x};document.getElementById('ok').onclick=()=>t('ok');document.getElementById('c').onclick=()=>t('cancel');document.getElementById('v').onkeydown=(e)=>{if(e.key==='Enter')t('ok');if(e.key==='Escape')t('cancel')};document.getElementById('v').focus()";
const PAGE = `data:text/html;charset=utf-8,${encodeURIComponent(`<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'sha256-${createHash('sha256').update(SCRIPT).digest('base64')}'"><title>Confirm</title>
<style>body{font:13px system-ui,sans-serif;margin:16px;color:CanvasText;background:Canvas}p{margin:0 0 10px;overflow-wrap:anywhere}input{width:100%;box-sizing:border-box;font:inherit;padding:6px}div{margin-top:12px;text-align:right}button{font:inherit;margin-left:8px;padding:4px 12px}</style></head>
<body><p id="m"></p><input id="v" autocomplete="off" spellcheck="false" aria-labelledby="m"><div><button id="c">Cancel</button><button id="ok">Confirm</button></div>
<script>${SCRIPT}</script></body></html>`)}`;

export function typeBox(parent: () => BrowserWindow | undefined): TypeBox {
  return ({ title, message }) => new Promise((resolve) => {
    const p = parent();
    const w = new BrowserWindow({ ...(p && { parent: p, modal: true }), width: 480, height: 170, resizable: false, minimizable: false, maximizable: false, fullscreenable: false, title, show: false,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, session: session.fromPartition('type-box') } });
    let settled = false;
    const end = (v: string | null) => { if (settled) return; settled = true; resolve(v); if (!w.isDestroyed()) w.close(); };
    w.on('closed', () => end(null));
    w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    w.webContents.on('will-navigate', (e) => e.preventDefault());
    w.on('page-title-updated', (e, t) => {
      e.preventDefault(); // the window keeps its own title
      if (t === 'cancel') end(null);
      else if (t === 'ok') w.webContents.executeJavaScript("document.getElementById('v').value").then((v) => end(String(v)), () => end(null));
    });
    w.once('ready-to-show', () => w.show());
    w.loadURL(PAGE)
      .then(() => w.webContents.executeJavaScript(`document.getElementById('m').textContent = ${JSON.stringify(message)}`))
      .catch(() => end(null));
  });
}
