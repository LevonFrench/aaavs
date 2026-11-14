import { checkMode } from './public-name-scan.mjs';
try { checkMode(); } catch (error) { console.error(error.message); process.exitCode = 1; }
