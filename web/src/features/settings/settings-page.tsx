import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ApiError, fetchFile } from '@/api/client'
import { endpoints } from '@/api/endpoints'
import type { Config, LogLine, Msg } from '@/api/types'
import { navigate } from '@/app/route'
import { usePage } from '@/app/state'
import {
  ChevronRightIcon,
  DownloadIcon,
  PauseIcon,
  PlayIcon,
  RetryIcon,
  SyncIcon,
} from '@/components/icons/icons'
import { Main } from '@/components/shell/header'
import { LogView } from '@/components/shell/log-view'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { ConfirmDialog } from '@/components/ui/dialog'
import { MsgText } from '@/components/ui/msg-text'
import { SegmentedControl } from '@/components/ui/segmented'
import { toast } from '@/components/ui/toast'
import { useFolderNotes, useNasUsers, usePortCheck, type FieldNote } from '@/features/config/checks'
import { FolderFields, PortField, UserField, type BrowseTarget } from '@/features/config/fields'
import { FolderBrowser } from '@/features/wizard/folder-browser'
import { busyLabel } from '@/i18n/labels'
import { configFolderProblems, normalizeFolder } from '@/lib/folders'
import { downloadText } from '@/lib/clipboard'
import { useDocumentVisible } from '@/lib/hooks'
import { parsePort, serviceUrl } from '@/lib/port'

/** Settings (applied by recreating the container), the log, and stop, start, restart, remove. */
export function SettingsPage() {
  const { t } = useTranslation()
  return (
    <Main>
      <nav
        aria-label={t('Location')}
        className="flex items-center gap-1.5 text-sm text-muted-foreground"
      >
        <a href="#/" className="text-primary underline underline-offset-[3px]">
          {t('Status')}
        </a>
        <ChevronRightIcon size={16} />
        <span aria-current="page">{t('Settings')}</span>
      </nav>
      <SettingsForm />
      <LogsCard />
      <ContainerCard />
    </Main>
  )
}

function changedFields(saved: Config, draft: Config): ('folders' | 'port' | 'user')[] {
  const out: ('folders' | 'port' | 'user')[] = []
  const folders = (config: Config) =>
    JSON.stringify({
      data: normalizeFolder(config.folders.data),
      cache: normalizeFolder(config.folders.cache),
      photos: config.folders.photos.map((folder) => ({
        ...folder,
        host: normalizeFolder(folder.host),
      })),
    })
  if (folders(saved) !== folders(draft)) out.push('folders')
  if (saved.port !== draft.port) out.push('port')
  if (saved.user.name !== draft.user.name) out.push('user')
  return out
}

function SettingsForm() {
  const { service } = usePage()
  // The form starts again from what the container uses whenever that changes.
  return service.config ? (
    <SettingsFormFor key={JSON.stringify(service.config)} saved={service.config} />
  ) : null
}

