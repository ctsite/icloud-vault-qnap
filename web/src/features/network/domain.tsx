import { useId } from 'react'
import { useTranslation } from 'react-i18next'

import { AddressText } from './address'
import type { DomainCheckState } from './domain-check'

import type { DomainCheck, Msg } from '@/api/types'
import {
  AlertCircleIcon,
  CheckCircleIcon,
  ChevronDownIcon,
  CopyIcon,
  InfoCircleIcon,
  SyncIcon,
} from '@/components/icons/icons'
import { Button } from '@/components/ui/button'
import { hintClass, labelClass } from '@/components/ui/field'
import { inputClass } from '@/components/ui/input'
import { toast } from '@/components/ui/toast'
import { NoteLine } from '@/features/config/fields'
import { copyText } from '@/lib/clipboard'
import { joinSentences } from '@/lib/format'
import {
  addressText,
  domainProblem,
  namedAddress,
  normalizeDomain,
  type WebsiteAddress,
} from '@/lib/network'
import { cn } from '@/lib/utils'

/**
 * The domain name the page opens the website with: the field and what the
 * DNS check found (docs/api.md, `POST /check/domain`), shared by the install,
 * the settings and the status.
 */

/** The first address of the name that is the website's. */
function matched(check: DomainCheck): string {
  return (
    check.resolves.find((address) => check.expected.includes(address)) ?? check.resolves[0] ?? ''
  )
}

/** A line of the check: its name in the state's colour, then a sentence. */
function Finding({
  tone,
  title,
  children,
}: {
  tone: 'ok' | 'warn' | 'neutral'
  title: string
  children: React.ReactNode
}) {
  const Icon = tone === 'ok' ? CheckCircleIcon : tone === 'warn' ? AlertCircleIcon : InfoCircleIcon
  return (
    <div className="flex max-w-[620px] items-start gap-2 text-[13.5px] leading-[21px]">
      <Icon
        size={16}
        className={cn(
          'mt-0.5 flex-none text-muted-foreground',
          tone === 'ok' && 'text-st-ok',
          tone === 'warn' && 'text-st-warn',
        )}
      />
      <div className="flex min-w-0 flex-col gap-2">
        <p>
          <span
            className={cn(
              'block font-semibold',
              tone === 'ok' && 'text-st-ok',
              tone === 'warn' && 'text-st-warn',
            )}
          >
            {title}
          </span>
          {children}
        </p>
      </div>
    </div>
  )
}

/** The A record to add, to copy into the DNS or the router. */
function ARecord({ name, address }: { name: string; address: string }) {
  const { t } = useTranslation()
  const cell = 'flex min-w-0 flex-col'
  const term = 'text-[12px] leading-4 text-muted-foreground'
  const value = 'm-0 font-mono text-[13.5px] leading-[22px] [overflow-wrap:anywhere]'
  return (
    <div className="flex max-w-[620px] flex-wrap items-center gap-x-6 gap-y-2 rounded-xl border border-border bg-card py-2.5 pr-2.5 pl-4">
      <dl
        aria-label={t('The record to add')}
        className="m-0 flex min-w-0 flex-wrap gap-x-6 gap-y-2"
      >
        <div className={cell}>
          <dt className={term}>{t('Name', { context: 'record' })}</dt>
          <dd className={value}>{name}</dd>
        </div>
        <div className={cell}>
          <dt className={term}>{t('Type', { context: 'record' })}</dt>
          <dd className={value}>A</dd>
        </div>
        <div className={cell}>
          <dt className={term}>{t('Address', { context: 'ip' })}</dt>
          <dd className={value}>{address}</dd>
        </div>
      </dl>
      <Button
        variant="ghost"
        size="sm"
        className="ml-auto"
        aria-label={t('Copy the record')}
        onClick={() =>
          void copyText(`${name}  A  ${address}`).then((ok) =>
            toast({ title: ok ? t('Copied') : t("Couldn't copy") }),
          )
        }
      >
        <CopyIcon size={16} />
        {t('Copy')}
      </Button>
    </div>
  )
}

/**
 * What the DNS check found, in words. `context`: the install goes on, the
 * settings save, whatever it says; with no address to compare with (an
 * address from the router), the install says what to do once it has one.
 */
