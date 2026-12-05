import type { TFunction } from 'i18next'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { FolderBrowser } from './folder-browser'
import { useImageCheck } from './image-check'
import { InstallSteps } from './install-steps'

import { ApiError } from '@/api/client'
import { endpoints } from '@/api/endpoints'
import type { Config, ImageFallback, ImageInfo, Msg, Network } from '@/api/types'
import { navigate } from '@/app/route'
import { usePage } from '@/app/state'
import {
  AlertCircleIcon,
  DownloadIcon,
  KeyIcon,
  LockIcon,
  ShieldIcon,
} from '@/components/icons/icons'
import { BottomBar, Main } from '@/components/shell/header'
import { Alert } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { MsgText } from '@/components/ui/msg-text'
import {
  useFolderNotes,
  useNasUsers,
  useNetworks,
  userLabel,
  type FieldNote,
} from '@/features/config/checks'
import { browseTitle, pathOf, withPath, type BrowseTarget } from '@/features/folders/browse'
import {
  FoldersStayCard,
  MoreFoldersCard,
  OwnedFoldersCard,
  PlacesCard,
} from '@/features/folders/folders'
import { AddressPlate } from '@/features/network/address'
import {
  draftOf,
  installDefaults,
  networkOf,
  useNetworkChecks,
  type NetworkDraft,
} from '@/features/network/draft'
import { DomainField, DomainMore } from '@/features/network/domain'
import { useDomainCheck } from '@/features/network/domain-check'
import { NetworkChoice } from '@/features/network/network-fields'
import { configFolderProblems, normalizeFolder } from '@/lib/folders'
import { formatBytes } from '@/lib/format'
import {
  addressFormProblem,
  addressText,
  domainProblem,
  interfaceOf,
  namedAddress,
  normalizeDomain,
  sharedPorts,
  websiteAddress,
} from '@/lib/network'

type Step = 0 | 1 | 2

/** The network before the manager has said anything (never shown: the wizard waits for the defaults). */
const fallbackNetwork: Network = {
  mode: 'nas',
  iface: '',
  ip: '',
  mac: '',
  httpPort: sharedPorts.http,
  httpsPort: sharedPorts.https,
  nasHttpPort: sharedPorts.http,
  nasHttpsPort: sharedPorts.https,
  domain: '',
}

function normalized(config: Config): Config {
  return {
    ...config,
    folders: {
      ...config.folders,
      data: normalizeFolder(config.folders.data),
      cache: normalizeFolder(config.folders.cache),
      photos: config.folders.photos.map((folder) => ({
        ...folder,
        host: normalizeFolder(folder.host),
      })),
      certificates: config.folders.certificates.trim()
        ? normalizeFolder(config.folders.certificates)
        : '',
      extra: config.folders.extra.map((folder) => ({
        ...folder,
        host: normalizeFolder(folder.host),
        container: normalizeFolder(folder.container),
      })),
    },
  }
}

/** The manager's field errors of one part of the config. */
function fieldsOf(fields: Record<string, Msg>, prefix: string): Record<string, Msg> {
  return Object.fromEntries(Object.entries(fields).filter(([field]) => field.startsWith(prefix)))
}

