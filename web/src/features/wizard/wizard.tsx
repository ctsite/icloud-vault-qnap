import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { FolderBrowser } from './folder-browser'

import { ApiError } from '@/api/client'
import { endpoints } from '@/api/endpoints'
import type { Config, Msg } from '@/api/types'
import { navigate } from '@/app/route'
import { usePage } from '@/app/state'
import { DownloadIcon, KeyIcon, PackageIcon } from '@/components/icons/icons'
import { Main } from '@/components/shell/header'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { MsgText } from '@/components/ui/msg-text'
import { StepBar } from '@/components/ui/stepper'
import {
  useFolderNotes,
  useNasUsers,
  usePortCheck,
  userLabel,
  type FieldNote,
} from '@/features/config/checks'
import { FolderFields, PortField, UserField, type BrowseTarget } from '@/features/config/fields'
import { configFolderProblems, normalizeFolder } from '@/lib/folders'
import { formatBytes } from '@/lib/format'
import { parsePort, serviceUrl } from '@/lib/port'
import { cn } from '@/lib/utils'

type Step = 0 | 1 | 2

function normalized(config: Config): Config {
  return {
    ...config,
    folders: {
      data: normalizeFolder(config.folders.data),
      cache: normalizeFolder(config.folders.cache),
      photos: config.folders.photos.map((folder) => ({
        ...folder,
        host: normalizeFolder(folder.host),
      })),
    },
  }
}

