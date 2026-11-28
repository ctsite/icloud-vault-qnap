import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { navigate, useRoute } from './route'
import { PageContext, type PageState } from './state'

import { ApiError, onFatalError } from '@/api/client'
import { endpoints } from '@/api/endpoints'
import { pollJob } from '@/api/jobs'
import { msg } from '@/api/messages'
import type { Service, Session } from '@/api/types'
import { Header, Main } from '@/components/shell/header'
import { Skeleton } from '@/components/ui/states'
import { Toaster, toast } from '@/components/ui/toast'
import { AccessState } from '@/features/access/access-state'
import { JobPage } from '@/features/jobs/job-page'
import { LogPage } from '@/features/log/log-page'
import { SettingsPage } from '@/features/settings/settings-page'
import { StatusPage } from '@/features/status/status-page'
import { Wizard } from '@/features/wizard/wizard'
import { useDocumentVisible } from '@/lib/hooks'

/** Jobs whose progress gets the whole page. Start, stop and restart show where they were pressed. */
const pageJobs = new Set(['install', 'apply', 'ports', 'upgrade', 'package_upgrade'])

export function App() {
  const { t } = useTranslation()
  const route = useRoute()
  const [session, setSession] = useState<Session | null>(null)
  const [service, setService] = useState<Service | null>(null)
  const [fatal, setFatal] = useState<ApiError | null>(null)
  const [attempt, setAttempt] = useState(0)
  // The package version this page was loaded with; a newer one means the package was upgraded.
  const [loadedVersion, setLoadedVersion] = useState<string | null>(null)
  const seenJobs = useRef(new Set<string>())
  const visible = useDocumentVisible()

  useEffect(() => onFatalError(setFatal), [])

  const refresh = useCallback(async () => {
    try {
      setService(await endpoints.service())
    } catch (error) {
      if (!(error instanceof ApiError)) throw error
      // Page-wide errors arrive through onFatalError; others wait for the next poll.
    }
  }, [])

  // The session and the service, once at the start and after "Try again".
  useEffect(() => {
    const run = { cancelled: false }
    const cancelled = () => run.cancelled
    void (async () => {
      try {
        const next = await endpoints.session()
        if (cancelled()) return
        setLoadedVersion((loaded) => loaded ?? next.manager.version)
        setSession(next)
        if (!next.docker.ok) {
          setFatal(
            new ApiError(
              503,
              { code: 'docker_unavailable' },
              next.docker.error ?? { key: msg('Container Station is not running') },
            ),
          )
          return
        }
        setFatal(null)
        const first = await endpoints.service()
        if (!cancelled()) setService(first)
      } catch (error) {
        if (cancelled() || !(error instanceof ApiError)) return
        setFatal(error)
      }
    })()
    return () => {
      run.cancelled = true
    }
  }, [attempt])

  // Keep the service's state fresh while the page is visible.
  const ready = !!session && !!service && !fatal
  useEffect(() => {
    if (!ready || !visible) return
    const timer = window.setInterval(() => void refresh(), 4000)
    return () => window.clearInterval(timer)
  }, [ready, visible, refresh])

  // A job that appears (started here, from the website, or found after a reload) gets the page.
  const activeJob = service?.job ?? null
  const quietJob = useRef<string | null>(null)
  useEffect(() => {
    // A start, stop, restart or removal that ended: if it failed, its page says why.
    const ended = quietJob.current
    if (ended && activeJob?.id !== ended) {
      quietJob.current = null
      endpoints.job(ended, 0).then(
        (job) => {
          if (job.status !== 'succeeded') navigate({ name: 'job', id: job.id })
        },
        (error: unknown) => {
          if (!(error instanceof ApiError)) throw error
        },
      )
    }
    if (!activeJob || seenJobs.current.has(activeJob.id)) return
    seenJobs.current.add(activeJob.id)
    if (pageJobs.has(activeJob.kind)) navigate({ name: 'job', id: activeJob.id }, { replace: true })
    else quietJob.current = activeJob.id
  }, [activeJob])

  // A container that goes away (removed here or elsewhere): say so once; its folders stay.
  const wasInstalled = useRef<boolean | null>(null)
  useEffect(() => {
    if (!service) return
    if (wasInstalled.current === true && !service.installed) {
      toast({ title: t('The container is removed; the folders are kept') })
    }
    wasInstalled.current = service.installed
  }, [service, t])

  // Without a container there are no settings and no log: the wizard is at the start.
  useEffect(() => {
    if (service && !service.installed && (route.name === 'settings' || route.name === 'log'))
      navigate({ name: 'status' }, { replace: true })
  }, [service, route.name])

  const follow = useCallback(
    (jobId: string) => {
      seenJobs.current.add(jobId)
      const controller = new AbortController()
      void pollJob(jobId, () => undefined, controller.signal).then(
        async (view) => {
          await refresh()
          if (view.job && view.job.status !== 'succeeded') navigate({ name: 'job', id: jobId })
        },
        () => undefined,
      )
    },
    [refresh],
  )

  const retry = useCallback(() => {
    setFatal(null)
    setSession(null)
    setService(null)
    setAttempt((value) => value + 1)
  }, [])

  const title = t('Vault for iCloud on QTS')
  useEffect(() => {
    document.title = title
  }, [title])

  let content: React.ReactNode
  if (fatal) {
    content = <AccessState error={fatal} onRetry={retry} />
  } else if (!session || !service || !loadedVersion) {
    content = (
      <Main>
        <p className="sr-only" role="status">
          {t('Loading…')}
        </p>
        <Skeleton className="h-[140px] rounded-2xl" />
        <Skeleton className="h-[220px] rounded-2xl" />
      </Main>
    )
  } else {
    const state: PageState = { session, service, loadedVersion, refresh, follow }
    let page: React.ReactNode
    // Each job starts its page afresh (a retry, the next step of a plan).
    if (route.name === 'job') page = <JobPage key={route.id} id={route.id} />
    else if (!service.installed) page = <Wizard />
    else if (route.name === 'settings') page = <SettingsPage open={route.open} />
    else if (route.name === 'log') page = <LogPage />
    else page = <StatusPage />
    content = <PageContext.Provider value={state}>{page}</PageContext.Provider>
  }

  return (
    <div className="flex min-h-dvh flex-col">
      <Header
        version={session?.manager.version ?? null}
        user={session?.user ?? null}
        place={
          !fatal && service?.installed && route.name !== 'job'
            ? route.name === 'settings' || route.name === 'log'
              ? route.name
              : 'status'
            : null
        }
      />
      {content}
      <Toaster label={t('Notifications')} />
    </div>
  )
}