/** The first install: folders (and the run-as user), the network, then a summary and "Install and start". */
export function Wizard() {
  const { t } = useTranslation()
  const { service, refresh } = usePage()
  const start = service.previous ?? service.defaults
  const [config, setConfig] = useState<Config | null>(start ?? null)
  const [typedDraft, setDraft] = useState<NetworkDraft>(draftOf(start?.network ?? fallbackNetwork))
  const [step, setStep] = useState<Step>(0)
  const [browsing, setBrowsing] = useState<BrowseTarget | null>(null)
  const [submitted, setSubmitted] = useState(false)
  const [serverFields, setServerFields] = useState<Record<string, Msg>>({})
  const [submitError, setSubmitError] = useState<ApiError | null>(null)
  const [creating, setCreating] = useState(false)
  /** Next was pressed while a check was still running: go on when it answers. */
  const [waiting, setWaiting] = useState(false)
  /** "Have a domain of your own?" is open: its name is used (closed, none is). */
  const [domainOpen, setDomainOpen] = useState(!!start?.network.domain)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const browseReturn = useRef<HTMLElement | null>(null)
  const firstRender = useRef(true)
  const users = useNasUsers()
  const networks = useNetworks()
  const notes = useFolderNotes(config)
  // What an install pulls comes from GitHub's answer: ask for it now, so the summary has it.
  const checkingImage = useImageCheck(refresh)
  const image = checkingImage ? null : (service.image ?? null)
  // An own address is on the default network until another one is chosen.
  const fallbackIface = networks?.find((n) => n.default) ?? networks?.[0]
  const draft: NetworkDraft =
    fallbackIface && !networks?.some((n) => n.iface === typedDraft.iface)
      ? { ...typedDraft, iface: fallbackIface.iface }
      : typedDraft
  const checks = useNetworkChecks(draft, null, networks, { servicePorts: true })
  const fixedIp = draft.mode === 'own' && draft.fixed
  // A fixed address not typed in full yet is nothing to compare the name with (an empty one is not DHCP).
  const domainState = useDomainCheck(
    domainOpen ? draft.domain : '',
    { mode: draft.mode, ip: fixedIp ? draft.ip : '' },
    !fixedIp || !addressFormProblem(draft.ip),
  )
  const pageHost = window.location.hostname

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

  const domainBad = domainOpen ? domainProblem(draft.domain) : null
  const network = {
    ...networkOf(draft),
    domain: domainOpen && !domainBad ? normalizeDomain(draft.domain) : '',
  }
  const iface = interfaceOf(networks, draft.iface)
  const address = websiteAddress(network, null, pageHost, iface)
  const url = addressText(namedAddress(address, network.domain))

  // The notes under the folder fields: the rules' errors (once someone has gone on), then the manager's.
  const folderNotes: Record<string, FieldNote> = {}
  const lockedReadOnly = new Set<string>()
  for (const [field, note] of Object.entries(notes)) {
    folderNotes[field] = note
    if (note.readOnly) lockedReadOnly.add(field)
  }
  for (const [field, problem] of Object.entries(problems)) {
    if (submitted || folderNotes[field]?.level === 'error') {
      folderNotes[field] = { level: 'error', msg: problem }
    }
  }
  for (const [field, problem] of Object.entries(fieldsOf(serverFields, 'folders'))) {
    folderNotes[field] = { level: 'error', msg: problem }
  }
  const folderErrors = Object.values(folderNotes).filter((note) => note.level === 'error').length

  const update = (next: Config) => {
    setConfig(next)
    setServerFields({})
  }
  const updateDraft = (next: NetworkDraft) => {
    setDraft(next)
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
    update(withPath(config, browsing, path))
    closeBrowser()
  }

  const focusFirstInvalid = () => {
    window.requestAnimationFrame(() => {
      document.querySelector<HTMLElement>('#main [aria-invalid="true"]')?.focus()
    })
  }

  const serverNetwork = fieldsOf(serverFields, 'network')
  const networkProblems: Record<string, Msg> = {
    ...checks.problems,
    ...(domainBad ? { 'network.domain': domainBad } : {}),
    ...serverNetwork,
  }
  const networkBlocked = Object.keys(networkProblems).length > 0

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
        // Without an answer the manager still checks them at the install.
        if (!(error instanceof ApiError)) throw error
      }
      setConfig(normalized(config))
      setBrowsing(null)
      setSubmitted(false)
      setStep(1)
    } else if (step === 1) {
      if (networkBlocked) {
        focusFirstInvalid()
        return
      }
      if (checks.checking) {
        setWaiting(true)
        return
      }
      setSubmitted(false)
      setStep(2)
    }
  }

  const install = async () => {
    setCreating(true)
    setSubmitError(null)
    try {
      // The version on screen: the manager refuses when its choice has changed since.
      const started = await endpoints.install({ ...normalized(config), network }, image?.reference)
      navigate({ name: 'job', id: started.jobId })
      await refresh()
    } catch (error) {
      if (!(error instanceof ApiError)) throw error
      if (error.code === 'image_changed') {
        await refresh()
        setSubmitError(error)
      } else if (error.code === 'validation') {
        setServerFields(error.fields)
        setSubmitted(true)
        const fields = Object.keys(error.fields)
        setStep(fields.some((field) => field.startsWith('network')) ? 1 : 0)
        if (fields.includes('network.domain')) setDomainOpen(true)
      } else if (error.code === 'busy' && typeof error.details.jobId === 'string') {
        navigate({ name: 'job', id: error.details.jobId })
      } else {
        setSubmitError(error)
      }
    } finally {
      setCreating(false)
    }
  }

  // Next waited for a check: go on (or show what is wrong) once it answers, unless Back left the step.
  if (waiting && (step !== 1 || !checks.checking)) {
    setWaiting(false)
    if (step === 1) {
      setSubmitted(networkBlocked)
      if (!networkBlocked) setStep(2)
    }
  }

  const titles = [
    t('Where things go on the NAS'),
    t("The website's address", { context: 'step' }),
    t('Check, then install'),
  ]
  let blocked: string | null = null
  if (step === 0 && submitted && folderErrors > 0) {
    blocked = t('Fix or remove the {count} folders above to go on', { count: folderErrors })
  }
  if (step === 1 && submitted && networkBlocked) {
    blocked = networkProblems['network.ip']
      ? t('Choose an address no device uses to go on')
      : t('Fix the fields marked in red to go on')
  }
  const plateCaption = t('After the install, the website is here')
  const side = 'flex max-w-full min-w-0 flex-[0_1_420px] flex-col gap-4 max-md:flex-[1_1_100%]'

  return (
    <>
      <Main>
        <div className="flex flex-col gap-1.5">
          <p className="text-cap text-muted-foreground">{t('Install Vault for iCloud')}</p>
          <h1 ref={headingRef} tabIndex={-1} className="text-xl">
            {titles[step]}
          </h1>
        </div>
        <InstallSteps current={step} />

        {step === 0 ? (
          <div className="flex flex-wrap items-start gap-x-8 gap-y-6">
            <div className="flex min-w-0 flex-[1_1_560px] flex-col gap-5">
              {service.previous ? (
                <Alert tone="info">
                  <p>
                    {service.previousKind === 'failed'
                      ? t(
                          "These are the settings of the install that didn't finish. Change what the error was about, then install again.",
                        )
                      : t(
                          'These are the folders of the container that was removed. A new container continues with the data in them.',
                        )}
                  </p>
                </Alert>
              ) : (
                <p className="max-w-[760px] text-sm text-muted-foreground">
                  {t(
                    'Vault for iCloud backs up the photos and files of iCloud to this NAS and serves a photo website. Choose its three kinds of folders first; the suggested places can be used as they are.',
                  )}
                </p>
              )}
              <OwnedFoldersCard
                idPrefix="wizard"
                config={config}
                onConfig={update}
                notes={folderNotes}
                browsing={browsing}
                onBrowse={openBrowser}
                users={users}
                userError={serverFields.user ?? null}
              />
              <section aria-labelledby="more-folders" className="flex flex-col gap-3">
                <h2 id="more-folders" className="flex items-baseline gap-2 px-1 text-md">
                  {t('More folders for it to read')}
                  <span className="text-cap font-normal text-muted-foreground">
                    {t('Optional')}
                  </span>
                </h2>
                <MoreFoldersCard
                  idPrefix="wizard"
                  config={config}
                  onConfig={update}
                  notes={folderNotes}
                  browsing={browsing}
                  onBrowse={openBrowser}
                  readOnlyLocked={lockedReadOnly}
                />
              </section>
            </div>
            <div className={side}>
              {browsing !== null ? (
                <FolderBrowser
                  title={browseTitle(t, browsing)}
                  start={pathOf(config, browsing)}
                  onChoose={choose}
                  onClose={closeBrowser}
                />
              ) : null}
              <FoldersStayCard />
              <PlacesCard config={config} />
            </div>
          </div>
        ) : null}

        {step === 1 ? (
          <div className="flex flex-wrap items-start gap-x-8 gap-y-6">
            <div className="flex min-w-0 flex-[1_1_560px] flex-col gap-5">
              <p className="max-w-[760px] text-sm text-muted-foreground">
                {t(
                  'After the install, your family opens the album at this address. You can change it later in Settings; photos and data stay as they are.',
                )}
              </p>
              <NetworkChoice
                idPrefix="wizard"
                draft={draft}
                onChange={updateDraft}
                networks={networks}
                checks={checks}
                context="install"
                saved={null}
                showErrors={submitted}
                serverFields={serverNetwork}
                onMode={(mode) =>
                  updateDraft(installDefaults(draft, mode, service.defaults?.network ?? network))
                }
              />
              <DomainMore open={domainOpen} onToggle={() => setDomainOpen(!domainOpen)}>
                <DomainField
                  id="wizard-domain"
                  value={draft.domain}
                  onChange={(domain) => updateDraft({ ...draft, domain })}
                  state={domainState}
                  context="install"
                  showErrors={submitted}
                  error={serverNetwork['network.domain'] ?? null}
                  mac={draft.mode === 'own' && !draft.fixed ? draft.mac : null}
                />
              </DomainMore>
            </div>
            <div className={side}>
              <AddressPlate
                caption={plateCaption}
                address={address}
                network={network}
                iface={iface}
                pageHost={pageHost}
                name={network.domain}
              />
            </div>
          </div>
        ) : null}

        {step === 2 ? (
          <div className="flex flex-wrap items-start gap-x-8 gap-y-6">
            <div className="flex min-w-0 flex-[1_1_560px] flex-col gap-5">
              <p className="text-[17px] leading-[26px]">
                {image
                  ? url
                    ? t(
                        'Vault for iCloud {version} will run on this NAS, with its website at {url}; iCloud photos and files are backed up to {folder}, owned by {user}.',
                        {
                          version: image.version,
                          url,
                          folder: config.folders.photos[0]?.host ?? '',
                          user: config.user.name,
                        },
                      )
                    : t(
                        'Vault for iCloud {version} will run on this NAS, at an address the router gives; iCloud photos and files are backed up to {folder}, owned by {user}.',
                        {
                          version: image.version,
                          folder: config.folders.photos[0]?.host ?? '',
                          user: config.user.name,
                        },
                      )
                  : url
                    ? t(
                        'Vault for iCloud will run on this NAS, with its website at {url}; iCloud photos and files are backed up to {folder}, owned by {user}.',
                        {
                          url,
                          folder: config.folders.photos[0]?.host ?? '',
                          user: config.user.name,
                        },
                      )
                    : t(
                        'Vault for iCloud will run on this NAS, at an address the router gives; iCloud photos and files are backed up to {folder}, owned by {user}.',
                        {
                          folder: config.folders.photos[0]?.host ?? '',
                          user: config.user.name,
                        },
                      )}
              </p>
              <Summary
                config={config}
                network={draft}
                domain={network.domain}
                networkName={iface?.name ?? draft.iface}
                subnet={iface?.subnet ?? null}
                image={image}
                onEdit={setStep}
              />
              {submitError ? (
                <p role="alert" className="text-sm text-st-err">
                  <MsgText msg={submitError.msg} />
                </p>
              ) : null}
            </div>
            <div className={side}>
              <AddressPlate
                caption={plateCaption}
                address={address}
                network={network}
                iface={iface}
                pageHost={pageHost}
                name={network.domain}
              />
              <AfterInstall config={config} network={draft} />
            </div>
          </div>
        ) : null}
      </Main>
      <BottomBar label={t('Install steps')}>
        {waiting ? (
          <p className="min-w-0 flex-1 text-sm" role="status">
            {t('Checking…')}
          </p>
        ) : step === 2 && checkingImage ? (
          <p className="min-w-0 flex-1 text-sm" role="status">
            {t('Checking…')}
          </p>
        ) : blocked ? (
          <p className="flex min-w-0 flex-1 items-center gap-2 text-sm font-semibold" role="status">
            <AlertCircleIcon size={18} className="flex-none" />
            {blocked}
          </p>
        ) : (
          <p className="min-w-0 flex-1 text-sm text-[var(--glass-muted-foreground)] max-md:hidden">
            {t('Step {step} of {of}', { step: step + 1, of: 3 })}
          </p>
        )}
        {step > 0 ? (
          <Button
            variant="ghost"
            className="max-md:h-12 max-md:flex-1"
            onClick={() => {
              setSubmitted(false)
              setWaiting(false)
              setStep((step - 1) as Step)
            }}
          >
            {t('Back')}
          </Button>
        ) : null}
        {step < 2 ? (
          <Button
            variant="primary"
            aria-disabled={blocked ? true : undefined}
            className="max-md:h-12 max-md:flex-1"
            onClick={() => void next()}
          >
            {t('Next')}
          </Button>
        ) : (
          <Button
            variant="primary"
            disabled={creating || checkingImage}
            className="max-md:h-12 max-md:flex-1"
            onClick={() => void install()}
          >
            {t('Install and start')}
          </Button>
        )}
      </BottomBar>
    </>
  )
}

