// Ported from bizarro/evangelion app/src/scenes/boot.ts (MIT, Copyright (c) 2026 Giacomo Magnanini, Luis Bizarro; see THIRD-PARTY-NERV.txt).
// boot — "SYSTEM START" (intro, pads only, 0 – 8.42 s).
// A NERV terminal boots: mono lines type out down the left, a hex emblem assembles cell by cell
// on the pad swells, orange rules sweep in; on the last bar the screen clears to the episode title
// card (condensed serif, stacked sizes). Hard cut into `magi` when the drums enter.
// AAAVS: in-universe text added around the instruments: Japanese glosses on the terminal lines, a
// location sub-header, a CASPER-3 memory map on the dump, the command deck logging in and the Eva
// cage / pilot roll; the card gets the English line of its Japanese episode title.
import * as THREE from 'three';
import { Scene, type Frame, type PostOverrides } from '../../show/scene.ts';
import { Layer2D, clearRT } from '../../show/gl.ts';
import { rgba } from '../../show/palette.ts';
import { F, font } from '../../show/type.ts';
import { clamp, ease, prog, hash } from '../../show/util.ts';
import { fitCondensedSize, nervText, unitName } from './show-text.ts';
import { drawTitle } from '../../show/title-card.ts';
import { barTime, condensed, evaLabel, hexGrid, hexPath, hexData, jp, makeScanPass, ticker, W, H } from './_eva.ts';

const LINES = [
  'NERV OS  REV 3.11  (C)2015 GEHIRN',
  'BOOT SEQUENCE ............ OK',
  'MAGI LINK  MELCHIOR-1 .... OK',
  'MAGI LINK  BALTHASAR-2 ... OK',
  'MAGI LINK  CASPER-3 ...... OK',
  'CENTRAL DOGMA ACCESS ..... GRANTED',
  'GEOFRONT  TOKYO-3 GRID ... ONLINE',
  'AUDIO CHANNEL  133.33 BPM  LOCKED',
  'UMBILICAL CABLE .......... OK',
  'LCL PRESSURE ............. NOMINAL',
  'A10 NERVE CONNECTION ..... STANDBY',
  'PATTERN BLUE FILTER ...... READY',
];
// AAAVS: the Japanese gloss each terminal line gets once it has typed out (the HUD's bilingual captions)
const LINES_JP = ['ネルフ本部', '起動シーケンス', 'メルキオール', 'バルタザール', 'カスパー', 'セントラルドグマ', 'ジオフロント', '音声同調', '外部電源', '圧力正常', 'A10神経接続', 'パターン青'];
// AAAVS: segment names for the hex dump rows (a MAGI memory map instead of bare addresses)
const DUMP_TAGS = ['MAGI.MELCHIOR', 'MAGI.BALTHASAR', 'MAGI.CASPER', 'EVA-00.PROTO', 'EVA-01.TEST', 'EVA-02.PROD', 'ENTRY.PLUG', 'LCL.DENSITY', 'A10.NERVE', 'SYNC.RATIO', 'HARMONICS', 'AT.FIELD', 'UMBILICAL', 'S2.ENGINE', 'DOGMA.LOCK', 'GEOFRONT.GRID', 'PATTERN.BLUE', 'MARDUK.RPT'];
// AAAVS: the command deck logging in under the dump: [katakana, romaji, post]
const CREW: [string, string, string][] = [
  ['ゲンドウ', 'GENDO IKARI', 'CMDR'],
  ['フユツキ', 'KOZO FUYUTSUKI', 'SUB-CMDR'],
  ['ミサト', 'MISATO KATSURAGI', 'OPS DIR'],
  ['リツコ', 'RITSUKO AKAGI', 'CHIEF SCI'],
  ['マヤ', 'MAYA IBUKI', 'OPR'],
  ['マコト', 'MAKOTO HYUGA', 'OPR'],
  ['シゲル', 'SHIGERU AOBA', 'OPR'],
];
// AAAVS: the cage roll under the terminal: [unit kanji, unit, type, pilot katakana, pilot, status]
const CAGE: [string, string, string, string, string, string][] = [
  ['零号機', 'UNIT-00', 'PROTOTYPE', 'レイ', 'REI AYANAMI', 'STANDBY'],
  ['初号機', 'UNIT-01', 'TEST TYPE', 'シンジ', 'SHINJI IKARI', 'READY'],
  ['弐号機', 'UNIT-02', 'PRODUCTION', 'アスカ', 'ASUKA LANGLEY SORYU', 'EN ROUTE'],
];

