#!/usr/bin/env node
// share2pdf command line: update dependencies (with selection) and change the save folder.
//   node cli.js              menu
//   node cli.js update       choose which dependencies to update
//   node cli.js update --check | --all | --latest
//   node cli.js folder [path | --reset]
const readline = require('readline');
const http = require('http');
const store = require('./lib/store');
const updater = require('./lib/updater');

const tty = process.stdin.isTTY && process.stdout.isTTY;
const c = (code, s) => (process.stdout.isTTY ? `\x1b[${code}m${s}\x1b[0m` : s);
const bold = s => c(1, s), dim = s => c(2, s), green = s => c(32, s), yellow = s => c(33, s), red = s => c(31, s), cyan = s => c(36, s);
const out = s => process.stdout.write(s);

function ask(question) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise(res => rl.question(question, a => { rl.close(); res(a.trim()); }));
}

// Arrow-key selection. multi: Space toggles, A toggles all. Resolves to an array of indexes (multi),
// a single index, or null if cancelled. Falls back to typing numbers when there is no real terminal.
async function select({ title, options, multi = false, checked = [] }) {
  if (!tty) {
    console.log('\n' + bold(title));
    options.forEach((o, i) => console.log(`  ${i + 1}) ${o.label}${o.hint ? dim('  ' + o.hint) : ''}`));
    const a = await ask(multi ? 'Numbers separated by commas, "a" for all, Enter to cancel: ' : 'Number, Enter to cancel: ');
    if (!a) return null;
    if (multi) return /^a(ll)?$/i.test(a) ? options.map((_, i) => i) : [...new Set(a.split(/[ ,]+/).map(n => +n - 1))].filter(i => options[i]);
    const i = +a - 1; return options[i] ? i : null;
  }
  return new Promise(resolve => {
    let cur = 0, lines = 0;
    const on = new Set(checked);
    const draw = () => {
      if (lines) out(`\x1b[${lines}A\x1b[J`);
      const rows = [bold(title), dim(multi ? 'Up/Down move, Space select, A all, Enter confirm, Esc cancel' : 'Up/Down move, Enter choose, Esc cancel')];
      options.forEach((o, i) => {
        const box = multi ? (on.has(i) ? green('[x] ') : '[ ] ') : '';
        const line = `${i === cur ? cyan('> ') : '  '}${box}${o.label}${o.hint ? dim('  ' + o.hint) : ''}`;
        rows.push(i === cur ? bold(line) : line);
      });
      out(rows.join('\n') + '\n'); lines = rows.length;
    };
    readline.emitKeypressEvents(process.stdin);
    process.stdin.setRawMode(true); process.stdin.resume();
    const finish = v => { process.stdin.setRawMode(false); process.stdin.pause(); process.stdin.removeListener('keypress', onKey); resolve(v); };
    const onKey = (str, key = {}) => {
      if (key.ctrl && key.name === 'c') { process.stdin.setRawMode(false); out('\n'); process.exit(130); }
      if (key.name === 'up' || str === 'k') cur = (cur + options.length - 1) % options.length;
      else if (key.name === 'down' || str === 'j') cur = (cur + 1) % options.length;
      else if (multi && key.name === 'space') on.has(cur) ? on.delete(cur) : on.add(cur);
      else if (multi && str && str.toLowerCase() === 'a') { on.size === options.length ? on.clear() : options.forEach((_, i) => on.add(i)); }
      else if (key.name === 'return') return finish(multi ? [...on].sort((a, b) => a - b) : cur);
      else if (key.name === 'escape' || str === 'q') return finish(null);
      draw();
    };
    process.stdin.on('keypress', onKey);
    draw();
  });
}

function serverRunning() {
  return new Promise(resolve => {
    const req = http.get({ host: '127.0.0.1', port: process.env.PORT || 3000, path: '/api/ping', timeout: 800 }, r => { r.resume(); resolve(r.statusCode === 200); });
    req.on('error', () => resolve(false)); req.on('timeout', () => { req.destroy(); resolve(false); });
  });
}