function Summary({
  config,
  network,
  domain,
  networkName,
  subnet,
  image,
  onEdit,
}: {
  config: Config
  network: NetworkDraft
  domain: string
  networkName: string
  subnet: string | null
  /** What an install pulls; `null` while GitHub is asked. */
  image: ImageInfo | null
  onEdit: (step: Step) => void
}) {
  const { t } = useTranslation()
  const folderRows: [string, string][] = [
    [t('Data'), config.folders.data],
    [t('Cache'), config.folders.cache],
    ...config.folders.photos.map((folder): [string, string] => [t('Backup'), folder.host]),
  ]
  const ports = { http: network.httpPort, https: network.httpsPort }
  let line: string
  let sub: string
  if (network.mode === 'nas') {
    line = t("Shares the NAS's address")
    sub = t("NAS {a} maps to the website's {b}, NAS {c} maps to HTTPS's {d}", {
      a: network.nasHttpPort ?? '',
      b: network.httpPort,
      c: network.nasHttpsPort ?? '',
      d: network.httpsPort,
    })
  } else {
    line = network.fixed
      ? t('Its own address, fixed at {address}', { address: network.ip.trim() })
      : t('Its own address, from the router (DHCP)')
    sub = subnet
      ? t('On {network}, {subnet}; ports: website {http}, HTTPS {https}, changed on the website', {
          network: networkName,
          subnet,
          ...ports,
        })
      : t('On {network}; ports: website {http}, HTTPS {https}, changed on the website', {
          network: networkName,
          ...ports,
        })
  }
  return (
    <Card className="flex flex-col divide-y divide-border">
      <SummaryRow term={t('Version')}>
        {image ? (
          <>
            <span className="font-semibold">
              {t('Vault for iCloud {version}', { version: image.version })}
            </span>
            {image.reason ? (
              <span className="text-cap text-muted-foreground">
                {fallbackText(t, image.reason, image.version)}
              </span>
            ) : null}
            <span className="text-cap text-muted-foreground">
              {image.sizeBytes > 0
                ? t(
                    "Downloaded from GitHub's package registry at the install, about {size}; the NAS needs internet access.",
                    { size: formatBytes(image.sizeBytes) },
                  )
                : t(
                    "Downloaded from GitHub's package registry at the install; the NAS needs internet access.",
                  )}
            </span>
          </>
        ) : (
          <span className="text-muted-foreground">{t('Checking for the newest version…')}</span>
        )}
      </SummaryRow>
      <SummaryRow term={t('Network')} onEdit={() => onEdit(1)} editLabel={t('Edit the network')}>
        <span>{line}</span>
        <span className="text-cap text-muted-foreground">{sub}</span>
      </SummaryRow>
      {domain ? (
        <SummaryRow
          term={t('Domain name')}
          onEdit={() => onEdit(1)}
          editLabel={t('Edit the domain name')}
        >
          <span className="font-mono text-[13.5px] [overflow-wrap:anywhere]">{domain}</span>
          <span className="text-cap text-muted-foreground">
            {t(
              'This page opens the website with this name; it is pointed in the DNS or the router',
            )}
          </span>
        </SummaryRow>
      ) : null}
      <SummaryRow term={t('Folders')} onEdit={() => onEdit(0)} editLabel={t('Edit the folders')}>
        <dl className="m-0 grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-0.5">
          {folderRows.map(([name, path], index) => (
            <div
              // Rows are positional.
              key={index}
              className="contents"
            >
              <dt className="text-cap leading-[22px] text-muted-foreground">{name}</dt>
              <dd className="m-0 font-mono text-[13.5px] [overflow-wrap:anywhere]">{path}</dd>
            </div>
          ))}
        </dl>
      </SummaryRow>
      {config.folders.certificates ? (
        <SummaryRow
          term={t('HTTPS certificate folder')}
          onEdit={() => onEdit(0)}
          editLabel={t('Edit the HTTPS certificate folder')}
        >
          <span className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-[13.5px] [overflow-wrap:anywhere]">
              {config.folders.certificates}
            </span>
            <Badge>{t('Read-only')}</Badge>
          </span>
          <span className="text-cap text-muted-foreground">
            {t('Inside Vault for iCloud it is /certs; HTTPS is turned on on the website')}
          </span>
        </SummaryRow>
      ) : null}
      {config.folders.extra.length ? (
        <SummaryRow
          term={t('Other folders')}
          onEdit={() => onEdit(0)}
          editLabel={t('Edit the other folders')}
        >
          {config.folders.extra.map((folder, index) => (
            <span
              // Rows are positional.
              key={index}
              className="flex flex-wrap items-center gap-2"
            >
              <span className="font-mono text-[13.5px] [overflow-wrap:anywhere]">
                {folder.host} → {folder.container}
              </span>
              {folder.readOnly ? <Badge>{t('Read-only')}</Badge> : null}
            </span>
          ))}
        </SummaryRow>
      ) : null}
      <SummaryRow term={t('Run as')} onEdit={() => onEdit(0)} editLabel={t('Edit the run-as user')}>
        <span>{userLabel(t, config.user)}</span>
        <span className="text-cap text-muted-foreground">
          {t('Backed-up files belong to this NAS user')}
        </span>
      </SummaryRow>
    </Card>
  )
}

