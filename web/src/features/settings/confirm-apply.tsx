import { AlertDialog } from 'radix-ui'
import { useTranslation } from 'react-i18next'

import type { Config } from '@/api/types'

import type { Change } from './changes'
import { ArrowRightIcon, PinIcon, ShieldIcon, SyncIcon, UndoIcon } from '@/components/icons/icons'
import { Button } from '@/components/ui/button'
import { overlayClass } from '@/components/ui/dialog'
import { useFocusReturn } from '@/components/ui/focus-return'
import { AddressText } from '@/features/network/address'
import { addressText, downtime, type WebsiteAddress } from '@/lib/network'
import { cn } from '@/lib/utils'

/** The confirmation before the container is made again: what happens, the address before and after. */
export function ConfirmApply({
  open,
  onOpenChange,
  saved,
  next,
  changes,
  from,
  to,
  pending,
  onApply,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  saved: Config
  next: Config
  changes: Change[]
  from: WebsiteAddress
  to: WebsiteAddress
  pending: boolean
  onApply: () => void
}) {
  const { t } = useTranslation()
  const returnFocus = useFocusReturn()
  const before = addressText(from)
  const after = addressText(to)
  const moves = before !== after || to.host === null
  const onlyCertificates =
    changes.length > 0 && changes.every((change) => change.key === 'certificates')
  const kindOf = (config: Config) =>
    config.network.mode === 'nas'
      ? t("The NAS's address")
      : config.network.ip
        ? t('Its own fixed address')
        : t('Its own address, from the router')
  let addressPoint: string
  if (!moves) {
    addressPoint = onlyCertificates
      ? t(
          'The address does not change. HTTPS still has to be turned on under System › Network and HTTPS on the website; that step does not create the container again.',
        )
      : t('The address does not change.')
  } else if (saved.network.mode === 'own' && next.network.mode === 'nas' && saved.network.ip) {
    addressPoint = t(
      "The address changes. Your family's bookmarks need the new one; the previous address {address} becomes free, and its reservation in the router can go.",
      { address: saved.network.ip },
    )
  } else {
    addressPoint = t(
      "The address changes. Your family's bookmarks and home-screen shortcuts need the new one.",
    )
  }
  return (
    <AlertDialog.Root open={open} onOpenChange={onOpenChange}>
      <AlertDialog.Portal>
        <AlertDialog.Overlay className={overlayClass} />
        <AlertDialog.Content
          {...returnFocus}
          className={cn(
            'fixed z-50 flex max-h-[calc(100dvh-32px)] flex-col overflow-y-auto surface-float text-popover-foreground outline-none',
            'inset-x-0 bottom-0 rounded-t-[28px] md:inset-x-auto md:top-24 md:bottom-auto md:left-1/2 md:w-[calc(100%-32px)] md:max-w-[640px] md:-translate-x-1/2 md:rounded-3xl',
          )}
        >
          <div className="flex flex-col gap-4 px-5 pt-5 pb-2 md:px-[22px]">
            <AlertDialog.Title className="text-lg">
              {t('Apply these {count} changes?', {
                count: changes.length,
                defaultValue_one: 'Apply this {count} change?',
              })}
            </AlertDialog.Title>
            {moves ? (
              <div className="grid grid-cols-1 items-center gap-3 rounded-[14px] bg-muted p-4 md:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]">
                <div className="flex min-w-0 flex-col gap-0.5">
                  <span className="text-cap text-muted-foreground">{t('Current address')}</span>
                  <AddressText address={from} size="sm" />
                  <span className="text-cap text-muted-foreground">{kindOf(saved)}</span>
                </div>
                <ArrowRightIcon
                  size={18}
                  className="justify-self-center text-primary max-md:rotate-90"
                />
                <div className="flex min-w-0 flex-col gap-0.5">
                  <span className="text-cap text-muted-foreground">{t('After applying')}</span>
                  <AddressText address={to} size="md" />
                  <span className="text-cap text-muted-foreground">{kindOf(next)}</span>
                </div>
              </div>
            ) : null}
            <AlertDialog.Description asChild>
              <ul className="m-0 flex list-none flex-col gap-2.5 p-0 text-sm">
                <li className="flex items-start gap-2.5">
                  <SyncIcon size={16} className="mt-[3px] flex-none text-muted-foreground" />
                  <span>
                    {t(
                      'The container is created again with the new settings. The website is unavailable for about {duration}; syncs that were running carry on afterwards.',
                      { duration: downtime(t, next.network, 'apply') },
                    )}
                  </span>
                </li>
                <li className="flex items-start gap-2.5">
                  <ShieldIcon size={16} className="mt-[3px] flex-none text-muted-foreground" />
                  <span>
                    {t(
                      'Nothing in the data, cache and backup folders is touched; users, iCloud accounts and settings all stay.',
                    )}
                  </span>
                </li>
                <li className="flex items-start gap-2.5">
                  <PinIcon size={16} className="mt-[3px] flex-none text-muted-foreground" />
                  <span>{addressPoint}</span>
                </li>
                <li className="flex items-start gap-2.5">
                  <UndoIcon size={16} className="mt-[3px] flex-none text-muted-foreground" />
                  <span>
                    {t(
                      'If the new container does not start properly, or that address is already taken by another device, the current settings and address come back by themselves.',
                    )}
                  </span>
                </li>
              </ul>
            </AlertDialog.Description>
          </div>
          <div className="flex flex-wrap justify-end gap-2 px-5 pt-3.5 pb-[18px] md:px-[22px]">
            <AlertDialog.Cancel asChild>
              <Button variant="ghost" className="max-md:h-12 max-md:flex-1">
                {t('Cancel')}
              </Button>
            </AlertDialog.Cancel>
            <Button
              variant="primary"
              disabled={pending}
              className="max-md:h-12 max-md:flex-1"
              onClick={onApply}
            >
              {t('Apply the changes')}
            </Button>
          </div>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  )
}