/** The first install: folders, then port and run-as user, then a summary and "Create and start". */
export function Wizard() {
  const { t } = useTranslation()
  const { service, refresh } = usePage()
  const start = service.previous ?? service.defaults
  const [config, setConfig] = useState<Config | null>(start ?? null)
  const [portText, setPortText] = useState(String(start?.port ?? ''))
  const [step, setStep] = useState<Step>(0)
  const [browsing, setBrowsing] = useState<BrowseTarget | null>(null)
  const [touched, setTouched] = useState<Set<string>>(new Set())
  const [submitted, setSubmitted] = useState(false)
  const [serverFields, setServerFields] = useState<Record<string, Msg>>({})
  const [submitError, setSubmitError] = useState<ApiError | null>(null)
  const [creating, setCreating] = useState(false)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const browseReturn = useRef<HTMLElement | null>(null)
  const firstRender = useRef(true)
  const users = useNasUsers()
  const notes = useFolderNotes(config)
  const portState = usePortCheck(portText)

  // Each step starts at its heading, for keyboards and screen readers.
  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false
      return
    }
    headingRef.current?.focus()
  }, [step])

  const problems = useMemo(() => (config ? configFolderProblems(config) : {}), [config])

  if (!config) return null

  const folderNotes: Record<string, FieldNote> = {}
  for (const [field, note] of Object.entries(notes)) folderNotes[field] = note
  for (const [field, problem] of Object.entries(problems)) {
    if (submitted || touched.has(field)) folderNotes[field] = { level: 'error', msg: problem }
  }
  for (const [field, problem] of Object.entries(serverFields)) {
    if (field.startsWith('folders')) folderNotes[field] = { level: 'error', msg: problem }
  }

  const update = (next: Config) => {
    setConfig(next)
    setServerFields({})
  }

  const openBrowser = (target: BrowseTarget) => {
    browseReturn.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null
    setBrowsing(target)
  }
  const closeBrowser = () => {
    setBrowsing(null)
    // Back to the button that opened it (or the field it filled).
    window.requestAnimationFrame(() => browseReturn.current?.focus())
  }
  const choose = (path: string) => {
    if (browsing === null) return
    if (browsing === 'data') update({ ...config, folders: { ...config.folders, data: path } })
    else if (browsing === 'cache')
      update({ ...config, folders: { ...config.folders, cache: path } })
    else {
      update({
        ...config,
        folders: {
          ...config.folders,
          photos: config.folders.photos.map((folder, index) =>
            index === browsing ? { ...folder, host: path } : folder,
          ),
        },
      })
    }
    setTouched((previous) => new Set(previous).add(fieldOf(browsing)))
    closeBrowser()
  }

  const focusFirstInvalid = () => {
    window.requestAnimationFrame(() => {
      document.querySelector<HTMLElement>('#main [aria-invalid="true"]')?.focus()
    })
  }

  const next = async () => {
    setSubmitted(true)
    if (step === 0) {
      if (Object.keys(problems).length > 0) {
        focusFirstInvalid()
        return
      }
      // The manager's word on these folders, now (the notes on screen may lag a keystroke).
      try {
        const checked = await endpoints.checkFolders(config)
        const refused = Object.entries(checked.fields).filter(([, note]) => note.level === 'error')
        if (refused.length > 0) {
          setServerFields(Object.fromEntries(refused.map(([field, note]) => [field, note.msg])))
          focusFirstInvalid()
          return
        }
      } catch (error) {
        // Without an answer the manager still checks them when the container is created.
        if (!(error instanceof ApiError)) throw error
      }
      setConfig(normalized(config))
      setBrowsing(null)
      setSubmitted(false)
      setStep(1)
    } else if (step === 1) {
      const port = parsePort(portText)
      const portBad =
        portState.state === 'invalid' ||
        (portState.state === 'done' && !portState.check.available) ||
        port === null
      if (portBad || serverFields.user) {
        focusFirstInvalid()
        return
      }
      setConfig({ ...config, port })
      setSubmitted(false)
      setStep(2)
    }
  }

  const create = async () => {
    setCreating(true)
    setSubmitError(null)
    try {
      const started = await endpoints.install(config)
      navigate({ name: 'job', id: started.jobId })
      await refresh()
    } catch (error) {
      if (!(error instanceof ApiError)) throw error
      if (error.code === 'validation') {
        setServerFields(error.fields)
        const fields = Object.keys(error.fields)
        setStep(fields.some((field) => field.startsWith('folders')) ? 0 : 1)
      } else if (error.code === 'busy' && typeof error.details.jobId === 'string') {
        navigate({ name: 'job', id: error.details.jobId })
      } else {
        setSubmitError(error)
      }
    } finally {
      setCreating(false)
    }
  }

  const steps = [
    { label: t('Folders') },
    { label: t('Port and run-as user') },
    { label: t('Confirm') },
  ]
  const url = serviceUrl(config.port)

  return (
    <Main>
      <div className="flex flex-col gap-1.5">
        <h1 ref={headingRef} tabIndex={-1} className="text-xl">
          {t('Install Vault for iCloud')}
        </h1>
        {step === 0 ? (
          <p className="max-w-[720px] text-sm text-muted-foreground">
            {t(
              "This package creates and manages the Vault for iCloud container on system-docker, QTS's own Docker, which Container Station's list does not show. Albums, iCloud accounts and users are set up on Vault for iCloud's own website.",
            )}
          </p>
        ) : null}
      </div>
      <StepBar
        steps={steps}
        current={step}
        label={t('Install steps')}
        minWidth={150}
        className="max-w-[720px]"
      />

      {step === 0 && service.previous ? (
        <Alert tone="info" className="max-w-[820px]">
          <p>
            {service.previousKind === 'failed'
              ? t(
                  "These are the settings of the install that didn't finish. Change what the error was about, then create the container again.",
                )
              : t(
                  'These are the folders of the container that was removed. A new container continues with the data in them.',
                )}
          </p>
        </Alert>
      ) : null}

      {step === 0 ? (
        <div className="flex flex-wrap items-start gap-5">
          <Card
            as="form"
            noValidate
            aria-label={t('Folders')}
            className="flex min-w-0 flex-[999_1_520px] flex-col"
            onSubmit={(event) => {
              event.preventDefault()
              void next()
            }}
          >
            <div className="px-5 py-[22px] md:px-6">
              <FolderFields
                idPrefix="wizard"
                config={config}
                notes={folderNotes}
                browsing={browsing}
                onConfig={update}
                onBrowse={openBrowser}
                onBlur={(field) => setTouched((previous) => new Set(previous).add(field))}
              />
            </div>
            <WizardFooter>
              <Button
                type="submit"
                variant="primary"
                className="max-md:h-12 max-md:flex-1 max-md:text-[16px]"
              >
                {t('Next')}
              </Button>
            </WizardFooter>
          </Card>
          {browsing !== null ? (
            <FolderBrowser
              title={browseTitle(t, browsing)}
              start={
                browsing === 'data'
                  ? config.folders.data
                  : browsing === 'cache'
                    ? config.folders.cache
                    : (config.folders.photos[browsing]?.host ?? '')
              }
              onChoose={choose}
              onClose={closeBrowser}
            />
          ) : null}
        </div>
      ) : null}

      {step === 1 ? (
        <Card
          as="form"
          noValidate
          aria-label={t('Port and run-as user')}
          className="flex max-w-[820px] flex-col"
          onSubmit={(event) => {
            event.preventDefault()
            void next()
          }}
        >
          <div className="flex flex-col gap-[22px] px-5 py-[22px] md:px-6">
            <PortField
              id="wizard-port"
              label={t('Port on the NAS')}
              value={portText}
              state={portState}
              submitError={serverFields.port ?? null}
              hint={t(
                'The website will be at {url}. Vault for iCloud listens on the same port inside the container.',
                {
                  url: serviceUrl(parsePort(portText) ?? config.port),
                },
              )}
              onChange={(value) => {
                setPortText(value)
                setServerFields({})
              }}
            />
            <UserField
              id="wizard-user"
              users={users}
              value={config.user}
              submitError={serverFields.user ?? null}
              hint={t('Backed-up photo files will belong to this NAS user.')}
              onChange={(user) => update({ ...config, user })}
            />
          </div>
          <WizardFooter>
            <Button variant="ghost" onClick={() => setStep(0)}>
              {t('Back')}
            </Button>
            <Button
              type="submit"
              variant="primary"
              className="max-md:h-12 max-md:flex-1 max-md:text-[16px]"
            >
              {t('Next')}
            </Button>
          </WizardFooter>
        </Card>
      ) : null}

      {step === 2 ? (
        <>
          <Card
            as="section"
            aria-labelledby="summary-title"
            className="flex max-w-[820px] flex-col"
          >
            <div className="px-5 pt-5 pb-2 md:px-6">
              <h2 id="summary-title" className="text-lg">
                {t('Confirm, then create the container')}
              </h2>
            </div>
            <dl className="flex flex-col">
              <SummaryRow
                term={t('Service version')}
                value={
                  <span className="font-semibold">
                    {t('Vault for iCloud {version}', { version: service.image?.version ?? '' })}
                  </span>
                }
                sub={t("This package's default version, from {source}", {
                  source: 'ghcr.io/ctsite/icloud-vault',
                })}
              />
              <SummaryRow
                term={t('Data')}
                value={<span className="mono">{`${config.folders.data} → /data`}</span>}
                change={t('Change the data folder')}
                onChange={() => setStep(0)}
              />
              <SummaryRow
                term={t('Cache')}
                value={<span className="mono">{`${config.folders.cache} → /cache`}</span>}
                change={t('Change the cache folder')}
                onChange={() => setStep(0)}
              />
              <SummaryRow
                term={t('Photo folders')}
                value={
                  <span className="flex flex-col">
                    {config.folders.photos.map((folder) => (
                      <span
                        key={folder.container}
                        className="mono"
                      >{`${folder.host} → ${folder.container}`}</span>
                    ))}
                  </span>
                }
                change={t('Change the photo folders')}
                onChange={() => setStep(0)}
              />
              <SummaryRow
                term={t('Port')}
                value={
                  <span className="tabular-nums">
                    {t('NAS {port} → container {port}', { port: config.port })}
                  </span>
                }
                sub={t('The website will be at {url}', { url })}
                change={t('Change the port')}
                onChange={() => setStep(1)}
              />
              <SummaryRow
                term={t('Run as')}
                value={userLabel(t, config.user)}
                sub={t('Backed-up photo files will belong to this NAS user')}
                change={t('Change the run-as user')}
                onChange={() => setStep(1)}
              />
            </dl>
          </Card>
          <ul className="flex max-w-[820px] flex-col gap-2.5 text-sm">
            <li className="flex gap-2.5">
              <DownloadIcon size={18} className="mt-0.5 text-muted-foreground" />
              <span>
                {t(
                  "Creating downloads the image from GitHub's package registry, about {size}; the NAS needs internet access.",
                  {
                    size: formatBytes(service.image?.sizeBytes ?? 0),
                  },
                )}
              </span>
            </li>
            <li className="flex gap-2.5">
              <KeyIcon size={18} className="mt-0.5 text-muted-foreground" />
              <span>
                {t(
                  'When it is done, this page shows the first-run setup code, to create the first administrator on the Vault for iCloud welcome page.',
                )}
              </span>
            </li>
            <li className="flex gap-2.5">
              <PackageIcon size={18} className="mt-0.5 text-muted-foreground" />
              <span>
                {t('Removing the container or this package later never deletes these folders.')}
              </span>
            </li>
          </ul>
          {submitError ? (
            <p role="alert" className="max-w-[820px] text-sm text-st-err">
              <MsgText msg={submitError.msg} />
            </p>
          ) : null}
          <div className="flex max-w-[820px] justify-end gap-2.5 max-md:sticky max-md:bottom-0 max-md:-mx-4 max-md:border-t max-md:border-border max-md:bg-background max-md:px-4 max-md:py-3">
            <Button variant="ghost" onClick={() => setStep(1)}>
              {t('Back')}
            </Button>
            <Button
              variant="primary"
              size="lg"
              disabled={creating}
              onClick={() => void create()}
              className="max-md:flex-1"
            >
              {t('Create and start')}
            </Button>
          </div>
        </>
      ) : null}
    </Main>
  )
}

