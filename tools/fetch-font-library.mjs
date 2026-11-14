// Font library for AAAVS shows, title cards, readouts and lyric layers: a curated set of OFL families fetched from the official Google
// Fonts repository (github.com/google/fonts, ofl/). Idempotent: families already on disk are skipped unless --force.
//
//   node tools/fetch-font-library.mjs [--force]
//
// Writes show-assets/fonts/library/<dir>/ (font files, OFL.txt, METADATA.pb) and show-assets/fonts/library/fonts.json.
// Needs the GitHub CLI (`gh`, logged in) for the directory listings; files come from raw.githubusercontent.com.
// Fonts are never renamed or modified (OFL Reserved Font Names). Families over the size cap are skipped and reported.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'show-assets/fonts/library');
const CAP = 2 * 1024 * 1024;
const force = process.argv.includes('--force');

// [directory in google/fonts/ofl, why it is here]. Grouped by mood; the group name becomes the manifest's first mood tag.
const LIBRARY = {
  // Heavy, wide or tall faces that hold a whole screen on a drop.
  display: [
    ['anton', 'tall condensed impact; the default "one word fills the screen" face'],
    ['bebasneue', 'all-caps condensed; clean titles and section names'],
    ['bigshoulders', 'Chicago-industrial condensed, variable weight and optical size'],
    ['archivoblack', 'heavy grotesk for bold display titles'],
    ['rubikmonoone', 'wide monospaced caps; blocky scoreboard look'],
    ['delagothicone', 'ultra-heavy gothic with Japanese kana'],
    ['bungee', 'vertical-friendly signage caps (also stacks top to bottom)'],
    ['bungeeshade', 'Bungee with a built-in 3D shade layer'],
    ['monoton', 'neon tube inline; club-sign glow'],
    ['unbounded', 'wide rounded geometric, variable weight; modern festival poster'],
    ['climatecrisis', 'variable "year" axis melts the letters; animate it with energy'],
    ['bricolagegrotesque', 'quirky variable grotesk with width and optical size'],
    ['oi', 'absurdly fat display; a single word on a drop'],
    ['syne', 'art-gallery grotesk that gets wild at heavy weights'],
  ],
  // Futurist, HUD and interface faces.
  tech: [
    ['orbitron', 'the sci-fi HUD classic'],
    ['michroma', 'wide Microgramma-style; instrument panels'],
    ['audiowide', 'rounded techno; rave-flyer energy'],
    ['zendots', 'dotted futurist caps'],
    ['tektur', 'angular variable width; mecha HUD'],
    ['chakrapetch', 'squared Thai-Latin tech face'],
    ['saira', 'variable width 50–125: one family from condensed to extended'],
    ['sairastencilone', 'stencilled Saira; warning panels'],
    ['majormonodisplay', 'thin monospaced display with odd lowercase-in-caps'],
    ['spacegrotesk', 'tech grotesk for small UI copy in shows'],
  ],
  // Monospaced faces for counters, BPM, bar.beat, timecode.
  readout: [
    ['spacemono', 'retro-futurist mono'],
    ['jetbrainsmono', 'crisp variable mono; tabular digits'],
    ['sharetechmono', 'terminal readout'],
    ['kodemono', 'variable-weight code mono with character'],
    ['vt323', 'VT320 terminal bitmap'],
    ['handjet', 'variable element shape and grid: LED, dot-matrix and segment readouts from one file'],
  ],
  // Pixel faces for sprite shows (castle, fighting games).
  pixel: [
    ['pressstart2p', 'the 8-bit arcade face'],
    ['silkscreen', 'tiny crisp pixel caps; HUD labels'],
    ['pixelifysans', 'variable-weight pixel sans'],
    ['jersey10', 'chunky sports-jersey pixel numbers'],
    ['micro5', 'micro 5-pixel face for dense HUDs'],
    ['tiny5', 'another 5-pixel face, wider'],
    ['sixtyfour', 'C64-style with variable scanline and bleed axes'],
    ['workbench', 'Amiga-style with a variable scanline axis'],
    ['doto', 'variable dot-matrix; scoreboard lights'],
    ['bitcount', 'variable pixel grid family'],
  ],
  // Blackletter and old-world faces for the castle and horror.
  gothic: [
    ['jacquard24', 'pixel blackletter: dramatic arcade lettering'],
    ['jacquardabastarda9', 'smaller pixel bastarda'],
    ['unifrakturmaguntia', 'proper Fraktur'],
    ['pirataone', 'condensed gothic, readable at speed'],
    ['grenzegotisch', 'variable-weight modern blackletter'],
    ['newrocker', 'metal-band gothic'],
    ['metalmania', 'spiky metal logotype'],
    ['cinzeldecorative', 'Roman inscriptional caps with swashes; title cards'],
    ['imfellenglish', '17th-century print texture'],
  ],
  // Distressed, glitched and hand-made faces.
  grunge: [
    ['nosifer', 'dripping horror'],
    ['creepster', 'B-movie horror'],
    ['rubikglitch', 'built-in scanline glitch cuts'],
    ['rubikwetpaint', 'running paint'],
    ['rubikmicrobe', 'organic microbe texture'],
    ['rubik80sfade', 'striped 80s fade'],
    ['sedgwickavedisplay', 'graffiti tag hand'],
    ['fasterone', 'speed-lined italic racing caps'],
    ['foldit', 'variable-weight folded-paper/ribbon letters'],
  ],
  // COLRv1 colour fonts (gradients inside the glyphs; Chromium draws them, older engines fall back to flat).
  colour: [
    ['nabla', 'isometric 3D colour blocks'],
    ['honk', '3D colour with variable morph and shadow'],
    ['bungeespice', 'Bungee with warm gradient fill'],
  ],
  // High-contrast serifs for title cards and credits.
  serif: [
    ['playfairdisplay', 'high-contrast didone; editorial title cards'],
    ['fraunces', 'soft "wonky" variable serif with optical size'],
    ['instrumentserif', 'condensed elegant serif, italic included'],
    ['bodonimoda', 'variable optical-size Bodoni'],
    ['abrilfatface', 'fat-face poster serif'],
  ],
};
const KEEP_ITALIC = new Set(['instrumentserif']);
// Worth their size: their variable axes are the animation (letters melting, 3D colour morphing).
const OVER_CAP = new Set(['climatecrisis', 'honk']);

