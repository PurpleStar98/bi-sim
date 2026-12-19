import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
import pkg from './package.json' with { type: 'json' };

// base './' -> läuft in jedem Unterordner (z. B. GitHub Pages)
export default defineConfig({
  base: './',
  define: { __APP_VERSION__: JSON.stringify(pkg.version) },
  plugins: [
    react(),
    VitePWA({
      // 'prompt': neue Version wartet, bis der Nutzer sie annimmt (oder die App neu startet) – kein Neuladen mitten im Training
      registerType: 'prompt',
      includeAssets: ['favicon.svg', 'icons/*.png'],
      manifest: {
        name: 'BI-SIM – Bielefeld Orientation Simulator',
        short_name: 'BI-SIM',
        description: 'Orientierungstraining für Bielefeld: Straßen, Kreuzungen, Routen, Simulation.',
        lang: 'de',
        start_url: './',
        scope: './',
        display: 'standalone',
        orientation: 'any',
        background_color: '#10151c',
        theme_color: '#1f3a5f',
        icons: [
          { src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        // App und Bielefeld-Daten werden vollständig für den Offline-Betrieb gespeichert
        globPatterns: ['**/*.{js,mjs,css,html,svg,png,json,geojson,woff2}'],
        maximumFileSizeToCacheInBytes: 8 * 1024 * 1024,
        navigateFallback: 'index.html',
        runtimeCaching: [
          {
            // Luftbilder NRW: bereits angesehene Ausschnitte offline verfügbar
            urlPattern: /^https:\/\/www\.wmts\.nrw\.de\/.*/,
            handler: 'CacheFirst',
            options: { cacheName: 'nrw-dop', expiration: { maxEntries: 2500, maxAgeSeconds: 60 * 60 * 24 * 60 }, cacheableResponse: { statuses: [0, 200] } },
          },
          {
            // Online-Karte: bereits angesehene Ausschnitte bleiben offline verfügbar
            urlPattern: /^https:\/\/tiles\.openfreemap\.org\/.*/,
            handler: 'CacheFirst',
            options: { cacheName: 'openfreemap', expiration: { maxEntries: 4000, maxAgeSeconds: 60 * 60 * 24 * 30 }, cacheableResponse: { statuses: [0, 200] } },
          },
        ],
      },
    }),
  ],
  build: { chunkSizeWarningLimit: 1500 },
});
