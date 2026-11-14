# Enhanced f32 SuperScope GPU lane

Classic AVS compatibility remains on the ordered f64 CPU executor. The GPU
generator is an explicit enhanced/120-fps lane and is not byte exact.

## Boundary

The compiler accepts only point-independent EEL. It rejects point-to-point
accumulators, registers, local/global megabuf, random state, keyboard/time host
state, loops, and conditional mutation. Rejection means exact CPU fallback;
there is no partial approximation.

Read-only `getosc` and `getspec` are implemented in WGSL against one resident
stereo waveform/spectrum upload. Generated points are 16-byte records
(`x`, `y`, packed color, flags/line width) left in a storage buffer for a later
GPU raster pass. The hot path exposes no readback API.

This boundary follows the current WebGPU model: compute outputs live in storage
bindings and dispatch work runs on the queue timeline. WGSL `f32` is IEEE-754
binary32, but WGSL does not specify a rounding mode and permits reassociation,
so it cannot honestly be presented as classic AVS's ordered f64 result.

Primary references:

- https://www.w3.org/TR/webgpu/#compute-pipeline
- https://gpuweb.github.io/gpuweb/#dom-gpucomputepassencoder-dispatchworkgroups
- https://gpuweb.github.io/gpuweb/wgsl/#floating-point-types
- https://gpuweb.github.io/gpuweb/wgsl/#floating-point-evaluation
- https://v8.dev/blog/wasm-speculative-optimizations

## Coverage

`node tools/run-avs-superscope-gpu-coverage.mjs --root="avs presets/presets/unique"`
on the preserved collection:

- 3,406 parseable presets
- 9,267 non-empty SuperScope point scripts
- 6,499 eligible scripts (70.13%)
- 1,461 of 1,859 presets containing SuperScope have at least one eligible scope
- 561,770 of 1,305,046 point-script bytes eligible (43.05%)

The dominant fallback is a written variable read before per-point
initialization (2,430 scripts), which is genuine ordered state.

## Measured generator result

The browser benchmark selects the largest eligible SuperScope from the real
preset `jheriko - not quite a bendy tunnel (skupers remix).avs` of the development corpus
(not part of this repository).
At 8,192 points, five frames per sample, and five samples, headless Chrome on
the available NVIDIA Ampere WebGPU adapter measured:

- CPU ordered f64 point generator median: 190.222 ms/frame
- GPU enhanced f32 point generator median: 0.932 ms/frame
- Generator-only ratio: 204.1x
- Fixed upload: 11,580 bytes/frame
- Resident output: 131,072 bytes
- Timed-path readback: 0 bytes

This is a generator-only result, not end-to-end render speed. Rasterization and
resident frame-graph integration are deliberately outside this lane. A separate
one-frame diagnostic readback found all 8,192 coordinates within one pixel of
the f64 reference; color and flags matched exactly for that source. The f32
difference is expected and is why opt-in/fallback labeling is mandatory.
