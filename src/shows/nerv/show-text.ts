// Track and franchise strings of the NERV show (AAAVS addition, not upstream).
//
// Upstream hard-codes its song ("NEON OVERDRIVE" by mroneilovealot) on the boot and end cards and in a
// few tickers, and names the franchise in the plug and berserk headers. The port reads them from the
// show params instead: the host passes the loaded track (docs/TRACK-INFO.md: title, artist, album, year,
// episode, subtitle), and the public defaults for the franchise words stay neutral (AGENTS.md, "Legal
// line"); a private local overlay may pass the real words. The reference fixture passes the upstream
// song's title and artist. Neutral placeholders ("AUDIO SIGNAL", "UNKNOWN ARTIST") appear only when
// nothing is known: a known title never comes with a made-up artist.
import { F, font } from '../../show/type.ts';

export interface NervShowText {
  /** Track title as shown on the cards (upper case). */
  title: string;
  /** The title card's two stacked lines. */
  titleLines: [string, string];
  /** Japanese line under the title (upstream: the katakana title); the track's subtitle tag replaces it. */
  titleJp: string;
  /** Artist for the credits; the placeholder only when nothing is known. */
  artist: string;
  /** Artist for the title card: empty unless known. */
  artistKnown: string;
  /** Whether the host sent a title or an artist. */
  known: boolean;
  /** Two-digit episode number (src/track-info.ts episodeNumber; "01" when nothing is known). */
  episode: string;
  album: string;
  year: string;
  /** The credits line under the end card's episode: album and year ("" when neither is known). */
  credit: string;
  /** Header word before "UNIT-01" (upstream: the franchise name); empty by default. */
  unit: string;
  unitJp: string;
  /** Terminal file name of the audio query (MAGI ticker). */
  file: string;
}

const DEFAULT_TITLE = 'AUDIO SIGNAL';

export function nervText(params: Record<string, unknown> | undefined): NervShowText {
  const p = params ?? {};
  const str = (k: string) => (typeof p[k] === 'string' ? (p[k] as string).trim() : '');
  // a track with an artist but no title shows the artist as its title (and no second artist line)
  const tagged = str('title'), by = str('artist'), known = !!(tagged || by);
  const title = (tagged || by || DEFAULT_TITLE).toUpperCase();
  const artistKnown = tagged ? by : '';
  const album = str('album'), year = /^\d{4}$/.test(str('year')) ? str('year') : '';
  const words = title.split(/\s+/).filter(Boolean);
  let lines: [string, string];
  if (words.length <= 1) lines = ['', title];
  else {
    // split into two lines of similar length, the second at least as long (NEON / OVERDRIVE)
    let best = 1, bestD = Infinity;
    for (let i = 1; i < words.length; i++) {
      const a = words.slice(0, i).join(' ').length, b = words.slice(i).join(' ').length;
      const d = Math.abs(a - b) + (a > b ? 0.5 : 0);
      if (d < bestD) { bestD = d; best = i; }
    }
    lines = [words.slice(0, best).join(' '), words.slice(best).join(' ')];
  }
  return {
    title,
    titleLines: lines,
    titleJp: str('subtitle') || str('titleJp') || '音声信号',
    artist: artistKnown || (known ? '' : 'UNKNOWN ARTIST'),
    artistKnown,
    known,
    episode: /^\d{2}$/.test(str('episode')) ? str('episode') : '01',
    album,
    year,
    credit: [album ? `“${album}”` : '', year].filter(Boolean).join('  '),
    unit: str('unit'),
    unitJp: str('unitJp'),
    file: (title.replace(/[^A-Z0-9]+/g, '_').replace(/^_|_$/g, '') || 'AUDIO') + '.WAV',
  };
}

/** "<unit> UNIT-01" with the unit word optional. */
export const unitName = (x: NervShowText, sep = ' ') => (x.unit ? `${x.unit}${sep}UNIT-01` : 'UNIT-01');

/** Condensed-serif size that keeps `text` within maxW at horizontal squeeze sx (upstream sizes are the maximum). */
export function fitCondensedSize(c: CanvasRenderingContext2D, text: string, size: number, sx: number, maxW: number) {
  c.save();
  c.font = font(F.serif(600), size);
  c.letterSpacing = '0px';
  const w = c.measureText(text).width * sx;
  c.restore();
  return w > maxW ? (size * maxW) / w : size;
}
