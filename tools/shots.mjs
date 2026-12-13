// Retakes the pictures in docs/ (the README and the project page show the same files) and the social card:
//   node tools/shots.mjs              all of them
//   node tools/shots.mjs house-3d     only the named ones
// It starts the page server on its own port, opens the real page in Chrome without a window, loads an example
// through the Examples list, lets the simulation run, and saves what the page shows at 1500 x 900.
// Needs Node 22 or newer (for WebSocket) and Chrome or Edge; set CHROME to the browser's path if it is not found.
// Nothing is installed: the browser is driven over its DevTools port.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PORT = 5197, APP = `http://127.0.0.1:${PORT}/`;
const W = 1500, H = 900;

// What each picture shows. `run` is page script: `shot` is the helper object defined in HELPERS below.
const SHOTS = [
  { name: 'house-3d', what: 'The snow house in 3D: warm rooms, a cold attic, snow and ice on the roof',
    run: `shot.example('icehouse'); await shot.until(6 * 3600); shot.chart(false); shot.cam({ yaw: -0.62, pitch: 0.5, dist: 15.5 }); await shot.settle(6);` },
  { name: 'home-3d', what: 'A small home with the everyday things: range and hood, bathroom with shower and bath fan',
    run: `shot.example('home'); await shot.until(900, '30'); shot.chart(false); shot.cam({ yaw: -0.45, pitch: 0.62, dist: 15 }); await shot.settle(4);` },
  { name: 'apartment-3d', what: 'A real apartment on a cold night: one heat pump head in the kitchen, the far rooms cooler',
    run: `shot.example('apartment'); await shot.until(24 * 3600); shot.chart(false); shot.cam({ yaw: -0.35, pitch: 0.85, dist: 22 }); await shot.settle(5);` },
  { name: 'radiator-3d', what: 'A radiator under a cold window, the air drawn through the room',
    run: `shot.example('radiator'); await shot.until(1500, '30'); shot.cam({ yaw: -0.5, pitch: 0.46, dist: 10.8 }); await shot.settle(4);` },
  { name: 'ducts-plan', what: 'A ducted house in the floor plan, with the air handler picked',
    run: `shot.example('ducted'); await shot.until(2 * 3600); await shot.settle(5); shot.pick('ahu');` },
  { name: 'side-view', what: 'The Side view: a cut through the snow house',
    run: `shot.example('icehouse'); await shot.until(6 * 3600); shot.view('side'); await shot.settle(5);` },
  { name: 'kitchen-smoke', what: 'Smoke from a range leaving by a high opening',
    run: `shot.example('kitchen'); await shot.until(420, '30'); shot.cam({ yaw: -0.55, pitch: 0.5, dist: 13 }); await shot.settle(3);` },
  { name: 'sensor-chart', what: 'Sun through a window over a day, with the sensor chart open',
    run: `shot.example('sunnyday'); await shot.until(30 * 3600); shot.view('plan'); shot.chart(true); await shot.settle(4);` },
  { name: 'shop-plan', what: 'A shop with a rooftop unit in the floor plan, with the unit picked',
    run: `shot.example('shop'); await shot.until(1800); await shot.settle(5); shot.pick('ahu');` },
  { name: 'loads-report', what: 'The Loads window: what each room of the ducted house loses and gains on the design days',
    run: `shot.example('ducted'); await shot.until(1800); shot.click('#btnLoads'); await shot.wait(1500); document.querySelector('#loadsBody h2').scrollIntoView({ block: 'start' }); await shot.wait(300);` },
  { name: 'simple', what: 'The page as a first visit sees it, in Simple: a short list of tools, a room with a heater, the weather',
    run: `shot.click('#levelSeg [data-level="simple"]'); shot.example('radiator'); await shot.until(1500, '30'); shot.view('plan'); shot.chart(false); await shot.settle(4);` },
  { name: 'report-print', what: 'The report to print: the shop drawn to scale on a sheet, with its equipment tags',
    run: `shot.example('shop'); await shot.until(600); shot.click('#btnLoads'); await shot.wait(1200); shot.click('#loadsPrint'); await shot.wait(1800);` },
];

const HELPERS = `window.shot = {
  wait: (ms) => new Promise((r) => setTimeout(r, ms)),
  click: (sel) => document.querySelector(sel).click(),
  example(id) { const s = document.getElementById('examples'); s.value = id; s.dispatchEvent(new Event('change')); },
  speed(v) { shot.click('#speedSeg [data-speed="' + v + '"]'); },
  // run until the building's clock reaches sec (fast-forward unless another speed is named), then back to 1x
  async until(sec, speed) {
    shot.speed(speed || 'ff');
    const t0 = performance.now();
    while (Lab.state.sim.time < sec && performance.now() - t0 < 600000) await shot.wait(200);
    shot.speed('1');
  },
  // let it run for a few real seconds so the streaks and plumes are there
  async settle(s) { shot.speed('5'); await shot.wait(1000 * s); shot.speed('1'); await shot.wait(400); },
  layer(l) { shot.click('#layerChips [data-layer="' + l + '"]'); },
  view(v) { shot.click('#viewSeg [data-show="' + v + '"]'); },
  cam(o) { Object.assign(Lab.view3d.cam, o); },
  chart(open) { if (Lab.state.dockOpen !== open) shot.click('#dockToggle'); window.dispatchEvent(new Event('resize')); },
  pick(kind) { const d = Lab.state.scene.devices.find((x) => x.kind === kind); if (d) Lab.select({ type: 'device', id: d.id }); },
};`;

