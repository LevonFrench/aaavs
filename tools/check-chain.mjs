// Ordered, deduplicated CPU checks. No shell expansion or dependency installation.
import { readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isPublicExport } from './release/source-tree.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export function commandArgs(command, cwd = root) {
  const words = command.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) ?? [];
  const args = words.map(word => word.replace(/^(["'])(.*)\1$/, '$2'));
  const executable = args.shift();
  if (executable === 'node') return [process.execPath, args];
  if (executable === 'tsc') return [process.execPath, [resolve(cwd, 'node_modules/typescript/bin/tsc'), ...args]];
  throw Error(`Unsupported check executable: ${executable ?? '(empty)'}`);
}
export function expandChecks(scripts, names) {
  const commands = [], seen = new Set(), expanding = new Set();
  function expand(name) {
    if (!scripts[name]) throw Error(`Unknown check ${name}`);
    if (expanding.has(name)) throw Error(`Recursive check ${name}`);
    expanding.add(name);
    for (const command of scripts[name].split(' && ').map(value => value.trim()).filter(Boolean)) {
      const nested = /^npm run ([\w:-]+)$/.exec(command);
      if (nested) expand(nested[1]);
      else if (!seen.has(command)) { commandArgs(command); seen.add(command); commands.push(command); }
    }
    expanding.delete(name);
  }
  for (const name of names) expand(name);
  return commands;
}
function killTree(child) {
  if (!child.pid || child.exitCode !== null) return;
  if (process.platform === 'win32') {
    const killer = spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    killer.on('error', () => child.kill());
  } else {
    try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
  }
}
export function runCommand(command, { cwd = root, timeoutMs = 600000, env = process.env, stdio = 'inherit' } = {}) {
  const [exe, args] = commandArgs(command, cwd), started = performance.now();
  return new Promise(resolveResult => {
    let timedOut = false, settled = false, timer;
    const child = spawn(exe, args, { cwd, env, stdio, shell: false, windowsHide: true, detached: process.platform !== 'win32' });
    const finish = (code, signal, error) => {
      if (settled) return;
      settled = true; clearTimeout(timer);
      process.off('SIGINT', stop); process.off('SIGTERM', stop);
      resolveResult({ command, code, signal, error: error?.message ?? null, timedOut, seconds: (performance.now() - started) / 1000 });
    };
    const stop = () => { killTree(child); };
    process.once('SIGINT', stop); process.once('SIGTERM', stop);
    child.once('error', error => finish(null, null, error));
    child.once('close', (code, signal) => finish(code, signal));
    timer = setTimeout(() => { timedOut = true; killTree(child); }, timeoutMs);
  });
}
export async function checkChain(argv = process.argv.slice(2), { cwd = root, scripts, log = console.log } = {}) {
  scripts ??= JSON.parse(readFileSync(resolve(cwd, 'package.json'), 'utf8')).scripts;
  const names = [], selection = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--from' || argv[i] === '--only') {
      const key = argv[i].slice(2), value = argv[++i];
      if (!value || value.startsWith('--')) throw Error(`--${key} requires a command substring or one-based index`);
      selection[key] = value;
    } else if (argv[i].startsWith('--')) throw Error(`Unknown option ${argv[i]}`);
    else names.push(argv[i]);
  }
  if (!names.length) throw Error('Specify one or more check script names');
  let commands = expandChecks(scripts, names);
  const partial = Object.keys(selection).length > 0;
  function select(value) {
    if (/^[1-9]\d*$/.test(value)) {
      const index = Number(value) - 1;
      if (index < commands.length) return index;
    }
    const matches = commands.map((command, index) => command.includes(value) ? index : -1).filter(index => index >= 0);
    if (matches.length !== 1) throw Error(`Selection must identify exactly one command: ${value} (${matches.length} matches)`);
    return matches[0];
  }
  if (selection.from) commands = commands.slice(select(selection.from));
  if (selection.only) commands = [commands[select(selection.only)]];
  const timeoutSeconds = Number(process.env.AAAVS_CHECK_TIMEOUT_S ?? 600);
  if (!Number.isFinite(timeoutSeconds) || timeoutSeconds <= 0) throw Error('AAAVS_CHECK_TIMEOUT_S must be a positive finite number');
  const started = performance.now(), results = [];
  if (partial) log('PARTIAL check chain: selection is not release evidence');
  // A public export has no development corpus and no private material: the reviewed list says which commands cannot run there and why.
  const exportSkips = isPublicExport(cwd) ? JSON.parse(readFileSync(resolve(cwd, 'tools/release/public-export-skips.json'), 'utf8')).skips : [];
  for (let i = 0; i < commands.length; i++) {
    const skip = exportSkips.find(entry => commands[i] === entry.command);
    if (skip) {
      log(`SKIPPED public export: ${commands[i]} (${skip.why})`);
      results.push({ command: commands[i], code: 0, signal: null, error: null, timedOut: false, seconds: 0, skipped: true });
      continue;
    }
    log(`CHECK [${i + 1}/${commands.length}] ${commands[i]}`);
    const result = await runCommand(commands[i], { cwd, timeoutMs: timeoutSeconds * 1000 }); results.push(result);
    if (result.timedOut) log(`TIMEOUT ${result.command} after ${result.seconds.toFixed(2)} s`);
    if (result.code !== 0 || result.error || result.timedOut) {
      log(`FAILED code=${result.code} signal=${result.signal ?? '-'} error=${result.error ?? '-'} after ${result.seconds.toFixed(2)} s`);
      break;
    }
    log(`ok ${result.seconds.toFixed(2)} s`);
  }
  log('Slowest commands:');
  for (const result of [...results].sort((a, b) => b.seconds - a.seconds).slice(0, 10)) log(`${result.seconds.toFixed(2)} s  ${result.command}`);
  const passed = results.length === commands.length && results.every(result => result.code === 0 && !result.error && !result.timedOut);
  const seconds = (performance.now() - started) / 1000;
  log(`${passed ? 'PASS' : 'FAIL'} ${partial ? 'PARTIAL ' : ''}check chain: ${results.length}/${commands.length} unique commands, ${seconds.toFixed(2)} s; tsc ${results.filter(result => result.command.startsWith('tsc ')).length} time(s)`);
  return { passed, partial, seconds, results, planned: commands.length };
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { const result = await checkChain(); process.exitCode = result.passed ? 0 : 1; }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
