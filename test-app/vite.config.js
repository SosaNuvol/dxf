import { defineConfig } from 'vite'
import { viteSingleFile } from 'vite-plugin-singlefile'

// `npm run build:single` makes one self-contained HTML file in dist-single/
// that opens straight from disk, with no server.
export default defineConfig(({ mode }) =>
  mode === 'single'
    ? {
        base: './',
        publicDir: false,
        plugins: [viteSingleFile()],
        build: { outDir: 'dist-single', chunkSizeWarningLimit: 4000 },
      }
    : { build: { chunkSizeWarningLimit: 4000 } },
)
