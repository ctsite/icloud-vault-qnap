import { Switch } from 'radix-ui'
import { useTranslation } from 'react-i18next'

import type { Config, ExtraFolder, Msg, NasUser } from '@/api/types'

import { userLabel, type FieldNote } from './checks'

import {
  AlertCircleIcon,
  CheckCircleIcon,
  FolderIcon,
  GlobeIcon,
  LockIcon,
  SyncIcon,
  TrashIcon,
} from '@/components/icons/icons'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { hintClass, labelClass } from '@/components/ui/field'
import { inputClass } from '@/components/ui/input'
import { MsgText } from '@/components/ui/msg-text'
import { Select } from '@/components/ui/select'
import { cn } from '@/lib/utils'

/** A line under a field: what a check found, in its colour. */
export function NoteLine({ id, note }: { id: string; note: FieldNote }) {
  const Icon =
    note.level === 'error' || note.level === 'warning'
      ? AlertCircleIcon
      : note.level === 'checking'
        ? SyncIcon
        : CheckCircleIcon
  return (
    <p
      id={id}
      className={cn(
        'flex items-start gap-1.5 text-cap',
        note.level === 'error' && 'text-st-err',
        note.level === 'warning' && 'text-st-warn',
        note.level === 'info' && 'text-st-ok',
        note.level === 'checking' && 'text-muted-foreground',
      )}
    >
      <Icon size={16} className="mt-0.5 flex-none" />
      <span>
        <MsgText msg={note.msg} />
      </span>
    </p>
  )
}

/** A folder of the NAS: its path, typed or chosen in the browser, and what the checks say. */
export function FolderPathField({
  id,
  label,
  hideLabel = false,
  value,
  note,
  browsing,
  onChange,
  onBlur,
  onBrowse,
  placeholder,
}: {
  id: string
  label: string
  hideLabel?: boolean
  value: string
  note?: FieldNote | null
  browsing: boolean
  onChange: (value: string) => void
  onBlur?: () => void
  onBrowse: () => void
  placeholder?: string
}) {
  const { t } = useTranslation()
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <label htmlFor={id} className={hideLabel ? 'sr-only' : labelClass}>
        {label}
      </label>
      <div className="flex min-w-0 items-stretch">
        <input
          id={id}
          value={value}
          spellCheck={false}
          autoComplete="off"
          placeholder={placeholder}
          aria-invalid={note?.level === 'error' ? true : undefined}
          aria-describedby={note ? `${id}-note` : undefined}
          onChange={(event) => onChange(event.target.value)}
          onBlur={onBlur}
          className={cn(
            inputClass,
            'rounded-r-none font-mono text-[14px] md:rounded-r-none md:text-[14px]',
            browsing && 'border-primary shadow-[0_0_0_1px_var(--primary)]',
          )}
        />
        <Button
          className="h-auto min-w-12 flex-none rounded-l-none rounded-r-[10px] border-l-0 border-input bg-muted px-3 md:min-w-0 md:px-4"
          aria-expanded={browsing}
          aria-label={t('Choose folder: {label}', { label })}
          onClick={onBrowse}
        >
          <FolderIcon size={16} />
          <span className="max-sm:sr-only">{t('Choose folder')}</span>
        </Button>
      </div>
      {note ? <NoteLine id={`${id}-note`} note={note} /> : null}
    </div>
  )
}

/** A section of a card: its name, what it is for, and its fields. */
export function FolderSection({
  title,
  text,
  children,
  className,
  titleAddon,
}: {
  title: string
  text?: string
  children: React.ReactNode
  className?: string
  titleAddon?: React.ReactNode
}) {
  return (
    <div className={cn('flex flex-col gap-3 px-4 py-4 md:px-5', className)}>
      <div className="flex flex-col gap-0.5">
        <h3 className="flex flex-wrap items-center gap-2 text-[15px] leading-6 font-semibold">
          {title}
          {titleAddon}
        </h3>
        {text ? <p className="text-cap text-muted-foreground">{text}</p> : null}
      </div>
      {children}
    </div>
  )
}

/** What the HTTPS certificate folder means: three sentences when it is filled in, one when it is empty. */
export function CertificateNotes({ filled }: { filled: boolean }) {
  const { t } = useTranslation()
  if (!filled) {
    return (
      <p className={hintClass}>
        {t(
          "HTTPS and its certificate files are set on Vault for iCloud's website; this only lets it read the certificate. A certificate in the tls subfolder of the data folder is readable already; leave this empty then.",
        )}
      </p>
    )
  }
  return (
    <ul className="m-0 flex list-none flex-col gap-2 p-0 text-cap">
      <li className="flex items-start gap-2.5">
        <LockIcon size={16} className="mt-0.5 flex-none text-muted-foreground" />
        <span>{t('Vault for iCloud can only read this folder, not change the files in it.')}</span>
      </li>
      <li className="flex items-start gap-2.5">
        <FolderIcon size={16} className="mt-0.5 flex-none text-muted-foreground" />
        <span>{t('Inside Vault for iCloud, this folder is /certs.')}</span>
      </li>
      <li className="flex items-start gap-2.5">
        <GlobeIcon size={16} className="mt-0.5 flex-none text-muted-foreground" />
        <span>
          {t(
            "HTTPS is turned on on Vault for iCloud's website: Settings › System › Network and HTTPS, where the certificate and key files are chosen from /certs.",
          )}
        </span>
      </li>
    </ul>
  )
}

