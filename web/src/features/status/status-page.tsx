import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { UpdatesCard } from './updates-card'

import { ApiError } from '@/api/client'
import { endpoints } from '@/api/endpoints'
import type { Address, Config, Container, Job, LogLine, Stats } from '@/api/types'
import { navigate } from '@/app/route'
import { usePage } from '@/app/state'
import {
  AlertCircleIcon,
  CheckCircleIcon,
  ChevronRightIcon,
  CopyIcon,
  ExternalLinkIcon,
  PlayIcon,
  RetryIcon,
  StopIcon,
  SyncIcon,
} from '@/components/icons/icons'
import { LogView } from '@/components/shell/log-view'
import { Main } from '@/components/shell/header'
import { Alert } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { ConfirmDialog } from '@/components/ui/dialog'
import { MsgText } from '@/components/ui/msg-text'
import { Pill } from '@/components/ui/status'
import { toast } from '@/components/ui/toast'
import { userLabel } from '@/features/config/checks'
import { AddressText } from '@/features/network/address'
import { useDomainCheck } from '@/features/network/domain-check'
import { productName } from '@/i18n'
import { busyLabel, containerStatusLabel, containerStatusTone, jobActivity } from '@/i18n/labels'
import { copyText } from '@/lib/clipboard'
import { formatBytes, formatDay, formatDuration, formatTime, joinSentences } from '@/lib/format'
import { useDocumentVisible, useNow } from '@/lib/hooks'
import {
  addressText,
  downtime,
  namedAddress,
  websiteAddress,
  type WebsiteAddress,
} from '@/lib/network'

/** The page once the container exists: where the website is, the setup code, updates, the settings and the latest log. */
export function StatusPage() {
  const { t } = useTranslation()
  const { service } = usePage()
  const container = service.container
  const config = service.config
  if (!container || !config) return null
  const job = service.job
  return (
    <Main>
      {job && !busyLabel(t, job.kind) ? <JobBanner job={job} /> : null}
      <StatusCard container={container} config={config} address={service.address} job={job} />
      {service.setupCode ? <SetupCode code={service.setupCode} /> : null}
      <UpdatesCard />
      <CurrentSettings config={config} address={service.address} />
      <RecentLog />
      <p className="max-w-[760px] text-cap text-muted-foreground">
        {t(
          'This page only installs and manages Vault for iCloud; albums, iCloud accounts and users are set on its own website. Removing this package never deletes the service or its data.',
        )}
      </p>
    </Main>
  )
}

function JobBanner({ job }: { job: Job }) {
  const { t } = useTranslation()
  return (
    <Alert tone="sync" className="flex-wrap items-center">
      <p className="min-w-0 flex-[1_1_320px]">{jobActivity(t, job)}</p>
      <Button asChild variant="secondary" size="sm">
        <a href={`#/jobs/${job.id}`}>{t('Show progress')}</a>
      </Button>
    </Alert>
  )
}

function useStats(running: boolean): Stats | null {
  const [stats, setStats] = useState<Stats | null>(null)
  const visible = useDocumentVisible()
  useEffect(() => {
    if (!running || !visible) return
    const controller = new AbortController()
    const load = () =>
      endpoints.stats(controller.signal).then(setStats, (error: unknown) => {
        if (!(error instanceof ApiError) && !(error instanceof DOMException)) throw error
      })
    void load()
    const timer = window.setInterval(() => void load(), 5000)
    return () => {
      controller.abort()
      window.clearInterval(timer)
    }
  }, [running, visible])
  return running ? stats : null
}

/** What kind of address the website has, in one sentence. */
function addressSentence(
  t: ReturnType<typeof useTranslation>['t'],
  config: Config,
  address: Address | null,
) {
  const n = config.network
  if (n.mode === 'nas') return t("Shares the NAS's address; the port tells them apart.")
  if (n.ip) {
    return address?.network?.nasAddress
      ? t("Its own fixed address, apart from the NAS's {address}.", {
          address: address.network.nasAddress,
        })
      : t('Its own fixed address.')
  }
  return address?.since
    ? t('Its own address, given by the router (DHCP). It has been this one since {date}.', {
        date: formatDay(address.since),
      })
    : t('Its own address, given by the router (DHCP).')
}

