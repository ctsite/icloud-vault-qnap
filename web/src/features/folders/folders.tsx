import { useTranslation } from 'react-i18next'

import type { Config, Msg, NasUser } from '@/api/types'
import { CheckIcon, PlusIcon, TrashIcon } from '@/components/icons/icons'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { hintClass } from '@/components/ui/field'
import type { FieldNote } from '@/features/config/checks'
import {
  CertificateNotes,
  ExtraFolderEditor,
  FolderPathField,
  FolderSection,
  UserField,
} from '@/features/config/fields'
import { maxExtraFolders, maxPhotoFolders, nextPhotoMount } from '@/lib/folders'

import type { BrowseTarget } from './browse'

export interface FolderGroupProps {
  idPrefix: string
  config: Config
  onConfig: (config: Config) => void
  /** Notes by field: errors first, then what the manager found. */
  notes: Record<string, FieldNote>
  browsing: BrowseTarget | null
  onBrowse: (target: BrowseTarget) => void
}

/** The data, cache and backup folders and the run-as user, one section each (the install's first step). */
export function OwnedFoldersCard({
  idPrefix,
  config,
  onConfig,
  notes,
  browsing,
  onBrowse,
  users,
  userError,
}: FolderGroupProps & { users: NasUser[] | null; userError: Msg | null }) {
  const { t } = useTranslation()
  const set = (folders: Partial<Config['folders']>) =>
    onConfig({ ...config, folders: { ...config.folders, ...folders } })
  const photos = config.folders.photos
  return (
    <Card className="flex flex-col divide-y divide-border">
      <FolderSection
        title={t('Data')}
        text={t(
          'The database, settings and encryption key. It matters: include it in the NAS backup.',
        )}
      >
        <FolderPathField
          id={`${idPrefix}-data`}
          label={t('Data')}
          hideLabel
          value={config.folders.data}
          note={notes['folders.data'] ?? null}
          browsing={browsing === 'data'}
          onChange={(data) => set({ data })}
          onBrowse={() => onBrowse('data')}
        />
      </FolderSection>
      <FolderSection
        title={t('Cache')}
        text={t(
          'Thumbnails and previews. They can be made again, so no backup is needed; on an SSD the album is faster.',
        )}
      >
        <FolderPathField
          id={`${idPrefix}-cache`}
          label={t('Cache')}
          hideLabel
          value={config.folders.cache}
          note={notes['folders.cache'] ?? null}
          browsing={browsing === 'cache'}
          onChange={(cache) => set({ cache })}
          onBrowse={() => onBrowse('cache')}
        />
      </FolderSection>
      <FolderSection
        title={t('Backup folders')}
        text={t(
          'iCloud photos and files are backed up here, one subfolder per iCloud account. This is your vault.',
        )}
      >
        <div className="flex flex-col gap-3">
          {photos.map((folder, index) => (
            <div key={folder.container} className="flex items-start gap-2">
              <div className="min-w-0 flex-1">
                <FolderPathField
                  id={`${idPrefix}-photos-${index}`}
                  label={
                    photos.length === 1
                      ? t('Backup folder')
                      : t('Backup folder {number}', { number: index + 1 })
                  }
                  hideLabel={photos.length === 1}
                  value={folder.host}
                  note={notes[`folders.photos.${index}.host`] ?? null}
                  browsing={browsing === `photo-${index}`}
                  onChange={(host) =>
                    set({ photos: photos.map((p, i) => (i === index ? { ...p, host } : p)) })
                  }
                  onBrowse={() => onBrowse(`photo-${index}`)}
                />
              </div>
              {photos.length > 1 ? (
                <Button
                  variant="ghost"
                  size="icon"
                  className="mt-7"
                  aria-label={t('Remove backup folder {number}', { number: index + 1 })}
                  onClick={() => set({ photos: photos.filter((_, i) => i !== index) })}
                >
                  <TrashIcon size={18} />
                </Button>
              ) : null}
            </div>
          ))}
        </div>
        {photos.length < maxPhotoFolders ? (
          <div className="flex flex-col items-start gap-1">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                const next = [...photos, { host: '', container: nextPhotoMount(photos) }]
                set({ photos: next })
                onBrowse(`photo-${next.length - 1}`)
              }}
            >
              <PlusIcon size={16} />
              {t('Add another backup folder')}
            </Button>
            <p className={hintClass}>
              {t('With many photos, add a folder on another volume, up to 8 in all.')}
            </p>
          </div>
        ) : null}
      </FolderSection>
      <FolderSection
        title={t('Run as')}
        text={t(
          'Backed-up files belong to this NAS user; File Station and other apps follow its permissions.',
        )}
      >
        <UserField
          id={`${idPrefix}-user`}
          users={users}
          value={config.user}
          error={userError}
          hideLabel
          onChange={(user) => onConfig({ ...config, user })}
        />
      </FolderSection>
    </Card>
  )
}