/** One other folder: on the NAS, its place inside Vault for iCloud, read-only. */
export function ExtraFolderEditor({
  idPrefix,
  index,
  folder,
  note,
  placeNote,
  lockReadOnly,
  added,
  browsing,
  onChange,
  onRemove,
  onBrowse,
}: {
  idPrefix: string
  index: number
  folder: ExtraFolder
  note: FieldNote | null
  placeNote: FieldNote | null
  /** A link out of the shared folders: read-only, always. */
  lockReadOnly: boolean
  added: boolean
  browsing: boolean
  onChange: (folder: ExtraFolder) => void
  onRemove: () => void
  onBrowse: () => void
}) {
  const { t } = useTranslation()
  const id = `${idPrefix}-extra-${index}`
  const readOnly = folder.readOnly || lockReadOnly
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <h3 className="text-[15px] leading-6 font-semibold">{t('Other folder')}</h3>
        {added ? <Badge variant="brand">{t('New')}</Badge> : null}
        <Button
          variant="ghost"
          size="icon-sm"
          className="ml-auto"
          aria-label={t('Remove other folder {number}', { number: index + 1 })}
          onClick={onRemove}
        >
          <TrashIcon size={18} />
        </Button>
      </div>
      <FolderPathField
        id={`${id}-host`}
        label={t('Folder on the NAS')}
        value={folder.host}
        note={note}
        browsing={browsing}
        onChange={(host) => onChange({ ...folder, host })}
        onBrowse={onBrowse}
      />
      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${id}-place`} className={labelClass}>
          {t('Place inside Vault for iCloud')}
        </label>
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2.5">
          <input
            id={`${id}-place`}
            value={folder.container}
            spellCheck={false}
            autoComplete="off"
            aria-invalid={placeNote?.level === 'error' ? true : undefined}
            aria-describedby={`${id}-place-hint${placeNote ? ` ${id}-place-note` : ''}`}
            onChange={(event) => onChange({ ...folder, container: event.target.value })}
            className={cn(inputClass, 'font-mono md:w-[260px]')}
          />
          <span className="inline-flex items-center gap-2.5 text-sm">
            <Switch.Root
              id={`${id}-ro`}
              checked={readOnly}
              disabled={lockReadOnly}
              onCheckedChange={(value) => onChange({ ...folder, readOnly: value })}
              aria-describedby={`${id}-ro-hint`}
              className={cn(
                'relative inline-flex h-7 w-12 flex-none items-center rounded-full bg-muted-2 p-0.5 transition-colors',
                'data-[state=checked]:bg-primary disabled:opacity-60',
                'max-md:h-11 max-md:w-14 max-md:px-1',
              )}
            >
              <Switch.Thumb className="block size-6 rounded-full bg-card shadow-e1 transition-transform data-[state=checked]:translate-x-5 max-md:data-[state=checked]:translate-x-6" />
            </Switch.Root>
            <label htmlFor={`${id}-ro`} className="font-semibold">
              {t('Read-only')}
            </label>
          </span>
          <span id={`${id}-ro-hint`} className="text-cap text-muted-foreground">
            {readOnly
              ? t('Vault for iCloud can only read it, not change the files in it.')
              : t('Vault for iCloud can also change the files in it.')}
          </span>
        </div>
        {placeNote ? <NoteLine id={`${id}-place-note`} note={placeNote} /> : null}
        <p id={`${id}-place-hint`} className={hintClass}>
          {t('Commands run inside the container read it from this place.')}
        </p>
      </div>
    </div>
  )
}

export function UserField({
  id,
  users,
  value,
  error,
  onChange,
  hideLabel = false,
}: {
  id: string
  users: NasUser[] | null
  value: Config['user']
  error?: Msg | null
  onChange: (user: Config['user']) => void
  hideLabel?: boolean
}) {
  const { t } = useTranslation()
  const options = (users ?? [value]).map((user) => ({
    value: user.name,
    label: userLabel(t, user),
  }))
  if (!options.some((option) => option.value === value.name)) {
    options.unshift({ value: value.name, label: userLabel(t, value) })
  }
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <label htmlFor={id} className={hideLabel ? 'sr-only' : labelClass}>
        {t('Run as')}
      </label>
      <Select
        id={id}
        value={value.name}
        options={options}
        aria-invalid={error ? true : undefined}
        onValueChange={(name) => {
          const user = users?.find((candidate) => candidate.name === name)
          if (user) onChange({ name: user.name, uid: user.uid, gid: user.gid })
        }}
        className="w-full md:max-w-[360px]"
      />
      {error ? <NoteLine id={`${id}-note`} note={{ level: 'error', msg: error }} /> : null}
      {value.uid === 0 ? (
        <p className="flex items-start gap-1.5 text-cap text-st-warn">
          <AlertCircleIcon size={16} className="mt-0.5 flex-none" />
          <span>
            {t(
              'admin runs the service as root, with full access to the NAS. Choose a regular user unless you need that.',
            )}
          </span>
        </p>
      ) : null}
    </div>
  )
}
