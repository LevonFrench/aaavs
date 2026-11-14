// Usage: node jp-coverage.mjs <file...>  - fails if any CJK/kana/fullwidth character in the files is missing from the bundled JP subset fonts.
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
const cmap = new Set(JSON.parse(readFileSync(new URL('./jp-cmap.json', import.meta.url), 'utf8')));
const isJp = (c) => (c >= 0x3000 && c <= 0x30ff) || (c >= 0x3400 && c <= 0x9fff) || (c >= 0xff00 && c <= 0xffef) || (c >= 0xf900 && c <= 0xfaff);
const sourceDir = fileURLToPath(new URL('../src/shows/nerv/', import.meta.url));
const files = process.argv.slice(2);
if (!files.length) files.push(...readdirSync(sourceDir).filter(name => name.endsWith('.ts')).map(name => join(sourceDir, name)));
let bad = 0;
for (const f of files) {
  const s = readFileSync(f, 'utf8'); const miss = new Map();
  for (const ch of s) { const c = ch.codePointAt(0); if (isJp(c) && !cmap.has(c)) miss.set(ch, (miss.get(ch) ?? 0) + 1); }
  if (miss.size) { bad++; console.log(`MISSING in ${f}: ${[...miss.keys()].join('')}`); }
}
console.log(bad ? `JP coverage FAIL: ${bad} file(s)` : `JP coverage PASS: ${files.length} source files, bundled subset cmap`); process.exit(bad ? 1 : 0);
