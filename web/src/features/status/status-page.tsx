import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { UpdatesCard } from './updates-card'

import { ApiError } from '@/api/client'
import { endpoints } from '@/api/endpoints'
import type { Config, Container, Job, LogLine, Stats } from '@/api/types'
import { usePage } from '@/app/state'
import { CopyIcon, ExternalLinkIcon, PlayIcon, RetryIcon } from '@/components/icons/icons'
import { LogView } from '@/components/shell/log-view'
import { Main } from '@/components/shell/header'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Pill } from '@/components/ui/status'
import { toast } from '@/components/ui/toast'
import { busyLabel, containerStatusLabel, containerStatusTone, jobActivity } from '@/i18n/labels'
import { copyText } from '@/lib/clipboard'
import { formatBytes, formatDuration, formatWhen } from '@/lib/format'
import { useDocumentVisible, useNow } from '@/lib/hooks'
import { serviceUrl } from '@/lib/port'

/** The page once the container exists: status, setup code, updates, settings and the latest log. */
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
      <StatusCard container={container} config={config} job={job} />
      {service.setupCode ? <SetupCode code={service.setupCode} /> : null}
      <UpdatesCard />
      <div className="flex flex-wrap items-start gap-5">
        <SettingsSummary config={config} />
        <RecentLog />
      </div>
      <About />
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

function StatusCard({
  container,
  config,
  job,
}: {
  container: Container
  config: Config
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
  const [starting, setStarting] = useState(false)
  const busy = job ? busyLabel(t, job.kind) : null
  const url = serviceUrl(config.port)

  const start = async (kind: 'start' | 'restart') => {
    setStarting(true)
    try {
      const started = await (kind === 'start' ? endpoints.start() : endpoints.restart())
      follow(started.jobId)
      await refresh()
    } catch (error) {
      if (!(error instanceof ApiError)) throw error
    } finally {
      setStarting(false)
    }
  }

  const stopped = container.status === 'stopped' || container.status === 'exited'
  const since = stopped ? container.finishedAt : container.startedAt
  const facts: [string, string, boolean?][] = [
    [
      stopped ? t('Stopped') : t('Running for'),
      since
        ? stopped
          ? formatWhen(since)
          : formatDuration((now - Date.parse(since)) / 1000)
        : '—',
    ],
    [t('CPU'), stats?.cpuPercent != null ? `${Math.round(stats.cpuPercent)}%` : '—'],
    [t('Memory'), stats?.memoryBytes != null ? formatBytes(stats.memoryBytes) : '—'],
    [t('Address'), url, true],
  ]

  return (
    <Card
      as="section"
      aria-labelledby="status-title"
      className="flex flex-wrap items-center gap-x-8 gap-y-5 px-5 py-5 md:px-7 md:py-6"
    >
      <div className="flex min-w-0 flex-[1_1_420px] flex-col gap-3.5">
        <div className="flex flex-wrap items-center gap-x-3.5 gap-y-2.5">
          {busy ? (
            <Pill tone="sync" size="lg">
              {busy}
            </Pill>
          ) : (
            <Pill tone={containerStatusTone[container.status]} size="lg">
              {containerStatusLabel(t, container.status)}
            </Pill>
          )}
          <h1 id="status-title" className="text-xl tabular-nums">
            {t('Vault for iCloud {version}', { version: container.version })}
          </h1>
        </div>
        <dl className="grid grid-cols-3 gap-x-5 gap-y-3 sm:grid-cols-[repeat(3,minmax(90px,1fr))_minmax(max-content,1.4fr)]">
          {facts.map(([label, value, mono]) => (
            <div key={label} className={mono ? 'col-span-3 min-w-0 sm:col-span-1' : 'min-w-0'}>
              <dt className="text-cap text-muted-foreground">{label}</dt>
              <dd
                className={
                  mono
                    ? 'mono text-sm font-semibold break-all sm:break-normal'
                    : 'text-sm font-semibold tabular-nums'
                }
              >
                {value}
              </dd>
            </div>
          ))}
        </dl>
      </div>
      {stopped ? (
        <Button
          variant="primary"
          size="lg"
          disabled={starting || !!busy}
          onClick={() => void start('start')}
        >
          <PlayIcon />
          {t('Start')}
        </Button>
      ) : (
        <Button asChild variant="primary" size="lg">
          <a href={url} target="_blank" rel="noopener noreferrer">
            {t('Open Vault for iCloud')}
            <ExternalLinkIcon />
          </a>
        </Button>
      )}
      <StatusNote
        container={container}
        onRestart={() => void start('restart')}
        pending={starting || !!busy}
      />
    </Card>
  )
}

/** A line under the status when something is off. */
function StatusNote({
  container,
  onRestart,
  pending,
}: {
  container: Container
  onRestart: () => void
  pending: boolean
}) {
  const { t } = useTranslation()
  let text: string | null = null
  let tone: 'err' | 'warn' | 'sync' | 'neutral' = 'neutral'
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
        "The container runs, but Vault for iCloud doesn't answer its health check. Restart it, or look at the log in Settings.",
      )
      tone = 'err'
      restart = true
      break
    case 'restarting':
      text = t(
        'Vault for iCloud keeps stopping, and Docker has started it again {count} times. The log in Settings shows why.',
        {
          count: container.restartCount,
        },
      )
      tone = 'warn'
      break
    case 'exited':
      text = t(
        'It stopped by itself with exit code {code}. The log in Settings shows why; then start it again.',
        {
          code: container.exitCode ?? 1,
        },
      )
      tone = 'err'
      break
    case 'stopped':
      text = t('The website and syncs are stopped until you start it again.')
      break
    case 'running':
      return null
  }
  return (
    <Alert tone={tone} className="w-full flex-wrap items-center">
      <p className="min-w-0 flex-[1_1_320px]">{text}</p>
      <div className="flex flex-wrap gap-2">
        {restart ? (
          <Button variant="secondary" size="sm" disabled={pending} onClick={onRestart}>
            <RetryIcon />
            {t('Restart')}
          </Button>
        ) : null}
        {container.status !== 'starting' && container.status !== 'stopped' ? (
          <Button asChild variant="secondary" size="sm">
            <a href="#/settings">{t('Open the log')}</a>
          </Button>
        ) : null}
      </div>
    </Alert>
  )
}

