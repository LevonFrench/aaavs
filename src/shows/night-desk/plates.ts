import type { SceneClass } from '../../show/scene.ts';
import Scan from './scan.ts';
import Trace from './trace.ts';
import Plot from './plot.ts';
import CaseFile from './file.ts';
import Sector from './sector.ts';
import Cluster from './cluster.ts';
import Lab from './lab.ts';
import Watch from './watch.ts';
import Optic from './optic.ts';
import Globe from './globe.ts';
import Archive from './archive.ts';
import Tap from './tap.ts';
import Vault from './vault.ts';
import Bay from './bay.ts';

export const DESK_SCENE_CLASSES: Readonly<Record<string, SceneClass>> = { scan: Scan, trace: Trace, plot: Plot, file: CaseFile, sector: Sector, cluster: Cluster, lab: Lab, watch: Watch, optic: Optic, globe: Globe, archive: Archive, tap: Tap, vault: Vault, bay: Bay };