function StatusCard({
  container,
  config,
  address,
  job,
}: {
  container: Container
  config: Config
  address: Address | null
  job: Job | null
}) {
  const { t } = useTranslation()
  const { refresh, follow } = usePage()
  const now = useNow(15_000)
  const up =
    container.status === 'running' ||
    container.status === 'starting' ||
    container.status === 'unhealthy'
  const stats = useStats(up)
  const [pending, setPending] = useState<'start' | 'stop' | 'restart' | null>(null)
  const [confirmStop, setConfirmStop] = useState(false)
  const [error, setError] = useState<ApiError | null>(null)
  const busy = job ? busyLabel(t, job.kind) : null
  const stopped = container.status === 'stopped' || container.status === 'exited'
  const site = websiteAddress(
    config.network,
    address,
    window.location.hostname,
    address?.network ?? null,
  )
  // With a domain name, the address and "Open" are by the name.
  const domain = config.network.domain
  const named = namedAddress(site, domain)
  const url = addressText(named)

  const run = async (kind: 'start' | 'stop' | 'restart') => {
    setPending(kind)
    setError(null)
    try {
      const call = { start: endpoints.start, stop: endpoints.stop, restart: endpoints.restart }[
        kind
      ]
      const started = await call()
      follow(started.jobId)
      await refresh()
    } catch (caught) {
      if (!(caught instanceof ApiError)) throw caught
      setError(caught)
    } finally {
      setPending(null)
      setConfirmStop(false)
    }
  }
  const disabled = pending !== null || !!job

  let upLine: string | null = null
  if (up && container.startedAt) {
    const parts = {
      duration: formatDuration((now - Date.parse(container.startedAt)) / 1000),
      cpu: stats?.cpuPercent != null ? Math.round(stats.cpuPercent) : '—',
      memory: stats?.memoryBytes != null ? formatBytes(stats.memoryBytes) : '—',
    }
    upLine = t('Up for {duration}, CPU {cpu}%, memory {memory}', parts)
  }

  return (
    <Card as="section" aria-labelledby="status-title" className="flex flex-col">
      <div className="flex flex-wrap items-center gap-x-3.5 gap-y-2 px-4 pt-4 pb-3 md:px-5">
        {busy ? (
          <Pill tone="sync">{busy}</Pill>
        ) : (
          <Pill tone={containerStatusTone[container.status]}>
            {containerStatusLabel(t, container.status)}
          </Pill>
        )}
        <h1 id="status-title" className="text-md tabular-nums">
          {t('Vault for iCloud {version}', { version: container.version })}
        </h1>
        {upLine ? (
          <p className="ml-auto text-cap text-muted-foreground max-md:basis-full">{upLine}</p>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center gap-x-8 gap-y-4 border-t border-border px-4 py-5 md:px-5 md:py-6">
        <div className="flex min-w-0 flex-[1_1_420px] flex-col gap-1.5">
          <p className="text-cap text-muted-foreground">
            {stopped ? t('Once started, the website is here') : t('The website is here')}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <AddressText address={named} tone={stopped ? 'off' : undefined} />
            {url ? (
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={t('Copy the address')}
                onClick={() =>
                  void copyText(url).then((ok) => {
                    if (ok) toast({ title: t('Address copied') })
                  })
                }
              >
                <CopyIcon size={16} />
              </Button>
            ) : null}
          </div>
          {domain && !stopped ? <NameState name={domain} site={site} /> : null}
          <p className="text-cap text-muted-foreground">{addressSentence(t, config, address)}</p>
        </div>
        {stopped ? (
          <Button variant="primary" size="lg" disabled={disabled} onClick={() => void run('start')}>
            <PlayIcon />
            {t('Start')}
          </Button>
        ) : url ? (
          <Button asChild variant="primary" size="lg">
            <a href={url} target="_blank" rel="noopener noreferrer">
              {t('Open Vault for iCloud')}
              <ExternalLinkIcon />
            </a>
          </Button>
        ) : null}
      </div>
      <StatusAlerts
        container={container}
        config={config}
        address={address}
        onRestart={() => void run('restart')}
        pending={disabled}
      />
      <div className="flex flex-wrap items-center gap-x-2 gap-y-2 border-t border-border px-3 py-2.5 md:px-4">
        {stopped ? null : (
          <>
            <Button
              variant="ghost"
              size="sm"
              disabled={disabled}
              onClick={() => void run('restart')}
            >
              <RetryIcon size={16} />
              {t('Restart')}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              disabled={disabled}
              onClick={() => setConfirmStop(true)}
            >
              <StopIcon size={16} />
              {t('Stop')}
            </Button>
          </>
        )}
        <p className="ml-auto min-w-0 flex-[1_1_320px] text-cap text-muted-foreground md:text-right">
          {t(
            'A restart interrupts it for about {duration}; once stopped, the website and syncs stay stopped until you press “Start”.',
            { duration: downtime(t, config.network, 'restart') },
          )}
        </p>
      </div>
      {error ? (
        <p role="alert" className="border-t border-border px-4 py-2.5 text-cap text-st-err md:px-5">
          <MsgText msg={error.msg} />
        </p>
      ) : null}
      <ConfirmDialog
        open={confirmStop}
        onOpenChange={setConfirmStop}
        title={t('Stop Vault for iCloud?')}
        description={t(
          'The website and syncs stop until you press “Start”. Nobody can see their photos meanwhile.',
        )}
        confirmLabel={t('Stop')}
        tone="primary"
        pending={pending === 'stop'}
        onConfirm={() => void run('stop')}
      />
    </Card>
  )
}

/**
 * Where the domain name of the address points, as the NAS looks it up: a line
 * when it is the website, else a warning with what to change and a way to
 * open the website by its address meanwhile.
 */
function NameState({ name, site }: { name: string; site: WebsiteAddress }) {
  const { t } = useTranslation()
  const state = useDomainCheck(name, null)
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
  const want = check.expected[0] ?? ''
  const at = check.resolves.join(', ')
  if (check.state === 'here') {
    const address = check.resolves.find((a) => check.expected.includes(a)) ?? want
    return (
      <p className="flex items-start gap-1.5 text-cap text-st-ok">
        <CheckCircleIcon size={16} className="mt-0.5 flex-none" />
        <span>
          {t('The address uses the name you set; it points to Vault for iCloud ({address}).', {
            address,
          })}
        </span>
      </p>
    )
  }
  let text: string
  switch (check.state) {
    case 'elsewhere':
      text = joinSentences([
        t(
          "The address uses the name you set, but it points to {at} now, not to Vault for iCloud's {address}, so the address may not open the website.",
          { at, address: want },
        ),
        t('Change it to point to {address} in the DNS or the router.', { address: want }),
      ])
      break
    case 'missing':
      text = joinSentences([
        t(
          'The address uses the name you set, but the name is not found now, so the address may not open the website.',
        ),
        want
          ? t('Add an A record in the DNS or the router that points it to {address}.', {
              address: want,
            })
          : null,
      ])
      break
    case 'found':
      text = t('The address uses the name you set; it points to {at} now.', { at })
      break
    default:
      text = t(
        "The address uses the name you set, but the NAS's DNS did not answer just now, so whether it opens the website is not known.",
      )
  }
  const byAddress = addressText(site)
  return (
    <div className="flex max-w-[620px] items-start gap-1.5 text-cap text-st-warn">
      <AlertCircleIcon size={16} className="mt-0.5 flex-none" />
      <div className="flex min-w-0 flex-col gap-2">
        <p>{text}</p>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="secondary"
            size="sm"
            onClick={() => navigate({ name: 'settings', open: 'domain' })}
          >
            {t('Change the settings')}
          </Button>
          {byAddress ? (
            <Button asChild variant="ghost" size="sm">
              <a href={byAddress} target="_blank" rel="noopener noreferrer">
                {t('Open by the address')}
                <ExternalLinkIcon size={16} />
              </a>
            </Button>
          ) : null}
        </div>
      </div>
    </div>
  )
}

/** What is off, inside the card: a router that changed the address, a container that does not answer. */
function StatusAlerts({
  container,
  config,
  address,
  onRestart,
  pending,
}: {
  container: Container
  config: Config
  address: Address | null
  onRestart: () => void
  pending: boolean
}) {
  const { t } = useTranslation()
  const { refresh } = usePage()
  const alerts: React.ReactNode[] = []
  if (address?.moved && address.ip) {
    alerts.push(
      <Alert key="moved" tone="warn" icon={<AlertCircleIcon />} className="flex-wrap">
        <div className="flex min-w-0 flex-[1_1_380px] flex-col gap-1">
          <p className="font-semibold">{t('The router changed the address')}</p>
          <p className="text-sm">
            {joinSentences([
              t(
                'It was {old}; since {time} it is {new}. Bookmarks your family saved need the new address. To keep it from changing, use a fixed address, or reserve the address in your router for {mac}.',
                {
                  old: address.moved.from,
                  time: formatTime(address.moved.at),
                  new: address.ip,
                  mac: config.network.mac,
                },
              ),
              config.network.domain
                ? t('The name {name} needs to point to the new address too.', {
                    name: config.network.domain,
                  })
                : null,
            ])}
          </p>
        </div>
        <div className="flex flex-wrap gap-2 self-center">
          <Button
            variant="secondary"
            size="sm"
            onClick={() => navigate({ name: 'settings', open: 'network' })}
          >
            {t('Use a fixed address')}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              void endpoints.addressSeen().then(refresh, (error: unknown) => {
                if (!(error instanceof ApiError)) throw error
              })
            }}
          >
            {t('Got it')}
          </Button>
        </div>
      </Alert>,
    )
  }
  let text: string | null = null
  let tone: 'err' | 'warn' | 'sync' = 'err'
  let restart = false
  switch (container.status) {
    case 'starting':
      text = t(
        'Vault for iCloud is starting. Its website opens once it passes its health check, usually within a minute.',
      )
      tone = 'sync'
      break
    case 'unhealthy':
      text = t(
        "Vault for iCloud doesn't answer its health check. Restart it first; if it stays the same, look at the log.",
      )
      restart = true
      break
    case 'restarting':
      text = t(
        'Vault for iCloud keeps stopping, and Docker has started it again {count} times. The log shows why.',
        { count: container.restartCount },
      )
      tone = 'warn'
      break
    case 'exited':
      text = t(
        'It stopped by itself with exit code {code}. The log shows why; then start it again.',
        {
          code: container.exitCode ?? 1,
        },
      )
      break
    default:
      break
  }
  if (text) {
    alerts.push(
      <Alert key="status" tone={tone} className="flex-wrap items-center">
        <p className="min-w-0 flex-[1_1_320px]">{text}</p>
        <div className="flex flex-wrap gap-2">
          {restart ? (
            <Button variant="secondary" size="sm" disabled={pending} onClick={onRestart}>
              <RetryIcon />
              {t('Restart')}
            </Button>
          ) : null}
          {container.status !== 'starting' ? (
            <Button asChild variant="secondary" size="sm">
              <a href="#/log">{t('Open the log')}</a>
            </Button>
          ) : null}
        </div>
      </Alert>,
    )
  }
  if (alerts.length === 0) return null
  return <div className="flex flex-col gap-3 px-4 pb-4 md:px-5">{alerts}</div>
}

