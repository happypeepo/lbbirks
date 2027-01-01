# Lbbirks.io — Local Inference Performance & Quick, Draw! Benchmark Report

All numbers in **Sections 2–4** below were measured directly on this machine using `scripts/benchmark-doodlenet.mjs` against the bundled 345-class DoodleNet model (`apps/web/public/models/doodlenet/`). **Section 5** clearly separates projections for physical mid-range Android / iOS hardware from host measurements.

---

## 1. Test Environment & Hardware

| Property | Value |
| --- | --- |
| **Host Hardware** | Apple MacBook Air — Apple M4, 24 GB unified memory (25,769,803,776 B) |
| **Operating System** | macOS 26.6.2 (Darwin arm64) |
| **Node.js** | `v24.24.0` |
| **TensorFlow.js** | Modular v4.22.0 (`tfjs-core`, `tfjs-layers`, `tfjs-backend-wasm`, `tfjs-backend-webgl`, `tfjs-backend-cpu`) |
| **Playwright Browsers** | Chromium `141.0.7390.37` (ANGLE Metal on Apple M4), WebKit `26.0` |
| **Model** | DoodleNet 345-class `layers-model` (544,201 float32 params, `[1, 28, 28, 1] → [1, 345]` softmax) |
| **Inference Cadence** | 500 ms (`tickMs = 500`), 120 ticks per 60 s Classic round |

---

## 2. Asset & Transfer Sizes (Measured on Built Artifacts)

Measured directly on `apps/web/public/` and `apps/web/dist/assets/` (gzip level 9):

| Artifact | Raw Size | Gzip Size | Notes |
| --- | ---: | ---: | --- |
| `apps/web/public/models/doodlenet/model.json` | 6.64 kB | 0.78 kB | Layers topology + weight manifest |
| `apps/web/public/models/doodlenet/group1-shard1of1.bin` | 2,125.79 kB | 1,976.74 kB | 544,201 float32 weights (single shard) |
| `apps/web/public/models/doodlenet/class_names.txt` | 2.73 kB | 1.48 kB | Reference label list (runtime uses bundled `categories.json`) |
| `apps/web/public/tfjs-wasm/tfjs-backend-wasm-simd.wasm` | 414.64 kB | 134.00 kB | Active WASM binary on modern Chrome & iOS Safari ≥16.4 |
| `apps/web/public/tfjs-wasm/tfjs-backend-wasm.wasm` | 303.83 kB | 115.67 kB | Non-SIMD fallback binary |
| `apps/web/public/tfjs-wasm/tfjs-backend-wasm-threaded-simd.wasm` | 425.43 kB | 138.69 kB | Unused by default (single-threaded SIMD avoids COOP/COEP) |
| `apps/web/dist/assets/tfjs-*.js` (eager `tfjs` chunk) | 565.95 kB | 156.48 kB | Code-split TF.js core + layers + WASM backend (initial load) |
| `apps/web/dist/assets/tfjs-webgl-*.js` (lazy fallback chunk) | 326.24 kB | 73.94 kB | Dynamically imported only when WebGL is selected or WASM fails |
| `apps/web/dist/assets/tfjs-cpu-*.js` (lazy fallback chunk) | 86.41 kB | 25.61 kB | Dynamically imported only on CPU fallback (never fetched on WASM) |
| `apps/web/dist/assets/index-*.js` (app chunk) | 317.51 kB | 98.19 kB | React 19 + Socket.IO client + app logic + preview routes |
| `apps/web/dist/assets/index-*.css` | 8.83 kB | 2.20 kB | Stylesheets |
| **Total first-visit download (WASM SIMD path)** | **~3.44 MB** | **~2.37 MB** | Excludes lazy `tfjs-webgl` + `tfjs-cpu`; cached via HTTP + IndexedDB (`indexeddb://lbbirks-doodlenet-v1`) |

### 2.1 P1 Optimization Impact (Before vs. After)

