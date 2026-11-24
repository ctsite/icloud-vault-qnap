import type { DevExtras } from './types'

/** Development and e2e builds: the mock manager API. */
export const devExtras: DevExtras = {
  startMockApi: async () => {
    if (!__MOCK_API__) return
    const { startBrowserMock } = await import('@/mocks/browser')
    await startBrowserMock()
  },
}