function SetupCode({ code }: { code: string }) {
  const { t } = useTranslation()
  return (
    <section
      aria-labelledby="setup-title"
      className="flex flex-wrap items-center gap-x-6 gap-y-4 rounded-2xl bg-primary-soft px-5 py-5 text-primary-soft-foreground md:px-6"
    >
      <div className="flex min-w-0 flex-[1_1_360px] flex-col gap-1">
        <h2 id="setup-title" className="text-md">
          {t('The website has no administrator yet')}
        </h2>
        <p className="text-sm">
          {t(
            'Open the website and enter this setup code on its welcome page to create the first administrator. That person becomes the super administrator and can see the photos of every iCloud account.',
          )}
        </p>
      </div>
      <div className="flex min-w-0 items-center gap-2.5">
        <span className="min-w-0 rounded-[12px] border border-border bg-card px-3.5 py-2 font-mono text-[20px] font-medium tracking-[0.08em] break-all text-foreground md:text-[24px]">
          {code}
        </span>
        <Button
          variant="secondary"
          size="icon"
          aria-label={t('Copy the setup code')}
          onClick={() => {
            void copyText(code).then((copied) => {
              if (copied) toast({ title: t('Setup code copied') })
            })
          }}
        >
          <CopyIcon size={18} />
        </Button>
      </div>
    </section>
  )
}

