import { http, HttpResponse } from 'msw'
import { describe, expect, it } from 'vitest'

import { ApiError, apiRequest, onFatalError } from './client'
import { endpoints } from './endpoints'

import { defaultConfig } from '@/mocks/db'
import { setupMockApi } from '@/test/server'

const api = setupMockApi()

describe('the API client', () => {
  it('sends PUT and DELETE as POST with the override and the page header', async () => {
    const seen: { method: string; override: string | null; marker: string | null }[] = []
    api.server.events.on('request:start', ({ request }) => {
      seen.push({
        method: request.method,
        override: request.headers.get('X-Icv-Method'),
        marker: request.headers.get('X-Icv-Request'),
      })
    })
    await endpoints.apply({
      ...defaultConfig,
      network: { ...defaultConfig.network, nasHttpPort: 8090 },
    })
    expect(seen.at(-1)).toEqual({ method: 'POST', override: 'PUT', marker: '1' })
    await expect(endpoints.remove()).rejects.toMatchObject({ code: 'busy' })
    expect(seen.at(-1)).toEqual({ method: 'POST', override: 'DELETE', marker: '1' })
    await endpoints.service()
    expect(seen.at(-1)).toEqual({ method: 'GET', override: null, marker: null })
  })

  it('reads the envelope: data, or the error with its message and fields', async () => {
    const service = await endpoints.service()
    expect(service.installed).toBe(true)
    const error = await endpoints.install(defaultConfig).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(ApiError)
    expect(error).toMatchObject({
      status: 409,
      code: 'conflict',
      msg: { key: 'The container already exists' },
    })
    api.reset('fresh')
    const invalid = await endpoints
      .install({ ...defaultConfig, network: { ...defaultConfig.network, nasHttpPort: 8080 } })
      .catch((caught: unknown) => caught as ApiError)
    expect(invalid).toMatchObject({ code: 'validation' })
    expect((invalid as ApiError).fields['network.nasHttpPort']).toEqual({
      key: "QTS's own pages use this port. Choose another one.",
    })
  })

  it('is refused without the page header (as a form on another site would be)', async () => {
    const response = await fetch(new URL('api/v1/service/stop', document.baseURI), {
      method: 'POST',
    })
    expect(response.status).toBe(403)
    expect(await response.json()).toMatchObject({ ok: false, error: { code: 'missing_header' } })
  })

  it('reports page-wide errors once, and words answers that are not JSON', async () => {
    const fatal: string[] = []
    const stop = onFatalError((error) => fatal.push(error.code))
    api.reset('running', 'expired')
    await expect(endpoints.service()).rejects.toMatchObject({ status: 401, fatal: true })
    expect(fatal).toEqual(['auth_required'])
    stop()
    api.server.use(
      http.get(
        '*/api/v1/updates',
        () => new HttpResponse('<html>Bad Gateway</html>', { status: 502 }),
      ),
    )
    await expect(apiRequest('GET', '/updates')).rejects.toMatchObject({
      status: 502,
      fatal: false,
      msg: {
        key: "The NAS didn't answer properly (HTTP {status}). Try again in a moment.",
        args: { status: 502 },
      },
    })
  })
})
