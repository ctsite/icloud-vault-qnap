import { useTranslation } from 'react-i18next'

import type { Config, Msg, NasUser } from '@/api/types'

import { portNote, userLabel, type FieldNote, type PortState } from './checks'
import {
  AlertCircleIcon,
  CheckCircleIcon,
  FolderIcon,
  InfoCircleIcon,
  PlusIcon,
  TrashIcon,
} from '@/components/icons/icons'
import { Button } from '@/components/ui/button'
import { hintClass, labelClass } from '@/components/ui/field'
import { inputClass } from '@/components/ui/input'
import { MsgText } from '@/components/ui/msg-text'
import { Select } from '@/components/ui/select'
import { maxPhotoFolders, nextPhotoMount } from '@/lib/folders'
import { cn } from '@/lib/utils'

export function NoteLine({ id, note }: { id: string; note: FieldNote }) {
  const Icon =
    note.level === 'error'
      ? AlertCircleIcon
      : note.level === 'warning'
        ? AlertCircleIcon
        : InfoCircleIcon
  return (
    <p
      id={id}
      className={cn(
        'flex items-start gap-1.5 text-cap',
        note.level === 'error' && 'text-st-err',
        note.level === 'warning' && 'text-st-warn',
        note.level === 'info' && 'text-st-ok',
      )}
    >
      <Icon size={16} className="mt-0.5" />
      <span>
        <MsgText msg={note.msg} />
      </span>
    </p>
  )
}

/** One folder: its path (typed or chosen in the browser) and where the container sees it. */
export function FolderField({
  id,
  label,
  mount,
  mountInside = false,
  value,
  hint,
  note,
  browsing,
  onChange,
  onBlur,
  onBrowse,
  onRemove,
  removeLabel,
  compact = false,
}: {
  id: string
  label: string
  /** The path in the container: /data, /cache, /photos. */
  mount: string
  /** Show the container path beside the field (photo folders) instead of in the label. */
  mountInside?: boolean
  value: string
  hint?: string
  note?: FieldNote | null
  browsing: boolean
  onChange: (value: string) => void
  onBlur?: () => void
  onBrowse: () => void
  onRemove?: () => void
  removeLabel?: string
  /** A narrow column: the button's icon is left out. */
  compact?: boolean
}) {
  const { t } = useTranslation()
  const described = [note ? `${id}-note` : null, hint ? `${id}-hint` : null]
    .filter(Boolean)
    .join(' ')
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <label htmlFor={id} className={mountInside ? 'sr-only' : labelClass}>
        {mountInside ? (
          t('{label}, in the container {mount}', { label, mount })
        ) : (
          <>
            {label} <span className="mono font-normal text-muted-foreground">{mount}</span>
          </>
        )}
      </label>
      <div className="flex min-w-0 items-stretch gap-2">
        <div className="flex min-w-0 flex-1 items-stretch">
          <input
            id={id}
            value={value}
            spellCheck={false}
            autoComplete="off"
            aria-invalid={note?.level === 'error' ? true : undefined}
            aria-describedby={described || undefined}
            onChange={(event) => onChange(event.target.value)}
            onBlur={onBlur}
            className={cn(
              inputClass,
              'mono rounded-r-none md:rounded-r-none',
              mountInside && 'border-r-0',
              browsing && 'border-primary shadow-[0_0_0_1px_var(--primary)]',
            )}
          />
          {mountInside ? (
            <span
              aria-hidden="true"
              className="flex flex-none items-center gap-1.5 border-y border-input bg-card px-3 text-cap whitespace-nowrap text-muted-foreground max-sm:hidden"
            >
              {t('maps to')} <span className="mono text-foreground">{mount}</span>
            </span>
          ) : null}
          <Button
            className="h-auto min-w-12 flex-none rounded-l-none rounded-r-[10px] border-l-0 border-input bg-muted px-3 md:min-w-0 md:px-4"
            aria-expanded={browsing}
            aria-label={t('Choose folder: {label}', { label })}
            onClick={onBrowse}
          >
            {compact ? null : <FolderIcon size={16} />}
            <span className={compact ? undefined : 'max-sm:sr-only'}>{t('Choose folder')}</span>
          </Button>
        </div>
        {onRemove ? (
          <Button
            variant="ghost"
            size="icon"
            className="max-md:size-12"
            aria-label={removeLabel}
            onClick={onRemove}
          >
            <TrashIcon size={18} />
          </Button>
        ) : null}
      </div>
      {note ? <NoteLine id={`${id}-note`} note={note} /> : null}
      {hint ? (
        <p id={`${id}-hint`} className={hintClass}>
          {hint}
        </p>
      ) : null}
    </div>
  )
}