async function updateFlow(flags) {
  if (await serverRunning()) {
    console.log(yellow('share2pdf is running. Stop it first (menu: S) so no files are in use, then update.'));
    if (!flags.has('--yes')) {
      if (!tty) return;
      const i = await select({ title: 'Update anyway?', options: [{ label: 'Cancel' }, { label: 'Update anyway' }] });
      if (i !== 1) return;
    }
  }
  console.log('Checking for updates...');
  let pkgs;
  try { pkgs = await updater.outdated(); } catch (e) { console.log(red(e.message)); process.exitCode = 1; return; }
  if (!pkgs.length) { console.log(green('Everything is up to date.')); return; }

  const w = Math.max(...pkgs.map(p => p.name.length));
  const options = pkgs.map(p => ({
    label: p.name.padEnd(w) + `  ${p.current || 'not installed'} -> ${p.inRange ? p.wanted : p.latest}`,
    hint: p.majorBehind ? (p.inRange ? `latest ${p.latest} is a new major version` : `major update to ${p.latest}`) : '',
  }));
  if (flags.has('--check')) { options.forEach(o => console.log(`  ${o.label}${o.hint ? dim('  ' + o.hint) : ''}`)); return; }

  let chosen;
  if (flags.has('--all')) chosen = pkgs.map((_, i) => i);
  else {
    chosen = await select({ title: `${pkgs.length} package${pkgs.length > 1 ? 's' : ''} can be updated. Select what to update:`, options, multi: true, checked: pkgs.map((_, i) => i) });
  }
  if (!chosen || !chosen.length) { console.log('Nothing selected. No changes made.'); return; }

  let latest = flags.has('--latest');
  const sel = chosen.map(i => pkgs[i]);
  if (!latest && sel.some(p => p.latest !== p.wanted && p.latest !== p.current)) {
    const m = await select({
      title: 'Which versions?',
      options: [
        { label: 'Safe', hint: 'newest versions allowed by package.json (no breaking changes expected)' },
        { label: 'Latest', hint: 'newest versions, may include major updates that can break things' },
      ],
    });
    if (m === null) { console.log('Cancelled. No changes made.'); return; }
    latest = m === 1;
  }
  const todo = sel.filter(p => latest ? p.latest !== p.current : p.inRange);
  if (!todo.length) { console.log(yellow('Nothing to update in Safe mode. Run again and choose Latest to include major versions.')); return; }

  console.log('\nUpdating ' + todo.map(p => p.name).join(', ') + '...\n');
  try {
    const r = await updater.update(todo.map(p => p.name), { latest }, d => out(dim(d)));
    console.log(r.ok ? '\n' + green('Done. Restart share2pdf to use the new versions.') : '\n' + red('The update failed. See the messages above.'));
    if (!r.ok) process.exitCode = 1;
  } catch (e) { console.log(red(e.message)); process.exitCode = 1; }
}

async function folderFlow(args) {
  if (args.includes('--reset')) { store.resetSaveDir(); console.log(green('Reset. PDFs are saved to ' + store.getSaveDir())); return; }
  const given = args.find(a => !a.startsWith('--'));
  const show = () => console.log(`Save location: ${bold(store.getSaveDir())}${store.settingsView().isDefault ? dim('  (default)') : ''}`);
  const set = p => { try { console.log(green('Saved. PDFs go to ' + store.setSaveDir(p))); } catch (e) { console.log(red(e.message)); process.exitCode = 1; } };
  if (given) return set(given);
  show();
  if (!tty) return;
  const i = await select({ title: 'Save location', options: [{ label: 'Change folder...' }, { label: 'Use the default folder', hint: store.defaultDir() }, { label: 'Back' }] });
  if (i === 0) { const p = await ask('New folder (full path): '); if (p) set(p); }
  else if (i === 1) { store.resetSaveDir(); console.log(green('Reset. PDFs are saved to ' + store.getSaveDir())); }
}

async function aboutFlow() {
  const pkg = require('./package.json');
  console.log('\n' + bold('share2pdf') + dim(` v${pkg.version}`));
  console.log(pkg.description);
  console.log('\n' + bold('Links:'));
  console.log('  Repository: ' + cyan('https://github.com/seizue/Share2PDF'));
  console.log('  Report issues: ' + cyan('https://github.com/seizue/Share2PDF/issues'));
  console.log();
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const flags = new Set(rest.filter(a => a.startsWith('--')));
  if (cmd === 'update') return updateFlow(flags);
  if (cmd === 'folder') return folderFlow(rest);
  if (cmd === 'about') return aboutFlow();
  if (cmd && cmd !== 'menu') {
    console.log('Usage:\n  node cli.js                 menu\n  node cli.js update [--check|--all|--latest]\n  node cli.js folder [path|--reset]\n  node cli.js about');
    return;
  }
  const i = await select({ title: 'share2pdf', options: [
    { label: 'Update dependencies' }, { label: 'Save location', hint: store.getSaveDir() }, { label: 'About' }, { label: 'Exit' },
  ] });
  if (i === 0) await updateFlow(flags); else if (i === 1) await folderFlow([]); else if (i === 2) await aboutFlow();
}

main().then(() => process.exit()).catch(e => { console.error(red(e.message)); process.exit(1); });
