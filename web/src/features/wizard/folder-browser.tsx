import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import { Trans, useTranslation } from 'react-i18next'

import { ApiError } from '@/api/client'
import { endpoints } from '@/api/endpoints'
import type { FolderListing } from '@/api/types'
import {
  CheckIcon,
  ChevronRightIcon,
  CloseIcon,
  FolderIcon,
  PlusIcon,
} from '@/components/icons/icons'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { inputClass } from '@/components/ui/input'
import { MsgText } from '@/components/ui/msg-text'
import { crumbs, normalizeFolder, shareRoot } from '@/lib/folders'
import { formatBytes } from '@/lib/format'
import { useMediaQuery } from '@/lib/hooks'
import { cn } from '@/lib/utils'

export interface FolderBrowserProps {
  /** What is being chosen ("Choose the data folder"). */
  title: string
  /** The folder chosen so far: the browser opens beside it. */
  start: string
  onChoose: (path: string) => void
  onClose: () => void
}

/**
 * Walks the shared folders under /share and chooses one.
 *
 * Keyboard: Tab reaches the location, the folders and the buttons. In the
 * list, Up and Down move between folders, Enter or Space selects one, Right
 * opens it and Left goes up a level. "Choose" takes the selected folder, or
 * the open one when none is selected. Escape closes and focus returns to the
 * button that opened it.
 *
 * Wide screens show it beside the form (as the design does); narrower ones in
 * a dialog.
 */
export function FolderBrowser(props: FolderBrowserProps) {
  const wide = useMediaQuery('(min-width: 1024px)')
  const { t } = useTranslation()
  const titleId = useId()
  if (!wide) {
    return (
      <Dialog open onOpenChange={(open) => !open && props.onClose()}>
        <DialogContent className="max-w-[480px]">
          <DialogDescription className="sr-only">
            {t('Folders under /share on the NAS')}
          </DialogDescription>
          <BrowserBody {...props} titleId={titleId} inDialog />
        </DialogContent>
      </Dialog>
    )
  }
  return (
    <Card
      as="section"
      aria-labelledby={titleId}
      className="flex min-w-0 flex-[1_1_360px] flex-col shadow-e2"
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation()
          props.onClose()
        }
      }}
    >
      <BrowserBody {...props} titleId={titleId} />
    </Card>
  )
}

/** The folders in a place; when it is gone (or not allowed), the shared folders instead. */
async function listFolders(path: string): Promise<FolderListing> {
  try {
    return await endpoints.folders(path)
  } catch (caught) {
    if (!(caught instanceof ApiError) || path === shareRoot) throw caught
    return endpoints.folders(shareRoot)
  }
}

function parentOf(path: string): string {
  const normal = normalizeFolder(path)
  const index = normal.lastIndexOf('/')
  return index > 0 ? normal.slice(0, index) : shareRoot
}

