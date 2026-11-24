/// <reference types="vite/client" />

/** True in builds that answer the manager API from the in-browser mock (development and e2e). */
declare const __MOCK_API__: boolean

/** How many times faster than the clock the mock's jobs run. */
declare const __MOCK_SPEED__: number