function findChrome() {
  const c = [process.env.CHROME,
    'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'];
  const hit = c.find((p) => p && existsSync(p));
  if (!hit) throw new Error('Chrome or Edge not found: set CHROME to its path');
  return hit;
}

// One tab of a browser started without a window, spoken to over its DevTools port.
export async function openBrowser(width = W, height = H) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'airflow-shots-'));
  const args = ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${dir}`, `--window-size=${width},${height}`,
    '--hide-scrollbars', '--force-device-scale-factor=1', '--enable-gpu', '--ignore-gpu-blocklist', '--no-first-run', '--no-default-browser-check', 'about:blank'];
  if (process.platform === 'win32') args.unshift('--use-angle=d3d11');
  const proc = spawn(findChrome(), args, { stdio: ['ignore', 'ignore', 'pipe'] });
  const wsUrl = await new Promise((resolve, reject) => {
    let buf = '';
    proc.stderr.on('data', (d) => { buf += d; const m = buf.match(/DevTools listening on (ws:\/\/\S+)/); if (m) resolve(m[1]); });
    proc.on('exit', () => reject(new Error('the browser closed before it was ready')));
    setTimeout(() => reject(new Error('the browser did not start')), 30000);
  });
  const ws = new WebSocket(wsUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let seq = 0;
  const waiting = new Map(), events = [];
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id && waiting.has(m.id)) { const { resolve, reject } = waiting.get(m.id); waiting.delete(m.id); m.error ? reject(new Error(m.error.message)) : resolve(m.result); }
    else if (m.method) events.forEach((f) => f(m));
  };
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => { const id = ++seq; waiting.set(id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params, sessionId })); });
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  const tab = (method, params) => send(method, params, sessionId);
  await tab('Page.enable'); await tab('Runtime.enable');
  await tab('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  const problems = [];
  events.push((m) => {
    if (m.method === 'Runtime.exceptionThrown') problems.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') problems.push(m.params.args.map((a) => a.value || a.description).join(' '));
  });
  return {
    problems,
    cdp: tab,                // any other DevTools command, for checks that need one
    async open(url, before) {
      if (before) await tab('Page.addScriptToEvaluateOnNewDocument', { source: before });
      const loaded = new Promise((r) => { const f = (m) => { if (m.method === 'Page.loadEventFired') { events.splice(events.indexOf(f), 1); r(); } }; events.push(f); });
      await tab('Page.navigate', { url }); await loaded;
    },
    async run(script) {
      const r = await tab('Runtime.evaluate', { expression: `(async () => { ${script} })()`, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
      return r.result.value;
    },
    async size(w, h) { await tab('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false }); },
    async save(file) { const { data } = await tab('Page.captureScreenshot', { format: 'png' }); await writeFile(file, Buffer.from(data, 'base64')); },
    async close() { try { await send('Browser.close'); } catch { /* already gone */ } proc.kill(); await new Promise((r) => setTimeout(r, 500)); await rm(dir, { recursive: true, force: true }).catch(() => {}); },
  };
}

export function startServer(port = PORT) {
  const server = spawn(process.execPath, [path.join(root, 'serve.mjs'), String(port)], { stdio: ['ignore', 'pipe', 'inherit'] });
  return new Promise((resolve) => server.stdout.once('data', () => resolve(server)));
}

async function main() {
  const want = process.argv.slice(2);
  const shots = SHOTS.filter((s) => !want.length || want.includes(s.name));
  const card = !want.length || want.includes('social-preview');
  const server = await startServer();
  const b = await openBrowser();
  try {
    // a fresh visitor who has seen the guide: no saved layout, US units
    const fresh = `try { localStorage.clear(); localStorage.setItem('airflowlab.guideSeen.v2', '1'); } catch (e) {}`;
    for (const s of shots) {
      const t0 = Date.now();
      await b.open(APP, fresh);
      await b.run(`${HELPERS}; while (!window.THREE || !window.Lab) await shot.wait(100); ${s.run}`);
      const info = await b.run(`return (Lab.state.sim3 ? (Lab.state.sim3.gpu ? '3D air on the graphics card' : '3D air on the processor') : 'flat air') + ', clock ' + document.getElementById('clock').textContent;`);
      await b.save(path.join(root, 'docs', s.name + '.png'));
      console.log(`${s.name}.png  (${info}; ${((Date.now() - t0) / 1000).toFixed(0)} s)  ${s.what}`);
    }
    if (card) {
      await b.size(1280, 640);
      await b.open(APP + 'tools/social-card.html');
      await b.run(`await document.fonts.ready; await Promise.all([...document.images].map((i) => i.decode().catch(() => {})));`);
      await b.save(path.join(root, 'site', 'images', 'social-preview.png'));
      console.log('social-preview.png');
    }
    if (b.problems.length) { console.log('\nThe page reported:\n  ' + [...new Set(b.problems)].join('\n  ')); process.exitCode = 1; }
  } finally {
    await b.close(); server.kill();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