/** The settings in effect, in full (paths are never cut). */
function CurrentSettings({ config, address }: { config: Config; address: Address | null }) {
  const { t } = useTranslation()
  const n = config.network
  const networkName = address?.network?.name ?? n.iface
  return (
    <section aria-labelledby="current-title" className="flex flex-col gap-3">
      <div className="flex items-center gap-2 px-1">
        <h2 id="current-title" className="flex-1 text-lg">
          {t('Current settings')}
        </h2>
        <Button asChild variant="ghost" size="sm">
          <a href="#/settings">
            {t('Change the settings')}
            <ChevronRightIcon size={16} />
          </a>
        </Button>
      </div>
      <Card className="flex flex-col divide-y divide-border">
        <SettingsRow term={t('Network')}>
          {n.mode === 'nas' ? (
            <>
              <span>{t("Use the NAS's address")}</span>
              <span className="text-cap text-muted-foreground">
                {t("NAS {a} maps to the website's {b}, NAS {c} maps to HTTPS's {d}", {
                  a: n.nasHttpPort ?? n.httpPort,
                  b: n.httpPort,
                  c: n.nasHttpsPort ?? n.httpsPort,
                  d: n.httpsPort,
                })}
              </span>
            </>
          ) : (
            <>
              <span>
                {n.ip
                  ? t('Its own address, fixed at {address}', { address: n.ip })
                  : t('Its own address, from the router (DHCP)')}
              </span>
              <span className="text-cap text-muted-foreground">
                {t('On {network}; ports: website {http}, HTTPS {https}, changed on the website', {
                  network: networkName,
                  http: n.httpPort,
                  https: n.httpsPort,
                })}
              </span>
            </>
          )}
          {n.domain ? (
            <span className="text-cap [overflow-wrap:anywhere] text-muted-foreground">
              {t('The domain name is {name}; this page opens the website with it', {
                name: n.domain,
              })}
            </span>
          ) : null}
        </SettingsRow>
        <SettingsRow term={t('Folders')}>
          <dl className="m-0 grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-0.5">
            <dt className="text-cap leading-[22px] text-muted-foreground">{t('Data')}</dt>
            <dd className="m-0 font-mono text-[13.5px] [overflow-wrap:anywhere]">
              {config.folders.data}
            </dd>
            <dt className="text-cap leading-[22px] text-muted-foreground">{t('Cache')}</dt>
            <dd className="m-0 font-mono text-[13.5px] [overflow-wrap:anywhere]">
              {config.folders.cache}
            </dd>
            {config.folders.photos.map((folder) => (
              <div key={folder.container} className="contents">
                <dt className="text-cap leading-[22px] text-muted-foreground">{t('Backup')}</dt>
                <dd className="m-0 font-mono text-[13.5px] [overflow-wrap:anywhere]">
                  {folder.host}
                </dd>
              </div>
            ))}
            {config.folders.certificates ? (
              <>
                <dt className="text-cap leading-[22px] text-muted-foreground">
                  {t('Certificates')}
                </dt>
                <dd className="m-0 flex flex-wrap items-center gap-2">
                  <span className="font-mono text-[13.5px] [overflow-wrap:anywhere]">
                    {config.folders.certificates} → /certs
                  </span>
                  <Badge>{t('Read-only')}</Badge>
                </dd>
              </>
            ) : null}
            {config.folders.extra.map((folder, index) => (
              <div
                // Rows are positional.
                key={index}
                className="contents"
              >
                <dt className="text-cap leading-[22px] text-muted-foreground">{t('Other')}</dt>
                <dd className="m-0 flex flex-wrap items-center gap-2">
                  <span className="font-mono text-[13.5px] [overflow-wrap:anywhere]">
                    {folder.host} → {folder.container}
                  </span>
                  {folder.readOnly ? <Badge>{t('Read-only')}</Badge> : null}
                </dd>
              </div>
            ))}
          </dl>
        </SettingsRow>
        <SettingsRow term="HTTPS">
          <span>{t("HTTPS's state is shown on the website")}</span>
          <span className="text-cap text-muted-foreground">
            {t('Set under System › Network and HTTPS on the {product} website', {
              product: productName,
            })}
          </span>
        </SettingsRow>
        <SettingsRow term={t('Run as')}>
          <span>{userLabel(t, config.user)}</span>
          <span className="text-cap text-muted-foreground">
            {t('Backed-up files belong to this NAS user')}
          </span>
        </SettingsRow>
      </Card>
    </section>
  )
}