function SettingsFormFor({ saved }: { saved: Config }) {
  const { t } = useTranslation()
  const { service, refresh } = usePage()
  const [draft, setDraft] = useState<Config>(saved)
  const [portText, setPortText] = useState(String(saved.port))
  const [browsing, setBrowsing] = useState<BrowseTarget | null>(null)
  const [serverFields, setServerFields] = useState<Record<string, Msg>>({})
  const [error, setError] = useState<ApiError | null>(null)
  const [applying, setApplying] = useState(false)
  const users = useNasUsers()
  const notes = useFolderNotes(draft)
  const portState = usePortCheck(portText)
  const problems = useMemo(() => configFolderProblems(draft), [draft])

  const port = parsePort(portText)
  const effective: Config = { ...draft, port: port ?? saved.port }
  const changes = changedFields(saved, effective)
  const portChanged = port !== null && port !== saved.port

  const folderNotes: Record<string, FieldNote> = {}
  for (const [field, note] of Object.entries(notes))
    if (note.level !== 'info') folderNotes[field] = note
  for (const [field, problem] of Object.entries(problems))
    folderNotes[field] = { level: 'error', msg: problem }
  for (const [field, problem] of Object.entries(serverFields)) {
    if (field.startsWith('folders')) folderNotes[field] = { level: 'error', msg: problem }
  }
  const invalid =
    Object.keys(problems).length > 0 ||
    portState.state === 'invalid' ||
    (portState.state === 'done' && !portState.check.available) ||
    port === null

  const discard = () => {
    setDraft(saved)
    setPortText(String(saved.port))
    setServerFields({})
    setError(null)
    setBrowsing(null)
  }

  const apply = async () => {
    setApplying(true)
    setError(null)
    try {
      const started = await endpoints.apply(effective)
      navigate({ name: 'job', id: started.jobId })
      await refresh()
    } catch (caught) {
      if (!(caught instanceof ApiError)) throw caught
      if (caught.code === 'validation') setServerFields(caught.fields)
      else if (caught.code === 'busy' && typeof caught.details.jobId === 'string') {
        navigate({ name: 'job', id: caught.details.jobId })
      } else setError(caught)
    } finally {
      setApplying(false)
    }
  }

  const choose = (path: string) => {
    if (browsing === 'data') setDraft({ ...draft, folders: { ...draft.folders, data: path } })
    else if (browsing === 'cache')
      setDraft({ ...draft, folders: { ...draft.folders, cache: path } })
    else if (browsing !== null) {
      setDraft({
        ...draft,
        folders: {
          ...draft.folders,
          photos: draft.folders.photos.map((folder, index) =>
            index === browsing ? { ...folder, host: path } : folder,
          ),
        },
      })
    }
    setBrowsing(null)
  }

  return (
    <div className="flex flex-wrap items-start gap-5">
      <Card
        as="section"
        aria-labelledby="settings-title"
        className="flex min-w-0 flex-[999_1_520px] flex-col"
      >
        <div className="px-5 pt-5 pb-1 md:px-6">
          <h1 id="settings-title" className="text-lg">
            {t('Settings')}
          </h1>
        </div>
        <div className="flex flex-col gap-5 px-5 pt-4 pb-[22px] md:px-6">
          <FolderFields
            idPrefix="settings"
            layout="grid"
            config={draft}
            notes={folderNotes}
            browsing={browsing}
            onConfig={(next) => {
              setDraft(next)
              setServerFields({})
            }}
            onBrowse={setBrowsing}
          />
          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(300px,100%),1fr))] gap-[18px]">
            <PortField
              id="settings-port"
              label={t('Port on the NAS')}
              value={portText}
              state={portChanged ? portState : { state: 'idle' }}
              submitError={serverFields.port ?? null}
              badge={portChanged ? <Badge className="h-5">{t('Changed')}</Badge> : null}
              hint={
                portChanged
                  ? t(
                      'It was {port}. The port setting on the Vault for iCloud website changes with it.',
                      { port: saved.port },
                    )
                  : t('The website is at {url}.', { url: serviceUrl(saved.port) })
              }
              onChange={(value) => {
                setPortText(value)
                setServerFields({})
              }}
            />
            <UserField
              id="settings-user"
              users={users}
              value={draft.user}
              submitError={serverFields.user ?? null}
              hint={t('Backed-up photo files belong to this NAS user.')}
              onChange={(user) => setDraft({ ...draft, user })}
            />
          </div>
          {changes.length > 0 ? (
            <div
              role="region"
              aria-labelledby="apply-title"
              aria-describedby="apply-text"
              className="flex flex-wrap items-center gap-x-5 gap-y-3.5 rounded-xl bg-st-warn-bg px-[18px] py-4"
            >
              <SyncIcon className="text-st-warn" />
              <div className="min-w-0 flex-[1_1_380px]">
                <p id="apply-title" className="font-semibold">
                  {t('Apply {count} changes?', {
                    count: changes.length,
                    defaultValue_one: 'Apply {count} change?',
                  })}
                </p>
                <p id="apply-text" className="text-sm">
                  {portChanged
                    ? t(
                        'The container is created again with the new settings; the service stops for about 30 seconds, and the address becomes {url}. The data in the folders is not touched; if the new container does not start properly, the previous settings come back.',
                        {
                          url: serviceUrl(port),
                        },
                      )
                    : t(
                        'The container is created again with the new settings; the service stops for about 30 seconds. The data in the folders is not touched; if the new container does not start properly, the previous settings come back.',
                      )}
                </p>
                {error ? (
                  <p role="alert" className="mt-1 text-cap text-st-err">
                    <MsgText msg={error.msg} />
                  </p>
                ) : null}
              </div>
              <div className="flex flex-wrap gap-2">
                <Button variant="ghost" onClick={discard}>
                  {t('Discard changes')}
                </Button>
                <Button
                  variant="primary"
                  disabled={applying || invalid || !!service.job}
                  onClick={() => void apply()}
                >
                  {t('Recreate and apply')}
                </Button>
              </div>
            </div>
          ) : null}
        </div>
      </Card>
      {browsing !== null ? (
        <FolderBrowser
          title={
            browsing === 'data'
              ? t('Choose the data folder')
              : browsing === 'cache'
                ? t('Choose the cache folder')
                : t('Choose a photo folder')
          }
          start={
            browsing === 'data'
              ? draft.folders.data
              : browsing === 'cache'
                ? draft.folders.cache
                : (draft.folders.photos[browsing]?.host ?? '')
          }
          onChoose={choose}
          onClose={() => setBrowsing(null)}
        />
      ) : null}
    </div>
  )
}

