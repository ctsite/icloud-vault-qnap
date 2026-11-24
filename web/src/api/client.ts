import { msg } from './messages'
import type { ApiErrorBody, Envelope, Msg } from './types'

/**
 * The manager API client. Requests go to `api/v1/…` relative to the page
 * (QTS serves it under `/IcloudVault/`). Requests that are not GET carry
 * `X-Icv-Request: 1`; PUT and DELETE are sent as POST with `X-Icv-Method`.
 */
export const apiBase = 'api/v1'

export class ApiError extends Error {
  readonly status: number
  readonly code: string
  readonly msg: Msg
  readonly fields: Record<string, Msg>
  readonly details: Record<string, unknown>

  constructor(status: number, body: Partial<ApiErrorBody> & { code: string }, msg: Msg) {
    super(body.message ?? msg.key)
    this.name = 'ApiError'
    this.status = status
    this.code = body.code
    this.msg = msg
    this.fields = body.fields ?? {}
    this.details = body.details ?? {}
  }

  /** Errors that replace the whole page: the session, the role, Docker or QTS. */
  get fatal(): boolean {
    return (
      this.status === 401 ||
      (this.status === 403 && this.code === 'admin_required') ||
      (this.status === 503 &&
        (this.code === 'docker_unavailable' || this.code === 'qts_unavailable'))
    )
  }
}

type FatalListener = (error: ApiError) => void
const fatalListeners = new Set<FatalListener>()

/** Called for every error that replaces the page (the app shows the state). */
export function onFatalError(listener: FatalListener): () => void {
  fatalListeners.add(listener)
  return () => fatalListeners.delete(listener)
}

export type Method = 'GET' | 'POST' | 'PUT' | 'DELETE'

export interface RequestOptions {
  query?: Record<string, string | number | boolean | undefined>
  body?: unknown
  signal?: AbortSignal
  /** Leave page-wide errors to the caller (polling through a package upgrade). */
  quiet?: boolean
}

export async function apiRequest<T>(
  method: Method,
  path: string,
  options: RequestOptions = {},
): Promise<T> {
  let url = `${apiBase}${path}`
  if (options.query) {
    const query = new URLSearchParams()
    for (const [name, value] of Object.entries(options.query)) {
      if (value !== undefined) query.set(name, String(value))
    }
    const text = query.toString()
    if (text) url += `?${text}`
  }
  const headers: Record<string, string> = { Accept: 'application/json' }
  const init: RequestInit = {
    method: method === 'GET' ? 'GET' : 'POST',
    credentials: 'same-origin',
    cache: 'no-store',
    headers,
    signal: options.signal,
  }
  if (method !== 'GET') {
    headers['X-Icv-Request'] = '1'
    if (method === 'PUT' || method === 'DELETE') headers['X-Icv-Method'] = method
    if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json'
      init.body = JSON.stringify(options.body)
    }
  }

  let response: Response
  try {
    response = await fetch(url, init)
  } catch (cause) {
    if (cause instanceof DOMException && cause.name === 'AbortError') throw cause
    throw new ApiError(
      0,
      { code: 'network' },
      { key: msg("Can't reach the NAS. Check the network connection and try again.") },
    )
  }

  const envelope = (await response.json().catch(() => null)) as Envelope<T> | null
  if (envelope?.ok === true) return envelope.data

  let error: ApiError
  if (envelope) {
    const body = envelope.error
    error = new ApiError(
      response.status,
      body,
      body.msg ?? { key: msg('Something went wrong ({code})'), args: { code: body.code } },
    )
  } else if (response.status === 401) {
    error = new ApiError(401, { code: 'auth_required' }, { key: msg('Your QTS session has ended') })
  } else {
    error = new ApiError(
      response.status,
      { code: 'http' },
      {
        key: msg("The NAS didn't answer properly (HTTP {status}). Try again in a moment."),
        args: { status: response.status },
      },
    )
  }
  if (error.fatal && !options.quiet) for (const listener of fatalListeners) listener(error)
  throw error
}

export const api = {
  get: <T>(path: string, options?: RequestOptions) => apiRequest<T>('GET', path, options),
  post: <T>(path: string, body?: unknown, options?: RequestOptions) =>
    apiRequest<T>('POST', path, { ...options, body: body ?? {} }),
  put: <T>(path: string, body?: unknown, options?: RequestOptions) =>
    apiRequest<T>('PUT', path, { ...options, body }),
  del: <T>(path: string, options?: RequestOptions) => apiRequest<T>('DELETE', path, options),
}

/** The address of the container log download (a plain link: GET, the session cookie goes along). */
export const logDownloadUrl = `${apiBase}/service/logs/download`
