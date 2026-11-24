import { afterAll, afterEach, beforeAll } from 'vitest'

import { createTestServer } from '@/mocks/node'

/** The mock manager API for a test file: started once, reset after each test. */
export function setupMockApi() {
  const api = createTestServer()
  beforeAll(() => api.server.listen({ onUnhandledFrame: 'error' }))
  afterEach(() => {
    api.server.resetHandlers()
    api.reset()
  })
  afterAll(() => api.server.close())
  return api
}