function LogsCard() {
  const { t } = useTranslation()
  const [errorsOnly, setErrorsOnly] = useState<'all' | 'errors'>('all')
  const [loaded, setLoaded] = useState<{
    filter: 'all' | 'errors'
    lines: LogLine[]
    truncated: boolean
  } | null>(null)
  const visible = useDocumentVisible()
  useEffect(() => {
    if (!visible) return
    const controller = new AbortController()
    const load = () =>
      endpoints.logs(200, errorsOnly === 'errors', controller.signal).then(
        (logs) => setLoaded({ filter: errorsOnly, lines: logs.lines, truncated: logs.truncated }),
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
  }, [errorsOnly, visible])
  const [downloading, setDownloading] = useState(false)
  const [downloadError, setDownloadError] = useState<ApiError | null>(null)
  // Lines of the other choice are not shown while this one loads.
  const lines = loaded?.filter === errorsOnly ? loaded.lines : null
  const truncated = loaded?.filter === errorsOnly && loaded.truncated
  return (
    <Card
      as="section"
      aria-labelledby="logs-title"
      className="flex flex-col gap-3 px-5 py-[18px] md:px-6"
    >
      <div className="flex flex-wrap items-center gap-2.5">
        <h2 id="logs-title" className="flex-[1_1_auto] text-lg">
          {t('Log')}
        </h2>
        <SegmentedControl
          aria-label={t('Which lines')}
          value={errorsOnly}
          onValueChange={setErrorsOnly}
          options={[
            { value: 'all', label: t('Last 200 lines') },
            { value: 'errors', label: t('Errors only') },
          ]}
        />
        <Button
          variant="secondary"
          size="sm"
          disabled={downloading}
          onClick={() => {
            setDownloading(true)
            setDownloadError(null)
            fetchFile('/service/logs/download')
              .then(({ name, text }) => downloadText(name, text))
              .catch((error: unknown) => {
                if (!(error instanceof ApiError)) throw error
                setDownloadError(error)
              })
              .finally(() => setDownloading(false))
          }}
        >
          <DownloadIcon size={16} />
          {t('Download log')}
        </Button>
      </div>
      <LogView
        label={t('Container log')}
        scroll
        lines={(lines ?? []).map((line) => ({
          time: line.time,
          text: line.text,
          level: line.level,
        }))}
        empty={
          lines === null
            ? t('Loading…')
            : errorsOnly === 'errors'
              ? t('No errors or warnings in the last lines')
              : undefined
        }
      />
      {downloadError ? (
        <p role="alert" className="text-cap text-st-err">
          <MsgText msg={downloadError.msg} />
        </p>
      ) : null}
      {truncated ? (
        <p className="text-cap text-muted-foreground">
          {t('Older lines are in the downloaded log.')}
        </p>
      ) : null}
    </Card>
  )
}

function ContainerCard() {
  const { t } = useTranslation()
  const { service, refresh } = usePage()
  const container = service.container
  const [confirm, setConfirm] = useState<'stop' | 'remove' | null>(null)
  const [pending, setPending] = useState<'start' | 'stop' | 'restart' | 'remove' | null>(null)
  const [error, setError] = useState<ApiError | null>(null)
  if (!container) return null
  const stopped = container.status === 'stopped' || container.status === 'exited'
  const job = service.job
  const busy = job ? busyLabel(t, job.kind) : null

  const run = async (kind: 'start' | 'stop' | 'restart' | 'remove') => {
    setPending(kind)
    setError(null)
    try {
      const call = {
        start: endpoints.start,
        stop: endpoints.stop,
        restart: endpoints.restart,
        remove: endpoints.remove,
      }[kind]
      await call()
      await refresh()
      if (kind === 'stop') toast({ title: t('Stopping Vault for iCloud') })
      if (kind === 'restart') toast({ title: t('Restarting Vault for iCloud') })
    } catch (caught) {
      if (!(caught instanceof ApiError)) throw caught
      setError(caught)
    } finally {
      setPending(null)
      setConfirm(null)
    }
  }

  const disabled = pending !== null || !!job
  return (
    <Card as="section" aria-labelledby="container-title" className="flex flex-col">
      <div className="px-5 pt-[18px] pb-1.5 md:px-6">
        <h2 id="container-title" className="text-lg">
          {t('Container')}
        </h2>
        <p className="text-cap text-muted-foreground">
          {t(
            '{name} on system-docker, the Docker of QTS itself; Container Station does not list it.',
            { name: container.name },
          )}
        </p>
      </div>
      {busy ? (
        <p role="status" className="px-5 pt-1 text-sm text-st-sync md:px-6">
          {busy}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="px-5 pt-1 text-cap text-st-err md:px-6">
          <MsgText msg={error.msg} />
        </p>
      ) : null}
      <ul className="flex flex-col">
        {stopped ? (
          <ContainerAction
            title={t('Start')}
            text={t('The website and syncs start again.')}
            action={
              <Button disabled={disabled} onClick={() => void run('start')}>
                <PlayIcon size={16} />
                {t('Start')}
              </Button>
            }
          />
        ) : (
          <ContainerAction
            title={t('Stop')}
            text={t('The website and syncs stop until you press “Start”.')}
            action={
              <Button disabled={disabled} onClick={() => setConfirm('stop')}>
                <PauseIcon size={16} />
                {t('Stop')}
              </Button>
            }
          />
        )}
        <ContainerAction
          title={t('Restart')}
          text={t(
            'The service stops for about 20 seconds; syncs that were running carry on after the start.',
          )}
          action={
            <Button disabled={disabled} onClick={() => void run('restart')}>
              <RetryIcon size={16} />
              {t('Restart')}
            </Button>
          }
        />
        <ContainerAction
          danger
          title={t('Remove the container')}
          text={t(
            'The files in the data, cache and photo folders stay; create the container again with the same folders to carry on.',
          )}
          action={
            <Button
              variant="danger-ghost"
              className="border-st-err-dot"
              disabled={disabled}
              onClick={() => setConfirm('remove')}
            >
              {t('Remove the container')}
            </Button>
          }
        />
      </ul>
      <ConfirmDialog
        open={confirm === 'stop'}
        onOpenChange={(open) => !open && setConfirm(null)}
        title={t('Stop Vault for iCloud?')}
        description={t(
          'The website and syncs stop until you press “Start”. Nobody can see their photos meanwhile.',
        )}
        confirmLabel={t('Stop')}
        tone="primary"
        pending={pending === 'stop'}
        onConfirm={() => void run('stop')}
      />
      <ConfirmDialog
        open={confirm === 'remove'}
        onOpenChange={(open) => !open && setConfirm(null)}
        title={t('Remove the container?')}
        description={t(
          'The container is stopped and removed. The data, cache and photo folders stay as they are; installing again with the same folders carries on where it left off.',
        )}
        confirmLabel={t('Remove the container')}
        pending={pending === 'remove'}
        onConfirm={() => void run('remove')}
      />
    </Card>
  )
}

function ContainerAction({
  title,
  text,
  action,
  danger = false,
}: {
  title: string
  text: string
  action: React.ReactNode
  danger?: boolean
}) {
  return (
    <li className="flex flex-wrap items-center gap-x-5 gap-y-2.5 border-border px-5 py-3.5 not-first:border-t md:px-6">
      <div className="min-w-0 flex-[1_1_360px]">
        <p className={danger ? 'text-sm font-semibold text-st-err' : 'text-sm font-semibold'}>
          {title}
        </p>
        <p className="text-cap text-muted-foreground">{text}</p>
      </div>
      {action}
    </li>
  )
}
