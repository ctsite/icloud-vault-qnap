import { useId, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { msg } from '@/api/messages'
import type { Msg, Network, NetworkInterface } from '@/api/types'

import type { NetworkChecks, NetworkDraft } from './draft'

import {
  ArrowRightIcon,
  CheckCircleIcon,
  ClockIcon,
  CopyIcon,
  InfoCircleIcon,
  PinIcon,
} from '@/components/icons/icons'
import { Button } from '@/components/ui/button'
import { hintClass, labelClass } from '@/components/ui/field'
import { inputClass } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import { toast } from '@/components/ui/toast'
import { ipNote, portNote, type FieldNote } from '@/features/config/checks'
import { NoteLine } from '@/features/config/fields'
import { copyText } from '@/lib/clipboard'
import { ownPorts, parseNumber } from '@/lib/network'
import { cn } from '@/lib/utils'

/** A number field: what was typed, while it is not a number yet; the value otherwise. */
function useNumberText(value: number | null): [string, (text: string) => number] {
  const [typed, setTyped] = useState<string | null>(null)
  const shown =
    typed !== null && (parseNumber(typed) === value || (value === 0 && parseNumber(typed) === null))
      ? typed
      : String(value ?? '')
  return [
    shown,
    (text: string) => {
      setTyped(text)
      return parseNumber(text) ?? 0
    },
  ]
}

/** A check line under a field. */
function CheckLine({ id, note }: { id: string; note: FieldNote | null }) {
  if (!note) return null
  return <NoteLine id={id} note={note} />
}

function PortInput({
  id,
  label,
  value,
  onValue,
  note,
  className,
}: {
  id: string
  label: string
  value: number | null
  onValue: (value: number) => void
  note: FieldNote | null
  className?: string
}) {
  const [text, setText] = useNumberText(value)
  return (
    <div className={cn('flex min-w-0 flex-col gap-1.5', className)}>
      <input
        id={id}
        value={text}
        inputMode="numeric"
        autoComplete="off"
        aria-label={label}
        aria-invalid={note?.level === 'error' ? true : undefined}
        aria-describedby={note ? `${id}-note` : undefined}
        onChange={(event) => onValue(setText(event.target.value))}
        className={cn(inputClass, 'font-mono tabular-nums')}
      />
      <div aria-live="polite">
        <CheckLine id={`${id}-note`} note={note} />
      </div>
    </div>
  )
}

/**
 * The port mapping of the NAS's address: two rows, the NAS's port (typed and
 * checked) to Vault for iCloud's own (only shown).
 */
export function PortMapping({
  idPrefix,
  draft,
  onChange,
  checks,
  saved,
  showErrors,
  serverFields,
}: {
  idPrefix: string
  draft: NetworkDraft
  onChange: (draft: NetworkDraft) => void
  checks: NetworkChecks
  saved: Network | null
  showErrors: boolean
  serverFields: Record<string, Msg>
}) {
  const { t } = useTranslation()
  const rows = [
    {
      field: 'nasHttpPort' as const,
      service: draft.httpPort,
      state: checks.http,
      what: t('Website (http://)'),
      label: t('Website: port on the NAS'),
      was: saved?.mode === 'nas' ? saved.nasHttpPort : null,
    },
    {
      field: 'nasHttpsPort' as const,
      service: draft.httpsPort,
      state: checks.https,
      what: t('HTTPS (https://), used once it is turned on on the website'),
      label: t('HTTPS: port on the NAS'),
      was: saved?.mode === 'nas' ? saved.nasHttpsPort : null,
    },
  ]
  return (
    <div className="flex flex-col gap-2.5">
      <div role="group" aria-label={t('Port mapping')} className="flex flex-col gap-2.5">
        <div
          aria-hidden="true"
          className="-mb-1 grid grid-cols-[minmax(0,112px)_20px_minmax(0,1fr)] gap-x-2 text-cap font-semibold md:grid-cols-[minmax(0,190px)_24px_minmax(0,1fr)] md:gap-x-3"
        >
          <span>{t('Port on the NAS')}</span>
          <span />
          <span>{t("Vault for iCloud's port")}</span>
        </div>
        {rows.map((row) => {
          const field = `network.${row.field}`
          const problem = serverFields[field] ?? checks.problems[field]
          let note: FieldNote | null = portNote(row.state)
          if (row.state.state === 'checking') {
            note = { level: 'checking', msg: { key: msg('Checking the port…') } }
          }
          if (problem && (showErrors || row.state.state !== 'idle')) {
            note = { level: 'error', msg: problem }
          }
          if (note?.level === 'info' && row.was !== null && row.was !== draft[row.field] && saved) {
            note = {
              level: 'info',
              msg: { key: msg('This port is free; it was {port}'), args: { port: row.was } },
            }
          }
          return (
            <div
              key={row.field}
              className="grid grid-cols-[minmax(0,112px)_20px_minmax(0,1fr)] items-start gap-x-2 md:grid-cols-[minmax(0,190px)_24px_minmax(0,1fr)] md:gap-x-3"
            >
              <PortInput
                id={`${idPrefix}-${row.field}`}
                label={row.label}
                value={draft[row.field]}
                note={note}
                onValue={(value) => onChange({ ...draft, [row.field]: value })}
              />
              <span
                aria-hidden="true"
                className="inline-grid h-12 place-items-center text-muted-foreground md:h-10"
              >
                <ArrowRightIcon size={18} />
              </span>
              <p className="flex min-h-12 flex-wrap items-baseline gap-x-2.5 gap-y-0.5 pt-3 text-[15px] leading-[22px] md:min-h-10 md:pt-[9px]">
                <span className="font-mono">{row.service}</span>
                <span className="text-sm text-muted-foreground">{row.what}</span>
              </p>
            </div>
          )
        })}
      </div>
      <p className={hintClass}>
        {t(
          "The left side is the port people use on the NAS; the address uses it. The NAS's own pages use 80, 443 and 8080, so choose one from 1024 to 65535 that no other program uses. The right side is the port Vault for iCloud itself listens on; change it under System › Network and HTTPS on its website.",
        )}
      </p>
    </div>
  )
}

/** The fields of an own address: the network, where the address comes from, the ports. */
function OwnAddressFields({
  idPrefix,
  draft,
  onChange,
  networks,
  checks,
  context,
  showErrors,
  serverFields,
  portsTouched,
  onPortsTouched,
}: {
  idPrefix: string
  draft: NetworkDraft
  onChange: (draft: NetworkDraft) => void
  networks: NetworkInterface[]
  checks: NetworkChecks
  context: 'install' | 'settings'
  showErrors: boolean
  serverFields: Record<string, Msg>
  portsTouched: boolean
  onPortsTouched: () => void
}) {
  const { t } = useTranslation()
  const groupId = useId()
  const iface = networks.find((candidate) => candidate.iface === draft.iface) ?? null
  const ifaceProblem =
    serverFields['network.iface'] ?? (showErrors ? checks.problems['network.iface'] : undefined)
  const label = (n: NetworkInterface) =>
    n.subnet ? t('{name}, {subnet}', { name: n.name, subnet: n.subnet }) : n.name
  const ipProblem = serverFields['network.ip']
  let ipNoteValue = ipNote(checks.ip)
  if (ipProblem) ipNoteValue = { level: 'error', msg: ipProblem }
  if (!showErrors && checks.ip.state === 'invalid' && !draft.ip.trim()) ipNoteValue = null
  const lan = checks.ip.state === 'done' && checks.ip.check.reason === 'lan'
  const choose = (fixed: boolean) => onChange({ ...draft, fixed })
  return (
    <>
      <div className="flex flex-col gap-1.5">
        {networks.length === 1 && iface ? (
          <>
            <p className={labelClass}>{t('Which network')}</p>
            <p id={`${idPrefix}-iface`} className="text-sm">
              {label(iface)}
            </p>
          </>
        ) : (
          <>
            <label htmlFor={`${idPrefix}-iface`} className={labelClass}>
              {t('Which network')}
            </label>
            <Select
              id={`${idPrefix}-iface`}
              value={draft.iface}
              aria-invalid={ifaceProblem ? true : undefined}
              options={[
                ...(iface ? [] : [{ value: draft.iface, label: t('Choose a network') }]),
                ...networks.map((n) => ({ value: n.iface, label: label(n) })),
              ]}
              onValueChange={(value) => onChange({ ...draft, iface: value })}
              className="w-full md:max-w-[360px]"
            />
          </>
        )}
        {ifaceProblem ? (
          <NoteLine id={`${idPrefix}-iface-note`} note={{ level: 'error', msg: ifaceProblem }} />
        ) : null}
        {iface?.nasAddress ? (
          <p className={hintClass}>
            {t("The NAS's own address on this network is {address}.", {
              address: iface.nasAddress,
            })}
          </p>
        ) : null}
      </div>

      <div role="radiogroup" aria-labelledby={groupId} className="flex flex-col gap-1">
        <p id={groupId} className={cn(labelClass, 'mb-1.5')}>
          {t('Where the address comes from')}
        </p>
        {[
          {
            fixed: false,
            title: t('Automatic (DHCP)'),
            text: t('Your router gives one; nothing to choose.'),
          },
          {
            fixed: true,
            title: t('Fixed address'),
            text: t('You choose one, and it never changes.'),
          },
        ].map((option) => (
          <label
            key={String(option.fixed)}
            htmlFor={`${idPrefix}-addressing-${String(option.fixed)}`}
            aria-label={option.title}
            className={cn(
              'flex cursor-pointer items-start gap-2.5 rounded-xl px-3 py-2.5',
              draft.fixed === option.fixed && 'bg-muted',
            )}
          >
            <input
              id={`${idPrefix}-addressing-${String(option.fixed)}`}
              type="radio"
              name={`${idPrefix}-addressing`}
              checked={draft.fixed === option.fixed}
              onChange={() => choose(option.fixed)}
              className="mt-0.5 size-[18px] flex-none accent-[var(--primary)]"
            />
            <span className="flex flex-col">
              <span className="text-sm font-semibold">{option.title}</span>
              <span className="text-cap text-muted-foreground">{option.text}</span>
            </span>
          </label>
        ))}
      </div>

      {draft.fixed ? (
        <div className="flex flex-col gap-2.5">
          <div className="flex flex-wrap items-start gap-x-6 gap-y-3">
            <div className="flex w-full min-w-0 flex-col gap-1.5 md:w-[210px]">
              <label htmlFor={`${idPrefix}-ip`} className={labelClass}>
                {t('Address', { context: 'ip' })}
              </label>
              <input
                id={`${idPrefix}-ip`}
                value={draft.ip}
                inputMode="decimal"
                autoComplete="off"
                spellCheck={false}
                placeholder="192.168.1.50"
                aria-invalid={ipNoteValue?.level === 'error' ? true : undefined}
                aria-describedby={`${idPrefix}-ip-note`}
                onChange={(event) => onChange({ ...draft, ip: event.target.value })}
                className={cn(inputClass, 'font-mono')}
              />
            </div>
            {iface?.subnet ? (
              <dl className="m-0 grid grid-cols-[max-content_minmax(0,1fr)] gap-x-3.5 gap-y-1 pt-1 text-cap md:pt-7">
                <dt className="text-muted-foreground">{t('Subnet')}</dt>
                <dd className="m-0 font-mono text-[12.5px]">{iface.subnet}</dd>
                {iface.gateway ? (
                  <>
                    <dt className="text-muted-foreground">{t('Gateway')}</dt>
                    <dd className="m-0 font-mono text-[12.5px]">{iface.gateway}</dd>
                  </>
                ) : null}
                {iface.first && iface.last ? (
                  <>
                    <dt className="text-muted-foreground">{t('Usable range')}</dt>
                    <dd className="m-0 font-mono text-[12.5px]">
                      {iface.first} – {iface.last}
                    </dd>
                  </>
                ) : null}
              </dl>
            ) : null}
          </div>
          <div aria-live="polite" id={`${idPrefix}-ip-note`}>
            <CheckLine id={`${idPrefix}-ip-check`} note={ipNoteValue} />
          </div>
          {lan ? (
            <Button variant="secondary" size="sm" className="self-start" onClick={checks.ip.again}>
              {t('Check again')}
            </Button>
          ) : null}
          <p className={hintClass}>
            {t(
              "Subnet and gateway come from {network}; nothing to fill in. Choose an address your router won't hand out by itself, usually one outside its DHCP range.",
              { network: iface?.name ?? draft.iface },
            )}
          </p>
        </div>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-2.5 p-0 text-sm">
          <li className="flex items-start gap-2.5">
            <CheckCircleIcon size={16} className="mt-[3px] flex-none text-muted-foreground" />
            <span>
              {t('After the install, the status page shows the address the router gave.')}
            </span>
          </li>
          <li className="flex items-start gap-2.5">
            <ClockIcon size={16} className="mt-[3px] flex-none text-muted-foreground" />
            <span>{t('Every start waits for the router, about 40 seconds.')}</span>
          </li>
          <li className="flex items-start gap-2.5">
            <InfoCircleIcon size={16} className="mt-[3px] flex-none text-muted-foreground" />
            <span>
              {t(
                'Routers usually keep giving the same address. If it ever changes, the status page shows the new one and old bookmarks need changing.',
              )}
            </span>
          </li>
          <li className="flex items-start gap-2.5">
            <PinIcon size={16} className="mt-[3px] flex-none text-muted-foreground" />
            <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span>
                {t(
                  'To keep it from changing, reserve the address in your router for this MAC address: {mac}',
                  { mac: draft.mac },
                )}
              </span>
              <Button
                variant="ghost"
                size="sm"
                onClick={() =>
                  void copyText(draft.mac).then((ok) =>
                    toast({ title: ok ? t('Copied') : t("Couldn't copy") }),
                  )
                }
              >
                <CopyIcon size={16} />
                {t('Copy')}
              </Button>
            </span>
          </li>
        </ul>
      )}

      {context === 'install' ? (
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap gap-x-4 gap-y-3">
            {(
              [
                ['httpPort', t('Website')],
                ['httpsPort', t('HTTPS')],
              ] as const
            ).map(([field, name]) => {
              const problem =
                serverFields[`network.${field}`] ?? checks.problems[`network.${field}`] ?? null
              return (
                <div key={field} className="flex w-full flex-col gap-1.5 md:w-[200px]">
                  <label htmlFor={`${idPrefix}-${field}`} className={labelClass}>
                    {name}
                  </label>
                  <PortInput
                    id={`${idPrefix}-${field}`}
                    label={name}
                    value={draft[field]}
                    note={problem ? { level: 'error', msg: problem } : null}
                    onValue={(value) => {
                      onPortsTouched()
                      onChange({ ...draft, [field]: value })
                    }}
                  />
                </div>
              )
            })}
          </div>
          <p className={hintClass}>
            {draft.httpPort === ownPorts.http && draft.httpsPort === ownPorts.https && !portsTouched
              ? t(
                  "The web's default ports, so the address needs no number after it. Only Vault for iCloud uses this address, so nothing is mapped; to change them, go to System › Network and HTTPS on its website after the install.",
                )
              : t(
                  'Only Vault for iCloud uses this address, so nothing is mapped; to change them, go to System › Network and HTTPS on its website after the install.',
                )}
          </p>
        </div>
      ) : (
        <p className="text-sm">
          <strong className="font-semibold">
            {t('Ports: website {http}, HTTPS {https}.', {
              http: draft.httpPort,
              https: draft.httpsPort,
            })}
          </strong>{' '}
          <span className="text-muted-foreground">
            {t(
              'The same as now; they do not change. Only Vault for iCloud uses this address, so nothing is mapped; to change them, go to System › Network and HTTPS on its website.',
            )}
          </span>
        </p>
      )}
    </>
  )
}

/**
 * The website's address: the NAS's (with the port mapping) or its own, one
 * card each; the chosen one opens its fields. Without a network an own
 * address can be on, the second card says so and cannot be chosen.
 */
export function NetworkChoice({
  idPrefix,
  draft,
  onChange,
  networks,
  checks,
  context,
  saved,
  showErrors,
  serverFields,
  onMode,
}: {
  idPrefix: string
  draft: NetworkDraft
  onChange: (draft: NetworkDraft) => void
  networks: NetworkInterface[] | null
  checks: NetworkChecks
  context: 'install' | 'settings'
  saved: Network | null
  showErrors: boolean
  serverFields: Record<string, Msg>
  /** Switching between the two: the caller gives that kind its defaults. */
  onMode: (mode: Network['mode']) => void
}) {
  const { t } = useTranslation()
  const [portsTouched, setPortsTouched] = useState(false)
  const none = networks !== null && networks.length === 0
  const choices = [
    {
      mode: 'nas' as const,
      title: t("Use the NAS's address"),
      text: t(
        "Shares the NAS's address; a port after the address tells them apart. The simplest: no extra address needed.",
      ),
    },
    {
      mode: 'own' as const,
      title: t('Use its own address'),
      text: t(
        'Gets an address of its own on your home network, like one more device. Its ports never clash with other services on the NAS.',
      ),
    },
  ]
  return (
    <div role="radiogroup" aria-label={t("The website's address")} className="flex flex-col gap-3">
      {choices.map((choice) => {
        const on = draft.mode === choice.mode
        const disabled = choice.mode === 'own' && none
        return (
          <div
            key={choice.mode}
            className={cn(
              'flex flex-col rounded-2xl border border-border bg-card',
              on && 'border-primary shadow-[0_0_0_1px_var(--primary)]',
            )}
          >
            <label
              className={cn(
                'flex items-start gap-3 px-4 py-4 md:px-[18px]',
                disabled ? 'cursor-not-allowed' : 'cursor-pointer',
              )}
            >
              <input
                type="radio"
                name={`${idPrefix}-mode`}
                checked={on}
                disabled={disabled}
                onChange={() => onMode(choice.mode)}
                className="mt-0.5 size-[18px] flex-none accent-[var(--primary)]"
              />
              <span className="flex flex-col gap-0.5">
                <span className="text-[15px] leading-6 font-semibold">{choice.title}</span>
                <span className="text-cap text-muted-foreground">{choice.text}</span>
                {disabled ? (
                  <span className="text-cap text-st-warn">
                    {t(
                      'The NAS has no virtual switch on a physical network for an own address. Check Network & Virtual Switch in QTS.',
                    )}
                  </span>
                ) : null}
              </span>
            </label>
            {on ? (
              <div className="flex flex-col gap-[18px] px-4 pt-1 pb-[18px] md:pr-[18px] md:pb-5 md:pl-12">
                {choice.mode === 'nas' ? (
                  <PortMapping
                    idPrefix={idPrefix}
                    draft={draft}
                    onChange={onChange}
                    checks={checks}
                    saved={saved}
                    showErrors={showErrors}
                    serverFields={serverFields}
                  />
                ) : (
                  <OwnAddressFields
                    idPrefix={idPrefix}
                    draft={draft}
                    onChange={onChange}
                    networks={networks ?? []}
                    checks={checks}
                    context={context}
                    showErrors={showErrors}
                    serverFields={serverFields}
                    portsTouched={portsTouched}
                    onPortsTouched={() => setPortsTouched(true)}
                  />
                )}
              </div>
            ) : null}
          </div>
        )
      })}
    </div>
  )
}
