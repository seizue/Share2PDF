// Checks and updates the project's npm dependencies. Used by the web Settings page and by cli.js.
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const readPkg = () => JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const depNames = () => { const p = readPkg(); return Object.keys({ ...p.dependencies, ...p.devDependencies }); };
const major = v => parseInt(String(v || '').split('.')[0], 10);

let busy = false;
const isBusy = () => busy;

function npm(args, onData) {
  return new Promise((resolve, reject) => {
    const c = spawn(process.platform === 'win32' ? 'npm.cmd' : 'npm', args, {
      cwd: ROOT, shell: process.platform === 'win32', windowsHide: true, env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' },
    });
    let stdout = '', stderr = '';
    c.stdout.on('data', d => { stdout += d; onData && onData(String(d)); });
    c.stderr.on('data', d => { stderr += d; onData && onData(String(d)); });
    c.on('error', e => reject(e.code === 'ENOENT' ? Object.assign(new Error('npm was not found. Install Node.js from https://nodejs.org'), { code: 'NO_NPM' }) : e));
    c.on('close', code => resolve({ code, stdout, stderr }));
  });
}

// -> [{ name, current, wanted, latest, majorBehind, inRange }]
async function outdated() {
  const r = await npm(['outdated', '--json']);
  const out = r.stdout.trim();
  if (!out) {
    if (r.code === 0) return [];
    throw new Error('Could not check for updates. Check your internet connection and try again.');
  }
  let data;
  try { data = JSON.parse(out); } catch { throw new Error('Could not read the update information from npm.'); }
  if (data && data.error) {                         // npm reports failures as {"error": {...}} on stdout
    const net = /ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ETIMEDOUT|ECONNRESET|network/i.test(`${data.error.code} ${data.error.summary}`);
    throw new Error(net ? 'Could not check for updates. Check your internet connection and try again.'
                        : 'Could not check for updates: ' + String(data.error.summary || data.error.code || 'npm error').split('\n')[0]);
  }
  const mine = new Set(depNames());
  return Object.entries(data).filter(([name]) => mine.has(name)).map(([name, v]) => {
    const info = Array.isArray(v) ? v[v.length - 1] : v;
    const current = info.current || null;
    return {
      name, current, wanted: info.wanted, latest: info.latest,
      inRange: !!info.wanted && info.wanted !== current,                       // npm update would change it
      majorBehind: current ? major(info.latest) > major(current) : false,
    };
  }).sort((a, b) => a.name.localeCompare(b.name));
}

// names: packages to update. latest: true installs the newest version even if it is a new major version.
async function update(names, { latest = false } = {}, onData) {
  if (busy) throw new Error('An update is already running.');
  const allowed = new Set(depNames());
  const list = [...new Set(names)].filter(n => allowed.has(n));
  if (!list.length) throw new Error('No packages selected.');
  busy = true;
  try {
    const args = latest ? ['install', ...list.map(n => `${n}@latest`)] : ['update', ...list];
    const r = await npm([...args, '--no-fund', '--no-audit'], onData);
    return { ok: r.code === 0, code: r.code, output: (r.stdout + r.stderr).trim() };
  } finally { busy = false; }
}

module.exports = { outdated, update, isBusy, depNames };