export default class Boot extends Scene {
  text = new Layer2D();
  scan = makeScanPass(0.24);
  T = { s: 0, e: 0, card: 0 };
  // AAAVS: track title from the show params, tempo from the analysis (upstream: its own song, 133.33 BPM)
  tx = nervText(this.ctx.params);
  lines = LINES.map((l) => l.replace('133.33', this.ctx.audio.bpm.toFixed(2)));

  override init() {
    const au = this.ctx.audio;
    this.T.s = this.ctx.start; this.T.e = this.ctx.end;
    this.T.card = barTime(au, 1); // the last bar before the drums: title card
  }

  render(f: Frame, out: THREE.WebGLRenderTarget): PostOverrides {
    const { renderer, audio: au } = this.ctx;
    const T = this.T, t = f.t;
    clearRT(renderer, out, [0.0015, 0.0012, 0.001]);
    const L = this.text; L.clear();
    const c = L.ctx;
    const pad = clamp(au.env('other', t) * 1.3);
    const inCard = t >= T.card;

    if (!inCard) {
      // ---- terminal: lines type out, one every ~0.55 s
      const x = 120, y0 = 200;
      c.font = font(F.mono(500), 20);
      c.textBaseline = 'alphabetic';
      this.lines.forEach((ln, i) => {
        const t0 = T.s + 0.35 + i * 0.52;
        const n = Math.floor(clamp((t - t0) / 0.3) * ln.length);
        if (n <= 0) return;
        const ok = ln.endsWith('OK') || ln.endsWith('GRANTED') || ln.endsWith('LOCKED') || ln.endsWith('READY') || ln.endsWith('ONLINE') || ln.endsWith('NOMINAL');
        const s = ln.slice(0, n);
        c.fillStyle = rgba('orange', 0.92);
        if (ok && n === ln.length) {
          const cut = ln.lastIndexOf(' ') + 1;
          c.fillText(ln.slice(0, cut), x, y0 + i * 36);
          c.fillStyle = rgba('green', 0.95);
          c.fillText(ln.slice(cut), x + c.measureText(ln.slice(0, cut)).width, y0 + i * 36);
        } else c.fillText(s, x, y0 + i * 36);
        // the Japanese gloss, in a column right of the longest line (34 mono cells end at x 528)
        if (n === ln.length && LINES_JP[i]) {
          c.font = jp(16, 600, false); c.fillStyle = rgba('orange', 0.55);
          c.fillText(LINES_JP[i]!, x + 440, y0 + i * 36);
          c.font = font(F.mono(500), 20);
        }
        // cursor on the line being typed
        if (n < ln.length && ((t * 3) % 1) < 0.6) { c.fillStyle = rgba('orange', 0.9); c.fillRect(x + c.measureText(s).width + 2, y0 + i * 36 - 18, 11, 22); }
      });
      // header rule + label
      const rw = prog(t, T.s + 0.1, T.s + 1.2, ease.outCubic);
      c.fillStyle = rgba('orange', 1); c.fillRect(120, 120, 1680 * rw, 3);
      evaLabel(c, 120, 106, 'system start', undefined, { alpha: rw });
      c.font = jp(20, 700, false); c.fillStyle = rgba('orange', rw); c.textAlign = 'right';
      c.fillText('システム起動', 1800, 108); c.textAlign = 'left';
      // AAAVS: sub-header under the rule: where this terminal is (English left, Japanese right)
      evaLabel(c, 120, 152, 'nerv headquarters  //  tokyo-3 geofront  //  central dogma  //  command center terminal 03', undefined, { alpha: rw * 0.7 });
      c.font = jp(15, 600, false); c.fillStyle = rgba('orange', 0.7 * rw); c.textAlign = 'right';
      c.fillText('第3新東京市  ジオフロント  発令所', 1800, 152); c.textAlign = 'left';
      // hex dump column (right), a row per hat-ish step
      const step = Math.floor((t - T.s) * 6);
      const ha = clamp((t - T.s - 0.6) * 2);
      evaLabel(c, 1480, 196, 'casper-3 dump', undefined, { alpha: ha * 0.8 });
      c.font = jp(14, 600, false); c.fillStyle = rgba('orange', 0.8 * ha); c.textAlign = 'right';
      c.fillText('カスパー記録', 1800, 196); c.textAlign = 'left';
      c.font = font(F.mono(400), 13);
      for (let r = 0; r < 18; r++) {
        const a = clamp((t - T.s - 0.8 - r * 0.12) * 2) * 0.55;
        if (a <= 0) continue;
        c.fillStyle = rgba('orange', a);
        c.fillText(`${(0x3f00 + r * 16).toString(16).toUpperCase()}  ${hexData(r, step + r, 8)} ${hexData(r + 50, step, 8)}`, 1480, 220 + r * 24);
        c.fillText(DUMP_TAGS[r]!, 1680, 220 + r * 24);
      }
      // AAAVS: the command deck logs in under the dump, one operator at a time
      const ca = clamp((t - T.s - 2.4) * 2);
      if (ca > 0) evaLabel(c, 1480, 676, 'on duty  //  command deck', '発令所  オペレーター', { alpha: ca * 0.85 });
      CREW.forEach(([kana, name, post], i) => {
        const a = clamp((t - T.s - 2.7 - i * 0.3) * 3);
        if (a <= 0) return;
        const y = 734 + i * 24;
        c.font = jp(14, 600, false); c.fillStyle = rgba('orange', 0.75 * a); c.fillText(kana, 1480, y);
        c.font = font(F.mono(500), 13); c.fillText(name, 1552, y);
        c.fillStyle = rgba('green', 0.8 * a); c.textAlign = 'right'; c.fillText(post, 1800, y); c.textAlign = 'left';
      });
      // AAAVS: the cage roll under the terminal: the three Evas and their pilots
      const ga = clamp((t - T.s - 3.0) * 2);
      if (ga > 0) evaLabel(c, 120, 676, 'eva cages  //  pilot registry', 'ケイジ  パイロット', { alpha: ga * 0.85 });
      CAGE.forEach(([uk, unit, type, pk, pilot, st], i) => {
        const a = clamp((t - T.s - 3.3 - i * 0.4) * 3);
        if (a <= 0) return;
        const y = 740 + i * 30;
        c.fillStyle = rgba('orange', 0.85 * a);
        c.font = jp(16, 600, false); c.fillText(uk, 120, y); c.fillText(pk, 372, y);
        c.font = font(F.mono(500), 15); c.fillText(unit, 184, y); c.fillText(pilot, 432, y);
        c.fillStyle = rgba('orange', 0.55 * a); c.fillText(type, 264, y);
        c.fillStyle = rgba(st === 'READY' ? 'green' : 'amber', 0.85 * a); c.fillText(st, 624, y);
      });
      // the hex emblem: cells light up from the centre outward as the pads swell
      const cx = 1050, cy = 560, R = 250;
      const grow = prog(t, T.s + 1.0, T.card - 0.2, ease.inOutCubic);
      hexGrid(cx - R - 40, cy - R - 40, 2 * R + 80, 2 * R + 80, 22, (hx, hy, _c, _r, i) => {
        const d = Math.hypot(hx - cx, hy - cy);
        if (d > R) return;
        const k = d / R;
        const on = clamp((grow * 1.25 - k) * 6 + (hash(i, 7) - 0.5) * 0.6);
        if (on <= 0) return;
        hexPath(c, hx, hy, 20);
        const hot = hash(i, Math.floor(t * 8)) < 0.04 + 0.1 * pad;
        c.strokeStyle = rgba(hot ? 'amber' : 'orange', (0.25 + 0.5 * on) * (0.7 + 0.3 * pad));
        c.lineWidth = 1.5; c.stroke();
        if (k < 0.34 || hot) { c.fillStyle = rgba('orange', 0.18 * on + (hot ? 0.35 : 0)); c.fill(); }
      });
      // outer ring + ticks
      c.strokeStyle = rgba('orange', 0.8 * grow); c.lineWidth = 2;
      c.beginPath(); c.arc(cx, cy, R + 24, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * grow); c.stroke();
      for (let k = 0; k < 72; k++) {
        if (k / 72 > grow) break;
        const a = -Math.PI / 2 + (k / 72) * Math.PI * 2, l = k % 6 === 0 ? 14 : 6;
        c.beginPath(); c.moveTo(cx + Math.cos(a) * (R + 30), cy + Math.sin(a) * (R + 30)); c.lineTo(cx + Math.cos(a) * (R + 30 + l), cy + Math.sin(a) * (R + 30 + l)); c.stroke();
      }
      // bottom ticker
      ticker(c, 120, 1000, 1680, `${this.tx.title} // AUDIO SYNC ESTABLISHED // ${au.bpm.toFixed(2)} BPM // NERV HQ 第3新東京市 // MAGI 3/3 ONLINE // UNIT-00 + ${unitName(this.tx)} RESTRAINTS LOCKED // PATTERN ORANGE // GOD'S IN HIS HEAVEN. ALL'S RIGHT WITH THE WORLD. // ALL SYSTEMS NOMINAL`, t, { speed: 90, color: rgba('orange', 0.6) });
      c.fillStyle = rgba('orange', 0.6); c.fillRect(120, 1012, 1680, 1);
    } else {
      // ---- the title card (one bar): white condensed serif, episode-card layout
      const k = t - T.card;
      const a = clamp(k / 0.06);
      c.globalAlpha = a;
      condensed(c, `EPISODE:${this.tx.episode}`, 160, 250, 64, { sx: 0.62, color: rgba('bone', 1) });
      const [l1, l2] = this.tx.titleLines;
      if (l1) condensed(c, l1, 150, 560, fitCondensedSize(c, l1, 330, 0.56, 1640), { sx: 0.56, color: rgba('bone', 1) });
      condensed(c, l2, 150, 860, fitCondensedSize(c, l2, 330, 0.56, 1640), { sx: 0.56, color: rgba('bone', 1) });
      c.font = jp(52, 700, true); c.fillStyle = rgba('bone', 1); c.textAlign = 'right';
      c.fillText(this.tx.titleJp, 1790, 940);
      c.font = jp(30, 600, true);
      c.fillText('使徒、襲来', 1790, 250);
      c.textAlign = 'left';
      // AAAVS: the English line of the Japanese episode title, same condensed voice, smaller
      condensed(c, 'ANGEL ATTACK', 1790, 300, 36, { sx: 0.62, color: rgba('bone', 0.85), align: 'right' });
      // AAAVS (track info): the artist under the title, when the host knows it (docs/TRACK-INFO.md)
      if (this.tx.artistKnown) drawTitle(c, this.tx.artistKnown, 160, 1004, { kind: 'ofl', family: F.serif(600), sx: 0.62, bold: 0.022 }, { maxWidth: 1630, size: 64, minSize: 22, upper: true, tracking: 0.02, color: rgba('bone', 1) });
      c.globalAlpha = 1;
    }
    this.ctx.comp.draw(renderer, L.upload(), out);
    this.scan.u.t!.value = t;
    this.scan.render(renderer, out);
    return { bloom: 0.5, bloomThreshold: 0.7, halation: 0.1, vignette: 0.45, ca: 1.0, grain: 0.05, flash: inCard ? 0.35 * Math.exp(-(t - T.card) / 0.08) : 0 };
  }
}

void W; void H;