/** Why the install pulls the version built into the package, in one quiet sentence. */
function fallbackText(t: TFunction, reason: ImageFallback, version: string): string {
  switch (reason) {
    case 'unchecked':
      return t(
        "GitHub hasn't answered yet, so the install uses {version}, the version built into this package.",
        { version },
      )
    case 'unreachable':
      return t(
        "GitHub couldn't be reached, so the install uses {version}, the version built into this package.",
        { version },
      )
    case 'rate_limited':
      return t(
        "GitHub's rate limit was reached, so the install uses {version}, the version built into this package.",
        { version },
      )
    case 'none_fits':
      return t(
        'No release on GitHub runs with this package, so the install uses {version}, the version built into it.',
        { version },
      )
  }
}

function SummaryRow({
  term,
  children,
  onEdit,
  editLabel,
}: {
  term: string
  children: React.ReactNode
  onEdit?: () => void
  editLabel?: string
}) {
  const { t } = useTranslation()
  return (
    <div className="flex flex-wrap items-start gap-x-5 gap-y-1.5 px-4 py-4 md:flex-nowrap md:px-5">
      <span className="flex-[0_0_152px] text-sm font-semibold max-md:flex-[1_1_100%]">{term}</span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5 text-sm">{children}</span>
      {onEdit ? (
        <Button variant="ghost" size="sm" aria-label={editLabel} onClick={onEdit}>
          {t('Edit')}
        </Button>
      ) : null}
    </div>
  )
}

