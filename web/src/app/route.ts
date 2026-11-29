import { useSyncExternalStore } from 'react'

/**
 * The page's few places, in the address's hash: QTS serves static files with
 * no fallback, so a path route would not survive a reload.
 *
 *   #/                   status (or the install wizard when there is no container)
 *   #/settings           the settings, applied together
 *   #/settings/network   the settings with the website's address open
 *   #/settings/domain    the settings with the domain name open
 *   #/log                the container's log
 *   #/jobs/<id>          a job's progress and result
 */
export type Route =
  | { name: 'status' }
  | { name: 'settings'; open?: 'network' | 'domain' }
  | { name: 'log' }
  | { name: 'job'; id: string }

export function parseRoute(hash: string): Route {
  const path = hash.replace(/^#/, '')
  if (path === '/settings') return { name: 'settings' }
  if (path === '/settings/network') return { name: 'settings', open: 'network' }
  if (path === '/settings/domain') return { name: 'settings', open: 'domain' }
  if (path === '/log') return { name: 'log' }
  const job = /^\/jobs\/([\w-]+)$/.exec(path)
  if (job?.[1]) return { name: 'job', id: job[1] }
  return { name: 'status' }
}

export function routeHref(route: Route): string {
  switch (route.name) {
    case 'status':
      return '#/'
    case 'settings':
      return route.open ? `#/settings/${route.open}` : '#/settings'
    case 'log':
      return '#/log'
    case 'job':
      return `#/jobs/${route.id}`
  }
}

function subscribe(listener: () => void) {
  window.addEventListener('hashchange', listener)
  return () => window.removeEventListener('hashchange', listener)
}

/** Moves to a place; `replace` leaves no history entry (an automatic move). */
export function navigate(route: Route, { replace = false } = {}): void {
  const href = routeHref(route)
  if (window.location.hash === href) return
  if (replace) {
    const url = new URL(window.location.href)
    url.hash = href
    window.history.replaceState(window.history.state, '', url.toString())
    window.dispatchEvent(new HashChangeEvent('hashchange'))
  } else {
    window.location.hash = href
  }
}

export function useRoute(): Route {
  const hash = useSyncExternalStore(
    subscribe,
    () => window.location.hash,
    () => '',
  )
  return parseRoute(hash)
}
