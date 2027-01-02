#!/usr/bin/env node
// Zero-dependency renderer for picture-motion-graphics using Node.js 22+, headless Chrome (CDP), and FFmpeg.
// Usage:
//   node render.mjs <project_dir> check
//   node render.mjs <project_dir> sheet [out.jpg] [stepSec] [cols]
//   node render.mjs <project_dir> frames [outDir] [t1,t2,...]
//   node render.mjs <project_dir> video [out.mp4] [--draft] [--gif] [--audio path] [--fps N] [--start S] [--end E]
//   node render.mjs <project_dir> preview

import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

const args = process.argv.slice(2);
const flags = new Map();
const pos = [];
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--draft' || a === '--gif') {
    flags.set(a, true);
  } else if (a.startsWith('--') && i + 1 < args.length) {
    flags.set(a, args[++i]);
  } else if (a.startsWith('--')) {
    flags.set(a, true);
  } else {
    pos.push(a);
  }
}

const projectArg = pos[0] || '.';
const ROOT = path.resolve(projectArg);
const mode = pos[1] || 'check';
const rest = pos.slice(2);

if (!fs.existsSync(path.join(ROOT, 'index.html'))) {
  console.error(`Error: ${ROOT}/index.html not found`);
  process.exit(1);
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
};

const CHROME_CANDIDATES = [
  process.env.CHROME,
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/snap/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
].filter(Boolean);

const CHROME = CHROME_CANDIDATES.find((p) => fs.existsSync(p));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function checkBin(bin) {
  const r = spawnSync('which', [bin], { stdio: 'ignore' });
  return r.status === 0;
}

function serve(port = 0) {
  return new Promise((res) => {
    const srv = http.createServer((req, r) => {
      const u = decodeURIComponent((req.url || '/').split('?')[0]);
      const f = path.resolve(ROOT, '.' + (u === '/' ? '/index.html' : u));
      if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) {
        r.writeHead(404);
        r.end('Not found');
        return;
      }
      r.writeHead(200, {
        'Content-Type': MIME[path.extname(f).toLowerCase()] || 'application/octet-stream',
        'Cache-Control': 'no-store',
      });
      fs.createReadStream(f).pipe(r);
    });
    srv.listen(port, '127.0.0.1', () => res(srv));
  });
}

async function openPage(port, width, height) {
  if (!CHROME) throw new Error('Chrome not found. Install Google Chrome/Chromium or set CHROME=/path/to/chrome');
  const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'pmg-chrome-'));
  const chromeArgs = [
    '--headless=new',
    '--remote-debugging-port=0',
    `--user-data-dir=${prof}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-dev-shm-usage',
    '--hide-scrollbars',
    `--window-size=${width},${height}`,
    '--ignore-gpu-blocklist',
    '--enable-unsafe-swiftshader',
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
  ];
  if (process.env.SOFTWARE_GL) chromeArgs.push('--use-angle=swiftshader');
  if (process.getuid?.() === 0) chromeArgs.push('--no-sandbox');
  chromeArgs.push('about:blank');

  const chrome = spawn(CHROME, chromeArgs, { stdio: 'ignore' });
  let dbg = null;
  for (let i = 0; i < 200 && !dbg; i++) {
    try {
      dbg = fs.readFileSync(path.join(prof, 'DevToolsActivePort'), 'utf8').split('\n')[0].trim();
    } catch {
      await sleep(100);
    }
  }
  if (!dbg) {
    chrome.kill('SIGKILL');
    throw new Error('Headless Chrome did not start');
  }

  const targetUrl = `http://127.0.0.1:${port}/index.html?capture=1`;
  const r = await fetch(`http://127.0.0.1:${dbg}/json/new?${encodeURIComponent(targetUrl)}`, { method: 'PUT' });
  const target = await r.json();
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => {
    ws.onopen = res;
    ws.onerror = rej;
  });

  let id = 0;
  const pend = new Map();
  const logs = [];
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pend.has(m.id)) {
      const p = pend.get(m.id);
      pend.delete(m.id);
      m.error ? p.rej(new Error(m.error.message)) : p.res(m.result);
    } else if (m.method === 'Runtime.exceptionThrown') {
      logs.push('EXCEPTION ' + (m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text));
    } else if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
      logs.push('ERROR ' + m.params.args.map((a) => a.value ?? a.description).join(' '));
    }
  };

  const send = (method, params = {}) =>
    new Promise((res, rej) => {
      const i = ++id;
      pend.set(i, { res, rej });
      ws.send(JSON.stringify({ id: i, method, params }));
    });

  const ev = async (expr) => {
    const x = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (x.exceptionDetails) throw new Error(x.exceptionDetails.exception?.description || x.exceptionDetails.text);
    return x.result.value;
  };

  await send('Runtime.enable');
  for (let i = 0; ; i++) {
    const st = await ev('window.PMG ? (PMG.error ? "ERR:" + PMG.error : PMG.ready) : false').catch(() => false);
    if (st === true) break;
    if (typeof st === 'string') throw new Error('Engine boot failed: ' + st + (logs.length ? '\n' + logs.join('\n') : ''));
    if (i > 600) throw new Error('Engine boot timeout' + (logs.length ? '\n' + logs.join('\n') : ''));
    await sleep(100);
  }

  const close = () => {
    try { ws.close(); } catch {}
    chrome.kill('SIGKILL');
    setTimeout(() => {
      try { fs.rmSync(prof, { recursive: true, force: true }); } catch {}
    }, 300);
  };
  return { ev, logs, close };
}