Two targeted client optimizations were applied while preserving zero API changes, zero tensor leaks, and bit-for-bit identical preprocessing output:
1. **Lazy fallback TF.js backends (`apps/web/src/ai/model.ts` + `apps/web/vite.config.ts`):** Removed eager top-level imports of `@tensorflow/tfjs-backend-webgl` and `@tensorflow/tfjs-backend-cpu`, dynamically importing them only when requested or when WASM fails, with Rollup chunk splitting so default WASM browsers never fetch either chunk (verified via `vite preview` Chromium network trace).
2. **Reusable `56×56` scratch buffers + 32-bit blank-pixel fast path (`apps/web/src/ai/preprocess.ts`):** Reused module-internal `subScratch` / `dilatedScratch` buffers across synchronous calls (while still returning a fresh `Float32Array(784)` to callers) and added a single-word `Uint32Array` skip for transparent (`0x00000000`) and opaque white (`0xffffffff`) background pixels.

| Metric | Before (P0 Baseline) | After (P1 Optimized) | Delta / Impact |
| --- | ---: | ---: | ---: |
| **Eager `tfjs` JS chunk (raw / gzip)** | 969.17 kB / 250.58 kB | **565.95 kB / 156.48 kB** | **-403.22 kB (-41.6%) raw / -94.10 kB (-37.6%) gzip** |
| **Fallback chunks skipped on WASM load** | 0 kB (bundled eagerly) | **412.65 kB raw / 99.55 kB gzip** | `tfjs-webgl` + `tfjs-cpu` never fetched on WASM |
| **`/preview/inference` cold ready (Chromium 141)** | 222.8 ms | **101.0 ms** | **-121.8 ms (-54.7%)** |
| **`/preview/inference` cold ready (WebKit 26.0)** | 272.5 ms | **200.8 ms** | **-71.7 ms (-26.3%)** |
| **Chromium WASM JS heap (T1 → T120)** | 57.51 → 57.51 MB | **51.02 → 51.02 MB** | **-6.49 MB (-11.3%)**, 0.00 MB drift |
| **Chromium 6× CPU throttle WASM (P50 / P95 / P99)** | 7.90 / 11.70 / 12.90 ms | **2.10 / 3.20 / 4.70 ms** | `0 / 120` missed ticks, `16 / 16 / 16` tensors |
| **`preprocessImageData` intermediate `56×56` allocs/tick** | 25,088 B (`2 × 3,136` f32) | **0 B** | **-100% intermediate (-88.9% total f32 allocs/tick)** |
| **`preprocessImageData` 512×512 blank transparent** | 0.498 ms | **0.316 ms** | **1.58× faster (-36.5%)** |
| **`preprocessImageData` 512×512 blank white** | 0.589 ms | **0.320 ms** | **1.84× faster (-45.7%)** |
| **`preprocessImageData` 512×512 drawn (`bbox`)** | 1.105 ms | **0.748 ms** | **1.48× faster (-32.3%)** |
| **Quick, Draw! accuracy (375 drawings @ 100%)** | 83.7% Top-1 / 97.3% Top-5 | **83.7% Top-1 / 97.3% Top-5** | **0.0 pp (bit-for-bit identical)** |

---

## 3. Browser Runtime Benchmarks (Measured on Host M4)

Measured with `node scripts/benchmark-doodlenet.mjs --only=browser` over **120 consecutive inferences** per configuration (one full 60 s Classic round).

- **End-to-end `/preview/inference` cold ready time** (navigation → `model-status="ready"`, including page boot + WASM init + model fetch + warmup):
  - **Chromium 141:** `101.0 ms` (down from `222.8 ms` pre-P1)
  - **WebKit 26.0:** `200.8 ms` (down from `272.5 ms` pre-P1)

