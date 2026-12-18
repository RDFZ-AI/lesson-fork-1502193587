import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

const raw = process.env.NEXT_PUBLIC_BASE_PATH || process.env.BASE_PATH || '/'
const base = ('/' + raw.replace(/^\/+|\/+$/g, '') + '/').replace(/^\/\/$/, '/')
const bp = base === '/' ? '' : base.replace(/\/$/, '')
const BUILD_ID = new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 14)
export default defineConfig({
  base,
  plugins: [react()],
  define: { __BUILD_ID__: JSON.stringify(BUILD_ID) },
  server: {
    host: true,
    port: 5173,
    proxy: {
      [bp + '/api']: { target: 'http://127.0.0.1:8790', changeOrigin: true },
      [bp + '/samples']: { target: 'http://127.0.0.1:8790', changeOrigin: true },
    },
  },
  build: { outDir: 'dist', sourcemap: false },
})