function BrowserBody({
  title,
  start,
  onChoose,
  onClose,
  titleId,
  inDialog = false,
}: FolderBrowserProps & { titleId: string; inDialog?: boolean }) {
  const { t } = useTranslation()
  const [listing, setListing] = useState<FolderListing | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const [error, setError] = useState<ApiError | null>(null)
  const [creating, setCreating] = useState(false)
  const [newName, setNewName] = useState('')
  const [newError, setNewError] = useState<ApiError | null>(null)
  const listRef = useRef<HTMLUListElement>(null)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const focusAfterLoad = useRef<'list' | 'heading' | null>('heading')

  const load = useCallback(async (path: string, select: string | null = null) => {
    try {
      const next = await listFolders(path)
      setError(null)
      setListing(next)
      setSelected(select && next.dirs.some((dir) => dir.path === select) ? select : null)
    } catch (caught) {
      if (!(caught instanceof ApiError)) throw caught
      setError(caught)
    }
  }, [])

  // Open beside the folder chosen so far, with it selected.
  useEffect(() => {
    const normal = normalizeFolder(start)
    const live = { current: true }
    listFolders(normal.startsWith(`${shareRoot}/`) ? parentOf(normal) : shareRoot).then(
      (next) => {
        if (!live.current) return
        setListing(next)
        setSelected(next.dirs.some((dir) => dir.path === normal) ? normal : null)
      },
      (caught: unknown) => {
        if (!(caught instanceof ApiError)) throw caught
        if (live.current) setError(caught)
      },
    )
    return () => {
      live.current = false
    }
  }, [start])

  // After a move, focus goes to the list (keyboard) or the heading (just opened).
  useEffect(() => {
    if (!listing || !focusAfterLoad.current) return
    const target = focusAfterLoad.current
    focusAfterLoad.current = null
    if (target === 'heading') headingRef.current?.focus()
    else {
      const first =
        listRef.current?.querySelector<HTMLButtonElement>('button[aria-pressed="true"]') ??
        listRef.current?.querySelector<HTMLButtonElement>('button[data-folder]')
      ;(first ?? headingRef.current)?.focus()
    }
  }, [listing])

  const open = (path: string, select: string | null = null) => {
    focusAfterLoad.current = 'list'
    void load(path, select)
  }

  const onListKey = (event: KeyboardEvent<HTMLButtonElement>) => {
    const buttons = Array.from(
      listRef.current?.querySelectorAll<HTMLButtonElement>('button[data-folder]') ?? [],
    )
    const index = buttons.findIndex((button) => button === document.activeElement)
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const next =
        buttons[
          Math.max(0, Math.min(buttons.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)))
        ]
      next?.focus()
    } else if (event.key === 'ArrowRight' && index >= 0) {
      event.preventDefault()
      const path = buttons[index]?.dataset.folder
      if (path) open(path)
    } else if (event.key === 'ArrowLeft' && listing?.parent) {
      event.preventDefault()
      open(listing.parent, listing.path)
    }
  }

  const createFolder = async () => {
    if (!listing) return
    const name = newName.trim()
    if (!name) return
    setNewError(null)
    try {
      const made = await endpoints.makeFolder(`${listing.path}/${name}`)
      setCreating(false)
      setNewName('')
      focusAfterLoad.current = 'list'
      await load(listing.path, made.path)
    } catch (caught) {
      if (!(caught instanceof ApiError)) throw caught
      setNewError(caught)
    }
  }

  const current = listing?.path ?? shareRoot
  const choice = selected ?? (current === shareRoot ? null : current)
  const choiceName = choice ? choice.slice(choice.lastIndexOf('/') + 1) : null
  const path = crumbs(current)

  return (
    <>
      <div className="flex items-center gap-2 pt-4 pr-4 pb-2 pl-5">
        {inDialog ? (
          <DialogTitle asChild className="text-md">
            <h2 ref={headingRef} tabIndex={-1} className="flex-1 text-md outline-none">
              {title}
            </h2>
          </DialogTitle>
        ) : (
          <h2 id={titleId} ref={headingRef} tabIndex={-1} className="flex-1 text-md outline-none">
            {title}
          </h2>
        )}
        <Button variant="ghost" size="icon-sm" aria-label={t('Close')} onClick={onClose}>
          <CloseIcon size={16} />
        </Button>
      </div>
      <nav aria-label={t('Current location')} className="px-5 pb-2.5 text-sm">
        <ol className="flex flex-wrap items-center gap-1">
          {path.map((crumb, index) => (
            <li key={crumb.path} className="flex items-center gap-1">
              {index > 0 ? <ChevronRightIcon size={16} className="text-faint-foreground" /> : null}
              {index === path.length - 1 ? (
                <span aria-current="location" className="break-all">
                  {crumb.name}
                </span>
              ) : (
                <button
                  type="button"
                  className="rounded-sm break-all text-primary underline underline-offset-[3px] max-md:min-h-11 max-md:min-w-11"
                  onClick={() => open(crumb.path, path[index + 1]?.path ?? null)}
                >
                  {crumb.name}
                </button>
              )}
            </li>
          ))}
        </ol>
      </nav>
      <div className="border-y border-border p-1.5">
        {error ? (
          <p role="alert" className="px-3 py-3 text-sm text-st-err">
            <MsgText msg={error.msg} />
          </p>
        ) : !listing ? (
          <p role="status" className="px-3 py-3 text-sm text-muted-foreground">
            {t('Loading…')}
          </p>
        ) : listing.dirs.length === 0 ? (
          <p className="px-3 py-3 text-sm text-muted-foreground">
            {t('No folders here. Choose this one, or make a new one.')}
          </p>
        ) : (
          <ul
            ref={listRef}
            aria-label={t('Folders in {name}', { name: path.at(-1)?.name ?? 'share' })}
            className="flex max-h-[min(320px,45dvh)] flex-col gap-0.5 overflow-y-auto"
          >
            {listing.dirs.map((dir) => {
              const isSelected = selected === dir.path
              return (
                <li key={dir.path} className="flex items-stretch gap-0.5">
                  <button
                    type="button"
                    data-folder={dir.path}
                    aria-pressed={isSelected}
                    disabled={!dir.selectable}
                    onClick={() => setSelected(isSelected ? null : dir.path)}
                    onDoubleClick={() => open(dir.path)}
                    onKeyDown={onListKey}
                    className={cn(
                      'flex min-h-11 min-w-0 flex-1 items-center gap-2.5 rounded-[12px] px-2.5 text-left text-sm',
                      isSelected
                        ? 'bg-primary-soft font-semibold text-primary-soft-foreground'
                        : 'hover:bg-muted',
                    )}
                  >
                    <FolderIcon className={isSelected ? undefined : 'text-muted-foreground'} />
                    <span className="min-w-0 flex-1 break-all">{dir.name}</span>
                    {isSelected ? <CheckIcon size={16} /> : null}
                  </button>
                  <button
                    type="button"
                    aria-label={t('Open {name}', { name: dir.name })}
                    onClick={() => open(dir.path)}
                    className="grid min-h-11 w-11 flex-none place-items-center rounded-[12px] text-faint-foreground hover:bg-muted"
                  >
                    <ChevronRightIcon size={16} />
                  </button>
                </li>
              )
            })}
          </ul>
        )}
      </div>
      <div className="flex flex-col gap-3 px-5 pt-3.5 pb-[18px]">
        <p className="text-cap text-muted-foreground">
          <Trans
            i18nKey="Only shared folders under <mono>/share</mono> can be chosen; system folders are not listed."
            components={{ mono: <span className="mono" /> }}
          />
          {listing?.freeBytes != null ? (
            <> {t('This volume has {size} free.', { size: formatBytes(listing.freeBytes) })}</>
          ) : null}
        </p>
        {creating ? (
          <form
            className="flex flex-col gap-1.5"
            onSubmit={(event) => {
              event.preventDefault()
              void createFolder()
            }}
          >
            <label htmlFor={`${titleId}-new`} className="text-cap font-semibold">
              {t('New folder in {name}', { name: path.at(-1)?.name ?? 'share' })}
            </label>
            <div className="flex gap-2">
              <input
                id={`${titleId}-new`}
                value={newName}
                // The field appears because the person asked for it.
                // eslint-disable-next-line jsx-a11y-x/no-autofocus
                autoFocus
                aria-invalid={newError ? true : undefined}
                aria-describedby={newError ? `${titleId}-new-error` : undefined}
                onChange={(event) => setNewName(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') {
                    event.stopPropagation()
                    setCreating(false)
                  }
                }}
                className={cn(inputClass, 'h-10 md:h-9')}
              />
              <Button type="submit" size="sm" disabled={!newName.trim() || current === shareRoot}>
                {t('Create')}
              </Button>
            </div>
            {newError ? (
              <p id={`${titleId}-new-error`} className="text-cap text-st-err">
                <MsgText msg={newError.fields.path ?? newError.msg} />
              </p>
            ) : null}
            {current === shareRoot ? (
              <p className="text-cap text-muted-foreground">
                {t('Open a shared folder first, then make the new folder inside it.')}
              </p>
            ) : null}
          </form>
        ) : null}
        <div className="flex flex-wrap gap-2">
          {!creating ? (
            <Button variant="ghost" size="sm" onClick={() => setCreating(true)}>
              <PlusIcon size={16} />
              {t('New folder')}
            </Button>
          ) : null}
          <Button
            variant="primary"
            size="sm"
            className="ml-auto"
            disabled={!choice}
            onClick={() => choice && onChoose(choice)}
          >
            {choiceName ? t('Choose “{name}”', { name: choiceName }) : t('Choose a folder')}
          </Button>
        </div>
      </div>
    </>
  )
}
