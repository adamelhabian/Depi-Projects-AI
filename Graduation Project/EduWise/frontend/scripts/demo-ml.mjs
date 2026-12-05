// A local discussion workspace. Model requests go through the same browser, BFF and
// Python routes as production. Each launch gets its own accounts and workspace.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const frontend = fileURLToPath(new URL('../', import.meta.url));
const project = fileURLToPath(new URL('../../', import.meta.url));
const directory = await mkdtemp(join(tmpdir(), 'eduwise-ml-demo-'));
const passwordFile = join(directory, 'demo-login.txt');
const ui = 'http://127.0.0.1:14731';
const api = 'http://127.0.0.1:14733';
Object.assign(process.env, {
  EDUFLOW_DATA_DIR: directory, EDUFLOW_ORIGIN: ui, EDUFLOW_API_PORT: '14733', EDUFLOW_API_TARGET: api,
  EDUWISE_AI_API_URL: 'http://127.0.0.1:14732', DATABASE_URL: 'sqlite:///:memory:',
  SECRET_KEY: randomBytes(32).toString('hex'), PYTHON_DOTENV_DISABLED: '1',
});
for (const model of ['RISK', 'SEGMENTATION', 'DROPOUT', 'REVENUE']) {
  process.env['EDUWISE_' + model + '_TOKEN'] = randomBytes(32).toString('hex');
}
const { setupAccounts } = await import('../server/accounts.mjs');
const [admin] = await setupAccounts();
await writeFile(passwordFile, admin.email + '\n' + admin.password + '\n', { mode: 0o600, flag: 'wx' });
const processes = [];
let stopping = false;
function stop(code) {
  if (stopping) return;
  stopping = true;
  process.exitCode = code;
  for (const child of processes) child.kill();
}
function start(executable, args, cwd) {
  const child = spawn(executable, args, { cwd, stdio: 'inherit', windowsHide: true });
  processes.push(child);
  child.on('error', error => { console.error(error.message); stop(1); });
  child.on('exit', code => stop(code ?? 1));
}
process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));
const python = process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python';
start(join(project, '.venv', python), ['-m', 'uvicorn', 'src.main:app', '--host', '127.0.0.1', '--port', '14732'], project);
start(process.execPath, ['server/index.mjs'], frontend);
start(process.execPath, ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', '14731', '--strictPort'], frontend);
console.log('Discussion site:', ui + '/#analytics');
console.log('Local demo login:', passwordFile);
