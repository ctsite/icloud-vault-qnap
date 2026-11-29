import { useEffect, useId, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { describeChanges } from './changes'
import { ConfirmApply } from './confirm-apply'

import { ApiError } from '@/api/client'
import { endpoints } from '@/api/endpoints'
import type { Config, Msg, Network } from '@/api/types'
import { navigate } from '@/app/route'
import { usePage } from '@/app/state'
import {
  AlertCircleIcon,
  ExternalLinkIcon,
  InfoCircleIcon,
  PlusIcon,
  UndoIcon,
} from '@/components/icons/icons'
import { BottomBar, Main } from '@/components/shell/header'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { ConfirmDialog } from '@/components/ui/dialog'
import { hintClass } from '@/components/ui/field'
import { MsgText } from '@/components/ui/msg-text'
import { toast } from '@/components/ui/toast'
import {
  useFolderNotes,
  useNasUsers,
  useNetworks,
  userLabel,
  type FieldNote,
} from '@/features/config/checks'
import {
  CertificateNotes,
  ExtraFolderEditor,
  FolderPathField,
  UserField,
} from '@/features/config/fields'
import { browseTitle, pathOf, withPath, type BrowseTarget } from '@/features/folders/browse'
import { AddressPlate, AddressText } from '@/features/network/address'
import { DomainField, DomainShort, NamePlate } from '@/features/network/domain'
import { useDomainCheck } from '@/features/network/domain-check'
import { draftOf, networkOf, useNetworkChecks, type NetworkDraft } from '@/features/network/draft'
import { NetworkChoice, PortMapping } from '@/features/network/network-fields'
import { FolderBrowser } from '@/features/wizard/folder-browser'
import { busyLabel } from '@/i18n/labels'
import {
  configFolderProblems,
  maxExtraFolders,
  maxPhotoFolders,
  nextPhotoMount,
} from '@/lib/folders'
import { joinSentences } from '@/lib/format'
import {
  addressText,
  domainProblem,
  downtime,
  hostnameFor,
  interfaceOf,
  namedAddress,
  normalizeDomain,
  websiteAddress,
  type WebsiteAddress,
} from '@/lib/network'
import { cn } from '@/lib/utils'

/** The rows of the settings that open an editor. */
type RowId = string

/** The settings: one row each, changes kept until "Apply the changes" creates the container again. */
export function SettingsPage({ open: openOnArrival }: { open?: 'network' | 'domain' }) {
  const { service } = usePage()
  const saved = service.config
  if (!saved) return null
  // A container made again (applied elsewhere) starts the form afresh; a domain name saved meanwhile does not.
  const made = { ...saved, network: { ...saved.network, domain: '' } }
  return <SettingsForm key={JSON.stringify(made)} saved={saved} openOnArrival={openOnArrival} />
}

function SettingsForm({
  saved,
  openOnArrival,
}: {
  saved: Config
  openOnArrival?: 'network' | 'domain'
}) {
  const { t } = useTranslation()
  const { service, refresh } = usePage()
  const [config, setConfig] = useState<Config>(saved)
  const [draft, setDraft] = useState<NetworkDraft>(() =>
    openOnArrival === 'network' && saved.network.mode === 'own'
      ? {
          ...draftOf(saved.network),
          fixed: true,
          ip: saved.network.ip !== '' ? saved.network.ip : (service.address?.ip ?? ''),
        }
      : draftOf(saved.network),
  )
  const [open, setOpen] = useState<Set<RowId>>(
    () => new Set(openOnArrival ? [openOnArrival === 'domain' ? 'domain' : 'address'] : []),
  )
  const [browsing, setBrowsing] = useState<BrowseTarget | null>(null)
  const [submitted, setSubmitted] = useState(false)
  const [serverFields, setServerFields] = useState<Record<string, Msg>>({})
  const [confirming, setConfirming] = useState(false)
  const [applying, setApplying] = useState(false)
  const [applyError, setApplyError] = useState<ApiError | null>(null)
  /** Apply was pressed while a check was still running: ask when it answers. */
  const [waiting, setWaiting] = useState(false)
  const users = useNasUsers()
  const networks = useNetworks()
  const notes = useFolderNotes(config)
  const checks = useNetworkChecks(draft, saved.network, networks)
  const problems = useMemo(() => configFolderProblems(config), [config])
  const pageHost = window.location.hostname

  // Back from an alert of the status (the router changed the address, the name points elsewhere): its editor is open and in view.
  useEffect(() => {
    if (!openOnArrival) return
    const row = openOnArrival === 'domain' ? 'row-domain' : 'row-address'
    document.getElementById(row)?.scrollIntoView({ block: 'center' })
  }, [openOnArrival])

  const network = networkOf(draft)
  const next: Config = { ...config, network }
  const changes = describeChanges(t, saved, next)
  const savedAddress = websiteAddress(
    saved.network,
    service.address,
    pageHost,
    service.address?.network ?? null,
  )
  const iface = interfaceOf(networks, draft.iface)
  const nextAddress = websiteAddress(
    network,
    sameAddress(saved.network, network) ? service.address : null,
    pageHost,
    iface,
  )

  const toggle = (row: RowId, on?: boolean) =>
    setOpen((current) => {
      const updated = new Set(current)
      if (on ?? !updated.has(row)) updated.add(row)
      else updated.delete(row)
      return updated
    })
  const update = (value: Config) => {
    setConfig(value)
    setServerFields({})
  }
  const updateDraft = (value: NetworkDraft) => {
    setDraft(value)
    setServerFields({})
  }

  // The notes under the folders: errors of the rules, then what the manager found.
  const folderNotes: Record<string, FieldNote> = {}
  const lockedReadOnly = new Set<string>()
  for (const [field, note] of Object.entries(notes)) {
    folderNotes[field] = note
    if (note.readOnly) lockedReadOnly.add(field)
  }
  for (const [field, problem] of Object.entries(problems))
    folderNotes[field] = { level: 'error', msg: problem }
  for (const [field, problem] of Object.entries(serverFields)) {
    if (field.startsWith('folders')) folderNotes[field] = { level: 'error', msg: problem }
  }
  const serverNetwork = Object.fromEntries(
    Object.entries(serverFields).filter(([field]) => field.startsWith('network')),
  )
  const blocking =
    Object.keys(problems).length +
    Object.keys(checks.problems).length +
    Object.keys(serverFields).length

  const setMode = (mode: Network['mode']) => {
    if (mode === draft.mode) return
    if (mode === 'own') {
      const first = networks?.find((n) => n.default) ?? networks?.[0]
      updateDraft({
        ...draft,
        mode,
        iface: networks?.some((n) => n.iface === draft.iface)
          ? draft.iface
          : (first?.iface ?? draft.iface),
        nasHttpPort: null,
        nasHttpsPort: null,
      })
      return
    }
    // Back to the NAS's address: Vault for iCloud's ports stay; the NAS's side starts from them, if the NAS can use them.
    if (saved.network.mode === 'nas') {
      updateDraft({
        ...draft,
        mode,
        nasHttpPort: saved.network.nasHttpPort,
        nasHttpsPort: saved.network.nasHttpsPort,
      })
      return
    }
    updateDraft({ ...draft, mode, nasHttpPort: 8484, nasHttpsPort: 8485 })
    endpoints.mapping(draft.httpPort, draft.httpsPort).then(
      (mapping) =>
        setDraft((current) =>
          current.mode === 'nas'
            ? { ...current, nasHttpPort: mapping.nasHttpPort, nasHttpsPort: mapping.nasHttpsPort }
            : current,
        ),
      (error: unknown) => {
        if (!(error instanceof ApiError)) throw error
      },
    )
  }

  const discard = () => {
    setWaiting(false)
    setConfig(saved)
    setDraft(draftOf(saved.network))
    setOpen(new Set())
    setSubmitted(false)
    setServerFields({})
    setApplyError(null)
  }

  const askToApply = () => {
    setSubmitted(true)
    if (blocking > 0) {
      window.requestAnimationFrame(() =>
        document.querySelector<HTMLElement>('#main [aria-invalid="true"]')?.focus(),
      )
      return
    }
    if (checks.checking) {
      setWaiting(true)
      return
    }
    setConfirming(true)
  }
  if (waiting && !checks.checking) {
    setWaiting(false)
    // Still something to apply: the changes may have been cancelled or undone meanwhile.
    if (blocking === 0 && changes.length > 0) setConfirming(true)
  }

  const apply = async () => {
    setApplying(true)
    setApplyError(null)
    try {
      const started = await endpoints.apply(next)
      setConfirming(false)
      navigate({ name: 'job', id: started.jobId })
      await refresh()
    } catch (error) {
      if (!(error instanceof ApiError)) throw error
      setConfirming(false)
      if (error.code === 'validation') {
        setServerFields(error.fields)
        for (const field of Object.keys(error.fields)) {
          if (field.startsWith('network'))
            toggle(field.includes('nas') ? 'mapping' : 'address', true)
        }
      } else if (error.code === 'busy' && typeof error.details.jobId === 'string') {
        navigate({ name: 'job', id: error.details.jobId })
      } else if (error.code === 'no_changes') {
        discard()
      } else {
        setApplyError(error)
      }
    } finally {
      setApplying(false)
    }
  }

  const openBrowser = (target: BrowseTarget) => setBrowsing(target)
  const choose = (path: string) => {
    if (browsing === null) return
    update(withPath(config, browsing, path))
    setBrowsing(null)
  }

  const changed = (keys: string[]) => changes.some((change) => keys.includes(change.key))
  const n = draft
  const s = saved.network
  const mappingText = (net: Network) =>
    t("NAS {a} maps to the website's {b}, NAS {c} maps to HTTPS's {d}", {
      a: net.nasHttpPort ?? net.httpPort,
      b: net.httpPort,
      c: net.nasHttpsPort ?? net.httpsPort,
      d: net.httpsPort,
    })
  const placeText = (net: Network) =>
    net.mode === 'nas'
      ? t("Use the NAS's address")
      : net.ip
        ? t('Its own fixed address {address}', { address: net.ip })
        : t('Its own address, from the router (DHCP)')

  return (
    <>
      <Main>
        <div className="flex flex-col gap-1">
          <h1 className="text-xl">{t('Settings')}</h1>
          <p className="text-sm text-muted-foreground">
            {joinSentences([
              t(
                'Changes take effect when you press “Apply the changes”. Applying creates the container again with the new settings; the photos and data in the folders are not touched.',
              ),
              t(
                'Only “Domain name” is different: saving it takes effect at once, without creating the container again.',
              ),
            ])}
          </p>
        </div>

        <Section title={t('Network')}>
          <Row
            id="row-address"
            name={t("The website's address")}
            changed={changed(['network'])}
            open={open.has('address')}
            onEdit={() => toggle('address')}
            onUndo={() => {
              updateDraft({ ...draftOf(saved.network) })
              toggle('address', false)
            }}
            value={
              <>
                {changed(['network']) ? (
                  <span className="text-muted-foreground line-through">{placeText(s)}</span>
                ) : null}
                <span>{placeText(network)}</span>
                <AddressText
                  address={changed(['network']) ? nextAddress : savedAddress}
                  size="sm"
                />
              </>
            }
          >
            <div className="flex flex-wrap items-start gap-x-6 gap-y-4">
              <div className="flex min-w-0 flex-[1_1_480px] flex-col">
                <NetworkChoice
                  idPrefix="settings"
                  draft={draft}
                  onChange={updateDraft}
                  networks={networks}
                  checks={checks}
                  context="settings"
                  saved={s}
                  showErrors={submitted}
                  serverFields={serverNetwork}
                  onMode={setMode}
                />
              </div>
              <div className="flex max-w-full min-w-0 flex-[0_1_360px] flex-col">
                <AddressPlate
                  caption={t('After applying, the website is here')}
                  address={nextAddress}
                  network={network}
                  iface={iface}
                  pageHost={pageHost}
                />
              </div>
            </div>
          </Row>
          {n.mode === 'nas' ? (
            <Row
              name={t('Port mapping')}
              changed={changed(['mapping']) && s.mode === 'nas'}
              open={open.has('mapping')}
              onEdit={() => toggle('mapping')}
              onUndo={() => {
                updateDraft({ ...draft, nasHttpPort: s.nasHttpPort, nasHttpsPort: s.nasHttpsPort })
                toggle('mapping', false)
              }}
              value={
                <>
                  {changed(['mapping']) && s.mode === 'nas' ? (
                    <span className="text-muted-foreground line-through">{mappingText(s)}</span>
                  ) : null}
                  <span>{mappingText(network)}</span>
                  <span className="text-cap text-muted-foreground">
                    {t(
                      "The ports on the NAS are changed here; Vault for iCloud's own ports are changed on its website, under Settings › System › Network and HTTPS.",
                    )}
                  </span>
                </>
              }
            >
              <div className="flex flex-wrap items-start gap-x-6 gap-y-4">
                <div className="flex min-w-0 flex-[1_1_440px] flex-col">
                  <PortMapping
                    idPrefix="settings-map"
                    draft={draft}
                    onChange={updateDraft}
                    checks={checks}
                    saved={s}
                    showErrors={submitted}
                    serverFields={serverNetwork}
                  />
                </div>
                <div className="flex max-w-full min-w-0 flex-[0_1_340px] flex-col">
                  <AddressPlate
                    caption={t('After applying, the website is here')}
                    address={nextAddress}
                    network={network}
                    iface={iface}
                    pageHost={pageHost}
                    note={t(
                      'Only the port people use on the NAS changed; Vault for iCloud itself is still on {port}.',
                      { port: network.httpPort },
                    )}
                  />
                </div>
              </div>
            </Row>
          ) : (
            <Row
              name={t('Ports')}
              value={
                <>
                  <span>
                    {t('Website {http}, HTTPS {https}', {
                      http: network.httpPort,
                      https: network.httpsPort,
                    })}
                  </span>
                  <span className="text-cap text-muted-foreground">
                    {t(
                      'The ports Vault for iCloud listens on; they are changed on its website, under Settings › System › Network and HTTPS.',
                    )}
                  </span>
                </>
              }
              action={
                addressText(savedAddress) ? (
                  <Button asChild variant="secondary" size="sm">
                    <a
                      href={addressText(namedAddress(savedAddress, s.domain)) ?? '#/'}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      {t('Change on the website')}
                      <ExternalLinkIcon size={16} />
                    </a>
                  </Button>
                ) : null
              }
            />
          )}
          <DomainRow
            open={open.has('domain')}
            onToggle={(on) => toggle('domain', on)}
            address={savedAddress}
            mac={s.mode === 'own' && !s.ip ? s.mac : null}
          />
        </Section>

        <Section title={t('Folders')}>
          <FolderRow
            row="data"
            name={t('Data')}
            sub={t('The database, settings and encryption key')}
            config={config}
            saved={saved}
            notes={folderNotes}
            open={open}
            toggle={toggle}
            update={update}
            browsing={browsing}
            onBrowse={openBrowser}
          />
          <FolderRow
            row="cache"
            name={t('Cache')}
            sub={t('Thumbnails and previews, made again when lost')}
            config={config}
            saved={saved}
            notes={folderNotes}
            open={open}
            toggle={toggle}
            update={update}
            browsing={browsing}
            onBrowse={openBrowser}
          />
          {config.folders.photos.map((folder, index) => (
            <FolderRow
              key={folder.container}
              row={`photo-${index}`}
              name={
                config.folders.photos.length === 1
                  ? t('Backup folder')
                  : t('Backup folder {number}', { number: index + 1 })
              }
              sub={t('iCloud photos and files')}
              config={config}
              saved={saved}
              notes={folderNotes}
              open={open}
              toggle={toggle}
              update={update}
              browsing={browsing}
              onBrowse={openBrowser}
              onRemove={
                config.folders.photos.length > 1
                  ? () =>
                      update({
                        ...config,
                        folders: {
                          ...config.folders,
                          photos: config.folders.photos.filter((_, i) => i !== index),
                        },
                      })
                  : undefined
              }
            />
          ))}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-3 py-3 md:px-4">
            {config.folders.photos.length < maxPhotoFolders ? (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  const photos = [
                    ...config.folders.photos,
                    { host: '', container: nextPhotoMount(config.folders.photos) },
                  ]
                  update({ ...config, folders: { ...config.folders, photos } })
                  toggle(`photo-${photos.length - 1}`, true)
                }}
              >
                <PlusIcon size={16} />
                {t('Add another backup folder')}
              </Button>
            ) : null}
            <p className="min-w-0 flex-[1_1_280px] text-cap text-muted-foreground">
              {t(
                'Changing a folder does not move the files in it; to move them, move them in File Station first, then change it here.',
              )}
            </p>
          </div>
        </Section>

        <Section
          title={t('More folders for it to read')}
          addon={
            <span className="text-cap font-normal text-muted-foreground">{t('Optional')}</span>
          }
        >
          <Row
            name={t('HTTPS certificate folder')}
            sub={t('Read-only')}
            changed={changed(['certificates'])}
            open={open.has('certificates')}
            onEdit={() => toggle('certificates')}
            editLabel={config.folders.certificates ? undefined : t('Enter a folder')}
            onUndo={() => {
              update({
                ...config,
                folders: { ...config.folders, certificates: saved.folders.certificates },
              })
              toggle('certificates', false)
            }}
            value={
              <>
                {changed(['certificates']) && saved.folders.certificates ? (
                  <span className="font-mono text-[13.5px] text-muted-foreground line-through [overflow-wrap:anywhere]">
                    {saved.folders.certificates}
                  </span>
                ) : null}
                {config.folders.certificates ? (
                  <span className="font-mono text-[13.5px] [overflow-wrap:anywhere]">
                    {config.folders.certificates}
                  </span>
                ) : (
                  <span>{t('None')}</span>
                )}
                <span className="text-cap text-muted-foreground">
                  {config.folders.certificates
                    ? t('Inside Vault for iCloud it is /certs; HTTPS is turned on on the website')
                    : t(
                        'For HTTPS, enter the folder with the certificate and key files; HTTPS itself is turned on on the website.',
                      )}
                </span>
              </>
            }
          >
            <div className="flex flex-col gap-3">
              <FolderPathField
                id="settings-certificates"
                label={t('HTTPS certificate folder')}
                value={config.folders.certificates}
                placeholder="/share/…"
                note={folderNotes['folders.certificates'] ?? null}
                browsing={browsing === 'certificates'}
                onChange={(certificates) =>
                  update({ ...config, folders: { ...config.folders, certificates } })
                }
                onBrowse={() => openBrowser('certificates')}
              />
              <CertificateNotes filled={config.folders.certificates.trim() !== ''} />
            </div>
          </Row>
          {config.folders.extra.map((folder, index) => {
            const before = saved.folders.extra[index]
            const added = !before
            const rowChanged = added || JSON.stringify(before) !== JSON.stringify(folder)
            return (
              <Row
                // Other folders are positional.
                key={index}
                name={t('Other folder')}
                sub={folder.readOnly ? t('Read-only') : t('Read and write')}
                changed={rowChanged}
                open={open.has(`extra-${index}`) || added}
                onEdit={() => toggle(`extra-${index}`)}
                onUndo={
                  added
                    ? undefined
                    : () => {
                        update({
                          ...config,
                          folders: {
                            ...config.folders,
                            extra: config.folders.extra.map((f, i) => (i === index ? before : f)),
                          },
                        })
                        toggle(`extra-${index}`, false)
                      }
                }
                value={
                  <span className="font-mono text-[13.5px] [overflow-wrap:anywhere]">
                    {folder.host || '—'} → {folder.container || '—'}
                  </span>
                }
              >
                <ExtraFolderEditor
                  idPrefix="settings"
                  index={index}
                  folder={folder}
                  note={folderNotes[`folders.extra.${index}.host`] ?? null}
                  placeNote={folderNotes[`folders.extra.${index}.container`] ?? null}
                  lockReadOnly={lockedReadOnly.has(`folders.extra.${index}.host`)}
                  added={added}
                  browsing={browsing === `extra-${index}`}
                  onChange={(value) =>
                    update({
                      ...config,
                      folders: {
                        ...config.folders,
                        extra: config.folders.extra.map((f, i) => (i === index ? value : f)),
                      },
                    })
                  }
                  onRemove={() =>
                    update({
                      ...config,
                      folders: {
                        ...config.folders,
                        extra: config.folders.extra.filter((_, i) => i !== index),
                      },
                    })
                  }
                  onBrowse={() => openBrowser(`extra-${index}`)}
                />
              </Row>
            )
          })}
          {config.folders.extra.length < maxExtraFolders ? (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3.5 md:px-5">
              <p className="min-w-0 flex-[1_1_280px] text-cap text-muted-foreground">
                {t(
                  'Add one only when Vault for iCloud should read yet another folder; that is rarely needed.',
                )}
              </p>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  const extra = [
                    ...config.folders.extra,
                    { host: '', container: '', readOnly: true },
                  ]
                  update({ ...config, folders: { ...config.folders, extra } })
                  openBrowser(`extra-${extra.length - 1}`)
                }}
              >
                <PlusIcon size={16} />
                {t('Add another folder')}
              </Button>
            </div>
          ) : null}
        </Section>

        <Section title={t('Run as')}>
          <Row
            name={t('NAS user')}
            changed={changed(['user'])}
            open={open.has('user')}
            onEdit={() => toggle('user')}
            onUndo={() => {
              update({ ...config, user: saved.user })
              toggle('user', false)
            }}
            value={
              <>
                {changed(['user']) ? (
                  <span className="text-muted-foreground line-through">
                    {userLabel(t, saved.user)}
                  </span>
                ) : null}
                <span>{userLabel(t, config.user)}</span>
                <span className="text-cap text-muted-foreground">
                  {t(
                    'Backed-up files belong to this user. Changing it does not change the owner of files already backed up.',
                  )}
                </span>
              </>
            }
          >
            <UserField
              id="settings-user"
              users={users}
              value={config.user}
              error={serverFields.user ?? null}
              onChange={(user) => update({ ...config, user })}
            />
          </Row>
        </Section>

        <RemoveContainer />

        {browsing !== null ? (
          <FolderBrowser
            title={browseTitle(t, browsing)}
            start={pathOf(config, browsing)}
            onChoose={choose}
            onClose={() => setBrowsing(null)}
          />
        ) : null}

        {applyError ? (
          <p role="alert" className="text-sm text-st-err">
            <MsgText msg={applyError.msg} />
          </p>
        ) : null}
      </Main>
      {changes.length > 0 ? (
        <BottomBar label={t('Changes not applied yet')}>
          {submitted && blocking > 0 ? (
            <p
              className="flex min-w-0 flex-1 items-center gap-2 text-sm font-semibold"
              role="status"
            >
              <AlertCircleIcon size={18} className="flex-none" />
              {t('Fix the fields marked in red to apply the changes')}
            </p>
          ) : (
            <p className="min-w-0 flex-1 text-sm">
              <strong className="font-semibold">
                {t('{count} changes not applied yet:', {
                  count: changes.length,
                  defaultValue_one: '{count} change not applied yet:',
                })}
              </strong>{' '}
              {t(
                '{what}. Applying creates the container again; the website is unavailable for about {duration}.',
                {
                  what: listOf(changes.map((change) => change.text)),
                  duration: downtime(t, network, 'apply'),
                },
              )}
            </p>
          )}
          <Button variant="ghost" className="max-md:h-12 max-md:flex-1" onClick={discard}>
            {t('Cancel the changes')}
          </Button>
          <Button
            variant="primary"
            aria-disabled={submitted && blocking > 0 ? true : undefined}
            className="max-md:h-12 max-md:flex-1"
            onClick={askToApply}
          >
            {t('Apply the changes')}
          </Button>
        </BottomBar>
      ) : null}
      <ConfirmApply
        open={confirming}
        onOpenChange={setConfirming}
        saved={saved}
        next={next}
        changes={changes}
        from={savedAddress}
        to={nextAddress}
        pending={applying}
        onApply={() => void apply()}
      />
    </>
  )
}

