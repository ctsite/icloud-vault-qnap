# The management page

The page QTS administrators open from the QTS desktop to install and manage
the Vault for iCloud container: the first-install wizard, status, setup code,
updates of the service and of this package, settings, the log and the
container's operations. It never shows photos or iCloud accounts; those are
on the Vault for iCloud website.

It is a static bundle that QTS's administration web server serves under
`/IcloudVault/`, so every URL in it is relative and its API calls go to
`api/v1/…` next to it. The API is the package's manager program, described
in [`../docs/api.md`](../docs/api.md).

## Getting started

Node 22.18 or newer.

```sh
cd web
npm install
npm run dev          # http://localhost:5173, with the mock manager API in the browser
```

### The mock manager API

Development builds and the end-to-end build answer the API in the browser
(MSW, `src/mocks/`), keeping their state in the tab's `sessionStorage`, so a
reload (the page reloads itself after the package upgrades) keeps it. Add
`?mock=<scenario>` to the address to start over, and `&tweak=<name>`
(repeatable) to change it:

| Scenario    | State                                                                                                             |
| ----------- | ----------------------------------------------------------------------------------------------------------------- |
| `fresh`     | No container yet: the install wizard                                                                              |
| `reinstall` | No container, but the folders of a removed one (with its data) are offered                                        |
| `running`   | Running for 5 minutes, setup code shown, both the package and the service can be upgraded, in order (the default) |
| `ready`     | Running for days, set up, up to date                                                                              |

Tweaks (`src/mocks/tweaks.ts`) change the updates (`up-to-date`,
`service-update`, `package-update`, `both-updates`, `check-failed`,
`never-checked`), the container (`stopped`, `exited`, `starting`,
`unhealthy`, `restarting`), the network (`own-fixed`, `own-dhcp`, `moved`
for an address the router changed, `mapped`, `no-networks`, `probe-broken`,
`port-8090-taken`), the domain name (`domain`, pointing at the website;
`domain-elsewhere`, `domain-missing`, `domain-slow` for a resolver that does
not answer, `domain-long`), the folders (`more-folders`), what an install pulls
(`install-newest-fits`, `install-newest-out-of-range`, `install-needs-package`,
`install-none-fits`, `install-github-down`, `install-rate-limited`,
`install-checking` for a GitHub that does not answer, `install-version-changes`
for a release that arrives as Install is pressed, `install-data-newer` for a
data folder of a newer version), hold a job at one moment for a screenshot
(`job-upgrading`, `job-upgrade-done`, `job-rolled-back`, `job-package-upgrading`,
`job-installing`, `job-install-dhcp`, `job-applying`, `job-apply-done`,
`job-apply-taken`, `job-ports`, …, and `held-<kind>-<reason>` for any job kind
and failure reason of `docs/api.md`, such as `held-install-disk_full` or
`held-stop-running`), make the next job fail (`fail-download`,
`fail-health`, `fail-memory`, `fail-checksum`, `fail-signature`, `fail-apply`, `fail-start`,
`fail-install-port`), or end the session (`expired`, `not-admin`,
`docker-down`, `qts-down`, `offline`).

The mock's jobs follow the clock, ten times faster than real in development
(forty in the e2e build); `slow` runs them at four times.

## Scripts

| Script                 | What it does                                                                                                   |
| ---------------------- | -------------------------------------------------------------------------------------------------------------- |
| `npm run dev`          | Development server with the mock API                                                                           |
| `npm run build`        | Type-checks and builds what the package ships into `dist/` (no mock, no service worker)                        |
| `npm run build:e2e`    | An optimised build with the mock API into `dist-e2e/`, for the end-to-end tests                                |
| `npm run serve`        | Serves `dist-e2e/` the way QTS does: under `/IcloudVault/`, with the package's headers                         |
| `npm run lint`         | ESLint (type-aware, with accessibility rules) and Prettier                                                     |
| `npm run typecheck`    | TypeScript, strict                                                                                             |
| `npm run test`         | Unit tests (Vitest, jsdom, MSW)                                                                                |
| `npm run test:e2e`     | Builds `dist-e2e/` and runs Playwright in the installed Google Chrome                                          |
| `npm run test:manager` | Builds `dist/` and runs it against the real manager (`../manager`, with Rust): install, an upgrade, a rollback |

The end-to-end tests use `channel: 'chrome'`, the Google Chrome already on
the machine; Playwright downloads no browser. They run against
`scripts/serve.ts`, which sends the header policy of the package's Apache
configuration, while the page carries its own stricter policy in a `<meta>`
element (`csp.ts`); every test fails on a console error or warning, an
uncaught exception or a policy violation. Each runs eight times: at 1440 and
390 px wide, light and dark, in Traditional Chinese and English.
`ICV_E2E_PORT` (default 4190) picks the port.

`ICV_SHOTS_DIR=/some/dir npm run test:e2e` also saves a screenshot of every
screen and state, in `<width>-<theme>/` (Traditional Chinese) and
`en-<width>-<theme>/`.

## Layout of `web/`

```
csp.ts                    the page's policy (a <meta> element) and the package's header policy
public/boot.js            sets the language and the colour scheme before the first paint
scripts/serve.ts          the e2e server: the build under /IcloudVault/ with the package's headers
scripts/keys.ts           lists translation keys the Chinese file lacks
e2e/                      Playwright tests (against the mock)
e2e-manager/              Playwright tests against the real manager (manager/tests/bridge.rs)
src/
  api/                    types.ts (the contract), client.ts, endpoints.ts, jobs.ts (polling), messages.ts
  app/                    the root, the hash route, the page state
  components/icons/       line icons and the product mark (the website's set)
  components/ui/          the components (the website's, trimmed)
  components/shell/       header, log view
  features/               access states, wizard, network, folders, status, settings, log, jobs, config fields
  i18n/                   i18next set-up, language choice, spacing, labels, the translation file
  lib/                    folder rules, network and address rules, versions, update plan, formatting
  mocks/                  the mock manager API (MSW handlers, state, jobs, tweaks)
  styles/                 tokens, fonts
```

## Conventions

- **Text.** English is the source and the key; `src/i18n/locales/zh-TW.json`
  is the only other language and the only place Chinese may appear. Messages
  from the manager are `{key, args}` with English keys, listed in
  `src/api/messages.ts` and in `docs/api.md` (a test keeps the two the same).
  `src/i18n/completeness.test.ts` finds every key in the source and fails on
  a missing, unused or mismatched translation. A translation has no space
  beside a placeholder; `src/i18n/spacing.ts` adds one where Chinese meets a
  Latin word or a number.
- **Language.** QTS's own language (its `nas_lang` cookie: Traditional
  Chinese for `TCH`, English otherwise), else the browser's (Traditional
  Chinese or English), else English.
- **Theme.** Follows the system, light or dark.
- **Fonts.** Instrument Sans for Latin text and IBM Plex Mono for paths,
  logs and codes, both bundled (WOFF2). Chinese uses the system's fonts;
  `boot.js` sets `<html lang>` before the first paint so they pick Traditional
  glyphs.
- **Security.** No inline script, no injected HTML, no style attributes in
  markup (React's `style` prop goes through the CSSOM), nothing from another
  origin.
- **Design.** The website's tokens and components: one primary button per
  screen, status as a dot and words, motion only in answer to a person.