| Browser / Backend | Cold Load + Warmup | Cached Load (IDB Hit) | P50 Latency | P95 Latency | P99 Latency | Missed Ticks (≥500 ms) | Max rAF Frame Delta | Tensors (T1 / T60 / T120) | JS Heap (T1 → T120) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | :---: | ---: |
| **Chromium — `wasm`** | 21.1 + 9.3 ms | 10.8 ms (`true`) | **2.80 ms** | 3.40 ms | 3.70 ms | **0 / 120** | 16.8 ms | `16 / 16 / 16` | 51.02 → 51.02 MB |
| **Chromium — `webgl`** | 14.3 + 132.4 ms* | 8.6 ms (`true`) | 7.90 ms | 11.70 ms | 12.30 ms | 0 / 120 | 16.8 ms | `16 / 16 / 16` | 26.32 → 26.32 MB |
| **Chromium — `cpu`** | 20.2 + 28.3 ms | 8.7 ms (`true`) | 10.70 ms | 11.40 ms | 15.50 ms | 0 / 120 | 16.8 ms | `16 / 16 / 16` | 26.32 → 26.32 MB |
| **WebKit — `wasm`** | 22.0 + 12.0 ms | 8.0 ms (`true`) | **3.00 ms** | 4.00 ms | 4.00 ms | **0 / 120** | 18.0 ms | `16 / 16 / 16` | N/A (WebKit) |
| **WebKit — `webgl`** | 17.0 + 137.0 ms* | 7.0 ms (`true`) | 9.00 ms | 11.00 ms | 12.00 ms | 0 / 120 | 19.0 ms | `16 / 16 / 16` | N/A (WebKit) |
| **Chromium (4× CPU throttle, emulated on M4) — `wasm`** | 33.9 + 23.5 ms | 10.7 ms (`true`) | **1.30 ms** | 2.40 ms | 2.80 ms | **0 / 120** | 16.8 ms | `16 / 16 / 16` | 51.02 → 51.02 MB |
| **Chromium (6× CPU throttle, emulated on M4) — `wasm`** | 47.9 + 35.5 ms | 18.1 ms (`true`) | **2.10 ms** | 3.20 ms | 4.70 ms | **0 / 120** | 16.8 ms | `16 / 16 / 16` | 51.02 → 51.02 MB |
| **Chromium (6× CPU throttle, emulated on M4) — `webgl`** | 44.8 + 221.9 ms | 20.7 ms (`true`) | 8.20 ms | 12.30 ms | 13.90 ms | 0 / 120 | 16.8 ms | `16 / 16 / 16` | 26.32 → 26.32 MB |

> *Note on WebGL shader warmup:* Cold WebGL shader compilation varies significantly by GPU shader cache state (`132–257 ms` warm shader cache to `6,081–6,538 ms` cold shader compile on ANGLE Metal / WebKit). Single-threaded WASM SIMD consistently warmed up in **9.3–12.0 ms** (unthrottled) and **35.5 ms** (6× emulated CPU throttle), and ran **2.8×–3.9× faster** than WebGL in the P1 run (up to **8.3×** in P0 baseline) on this small `[1, 28, 28, 1]` CNN because GPU texture upload/readback overhead dominates tiny feature maps.

### Key Runtime Findings
1. **WASM-first default is decisively superior for DoodleNet:** 1.3–3.0 ms P50 inference on M4 (2.1 ms P50 / 4.7 ms P99 even under 6× emulated CPU throttling), negligible warmup, zero WebGL context-loss risk, and full fp32 accuracy.
2. **Zero tensor or heap leaks:** `tf.memory().numTensors` stayed flat at `16 / 16 / 16` (the 16 model weight/bias tensors) across all 120 inferences in every backend and browser, and Chromium JS heap showed `0.00 MB` drift between tick 1 and tick 120 (down from 57.51 MB to 51.02 MB on WASM after lazy-splitting WebGL and CPU backends).
3. **Zero missed ticks & responsive drawing:** `0 / 120` missed ticks across all 8 configurations (latency stayed `< 1%` of the 500 ms tick budget even under 6× CPU throttling).

---

## 4. Real Google Quick, Draw! Accuracy & Preprocessing Benchmark (Measured)