/**
 * The domain name the page opens the website with: saved at once, without
 * creating the container again, so it is never one of the changes to apply.
 */
function DomainRow({
  open,
  onToggle,
  address,
  mac,
}: {
  open: boolean
  onToggle: (on?: boolean) => void
  /** Where the website is by its address now. */
  address: WebsiteAddress
  /** With an address from the router, its MAC address (a reservation keeps the name working). */
  mac: string | null
}) {
  const { t } = useTranslation()
  const { service, refresh } = usePage()
  const saved = service.config?.network.domain ?? ''
  const [text, setText] = useState(saved)
  const [tried, setTried] = useState(false)
  const [error, setError] = useState<Msg | null>(null)
  const [saving, setSaving] = useState(false)
  const state = useDomainCheck(open ? text : saved, null)
  const typed = normalizeDomain(text)
  const problem = domainProblem(text)

  const save = async () => {
    setTried(true)
    if (problem) {
      window.requestAnimationFrame(() => document.getElementById('settings-domain')?.focus())
      return
    }
    if (typed === saved) {
      onToggle(false)
      return
    }
    setSaving(true)
    setError(null)
    try {
      const answer = await endpoints.saveDomain(typed)
      onToggle(false)
      await refresh()
      toast({
        title: answer.domain ? t('The domain name is saved') : t('The domain name is removed'),
      })
    } catch (caught) {
      if (!(caught instanceof ApiError)) throw caught
      setError(caught.fields.domain ?? caught.msg)
    } finally {
      setSaving(false)
    }
  }

  return (
    <Row
      id="row-domain"
      name={t('Domain name')}
      open={open}
      onEdit={() => {
        if (!open) {
          setText(saved)
          setTried(false)
          setError(null)
        }
        onToggle()
      }}
      editLabel={saved ? undefined : t('Enter a name')}
      value={
        saved ? (
          <>
            <span className="font-mono text-[13.5px] [overflow-wrap:anywhere]">{saved}</span>
            {open ? null : <DomainShort state={state} />}
            <span className="text-cap [overflow-wrap:anywhere] text-muted-foreground">
              {t('This page opens the website at {url}.', {
                url: addressText(namedAddress(address, saved)) ?? '',
              })}
            </span>
          </>
        ) : (
          <>
            <span className="text-muted-foreground">{t('None; the address is used')}</span>
            <span className="text-cap text-muted-foreground">
              {t(
                'If you have a domain of your own, enter it, and the website opens with this name.',
              )}
            </span>
          </>
        )
      }
    >
      <div className="flex flex-wrap items-start gap-x-6 gap-y-4">
        <form
          noValidate
          aria-label={t('Domain name')}
          className="flex min-w-0 flex-[1_1_480px] flex-col gap-3.5"
          onSubmit={(event) => {
            event.preventDefault()
            void save()
          }}
        >
          <p className="max-w-[620px] text-sm text-muted-foreground">
            {joinSentences([
              t(
                'If you have a domain of your own, enter it, and the website opens with this name.',
              ),
              t(
                "You point the name to the website's address in the DNS or the router yourself; this page only checks it.",
              ),
              t('Clear it to use no name.'),
            ])}
          </p>
          <DomainField
            id="settings-domain"
            value={text}
            onChange={(value) => {
              setText(value)
              setError(null)
            }}
            state={state}
            context="settings"
            showErrors={tried}
            error={error}
            mac={mac}
          />
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2.5">
            <Button type="submit" variant="secondary" disabled={saving}>
              {t('Save')}
            </Button>
            <Button variant="ghost" onClick={() => onToggle(false)}>
              {t('Cancel')}
            </Button>
            <span className="text-sm text-muted-foreground">
              {t('Takes effect at once, without creating the container again.')}
            </span>
          </div>
        </form>
        <div className="flex max-w-full min-w-0 flex-[0_1_360px] flex-col">
          <NamePlate address={address} name={problem ? '' : typed} />
        </div>
      </div>
    </Row>
  )
}