const gh = (path) => JSON.parse(execFileSync('gh', ['api', path], { encoding: 'utf8', maxBuffer: 1 << 26 }));
const meta = (pb) => ({
  family: /^name: "([^"]+)"/m.exec(pb)?.[1] ?? '',
  designer: /^designer: "([^"]+)"/m.exec(pb)?.[1] ?? '',
  category: /^category: "([^"]+)"/m.exec(pb)?.[1] ?? '',
  axes: [...pb.matchAll(/axes \{\s*tag: "(\w+)"\s*min_value: (-?[\d.]+)\s*max_value: (-?[\d.]+)/g)].map(([, tag, min, max]) => ({ tag, min: +min, max: +max })),
});

mkdirSync(OUT, { recursive: true });
const manifest = [], skipped = [];
let added = 0;
for (const [mood, families] of Object.entries(LIBRARY)) for (const [dir, why] of families) {
  const dest = join(OUT, dir);
  const listing = gh(`repos/google/fonts/contents/ofl/${dir}`);
  const fonts = listing.filter((f) => /\.(ttf|otf)$/i.test(f.name) && (KEEP_ITALIC.has(dir) || !/italic/i.test(f.name)));
  const variable = fonts.filter((f) => f.name.includes('['));
  const chosen = variable.length ? variable : fonts;
  const total = chosen.reduce((n, f) => n + f.size, 0);
  if (!chosen.length || (total > CAP && !OVER_CAP.has(dir))) { skipped.push(`${dir} (${chosen.length ? `${(total / 1048576).toFixed(1)} MB` : 'no font files'})`); continue; }
  const want = [...chosen, ...listing.filter((f) => f.name === 'OFL.txt' || f.name === 'METADATA.pb')];
  if (!want.some((f) => f.name === 'OFL.txt')) { skipped.push(`${dir} (no OFL.txt)`); continue; }
  mkdirSync(dest, { recursive: true });
  for (const f of want) {
    const file = join(dest, f.name);
    if (!force && existsSync(file) && statSync(file).size === f.size) continue;
    const response = await fetch(f.download_url);
    if (!response.ok) throw new Error(`${f.download_url}: ${response.status}`);
    writeFileSync(file, Buffer.from(await response.arrayBuffer()));
    added += f.size;
  }
  const m = meta(readFileSync(join(dest, 'METADATA.pb'), 'utf8'));
  manifest.push({ id: dir, family: m.family, files: chosen.map((f) => f.name), axes: m.axes, mood: [mood], why, designer: m.designer, category: m.category,
    license: 'OFL-1.1', source: `https://github.com/google/fonts/tree/main/ofl/${dir}`, bytes: total });
  process.stdout.write(`${dir} `);
}
writeFileSync(join(OUT, 'fonts.json'), JSON.stringify(manifest, null, 1) + '\n');
const onDisk = readdirSync(OUT).filter((d) => statSync(join(OUT, d)).isDirectory()).length;
console.log(`\nfont library: ${manifest.length} families (${onDisk} folders), ${(manifest.reduce((n, f) => n + f.bytes, 0) / 1048576).toFixed(1)} MB of fonts, ${(added / 1048576).toFixed(1)} MB downloaded now`);
if (skipped.length) console.log(`skipped: ${skipped.join(', ')}`);