export type BrowseTarget = 'data' | 'cache' | number

/** The three kinds of folders, each with its notes and the browser. */
export function FolderFields({
  config,
  notes,
  browsing,
  onConfig,
  onBrowse,
  onBlur,
  idPrefix,
  layout = 'stack',
  children,
}: {
  config: Config
  notes: Record<string, FieldNote>
  browsing: BrowseTarget | null
  onConfig: (config: Config) => void
  onBrowse: (target: BrowseTarget) => void
  onBlur?: (field: string) => void
  idPrefix: string
  layout?: 'stack' | 'grid'
  /** More fields in the same grid (the port and the user, in settings). */
  children?: React.ReactNode
}) {
  const { t } = useTranslation()
  const setFolders = (folders: Partial<Config['folders']>) =>
    onConfig({ ...config, folders: { ...config.folders, ...folders } })
  const photos = config.folders.photos
  return (
    <div
      className={cn(
        layout === 'grid'
          ? 'grid grid-cols-[repeat(auto-fit,minmax(min(300px,100%),1fr))] gap-[18px]'
          : 'flex flex-col gap-[22px]',
      )}
    >
      <FolderField
        id={`${idPrefix}-data`}
        label={t('Data')}
        mount="/data"
        value={config.folders.data}
        hint={
          layout === 'stack'
            ? t(
                'The database, settings and encryption key live here. It matters: include it in the NAS backup.',
              )
            : undefined
        }
        note={notes['folders.data'] ?? null}
        browsing={browsing === 'data'}
        onChange={(data) => setFolders({ data })}
        onBlur={() => onBlur?.('folders.data')}
        onBrowse={() => onBrowse('data')}
        compact={layout === 'grid'}
      />
      <FolderField
        id={`${idPrefix}-cache`}
        label={t('Cache')}
        mount="/cache"
        value={config.folders.cache}
        hint={
          layout === 'stack'
            ? t(
                'Thumbnails and previews. They can be made again, so no backup is needed; on an SSD the albums are faster.',
              )
            : undefined
        }
        note={notes['folders.cache'] ?? null}
        browsing={browsing === 'cache'}
        onChange={(cache) => setFolders({ cache })}
        onBlur={() => onBlur?.('folders.cache')}
        onBrowse={() => onBrowse('cache')}
        compact={layout === 'grid'}
      />
      <fieldset className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0">
        <legend
          className={cn(
            labelClass,
            'mb-1.5 p-0',
            layout === 'grid' && photos.length === 1 && 'sr-only',
          )}
        >
          {t('Photo folders')}
        </legend>
        <div className="flex flex-col gap-3">
          {photos.map((folder, index) => (
            <FolderField
              key={folder.container}
              id={`${idPrefix}-photos-${index}`}
              label={
                layout === 'grid' && photos.length === 1
                  ? t('Photo folders')
                  : t('Photo folder {number}', { number: index + 1 })
              }
              mount={folder.container}
              mountInside={layout === 'stack'}
              compact={layout === 'grid'}
              value={folder.host}
              note={notes[`folders.photos.${index}.host`] ?? null}
              browsing={browsing === index}
              onChange={(host) =>
                setFolders({ photos: photos.map((p, i) => (i === index ? { ...p, host } : p)) })
              }
              onBlur={() => onBlur?.(`folders.photos.${index}.host`)}
              onBrowse={() => onBrowse(index)}
              onRemove={
                photos.length > 1
                  ? () => setFolders({ photos: photos.filter((_, i) => i !== index) })
                  : undefined
              }
              removeLabel={t('Remove photo folder {number}', { number: index + 1 })}
            />
          ))}
        </div>
        {photos.length < maxPhotoFolders ? (
          <Button
            variant="ghost"
            size="sm"
            className="self-start text-primary"
            onClick={() => {
              const next = [...photos, { host: '', container: nextPhotoMount(photos) }]
              setFolders({ photos: next })
              onBrowse(next.length - 1)
            }}
          >
            <PlusIcon size={16} />
            {t('Add a photo folder')}
          </Button>
        ) : null}
        {layout === 'stack' ? (
          <p className={hintClass}>
            {t(
              'iCloud photos are backed up into subfolders here, one for each iCloud account. With many photos, add a folder on a second volume.',
            )}
          </p>
        ) : null}
      </fieldset>
      {children}
    </div>
  )
}

