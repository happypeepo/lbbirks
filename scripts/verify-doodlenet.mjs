import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const modelDir = join(root, 'apps', 'web', 'public', 'models', 'doodlenet')
const vocabPath = join(root, 'packages', 'vocabulary', 'categories.json')

export const DOODLENET_DIGESTS = {
  'model.json': 'b652eae4c567f2fff69c37b2f365f8622ad2712d88d32c7ac9187700266c0e46',
  'group1-shard1of1.bin': '91111f7bb89a7c41983e75d53f33c26b997d77d08a5c2801cbf51f07c443df83',
  'class_names.txt': '1bd82a29940199b411bf0ea54f3a1ee894c9f97bcffc674a369f037a770cbf5c',
}

function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex')
}

for (const [file, expected] of Object.entries(DOODLENET_DIGESTS)) {
  const actual = sha256(readFileSync(join(modelDir, file)))
  if (actual !== expected) {
    throw new Error(`SHA-256 mismatch for ${file}: expected ${expected}, got ${actual}`)
  }
}

const manifest = JSON.parse(readFileSync(join(modelDir, 'model.json'), 'utf8'))
if (manifest.format !== 'layers-model') {
  throw new Error(`Unexpected model format: ${manifest.format}`)
}
const layers = manifest.modelTopology?.model_config?.config?.layers ?? []
const inputShape = layers[0]?.config?.batch_input_shape
const outputLayer = layers.at(-1)?.config
if (JSON.stringify(inputShape) !== JSON.stringify([null, 28, 28, 1])) {
  throw new Error(`Unexpected input shape: ${JSON.stringify(inputShape)}`)
}
if (outputLayer?.units !== 345 || outputLayer?.activation !== 'softmax') {
  throw new Error(`Unexpected output layer: ${JSON.stringify(outputLayer)}`)
}

const modelLabels = readFileSync(join(modelDir, 'class_names.txt'), 'utf8')
  .trimEnd()
  .split('\n')
  .map(label => label.replaceAll('_', ' '))
const repoLabels = JSON.parse(readFileSync(vocabPath, 'utf8'))

if (modelLabels.length !== 345 || repoLabels.length !== 345) {
  throw new Error(`Expected 345 labels, got model=${modelLabels.length} repo=${repoLabels.length}`)
}
for (let i = 0; i < 345; i++) {
  if (modelLabels[i] !== repoLabels[i]) {
    throw new Error(`Label mismatch at index ${i}: model="${modelLabels[i]}" vs repo="${repoLabels[i]}"`)
  }
}

console.log('Verified DoodleNet model hashes, [1,28,28,1]->[1,345] softmax topology, and 345/345 label parity.')
