const express = require('express');
const rateLimit = require('express-rate-limit');
const puppeteer = require('puppeteer');
const path = require('path');
const fs = require('fs');
const store = require('./lib/store');
const system = require('./lib/system');
const updater = require('./lib/updater');

const app = express();
app.use(express.json({ limit: '10kb' }));
app.use(express.static(path.join(__dirname, 'public')));

// The API can open files, change folders and run npm, so it only answers requests from this computer.
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;
app.use('/api/', (req, res, next) => {
  const sameOrigin = !req.headers.origin || (() => { try { return new URL(req.headers.origin).host === req.headers.host; } catch { return false; } })();
  if (LOOPBACK.has(req.socket.remoteAddress) && LOCAL_HOST.test(req.headers.host || '') && sameOrigin) return next();
  res.status(403).json({ error: 'share2pdf can only be used from the computer it is running on.' });
});
app.use('/api/', rateLimit({ windowMs: 60_000, max: 120 }));
app.get('/api/ping', (req, res) => res.json({ ok: true }));
app.get('/api/version', (req, res) => {
  const pkg = require('./package.json');
  res.json({ version: pkg.version, name: pkg.name, description: pkg.description });
});

// Only these hosts are ever opened (blocks SSRF / arbitrary-URL abuse).
const PLATFORMS = [
  { name: 'ChatGPT', hosts: ['chatgpt.com', 'chat.openai.com'], pathStart: '/share/', ready: '[data-message-author-role]' },
  { name: 'Claude',  hosts: ['claude.ai'],                     pathStart: '/share/', ready: '[data-testid="user-message"], .font-claude-response' },
  { name: 'Gemini',  hosts: ['gemini.google.com', 'g.co'],     pathStart: '/share/', alt: '/gemini/share/', ready: 'user-query, model-response, message-content' },
];

const SHARE_EXAMPLE = {
  ChatGPT: 'chatgpt.com/share/...',
  Claude:  'claude.ai/share/...',
  Gemini:  'gemini.google.com/share/... or g.co/gemini/share/...',
};
const PRIVATE_CHAT = {            // links to your own chats: only the owner can open these
  ChatGPT: /^\/(c|g)\//,
  Claude:  /^\/(chat|new|project|projects)(\/|$)/,
  Gemini:  /^\/app(\/|$)/,
};
const MAKE_PUBLIC = 'open the chat, click Share, create a public link, and paste that link here';

function validateLink(raw) {
  let text = String(raw || '').trim();
  if (!text) return { error: 'Paste a share link first.' };
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = 'https://' + text;      // allow links pasted without https://
  let u;
  try { u = new URL(text); } catch { u = null; }
  if (!u || !u.hostname.includes('.') || !/^https?:$/.test(u.protocol)) {
    return { error: "That doesn't look like a web link. Copy the full share link from the Share dialog and paste it here." };
  }
  const host = u.hostname.replace(/^www\./, '');
  const platform = PLATFORMS.find(p => p.hosts.includes(host));
  if (!platform) {
    return { error: 'Only ChatGPT, Claude and Gemini share links are supported, for example chatgpt.com/share/..., claude.ai/share/... or gemini.google.com/share/...' };
  }
  if (PRIVATE_CHAT[platform.name].test(u.pathname)) {
    return { error: `That is a link to a private ${platform.name} chat, so only you can open it.\n\nTo convert it, ${MAKE_PUBLIC}.` };
  }
  const prefix = [platform.pathStart, platform.alt].filter(Boolean).find(p => u.pathname.startsWith(p));
  if (!prefix) {
    return { error: `That page is not a ${platform.name} share link. A share link looks like ${SHARE_EXAMPLE[platform.name]}.\n\nTo get one, ${MAKE_PUBLIC}.` };
  }
  if (!/^[\w-]{6,}$/.test(u.pathname.slice(prefix.length).split('/')[0])) {
    return { error: 'This share link looks incomplete. Copy it again from the Share dialog and make sure you get the whole address.' };
  }
  u.protocol = 'https:'; u.hostname = host; u.search = ''; u.hash = '';
  return { platform, url: u.href };
}

