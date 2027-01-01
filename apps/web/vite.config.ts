import { defineConfig } from 'vite'

export default defineConfig({
  server: { proxy: { '/socket.io': { target: 'http://127.0.0.1:3001', ws: true } } },
  optimizeDeps: {
    // Pre-bundle lazy fallback backends in dev so dynamic import() never triggers a mid-session Vite reload.
    include: ['@tensorflow/tfjs-backend-webgl', '@tensorflow/tfjs-backend-cpu'],
  },
  build: {
    rollupOptions: {
      output: {
        chunkFileNames(chunkInfo) {
          if (chunkInfo.facadeModuleId?.includes('@tensorflow/tfjs-backend-cpu')) {
            return 'assets/tfjs-cpu-[hash].js'
          }
          return 'assets/[name]-[hash].js'
        },
        manualChunks(id) {
          if (id.includes('@tensorflow/tfjs-backend-webgl')) return 'tfjs-webgl'
          if (
            id.includes('@tensorflow/tfjs-core') ||
            id.includes('@tensorflow/tfjs-layers') ||
            id.includes('@tensorflow/tfjs-backend-wasm')
          ) {
            return 'tfjs'
          }
        },
      },
    },
  },
})
