// Renders the current weather for every hand-drawn city as wallpaper PNGs, in headless Chrome.
// Usage: node tools/render-now.mjs <outDir>   (CHROME_PATH overrides the browser path)
// Output: <outDir>/<city>-phone.png (1080 wide, phone shape), <city>-desktop.png (1920 × 1200) and index.json.
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const OUT = path.resolve(process.argv[2] || 'now');
fs.mkdirSync(OUT, { recursive: true });
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CITIES = ['Mostar', 'London', 'Reykjavík', 'New York', 'Tokyo', 'Dubai', 'Singapore', 'Sydney'];
const SHAPES = { phone: [390, 844], desktop: [1440, 900] };
const slug = name => name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, '-');
const sleep = ms => new Promise(r => setTimeout(r, ms));

// a tiny static server for the site itself
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const server = createServer(async (req, res) => {
  const rel = decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/^\/+/, '') || 'index.html';
  const file = path.join(ROOT, rel);
  if (!file.startsWith(ROOT)) return res.writeHead(403).end();
  let body;
  try { body = await readFile(file); } catch { return res.writeHead(404).end(); }
  res.writeHead(200, { 'content-type': types[path.extname(file)] || 'application/octet-stream' }).end(body);
}).listen(0, '127.0.0.1');
await new Promise(r => server.once('listening', r));
const SITE = `http://127.0.0.1:${server.address().port}/`;

const CHROME = process.env.CHROME_PATH || (process.platform === 'win32'
  ? 'C:/Program Files/Google/Chrome/Application/chrome.exe'
  : process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : 'google-chrome');
const PORT = 9335;
const chrome = spawn(CHROME, ['--headless=new', '--no-sandbox', `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${path.join(os.tmpdir(), 'lofi-now-prof')}`, 'about:blank'], { stdio: 'ignore' });
let target;
for (let i = 0; i < 240 && !target; i++) { // up to a minute: the first start can build a font cache
  await sleep(250);
  try { target = (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).find(t => t.type === 'page'); } catch {}
}
if (!target) { chrome.kill(); server.close(); throw new Error('Chrome did not start: ' + CHROME); }
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise(r => ws.addEventListener('open', r, { once: true }));
let id = 0; const pending = new Map();
ws.addEventListener('message', e => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } });
const send = (method, params = {}) => new Promise(r => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async expr => {
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 300));
  return r.result?.result?.value;
};
await send('Page.enable');
// the page's own loop is replaced by a virtual clock, so the rain, snow and crowd are mid-motion in every still
await send('Page.addScriptToEvaluateOnNewDocument', { source: 'window.requestAnimationFrame = () => 0;' });

const index = { updated: new Date().toISOString(), images: [] };
for (const city of CITIES) {
  for (const [shape, [w, h]] of Object.entries(SHAPES)) {
    await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
    await send('Page.navigate', { url: `${SITE}?city=${encodeURIComponent(city)}&wallpaper=1&clock=0` });
    await sleep(800);
    await ev('document.fonts.ready.then(() => true)');
    let ok = false;
    for (let i = 0; i < 60 && !(ok = await ev('!!WX.data')); i++) await sleep(250);
    if (!ok) { console.error('no weather for', city); continue; }
    const data = await ev(`(() => {
      fitWallpaper(); fitBig();
      let t = performance.now(); last = t;
      for (let i = 0; i < 90; i++) { t += 1000 / 30; frame(t); }
      const out = exportCanvas(); paintPoster(out.getContext('2d'), out.width);
      return out.toDataURL('image/png');
    })()`);
    const name = `${slug(city)}-${shape}.png`;
    fs.writeFileSync(path.join(OUT, name), Buffer.from(data.split(',')[1], 'base64'));
    index.images.push({ city, shape, file: name });
    console.log(name);
  }
}
fs.writeFileSync(path.join(OUT, 'index.json'), JSON.stringify(index, null, 2));
ws.close(); chrome.kill(); server.close();
