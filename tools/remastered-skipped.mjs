// Names for the components a remaster skips because the classic engine has no
// handler for them (assessRemasteredPreset's `skipped` list). Shared by the
// candidate tool, which records them in the catalogue metadata, and the
// coverage tools, which show them in COVERAGE.md.
const BUILTIN_NAMES = ['Simple', 'Dot Plane', 'Oscilloscope Star', 'Fade Out', 'Blitter Feedback', 'OnBeat Clear', 'Blur', 'Bass Spin', 'Moving Particle',
  'Roto Blitter', 'SVP Loader', 'Color Fade', 'Color Clip', 'Rotating Stars', 'Ring', 'Movement', 'Scatter', 'Dot Grid', 'Buffer Save', 'Dot Fountain', 'Water',
  'Comment', 'Brightness', 'Interleave', 'Grain', 'Clear Screen', 'Mirror', 'Starfield', 'Text', 'Bump', 'Mosaic', 'Water Bump', 'AVI', 'Custom BPM', 'Picture',
  'Dynamic Distance Modifier', 'SuperScope', 'Invert', 'Unique Tone', 'Timescope', 'Set Render Mode', 'Interferences', 'Dynamic Shift', 'Dynamic Movement',
  'Fast Brightness', 'Dynamic Color Modifier'];

/** The effect's name: the APE identifier as the preset stores it, or the built-in renderer's name. */
export const skippedEffect = entry => entry.apeId ?? BUILTIN_NAMES[entry.effectId] ?? 'renderer ' + entry.effectId;

/** The gate's list as plain records: [{ path, effect }], in component order. */
export const skippedComponents = assessment => (assessment.skipped ?? []).map(entry => ({ path: entry.path, effect: skippedEffect(entry) }));

/** "Holden04: Video Delay at 17.1.1, 17.2; Timescope at 2.5", effects in first-appearance order. */
export function describeSkipped(components) {
  const byEffect = new Map();
  for (const { path, effect } of components ?? []) byEffect.set(effect, [...(byEffect.get(effect) ?? []), path]);
  return [...byEffect].map(([effect, paths]) => effect + ' at ' + paths.join(', ')).join('; ');
}