export function DnsResult({
  name,
  state,
  context,
}: {
  name: string
  state: DomainCheckState & { again: () => void }
  context: 'install' | 'settings'
}) {
  const { t } = useTranslation()
  if (state.state === 'checking') {
    return (
      <p className="flex items-start gap-1.5 text-cap text-muted-foreground">
        <SyncIcon size={16} className="mt-0.5 flex-none" />
        <span>{t('Looking the name up…')}</span>
      </p>
    )
  }
  if (state.state !== 'done') return null
  const { check } = state
  const go =
    context === 'install'
      ? t('You can go on with the install before the DNS is set up.')
      : t('You can save it before the DNS is set up.')
  const shown = normalizeDomain(name)
  const want = check.expected[0] ?? ''
  const at = check.resolves.join(', ')
  switch (check.state) {
    case 'here':
      return (
        <Finding tone="ok" title={t('Points to Vault for iCloud')}>
          {t("{name} points to {address} now, the website's address.", {
            name: shown,
            address: matched(check),
          })}
        </Finding>
      )
    case 'elsewhere':
      return (
        <Finding tone="warn" title={t('Points to another address')}>
          {joinSentences([
            t('{name} points to {at} now; the website is at {address}.', {
              name: shown,
              at,
              address: want,
            }),
            t(
              "In the DNS or the router, change the name's record to {address}; until then, the name may not open the website.",
              { address: want },
            ),
            go,
          ])}
        </Finding>
      )
    case 'missing':
      if (!want) {
        return (
          <Finding tone="neutral" title={t('This name is not found')}>
            {context === 'install'
              ? t(
                  'After the install, add an A record in the DNS or the router that points it to the address the router gives; the status page shows that address.',
                )
              : t(
                  'Add an A record in the DNS or the router that points it to the address the router gives; the status page shows that address while Vault for iCloud runs.',
                )}
          </Finding>
        )
      }
      return (
        <>
          <Finding tone="neutral" title={t('This name is not found')}>
            {joinSentences([
              t('Add this record in the DNS or the router, and the name points to the website.'),
              go,
            ])}
          </Finding>
          <ARecord name={shown} address={want} />
        </>
      )
    case 'found':
      return (
        <Finding tone="neutral" title={t('This name is found')}>
          {context === 'install'
            ? t(
                'It points to {at} now. After the install, point it to the address the router gives; the status page shows that address and whether the name points to it.',
                { at },
              )
            : t(
                'It points to {at} now. Vault for iCloud is not running, so the address the router gives it is not known; once it runs, the status page shows whether the name points to it.',
                { at },
              )}
        </Finding>
      )
    case 'unchecked':
      return (
        <div className="flex flex-col gap-2">
          <Finding tone="neutral" title={t("Couldn't look the name up")}>
            {joinSentences([
              t(
                "The NAS's DNS did not answer within 2 seconds. Check the NAS's DNS settings, or check again.",
              ),
              go,
            ])}
          </Finding>
          <Button variant="secondary" size="sm" className="self-start" onClick={state.again}>
            {t('Check again')}
          </Button>
        </div>
      )
    default:
      return null
  }
}

/**
 * The domain name field: the name, what is wrong with its form, and where
 * it points. With an address from the router (`mac`), a reminder that a
 * reserved address keeps the name working.
 */
export function DomainField({
  id,
  value,
  onChange,
  state,
  context,
  showErrors,
  error,
  mac,
}: {
  id: string
  value: string
  onChange: (value: string) => void
  state: DomainCheckState & { again: () => void }
  context: 'install' | 'settings'
  /** Show a wrong form at once (someone tried to go on). */
  showErrors: boolean
  /** What the manager refused. */
  error?: Msg | null
  mac?: string | null
}) {
  const { t } = useTranslation()
  const typedProblem = showErrors ? domainProblem(value) : null
  const problem = error ?? (state.state === 'invalid' ? state.msg : typedProblem)
  return (
    <div className="flex min-w-0 flex-col gap-2.5">
      <div className="flex min-w-0 flex-col gap-1.5 md:max-w-[440px]">
        <label htmlFor={id} className={labelClass}>
          {t('Domain name')}
        </label>
        <input
          id={id}
          value={value}
          inputMode="url"
          autoCapitalize="none"
          autoComplete="off"
          spellCheck={false}
          placeholder={t('for example {name}', { name: 'photos.example.com' })}
          aria-invalid={problem ? true : undefined}
          aria-describedby={`${id}-check`}
          onChange={(event) => onChange(event.target.value)}
          className={cn(inputClass, 'font-mono')}
        />
      </div>
      <div id={`${id}-check`} aria-live="polite" className="flex flex-col gap-2.5">
        {problem ? (
          <NoteLine id={`${id}-note`} note={{ level: 'error', msg: problem }} />
        ) : (
          <DnsResult name={value} state={state} context={context} />
        )}
      </div>
      {mac ? (
        <p className={cn(hintClass, 'max-w-[620px]')}>
          {t(
            'With an address from the router, the name stops pointing to the website when the address changes. Reserve the address in your router for {mac}, and the name keeps working.',
            { mac },
          )}
        </p>
      ) : null}
    </div>
  )
}

