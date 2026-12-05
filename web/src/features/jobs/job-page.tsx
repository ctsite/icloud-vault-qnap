import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { JobSteps } from './job-steps'

import { ApiError } from '@/api/client'
import { endpoints } from '@/api/endpoints'
import { useJob } from '@/api/jobs'
import type { Job, JobLogEntry } from '@/api/types'
import { isFinal } from '@/api/types'
import { navigate } from '@/app/route'
import { usePage } from '@/app/state'
import {
  ArrowLeftIcon,
  CheckCircleIcon,
  DownloadIcon,
  ExternalLinkIcon,
  RetryIcon,
  SyncIcon,
} from '@/components/icons/icons'
import { Main } from '@/components/shell/header'
import { LogView } from '@/components/shell/log-view'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { MsgText, serverText } from '@/components/ui/msg-text'
import { Skeleton } from '@/components/ui/states'
import { Dot } from '@/components/ui/status'
import { toast } from '@/components/ui/toast'
import { failureAdvice, failureReason, jobDoneTitle, jobRunningTitle } from '@/i18n/labels'
import { downloadText } from '@/lib/clipboard'
import { AddressText } from '@/features/network/address'
import { formatClock, formatDuration, formatTime, joinSentences } from '@/lib/format'
import { useNow } from '@/lib/hooks'
import {
  addressText,
  downtime,
  namedAddress,
  websiteAddress,
  type WebsiteAddress,
} from '@/lib/network'

/** A job's page: its steps, its log and how it ended. */
export function JobPage({ id }: { id: string }) {
  const { t } = useTranslation()
  const view = useJob(id)
  const { refresh } = usePage()
  const job = view.job
  const final = job ? isFinal(job.status) : false

  // When a job ends, the rest of the page catches up (new version, new container).
  const announced = useRef(false)
  useEffect(() => {
    if (!job || !final || announced.current) return
    announced.current = true
    void refresh()
    if (job.kind === 'install' && job.status === 'succeeded') {
      toast({ title: t('Vault for iCloud is installed') })
      navigate({ name: 'status' }, { replace: true })
    }
    if (job.kind === 'remove' && job.status === 'succeeded')
      navigate({ name: 'status' }, { replace: true })
  }, [job, final, refresh, t])

  if (view.error && !job) {
    return (
      <Main narrow>
        <Alert tone="err" role="alert" className="flex-wrap items-center">
          <p className="min-w-0 flex-[1_1_320px]">
            {view.error.status === 404 ? (
              t('This task is no longer known to the NAS.')
            ) : (
              <MsgText msg={view.error.msg} />
            )}
          </p>
          <Button asChild variant="secondary" size="sm">
            <a href="#/">{t('Back to the status')}</a>
          </Button>
        </Alert>
      </Main>
    )
  }
  if (!job) {
    return (
      <Main>
        <p className="sr-only" role="status">
          {t('Loading…')}
        </p>
        <Skeleton className="h-[60px] w-1/2 rounded-2xl" />
        <Skeleton className="h-[300px] rounded-2xl" />
      </Main>
    )
  }
  if (job.kind === 'package_upgrade')
    return <PackageUpgrade job={job} log={view.log} unreachableSince={view.unreachableSince} />
  return <ContainerJob job={job} log={view.log} unreachableSince={view.unreachableSince} />
}

/** The log in the viewer's language, as a file. */
function saveLog(t: ReturnType<typeof useTranslation>['t'], job: Job, log: JobLogEntry[]) {
  const text = log
    .map(
      (entry) =>
        `${formatClock(entry.time)} ${'msg' in entry ? serverText(t, entry.msg) : `| ${entry.raw}`}`,
    )
    .join('\n')
  downloadText(`icloud-vault-${job.kind.replace('_', '-')}-${job.id}.log`, `${text}\n`)
}

function logLines(t: ReturnType<typeof useTranslation>['t'], log: JobLogEntry[]) {
  return log.map((entry) => ({
    time: entry.time,
    text: 'msg' in entry ? serverText(t, entry.msg) : entry.raw,
    level: null,
  }))
}

function PlanLine({ job }: { job: Job }) {
  const { t } = useTranslation()
  if (!job.plan) return null
  return (
    <p className="text-cap text-muted-foreground">
      {t('Upgrade everything, step {step} of {of}', { step: job.plan.step, of: job.plan.of })}
    </p>
  )
}

