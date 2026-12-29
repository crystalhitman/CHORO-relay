// Makes dist/ChoroRelay-Setup.exe. Needs NSIS 3 (makensis in the PATH, or its path in MAKENSIS)
// and the folder with its INetC plugin for x86-unicode in NSIS_PLUGINS.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url)), root = path.join(here, '..');
const json = file => JSON.parse(readFileSync(path.join(root, file), 'utf8'));
const electron = json('node_modules/electron/package.json').version;
const define = {
  VERSION: json('package.json').version, ELECTRON: electron,
  SHA256: json('node_modules/electron/checksums.json')[`electron-v${electron}-win32-x64.zip`],
  ASAR: path.join(root, 'dist/win-unpacked/resources/app.asar'), OUTPUT: path.join(root, 'dist/ChoroRelay-Setup.exe'), PLUGINS: process.env.NSIS_PLUGINS,
};
for (const [k, v] of Object.entries(define)) if (!v) throw new Error(`${k} is missing`);
execFileSync(process.env.MAKENSIS ?? 'makensis', ['-V2', ...Object.entries(define).map(([k, v]) => `-D${k}=${v}`), 'installer.nsi'], { cwd: here, stdio: 'inherit' });
