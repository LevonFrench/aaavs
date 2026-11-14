// Release evidence: clean source, CPU checks/builds, a public source clone with
// reused locked dependencies, then the explicitly allowlisted Windows package.
// The takeover forbids npm install/ci/update. A fresh dependency install is NOT
// claimed; the reused dependency mode is recorded in every report.
import { appendFileSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertBuildOutputPath, cleanBuildOutput } from './clean-build-output.mjs';
import { expandChecks } from './check-chain.mjs';
import { nativeSrc } from './native-src.mjs';
import { verifyReleasePackageEvidence } from './release-evidence.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
if (argv.length !== 0 && (argv.length !== 2 || argv[0] !== '--expect' || !/^[a-f0-9]{7,40}$/i.test(argv[1]))) throw Error('Only --expect <sha> is supported; partial or recorded runs cannot be release evidence');
const expected = argv.length ? argv[1] : null;
const git = (args, cwd = root) => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true }).trim();
const sha = git(['rev-parse', 'HEAD']);
assertBuildOutputPath(root, '.tmp');
mkdirSync(resolve(root, '.tmp'), { recursive: true });
const logfile = resolve(root, `.tmp/release-verify-${sha}.log`), summaryFile = logfile.replace(/\.log$/, '.json');
if (existsSync(logfile) || existsSync(summaryFile)) throw Error(`Evidence for ${sha} already exists; preserve it and use a new candidate commit`);
const report = { sha, started: new Date().toISOString(), passed: false, dependencyMode: 'fresh source clone with existing locked node_modules junction; no install performed', freshDependencyInstallVerified: false, stages: [] };
const started = performance.now();
function log(line) { console.log(line); appendFileSync(logfile, line + '\n'); }
function save() { writeFileSync(summaryFile, JSON.stringify(report, null, 2) + '\n'); }
const stageLimit = Number(process.env.AAAVS_RELEASE_STAGE_TIMEOUT_S ?? 21600) * 1000;
if (!Number.isFinite(stageLimit) || stageLimit <= 0) throw Error('AAAVS_RELEASE_STAGE_TIMEOUT_S must be positive');
async function execute(executable, args, { cwd = root, env = process.env } = {}) {
  let output = '', timedOut = false;
  const child = spawn(executable, args, { cwd, env, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
  const capture = data => { const text = data.toString(); output += text; appendFileSync(logfile, text); process.stdout.write(text); };
  child.stdout.on('data', capture); child.stderr.on('data', capture);
  const stop = () => {
    if (!child.pid || child.exitCode !== null) return;
    if (process.platform === 'win32') { const killer = spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }); killer.on('error', () => child.kill()); }
    else { try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); } }
  };
  const timer = setTimeout(() => { timedOut = true; stop(); }, stageLimit);
  let interrupted = false;
  const cancel = () => { interrupted = true; stop(); };
  process.once('SIGINT', cancel); process.once('SIGTERM', cancel);
  try {
    const code = await new Promise((yes, no) => { child.once('error', no); child.once('close', yes); });
    if (code !== 0 || timedOut || interrupted) throw Error(`Command failed: ${executable} ${args.join(' ')}; code=${code}, timeout=${timedOut}, interrupted=${interrupted}`);
    return output;
  } finally { clearTimeout(timer); process.off('SIGINT', cancel); process.off('SIGTERM', cancel); }
}
const node = (args, options) => execute(process.execPath, args, options);
async function stage(name, fn) {
  const start = performance.now(), record = { name, passed: false, seconds: 0 }; report.stages.push(record); save(); log(`STAGE ${name}`);
  try { await fn(); record.passed = true; }
  catch (error) { record.error = error.message; throw error; }
  finally { record.seconds = (performance.now() - start) / 1000; log(`${record.passed ? 'ok' : 'FAILED'} ${name}: ${record.seconds.toFixed(2)} s`); save(); }
}
function sourceEnv(fresh = false) {
  const env = { ...process.env, AAAVS_PRIVATE_COLLECTION: '0', AAAVS_REQUIRE_PRIVATE_COLLECTION: '0', AAAVS_CHECK_TIMEOUT_S: process.env.AAAVS_CHECK_TIMEOUT_S ?? '3600' };
  delete env.AAAVS_NAME_OVERLAY; delete env.AAAVS_SHOW_PACKS;
  // A clone does not inherit local Git identity; preserve the source privacy scan identity
  // in the child environment only, never in clone configuration, logs, or receipts.
  env.AAAVS_PRIVACY_OWNER_EMAIL = process.env.AAAVS_PRIVACY_OWNER_EMAIL || git(['config', '--get', 'user.email']);
  env.AAAVS_NATIVE_SRC = fresh ? resolve(root, '.tmp/no-native-sources') : nativeSrc();
  env.AAAVS_REQUIRE_NATIVE = fresh ? '0' : '1';
  env.AAAVS_REQUIRE_DIST = '1';
  return env;
}
function clean(cwd) {
  cleanBuildOutput(cwd, 'dist');
}
async function buildAll(cwd, env) {
  const scripts = JSON.parse(readFileSync(resolve(cwd, 'package.json'), 'utf8')).scripts;
  for (const cmd of expandChecks(scripts, ['build', 'build:mpc'])) {
    if (!cmd.startsWith('node ')) throw Error(`Build must use source tools, not shell commands: ${cmd}`);
    // Current build tools take no arguments; fail rather than approximating shell parsing.
    const parts = cmd.split(' '); if (parts.some(part => /["']/.test(part))) throw Error(`Unsupported build arguments: ${cmd}`);
    await node(parts.slice(1), { cwd, env });
  }
  const embeddedBmps = text => text.match(/(?:\.\/)?avs\/[^\s"'`]+\.bmp/g) ?? [];
  if (!embeddedBmps(readFileSync(resolve(cwd, 'dist/avs-render.worker.js'), 'utf8')).length) throw Error('Development Studio lost bundled bitmap references');
  if (embeddedBmps(readFileSync(resolve(cwd, 'dist/mpc/avs-render.worker.js'), 'utf8')).length) throw Error('MPC unexpectedly embeds bundled bitmaps');
  await node(['tools/check-public-names.mjs', '--dist'], { cwd, env });
}
function skips(output) { return output.split(/\r?\n/).filter(line => /^SKIPPED\b/.test(line) || (/\bskipped\b/i.test(line) && !/^PASS native conformance/.test(line))).map(line => line.trim()).sort(); }
try {
  await stage('0 preconditions', async () => {
    if (expected && !sha.startsWith(expected)) throw Error(`Expected ${expected}, got ${sha}`);
    if (git(['status', '--porcelain'])) throw Error('Release candidate working tree must be clean');
    const [major, minor] = process.versions.node.split('.').map(Number);
    if (major < 22 || (major === 22 && minor < 18)) throw Error('Node 22.18 or newer is required');
    const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')), lock = JSON.parse(readFileSync(resolve(root, 'package-lock.json'), 'utf8'));
    for (const name of Object.keys({ ...pkg.dependencies, ...pkg.devDependencies })) {
      const installed = JSON.parse(readFileSync(resolve(root, 'node_modules', name, 'package.json'), 'utf8'));
      if (installed.version !== lock.packages[`node_modules/${name}`]?.version) throw Error(`Installed dependency differs from lock: ${name}`);
    }
    const golden = createHash('sha256').update(readFileSync(resolve(root, 'tools/avs-corpus-hashes.json'))).digest('hex');
    if (golden !== 'a654a1cd7c473378895a804c58f9b54540d35f974c3dec999c5a22122b218884') throw Error('AVS golden hashes changed');
    git(['diff', '--exit-code', 'd922b1a', '--', 'tools/avs-corpus-hashes.json']);
    const reviewedSkips = JSON.parse(readFileSync(resolve(root, 'tools/release/public-mode-skips.json'), 'utf8'));
    if (!Array.isArray(reviewedSkips) || !reviewedSkips.length || reviewedSkips.some(line => typeof line !== 'string')) throw Error('A reviewed public-mode SKIPPED baseline is required');
    await node(['tools/check-release-meta.mjs']);
    report.version = pkg.version; report.node = process.version; report.goldens = golden;
    log('Dependency mode: existing locked dependencies reused. npm install/ci/update deliberately not run.');
  });
  const env = sourceEnv();
  report.checkTimeoutSeconds = Number(env.AAAVS_CHECK_TIMEOUT_S);
  log(`Per-command CPU timeout: ${env.AAAVS_CHECK_TIMEOUT_S} s (release mode; check-chain standalone default remains 600 s)`);
  await stage('1 clean outputs', async () => clean(root));
  // The privacy scan gates a release only: everyday `npm run check` leaves it out.
  await stage('2 static checks', async () => { await node(['tools/check-chain.mjs', 'check:static', 'check:privacy'], { env }); });
  await stage('3 builds and public labels', async () => buildAll(root, env));
  await stage('4 full owner CPU chain', async () => {
    const output = await node(['tools/check-chain.mjs', 'check:fast', 'check:corpus', 'check:mpc'], { env });
    if (/^SKIPPED native conformance:/m.test(output)) throw Error('Owner-mode native conformance was skipped');
    report.ownerSkips = skips(output);
  });
  await stage('5 fresh public source clone', async () => {
    const fresh = resolve(root, `.tmp/aaavs-fresh-${sha}`); if (existsSync(fresh)) throw Error('Fresh clone path already exists; preserve old evidence');
    await execute('git', ['clone', '--no-hardlinks', '--no-checkout', root, fresh]);
    await execute('git', ['checkout', '--detach', sha], { cwd: fresh });
    if (existsSync(resolve(fresh, 'avs presets'))) throw Error('Fresh source unexpectedly contains a preset collection');
    symlinkSync(realpathSync(resolve(root, 'node_modules')), resolve(fresh, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
    const freshEnv = sourceEnv(true);
    await node(['tools/install-release-collection.mjs', 'avs presets', '--if-missing'], { cwd: fresh, env: freshEnv });
    if (lstatSync(resolve(fresh, 'avs presets')).isSymbolicLink()) throw Error('Public setup produced a linked collection');
    clean(fresh);
    await node(['tools/check-chain.mjs', 'check:static', 'check:privacy'], { cwd: fresh, env: freshEnv });
    await buildAll(fresh, freshEnv);
    const output = await node(['tools/check-chain.mjs', 'check:fast', 'check:corpus', 'check:mpc'], { cwd: fresh, env: freshEnv });
    report.freshSkips = skips(output); report.freshSource = fresh;
    const expectedSkips = JSON.parse(readFileSync(resolve(root, 'tools/release/public-mode-skips.json'), 'utf8'));
    if (JSON.stringify(report.freshSkips) !== JSON.stringify([...expectedSkips].sort())) throw Error('Fresh-source SKIPPED set differs from the reviewed list');
  });
  await stage('6 release package', async () => { await node(['tools/build-release.mjs', '--version', report.version], { env }); });
  await stage('7 extracted package verification', async () => {
    const { receipt, extractedPath } = verifyReleasePackageEvidence({ root, version: report.version, commit: sha });
    await node(['tools/check-release-package.mjs', extractedPath], { env });
    report.package = receipt;
  });
  if (git(['rev-parse', 'HEAD']) !== sha || git(['status', '--porcelain'])) throw Error('Candidate changed during verification');
  report.passed = true; report.seconds = (performance.now() - started) / 1000;
  log(`PASS release:verify ${sha} in ${report.seconds.toFixed(2)} s`);
} catch (error) {
  report.error = error.message; report.seconds = (performance.now() - started) / 1000;
  log(`FAIL release:verify ${sha}: ${error.message}`); process.exitCode = 1;
} finally { report.finished = new Date().toISOString(); save(); }