function Unreachable({ since, expected }: { since: number | null; expected: boolean }) {
  const { t } = useTranslation()
  const now = useNow(1000)
  if (since === null || now - since < 3000) return null
  return (
    <p role="status" className="text-cap text-muted-foreground">
      {expected
        ? t('Waiting for the NAS to answer again…')
        : t("The NAS isn't answering right now. This page keeps trying.")}
    </p>
  )
}

function useRetry(job: Job) {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<ApiError | null>(null)
  const { refresh } = usePage()
  const retry = async () => {
    setPending(true)
    setError(null)
    try {
      const started = await endpoints.upgrade(
        job.kind === 'package_upgrade' ? (job.plan ? 'all' : 'package') : 'service',
      )
      navigate({ name: 'job', id: started.jobId })
      await refresh()
    } catch (caught) {
      if (!(caught instanceof ApiError)) throw caught
      setError(caught)
    } finally {
      setPending(false)
    }
  }
  return { retry, pending, error }
}

function ContainerJob({
  job,
  log,
  unreachableSince,
}: {
  job: Job
  log: JobLogEntry[]
  unreachableSince: number | null
}) {
  const { t } = useTranslation()
  const { service } = usePage()
  const final = isFinal(job.status)
  const { retry, pending, error } = useRetry(job)
  const site = service.config
    ? websiteAddress(
        service.config.network,
        service.address,
        window.location.hostname,
        service.address?.network ?? null,
      )
    : null
  const running = job.steps.find((step) => step.status === 'running')
  const title = final
    ? jobDoneTitle(t, job)
    : jobRunningTitle(t, job, job.to ?? service.image?.version ?? '')

  let note: string | null = null
  if (!final) {
    if (job.status === 'waiting') {
      note =
        job.kind === 'ports'
          ? t('Vault for iCloud is pausing its syncs before its ports change.')
          : t('Vault for iCloud is pausing its syncs and backing up its database.')
    } else if (job.kind === 'upgrade') {
      note =
        running?.key === 'download'
          ? t(
              'Vault for iCloud keeps running while the new version downloads. You can leave this page; the upgrade goes on.',
            )
          : t(
              'The website is unavailable for now, for about {duration} in all. You can leave this page; the upgrade goes on.',
              { duration: downtime(t, service.config?.network ?? null, 'upgrade') },
            )
    } else if (job.kind === 'install') {
      note = t(
        "You can leave this page; the install goes on. When it is done, the website's address and the setup code show here.",
      )
    } else if (job.kind === 'apply' || job.kind === 'ports') {
      note = t(
        'The website is unavailable for about {duration}. You can leave this page; it goes on.',
        {
          duration: downtime(t, service.config?.network ?? null, 'apply'),
        },
      )
    }
  }

  const source =
    job.kind === 'install'
      ? t('Install Vault for iCloud')
      : job.kind === 'apply'
        ? t('Settings')
        : null
  const canRetry = job.origin === 'page' && job.kind === 'upgrade'
  return (
    <Main>
      <div className="flex flex-col gap-1.5">
        <PlanLine job={job} />
        {job.origin === 'service' ? (
          <p className="text-cap text-muted-foreground">
            {t('Asked for on the Vault for iCloud website')}
          </p>
        ) : source ? (
          <p className="text-cap text-muted-foreground">{source}</p>
        ) : null}
        <h1 className="text-xl tabular-nums">{title}</h1>
        {job.kind === 'ports' && job.ports && !final ? (
          <p className="text-sm">
            {t('Website {fromHttp} → {http}, HTTPS {fromHttps} → {https}', {
              fromHttp: job.ports.from.httpPort,
              http: job.ports.to.httpPort,
              fromHttps: job.ports.from.httpsPort,
              https: job.ports.to.httpsPort,
            })}
          </p>
        ) : null}
        {note ? (
          <p className="flex items-center gap-2.5 text-sm" role="status">
            <Dot className="bg-primary" aria-hidden="true" />
            {note}
          </p>
        ) : null}
        <Unreachable since={unreachableSince} expected={false} />
      </div>

      {final ? (
        <Outcome
          job={job}
          site={site}
          domain={service.config?.network.domain ?? ''}
          onRetry={canRetry ? () => void retry() : null}
          retrying={pending}
          onSaveLog={() => saveLog(t, job, log)}
        />
      ) : null}
      {error ? (
        <p role="alert" className="text-cap text-st-err">
          <MsgText msg={error.msg} />
        </p>
      ) : null}

      <div className="flex flex-wrap items-start gap-5">
        <JobSteps steps={job.steps} label={t('Steps')} className="min-w-0 flex-[1_1_380px]" />
        <Card
          as="section"
          aria-labelledby="log-title"
          className="flex min-w-0 flex-[1.4_1_460px] flex-col gap-2.5 px-5 py-4"
        >
          <div className="flex items-center">
            <h2 id="log-title" className="flex-1 text-md">
              {t('Log')}
            </h2>
            <Button variant="ghost" size="sm" onClick={() => saveLog(t, job, log)}>
              <DownloadIcon size={16} />
              {t('Download log')}
            </Button>
          </div>
          <LogView
            label={t('Log')}
            live={!final}
            lines={logLines(t, log)}
            className="min-h-[200px] md:min-h-[260px]"
          />
        </Card>
      </div>
      {final ? (
        <p>
          <Button asChild variant="ghost">
            <a href={job.kind === 'apply' ? '#/settings' : '#/'}>
              <ArrowLeftIcon />
              {job.kind === 'apply' ? t('Back to the settings') : t('Back to the status')}
            </a>
          </Button>
        </p>
      ) : null}
    </Main>
  )
}

