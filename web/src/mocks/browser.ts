import { network } from 'virtual:msw'

import { createDb, isScenario, loadDb, saveDb, type MockDb } from './db'
import { createHandlers } from './handlers'
import { applyTweaks } from './tweaks'

/**
 * Starts the mock manager API in the browser (development and the e2e
 * build). `?mock=<scenario>` in the address starts over with a scenario
 * (fresh, reinstall, running, ready; see db.ts), and `&tweak=<name>`
 * (repeatable) changes it (tweaks.ts). Both are then removed from the
 * address, so a reload keeps the state.
 */
export async function startBrowserMock(): Promise<void> {
  const url = new URL(window.location.href)
  const requested = url.searchParams.get('mock')
  let db: MockDb
  if (isScenario(requested)) {
    db = createDb(requested)
    applyTweaks(db, url.searchParams.getAll('tweak'))
    saveDb(db)
    url.searchParams.delete('mock')
    url.searchParams.delete('tweak')
    window.history.replaceState(window.history.state, '', url.toString())
  } else {
    db = loadDb('running')
  }
  network.configure({
    handlers: createHandlers({
      get: () => db,
      save: () => saveDb(db),
      latency: import.meta.env.DEV ? 120 : 0,
    }),
    // Only the API is mocked; the page's own files and fonts go to the network.
    onUnhandledFrame: 'bypass',
  })
  await network.enable()
}
