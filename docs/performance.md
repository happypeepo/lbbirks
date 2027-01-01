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
| `apps/web/dist/assets/tfjs-*.js` (`tfjs` chunk) | 969.17 kB | 250.58 kB | Code-split TF.js core + layers + backends |
| `apps/web/dist/assets/index-*.js` (app chunk) | 309.93 kB | 95.94 kB | React 19 + Socket.IO client + app logic + preview routes |
| `apps/web/dist/assets/index-*.css` | 7.34 kB | 1.91 kB | Stylesheets |
| **Total first-visit download (WASM SIMD path)** | **~3.83 MB** | **~2.46 MB** | Cached across reloads via HTTP cache + IndexedDB (`indexeddb://lbbirks-doodlenet-v1`) |

---

## 3. Browser Runtime Benchmarks (Measured on Host M4)

Measured with `node scripts/benchmark-doodlenet.mjs --only=browser` over **120 consecutive inferences** per configuration (one full 60 s Classic round).

- **End-to-end `/preview/inference` cold ready time** (navigation → `model-status="ready"`, including page boot + WASM init + model fetch + warmup):
  - **Chromium 141:** `222.8 ms`
  - **WebKit 26.0:** `272.5 ms`

| Browser / Backend | Cold Load + Warmup | Cached Load (IDB Hit) | P50 Latency | P95 Latency | P99 Latency | Missed Ticks (≥500 ms) | Max rAF Frame Delta | Tensors (T1 / T60 / T120) | JS Heap (T1 → T120) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | :---: | ---: |
| **Chromium — `wasm`** | 21.9 + 12.7 ms | 4.6 ms (`true`) | **1.00 ms** | 1.30 ms | 1.70 ms | **0 / 120** | 16.8 ms | `16 / 16 / 16` | 57.51 → 57.51 MB |
| **Chromium — `webgl`** | 16.2 + 6,081.8 ms | 4.3 ms (`true`) | 8.30 ms | 12.90 ms | 13.30 ms | 0 / 120 | 16.8 ms | `16 / 16 / 16` | 26.32 → 26.32 MB |
| **Chromium — `cpu`** | 19.9 + 38.8 ms | 5.9 ms (`true`) | 12.10 ms | 15.60 ms | 16.20 ms | 0 / 120 | 33.3 ms | `16 / 16 / 16` | 19.55 → 19.55 MB |
| **WebKit — `wasm`** | 23.0 + 17.0 ms | 7.0 ms (`true`) | **2.00 ms** | 4.00 ms | 4.00 ms | **0 / 120** | 36.0 ms | `16 / 16 / 16` | N/A (WebKit) |
| **WebKit — `webgl`** | 20.0 + 257.0 ms* | 9.0 ms (`true`) | 7.00 ms | 11.00 ms | 11.00 ms | 0 / 120 | 35.0 ms | `16 / 16 / 16` | N/A (WebKit) |
| **Chromium (4× CPU throttle, emulated on M4) — `wasm`** | 63.1 + 49.7 ms | 18.4 ms (`true`) | **4.30 ms** | 5.90 ms | 7.60 ms | **0 / 120** | 16.8 ms | `16 / 16 / 16` | 57.51 → 57.51 MB |
| **Chromium (6× CPU throttle, emulated on M4) — `wasm`** | 183.7 + 109.0 ms | 29.3 ms (`true`) | **7.90 ms** | 11.70 ms | 12.90 ms | **0 / 120** | 16.8 ms | `16 / 16 / 16` | 57.51 → 57.51 MB |
| **Chromium (6× CPU throttle, emulated on M4) — `webgl`** | 90.7 + 438.2 ms | 23.2 ms (`true`) | 11.90 ms | 15.20 ms | 19.00 ms | 0 / 120 | 16.8 ms | `16 / 16 / 16` | 28.04 → 28.04 MB |

> *Note on WebGL shader warmup:* Cold WebGL shader compilation varied significantly by GPU shader cache state (`257 ms` warm shader cache to `6,538 ms` cold shader compile on WebKit, and `6,081.8 ms` on Chromium ANGLE Metal). Single-threaded WASM SIMD consistently warmed up in **12.7–17.0 ms** (unthrottled) and **109.0 ms** (6× emulated CPU throttle), and ran **3.5×–8.3× faster** than WebGL on this small `[1, 28, 28, 1]` CNN because GPU texture upload/readback overhead dominates tiny feature maps.

### Key Runtime Findings
1. **WASM-first default is decisively superior for DoodleNet:** 1–2 ms inference on M4 (7.9 ms P50 / 12.9 ms P99 even under 6× emulated CPU throttling), negligible warmup, zero WebGL context-loss risk, and full fp32 accuracy.
2. **Zero tensor or heap leaks:** `tf.memory().numTensors` stayed flat at `16 / 16 / 16` (the 16 model weight/bias tensors) across all 120 inferences in every backend and browser, and Chromium JS heap showed `0.00 MB` drift between tick 1 and tick 120.
3. **Zero missed ticks & responsive drawing:** `0 / 120` missed ticks across all 8 configurations (latency stayed `< 2.6%` of the 500 ms tick budget even under 6× CPU throttling).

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
| **First-visit network transfer** | 2.44 MB gzip (local loopback) | ~1.5–4.0 s on 4G / ~0.5–1.5 s on Wi-Fi | ~1.0–3.0 s on 4G / ~0.4–1.0 s on Wi-Fi | **Estimate** (network-dependent) |
| **Cold WASM init + warmup** | 292.7 ms | ~250–600 ms | ~80–200 ms | **Estimate** — physical test required |
| **Cached load (IndexedDB/HTTP)** | 29.3 ms | ~30–100 ms | ~15–60 ms (HTTP fallback in Private Mode) | **Estimate** — physical test required |
| **Per-tick inference latency (P50 / P95)** | 7.9 ms / 11.7 ms | ~10–30 ms / ~20–50 ms | ~3–10 ms / ~6–18 ms | **Estimate** — physical test required |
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
