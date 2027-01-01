import { copyFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const srcDir = join(root, 'node_modules', '@tensorflow', 'tfjs-backend-wasm', 'dist')
const outDir = join(root, 'apps', 'web', 'public', 'tfjs-wasm')

if (!existsSync(srcDir)) {
  console.warn(`tfjs-backend-wasm dist not found at ${srcDir}; skipping sync.`)
  process.exit(0)
}

mkdirSync(outDir, { recursive: true })
const wasmFiles = readdirSync(srcDir).filter(name => name.endsWith('.wasm'))
for (const file of wasmFiles) {
  copyFileSync(join(srcDir, file), join(outDir, file))
}
console.log(`Synced ${wasmFiles.length} TF.js WASM binaries to apps/web/public/tfjs-wasm/`)
