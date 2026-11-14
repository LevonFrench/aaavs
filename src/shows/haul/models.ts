// Long Haul: wireframe models (edge lists in model space, x forward, y up). Built once; plates transform and project them.
import { TAU, type P3 } from './kit.ts';

export type Edge = [P3, P3];
export interface Model { edges: Edge[]; group: number[]; groups: number }

function box(e: Edge[], c: P3, s: P3) {
  const [x, y, z] = c, [a, b, d] = [s[0] / 2, s[1] / 2, s[2] / 2];
  const v: P3[] = [[x - a, y - b, z - d], [x + a, y - b, z - d], [x + a, y + b, z - d], [x - a, y + b, z - d], [x - a, y - b, z + d], [x + a, y - b, z + d], [x + a, y + b, z + d], [x - a, y + b, z + d]];
  for (const [i, j] of [[0, 1], [1, 2], [2, 3], [3, 0], [4, 5], [5, 6], [6, 7], [7, 4], [0, 4], [1, 5], [2, 6], [3, 7]] as const) e.push([v[i]!, v[j]!]);
}
function ring(e: Edge[], c: P3, r: number, n: number, axis: 'x' | 'y' | 'z') {
  const pt = (k: number): P3 => {
    const a = k / n * TAU, u = Math.cos(a) * r, w = Math.sin(a) * r;
    return axis === 'x' ? [c[0], c[1] + u, c[2] + w] : axis === 'y' ? [c[0] + u, c[1], c[2] + w] : [c[0] + u, c[1] + w, c[2]];
  };
  for (let k = 0; k < n; k++) e.push([pt(k), pt(k + 1)]);
}

/** The ore freighter: spine, bridge, four cargo rows, engine block and nozzles, radiators, the comms dish. Groups are the
 *  order the boot assembles it in. */
export function freighter(): Model {
  const edges: Edge[] = [], group: number[] = [];
  const add = (g: number, fn: (e: Edge[]) => void) => { const e: Edge[] = []; fn(e); for (const x of e) { edges.push(x); group.push(g); } };
  add(0, e => { box(e, [0, 0, 0], [17, .45, .45]); for (let x = -8; x <= 8; x += 2) ring(e, [x, 0, 0], .42, 6, 'x'); });
  add(1, e => { box(e, [9.2, .35, 0], [1.8, 1.2, 1.5]); box(e, [10.05, .6, 0], [.3, .42, 1.1]); box(e, [8.6, 1.15, 0], [.8, .4, .6]); });
  [-4.6, -1.6, 1.4, 4.4].forEach((x, i) => add(2 + i, e => {
    for (const y of [-.82, .82]) for (const z of [-.82, .82]) box(e, [x, y, z], [2.7, 1.45, 1.45]);
  }));
  add(6, e => { box(e, [-8.8, 0, 0], [2.2, 2.4, 2.4]); box(e, [-7.4, 0, 0], [.6, 1.6, 1.6]); });
  add(7, e => { for (const y of [-.62, .62]) for (const z of [-.62, .62]) { ring(e, [-10, y, z], .44, 10, 'x'); ring(e, [-10.7, y, z], .58, 10, 'x'); for (let k = 0; k < 4; k++) { const a = k / 4 * TAU; e.push([[-10, y + Math.cos(a) * .44, z + Math.sin(a) * .44], [-10.7, y + Math.cos(a) * .58, z + Math.sin(a) * .58]]); } } });
  add(8, e => { for (const z of [-2.7, 2.7]) { box(e, [-6.6, 0, z], [2.6, .04, 2.4]); for (let k = -1; k <= 1; k++) e.push([[-6.6 + k * .8, 0, z - 1.2], [-6.6 + k * .8, 0, z + 1.2]]); e.push([[-6.6, 0, z * .2], [-6.6, 0, z * .55]]); } });
  add(9, e => { e.push([[7.2, .25, 0], [7.2, 1.7, 0]]); ring(e, [7.2, 1.9, 0], .9, 16, 'y'); ring(e, [7.2, 2.1, 0], .5, 12, 'y'); e.push([[7.2, 1.9, 0], [7.2, 2.6, 0]]); });
  return { edges, group, groups: 10 };
}

