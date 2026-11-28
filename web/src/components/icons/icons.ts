// Line icons on a 24-unit grid, 1.75 stroke, round caps and joins, the same
// set as the Vault for iCloud website. No Apple glyphs.

import { createIcon } from './icon'

export const CheckCircleIcon = createIcon(
  'CheckCircle',
  'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM8 12.3l2.8 2.8 5.4-5.6',
)
/** Two arrows chasing each other: check again, recreate. */
export const SyncIcon = createIcon(
  'Sync',
  'M19.5 9A8 8 0 0 0 5.2 7.2L4 8.5M4.5 15a8 8 0 0 0 14.3 1.8l1.2-1.3M4 4v4.5h4.5M20 20v-4.5h-4.5',
)
export const KeyIcon = createIcon(
  'Key',
  'M8,11a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM10.9 12.1L20 3M16 7l3 3M14 9l2 2',
)
export const AlertCircleIcon = createIcon(
  'AlertCircle',
  'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7.5v5.5M12 16.4h.01',
)
export const InfoCircleIcon = createIcon(
  'InfoCircle',
  'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 11v5.5M12 7.8h.01',
)
export const CheckIcon = createIcon('Check', 'M5,12.5l4.5 4.5L19 7.5')
export const PlusIcon = createIcon('Plus', 'M12 5v14M5 12h14')
export const CloseIcon = createIcon('Close', 'M6,6l12 12M18 6L6 18')
export const ChevronDownIcon = createIcon('ChevronDown', 'M6,9.5l6 6 6-6')
export const ChevronRightIcon = createIcon('ChevronRight', 'M9,5.5l6.5 6.5L9 18.5')
export const ChevronLeftIcon = createIcon('ChevronLeft', 'M15 5.5L8.5 12l6.5 6.5')
export const ArrowRightIcon = createIcon('ArrowRight', 'M5,12h14M13 6l6 6-6 6')
export const ArrowLeftIcon = createIcon('ArrowLeft', 'M19 12H5M11 6l-6 6 6 6')
export const CopyIcon = createIcon(
  'Copy',
  'M10 8h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-8a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2zM16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2',
)
export const PauseIcon = createIcon('Pause', 'M8.5 5v14M15.5 5v14')
/** One arrow turning back: restart, roll back. */
export const RetryIcon = createIcon('Retry', 'M4,12a8 8 0 1 0 2.4-5.7L4 8.5M4 4v4.5h4.5')
export const PlayIcon = createIcon('Play', 'M8,5.5v13l10.5-6.5z', { solid: true })
export const FolderIcon = createIcon(
  'Folder',
  'M3,7.5A1.5 1.5 0 0 1 4.5 6h4.2l2 2h8.8A1.5 1.5 0 0 1 21 9.5v8a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z',
)
export const LockIcon = createIcon(
  'Lock',
  'M7.5 10.5h9a2.5 2.5 0 0 1 2.5 2.5v5.5a2.5 2.5 0 0 1-2.5 2.5h-9A2.5 2.5 0 0 1 5 18.5V13a2.5 2.5 0 0 1 2.5-2.5zM8 10.5V8a4 4 0 0 1 8 0v2.5',
)
export const ExternalLinkIcon = createIcon(
  'ExternalLink',
  'M14 4h6v6M20 4l-9 9M18 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4',
)
/** A box: the folders that stay. */
export const PackageIcon = createIcon(
  'Package',
  'M4.5 4h15A1.5 1.5 0 0 1 21 5.5v2A1.5 1.5 0 0 1 19.5 9h-15A1.5 1.5 0 0 1 3 7.5v-2A1.5 1.5 0 0 1 4.5 4zM5 9v9.5A1.5 1.5 0 0 0 6.5 20h11a1.5 1.5 0 0 0 1.5-1.5V9M10 13h4',
)
export const DownloadIcon = createIcon('Download', 'M12 4v11M7 10.5l5 5 5-5M5 20h14')
export const ServerIcon = createIcon(
  'Server',
  'M5,13h14a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2zM5 13l2.5-8h9L19 13M7 16.5h.01',
)
export const TrashIcon = createIcon(
  'Trash',
  'M4,7h16M9 7V4.5h6V7M6 7l1 12.5A1.5 1.5 0 0 0 8.5 21h7a1.5 1.5 0 0 0 1.5-1.5L18 7M10 11v6M14 11v6',
)
/** Signal lost: the NAS does not answer. */
export const UnplugIcon = createIcon(
  'Unplug',
  'M9,3v4M15 3v4M6 7h12v3.5a6 6 0 0 1-12 0zM12 16.5V21M3 3l18 18',
)
export const ClockIcon = createIcon('Clock', 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7.5V12l3 2')
/** A place on a map: where something is kept. */
export const PinIcon = createIcon(
  'Pin',
  'M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11zM12 7.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z',
)
export const GlobeIcon = createIcon(
  'Globe',
  'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM3.5 9h17M3.5 15h17M12 3c-2.4 2.5-3.6 5.5-3.6 9s1.2 6.5 3.6 9M12 3c2.4 2.5 3.6 5.5 3.6 9s-1.2 6.5-3.6 9',
)
export const ShieldIcon = createIcon(
  'Shield',
  'M12 3l7.5 3v5.5c0 4.6-3.2 8.2-7.5 9.5-4.3-1.3-7.5-4.9-7.5-9.5V6z',
)
/** Back to what it was. */
export const UndoIcon = createIcon('Undo', 'M9,14L4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3')
export const StopIcon = createIcon('Stop', 'M7,7h10v10H7z')