let browserPromise;
async function getBrowser() {
  if (browserPromise) {
    const b = await browserPromise.catch(() => null);
    if (b && b.connected !== false && (b.isConnected ? b.isConnected() : true)) return b;
    browserPromise = null;                     // browser crashed or was closed: start a fresh one
  }
  // A permanent profile folder keeps cookies, so once a "verify you are human" check is passed
  // (use the visible-browser menu option) the sites remember it across restarts.
  const profile = process.env.PROFILE_DIR || path.join(__dirname, '.browser-profile');
  fs.mkdirSync(profile, { recursive: true });
  for (const f of ['SingletonLock', 'SingletonSocket', 'SingletonCookie']) {   // left behind if Chromium was killed
    try { fs.rmSync(path.join(profile, f), { force: true }); } catch {}
  }
  const opts = {
    headless: !process.env.HEADFUL,            // HEADFUL=1 shows the browser so you can pass a bot check by hand
    userDataDir: profile,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-blink-features=AutomationControlled', '--disable-dev-shm-usage'],
  };
  // USE_CHROME=1 uses the Google Chrome installed on this computer (looks more like a normal browser than bundled Chromium).
  if (process.env.CHROME_PATH) opts.executablePath = process.env.CHROME_PATH;
  else if (process.env.USE_CHROME) opts.channel = 'chrome';
  browserPromise = puppeteer.launch(opts);
  const b = await browserPromise.catch(e => { browserPromise = null; throw e; });
  b.on('disconnected', () => { browserPromise = null; });
  return b;
}

// Only a couple of conversions at once, the rest wait their turn (keeps Chromium from running out of memory).
let running = 0; const waiting = [];
const MAX_JOBS = Number(process.env.MAX_JOBS) || 2;
const acquire = () => running < MAX_JOBS ? (running++, Promise.resolve()) : new Promise(r => waiting.push(r));
const release = () => { const next = waiting.shift(); if (next) next(); else running--; };

