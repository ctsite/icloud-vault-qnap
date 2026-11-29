import { useTranslation } from 'react-i18next'

import type { Network, NetworkInterface } from '@/api/types'
import { ProductMark } from '@/components/icons/product-mark'
import { productName } from '@/i18n'
import { addressText, namedAddress, type WebsiteAddress } from '@/lib/network'
import { cn } from '@/lib/utils'

const sizes = {
  lg: 'text-[21px] leading-[30px] tracking-[-0.01em] md:text-[30px] md:leading-10 md:tracking-[-0.015em]',
  md: 'text-[17px] leading-[26px] md:text-[21px] md:leading-[30px] md:tracking-[-0.01em]',
  sm: 'text-[14.5px] leading-[22px] font-normal',
} as const

/**
 * The website's address, the one thing every screen of this page leads to:
 * monospaced, the scheme in the muted colour. An address the router has not
 * given yet ends in a question mark.
 */
export function AddressText({
  address,
  size = 'lg',
  tone,
  className,
}: {
  address: WebsiteAddress
  size?: keyof typeof sizes
  /** `off`: the website is stopped; `was`: the address before a change. */
  tone?: 'off' | 'was'
  className?: string
}) {
  const { t } = useTranslation()
  return (
    <span
      className={cn(
        'font-mono font-medium [overflow-wrap:anywhere] text-foreground',
        sizes[size],
        tone === 'off' && 'text-muted-foreground',
        tone === 'was' && 'text-muted-foreground line-through decoration-1',
        className,
      )}
    >
      <span className="text-muted-foreground">{address.scheme}</span>
      {address.host ?? (
        <>
          {address.prefix}
          <span className="text-muted-foreground" aria-label={t('not known yet')}>
            ?
          </span>
        </>
      )}
      {address.port === null ? null : (
        <>
          {/* A long name wraps before its port, not inside it. */}
          <wbr />:{address.port}
        </>
      )}
    </span>
  )
}

/**
 * Where the website lives on the home network, drawn: the line is the
 * network, each box a device on it. Decoration only; the sentence under it
 * says the same.
 */
export function LanDiagram({
  network,
  iface,
  pageHost,
  ownIp,
}: {
  network: Network
  iface: NetworkInterface | null
  pageHost: string
  /** The own address, when it is known. */
  ownIp: string | null
}) {
  const { t } = useTranslation()
  const router = iface?.gateway ?? null
  const nas = iface?.nasAddress ?? (/^\d+\.\d+\.\d+\.\d+$/.test(pageHost) ? pageHost : null)
  const own = network.mode === 'own'
  const port = network.nasHttpPort ?? network.httpPort
  return (
    <div
      aria-hidden="true"
      className="relative flex items-start justify-between gap-1.5 pt-[26px] before:absolute before:inset-x-0 before:top-2.5 before:h-0.5 before:rounded-sm before:bg-input md:gap-2.5 md:px-1.5"
    >
      <Node label={t('Router')} ip={router} />
      {own ? (
        <>
          <Node label="NAS" ip={nas} />
          <Node
            on
            label={
              <>
                <ProductMark size={22} />
                {productName}
              </>
            }
            ip={ownIp ?? t('Given by the router')}
          />
        </>
      ) : (
        <Node
          on
          label={
            <>
              NAS
              <span className="inline-flex h-7 items-center gap-1.5 rounded-lg bg-primary-soft pr-[9px] pl-1 font-mono text-[12.5px] font-medium text-primary-soft-foreground">
                <ProductMark size={22} />:{port}
              </span>
            </>
          }
          ip={nas}
        />
      )}
    </div>
  )
}

function Node({
  label,
  ip,
  on = false,
}: {
  label: React.ReactNode
  ip: string | null
  on?: boolean
}) {
  return (
    <div
      className={cn(
        'relative flex min-w-0 flex-col items-center gap-1.5',
        'before:absolute before:-top-4 before:left-1/2 before:h-4 before:w-0.5 before:-translate-x-1/2 before:bg-input',
        on && 'before:w-[3px] before:bg-primary',
      )}
    >
      <span
        className={cn(
          'flex min-h-[46px] min-w-[74px] items-center justify-center gap-2 rounded-xl border-[1.5px] border-input bg-card px-[9px] py-2 text-[13px] leading-[18px] font-semibold whitespace-nowrap md:min-w-[88px] md:px-3',
          on && 'border-primary shadow-[0_0_0_3px_var(--primary-soft)]',
        )}
      >
        {label}
      </span>
      {ip ? (
        <span
          className={cn(
            'font-mono text-[10.5px] leading-4 whitespace-nowrap text-muted-foreground md:text-[12px]',
            on && 'font-medium text-foreground',
          )}
        >
          {ip}
        </span>
      ) : null}
    </div>
  )
}

/**
 * The address with its caption, the drawing and a sentence: what a network
 * choice means, beside the network fields, on the install's summary and in
 * the settings. With a domain name (`name`), the address is by the name and
 * a line under it says where the website is by its address.
 */
export function AddressPlate({
  caption,
  address,
  network,
  iface,
  pageHost,
  note,
  name = '',
}: {
  caption: string
  address: WebsiteAddress
  network: Network
  iface: NetworkInterface | null
  pageHost: string
  /** A sentence instead of the drawing's (what changes in the settings). */
  note?: string
  name?: string
}) {
  const { t } = useTranslation()
  const own = network.mode === 'own'
  const url = addressText(address)
  let under: string | null = null
  if (name) {
    under = url
      ? t('The address opens it as well: {url}', { url })
      : t(
          'The router chooses the address; the status page shows it after the install. Point the name to it then.',
        )
  } else if (!address.host) {
    under = t('The router chooses the address; the status page shows it after the install.')
  }
  return (
    <figure className="m-0 flex flex-col gap-3.5 rounded-2xl border border-border bg-card p-5">
      <figcaption className="text-cap text-muted-foreground">{caption}</figcaption>
      <div className="flex flex-col gap-0.5">
        <p>
          <AddressText address={namedAddress(address, name)} size="md" />
        </p>
        {under ? (
          <p className="text-cap [overflow-wrap:anywhere] text-muted-foreground">{under}</p>
        ) : null}
      </div>
      <LanDiagram network={network} iface={iface} pageHost={pageHost} ownIp={address.host} />
      <p className="text-sm">
        {note ??
          (own
            ? t(
                'Vault for iCloud still runs on this NAS, but on your home network it is another address, like one more device.',
              )
            : t(
                'Vault for iCloud is inside the NAS and shares its address; the port after the address finds it.',
              ))}
      </p>
    </figure>
  )
}
