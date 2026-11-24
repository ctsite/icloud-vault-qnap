import { useSyncExternalStore } from 'react'

/**
 * The page's few places, in the address's hash: QTS serves static files with
 * no fallback, so a path route would not survive a reload.
 *
 *   #/            status (or the install wizard when there is no container)
 *   #/settings    settings, logs and the container's operations
 *   #/jobs/<id>   a job's progress and result
 */
export type Route = { name: 'status' } | { name: 'settings' } | { name: 'job'; id: string }

export function parseRoute(hash: string): Route {
  const path = hash.replace(/^#/, '')
  if (path === '/settings') return { name: 'settings' }
  const job = /^\/jobs\/([\w-]+)$/.exec(path)
  if (job?.[1]) return { name: 'job', id: job[1] }
  return { name: 'status' }
}

export function routeHref(route: Route): string {
  switch (route.name) {
    case 'status':
      return '#/'
    case 'settings':
      return '#/settings'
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