// Make the whole conversation printable: unlock inner scroll areas,
// un-pin fixed/sticky bars (headers, composer boxes), force light colors.
async function prepareForPrint(page) {
  await page.addStyleTag({ content: `
    @page { margin: 14mm 12mm; }
    html, body { background: #fff !important; color: #111 !important; height: auto !important; overflow: visible !important; }
    * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    pre, code { white-space: pre-wrap !important; word-break: break-word !important; overflow: visible !important; }
    pre { break-inside: auto !important; }               /* let long code split across pages instead of leaving a gap */
    tr, img, svg, blockquote { break-inside: avoid; }
    h1, h2, h3, h4 { break-after: avoid; }
    p, li, pre { orphans: 3; widows: 3; }
    * { content-visibility: visible !important; }        /* off-screen content must not be skipped */
    button, [role="button"] { display: none !important; } /* Copy / Edit / Share buttons */
    img, svg { max-width: 100% !important; }
  `});
  // Scroll every scrollable area to the bottom, repeatedly, until it stops growing (lazy-loaded messages).
  await page.evaluate(async () => {
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    const scrollers = [document.scrollingElement, ...document.querySelectorAll('*')]
      .filter(el => el && el.scrollHeight > el.clientHeight + 50 &&
                     (el === document.scrollingElement || /(auto|scroll)/.test(getComputedStyle(el).overflowY)));
    const deadline = Date.now() + 40_000;                     // never spend more than ~40 s scrolling
    for (const el of scrollers) {
      let lastHeight = -1, stable = 0;
      for (let i = 0; i < 60 && stable < 3 && Date.now() < deadline; i++) {
        el.scrollTo(0, el.scrollHeight);
        await sleep(250);
        if (el.scrollHeight === lastHeight) stable++; else { stable = 0; lastHeight = el.scrollHeight; }
      }
      el.scrollTo(0, 0);
    }
  });
  // Un-pin the layout so the browser can paginate it: scroll areas and all their ancestors
  // get natural height; fixed/sticky bars are hidden (or released if they are big content blocks).
  await page.evaluate(() => {
    const release = el => {
      el.style.setProperty('height', 'auto', 'important');
      el.style.setProperty('max-height', 'none', 'important');
      el.style.setProperty('min-height', '0', 'important');
      el.style.setProperty('overflow', 'visible', 'important');
      el.style.setProperty('contain', 'none', 'important');
      if (getComputedStyle(el).position !== 'static') {
        el.style.setProperty('position', 'static', 'important');
      }
    };
    document.querySelectorAll('*').forEach(el => {
      const s = getComputedStyle(el);
      if (s.position === 'fixed' || s.position === 'sticky') {
        const big = el.getBoundingClientRect().height > innerHeight * 0.6;
        if (!big) { el.style.display = 'none'; return; }
      }
    });
    const scrollAreas = [...document.querySelectorAll('*')].filter(el => {
      const s = getComputedStyle(el);
      return /(auto|scroll)/.test(s.overflowY); // print height is shorter than the screen, so don't require current overflow
    });
    for (const area of scrollAreas) {
      for (let el = area; el && el !== document.documentElement; el = el.parentElement) release(el);
    }

    // overflow:hidden boxes that are clipping their content would cut text off in the PDF
    document.querySelectorAll('body *').forEach(el => {
      if (el.closest('svg')) return;
      const s = getComputedStyle(el);
      if (/(hidden|clip)/.test(s.overflowY) && el.scrollHeight > el.clientHeight + 20 && el.clientHeight > 0) {
        el.style.setProperty('overflow', 'visible', 'important');
        el.style.setProperty('max-height', 'none', 'important');
        if (/px/.test(s.height) && parseFloat(s.height) < el.scrollHeight) el.style.setProperty('height', 'auto', 'important');
      }
    });

    const hasBg = el => {
      const m = getComputedStyle(el).backgroundColor.match(/rgba?\(([^)]+)\)/);
      if (!m) return false;
      const p = m[1].split(',').map(Number);
      return p.length < 4 || p[3] > 0.05;
    };
    // Code blocks: find each visible code box (nearest ancestor with a background), unlock it so it can
    // break across pages with its code inside, and remember it so the cleanup below leaves its color alone.
    document.querySelectorAll('pre').forEach(pre => {
      for (let el = pre, d = 0; el && el !== document.body && d < 5; el = el.parentElement, d++) {
        release(el);
        if (hasBg(el)) { el.setAttribute('data-s2p-keep', ''); break; }
        // keep the language label/header glued to the code that follows it
        if (el.previousElementSibling) el.previousElementSibling.style.setProperty('break-after', 'avoid', 'important');
      }
    });
    // Big page-wide wrappers often carry a faint tint that shows up as a band inside the page margins.
    const docH = document.documentElement.scrollHeight;
    document.querySelectorAll('body *').forEach(el => {
      if (el.closest('[data-s2p-keep]')) return;
      const r = el.getBoundingClientRect();
      if (r.width > innerWidth * 0.5 && r.height > docH * 0.5 && hasBg(el)) {
        el.style.setProperty('background', 'transparent', 'important');
      }
    });
  });

  // Safety net for dark-mode pages: sites switch theme with a class on <html>, which the media emulation can miss.
  await page.evaluate(() => {
    const root = document.documentElement;
    for (const el of [root, document.body]) {
      [...el.classList].filter(c => /^(dark|dark-?theme|theme-?dark|dark-?mode)$/i.test(c)).forEach(c => el.classList.remove(c));
      for (const a of ['data-theme', 'data-mode', 'data-color-mode', 'data-color-scheme']) {
        if (/dark/i.test(el.getAttribute(a) || '')) el.setAttribute(a, 'light');
      }
    }
    root.style.setProperty('color-scheme', 'light', 'important');

    const rgba = c => { const m = c.match(/rgba?\(([^)]+)\)/); if (!m) return null; const p = m[1].split(/[ ,\/]+/).filter(Boolean).map(Number); return { r:p[0], g:p[1], b:p[2], a:p.length > 3 ? p[3] : 1 }; };
    const lum = ({ r, g, b }) => (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
    const bgOf = el => { const c = rgba(getComputedStyle(el).backgroundColor); return c && c.a > 0.5 ? c : null; };
    const dark = [root, document.body].some(el => { const c = bgOf(el); return c && lum(c) < 0.4; })
      || lum(rgba(getComputedStyle(document.body).color) || { r:0, g:0, b:0 }) > 0.6;
    if (!dark) return;

    // Still dark: flip dark backgrounds to light and light text to dark (code boxes keep their own colors).
    const docH = root.scrollHeight;
    for (const el of [root, document.body, ...document.querySelectorAll('body *')]) {
      if (el instanceof SVGElement || el.closest('[data-s2p-keep]')) continue;
      const bg = bgOf(el);
      if (bg && lum(bg) < 0.4) {
        const r = el.getBoundingClientRect();
        const wide = el === root || el === document.body || (r.width > innerWidth * 0.5 && r.height > docH * 0.5);
        el.style.setProperty('background', wide ? 'transparent' : '#F3F4F6', 'important');
      }
      const col = rgba(getComputedStyle(el).color);
      if (!col || lum(col) <= 0.6) continue;
      let behind = null;
      for (let a = el; a && !behind; a = a.parentElement) behind = bgOf(a);   // parents are already flipped
      if (!behind || lum(behind) > 0.6) el.style.setProperty('color', '#111', 'important');
    }
  });

  // Wait for images and fonts so they don't come out blank.
  await page.evaluate(async () => {
    const imgs = [...document.images].filter(i => !i.complete);
    imgs.forEach(i => { i.loading = 'eager'; });
    await Promise.race([
      Promise.all([...imgs.map(i => new Promise(r => { i.onload = i.onerror = r; })), document.fonts ? document.fonts.ready : null]),
      new Promise(r => setTimeout(r, 8000)),
    ]);
  }).catch(() => {});
}

