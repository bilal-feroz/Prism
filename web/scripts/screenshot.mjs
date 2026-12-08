// Capture README screenshots of the running app with headless Edge/Chrome over
// the DevTools protocol, waiting until Relate has loaded and counted the paths.
// The app must be running (npm run dev).
//   node scripts/screenshot.mjs http://localhost:5173 ../docs
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const base = process.argv[2] ?? 'http://localhost:5173';
const out = process.argv[3] ?? '../docs';
const browsers = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/usr/bin/google-chrome',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
];
const exe = browsers.find((b) => existsSync(b));
if (!exe) throw new Error('no Chrome or Edge found');
mkdirSync(out, { recursive: true });

const port = 9333;
const proc = spawn(exe, ['--headless=new', `--remote-debugging-port=${port}`, '--enable-unsafe-swiftshader',
  '--hide-scrollbars', '--window-size=1600,1000', '--user-data-dir=' + join(process.env.TEMP ?? '/tmp', 'prism-shot'), 'about:blank']);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let target;
for (let i = 0; i < 50 && !target; i++) {
  await sleep(200);
  try {
    target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === 'page');
  } catch { /* not up yet */ }
}
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r));
let id = 0;
const pending = new Map();
ws.addEventListener('message', (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m.result); pending.delete(m.id); }
});
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const evaluate = async (expr) => (await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }))?.result?.value;

await send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false });

async function shot(hash, file, prepare, height = 1000) {
  await send('Emulation.setDeviceMetricsOverride', { width: 1600, height, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: `${base}/#${hash}` });
  await sleep(1500);
  await evaluate('location.reload()');
  for (let i = 0; i < 120; i++) {
    await sleep(500);
    const ready = await evaluate(`/^\\d+$/.test(document.querySelector('#stat-paths')?.textContent ?? '') && !document.querySelector('#btn-fix').disabled`);
    if (ready) break;
  }
  await sleep(2200); // let the threads draw in
  if (prepare) await evaluate(prepare);
  await sleep(2500);
  await evaluate('window.scrollTo(0, 0)');
  const { data } = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(out, file), Buffer.from(data, 'base64'));
  console.log('wrote', join(out, file));
}

await shot('support-desk', 'prism-support-desk.png');
await shot('support-desk', 'prism-path-explained.png', `document.querySelector('.path[data-i="1"]').click()`, 1560);
await shot('support-desk', 'prism-fixed.png', `document.querySelector('#btn-fix').click()`);
await shot('recruiting-crew', 'prism-recruiting-crew.png');
await shot('github-triage', 'prism-github-triage.png');
ws.close();
proc.kill();
process.exit(0);