/** The install's optional row: closed it is one line; open, the field and its check. */
export function DomainMore({
  open,
  onToggle,
  children,
}: {
  open: boolean
  onToggle: () => void
  children: React.ReactNode
}) {
  const { t } = useTranslation()
  const id = useId()
  return (
    <section className="flex flex-col gap-0.5 rounded-2xl border border-border bg-card px-4 pt-2 pb-3.5 md:px-[18px] md:pt-3">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={onToggle}
        className="flex min-h-11 w-full items-center justify-between gap-3 rounded-lg text-left text-[15px] leading-[22px] font-semibold md:min-h-8"
      >
        <span>{t('Have a domain of your own?')}</span>
        <ChevronDownIcon
          size={18}
          className={cn(
            'flex-none text-muted-foreground transition-transform duration-140 motion-reduce:transition-none',
            open && 'rotate-180',
          )}
        />
      </button>
      {open ? (
        <div id={id} className="flex flex-col gap-4 pt-1">
          <p className="max-w-[620px] text-sm text-muted-foreground">
            {joinSentences([
              t(
                'If you have a domain of your own, enter it, and the website opens with this name.',
              ),
              t(
                "You point the name to the website's address in the DNS or the router yourself; this page only checks it.",
              ),
              t('The install works without one.'),
            ])}
          </p>
          {children}
        </div>
      ) : (
        <p id={id} className="text-sm text-muted-foreground">
          {t(
            'Optional. Once it is filled in, the website opens with this name, for example {name}.',
            {
              name: 'photos.example.com',
            },
          )}
        </p>
      )}
    </section>
  )
}

/** Beside the settings' field: the address this page opens once the name is saved. */
export function NamePlate({ address, name }: { address: WebsiteAddress; name: string }) {
  const { t } = useTranslation()
  const url = addressText(address)
  return (
    <figure className="m-0 flex flex-col gap-3 rounded-2xl border border-border bg-card p-5">
      <figcaption className="text-cap text-muted-foreground">
        {t('After saving, this page opens the website at this address')}
      </figcaption>
      <p>
        <AddressText address={namedAddress(address, name)} size="md" />
      </p>
      <p className="text-sm">
        {joinSentences([
          t(
            'Only the address this page shows and opens changes; Vault for iCloud is not interrupted.',
          ),
          name && url ? t('The address {url} opens it as well.', { url }) : null,
        ])}
      </p>
    </figure>
  )
}

/** One line on what the check found of a saved name, for the settings' row. */
export function DomainShort({ state }: { state: DomainCheckState }) {
  const { t } = useTranslation()
  if (state.state === 'checking') {
    return (
      <span className="flex items-start gap-1.5 text-cap text-muted-foreground">
        <SyncIcon size={16} className="mt-0.5 flex-none" />
        {t('Looking the name up…')}
      </span>
    )
  }
  if (state.state !== 'done') return null
  const { check } = state
  let tone: 'ok' | 'warn' | 'neutral' = 'neutral'
  let text: string
  switch (check.state) {
    case 'here':
      tone = 'ok'
      text = t('Points to Vault for iCloud')
      break
    case 'elsewhere':
      tone = 'warn'
      text = t('Points to another address; press “Edit” to see which record to change')
      break
    case 'missing':
      text = t('Not found; press “Edit” to see which record to add')
      break
    case 'found':
      text = t('It points to {at} now', { at: check.resolves.join(', ') })
      break
    default:
      text = t("Couldn't look the name up just now")
  }
  const Icon = tone === 'ok' ? CheckCircleIcon : tone === 'warn' ? AlertCircleIcon : InfoCircleIcon
  return (
    <span
      className={cn(
        'flex items-start gap-1.5 text-cap',
        tone === 'ok' && 'text-st-ok',
        tone === 'warn' && 'text-st-warn',
        tone === 'neutral' && 'text-muted-foreground',
      )}
    >
      <Icon size={16} className="mt-0.5 flex-none" />
      {text}
    </span>
  )
}
