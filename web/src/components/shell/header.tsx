import { useTranslation } from 'react-i18next'

import { ProductMark } from '@/components/icons/product-mark'
import { Badge } from '@/components/ui/badge'
import { productName } from '@/i18n'

/** The page's top bar: the product, the package's version, who is signed in to QTS. */
export function Header({ version, user }: { version: string | null; user: string | null }) {
  const { t } = useTranslation()
  return (
    <header className="border-b border-border bg-card">
      <div className="mx-auto flex max-w-[1080px] flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3.5 md:px-6">
        <a
          href="#/"
          className="inline-flex items-center gap-2.5 rounded-md text-[16px] font-semibold whitespace-nowrap text-foreground max-md:min-h-11"
        >
          <ProductMark size={28} />
          <span>{productName}</span>
        </a>
        <Badge>{version ? t('QTS package {version}', { version }) : t('QTS package')}</Badge>
        {user ? (
          <span className="ml-auto text-cap text-muted-foreground">
            {t('QTS administrator {user}', { user })}
          </span>
        ) : null}
      </div>
    </header>
  )
}

/** The page's width and margins: 1080 wide at most, 24 px sides (16 on phones). */
export function Main({
  children,
  narrow = false,
}: {
  children: React.ReactNode
  narrow?: boolean
}) {
  return (
    <main
      id="main"
      className={
        narrow
          ? 'mx-auto flex w-full max-w-[720px] flex-col gap-5 px-4 pt-7 pb-12 md:px-6 md:pt-8'
          : 'mx-auto flex w-full max-w-[1080px] flex-col gap-5 px-4 pt-6 pb-12 md:px-6 md:pt-7'
      }
    >
      {children}
    </main>
  )
}