function Outcome({
  job,
  site,
  domain,
  onRetry,
  retrying,
  onSaveLog,
}: {
  job: Job
  site: WebsiteAddress | null
  /** The domain name "Open" uses. */
  domain: string
  onRetry: (() => void) | null
  retrying: boolean
  onSaveLog: () => void
}) {
  const { t } = useTranslation()
  const url = site ? addressText(site) : null
  const openUrl = site ? addressText(namedAddress(site, domain)) : null
  if (job.status === 'succeeded') {
    if ((job.kind === 'apply' || job.kind === 'ports') && site) {
      const moved = job.result?.changed?.some(
        (change) => change === 'network' || change === 'ports',
      )
      return (
        <Card
          as="section"
          aria-labelledby="done-title"
          className="flex flex-wrap items-center gap-x-8 gap-y-4 p-5"
        >
          <div className="flex min-w-0 flex-[1_1_420px] flex-col gap-1.5" role="status">
            <h2 id="done-title" className="text-cap text-muted-foreground">
              {t('The website is here now')}
            </h2>
            <AddressText address={site} />
            <p className="text-sm">
              {joinSentences([
                job.result?.restartedAt
                  ? t('The website was back at {time}, {duration} after it stopped.', {
                      time: formatTime(job.result.restartedAt),
                      duration: formatDuration(job.result.downtimeSeconds ?? 0),
                    })
                  : null,
                moved
                  ? t('The previous address no longer opens; tell your family the new one.')
                  : null,
              ])}
            </p>
          </div>
          {openUrl ? (
            <Button asChild variant="primary">
              <a href={openUrl} target="_blank" rel="noopener noreferrer">
                {t('Open Vault for iCloud')}
                <ExternalLinkIcon />
              </a>
            </Button>
          ) : null}
        </Card>
      )
    }
    let text: string | null = null
    if (job.kind === 'upgrade' && job.result?.restartedAt) {
      text = joinSentences([
        t(
          'The website was back at {time}, {duration} after it stopped. The old container is removed; the data is in the same folders.',
          {
            time: formatTime(job.result.restartedAt),
            duration: formatDuration(job.result.downtimeSeconds ?? 0),
          },
        ),
        t('The address did not change.'),
      ])
    }
    return (
      <Alert tone="ok" role="status" icon={<CheckCircleIcon />} className="flex-wrap items-center">
        <div className="flex min-w-0 flex-[1_1_360px] flex-col gap-0.5">
          <p className="font-semibold">{jobDoneTitle(t, job)}</p>
          {text ? <p className="text-sm">{text}</p> : null}
        </div>
        {openUrl && (job.kind === 'upgrade' || job.kind === 'install') ? (
          <Button asChild variant="primary">
            <a href={openUrl} target="_blank" rel="noopener noreferrer">
              {t('Open Vault for iCloud')}
              <ExternalLinkIcon />
            </a>
          </Button>
        ) : null}
      </Alert>
    )
  }
  if (job.status === 'cancelled') {
    return (
      <Alert tone="neutral" role="status">
        <p>
          {job.kind === 'ports'
            ? t('Vault for iCloud did not go on with the change of ports; nothing changed.')
            : t('Vault for iCloud cancelled its upgrade before anything changed.')}
        </p>
      </Alert>
    )
  }
  const failure = job.failure
  const rolledBack = job.status === 'rolled_back'
  let headline: string
  if (rolledBack && job.kind === 'upgrade') {
    headline = t("The upgrade didn't finish; {version} is back", {
      version: failure?.previous ?? job.from ?? '',
    })
  } else if (rolledBack) {
    headline = t("The changes weren't applied; the previous settings are back")
  } else if (failure?.reason === 'address_timeout') {
    headline = t('The router gave no address')
  } else {
    headline = jobDoneTitle(t, job)
  }
  let after: string | null = null
  if (rolledBack && job.kind === 'upgrade') {
    after = t('Vault for iCloud is running {version} again, and the data has not changed.', {
      version: failure?.previous ?? job.from ?? '',
    })
  } else if (rolledBack) {
    after = t(
      'Vault for iCloud runs with the previous settings again, and the data has not changed.',
    )
  } else if (
    job.kind === 'upgrade' &&
    failure &&
    (failure.reason === 'download_failed' || failure.reason === 'disk_full')
  ) {
    after = t('Nothing changed: Vault for iCloud kept running {version}.', {
      version: job.from ?? '',
    })
  } else if (
    job.kind === 'apply' &&
    failure &&
    ['address_in_use', 'network_missing'].includes(failure.reason)
  ) {
    after = t('Nothing changed: the container was not touched.')
  }
  const network =
    failure && ['address_in_use', 'address_timeout', 'network_missing'].includes(failure.reason)
  const stillAt = (rolledBack || job.kind === 'apply') && url
  return (
    <Alert tone="err" role="alert" icon={<RetryIcon />} className="flex-wrap">
      <div className="flex min-w-0 flex-[1_1_420px] flex-col gap-1">
        <p className="font-semibold">{headline}</p>
        <p className="text-sm">
          {joinSentences([
            failure ? failureReason(t, failure, job.kind) : null,
            after,
            failure ? failureAdvice(t, failure) : null,
          ])}
        </p>
        {failure?.detail ? (
          <p className="text-cap text-muted-foreground">
            <MsgText msg={failure.detail} />
          </p>
        ) : null}
        {stillAt ? (
          <p className="text-sm font-semibold">{t('The website is still at {url}', { url })}</p>
        ) : null}
      </div>
      <div className="flex flex-wrap gap-2 self-center">
        <Button variant="secondary" onClick={onSaveLog}>
          {t('Download log')}
        </Button>
        {onRetry ? (
          <Button variant="primary" disabled={retrying} onClick={onRetry}>
            {t('Try again')}
          </Button>
        ) : null}
        {job.kind === 'apply' && network ? (
          <Button asChild variant="primary">
            <a href="#/settings/network">
              {failure.reason === 'address_in_use'
                ? t('Choose another address')
                : failure.reason === 'address_timeout'
                  ? t('Use a fixed address')
                  : t('Change the network settings')}
            </a>
          </Button>
        ) : null}
        {job.kind === 'install' ? (
          <Button asChild variant="primary">
            <a href="#/">{t('Back to the install settings')}</a>
          </Button>
        ) : null}
      </div>
    </Alert>
  )
}