const toBuf = (dataUrl) => Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64');

function loadScenesMeta() {
  const f = path.join(ROOT, 'scenes.json');
  if (!fs.existsSync(f)) return { width: 1080, height: 1920, fps: 30 };
  const s = JSON.parse(fs.readFileSync(f, 'utf8'));
  return { width: s.width || 1080, height: s.height || 1920, fps: s.fps || 30 };
}

async function main() {
  if (!checkBin('ffmpeg') && (mode === 'sheet' || mode === 'video')) {
    throw new Error('ffmpeg is required for sheet/video modes');
  }
  const meta = loadScenesMeta();
  const fps = flags.has('--fps') ? +flags.get('--fps') : meta.fps;
  const srv = await serve(mode === 'preview' ? 8787 : 0);
  const port = srv.address().port;

  if (mode === 'preview') {
    console.log(`Preview server running at http://127.0.0.1:${port}/ (Ctrl+C to stop)`);
    return;
  }

  const P = await openPage(port, meta.width, meta.height);
  try {
    const info = await P.ev('PMG.info()');
    const dur = info.duration;

    if (mode === 'check') {
      console.log(`Canvas: ${info.width}x${info.height} @ ${fps} fps | Duration: ${dur.toFixed(2)} s | Scenes: ${info.scenes.length}`);
      for (const s of info.scenes) {
        console.log(`  [${s.index}] ${s.start.toFixed(2).padStart(5)}s → ${s.end.toFixed(2).padStart(5)}s (${s.duration.toFixed(2)}s) frame=${s.frame} cam=${s.camera} trans=${s.transition} imgs=${s.assets.join(',')}`);
      }
      let bad = 0;
      for (let t = 0; t <= dur; t += Math.max(0.25, dur / 40)) {
        try {
          await P.ev(`PMG.draw(${Math.min(t, dur).toFixed(4)})`);
        } catch (e) {
          bad++;
          console.error(`ERROR at ${t.toFixed(2)}s: ${e.message.split('\n')[0]}`);
        }
      }
      if (P.logs.length) console.error(P.logs.join('\n'));
      if (bad || P.logs.length) {
        console.error('CHECK FAILED');
        process.exitCode = 1;
      } else {
        console.log('CHECK OK');
      }
    } else if (mode === 'frames') {
      const dir = path.resolve(ROOT, rest[0] || 'review/frames');
      fs.mkdirSync(dir, { recursive: true });
      const ts = (rest[1] || `0,${(dur * 0.5).toFixed(2)},${Math.max(0, dur - 0.1).toFixed(2)}`)
        .split(',')
        .map((x) => Math.max(0, Math.min(dur, +x.trim())));
      for (const t of ts) {
        const d = await P.ev(`PMG.frame(${t.toFixed(4)}, 0.92, false)`);
        const file = path.join(dir, `t${t.toFixed(2).padStart(5, '0')}.jpg`);
        fs.writeFileSync(file, toBuf(d));
        console.log(`saved ${file}`);
      }
    } else if (mode === 'sheet') {
      const out = path.resolve(ROOT, rest[0] || 'review/sheet.jpg');
      const step = +(rest[1] || 0.5);
      const cols = +(rest[2] || (info.width >= info.height ? 4 : 6));
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pmg-sheet-'));
      let n = 0;
      for (let t = Math.min(step * 0.5, dur * 0.1); t < dur; t += step) {
        const d = await P.ev(`PMG.frame(${t.toFixed(4)}, 0.82, true)`);
        fs.writeFileSync(path.join(tmp, `f${String(n++).padStart(4, '0')}.jpg`), toBuf(d));
      }
      if (n === 0) {
        const d = await P.ev('PMG.frame(0, 0.82, true)');
        fs.writeFileSync(path.join(tmp, 'f0000.jpg'), toBuf(d));
        n = 1;
      }
      const rows = Math.ceil(n / cols);
      const thumbW = info.width >= info.height ? 480 : 270;
      const thumbH = Math.round((thumbW * info.height) / info.width / 2) * 2;
      fs.mkdirSync(path.dirname(out), { recursive: true });
      const r = spawnSync('ffmpeg', [
        '-v', 'error', '-y', '-framerate', '1',
        '-i', path.join(tmp, 'f%04d.jpg'),
        '-vf', `scale=${thumbW}:${thumbH},tile=${cols}x${rows}:padding=6:color=#111111`,
        '-frames:v', '1', '-q:v', '3', out,
      ], { encoding: 'utf8' });
      fs.rmSync(tmp, { recursive: true, force: true });
      if (r.status !== 0) throw new Error('ffmpeg sheet failed: ' + r.stderr);
      console.log(`${out} (${n} frames, every ${step}s, ${cols}x${rows})`);
    } else if (mode === 'video') {
      const out = path.resolve(ROOT, rest[0] || 'renders/animation.mp4');
      fs.mkdirSync(path.dirname(out), { recursive: true });
      const a0 = flags.has('--start') ? Math.max(0, +flags.get('--start')) : 0;
      const a1 = flags.has('--end') ? Math.min(dur, +flags.get('--end')) : dur;
      const clipDur = Math.max(0.1, a1 - a0);
      const totalFrames = Math.max(1, Math.round(clipDur * fps));
      const audioPath = flags.has('--audio') ? path.resolve(ROOT, String(flags.get('--audio'))) : null;
      const hasAudio = audioPath && fs.existsSync(audioPath);
      const isDraft = !!flags.get('--draft');

      const ffArgs = [
        '-v', 'error', '-y',
        '-f', 'image2pipe', '-vcodec', 'mjpeg', '-framerate', String(fps), '-i', '-',
      ];
      if (hasAudio) {
        const fadeOutStart = Math.max(0, clipDur - 0.8).toFixed(2);
        ffArgs.push(
          '-stream_loop', '-1', '-i', audioPath,
          '-filter_complex', `[1:a]atrim=0:${clipDur.toFixed(3)},asetpts=PTS-STARTPTS,afade=t=in:st=0:d=0.35,afade=t=out:st=${fadeOutStart}:d=0.8[aout]`,
          '-map', '0:v', '-map', '[aout]',
        );
      } else {
        ffArgs.push('-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo', '-map', '0:v', '-map', '1:a');
      }
      ffArgs.push(
        '-c:v', 'libx264',
        '-preset', isDraft ? 'ultrafast' : 'medium',
        '-crf', isDraft ? '28' : '18',
        '-pix_fmt', 'yuv420p',
        '-c:a', 'aac', '-b:a', '192k',
        '-shortest',
        '-movflags', '+faststart',
        out,
      );

      const ff = spawn('ffmpeg', ffArgs, { stdio: ['pipe', 'inherit', 'inherit'] });
      const ffDone = new Promise((res, rej) => {
        ff.on('error', rej);
        ff.on('close', (code) => (code === 0 ? res() : rej(new Error(`ffmpeg exited with code ${code}`))));
      });

      const t0 = Date.now();
      const q = isDraft ? 0.8 : 0.94;
      for (let i = 0; i < totalFrames; i++) {
        const t = a0 + i / fps;
        const buf = toBuf(await P.ev(`PMG.frame(${t.toFixed(5)}, ${q}, false)`));
        if (!ff.stdin.write(buf)) await new Promise((r) => ff.stdin.once('drain', r));
        if (i % Math.max(15, fps) === 0 || i === totalFrames - 1) {
          process.stdout.write(`\rRendering ${i + 1}/${totalFrames} frames (${Math.round(((i + 1) / totalFrames) * 100)}%)`);
        }
      }
      ff.stdin.end();
      await ffDone;
      const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
      console.log(`\nDone: ${out} (${totalFrames} frames, ${clipDur.toFixed(2)}s, ${hasAudio ? 'with audio' : 'silent'}, ${elapsed}s)`);

      if (flags.get('--gif')) {
        const gifOut = out.replace(/\.mp4$/i, '') + '.gif';
        const gifW = info.width >= info.height ? 640 : 480;
        const gifFps = Math.min(15, fps);
        const r = spawnSync('ffmpeg', [
          '-v', 'error', '-y', '-i', out,
          '-vf', `fps=${gifFps},scale=${gifW}:-1:flags=lanczos,split[s0][s1];[s0]palettegen=max_colors=128[p];[s1][p]paletteuse=dither=bayer`,
          gifOut,
        ], { encoding: 'utf8' });
        if (r.status !== 0) throw new Error('GIF export failed: ' + r.stderr);
        console.log(`Done GIF: ${gifOut}`);
      }
    } else {
      console.log('Modes: check · sheet · frames · video · preview');
    }
  } finally {
    P.close();
    srv.close();
  }
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