/** Whether the address stays where it is (the same network, the same own address). */
function sameAddress(a: Network, b: Network): boolean {
  if (a.mode !== b.mode) return false
  if (a.mode === 'nas') return true
  return a.iface === b.iface && a.ip.trim() === b.ip.trim()
}

/** A list in the page's language: "a, b and c". */
function listOf(items: string[]): string {
  const language = document.documentElement.lang || 'en'
  try {
    return new Intl.ListFormat(language, { style: 'long', type: 'conjunction' }).format(items)
  } catch {
    return items.join(', ')
  }
}

function Section({
  title,
  addon,
  children,
}: {
  title: string
  addon?: React.ReactNode
  children: React.ReactNode
}) {
  const id = useId()
  return (
    <section aria-labelledby={id} className="flex flex-col gap-3">
      <h2 id={id} className="flex items-baseline gap-2 px-1 text-lg">
        {title}
        {addon}
      </h2>
      <Card className="flex flex-col divide-y divide-border overflow-hidden">{children}</Card>
    </section>
  )
}

/** A row of the settings: its name, the value now, and "Edit" (or "Undo" once changed); the editor opens below it. */
function Row({
  id,
  name,
  sub,
  value,
  changed = false,
  open = false,
  onEdit,
  onUndo,
  editLabel,
  action,
  children,
}: {
  id?: string
  name: string
  sub?: string
  value: React.ReactNode
  changed?: boolean
  open?: boolean
  onEdit?: () => void
  onUndo?: () => void
  editLabel?: string
  action?: React.ReactNode
  children?: React.ReactNode
}) {
  const { t } = useTranslation()
  return (
    <div id={id} className="flex flex-col">
      <div className="flex flex-wrap items-start gap-x-5 gap-y-1.5 px-4 py-4 md:flex-nowrap md:px-5">
        <span className="flex flex-[0_0_152px] flex-col gap-1 text-sm font-semibold max-md:flex-[1_1_100%]">
          <span>{name}</span>
          {sub ? <span className="text-cap font-normal text-muted-foreground">{sub}</span> : null}
          {changed ? (
            <Badge variant="brand" className="self-start">
              {t('Changed')}
            </Badge>
          ) : null}
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5 text-sm">{value}</span>
        <span className="flex flex-none items-center gap-1.5">
          {action}
          {changed && onUndo ? (
            <Button
              variant="ghost"
              size="sm"
              onClick={onUndo}
              aria-label={t('Undo: {name}', { name })}
            >
              <UndoIcon size={16} />
              {t('Undo')}
            </Button>
          ) : null}
          {onEdit && !(changed && onUndo) ? (
            <Button
              variant="secondary"
              size="sm"
              aria-expanded={open}
              aria-label={
                open
                  ? t('Close: {name}', { name })
                  : editLabel
                    ? t('{action}: {name}', { action: editLabel, name })
                    : t('Edit: {name}', { name })
              }
              onClick={onEdit}
            >
              {open ? t('Close', { context: 'row' }) : (editLabel ?? t('Edit'))}
            </Button>
          ) : null}
          {onEdit && changed && onUndo ? (
            <Button
              variant="ghost"
              size="sm"
              aria-expanded={open}
              aria-label={open ? t('Close: {name}', { name }) : t('Edit: {name}', { name })}
              onClick={onEdit}
            >
              {open ? t('Close', { context: 'row' }) : t('Edit')}
            </Button>
          ) : null}
        </span>
      </div>
      {open && children ? (
        <div
          className={cn(
            'flex flex-col gap-4 border-t border-border bg-muted px-4 py-4 md:px-5 md:pb-5',
          )}
        >
          {children}
        </div>
      ) : null}
    </div>
  )
}

