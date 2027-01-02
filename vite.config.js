import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'
import { nadajWersje, workbox } from './pwa.config.js'

// https://vite.dev/config/
export default defineConfig({
  plugins: [
    react(),
    // Service worker: precache zbudowanych zasobów, żeby aplikacja startowała
    // offline (kolejka offline w JS obsługuje dane; SW obsługuje sam shell).
    // Manifest utrzymujemy ręcznie w public/site.webmanifest (manifest: false).
    VitePWA({
      registerType: 'autoUpdate',
      injectRegister: false, // rejestruje src/lib/nowaWersja.js
      manifest: false,
      workbox,
      integration: { beforeBuildServiceWorker: ({ workbox: opcje }) => nadajWersje(opcje.globDirectory, opcje) },
    }),
  ],
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: './src/test/setup.js',
  },
})