/** The HTTPS certificate folder and the other folders (optional). */
export function MoreFoldersCard({
  idPrefix,
  config,
  onConfig,
  notes,
  browsing,
  onBrowse,
  readOnlyLocked,
  added = [],
}: FolderGroupProps & {
  /** Fields whose folder can only be read-only (a link out of the shared folders). */
  readOnlyLocked: ReadonlySet<string>
  /** Indexes of the other folders added since the settings were saved. */
  added?: readonly number[]
}) {
  const { t } = useTranslation()
  const extra = config.folders.extra
  const setExtra = (next: Config['folders']['extra']) =>
    onConfig({ ...config, folders: { ...config.folders, extra: next } })
  const certs = config.folders.certificates
  return (
    <Card className="flex flex-col divide-y divide-border">
      <FolderSection
        title={t('HTTPS certificate folder')}
        text={t(
          'For HTTPS, enter the folder that holds the certificate and key files. Leave it empty if there is none.',
        )}
      >
        <FolderPathField
          id={`${idPrefix}-certificates`}
          label={t('HTTPS certificate folder')}
          hideLabel
          value={certs}
          placeholder="/share/…"
          note={notes['folders.certificates'] ?? null}
          browsing={browsing === 'certificates'}
          onChange={(certificates) =>
            onConfig({ ...config, folders: { ...config.folders, certificates } })
          }
          onBrowse={() => onBrowse('certificates')}
        />
        <CertificateNotes filled={certs.trim() !== ''} />
      </FolderSection>
      {extra.map((folder, index) => (
        <div
          // Other folders are positional.
          key={index}
          className="bg-muted/40 px-4 py-4 md:px-5"
        >
          <ExtraFolderEditor
            idPrefix={idPrefix}
            index={index}
            folder={folder}
            note={notes[`folders.extra.${index}.host`] ?? null}
            placeNote={notes[`folders.extra.${index}.container`] ?? null}
            lockReadOnly={readOnlyLocked.has(`folders.extra.${index}.host`)}
            added={added.includes(index)}
            browsing={browsing === `extra-${index}`}
            onChange={(next) => setExtra(extra.map((f, i) => (i === index ? next : f)))}
            onRemove={() => setExtra(extra.filter((_, i) => i !== index))}
            onBrowse={() => onBrowse(`extra-${index}`)}
          />
        </div>
      ))}
      {extra.length < maxExtraFolders ? (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2.5 px-4 py-3.5 md:px-5">
          <p className="min-w-0 flex-[1_1_240px] text-cap text-muted-foreground">
            {extra.length === 0
              ? t(
                  'Add one only when Vault for iCloud should read yet another folder; that is rarely needed.',
                )
              : t('Each one is mounted read-only unless you say otherwise.')}
          </p>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              setExtra([...extra, { host: '', container: '', readOnly: true }])
              onBrowse(`extra-${extra.length}`)
            }}
          >
            <PlusIcon size={16} />
            {t('Add another folder')}
          </Button>
        </div>
      ) : null}
    </Card>
  )
}

/** These folders stay yours: what removing or upgrading never does. */
export function FoldersStayCard() {
  const { t } = useTranslation()
  const points = [
    t(
      'Stopping, upgrading or removing the container or this package later never deletes these folders.',
    ),
    t('Folders that do not exist yet are created at the install and given to the run-as user.'),
    t('Installing again with the same folders carries on where it left off.'),
  ]
  return (
    <Card as="section" aria-labelledby="folders-stay" className="flex flex-col gap-3 p-5">
      <h2 id="folders-stay" className="text-md">
        {t('These folders stay yours')}
      </h2>
      <ul className="m-0 flex list-none flex-col gap-2.5 p-0 text-sm">
        {points.map((point) => (
          <li key={point} className="flex items-start gap-2.5">
            <CheckIcon size={16} className="mt-[3px] flex-none text-muted-foreground" />
            <span>{point}</span>
          </li>
        ))}
      </ul>
    </Card>
  )
}

/** Where Vault for iCloud sees each folder: the places its website shows. */
export function PlacesCard({ config }: { config: Config }) {
  const { t } = useTranslation()
  const rows: [string, string][] = [
    [t('Data'), '/data'],
    [t('Cache'), '/cache'],
    ...config.folders.photos.map((folder): [string, string] => [
      t('Backup folder'),
      folder.container,
    ]),
  ]
  if (config.folders.certificates.trim()) rows.push([t('HTTPS certificate'), '/certs'])
  for (const folder of config.folders.extra) {
    if (folder.container.trim()) rows.push([t('Other folder'), folder.container])
  }
  return (
    <Card as="section" aria-labelledby="places-title" className="flex flex-col gap-3 p-5">
      <h2 id="places-title" className="text-md">
        {t('Where Vault for iCloud sees them')}
      </h2>
      <p className="text-cap text-muted-foreground">
        {t(
          'When you choose backup folders or certificate files on the website, these are the paths it shows, not the NAS paths.',
        )}
      </p>
      <dl className="m-0 grid grid-cols-[max-content_minmax(0,1fr)] gap-x-3.5 gap-y-1 text-cap">
        {rows.map(([name, place], index) => (
          <div
            // Rows are positional.
            key={index}
            className="contents"
          >
            <dt className="text-muted-foreground">{name}</dt>
            <dd className="m-0 font-mono text-[12.5px]">{place}</dd>
          </div>
        ))}
      </dl>
    </Card>
  )
}