function FolderRow({
  row,
  name,
  sub,
  config,
  saved,
  notes,
  open,
  toggle,
  update,
  browsing,
  onBrowse,
  onRemove,
}: {
  row: BrowseTarget
  name: string
  sub: string
  config: Config
  saved: Config
  notes: Record<string, FieldNote>
  open: Set<string>
  toggle: (row: string, on?: boolean) => void
  update: (config: Config) => void
  browsing: BrowseTarget | null
  onBrowse: (target: BrowseTarget) => void
  onRemove?: () => void
}) {
  const { t } = useTranslation()
  const field =
    row === 'data' || row === 'cache'
      ? `folders.${row}`
      : `folders.photos.${row.split('-')[1]}.host`
  const now = pathOf(config, row)
  const before = pathOf(saved, row)
  const added = row.startsWith('photo-') && !saved.folders.photos[Number(row.split('-')[1])]
  const changed = added || now !== before
  const note = notes[field] ?? null
  return (
    <Row
      name={name}
      sub={sub}
      changed={changed}
      open={open.has(row) || (added && !now)}
      onEdit={() => toggle(row)}
      onUndo={added ? onRemove : () => update(withPath(config, row, before))}
      value={
        <>
          {changed && !added ? (
            <span className="font-mono text-[13.5px] text-muted-foreground line-through [overflow-wrap:anywhere]">
              {before}
            </span>
          ) : null}
          <span className="font-mono text-[13.5px] [overflow-wrap:anywhere]">{now || '—'}</span>
          {note && !open.has(row) && note.level === 'error' ? (
            <span className="flex items-start gap-1.5 text-cap text-st-err">
              <InfoCircleIcon size={16} className="mt-0.5 flex-none" />
              <MsgText msg={note.msg} />
            </span>
          ) : null}
        </>
      }
    >
      <div className="flex flex-col gap-2">
        <FolderPathField
          id={`settings-${row}`}
          label={name}
          value={now}
          note={note}
          browsing={browsing === row}
          onChange={(path) => update(withPath(config, row, path))}
          onBrowse={() => onBrowse(row)}
        />
        {onRemove && !added ? (
          <Button variant="ghost" size="sm" className="self-start text-st-err" onClick={onRemove}>
            {t('Remove this backup folder')}
          </Button>
        ) : null}
        <p className={hintClass}>
          {t('Changing a folder does not move the files in it; move them in File Station first.')}
        </p>
      </div>
    </Row>
  )
}