function fieldOf(target: BrowseTarget): string {
  return target === 'data'
    ? 'folders.data'
    : target === 'cache'
      ? 'folders.cache'
      : `folders.photos.${target}.host`
}

function browseTitle(t: ReturnType<typeof useTranslation>['t'], target: BrowseTarget): string {
  if (target === 'data') return t('Choose the data folder')
  if (target === 'cache') return t('Choose the cache folder')
  return t('Choose a photo folder')
}

function WizardFooter({ children }: { children: React.ReactNode }) {
  return (
    <div
      className={cn(
        'flex justify-end gap-2.5 border-t border-border px-5 py-3.5 md:px-6',
        // Phones: the step's main button stays at the bottom, within reach of a thumb.
        'max-md:sticky max-md:bottom-0 max-md:rounded-b-2xl max-md:bg-card',
      )}
    >
      {children}
    </div>
  )
}

function SummaryRow({
  term,
  value,
  sub,
  change,
  onChange,
}: {
  term: string
  value: React.ReactNode
  sub?: string
  change?: string
  onChange?: () => void
}) {
  const { t } = useTranslation()
  return (
    <div className="grid grid-cols-1 gap-x-4 gap-y-1 border-t border-border px-5 py-3.5 md:grid-cols-[minmax(110px,160px)_minmax(0,1fr)] md:px-6">
      <dt className="text-sm text-muted-foreground">{term}</dt>
      <dd className="flex min-w-0 items-baseline gap-4">
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="text-sm break-all">{value}</span>
          {sub ? <span className="text-cap text-muted-foreground">{sub}</span> : null}
        </span>
        {change && onChange ? (
          <button
            type="button"
            aria-label={change}
            onClick={onChange}
            className="flex-none text-sm text-primary underline underline-offset-[3px] max-md:min-h-11 max-md:min-w-11"
          >
            {t('Change')}
          </button>
        ) : null}
      </dd>
    </div>
  )
}
