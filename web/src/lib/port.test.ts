import { describe, expect, it } from 'vitest'

import { maxPort, minPort, parsePort, portProblem, serviceUrl } from './port'

describe('port validation', () => {
  it('takes whole numbers only', () => {
    expect(parsePort('8484')).toBe(8484)
    expect(parsePort(' 8090 ')).toBe(8090)
    for (const text of ['', '84.84', '8484a', '-1', '1e3', '123456', '0x50'])
      expect(parsePort(text), text).toBeNull()
  })

  it('accepts 1024 to 65535 and says the range otherwise', () => {
    expect(portProblem('1024')).toBeNull()
    expect(portProblem('65535')).toBeNull()
    expect(portProblem('8484')).toBeNull()
    for (const text of ['1023', '80', '65536', '99999', 'abc', '']) {
      expect(portProblem(text), text).toEqual({
        key: 'Enter a port from {min} to {max}',
        args: { min: minPort, max: maxPort },
      })
    }
  })

  it('builds the address the browser reaches the NAS by', () => {
    expect(serviceUrl(8484, '192.168.1.20')).toBe('http://192.168.1.20:8484')
    expect(serviceUrl(8090, 'nas.local')).toBe('http://nas.local:8090')
    expect(serviceUrl(8484, 'fe80::1')).toBe('http://[fe80::1]:8484')
  })
})
