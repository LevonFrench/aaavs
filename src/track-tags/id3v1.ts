/** ID3v1 / ID3v1.1 reader and the ID3 genre table (docs/TRACK-INFO.md). */
import { parseYear, type TrackFields } from '../track-info.ts';
import { latin1, view } from './bytes.ts';

/** ID3v1 genre names by index (0..191, Winamp extensions included). */
export const ID3_GENRES: readonly string[] = [
  // ID3v1 (0..79)
  'Blues', 'Classic Rock', 'Country', 'Dance', 'Disco', 'Funk', 'Grunge', 'Hip-Hop', 'Jazz', 'Metal',
  'New Age', 'Oldies', 'Other', 'Pop', 'R&B', 'Rap', 'Reggae', 'Rock', 'Techno', 'Industrial',
  'Alternative', 'Ska', 'Death Metal', 'Pranks', 'Soundtrack', 'Euro-Techno', 'Ambient', 'Trip-Hop', 'Vocal', 'Jazz+Funk',
  'Fusion', 'Trance', 'Classical', 'Instrumental', 'Acid', 'House', 'Game', 'Sound Clip', 'Gospel', 'Noise',
  'Alternative Rock', 'Bass', 'Soul', 'Punk', 'Space', 'Meditative', 'Instrumental Pop', 'Instrumental Rock', 'Ethnic', 'Gothic',
  'Darkwave', 'Techno-Industrial', 'Electronic', 'Pop-Folk', 'Eurodance', 'Dream', 'Southern Rock', 'Comedy', 'Cult', 'Gangsta',
  'Top 40', 'Christian Rap', 'Pop/Funk', 'Jungle', 'Native American', 'Cabaret', 'New Wave', 'Psychedelic', 'Rave', 'Showtunes',
  'Trailer', 'Lo-Fi', 'Tribal', 'Acid Punk', 'Acid Jazz', 'Polka', 'Retro', 'Musical', 'Rock & Roll', 'Hard Rock',
  // Winamp extensions (80..191)
  'Folk', 'Folk-Rock', 'National Folk', 'Swing', 'Fast Fusion', 'Bebop', 'Latin', 'Revival', 'Celtic', 'Bluegrass',
  'Avantgarde', 'Gothic Rock', 'Progressive Rock', 'Psychedelic Rock', 'Symphonic Rock', 'Slow Rock', 'Big Band', 'Chorus', 'Easy Listening', 'Acoustic',
  'Humour', 'Speech', 'Chanson', 'Opera', 'Chamber Music', 'Sonata', 'Symphony', 'Booty Bass', 'Primus', 'Porn Groove',
  'Satire', 'Slow Jam', 'Club', 'Tango', 'Samba', 'Folklore', 'Ballad', 'Power Ballad', 'Rhythmic Soul', 'Freestyle',
  'Duet', 'Punk Rock', 'Drum Solo', 'A cappella', 'Euro-House', 'Dance Hall', 'Goa', 'Drum & Bass', 'Club-House', 'Hardcore',
  'Terror', 'Indie', 'BritPop', 'Afro-Punk', 'Polsk Punk', 'Beat', 'Christian Gangsta Rap', 'Heavy Metal', 'Black Metal', 'Crossover',
  'Contemporary Christian', 'Christian Rock', 'Merengue', 'Salsa', 'Thrash Metal', 'Anime', 'JPop', 'Synthpop', 'Abstract', 'Art Rock',
  'Baroque', 'Bhangra', 'Big Beat', 'Breakbeat', 'Chillout', 'Downtempo', 'Dub', 'EBM', 'Eclectic', 'Electro',
  'Electroclash', 'Emo', 'Experimental', 'Garage', 'Global', 'IDM', 'Illbient', 'Industro-Goth', 'Jam Band', 'Krautrock',
  'Leftfield', 'Lounge', 'Math Rock', 'New Romantic', 'Nu-Breakz', 'Post-Punk', 'Post-Rock', 'Psytrance', 'Shoegaze', 'Space Rock',
  'Trop Rock', 'World Music', 'Neoclassical', 'Audiobook', 'Audio Theatre', 'Neue Deutsche Welle', 'Podcast', 'Indie Rock', 'G-Funk', 'Dubstep',
  'Garage Rock', 'Psybient',
];

/** A fixed-width Latin-1 field: cut at the first NUL, trailing spaces dropped. */
function field(b: Uint8Array, start: number, end: number): string {
  const s = latin1(view(b, start, end));
  const nul = s.indexOf('\u0000');
  return (nul >= 0 ? s.slice(0, nul) : s).trimEnd();
}

/** Fields of the last 128 bytes of a file when they are an ID3v1 tag ("TAG"), else null. Never throws. */
export function parseId3v1(last128: Uint8Array): TrackFields | null {
  const b = last128.length > 128 ? last128.subarray(last128.length - 128) : last128;
  if (b.length < 128 || b[0] !== 0x54 || b[1] !== 0x41 || b[2] !== 0x47) return null;
  const out: TrackFields = {};
  const title = field(b, 3, 33), artist = field(b, 33, 63), album = field(b, 63, 93);
  const year = parseYear(field(b, 93, 97));
  // v1.1: a zero byte before a non-zero track byte shortens the comment to 28 bytes
  const v11 = b[125] === 0 && b[126] !== 0;
  const comment = field(b, 97, v11 ? 125 : 127);
  if (title) out.title = title;
  if (artist) out.artist = artist;
  if (album) out.album = album;
  if (year !== undefined) out.year = year;
  if (comment) out.comment = comment;
  if (v11) out.trackNumber = b[126]!;
  // a lone genre byte (0 = Blues) is no evidence of a real tag: zero-filled "TAG" blocks exist
  const g = b[127]!;
  if (Object.keys(out).length && g < ID3_GENRES.length) out.genre = ID3_GENRES[g]!;
  return Object.keys(out).length ? out : null;
}
