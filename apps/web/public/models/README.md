# DoodleNet 345-Class TensorFlow.js Model

Bundled in `apps/web/public/models/doodlenet/` for 100% local in-browser inference.

## Source & Provenance

- **Canonical source:** `ml5js/ml5-data-and-models` commit `efbdafa2ce917fb870acb7c034daf91c51d56bfe` (`models/doodlenet/`, committed directly by DoodleNet author Yining Shi on 2019-05-23).
- **Immutable CDN URLs:**
  - `https://cdn.jsdelivr.net/gh/ml5js/ml5-data-and-models@efbdafa2ce917fb870acb7c034daf91c51d56bfe/models/doodlenet/model.json`
  - `https://cdn.jsdelivr.net/gh/ml5js/ml5-data-and-models@efbdafa2ce917fb870acb7c034daf91c51d56bfe/models/doodlenet/group1-shard1of1.bin`
  - `https://cdn.jsdelivr.net/gh/ml5js/ml5-data-and-models@efbdafa2ce917fb870acb7c034daf91c51d56bfe/models/doodlenet/class_names.txt`
- **Upstream origin:** [`yining1023/doodleNet`](https://github.com/yining1023/doodleNet) (`model-tfjs/`, byte-for-byte identical).

## Licensing & Attribution

- **Model weights & manifest (`ml5js/ml5-data-and-models`):** MIT License (`Copyright (c) 2018 ml5`, contributed by Yining Shi). Redistribution permitted with this license notice.
- **Training dataset (`googlecreativelab/quickdraw-dataset`):** Google's *Quick, Draw!* dataset, made available under [Creative Commons Attribution 4.0 International (CC-BY 4.0)](https://creativecommons.org/licenses/by/4.0/).

## Integrity Digests (SHA-256)

| File | Raw Size | Gzip Size | SHA-256 |
| --- | ---: | ---: | --- |
| `model.json` | 6,801 B | 806 B | `b652eae4c567f2fff69c37b2f365f8622ad2712d88d32c7ac9187700266c0e46` |
| `group1-shard1of1.bin` | 2,176,804 B | 2,026,111 B | `91111f7bb89a7c41983e75d53f33c26b997d77d08a5c2801cbf51f07c443df83` |
| `class_names.txt` | 2,791 B | 1,555 B | `1bd82a29940199b411bf0ea54f3a1ee894c9f97bcffc674a369f037a770cbf5c` |

Run `npm run verify:model` to validate digests, topology, and 345/345 label parity with `packages/vocabulary/categories.json`.

## Architecture & Preprocessing

- **Format:** TensorFlow.js `layers-model` (`keras v2.2.4-tf`, `Sequential`, 544,201 float32 parameters).
- **Input:** `[1, 28, 28, 1]` `float32`, channels-last (`NHWC`).
- **Topology:** `Conv2D(16)×2 → MaxPool2D → Conv2D(32)×2 → MaxPool2D → Conv2D(64)×2 → MaxPool2D → Dropout(0.1) → Flatten(576) → Dense(512, tanh) → Dense(345, softmax)`.
- **Output:** `[1, 345]` `float32` softmax probabilities in exact `class_names.txt` order (matching `packages/vocabulary/categories.json` after `_` → space).
- **Expected Pixel Distribution:** Background = `0.0`, ink = `1.0`, continuous anti-aliased float32 in `[0, 1]`. Because Quick, Draw! `numpy_bitmap` training samples are centered and scaled to fit a padded `28×28` square, `apps/web/src/ai/preprocess.ts` defaults to tight ink bounding-box crop (`bbox` mode) with a minimum-size floor and ~15% square padding before area-averaged downsampling to `28×28`.