const sleep = ms => new Promise(r => setTimeout(r, ms));
const BOT_CHECK = /just a moment|attention required|verify you are human|security check/i;
const FORMATS = { A4: 'A4', Letter: 'Letter' };
// Short pages saying the chat is gone (deleted, unshared, never public).
const UNAVAILABLE = /(no longer available|isn.t available|not available|not found|couldn.t find|could not find|unable to load|doesn.t exist|does not exist|been deleted|was deleted|invalid link|link (is )?(invalid|expired)|expired|sharing (has been )?(disabled|turned off|stopped)|not (been )?shared)/i;
const NOT_PUBLIC_MSG = "This chat isn't available. It may be private, deleted, or sharing was turned off.\n\nTip: open the link in a private (incognito) window. If you can't see the conversation there, it isn't public. Ask the owner to share it again.";
const gone = () => Object.assign(new Error('not public'), { code: 'NOT_PUBLIC' });
const pageText = page => page.evaluate(() => (document.body ? document.body.innerText : '')).catch(() => '');

// These sites keep background connections open forever, so "network idle" never happens.
// Instead: pass any bot-check page, wait for the messages to appear, then wait for the text to stop changing.
async function passBotCheck(page) {
  const limit = process.env.HEADFUL ? 90_000 : 20_000;
  const start = Date.now();
  while (BOT_CHECK.test(await page.title().catch(() => ''))) {
    if (Date.now() - start > limit) throw Object.assign(new Error('bot check'), { code: 'CHALLENGE' });
    await sleep(1000);
  }
}

async function waitForChat(page, selector) {
  let found = false;
  const start = Date.now();
  while (selector && Date.now() - start < 15_000) {          // wait for the first message, but bail out early on an error page
    if (await page.$(selector)) { found = true; break; }
    const text = await pageText(page);
    if (text.length < 800 && UNAVAILABLE.test(text)) throw gone();
    await sleep(500);
  }
  let last = -1, stable = 0;
  for (let i = 0; i < 60 && stable < 4; i++) {               // then wait until the text stops changing (up to ~30 s)
    const len = (await pageText(page)).length;
    if ((found || len > 100 || i >= 8) && len === last) stable++; else { stable = 0; last = len; }
    await sleep(500);
  }
  const text = await pageText(page);
  if (!found && text.length < 800 && UNAVAILABLE.test(text)) throw gone();
  return { found, len: text.length };
}

