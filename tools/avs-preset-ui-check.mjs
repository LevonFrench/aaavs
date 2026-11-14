import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const ui = readFileSync(resolve(root, 'src/ui.ts'), 'utf8');
const css = readFileSync(resolve(root, 'src/ui.css'), 'utf8');
const main = readFileSync(resolve(root, 'src/main.ts'), 'utf8');
const avsEditor = readFileSync(resolve(root, 'src/avs-editor.ts'), 'utf8');
const avsEditorCss = readFileSync(resolve(root, 'src/avs-editor.css'), 'utf8');
let assertions = 0;

function assert(condition, label) {
  assertions++;
  if (!condition) throw new Error(`avs-preset-ui-check: ${label}`);
}

for (const selector of [
  'this.avsPresetSelect',
  'this.localAvsPresetSelect',
  'this.personalAvsPresetSelect',
]) {
  assert(ui.includes(`presetPicker(randomButton, ${selector})`)
    || ui.includes(`presetPicker(this.personalAvsRandomButton, ${selector})`),
  `random action is immediately left of ${selector}`);
}
assert(ui.includes('picker.append(this.personalAvsAddButton)'), 'My AVS + action is adjacent to its selector');
assert(ui.includes('picker.append(this.personalAvsRemoveButton)'), 'My AVS delete action is adjacent to its selector');
assert(ui.includes("classList.add('is-destructive')"), 'delete has a restrained destructive state');
assert(ui.includes('this.personalAvsAddButton.disabled = !this.personalAvsCanAdd'), 'add is disabled without an editable AVS preset');
assert(ui.includes('this.personalAvsRemoveButton.disabled = !hasSelection'), 'delete is disabled without a selected personal preset');
assert(ui.includes('this.personalAvsRandomButton.disabled = !hasPresets'), 'personal random is disabled for an empty bank');
assert(ui.includes("crypto.getRandomValues(entropy)"), 'random selection uses the browser entropy source');
assert(main.includes('onAddPersonalAvsPreset: addCurrentAvsToPersonalBank'), 'My AVS + is wired to serialized editor persistence');
assert(main.includes('await PERSONAL_AVS_BANK.remove(id)'), 'My AVS delete is wired to persistent removal');
const addStart = main.search(/async function addCurrentAvsToPersonalBank\(\)(?:: Promise<void>)? \{/);
const relativeAddEnd = addStart >= 0 ? main.slice(addStart).search(/\r?\n}\r?\n/) : -1;
const addEnd = relativeAddEnd >= 0 ? addStart + relativeAddEnd : -1;
const addBody = main.slice(addStart, addEnd);
assert(addStart >= 0 && addEnd > addStart, 'My AVS add handler is present');
assert(addBody.includes('await PERSONAL_AVS_BANK.put('), 'My AVS add persists serialized bytes');
assert(addBody.includes("AVS_PRESET_SOURCES.invalidate('personal')"), 'My AVS add refreshes the shared personal source');
assert(addBody.includes('await refreshPersonalAvsBank(true)'), 'My AVS add refreshes favorites in every consumer');
assert(!addBody.includes('activeAvsLiveBank ='), 'adding a favorite does not change the active source bank');
assert(!addBody.includes('activeAvsCatalogId ='), 'adding a favorite does not change the active preset');
assert(!addBody.includes('avsLiveDirector.setBank('), 'adding a favorite does not re-arm auto against My AVS');
assert(!addBody.includes('ui.setAvsPresetSelection('), 'adding a favorite does not change any preset selector');
assert(main.includes("avsLiveDirector.setBank(bundledAvsLiveBank, '', avsBarPosition())"), 'initial bundled bank is registered with the live director');
assert(!ui.includes('AAAVS remixes'), 'obsolete AAAVS remix bank is absent from the shipped picker');
assert(!ui.includes('Random AAAVS remix'), 'obsolete AAAVS random action is absent');
assert(!main.includes('onExitToNative: exitAvsEditorToNative'), 'AVS workbench has no misleading native-layer escape');
assert(main.includes('loadAvsCatalogEntry(initialAvsPreset, bundledAvsLiveBank)'), 'normal startup enters the real AVS catalog');
assert(main.includes('avsLive: () => ({'), 'loopback QA exposes live director state');
assert(css.includes('.ui-preset-picker { display: grid; grid-template-columns: auto minmax(0, 1fr) auto auto;'), 'picker layout preserves action/select ordering');
assert(css.includes('width: min(62rem, calc(100vw - 2.5rem));'), 'drawer has one stable desktop width');
assert(css.includes('.ui-list[hidden] { display: none; }'), 'native layer list cannot override replace-mode hiding');
assert(!css.includes('#aaavs-ui.is-avs-editor {\n  width:'), 'AVS mode does not change drawer width');
assert(css.includes('@media (max-width: 420px)'), 'preset controls have a narrow-panel layout');
assert(ui.includes("'ui-legend ui-sr-only', 'live transport'"), 'transport legend is available to assistive tech but not visible');
assert(ui.includes("const dt = el('dt', 'ui-sr-only', label)"), 'transport readout labels are visually hidden');
assert(css.includes('.ui-transport-section {\n  display: grid;'), 'transport owns one command-strip grid');
assert(css.includes('grid-template-columns: minmax(4.8rem, .82fr)'), 'transport information and actions share one desktop row');
assert(css.includes('.ui-transport-controls {\n  display: contents;'), 'transport buttons participate in the same row as readouts');
assert(avsEditor.includes('private workbenchCollapsed = false'), 'AVS workbench collapse state is retained across editor renders');
assert(avsEditor.includes("collapse.setAttribute('aria-expanded', String(!this.workbenchCollapsed))"), 'AVS collapse control exposes its state');
assert(avsEditorCss.includes('.avs-editor__workbench[hidden] { display: none; }'), 'collapsed AVS workbench leaves only its summary header');

console.log(`avs-preset-ui-check: PASS (${assertions} assertions)`);
