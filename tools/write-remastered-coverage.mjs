// Writes .local/reviews/remastered/COVERAGE.md (or the path given as the first argument) from
// .local/remastered/coverage.json (tools/check-remastered-coverage.mjs) and the
// live catalogue. "Installed" comes from the catalogue, never from eligibility.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { resolve, join, dirname } from 'node:path';
import { describeSkipped } from './remastered-skipped.mjs';
const root = resolve(import.meta.dirname, '..');
const coverage = JSON.parse(readFileSync(join(root, '.local/remastered/coverage.json'), 'utf8'));
const catalog = JSON.parse(readFileSync(join(root, 'avs presets/catalog/presets.json'), 'utf8'));
const installed = new Map(catalog.presets.filter(p => p.remastered).map(p => [p.remastered.sourceSha256, p.remastered]));
const cell = value => String(value).replaceAll('|', '\\|').replaceAll('\n', ' ');
const lanes = selection => [
  selection?.exactDynamicMovementPaths?.length ? 'exact-dm=' + selection.exactDynamicMovementPaths.join(',') : '',
  selection?.gridDynamicMovementPaths?.length ? 'grid-dm=' + selection.gridDynamicMovementPaths.join(',') : '',
  selection?.exactMovementPaths?.length ? 'exact-mv=' + selection.exactMovementPaths.join(',') : '',
].filter(Boolean).join(' ');
const avs = coverage.rows.filter(row => row.source.toLowerCase().endsWith('.avs'));
const done = avs.filter(row => installed.has(row.sha256)).length;
let out = '# REMASTERED coverage\n\nGenerated ' + new Date().toISOString() + '. ' + done + ' of ' + avs.length
  + ' AVS originals are installed; ' + (avs.length - done) + ' are pending. Original order within each rating is newest source mtime first.'
  + ' Static eligibility is not performance or visual acceptance. A lane in the State column is the lane'
  + ' selection in the installed marker; in the blockers column it is a proposal the remaining blockers assume.'
  + ' "Not drawn in AAAVS" names components the classic engine has no handler for: the original plays without them'
  + ' in AAAVS, and the remaster skips the same ones (' + avs.filter(row => row.skippedComponents).length + ' originals).\n\n';
for (const rating of [3, 4, 5]) {
  out += '## ' + rating + ' stars\n\n| Original | Source hash | State | Remaining blockers |\n| --- | --- | --- | --- |\n';
  for (const row of coverage.rows.filter(p => p.rating === rating)) {
    const marker = installed.get(row.sha256);
    // The skip list comes from the gate's fresh scan of the original; an installed record carries the same list.
    const skipped = row.skippedComponents ? '; not drawn in AAAVS: ' + describeSkipped(row.skippedComponents) : '';
    if (marker && JSON.stringify(marker.skippedComponents ?? []) !== JSON.stringify(row.skippedComponents ?? []))
      throw Error('Catalogue record and gate disagree on the skipped components of ' + row.name + ' (' + row.sha256.slice(0, 8) + ')');
    const state = (marker ? ('Installed' + (lanes(marker) ? ' (' + lanes(marker) + ')' : ''))
      : row.eligible ? 'Eligible; acceptance pending' : 'Pending') + skipped;
    const proposal = !marker && row.lanes ? 'With ' + lanes(row.lanes) + (row.reasons.length ? ': ' : '') : '';
    out += `| ${cell(row.name)} | ${row.sha256.slice(0, 8)} | ${state} | ${cell(marker ? '' : proposal + row.reasons.join('; '))} |\n`;
  }
  out += '\n';
}
out += 'Source: .local/remastered/coverage.json\n';
const target = process.argv[2] ? resolve(process.argv[2]) : join(root, '.local/reviews/remastered/COVERAGE.md');
mkdirSync(dirname(target), { recursive: true });
writeFileSync(target, out);
console.log('Wrote ' + target);
console.log(done + ' installed, ' + (avs.length - done) + ' pending');