app.post('/api/convert', async (req, res) => {
  const hit = validateLink(req.body?.url);
  if (hit.error) return res.status(400).json({ error: hit.error });
  const format = FORMATS[req.body?.format] || 'A4';
  let page, held = false;
  try {
    await acquire(); held = true;
    const browser = await getBrowser();
    page = await browser.newPage();
    await page.bringToFront().catch(() => {});             // background tabs can throttle lazy loading
    await page.setViewport({ width: 1100, height: 1400 });
    await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }]);
    // Screen styles show the chat the way the site draws it; the sites' own @media print rules often hide parts of it.
    // Set PRINT_MEDIA=1 to use the print stylesheet instead.
    if (!process.env.PRINT_MEDIA) await page.emulateMediaType('screen');
    await page.setUserAgent((await browser.userAgent()).replace('HeadlessChrome', 'Chrome'));
    await page.evaluateOnNewDocument(() => {
      Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
      try { localStorage.setItem('theme', 'light'); } catch {}   // sites that remember a theme start in light
    });

    const resp = await page.goto(hit.url, { waitUntil: 'domcontentloaded', timeout: 45_000 });
    const finalUrl = new URL(page.url());
    if (finalUrl.hostname === 'accounts.google.com' || /\/(auth|login|log-in|signin|sign-in|sso)(\/|$)/i.test(finalUrl.pathname)) {
      throw Object.assign(new Error('login wall'), { code: 'LOGIN' });
    }
    const allowed = PLATFORMS.flatMap(p => p.hosts);
    if (!allowed.includes(finalUrl.hostname)) throw Object.assign(new Error('redirect'), { code: 'REDIRECT' });

    await passBotCheck(page);
    if (resp && resp.status() >= 400 && !(await page.$(hit.platform.ready || 'body > *'))) {
      throw Object.assign(new Error('status'), { code: [404, 410].includes(resp.status()) ? 'NOT_PUBLIC' : 'STATUS', status: resp.status() });
    }
    const { len: textLen } = await waitForChat(page, hit.platform.ready);
    if (textLen < 100) throw Object.assign(new Error('empty'), { code: 'EMPTY' });

    await prepareForPrint(page);

    const title = store.sanitizeName(await page.title()) || hit.platform.name + ' chat';
    const pdf = await page.pdf({
      format, printBackground: true, timeout: 180_000,
      margin: { top: '14mm', bottom: '14mm', left: '12mm', right: '12mm' },
    });
    if (!pdf || pdf.length < 1000) throw Object.assign(new Error('empty pdf'), { code: 'EMPTY' });

    const saved = store.savePdf(Buffer.from(pdf), title);       // into the user's chosen (or default) folder
    const entry = store.addHistory({
      name: saved.file, size: pdf.length, platform: hit.platform.name.toLowerCase(),
      url: hit.url, format, dir: saved.dir,
    });
    res.json({ ...store.getEntry(entry.id), warning: saved.warning || undefined });
  } catch (err) {
    console.error(err);
    const msg = err.code === 'NOT_PUBLIC' ? NOT_PUBLIC_MSG
      : /^Cannot save to/.test(err.message) ? err.message + '\n\nChoose another folder in Settings.'
      : err.code === 'LOGIN' ? "The site asked for a login, so this chat isn't public.\n\nTo convert it, " + MAKE_PUBLIC + '.'
      : err.code === 'CHALLENGE' ? 'The site showed a bot check. Choose "Run with a visible browser" in the menu, pass the check once, and try again.'
      : err.code === 'REDIRECT' ? 'The link redirected somewhere unexpected, so it was not converted.'
      : err.code === 'STATUS' ? `The site returned an error (${err.status}). The link may be private or deleted.\n\nTip: open it in a private (incognito) window to check.`
      : err.code === 'EMPTY' ? 'The page opened but no conversation showed up. The link may be private or deleted, or the site blocked the converter.\n\nTip: open the link in a private (incognito) window to check that it is public.'
      : /net::ERR_/.test(err.message || '') ? 'Could not reach the site. Check your internet connection and try again.'
      : err.name === 'TimeoutError' ? 'The page took too long to open. Try again in a moment.'
      : 'Could not convert this link. It may be private, deleted, or blocked by the site.';
    res.status(502).json({ error: msg });
  } finally {
    if (page) await page.close().catch(() => {});
    if (held) release();
  }
});


