import { useTranslation } from 'react-i18next'

import { ProductMark } from '@/components/icons/product-mark'
import { Badge } from '@/components/ui/badge'
import { productName } from '@/i18n'
import { cn } from '@/lib/utils'

/** The three places of the page, when there is a container. */
export type Place = 'status' | 'settings' | 'log'

/** The page's top bar: the product, the package's version, the three places, who is signed in to QTS. */
export function Header({
  version,
  user,
  place,
}: {
  version: string | null
  user: string | null
  /** The place shown now; without one (install, a job's page) there is no switch. */
  place: Place | null
}) {
  const { t } = useTranslation()
  const places: { id: Place; href: string; label: string }[] = [
    { id: 'status', href: '#/', label: t('Status') },
    { id: 'settings', href: '#/settings', label: t('Settings') },
    { id: 'log', href: '#/log', label: t('Log') },
  ]
  return (
    <header className="border-b border-border bg-card">
      <div className="mx-auto flex min-h-[60px] max-w-[1168px] flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2.5 md:px-6">
        <a
          href="#/"
          className="inline-flex items-center gap-2.5 rounded-md text-[16px] font-semibold whitespace-nowrap text-foreground max-md:min-h-11"
        >
          <ProductMark size={28} />
          <span>{productName}</span>
        </a>
        <Badge>{version ? t('QTS package {version}', { version }) : t('QTS package')}</Badge>
        {place ? (
          <nav
            aria-label={t('Places')}
            className="inline-flex gap-0.5 rounded-full bg-muted p-[3px] max-md:order-3 max-md:flex-[1_1_100%]"
          >
            {places.map((item) => (
              <a
                key={item.id}
                href={item.href}
                aria-current={item.id === place ? 'page' : undefined}
                className={cn(
                  'inline-flex h-[34px] min-w-[72px] items-center justify-center rounded-full px-3.5 text-[13.5px] font-medium whitespace-nowrap text-muted-foreground',
                  'max-md:h-11 max-md:flex-1',
                  item.id === place && 'bg-card font-semibold text-foreground shadow-e1',
                )}
              >
                {item.label}
              </a>
            ))}
          </nav>
        ) : null}
        {user ? (
          <span className="ml-auto text-cap whitespace-nowrap text-muted-foreground">
            {t('QTS administrator {user}', { user })}
          </span>
        ) : null}
      </div>
    </header>
  )
}

/** The page's width and margins: 1120 wide at most, 24 px sides (16 on phones). */
export function Main({
  children,
  narrow = false,
  className,
}: {
  children: React.ReactNode
  narrow?: boolean
  className?: string
}) {
  return (
    <main
      id="main"
      className={cn(
        'mx-auto flex w-full flex-[1_0_auto] flex-col gap-5 px-4 pt-5 pb-10 md:gap-6 md:px-6 md:pt-7 md:pb-14',
        narrow ? 'max-w-[768px]' : 'max-w-[1168px]',
        className,
      )}
    >
      {children}
    </main>
  )
}

/**
 * The bar that stays at the bottom while the page scrolls under it (the
 * install's steps, the settings' changes): the page's one frosted surface,
 * solid when transparency is reduced or contrast raised.
 */
export function BottomBar({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <section aria-label={label} className="glass-bar sticky bottom-0 z-[5] mt-auto">
      <div className="mx-auto flex max-w-[1168px] items-center gap-x-3.5 gap-y-2.5 px-4 pt-2.5 pb-3.5 max-md:flex-wrap md:px-6 md:py-3">
        {children}
      </div>
    </section>
  )
}