/** What happens after "Install and start". */
function AfterInstall({ config, network }: { config: Config; network: NetworkDraft }) {
  const { t } = useTranslation()
  const dhcp = network.mode === 'own' && !network.fixed
  return (
    <Card as="section" aria-labelledby="after-install" className="flex flex-col gap-3 p-5">
      <h2 id="after-install" className="text-md">
        {t('After you press install')}
      </h2>
      <ul className="m-0 flex list-none flex-col gap-2.5 p-0 text-sm">
        <li className="flex items-start gap-2.5">
          <DownloadIcon size={16} className="mt-[3px] flex-none text-muted-foreground" />
          <span>
            {t(
              'Downloads, creates and starts it, about {from} to {to} minutes. You can leave this page; the install goes on.',
              { from: dhcp ? 3 : 2, to: dhcp ? 4 : 3 },
            )}
          </span>
        </li>
        <li className="flex items-start gap-2.5">
          <KeyIcon size={16} className="mt-[3px] flex-none text-muted-foreground" />
          <span>
            {t(
              "When it is done, this page shows the first-run setup code; enter it on the website's welcome page to create the first administrator.",
            )}
          </span>
        </li>
        {config.folders.certificates ? (
          <li className="flex items-start gap-2.5">
            <LockIcon size={16} className="mt-[3px] flex-none text-muted-foreground" />
            <span>
              {t(
                'HTTPS is not on yet: once the administrator exists, turn it on under System › Network and HTTPS on the website and choose the certificate and key files from /certs.',
              )}
            </span>
          </li>
        ) : null}
        <li className="flex items-start gap-2.5">
          <ShieldIcon size={16} className="mt-[3px] flex-none text-muted-foreground" />
          <span>
            {t('Removing the container or this package later never deletes the folders above.')}
          </span>
        </li>
      </ul>
    </Card>
  )
}