/** The package upgrading itself: the page reloads into the new version when it is installed. */
function PackageUpgrade({
  job,
  log,
  unreachableSince,
}: {
  job: Job
  log: JobLogEntry[]
  unreachableSince: number | null
}) {
  const { t } = useTranslation()
  const { loadedVersion } = usePage()
  const final = isFinal(job.status)
  const { retry, pending, error } = useRetry(job)
  const reloading = useRef(false)

  // Ask which package answers; once it is the new one, load its page.
  useEffect(() => {
    if (job.status !== 'running' && job.status !== 'succeeded') return
    let stopped = false
    const check = async () => {
      try {
        const session = await endpoints.sessionQuiet()
        if (!stopped && !reloading.current && session.manager.version !== loadedVersion) {
          reloading.current = true
          window.location.reload()
        }
      } catch {
        // The package is being replaced; ask again.
      }
    }
    void check()
    const timer = window.setInterval(() => void check(), 2000)
    return () => {
      stopped = true
      window.clearInterval(timer)
    }
  }, [job.status, loadedVersion])

  // Upgrade everything: once this step is done, the next one has the page (even if it is over).
  const plan = job.plan
  useEffect(() => {
    if (job.status !== 'succeeded' || !plan) return
    let stopped = false
    const follow = async () => {
      try {
        const { jobs } = await endpoints.jobs()
        const next = jobs.find(
          (candidate) => candidate.plan?.id === plan.id && candidate.plan.step === plan.step + 1,
        )
        if (!stopped && next) navigate({ name: 'job', id: next.id }, { replace: true })
      } catch (caught) {
        if (!(caught instanceof ApiError)) throw caught
      }
    }
    void follow()
    const timer = window.setInterval(() => void follow(), 2000)
    return () => {
      stopped = true
      window.clearInterval(timer)
    }
  }, [job.status, plan])

  const failed = final && job.status !== 'succeeded'
  return (
    <Main narrow>
      <div className="flex flex-col gap-1.5">
        <PlanLine job={job} />
        <h1 className="text-xl tabular-nums">
          {failed ? jobDoneTitle(t, job) : jobRunningTitle(t, job)}
        </h1>
        <p className="text-sm text-muted-foreground" role="status">
          {t('Vault for iCloud keeps running; only this management page reloads.')}
        </p>
        <Unreachable since={unreachableSince} expected />
      </div>
      {failed && job.failure ? (
        <Alert tone="err" role="alert" className="flex-wrap">
          <div className="flex min-w-0 flex-[1_1_360px] flex-col gap-1">
            <p className="font-semibold">{t("The package wasn't upgraded")}</p>
            <p className="text-sm">
              {joinSentences([
                failureReason(t, job.failure, job.kind),
                t('This package and the service are unchanged.'),
                failureAdvice(t, job.failure),
              ])}
            </p>
          </div>
          <div className="flex flex-wrap gap-2 self-center">
            <Button variant="secondary" onClick={() => saveLog(t, job, log)}>
              {t('Download log')}
            </Button>
            <Button variant="primary" disabled={pending} onClick={() => void retry()}>
              {t('Try again')}
            </Button>
          </div>
        </Alert>
      ) : null}
      {error ? (
        <p role="alert" className="text-cap text-st-err">
          <MsgText msg={error.msg} />
        </p>
      ) : null}
      <JobSteps steps={job.steps} label={t('Steps')} />
      {failed ? (
        <Card as="section" aria-labelledby="log-title" className="flex flex-col gap-2.5 px-5 py-4">
          <h2 id="log-title" className="text-md">
            {t('Log')}
          </h2>
          <LogView label={t('Log')} lines={logLines(t, log)} />
        </Card>
      ) : (
        <Alert tone="neutral" icon={<SyncIcon />}>
          <p>
            {t(
              "When the install is done, this page reloads itself as the new management page; there is no need to refresh it. If it hasn't come back after a minute, refresh once; that doesn't stop the install.",
            )}
          </p>
        </Alert>
      )}
      {job.plan?.next && !failed ? (
        <Card
          as="section"
          aria-labelledby="next-title"
          className="flex items-center gap-3.5 px-5 py-4"
        >
          <span
            aria-hidden="true"
            className="grid size-7 flex-none place-items-center rounded-full bg-muted text-[13px] font-bold text-muted-foreground"
          >
            {job.plan.step + 1}
          </span>
          <div className="min-w-0 flex-1">
            <h2 id="next-title" className="text-sm font-semibold">
              {t('Next: upgrade the service to {version}', { version: job.plan.next.to })}
            </h2>
            <p className="text-cap text-muted-foreground">
              {t(
                'It starts by itself after the reload; the service is unavailable for about a minute.',
              )}
            </p>
          </div>
        </Card>
      ) : null}
      {final && !failed ? (
        <p className="text-sm">
          <Button asChild variant="ghost">
            <a href="#/">
              <ArrowLeftIcon />
              {t('Back to the status')}
            </a>
          </Button>
        </p>
      ) : null}
    </Main>
  )
}
