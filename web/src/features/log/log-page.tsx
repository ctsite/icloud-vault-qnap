import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ApiError, fetchFile } from '@/api/client'
import { endpoints } from '@/api/endpoints'
import type { LogLine } from '@/api/types'
import { DownloadIcon } from '@/components/icons/icons'
import { Main } from '@/components/shell/header'
import { LogView } from '@/components/shell/log-view'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { MsgText } from '@/components/ui/msg-text'
import { SegmentedControl } from '@/components/ui/segmented'
import { downloadText } from '@/lib/clipboard'
import { useDocumentVisible } from '@/lib/hooks'

/** The container's log: the last lines or only the errors, and the whole log as a file. */
export function LogPage() {
  const { t } = useTranslation()
  const [filter, setFilter] = useState<'all' | 'errors'>('all')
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
      endpoints.logs(200, filter === 'errors', controller.signal).then(
        (logs) => setLoaded({ filter, lines: logs.lines, truncated: logs.truncated }),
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
  }, [filter, visible])
  const [downloading, setDownloading] = useState(false)
  const [downloadError, setDownloadError] = useState<ApiError | null>(null)
  // Lines of the other choice are not shown while this one loads.
  const lines = loaded?.filter === filter ? loaded.lines : null
  const truncated = loaded?.filter === filter && loaded.truncated
  return (
    <Main>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
        <div className="flex min-w-0 flex-[1_1_320px] flex-col gap-1">
          <h1 className="text-xl">{t('Log')}</h1>
          <p className="text-sm text-muted-foreground">
            {t(
              'What Vault for iCloud writes as it runs, newest last. It is the same log Docker keeps for the container.',
            )}
          </p>
        </div>
        <SegmentedControl
          aria-label={t('Which lines')}
          value={filter}
          onValueChange={setFilter}
          options={[
            { value: 'all', label: t('Last 200 lines') },
            { value: 'errors', label: t('Errors only') },
          ]}
        />
        <Button
          variant="secondary"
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
      <Card as="section" aria-label={t('Container log')} className="flex flex-col gap-3 p-4 md:p-5">
        <LogView
          label={t('Container log')}
          lines={(lines ?? []).map((line) => ({
            time: line.time,
            text: line.text,
            level: line.level,
          }))}
          empty={
            lines === null
              ? t('Loading…')
              : filter === 'errors'
                ? t('No errors or warnings in the last lines')
                : undefined
          }
          className="min-h-[320px]"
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
    </Main>
  )
}
