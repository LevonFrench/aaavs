import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, extname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const PLATE_TEXT_EXCEPTIONS = Object.freeze(['src/shows/nerv/**', 'src/nerv-scenes.ts']);
const SOURCE_PATH_EXCEPTIONS = Object.freeze([
  'nerv-presets/**', 'src/shows/nerv/**', 'src/nerv-scenes.ts', 'src/nerv-render.worker.ts',
  'src/nerv-preset.ts', 'src/nerv-legacy-render.ts',
]);
const LEGAL_ATTRIBUTION = Object.freeze({
  'THIRD-PARTY-NERV.txt': Object.freeze([
    'https://github.com/bizarro/evangelion',
    'adapted into the Evangelion video',
  ]),
  'THIRD-PARTY-NOTICES.md': Object.freeze([
    'The NERV adaptation',
    'THIRD-PARTY-NERV.txt',
    'NERV show port',
    'https://github.com/bizarro/evangelion',
  ]),
});
const TERMS = Object.freeze([
  { label: 'Pokemon', re: /\bpokemon\b/i }, { label: 'Mario', re: /\bmario\b/i },
  { label: 'Zelda', re: /\bzelda\b/i }, { label: 'Castlevania', re: /\bcastlevania\b/i },
  { label: 'Resident Evil', re: /\bresident[ _-]evil\b/i }, { label: 'Street Fighter', re: /\bstreet[ _-]fighter\b/i },
  { label: 'Mega Man', re: /\bmega[ _-]?man\b/i }, { label: 'Metroid', re: /\bmetroid\b/i },
  { label: 'Nintendo', re: /\bnintendo\b/i }, { label: 'Konami', re: /\bkonami\b/i },
  { label: 'Evangelion', re: /\b(?:neon genesis )?evangelion\b/i }, { label: 'Gehirn', re: /\bgehirn\b/i },
  { label: 'Japanese Evangelion title', re: /新世紀エヴァンゲリオン|エヴァンゲリオン/ },
  { label: 'Shinji Ikari', re: /\bshinji(?: ikari)?\b/i }, { label: 'Rei Ayanami', re: /\brei(?: ayanami)?\b/i },
  { label: 'Asuka Langley', re: /\basuka(?: langley)?\b/i }, { label: 'Misato Katsuragi', re: /\bmisato(?: katsuragi)?\b/i },
  { label: 'Gendo Ikari', re: /\bgendo(?: ikari)?\b/i }, { label: 'Ritsuko Akagi', re: /\britsuko(?: akagi)?\b/i },
  { label: 'NERV display form', re: /\bNERV\b/ }, { label: 'EVA display form', re: /\bEVA(?:-0\d)?\b/ },
  { label: 'MAGI display form', re: /\bMAGI\b/ }, { label: 'LCL display form', re: /\bLCL\b/ },
  { label: 'SEELE display form', re: /\bSEELE\b/ }, { label: 'MAGI core name', re: /\b(?:MELCHIOR|BALTHASAR|CASPER)-?\d?\b/ },
  { label: 'Tokyo-3', re: /\bTOKYO-?3\b/i }, { label: 'AT Field', re: /\bAT[ -]Field\b/i },
]);
const NOMINATIVE_ALLOWLIST = Object.freeze(['Winamp', 'Spotify', 'Ko-fi', 'MPC-HC', 'Windows', 'Neo Geo', 'NES', 'Genesis', 'Saturn', 'PlayStation']);
const TEXT_EXT = new Set(['.js', '.mjs', '.cjs', '.json', '.html', '.css', '.svg', '.txt', '.md', '.avs', '.nerv', '.hud', '.show', '.ts', '.tsx', '.wgsl', '.glsl', '.xml', '.yml', '.yaml', '.toml', '.csv', '.map', '.properties', '.bat', '.ps1', '.sh', '.py', '.c', '.h', '.cpp']);
const JS_EXT = /\.(?:[cm]?js|[cm]?ts|tsx|jsx)$/i;
// Classic AVS files start with one of two Nullsoft headers (0.2 and the older 0.1); the REMASTERED set carries both.
const AVS_BINARY_MAGICS = ['0.2', '0.1'].map(version => Buffer.concat([Buffer.from(`Nullsoft AVS Preset ${version}`), Buffer.from([0x1a])]));
function normalize(p) { return p.split(sep).join('/').replace(/^\.\//, ''); }
function phraseRanges(text, phrase) {
  const ranges = [];
  for (let at = text.indexOf(phrase); at >= 0; at = text.indexOf(phrase, at + phrase.length)) ranges.push([at, at + phrase.length]);
  return ranges;
}
function attributionRanges(rel, text) {
  const phrases = LEGAL_ATTRIBUTION[normalize(rel)] ?? [];
  return [...phraseRanges(text, 'THIRD-PARTY-NERV.txt'), ...phrases.flatMap(phrase => phraseRanges(text, phrase))];
}
function termsIn(text, rel = '') {
  const out = [], allowed = attributionRanges(rel, text);
  for (const term of TERMS) {
    const matcher = new RegExp(term.re.source, `${term.re.flags}g`);
    for (const match of text.matchAll(matcher)) {
      const end = match.index + match[0].length;
      if (allowed.some(([start, finish]) => match.index >= start && end <= finish)) continue;
      out.push({ term: term.label, match: match[0], index: match.index });
    }
  }
  return out;
}
function sourceMarkers(text, source) {
  const markers = [];
  for (const statement of source.statements) {
    for (const comment of ts.getLeadingCommentRanges(text, statement.getFullStart()) ?? []) {
      if (comment.kind !== ts.SyntaxKind.SingleLineCommentTrivia) continue;
      const marker = /^\/\/\s+((?:\.\.\/|\.\/|[\w@.-]+\/)[^\s]*\.(?:[cm]?js|[cm]?ts|tsx|jsx))\s*$/.exec(text.slice(comment.pos, comment.end));
      if (marker) markers.push({ at: comment.pos, source: normalize(marker[1]) });
    }
  }
  return markers;
}
function sectionAt(markers, index) {
  let low = 0, high = markers.length - 1, found = null;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (markers[mid].at <= index) { found = markers[mid].source; low = mid + 1; } else high = mid - 1;
  }
  return found;
}
function codeLiterals(text, fileName) {
  const ext = extname(fileName).toLowerCase();
  const kind = ext === '.tsx' ? ts.ScriptKind.TSX : ext === '.jsx' ? ts.ScriptKind.JSX : ext === '.ts' ? ts.ScriptKind.TS : ts.ScriptKind.JS;
  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, kind);
  if (source.parseDiagnostics.length) throw new Error(`Cannot parse JavaScript text for public-name scan: ${fileName}`);
  const markers = sourceMarkers(text, source), found = [];
  function visit(node) {
    let value;
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)
      || node.kind === ts.SyntaxKind.TemplateHead || node.kind === ts.SyntaxKind.TemplateMiddle || node.kind === ts.SyntaxKind.TemplateTail) value = node.text;
    else if (ts.isJsxText(node)) value = node.text;
    if (value !== undefined) found.push({ value, index: node.getStart(source), section: sectionAt(markers, node.getStart(source)) });
    ts.forEachChild(node, visit);
  }
  visit(source);
  return found;
}
function walkFiles(root, base, out, allFiles = false) {
  const entries = readdirSync(root, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const full = join(root, entry.name), rel = normalize(relative(base, full));
    if (entry.isSymbolicLink()) throw new Error('Refusing linked path in name scan: ' + rel);
    if (entry.isDirectory()) walkFiles(full, base, out, allFiles);
    else if (entry.isFile() && (allFiles || TEXT_EXT.has(extname(entry.name).toLowerCase()))) out.push({ full, rel });
  }
}
function lineOf(text, index) { let line = 1; for (let i = 0; i < index; i++) if (text.charCodeAt(i) === 10) line++; return line; }
function plateException(rel) { return rel === 'src/nerv-scenes.ts' || rel.startsWith('src/shows/nerv/'); }
function sourceFiles(root) {
  const out = [];
  const add = rel => { const full = join(root, ...rel.split('/')); if (existsSync(full) && lstatSync(full).isFile()) out.push({ full, rel }); };
  const walk = rel => { const full = join(root, ...rel.split('/')); if (existsSync(full)) walkFiles(full, root, out); };
  walk('src'); walk('show-presets'); walk('nerv-presets'); walk('presets');
  add('show-assets/fonts/library/fonts.json');
  for (const rel of ['README.md', 'CHANGELOG.md', 'docs/node-editor']) {
    const full = join(root, ...rel.split('/'));
    if (!existsSync(full)) continue;
    if (lstatSync(full).isDirectory()) walkFiles(full, root, out); else add(rel);
  }
  for (const entry of readdirSync(root, { withFileTypes: true })) if (entry.isFile() && entry.name.endsWith('.html')) add(entry.name);
  add('docs/SCENES.md');
  return out.sort((a, b) => a.rel.localeCompare(b.rel));
}
function scanFile(file, mode) {
  const bytes = readFileSync(file.full);
  if (!TEXT_EXT.has(extname(file.rel).toLowerCase())) return [];
  const knownBinary = extname(file.rel).toLowerCase() === '.avs'
    && AVS_BINARY_MAGICS.some(magic => bytes.subarray(0, magic.length).equals(magic));
  if (knownBinary) return [];
  if (bytes.includes(0)) throw new Error(`Cannot scan NUL-containing text candidate: ${file.rel}`);
  let text; try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { throw new Error(`Cannot decode UTF-8 text candidate for public-name scan: ${file.rel}`); }
  if (JS_EXT.test(file.rel)) {
    if (mode === 'source' && file.rel.startsWith('src/') && plateException(file.rel)) return [];
    return codeLiterals(text, file.rel).flatMap(literal => {
      if ((mode === 'dist' || mode === 'package') && literal.section && plateException(literal.section)) return [];
      return termsIn(literal.value, file.rel).map(hit => ({ file: file.rel, line: lineOf(text, literal.index), term: hit.term, match: hit.match }));
    });
  }
  return termsIn(text, file.rel).map(hit => ({ file: file.rel, line: lineOf(text, hit.index), term: hit.term, match: hit.match }));
}
function scanPaths(files) {
  const out = [];
  for (const file of files) {
    for (const hit of termsIn(file.rel, file.rel)) out.push({ file: file.rel, term: hit.term, match: hit.match, path: true });
  }
  return out;
}
function sourcePathException(rel) {
  return SOURCE_PATH_EXCEPTIONS.some(pattern => pattern.endsWith('/**')
    ? rel.startsWith(pattern.slice(0, -2)) : rel === pattern);
}
function failFindings(findings, prefix) {
  if (!findings.length) return;
  const message = findings.slice(0, 30).map(f => '  ' + f.file + (f.line ? ':' + f.line : '') + ': ' + f.term + ' (' + f.match + ')' + (f.path ? ' [path]' : '')).join('\n');
  throw new Error(prefix + '\n' + message + (findings.length > 30 ? '\n  ... ' + (findings.length - 30) + ' more' : ''));
}
export function scanSource(root = ROOT) {
  const files = sourceFiles(resolve(root)).filter(file => !file.rel.startsWith('src/') || /\.tsx?$/.test(file.rel));
  failFindings(files.filter(file => !sourcePathException(file.rel)).flatMap(file =>
    termsIn(file.rel, file.rel).map(hit => ({ file: file.rel, term: hit.term, match: hit.match, path: true }))),
  'Public franchise terms in source paths:');
  failFindings(files.flatMap(file => scanFile(file, 'source')), 'Public franchise terms in source labels:');
  return { files: files.length, exceptions: [...PLATE_TEXT_EXCEPTIONS] };
}
export function scanDist(root = ROOT) {
  const dist = join(resolve(root), 'dist');
  if (!existsSync(dist)) throw new Error('dist directory is absent; run the clean build before --dist');
  const files = [];
  walkFiles(dist, resolve(root), files, true);
  failFindings(files.flatMap(file => scanFile(file, 'dist')), 'Public franchise terms in dist text:');
  return { files: files.length, exceptions: [...PLATE_TEXT_EXCEPTIONS] };
}
export function scanPackage(directory) {
  const base = resolve(directory);
  if (!existsSync(base) || !lstatSync(base).isDirectory() || lstatSync(base).isSymbolicLink()) throw new Error('Package path must be an existing regular directory');
  const files = [];
  walkFiles(base, base, files, true);
  failFindings(scanPaths(files), 'Public franchise terms in package paths:');
  failFindings(files.flatMap(file => scanFile(file, 'package')), 'Public franchise terms in package text:');
  return { files: files.length, exceptions: [...PLATE_TEXT_EXCEPTIONS] };
}
export function checkMode(args = process.argv.slice(2), root = ROOT) {
  const modes = args.filter(arg => ['--source', '--dist', '--package'].includes(arg));
  if (modes.length > 1) throw new Error('Choose only one name scan mode');
  const mode = modes[0] ?? '--source';
  if (mode === '--source') {
    const result = scanSource(root);
    console.log('PASS public-name source scan (' + result.files + ' files)');
    console.log('Frame-text exceptions: ' + result.exceptions.join(', '));
    return;
  }
  if (mode === '--dist') {
    const result = scanDist(root);
    console.log('PASS public-name dist scan (' + result.files + ' files)');
    console.log('Frame-text source sections: ' + result.exceptions.join(', '));
    return;
  }
  const at = args.indexOf('--package'), directory = args[at + 1];
  if (!directory || directory.startsWith('--')) throw new Error('Usage: --package <directory>');
  const result = scanPackage(directory);
  console.log('PASS public-name package scan (' + result.files + ' files)');
  console.log('Frame-text source sections: ' + result.exceptions.join(', '));
}
export { NOMINATIVE_ALLOWLIST };
