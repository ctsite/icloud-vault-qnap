import { describe, expect, it } from 'vitest'

import {
  addressFormProblem,
  addressText,
  domainProblem,
  hostnameFor,
  namedAddress,
  nasPortProblem,
  normalizeDomain,
  parseNumber,
  servicePortProblem,
  websiteAddress,
} from './network'

import type { Network } from '@/api/types'

const nas: Network = {
  mode: 'nas',
  iface: 'bond0',
  ip: '',
  mac: '02:42:5e:7a:21:0c',
  httpPort: 8484,
  httpsPort: 8485,
  nasHttpPort: 9000,
  nasHttpsPort: 8485,
  domain: '',
}

describe('ports', () => {
  it('reads whole numbers only', () => {
    expect(parseNumber('8484')).toBe(8484)
    expect(parseNumber(' 8090 ')).toBe(8090)
    for (const text of ['', 'abc', '84.5', '-1', '123456'])
      expect(parseNumber(text), text).toBeNull()
  })

  it('keeps the NAS side from 1024 to 65535', () => {
    expect(nasPortProblem('1024')).toBeNull()
    expect(nasPortProblem('80')?.key).toBe(
      'The NAS keeps the ports below 1024 for itself. Enter one from 1024 to 65535.',
    )
    expect(nasPortProblem('70000')?.args).toEqual({ min: 1024, max: 65535 })
    expect(servicePortProblem('80')).toBeNull()
    expect(servicePortProblem('0')?.args).toEqual({ min: 1, max: 65535 })
  })
})

describe('addresses', () => {
  it('checks the form of a fixed address', () => {
    expect(addressFormProblem('192.168.1.50')).toBeNull()
    expect(addressFormProblem('')?.key).toBe('Enter an address, for example 192.168.1.50.')
    for (const text of ['192.168.1', '192.168.1.256', '1.2.3.04', 'a.b.c.d']) {
      expect(addressFormProblem(text)?.key, text).toBe(
        'An address looks like 192.168.1.50: four numbers from 0 to 255.',
      )
    }
  })

  it('says where the website is', () => {
    expect(addressText(websiteAddress(nas, null, '192.168.1.20'))).toBe('http://192.168.1.20:9000')
    expect(addressText(websiteAddress(nas, null, 'fe80::1'))).toBe('http://[fe80::1]:9000')
    const own: Network = {
      ...nas,
      mode: 'own',
      ip: '192.168.1.50',
      httpPort: 80,
      nasHttpPort: null,
    }
    expect(addressText(websiteAddress(own, null, 'nas'))).toBe('http://192.168.1.50')
    const dhcp: Network = { ...own, ip: '', httpPort: 8484 }
    const later = websiteAddress(dhcp, null, 'nas', {
      iface: 'bond0',
      name: 'Adapter 1+2',
      switchName: null,
      subnet: '192.168.1.0/24',
      gateway: '192.168.1.1',
      nasAddress: '192.168.1.20',
      first: null,
      last: null,
      default: true,
    })
    expect(addressText(later)).toBeNull()
    expect(later.prefix).toBe('192.168.1.')
    const given = websiteAddress(
      dhcp,
      { ip: '192.168.1.57', since: null, moved: null, network: null },
      'nas',
    )
    expect(addressText(given)).toBe('http://192.168.1.57:8484')
  })
})

describe('domain names', () => {
  it('keeps them in lower case, without a dot at the end', () => {
    expect(normalizeDomain('  Photos.Example.COM. ')).toBe('photos.example.com')
  })

  it('checks them with the manager’s rules', () => {
    expect(domainProblem('')).toBeNull()
    for (const good of [
      'photos.example.com',
      'a.b',
      'Photos.Example.com.',
      `${'a'.repeat(63)}.com`,
    ])
      expect(domainProblem(good), good).toBeNull()
    const letters =
      'The name can only use letters, digits, hyphens and dots, for example photos.example.com.'
    for (const bad of [
      'photos_1.example.com',
      'photos example.com',
      'fotos.ex\u00e4mple.com',
      '-photos.example.com',
      'photos..example.com',
      'photos.123',
      `${'a'.repeat(64)}.com`,
    ])
      expect(domainProblem(bad)?.key, bad).toBe(letters)
    expect(domainProblem('photos')?.key).toBe(
      'Enter the whole name, with at least one dot, for example photos.example.com.',
    )
    expect(domainProblem('192.168.1.50')?.key).toBe(
      'This is an address, not a name. Enter a name, for example photos.example.com.',
    )
    const long = `${['a', 'b', 'c', 'd'].map((c) => c.repeat(60)).join('.')}.example.com`
    expect(domainProblem(long)?.key).toBe('The name is too long: 253 characters at most.')
  })

  it('names the container when Linux can take them', () => {
    expect(hostnameFor('')).toBe('icloud-vault')
    expect(hostnameFor('photos.example.com')).toBe('photos.example.com')
    const longest = `${'a'.repeat(52)}.example.com`
    expect(hostnameFor(longest)).toBe(longest)
    expect(hostnameFor(`a${longest}`)).toBe('icloud-vault')
  })

  it('opens the website by its name, on the same port', () => {
    expect(
      addressText(namedAddress(websiteAddress(nas, null, '192.168.1.20'), 'photos.example.com')),
    ).toBe('http://photos.example.com:9000')
    const own: Network = { ...nas, mode: 'own', ip: '', httpPort: 80, nasHttpPort: null }
    const later = websiteAddress(own, null, 'nas')
    expect(addressText(later)).toBeNull()
    expect(addressText(namedAddress(later, 'photos.example.com'))).toBe('http://photos.example.com')
    expect(namedAddress(later, '')).toBe(later)
  })
})