/** The container's host name: the domain name's, once the container is made again. */
function HostnameRow() {
  const { t } = useTranslation()
  const { service } = usePage()
  const domain = service.config?.network.domain ?? ''
  const next = hostnameFor(domain)
  const current = service.container?.hostname ?? ''
  const now = current === '' ? next : current
  return (
    <div className="flex flex-wrap items-start gap-x-5 gap-y-1.5 border-b border-border px-4 py-4 md:flex-nowrap md:px-5">
      <span className="flex flex-[0_0_152px] flex-col gap-1 text-sm font-semibold max-md:flex-[1_1_100%]">
        <span>{t('Host name')}</span>
        <span className="text-cap font-normal text-muted-foreground">
          {t("The container's own computer name")}
        </span>
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5 text-sm">
        <span className="font-mono text-[13.5px] [overflow-wrap:anywhere]">{now}</span>
        {now !== next ? (
          <span className="[overflow-wrap:anywhere]">
            {t('Changes to {name} the next time the container is created', { name: next })}
          </span>
        ) : null}
        <span className="text-cap text-muted-foreground">
          {domain
            ? t(
                'It follows the domain name. It changes when changes are applied, at an upgrade or a change of ports; the container is never created again just for it.',
              )
            : t(
                'Once there is a domain name, it follows it; it changes the next time the container is created.',
              )}
        </span>
      </span>
    </div>
  )
}

