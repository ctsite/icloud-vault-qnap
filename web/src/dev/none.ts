import type { DevExtras } from './types'

/** Production builds: no mock. */
export const devExtras: DevExtras = {
  startMockApi: () => Promise.resolve(),
}
