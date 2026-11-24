export interface DevExtras {
  /** Starts answering the manager API in the browser; resolves once requests are intercepted. */
  startMockApi: () => Promise<void>
}