/** Removing the container: the folders stay. */
function RemoveContainer() {
  const { t } = useTranslation()
  const { service, refresh, follow } = usePage()
  const [confirm, setConfirm] = useState(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<ApiError | null>(null)
  const job = service.job
  const busy = job ? busyLabel(t, job.kind) : null
  const remove = async () => {
    setPending(true)
    setError(null)
    try {
      const started = await endpoints.remove()
      follow(started.jobId)
      await refresh()
      toast({ title: t('Removing the container') })
    } catch (caught) {
      if (!(caught instanceof ApiError)) throw caught
      setError(caught)
    } finally {
      setPending(false)
      setConfirm(false)
    }
  }
  return (
    <section aria-labelledby="container-title" className="flex flex-col gap-3">
      <h2 id="container-title" className="px-1 text-lg">
        {t('Container')}
      </h2>
      <Card className="flex flex-col">
        <HostnameRow />
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2.5 px-4 py-4 md:flex-nowrap md:px-5">
          <span className="flex-[0_0_152px] text-sm font-semibold max-md:flex-[1_1_100%]">
            {t('Remove the container')}
          </span>
          <p className="min-w-0 flex-1 text-sm">
            {t(
              'The website and syncs stop and the container is deleted. The data, cache, backup and other folders stay as they are; installing again with the same folders carries on where it left off.',
            )}
          </p>
          <Button
            variant="danger-ghost"
            size="sm"
            className="border-st-err-dot"
            disabled={pending || !!job}
            onClick={() => setConfirm(true)}
          >
            {t('Remove the container')}
          </Button>
        </div>
        {busy ? (
          <p
            role="status"
            className="border-t border-border px-4 py-2.5 text-sm text-st-sync md:px-5"
          >
            {busy}
          </p>
        ) : null}
        {error ? (
          <p
            role="alert"
            className="border-t border-border px-4 py-2.5 text-cap text-st-err md:px-5"
          >
            <MsgText msg={error.msg} />
          </p>
        ) : null}
      </Card>
      <p className="flex items-start gap-1.5 px-1 text-cap text-muted-foreground">
        <InfoCircleIcon size={16} className="mt-0.5 flex-none" />
        {t(
          "The container is called icloud-vault. This page manages it; Container Station's list does not show it, so it can't be deleted there by mistake.",
        )}
      </p>
      <ConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        title={t('Remove the container?')}
        description={t(
          'The website and syncs stop and the container is deleted. The data, cache, backup and other folders stay as they are; installing again with the same folders carries on where it left off.',
        )}
        confirmLabel={t('Remove the container')}
        pending={pending}
        onConfirm={() => void remove()}
      />
    </section>
  )
}
