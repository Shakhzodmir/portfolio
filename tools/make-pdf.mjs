// Prints resume.html to PDF with the installed Chrome (Node 22, no packages).
//   node tools/make-pdf.mjs
// Result: resume/Resume_Shakhzod_KO.pdf and resume/Resume_Shakhzod_EN.pdf
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HTML = path.join(ROOT, 'resume.html');
const sleep = ms => new Promise(r => setTimeout(r, ms));

const jobs = ['ko', 'en'].map(lang => ({ lang, out: `resume/Resume_Shakhzod_${lang.toUpperCase()}.pdf` }));

const exe = [
  process.env.CHROME_PATH,
  ...[process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA].filter(Boolean).map(d => path.join(d, 'Google/Chrome/Application/chrome.exe')),
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome',
].find(p => p && fs.existsSync(p));
if (!exe) throw new Error('Google Chrome not found. Set CHROME_PATH.');

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'shakh-pdf-'));
const chrome = spawn(exe, ['--headless=new', '--disable-gpu', '--no-first-run', '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank'], { stdio: 'ignore' });
const exited = new Promise(r => chrome.on('exit', r));
const guard = setTimeout(() => { console.error('Timed out after 50 s'); process.exitCode = 1; chrome.kill(); }, 50000);
let send;

try {
  const portFile = path.join(profile, 'DevToolsActivePort');
  for (let i = 0; i < 150 && !(fs.existsSync(portFile) && fs.readFileSync(portFile, 'utf8').includes('\n')); i++) await sleep(100);
  const port = fs.readFileSync(portFile, 'utf8').split('\n')[0];
  const tab = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(t => t.type === 'page');
  const ws = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = () => no(new Error('No connection to Chrome')); });
  let id = 0; const waiting = new Map();
  ws.onmessage = e => { const m = JSON.parse(e.data), w = waiting.get(m.id); if (!w) return; waiting.delete(m.id); m.error ? w[1](new Error(m.error.message)) : w[0](m.result); };
  ws.onclose = () => { for (const w of waiting.values()) w[1](new Error('Chrome closed')); };
  send = (method, params = {}) => new Promise((ok, no) => { waiting.set(++id, [ok, no]); ws.send(JSON.stringify({ id, method, params })); });
  const run = async expression => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  };

  await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 794, height: 1123, deviceScaleFactor: 1, mobile: false });
  await send('Emulation.setEmulatedMedia', { media: 'print' });
  for (const { lang, out } of jobs) {
    await send('Page.navigate', { url: `${pathToFileURL(HTML).href}?lang=${lang}` });
    for (let i = 0; i < 200; i++) { await sleep(100); if (await run(`document.readyState === 'complete' && location.search.includes('lang=${lang}')`)) break; }
    // Wait for the web fonts and the portrait: fallback fonts would change the page breaks.
    const missing = await run(`(async () => { document.body.offsetHeight; await document.fonts.ready;
      await Promise.all([...document.images].map(i => i.decode().catch(() => {})));
      const loaded = [...document.fonts].filter(f => f.status === 'loaded').map(f => f.family.replace(/"/g, ''));
      return ['Bricolage Grotesque', 'Pretendard Variable', ...(document.documentElement.lang === 'ko' ? ['Paperlogy'] : [])].filter(f => !loaded.includes(f)); })()`);
    if (missing.length) throw new Error('Web fonts did not load: ' + missing.join(', ') + '. Check the internet connection.');
    // A sheet that is too tall would print over the next page.
    const over = await run(`[...document.querySelectorAll('main.${lang} .sheet')].map(e => Math.round(e.scrollHeight - e.clientHeight)).filter(d => d > 1)`);
    if (over.length) { console.error(`  ${out}: a page is ${over.join(', ')} px too long. Shorten the text.`); process.exitCode = 1; }
    const { data } = await send('Page.printToPDF', { preferCSSPageSize: true, printBackground: true, generateTaggedPDF: true, generateDocumentOutline: true });
    const pdf = Buffer.from(data, 'base64');
    const pages = (pdf.toString('latin1').match(/\/Type\s*\/Page\b(?!s)/g) || []).length;
    fs.writeFileSync(path.join(ROOT, out), pdf);
    console.log(`${out}: ${pages} pages, ${Math.round(pdf.length / 1024)} KB`);
    if (pages !== 2) { console.error('  expected 2 pages'); process.exitCode = 1; }
  }
} catch (e) {
  console.error(e.message); process.exitCode = 1;
} finally {
  clearTimeout(guard);
  if (send) await Promise.race([send('Browser.close').catch(() => {}), sleep(2000)]);
  await Promise.race([exited, sleep(4000)]);
  if (chrome.exitCode === null) chrome.kill();
  try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch {}
}