// ---------- history & files ----------
const validId = id => /^[a-f0-9]{16}$/.test(String(id));
const bad = (res, e, code = 400) => res.status(code).json({ error: e.message || String(e) });

app.get('/api/history', (req, res) => {
  try { res.json(store.queryHistory(req.query)); } catch (e) { bad(res, e); }
});
app.delete('/api/history', (req, res) => {
  try { store.clearHistory(); res.json({ ok: true }); } catch (e) { bad(res, e); }
});
app.delete('/api/history/:id', (req, res) => {
  if (!validId(req.params.id) || !store.removeHistory(req.params.id)) return bad(res, new Error('Not found.'), 404);
  res.json({ ok: true });
});
function withFile(handler) {
  return (req, res) => {
    const h = validId(req.params.id) && store.getEntry(req.params.id);
    if (!h) return bad(res, new Error('Not found.'), 404);
    if (!h.exists) return bad(res, new Error('That file was moved or deleted.'), 410);
    handler(h, req, res);
  };
}
app.get('/api/files/:id', withFile((h, req, res) => res.download(h.path, h.name)));
app.post('/api/files/:id/open', withFile((h, req, res) => { system.openPath(h.path); res.json({ ok: true }); }));
app.post('/api/files/:id/reveal', withFile((h, req, res) => { system.reveal(h.path); res.json({ ok: true }); }));

// ---------- settings ----------
app.get('/api/settings', (req, res) => res.json(store.settingsView()));
app.put('/api/settings', (req, res) => {
  try { store.setSaveDir(req.body?.saveDir); res.json(store.settingsView()); } catch (e) { bad(res, e); }
});
app.post('/api/settings/reset', (req, res) => {
  try { store.resetSaveDir(); res.json(store.settingsView()); } catch (e) { bad(res, e); }
});
app.post('/api/settings/pick-folder', async (req, res) => {
  try { res.json({ path: await system.pickFolder(store.getSaveDir()) }); }
  catch (e) {
    bad(res, e.code === 'NO_PICKER' ? new Error('No folder picker is available here. Type the folder path instead.') : new Error('Could not open the folder window. Type the folder path instead.'), 501);
  }
});
app.post('/api/settings/open-folder', (req, res) => {
  try { const d = store.getSaveDir(); fs.mkdirSync(d, { recursive: true }); system.openPath(d); res.json({ ok: true }); } catch (e) { bad(res, e); }
});

// ---------- updates ----------
app.get('/api/update/check', async (req, res) => {
  try { res.json({ packages: await updater.outdated(), checkedAt: new Date().toISOString() }); } catch (e) { bad(res, e, 502); }
});
app.post('/api/update', async (req, res) => {
  if (running > 0) return bad(res, new Error('A PDF is being created right now. Try again when it has finished.'), 409);
  if (updater.isBusy()) return bad(res, new Error('An update is already running.'), 409);
  try {
    const names = Array.isArray(req.body?.packages) ? req.body.packages.map(String) : [];
    // Close Chromium first so a new browser download can replace files that are in use.
    if (browserPromise) { const b = await browserPromise.catch(() => null); browserPromise = null; await b?.close().catch(() => {}); }
    const r = await updater.update(names, { latest: !!req.body?.latest });
    const packages = r.ok ? await updater.outdated().catch(() => null) : null;
    res.json({ ok: r.ok, output: r.output.slice(-6000), packages, restartNeeded: r.ok });
  } catch (e) { bad(res, e, e.message === 'No packages selected.' ? 400 : 500); }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`share2pdf running at http://localhost:${PORT}`));
process.on('SIGINT', async () => { (await browserPromise)?.close(); process.exit(0); });
