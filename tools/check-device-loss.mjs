import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const root = fileURLToPath(new URL('..', import.meta.url));
const bundled = await build({
  entryPoints: [join(root, 'src/gpu-loss.ts')],
  bundle: true,
  format: 'esm',
  platform: 'node',
  write: false,
});
const moduleUrl = 'data:text/javascript;base64,' + Buffer.from(bundled.outputFiles[0].text).toString('base64');
const { createGpuLossState, gpuLossGuidance, installGpuLossNotice, watchGpuDeviceLoss } = await import(moduleUrl);
let checks = 0;
const check = (value, message) => { assert.ok(value, message); checks++; };
const same = (a, b, message) => { assert.deepEqual(a, b, message); checks++; };

const state = createGpuLossState();
check(!state.lost && state.info === null, 'state begins active');
let calls = 0;
const unsubscribe = state.subscribe((info) => { calls++; same(info.reason, 'unknown', 'sanitized reason reaches observer'); });
check(state.markLost('unknown', 'adapter removed'), 'first loss is accepted');
check(state.lost, 'loss becomes terminal');
check(!state.markLost('destroyed', 'later message'), 'later loss notifications cannot replace the first');
same(state.info, { reason: 'unknown', message: 'adapter removed' }, 'first loss remains stable');
same(calls, 1, 'observers receive one loss notification');
unsubscribe();
let late = null;
state.subscribe((info) => { late = info; });
same(late, state.info, 'late subscribers receive current failure immediately');
check(Object.isFrozen(state.info), 'loss detail is immutable');

let resolveDeviceLost;
const fakeDevice = { lost: new Promise((resolve) => { resolveDeviceLost = resolve; }) };
const watchedState = createGpuLossState(), diagnostics = [];
watchGpuDeviceLoss(fakeDevice.lost, watchedState, (message) => diagnostics.push(message));
check(!watchedState.lost, 'fake device remains active before its lost promise resolves');
resolveDeviceLost({ reason: 'destroyed', message: 'adapter removed' });
await Promise.resolve();
await Promise.resolve();
check(watchedState.lost, 'fake device loss promise reaches shared latch');
same(watchedState.info.reason, 'destroyed', 'device reason is preserved');
same(diagnostics.length, 1, 'device loss is diagnosed once');

const bounded = createGpuLossState();
bounded.markLost('  device\nremoved\u0000  ', 'x'.repeat(400));
same(bounded.info.reason, 'device removed', 'reason is normalized');
same(bounded.info.message.length, 160, 'message length is bounded');
check(gpuLossGuidance(state.info, 'studio').includes('Editing and saving remain available'), 'Studio guidance preserves editor controls');
check(gpuLossGuidance(state.info, 'studio').includes('Save your edits, then reload'), 'Studio guidance preserves edits before recovery');
check(gpuLossGuidance(state.info, 'projector').includes('reload this projector window'), 'projector guidance is local and manual');

const makeNotice = () => ({
  id: '', hidden: true, textContent: '', style: { cssText: '' }, attributes: {},
  setAttribute(key, value) { this.attributes[key] = value; },
});
let node = null, appended = 0;
const doc = {
  getElementById(id) { return node?.id === id ? node : null; },
  createElement(tag) { check(tag === 'div', 'notice uses a simple DOM element'); node = makeNotice(); return node; },
  body: { append(value) { appended++; same(value, node, 'notice attaches to requested document'); } },
};
const notice = installGpuLossNotice(state, 'studio', doc);
check(!notice.hidden && notice.textContent.includes('Graphics preview stopped'), 'already-lost state shows notice immediately');
same(notice.attributes.role, 'alert', 'notice is announced accessibly');
check(notice.style.cssText.includes('pointer-events:none'), 'notice does not block editing controls');
same(appended, 1, 'one notice node is installed');
same(installGpuLossNotice(state, 'projector', doc), notice, 'notice installer reuses an existing node');

const main = await readFile(join(root, 'src/main.ts'), 'utf8');
const mainGpuGate = main.indexOf('// A lost device is a one-way stop for the GPU lane');
check(main.includes("installGpuLossNotice(gpu.loss, 'studio')"), 'Studio subscribes to visible loss guidance');
check(mainGpuGate > 0 && mainGpuGate < main.indexOf('timer.beginFrame();', mainGpuGate), 'Studio returns before GPU command encoding');
check(main.indexOf('if (avsWorkerRenderer?.active || avsRuntime)') < mainGpuGate, 'Studio retains the independent AVS presentation branch');

const projector = await readFile(join(root, 'src/projector-window.ts'), 'utf8');
const projectorRender = projector.indexOf('function renderFrameUnchecked');
const avsBranch = projector.indexOf('if (avsWorkerRenderer?.active)', projectorRender);
const avsEnd = projector.indexOf('if (gpu.loss.lost)', avsBranch);
const noPreset = projector.indexOf('if (!preset || !plan)', avsEnd);
const commandEncoder = projector.indexOf('device.createCommandEncoder()', noPreset);
check(projector.includes("installGpuLossNotice(gpu.loss, 'projector')"), 'projector subscribes to visible loss guidance');
check(avsBranch > 0 && avsEnd > avsBranch && noPreset > avsEnd && commandEncoder > noPreset, 'projector preserves AVS branch and guards native encode/submit');
check(projector.includes('if (!gpu.loss.lost) throw error;'), 'projector only absorbs exceptions after confirmed device loss');

console.log('GPU device-loss latch, bounded guidance, DOM notice and Studio/projector no-submit guards PASS (' + checks + ' assertions; CPU only).');