Measured with `node scripts/benchmark-doodlenet.mjs --only=quickdraw --per-category=25` on **375 real recognized human drawings** streamed directly from Google's public `quickdraw_dataset/full/simplified/*.ndjson` bucket (15 diverse categories × 25 drawings each: `sun`, `clock`, `house`, `cat`, `apple`, `airplane`, `bicycle`, `fish`, `star`, `umbrella`, `eyeglasses`, `guitar`, `smiley face`, `tree`, `car`). Each drawing was rendered onto a `512×512` transparent canvas matching `Surface.tsx` (`lineWidth: 10`, `lineCap: 'round'`, black ink) and evaluated through `apps/web/src/ai/preprocess.ts` and `apps/web/src/ai/predict.ts` (`bestGuess`) with the real bundled DoodleNet model.

### 4.1 Progressive Stroke Completion (Standard 360×360 Placement on 512×512, `bbox` Mode)

Updated with the scale-adaptive `56×56` 4-neighbor cross-dilation stroke-width normalization (`apps/web/src/ai/preprocess.ts`):

| Stroke Completion | Top-1 Accuracy | Top-5 Accuracy | Classic Qualifying (`≥ 70%`, Ticks 1–59) | Classic Qualifying (`≥ 35%`, Ticks 60–120) |
| --- | ---: | ---: | ---: | ---: |
| **20%** | 0.3% | 2.4% | 0.0% | 0.3% |
| **40%** | 4.3% | 11.5% | 2.1% | 3.5% |
| **60%** | 24.3% | 44.5% | 8.8% | 17.6% |
| **80%** | **58.4%** | **81.1%** | **39.2%** | **54.4%** |
| **100%** | **83.7%** | **97.3%** | **65.9%** | **81.9%** |

### 4.2 Preprocessing Ablation — Before vs. After Spatial Stroke-Width Normalization (375 Real Drawings)