/** The ring station: a torus of n segments, spokes, the hub and the docking collar on +z (facing the approach). */
export function station(): Model {
  const edges: Edge[] = [], group: number[] = [];
  const add = (g: number, e: Edge[]) => { for (const x of e) { edges.push(x); group.push(g); } };
  const R = 6, r = .7, N = 48;
  const torus: Edge[] = [];
  for (let k = 0; k < N; k++) {
    const a0 = k / N * TAU, a1 = (k + 1) / N * TAU;
    for (let j = 0; j < 4; j++) {
      const b = j / 4 * TAU, rr = R + Math.cos(b) * r, h = Math.sin(b) * r;
      torus.push([[Math.cos(a0) * rr, Math.sin(a0) * rr, h], [Math.cos(a1) * rr, Math.sin(a1) * rr, h]]);
    }
    if (k % 3 === 0) for (let j = 0; j < 4; j++) {
      const b0 = j / 4 * TAU, b1 = (j + 1) / 4 * TAU;
      torus.push([[Math.cos(a0) * (R + Math.cos(b0) * r), Math.sin(a0) * (R + Math.cos(b0) * r), Math.sin(b0) * r], [Math.cos(a0) * (R + Math.cos(b1) * r), Math.sin(a0) * (R + Math.cos(b1) * r), Math.sin(b1) * r]]);
    }
  }
  add(0, torus);
  const spokes: Edge[] = [];
  for (let k = 0; k < 6; k++) { const a = k / 6 * TAU + .26; for (const d of [-.2, .2]) spokes.push([[Math.cos(a) * 1.2, Math.sin(a) * 1.2, d], [Math.cos(a) * (R - r), Math.sin(a) * (R - r), d]]); }
  add(1, spokes);
  const hub: Edge[] = [];
  for (const z of [-1.6, -.6, .6, 1.6]) ring(hub, [0, 0, z], 1.25, 16, 'z');
  for (let k = 0; k < 8; k++) { const a = k / 8 * TAU; hub.push([[Math.cos(a) * 1.25, Math.sin(a) * 1.25, -1.6], [Math.cos(a) * 1.25, Math.sin(a) * 1.25, 1.6]]); }
  add(2, hub);
  const collar: Edge[] = [];
  ring(collar, [0, 0, 2.4], .8, 12, 'z'); ring(collar, [0, 0, 1.8], .95, 12, 'z');
  for (let k = 0; k < 12; k += 3) { const a = k / 12 * TAU; collar.push([[Math.cos(a) * .95, Math.sin(a) * .95, 1.8], [Math.cos(a) * .8, Math.sin(a) * .8, 2.4]]); }
  collar.push([[-.5, 0, 2.4], [.5, 0, 2.4]], [[0, -.5, 2.4], [0, .5, 2.4]]);
  add(3, collar);
  const panels: Edge[] = [];
  for (const s of [-1, 1]) { box(panels, [0, s * 3.2, -1.2], [.3, 2.6, .05]); for (let k = 0; k < 5; k++) panels.push([[-.15, s * (2 + k * .6), -1.2], [.15, s * (2 + k * .6), -1.2]]); }
  add(4, panels);
  return { edges, group, groups: 5 };
}

/** A cryo pod: a capsule along y (two hemispheres and a cylinder), with a viewport frame. */
export function pod(): Model {
  const edges: Edge[] = [], group: number[] = [];
  const e: Edge[] = [];
  const R = .55, L = 1.1, n = 14;
  for (const y of [-L, -L / 2, 0, L / 2, L]) ring(e, [0, y, 0], R, n, 'y');
  for (let k = 0; k < 8; k++) {
    const a = k / 8 * TAU, x = Math.cos(a) * R, z = Math.sin(a) * R;
    e.push([[x, -L, z], [x, L, z]]);
    let prevTop: P3 = [x, L, z], prevBot: P3 = [x, -L, z];
    for (let j = 1; j <= 4; j++) {
      const b = j / 4 * Math.PI / 2, rr = Math.cos(b) * R, h = Math.sin(b) * R;
      const top: P3 = [Math.cos(a) * rr, L + h, Math.sin(a) * rr], bot: P3 = [Math.cos(a) * rr, -L - h, Math.sin(a) * rr];
      e.push([prevTop, top], [prevBot, bot]); prevTop = top; prevBot = bot;
    }
  }
  box(e, [0, .3, R * .92], [.6, .9, .02]);
  for (const x of e) { edges.push(x); group.push(0); }
  return { edges, group, groups: 1 };
}
