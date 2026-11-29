import { app, nativeImage, Notification, Tray, type BrowserWindow } from 'electron';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { derive } from '../../../packages/core/src/derive.ts';
import { inbox } from '../../../packages/core/src/inbox.ts';
import { read, stateDir } from '../../../packages/core/src/log.ts';
import { checker, watchLog, type Note } from './inbox-watch.ts';

// The inbox outside the window: a native notification when a run newly waits for you (click: the inbox at that run), the
// count in the menu bar (Tray) and on the dock. It reads F's log only (inbox(), the page's list); it never writes it.
// Windows and Linux get the tray's tooltip and the badge where the desktop has one; any of it missing is skipped, never fatal.
const dot = () => { // a 16 px filled circle, drawn here so packaging needs no icon file; a template image on macOS
  const n = 16, px = Buffer.alloc(n * n * 4);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if ((x - 7.5) ** 2 + (y - 7.5) ** 2 <= 30) px.writeUInt32BE(0x000000ff, (y * n + x) * 4); // BGRA: black, opaque
  const img = nativeImage.createFromBitmap(px, { width: n, height: n });
  img.setTemplateImage(true);
  return img;
};

export function startInbox(win: () => BrowserWindow | undefined) {
  const open = (run?: string) => {
    const w = win();
    if (!w) return;
    if (w.isMinimized()) w.restore();
    w.show(); w.focus();
    void w.webContents.executeJavaScript(`location.hash = ${JSON.stringify(`inbox:${run ? encodeURIComponent(run) : ''}`)}`).catch(() => {});
  };
  let tray: Tray | undefined;
  try { tray = new Tray(dot()); tray.setToolTip('Software Factory'); tray.on('click', () => open()); } catch (e) { console.error(`factory desktop: no tray: ${(e as Error).message}`); }
  const live = new Set<Notification>(); // held until clicked or closed: a collected one loses its click handler
  const post = (n: Note) => {
    try {
      if (!Notification.isSupported()) return;
      const x = new Notification({ title: n.title, body: n.body });
      live.add(x);
      x.on('click', () => { live.delete(x); open(n.run); });
      x.on('close', () => live.delete(x));
      x.show();
    } catch (e) { console.error(`factory desktop: notification not shown: ${(e as Error).message}`); }
  };
  const count = (n: number) => {
    try { app.setBadgeCount(n); } catch { /* no badge on this desktop */ }
    tray?.setToolTip(n ? `Software Factory: ${n} run${n === 1 ? '' : 's'} wait for you` : 'Software Factory');
    if (process.platform === 'darwin') tray?.setTitle(n ? String(n) : '');
  };
  // per FACTORY_DIR, so a second factory (or a test's) has its own seen list
  const file = path.join(app.getPath('userData'), `inbox-seen-${createHash('sha256').update(stateDir()).digest('hex').slice(0, 12)}.json`);
  const stop = watchLog(stateDir(), checker({ file, list: () => inbox(Object.values(derive(read()))), post, count }));
  return () => { stop(); tray?.destroy(); };
}