On `Surface.tsx` (`512×512`, `lineWidth: 10`), large `360×360` drawings initially downsampled strokes to only `~0.62 px` on the `28×28` grid (versus Quick, Draw!'s `1.47 px` training `line_diameter = 16` in `304`-space). Adding a `2×` supersampled (`56×56`) area-average pass with scale-adaptive 4-neighbor cross dilation (active only when `avgStep28 > 8` px/cell) before `2×2` box-averaging to `28×28` closed the stroke-width gap while keeping small drawings sharp:

| Benchmark Slice (`bbox` Mode) | Before (28×28 Area-Avg + Gain) | After (56×56 Adaptive Cross-Dilate → 28×28) | Gain |
| --- | ---: | ---: | ---: |
| **360×360 @ 80% — Top-1 / Top-5** | 44.3% / 69.3% | **58.4% / 81.1%** | **+14.1 / +11.8 pp** |
| **360×360 @ 80% — Qual `≥ 70%` / `≥ 35%`** | 21.1% / 37.3% | **39.2% / 54.4%** | **+18.1 / +17.1 pp** |
| **360×360 @ 100% — Top-1 / Top-5** | 64.3% / 91.7% | **83.7% / 97.3%** | **+19.4 / +5.6 pp** |
| **360×360 @ 100% — Qual `≥ 70%` / `≥ 35%`** | 36.3% / 57.9% | **65.9% / 81.9%** | **+29.6 / +24.0 pp** |
| **Small 120×120 corner @ 100% — Top-1 / Top-5** | 77.9% / 95.7% | **77.9% / 96.5%** | **0.0 / +0.8 pp** |

### 4.3 Small Corner Drawing Comparison (`120×120` = 23.4% Width Box at `(36, 36)` on `512×512`, 100% Completion)

| Preprocessing Mode | Top-1 Accuracy | Top-5 Accuracy | Classic Qualifying (`≥ 70%`) | Classic Qualifying (`≥ 35%`) |
| --- | ---: | ---: | ---: | ---: |
| **`bbox` (default tight crop + pad)** | **77.9%** | **96.5%** | **57.3%** | **74.9%** |
| **`full` (naive full-canvas resize)** | 5.6% | 6.7% | 0.0% | 0.0% |

### 4.4 Per-Category Breakdown at 100% Completion (Standard 360×360 Box, 25 Drawings Each)

| Category | Top-1 | Top-5 | Qual `≥ 70%` | Qual `≥ 35%` |
| --- | ---: | ---: | ---: | ---: |
| `star` | 100.0% | 100.0% | 96.0% | 100.0% |
| `eyeglasses` | 92.0% | 100.0% | 80.0% | 92.0% |
| `fish` | 92.0% | 96.0% | 80.0% | 92.0% |
| `apple` | 88.0% | 100.0% | 76.0% | 88.0% |
| `umbrella` | 88.0% | 100.0% | 80.0% | 84.0% |
| `bicycle` | 88.0% | 92.0% | 64.0% | 88.0% |
| `airplane` | 84.0% | 100.0% | 64.0% | 84.0% |
| `cat` | 84.0% | 96.0% | 60.0% | 84.0% |
| `sun` | 84.0% | 92.0% | 76.0% | 84.0% |
| `tree` | 80.0% | 100.0% | 56.0% | 76.0% |
| `guitar` | 80.0% | 96.0% | 68.0% | 76.0% |
| `smiley face` | 80.0% | 96.0% | 52.0% | 76.0% |
| `house` | 80.0% | 92.0% | 56.0% | 80.0% |
| `car` | 72.0% | 100.0% | 36.0% | 64.0% |
| `clock` | 64.0% | 100.0% | 44.0% | 60.0% |

---

## 5. Measured Results vs. Mid-Range Mobile Projections

> **Important Distinction:** Every figure in Sections 2–4 above was measured on an **Apple M4 laptop** (including the 4× and 6× Chromium DevTools CPU-throttled runs). **Browser CPU throttling is an approximation and is NOT equivalent to testing on physical Android or iOS devices**, which differ in thermal throttling, memory bandwidth, ARM NEON SIMD throughput, WebKit JIT/WASM behavior, and cellular network latency.

| Metric | Measured on M4 (Chromium WASM, 6× Emulated Throttle) | Projected Mid-Range Android (e.g., Snapdragon 6xx/7xx, Chrome) | Projected Modern iPhone (iOS Safari ≥16.4, WASM SIMD) | Status |
| --- | ---: | ---: | ---: | --- |
| **First-visit network transfer** | 2.37 MB gzip (local loopback) | ~1.5–4.0 s on 4G / ~0.5–1.5 s on Wi-Fi | ~1.0–3.0 s on 4G / ~0.4–1.0 s on Wi-Fi | **Estimate** (network-dependent) |
| **Cold WASM init + warmup** | 83.4 ms | ~250–600 ms | ~80–200 ms | **Estimate** — physical test required |
| **Cached load (IndexedDB/HTTP)** | 18.1 ms | ~30–100 ms | ~15–60 ms (HTTP fallback in Private Mode) | **Estimate** — physical test required |
| **Per-tick inference latency (P50 / P95)** | 2.1 ms / 3.2 ms | ~10–30 ms / ~20–50 ms | ~3–10 ms / ~6–18 ms | **Estimate** — physical test required |
| **Missed ticks at 500 ms cadence** | 0 / 120 | Expected 0 / 120 (headroom >10×) | Expected 0 / 120 (headroom >25×) | **Estimate** — physical test required |

**Required pre-release validation:** Run `/preview/inference` and `/preview/play` directly on at least one physical mid-range Android Chrome device and one physical iPhone (Safari + Private Browsing mode) to confirm cold load time, thermal stability over a 10-round match, touch drawing smoothness, and portrait/landscape rotation behavior.

---

## 6. Reproducing These Benchmarks

```bash
# Ensure production bundle exists for asset size measurement
npm run build

# Run the complete suite (assets + Chromium/WebKit browser benchmarks + 375 Quick, Draw! drawings)
node scripts/benchmark-doodlenet.mjs

# Or run individual sections:
node scripts/benchmark-doodlenet.mjs --only=assets
node scripts/benchmark-doodlenet.mjs --only=browser
node scripts/benchmark-doodlenet.mjs --only=quickdraw --per-category=25
```

All Quick, Draw! samples are streamed in memory via HTTP `Range` requests with zero temporary files written to disk.