export function PortField({
  wide = false,
  id,
  label,
  value,
  state,
  hint,
  badge,
  submitError,
  onChange,
}: {
  id: string
  label: string
  value: string
  state: PortState
  hint: string
  badge?: React.ReactNode
  submitError?: Msg | null
  onChange: (value: string) => void
  /** Fill its column (settings) instead of a short field. */
  wide?: boolean
}) {
  const { t } = useTranslation()
  const note: FieldNote | null = submitError
    ? { level: 'error', msg: submitError }
    : portNote(state)
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <label htmlFor={id} className={cn(labelClass, 'flex items-center gap-2')}>
        {label}
        {badge}
      </label>
      <input
        id={id}
        value={value}
        inputMode="numeric"
        autoComplete="off"
        aria-invalid={note?.level === 'error' ? true : undefined}
        aria-describedby={`${id}-status ${id}-hint`}
        onChange={(event) => onChange(event.target.value)}
        className={cn(inputClass, 'tabular-nums', !wide && 'md:max-w-[200px]')}
      />
      <div id={`${id}-status`} aria-live="polite">
        {state.state === 'checking' && !submitError ? (
          <p className="text-cap text-muted-foreground">{t('Checking the port…')}</p>
        ) : note ? (
          note.level === 'info' ? (
            <p className="flex items-start gap-1.5 text-cap text-st-ok">
              <CheckCircleIcon size={16} className="mt-0.5" />
              <span>
                <MsgText msg={note.msg} />
              </span>
            </p>
          ) : (
            <NoteLine id={`${id}-note`} note={note} />
          )
        ) : null}
      </div>
      <p id={`${id}-hint`} className={hintClass}>
        {hint}
      </p>
    </div>
  )
}

export function UserField({
  wide = false,
  id,
  users,
  value,
  hint,
  submitError,
  onChange,
}: {
  id: string
  users: NasUser[] | null
  value: Config['user']
  hint: string
  submitError?: Msg | null
  onChange: (user: Config['user']) => void
  /** Fill its column (settings) instead of a short field. */
  wide?: boolean
}) {
  const { t } = useTranslation()
  const options = (users ?? [value]).map((user) => ({
    value: user.name,
    label: userLabel(t, user),
  }))
  if (!options.some((option) => option.value === value.name)) {
    options.unshift({ value: value.name, label: userLabel(t, value) })
  }
  const labelId = `${id}-label`
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <label id={labelId} htmlFor={id} className={labelClass}>
        {t('Run as')}
      </label>
      <Select
        id={id}
        value={value.name}
        options={options}
        onValueChange={(name) => {
          const user = users?.find((candidate) => candidate.name === name)
          if (user) onChange({ name: user.name, uid: user.uid, gid: user.gid })
        }}
        className={cn('w-full', !wide && 'md:max-w-[360px]')}
      />
      {submitError ? (
        <NoteLine id={`${id}-note`} note={{ level: 'error', msg: submitError }} />
      ) : null}
      {value.uid === 0 ? (
        <p className="flex items-start gap-1.5 text-cap text-st-warn">
          <AlertCircleIcon size={16} className="mt-0.5" />
          <span>
            {t(
              'admin runs the service as root, with full access to the NAS. Choose a regular user unless you need that.',
            )}
          </span>
        </p>
      ) : null}
      <p className={hintClass}>{hint}</p>
    </div>
  )
}