function SettingsRow({ term, children }: { term: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-start gap-x-5 gap-y-1 px-4 py-4 md:flex-nowrap md:px-5">
      <span className="flex-[0_0_152px] text-sm font-semibold max-md:flex-[1_1_100%]">{term}</span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5 text-sm">{children}</span>
    </div>
  )
}

function RecentLog() {
  const { t } = useTranslation()
  const [lines, setLines] = useState<LogLine[] | null>(null)
  const visible = useDocumentVisible()
  useEffect(() => {
    if (!visible) return
    const controller = new AbortController()
    const load = () =>
      endpoints.logs(4, false, controller.signal).then(
        (logs) => setLines(logs.lines),
        (error: unknown) => {
          if (!(error instanceof ApiError) && !(error instanceof DOMException)) throw error
        },
      )
    void load()
    const timer = window.setInterval(() => void load(), 10_000)
    return () => {
      controller.abort()
      window.clearInterval(timer)
    }
  }, [visible])
  return (
    <section aria-labelledby="recent-title" className="flex flex-col gap-3">
      <div className="flex items-center gap-2 px-1">
        <h2 id="recent-title" className="flex-1 text-lg">
          {t('Recent log')}
        </h2>
        <Button asChild variant="ghost" size="sm">
          <a href="#/log">
            {t('Full log')}
            <ChevronRightIcon size={16} />
          </a>
        </Button>
      </div>
      <LogView
        label={t('Recent log')}
        lines={[...(lines ?? [])]
          .reverse()
          .map((line) => ({ time: line.time, text: line.text, level: line.level }))}
        empty={lines === null ? t('Loading…') : undefined}
      />
    </section>
  )
}
