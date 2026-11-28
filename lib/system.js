// Things that talk to the operating system: open a file/folder, pick a folder.
const { spawn, execFile } = require('child_process');
const path = require('path');

const win = process.platform === 'win32', mac = process.platform === 'darwin';

function detach(cmd, args) {
  const c = spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: true });
  c.on('error', () => {});
  c.unref();
}

const openPath = p => detach(win ? 'explorer.exe' : mac ? 'open' : 'xdg-open', [p]);
const reveal = file =>
  win ? detach('explorer.exe', ['/select,', file])
  : mac ? detach('open', ['-R', file])
  : detach('xdg-open', [path.dirname(file)]);

// Native "choose folder" window. Resolves to a path, or null if the user cancelled.
function pickFolder(initial) {
  return new Promise((resolve, reject) => {
    const done = (err, out) => {
      if (err) {
        if (err.code === 'ENOENT') return reject(Object.assign(new Error('no picker'), { code: 'NO_PICKER' }));
        if (typeof err.code === 'number' || err.killed) return resolve(null);     // cancelled
        return reject(err);
      }
      let p = String(out).trim();
      if (p.length > 1 && !/^[A-Za-z]:[\\/]$/.test(p)) p = p.replace(/[\\/]+$/, '');   // drop trailing slash, keep drive roots
      resolve(p || null);
    };
    const opts = { timeout: 5 * 60_000, windowsHide: false, env: { ...process.env, S2P_INITIAL: initial || '' } };
    if (win) {
      const ps = [
        'Add-Type -AssemblyName System.Windows.Forms',
        '$f = New-Object System.Windows.Forms.FolderBrowserDialog',
        "$f.Description = 'Choose where to save PDFs'",
        '$f.ShowNewFolderButton = $true',
        'if ($env:S2P_INITIAL -and (Test-Path $env:S2P_INITIAL)) { $f.SelectedPath = $env:S2P_INITIAL }',
        '$o = New-Object System.Windows.Forms.Form -Property @{ TopMost = $true }',   // keeps the dialog in front of the browser
        "if ($f.ShowDialog($o) -eq 'OK') { [Console]::Out.Write($f.SelectedPath) }",
      ].join('\n');
      const enc = Buffer.from(ps, 'utf16le').toString('base64');
      execFile('powershell.exe', ['-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', enc], opts, done);
    } else if (mac) {
      execFile('osascript', ['-e', 'POSIX path of (choose folder with prompt "Choose where to save PDFs")'], opts, done);
    } else {
      execFile('zenity', ['--file-selection', '--directory', '--title=Choose where to save PDFs', `--filename=${initial || ''}/`], opts, (err, out) => {
        if (err && err.code === 'ENOENT') return execFile('kdialog', ['--getexistingdirectory', initial || '.'], opts, done);
        done(err, out);
      });
    }
  });
}

module.exports = { openPath, reveal, pickFolder };