function SetupCode({ code }: { code: string }) {
  const { t } = useTranslation()
  return (
    <section
      aria-labelledby="setup-title"
      className="flex flex-wrap items-center gap-x-6 gap-y-4 rounded-2xl bg-primary-soft px-5 py-5 text-primary-soft-foreground md:px-7"
    >
      <div className="flex min-w-0 flex-[1_1_360px] flex-col gap-1">
        <h2 id="setup-title" className="text-md">
          {t('The website has no administrator yet')}
        </h2>
        <p className="text-sm">
          {t(
            'Enter this setup code on the welcome page of Vault for iCloud to create the first administrator. That person becomes the super administrator and can see the photos of every iCloud account.',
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

function SettingsSummary({ config }: { config: Config }) {
  const { t } = useTranslation()
  return (
    <Card
      as="section"
      aria-labelledby="summary-title"
      className="flex min-w-0 flex-[1_1_420px] flex-col gap-3 px-5 py-[18px] md:px-6"
    >
      <div className="flex items-center">
        <h2 id="summary-title" className="flex-1 text-md">
          {t('Settings')}
        </h2>
        <Button asChild variant="ghost" size="sm">
          <a href="#/settings" aria-label={t('Change the settings')}>
            {t('Change')}
          </a>
        </Button>
      </div>
      <dl className="grid grid-cols-[minmax(96px,max-content)_minmax(0,1fr)] gap-x-4 gap-y-2.5 text-sm">
        <dt className="text-muted-foreground">{t('Data')}</dt>
        <dd className="mono break-all">{config.folders.data}</dd>
        <dt className="text-muted-foreground">{t('Cache')}</dt>
        <dd className="mono break-all">{config.folders.cache}</dd>
        <dt className="text-muted-foreground">{t('Photo folders')}</dt>
        <dd className="flex min-w-0 flex-col">
          {config.folders.photos.map((folder) => (
            <span key={folder.container} className="mono break-all">
              {folder.host}
            </span>
          ))}
        </dd>
        <dt className="text-muted-foreground">{t('Port')}</dt>
        <dd className="tabular-nums">{config.port}</dd>
        <dt className="text-muted-foreground">{t('Runs as')}</dt>
        <dd>{t('{name} (UID {uid})', { name: config.user.name, uid: config.user.uid })}</dd>
      </dl>
    </Card>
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
    <Card
      as="section"
      aria-labelledby="recent-title"
      className="flex min-w-0 flex-[1_1_420px] flex-col gap-3 px-5 py-[18px] md:px-6"
    >
      <div className="flex items-center">
        <h2 id="recent-title" className="flex-1 text-md">
          {t('Recent log')}
        </h2>
        <Button asChild variant="ghost" size="sm">
          <a href="#/settings">{t('Full log')}</a>
        </Button>
      </div>
      <LogView
        label={t('Recent log')}
        lines={[...(lines ?? [])]
          .reverse()
          .map((line) => ({ time: line.time, text: line.text, level: line.level }))}
        empty={lines === null ? t('Loading…') : undefined}
      />
    </Card>
  )
}

function About() {
  const { t } = useTranslation()
  const { session } = usePage()
  return (
    <footer
      aria-labelledby="about-title"
      className="flex flex-col gap-1.5 text-cap text-muted-foreground"
    >
      <h2 id="about-title" className="font-semibold text-foreground">
        {t('About this package')}
      </h2>
      <p>
        {t(
          'Vault for iCloud for QNAP {version}. This page only manages the container; albums, iCloud accounts and users are on the Vault for iCloud website.',
          {
            version: session.manager.version,
          },
        )}
      </p>
      <p>
        {t(
          "The container runs on QTS's own Docker (system-docker), not on Container Station's, so Container Station's list does not show it. Manage it here.",
        )}
      </p>
      <p>
        {t(
          'Removing this package does not remove the container or the data. To stop the service, press “Stop” in Settings.',
        )}
      </p>
    </footer>
  )
}
