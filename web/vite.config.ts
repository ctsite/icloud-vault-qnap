/// <reference types="vitest/config" />
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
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
      bundledLicences(),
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

/** The MIT licence's permission notice, for a package that names it without shipping the file. */
const mitText = `Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`

/** The licences a bundled package may have (SPDX expressions as package.json says them). */
const allowedLicences = new Set([
  'MIT',
  'ISC',
  'Apache-2.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  '0BSD',
  'MIT OR Apache-2.0',
  'Apache-2.0 OR MIT',
])

/**
 * Ships the licence and copyright notices of every npm package the build
 * takes code from, as `licenses/javascript.txt` (the fonts have
 * `licenses/fonts.txt`). The list comes from the modules the bundle was
 * made of, so it follows the dependencies by itself; a package under a
 * licence not in `allowedLicences` stops the build until someone checks it.
 */
function bundledLicences(): Plugin {
  const fonts = /^@fontsource(-variable)?\//
  return {
    name: 'icv:bundled-licences',
    apply: 'build',
    generateBundle(_options, bundle) {
      const ids = new Set<string>(this.getModuleIds())
      for (const item of Object.values(bundle)) {
        if (item.type === 'chunk') for (const id of item.moduleIds) ids.add(id)
      }
      const roots = new Map<string, string>()
      // Tailwind's own CSS (its base styles) is in the stylesheet.
      roots.set(
        'tailwindcss',
        fileURLToPath(new URL('./node_modules/tailwindcss', import.meta.url)),
      )
      for (const id of ids) {
        const path = id.replace(/^\0/, '').split('?')[0] ?? ''
        const at = path.lastIndexOf('/node_modules/')
        if (at < 0) continue
        const rest = path.slice(at + '/node_modules/'.length).split('/')
        const name = rest[0]?.startsWith('@') ? `${rest[0]}/${rest[1]}` : (rest[0] ?? '')
        if (!name || fonts.test(name)) continue
        roots.set(name, join(path.slice(0, at), 'node_modules', name))
      }
      const sections: string[] = []
      for (const [name, dir] of [...roots].sort(([a], [b]) => a.localeCompare(b))) {
        const meta = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as {
          version?: string
          license?: string
          repository?: string | { url?: string }
          author?: string | { name?: string }
        }
        const licence = meta.license ?? 'UNKNOWN'
        if (!allowedLicences.has(licence)) {
          this.error(`${name}: licence ${licence} is not in allowedLicences (vite.config.ts)`)
        }
        const files = readdirSync(dir)
          .filter((f) => /^(licen[cs]e|copying|notice)/i.test(f))
          .filter((f) => statSync(join(dir, f)).isFile())
          .sort()
        if (files.length === 0 && licence !== 'MIT') {
          this.error(`${name}: no licence file in ${dir}`)
        }
        const repository =
          typeof meta.repository === 'string' ? meta.repository : (meta.repository?.url ?? '')
        const title = `${name} ${meta.version ?? ''}`.trim()
        const head = [title, '='.repeat(title.length), '', `Licence: ${licence}`]
        if (repository) head.push(`Source: ${repository.replace(/^git\+/, '')}`)
        const texts = files.map((f) => readFileSync(join(dir, f), 'utf8').trim())
        if (texts.length === 0) {
          // An MIT package without its file: the licence, with the author package.json names.
          const author = typeof meta.author === 'string' ? meta.author : (meta.author?.name ?? '')
          texts.push(`MIT License\n\nCopyright (c) ${author}\n\n${mitText}`)
        }
        sections.push([...head, '', ...texts].join('\n'))
      }
      const intro = [
        'Third-party software in the QTS page of Vault for iCloud',
        '',
        'The management page (built with Vite) includes code from these npm packages,',
        'each under its own licence. The fonts are listed in fonts.txt.',
      ].join('\n')
      this.emitFile({
        type: 'asset',
        fileName: 'licenses/javascript.txt',
        source: `${intro}\n\n\n${sections.join('\n\n\n')}\n`,
      })
    },
  }
}
