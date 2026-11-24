/// <reference types="vitest/config" />
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { msw } from 'msw/vite'
import { defineConfig, type Plugin } from 'vite'

import { pagePolicy } from './csp.ts'

const src = fileURLToPath(new URL('./src', import.meta.url))

/**
 * Modes:
 * - `development` (`npm run dev`): the mock manager API in the browser.
 * - `e2e` (`npm run build:e2e`): an optimised build with the mock API, written
 *   to `dist-e2e/` for the end-to-end tests.
 * - `production` (`npm run build`): what the package ships in `web/`. No mock
 *   code and no service worker.
 *
 * QTS serves the page under `/IcloudVault/`, so every URL in the build is
 * relative (`base: './'`), and the page calls its API as `api/v1/…`.
 */
export default defineConfig(({ mode }) => {
  const mock = mode === 'development' || mode === 'e2e' || mode === 'test'

  return {
    base: './',
    plugins: [
      react(),
      tailwindcss(),
      mock && msw(),
      policyMeta(),
      preloadLatinFont(),
      fontLicences(),
    ],
    resolve: {
      alias: [
        { find: '@/dev/extras', replacement: `${src}/dev/${mock ? 'extras' : 'none'}.ts` },
        { find: '@', replacement: src },
      ],
    },
    define: {
      __MOCK_API__: JSON.stringify(mock),
      __MOCK_SPEED__: JSON.stringify(mode === 'e2e' ? 40 : 10),
    },
    build: {
      outDir: mode === 'e2e' ? 'dist-e2e' : 'dist',
      emptyOutDir: true,
      target: 'es2022',
      // No data: URIs, so the policy can stay at font-src 'self'.
      assetsInlineLimit: 0,
      reportCompressedSize: true,
      // React and its DOM renderer are most of the script (about 450 kB minified, 145 kB gzip).
      chunkSizeWarningLimit: 500,
    },
    server: { port: 5173, strictPort: false },
    test: {
      environment: 'jsdom',
      setupFiles: ['./src/test/setup.ts'],
      include: ['src/**/*.test.{ts,tsx}'],
      restoreMocks: true,
      css: false,
    },
  }
})

/** Writes the page's policy (csp.ts) into the built index.html, before any script. */
function policyMeta(): Plugin {
  return {
    name: 'icv:policy-meta',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler: () => [
        {
          tag: 'meta',
          attrs: { 'http-equiv': 'Content-Security-Policy', content: pagePolicy },
          injectTo: 'head-prepend',
        },
      ],
    },
  }
}

/** Preloads the Latin Instrument Sans file, so the first paint already uses it. */
function preloadLatinFont(): Plugin {
  return {
    name: 'icv:preload-latin-font',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler(_html, ctx) {
        const file = Object.keys(ctx.bundle ?? {}).find((name) =>
          /instrument-sans-latin-wght-normal-[\w-]+\.woff2$/.test(name),
        )
        if (!file) return []
        return [
          {
            tag: 'link',
            attrs: {
              rel: 'preload',
              href: `./${file}`,
              as: 'font',
              type: 'font/woff2',
              crossorigin: '',
            },
            injectTo: 'head',
          },
        ]
      },
    },
  }
}

/** Ships the SIL Open Font License of each bundled font next to the files. */
function fontLicences(): Plugin {
  const packages = ['@fontsource-variable/instrument-sans', '@fontsource/ibm-plex-mono']
  return {
    name: 'icv:font-licences',
    apply: 'build',
    generateBundle() {
      const text = packages
        .map((name) => {
          const path = fileURLToPath(new URL(`./node_modules/${name}/LICENSE`, import.meta.url))
          return `${name}\n${'='.repeat(name.length)}\n\n${readFileSync(path, 'utf8').trim()}\n`
        })
        .join('\n\n')
      this.emitFile({ type: 'asset', fileName: 'licenses/fonts.txt', source: text })
    },
  }
}
