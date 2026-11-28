// Settings (where PDFs are saved) and history (list of PDFs made), kept as small JSON files in ./data
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const DATA_DIR = process.env.SHARE2PDF_DATA || path.join(__dirname, '..', 'data');
const CONFIG_FILE = path.join(DATA_DIR, 'config.json');
const HISTORY_FILE = path.join(DATA_DIR, 'history.json');
const MAX_HISTORY = 1000;

// Default: a folder of our own inside the user's Downloads
const defaultDir = () => path.join(os.homedir(), 'Downloads', 'Share2PDF');

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;               // write then rename so a crash can't leave half a file
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file);
}

// ---------- settings ----------
const getSaveDir = () => {
  const dir = readJson(CONFIG_FILE, {}).saveDir;
  return typeof dir === 'string' && dir ? dir : defaultDir();
};

function settingsView() {
  const saveDir = getSaveDir();
  return { saveDir, defaultDir: defaultDir(), isDefault: path.resolve(saveDir) === path.resolve(defaultDir()), exists: fs.existsSync(saveDir) };
}

function normalizeDir(input) {
  let d = String(input || '').trim().replace(/^["']+|["']+$/g, '');
  if (!d) throw new Error('Enter a folder path.');
  if (d === '~' || d.startsWith('~/') || d.startsWith('~\\')) d = path.join(os.homedir(), d.slice(1));
  if (!path.isAbsolute(d)) throw new Error('Use the full path of the folder, for example ' + path.join(os.homedir(), 'Documents', 'PDFs'));
  return path.normalize(d);
}

function ensureWritableDir(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    if (!fs.statSync(dir).isDirectory()) throw new Error('not a folder');
    const probe = path.join(dir, `.write-test-${crypto.randomBytes(4).toString('hex')}`);
    fs.writeFileSync(probe, '');
    fs.unlinkSync(probe);
  } catch (e) {
    const why = e.code === 'EACCES' || e.code === 'EPERM' ? 'No permission to write there.'
      : e.code === 'ENOENT' ? 'That drive or location does not exist.'
      : e.message === 'not a folder' ? 'That path is a file, not a folder.'
      : 'It cannot be used.';
    throw new Error(`Cannot save to "${dir}". ${why}`);
  }
}

function setSaveDir(input) {
  const dir = normalizeDir(input);
  ensureWritableDir(dir);
  const cfg = readJson(CONFIG_FILE, {});
  cfg.saveDir = dir;
  writeJson(CONFIG_FILE, cfg);
  return dir;
}

function resetSaveDir() {
  const cfg = readJson(CONFIG_FILE, {});
  delete cfg.saveDir;
  writeJson(CONFIG_FILE, cfg);
  ensureWritableDir(defaultDir());
}

// ---------- file names ----------
function sanitizeName(title) {
  let n = String(title || '').normalize('NFC')
    .replace(/[\u0000-\u001f<>:"/\\|?*]+/g, '').replace(/\s+/g, ' ').trim()
    .slice(0, 80).replace(/[. ]+$/, '');
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(n)) n = '_' + n;     // reserved on Windows
  return n;
}

// Writes the PDF without overwriting anything: "Title.pdf", "Title (2).pdf", ...
function writeUnique(dir, base, buf) {
  for (let i = 1; i < 1000; i++) {
    const file = i === 1 ? `${base}.pdf` : `${base} (${i}).pdf`;
    try { fs.writeFileSync(path.join(dir, file), buf, { flag: 'wx' }); return file; }
    catch (e) { if (e.code !== 'EEXIST') throw e; }
  }
  throw new Error('Too many files with the same name.');
}

function savePdf(buf, title) {
  const base = sanitizeName(title) || 'chat';
  let dir = getSaveDir(), warning = '';
  try { ensureWritableDir(dir); return { dir, file: writeUnique(dir, base, buf), warning }; }
  catch (e) {
    if (path.resolve(dir) === path.resolve(defaultDir())) throw e;
    warning = `${e.message} Saved to the default folder instead.`;     // chosen folder vanished (unplugged drive, etc.)
    dir = defaultDir(); ensureWritableDir(dir);
    return { dir, file: writeUnique(dir, base, buf), warning };
  }
}

// ---------- history ----------
const loadHistory = () => { const h = readJson(HISTORY_FILE, []); return Array.isArray(h) ? h : []; };

function addHistory({ name, size, platform, url, format, dir }) {
  const entry = { id: crypto.randomBytes(8).toString('hex'), name, size, platform, url, format, dir, createdAt: new Date().toISOString() };
  writeJson(HISTORY_FILE, [entry, ...loadHistory()].slice(0, MAX_HISTORY));
  return entry;
}

const view = h => { const p = path.join(h.dir, h.name); return { ...h, path: p, exists: fs.existsSync(p) }; };
const getEntry = id => { const h = loadHistory().find(x => x.id === id); return h ? view(h) : null; };

function removeHistory(id) {
  const all = loadHistory(), next = all.filter(x => x.id !== id);
  if (next.length === all.length) return false;
  writeJson(HISTORY_FILE, next);
  return true;
}

function clearHistory() {
  writeJson(HISTORY_FILE, []);
}

function dayBound(s, end) {
  if (!s) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s));
  if (!m) throw new Error('Invalid date.');
  const d = end ? new Date(+m[1], +m[2] - 1, +m[3], 23, 59, 59, 999) : new Date(+m[1], +m[2] - 1, +m[3]);
  return d.getTime();
}

function queryHistory({ q = '', from, to, page = 1, pageSize = 10 } = {}) {
  const lo = dayBound(from, false), hi = dayBound(to, true);
  const needle = String(q).trim().toLowerCase();
  const rows = loadHistory().filter(h => {
    if (needle && !`${h.name} ${h.platform} ${h.url}`.toLowerCase().includes(needle)) return false;
    const t = Date.parse(h.createdAt);
    return !(lo != null && t < lo) && !(hi != null && t > hi);
  });
  const size = Math.min(50, Math.max(1, parseInt(pageSize, 10) || 10));
  const pages = Math.max(1, Math.ceil(rows.length / size));
  const cur = Math.min(pages, Math.max(1, parseInt(page, 10) || 1));
  return { items: rows.slice((cur - 1) * size, cur * size).map(view), total: rows.length, page: cur, pages, pageSize: size };
}

module.exports = {
  defaultDir, getSaveDir, settingsView, setSaveDir, resetSaveDir, sanitizeName,
  savePdf, addHistory, getEntry, removeHistory, clearHistory, queryHistory,
};
