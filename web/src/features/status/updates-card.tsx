import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ApiError } from '@/api/client'
import { endpoints } from '@/api/endpoints'
import type { Updates, UpgradeTarget } from '@/api/types'
import { navigate } from '@/app/route'
import { usePage } from '@/app/state'
import { ArrowRightIcon, SyncIcon } from '@/components/icons/icons'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { MsgText } from '@/components/ui/msg-text'
import { productName } from '@/i18n'
import { formatDay, formatWhen } from '@/lib/format'
import { downtime } from '@/lib/network'
import { planUpdates } from '@/lib/updates'
import { cn } from '@/lib/utils'

/** How old the last check may be before the page asks GitHub again by itself. */
const staleAfter = 6 * 3_600_000

/**
 * The two things that can be upgraded, the package and the service, with
 * their versions, and "Upgrade everything" in the right order when the new
 * service needs a newer package.
 */
export function UpdatesCard() {
  const { t } = useTranslation()
  const { session, service, refresh } = usePage()
  const [updates, setUpdates] = useState<Updates | null>(null)
  const [checking, setChecking] = useState(false)
  const [starting, setStarting] = useState<UpgradeTarget | null>(null)
  const [error, setError] = useState<ApiError | null>(null)

  const check = useCallback(async () => {
    setChecking(true)
    try {
      setUpdates(await endpoints.checkUpdates())
    } catch (caught) {
      if (!(caught instanceof ApiError)) throw caught
      setError(caught)
    } finally {
      setChecking(false)
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    void endpoints.updates().then(
      (loaded) => {
        if (cancelled) return
        setUpdates(loaded)
        const checked = loaded.checkedAt ? Date.parse(loaded.checkedAt) : 0
        if (Date.now() - checked > staleAfter) void check()
      },
      (caught: unknown) => {
        if (!(caught instanceof ApiError)) throw caught
        if (!cancelled) setError(caught)
      },
    )
    return () => {
      cancelled = true
    }
  }, [check])

  const upgrade = async (target: UpgradeTarget) => {
    setStarting(target)
    setError(null)
    try {
      const started = await endpoints.upgrade(target)
      navigate({ name: 'job', id: started.jobId })
      await refresh()
    } catch (caught) {
      if (!(caught instanceof ApiError)) throw caught
      setError(caught)
      if (caught.code === 'busy' && typeof caught.details.jobId === 'string') {
        navigate({ name: 'job', id: caught.details.jobId })
      }
    } finally {
      setStarting(null)
    }
  }

  const plan = updates ? planUpdates(updates, session.manager.supportedImages) : null
  const wait = downtime(t, service.config?.network ?? null, 'upgrade')
  const pending = starting !== null

  return (
    <Card
      as="section"
      aria-labelledby="updates-title"
      aria-busy={!updates}
      className="flex flex-col"
    >
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 pt-[18px] pb-3.5 md:px-6">
        <h2 id="updates-title" className="flex items-center gap-2.5 text-lg">
          {t('Updates')}
          {plan ? (
            plan.count > 0 ? (
              <Badge variant="brand" className="tabular-nums">
                {t('{count} to upgrade', { count: plan.count })}
              </Badge>
            ) : (
              <Badge>{t('Up to date')}</Badge>
            )
          ) : null}
        </h2>
        <div className="ml-auto flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="text-cap text-muted-foreground tabular-nums" aria-live="polite">
            {checking
              ? t('Checking…')
              : updates?.checkedAt
                ? t('Last checked: {when}', { when: formatWhen(updates.checkedAt) })
                : t('Not checked yet')}
          </span>
          <Button variant="ghost" size="sm" disabled={checking} onClick={() => void check()}>
            <SyncIcon size={16} />
            {t('Check now')}
          </Button>
        </div>
      </div>
      {updates?.error ? (
        <p
          className="border-t border-border px-5 py-2.5 text-cap text-st-warn md:px-6"
          role="status"
        >
          {t("Couldn't check for updates:")} <MsgText msg={updates.error} />
        </p>
      ) : null}
      {updates && plan ? (
        <ol className="flex flex-col border-t border-border">
          <UpdateRow
            order={plan.packageFirst ? 1 : null}
            title={t('Package')}
            subtitle={t('This page itself')}
            current={updates.package.current}
            next={plan.package?.version ?? null}
            publishedAt={plan.package?.publishedAt ?? null}
            notesUrl={plan.package?.notesUrl ?? null}
            action={
              plan.count === 2 ? (
                <Button disabled={pending} onClick={() => void upgrade('package')}>
                  {t('Upgrade the package only')}
                </Button>
              ) : null
            }
          />
          <UpdateRow
            order={plan.packageFirst ? 2 : null}
            title={productName}
            subtitle={t('The photo website and its syncs')}
            current={updates.service.current}
            next={plan.service?.version ?? null}
            publishedAt={plan.service?.publishedAt ?? null}
            notesUrl={plan.service?.notesUrl ?? null}
            action={
              plan.service && (plan.count === 2 || plan.serviceBlocked) ? (
                <span className="flex flex-col items-end gap-1">
                  <Button
                    disabled={pending || plan.packageFirst || plan.serviceBlocked}
                    aria-describedby={plan.requiredPackage ? 'needs-package' : undefined}
                    onClick={() => void upgrade('service')}
                  >
                    {t('Upgrade the service only')}
                  </Button>
                  {plan.requiredPackage ? (
                    <span id="needs-package" className="text-cap font-semibold text-st-warn">
                      {plan.serviceBlocked
                        ? t('Needs package {version}, which is not out yet', {
                            version: plan.requiredPackage,
                          })
                        : t('Needs package {version} first', { version: plan.requiredPackage })}
                    </span>
                  ) : null}
                </span>
              ) : null
            }
          />
        </ol>
      ) : (
        <p className="border-t border-border px-5 py-5 text-sm text-muted-foreground md:px-6">
          {t('Checking for updates…')}
        </p>
      )}
      {plan && plan.count > 0 && !(plan.count === 1 && plan.serviceBlocked) ? (
        <div className="flex flex-wrap items-center gap-x-6 gap-y-3.5 rounded-b-2xl border-t border-border bg-muted px-5 py-[18px] md:px-6">
          <p className="min-w-0 flex-[1_1_420px] text-sm">
            {plan.count === 2
              ? t(
                  'Upgrade everything goes in order: first the package, and this page reloads itself while the website keeps working; then Vault for iCloud, unavailable for about {duration}, which switches back to {version} by itself if the new version does not start properly. The address does not change.',
                  {
                    version: updates?.service.current ?? '',
                    duration: wait,
                  },
                )
              : plan.service
                ? t(
                    'Vault for iCloud is unavailable for about {duration} while it upgrades. If the new version does not start properly, {version} comes back by itself. The address does not change.',
                    {
                      version: updates?.service.current ?? '',
                      duration: wait,
                    },
                  )
                : t('Upgrading the package reloads this page; Vault for iCloud keeps running.')}
          </p>
          <Button
            variant="secondary"
            disabled={pending}
            onClick={() =>
              void upgrade(plan.count === 2 ? 'all' : plan.service ? 'service' : 'package')
            }
          >
            {plan.count === 2
              ? t('Upgrade everything')
              : plan.service
                ? t('Upgrade the service')
                : t('Upgrade the package')}
          </Button>
        </div>
      ) : null}
      {error && !error.fatal ? (
        <p role="alert" className="border-t border-border px-5 py-3 text-cap text-st-err md:px-6">
          <MsgText msg={error.msg} />
        </p>
      ) : null}
    </Card>
  )
}

function UpdateRow({
  order,
  title,
  subtitle,
  current,
  next,
  publishedAt,
  notesUrl,
  action,
}: {
  order: number | null
  title: string
  subtitle: string
  current: string
  next: string | null
  publishedAt: string | null
  notesUrl: string | null
  action: React.ReactNode
}) {
  const { t } = useTranslation()
  return (
    <li className="flex flex-wrap items-center gap-x-5 gap-y-3 border-border px-5 py-[18px] not-first:border-t md:px-6">
      {order ? (
        <span
          aria-hidden="true"
          className="grid size-7 flex-none place-items-center rounded-full bg-primary text-[13px] font-bold text-primary-foreground tabular-nums"
        >
          {order}
        </span>
      ) : null}
      <div className="min-w-0 flex-[1_1_220px]">
        <h3 className="text-md">
          {order ? (
            <>
              <span className="sr-only">{t('Step {step}: {title}', { step: order, title })}</span>
              <span aria-hidden="true">{title}</span>
            </>
          ) : (
            title
          )}
        </h3>
        <p className="text-cap text-muted-foreground">{subtitle}</p>
      </div>
      {next ? (
        <p className="flex flex-[0_1_auto] items-baseline gap-2.5 tabular-nums">
          <span className="sr-only">{t('From {current} to {next}', { current, next })}</span>
          <span aria-hidden="true" className="text-lg font-medium text-muted-foreground">
            {current}
          </span>
          <ArrowRightIcon size={18} className="self-center text-primary" />
          <span aria-hidden="true" className="text-lg">
            {next}
          </span>
        </p>
      ) : (
        <p className="flex flex-[0_1_auto] items-baseline gap-2.5 tabular-nums">
          <span className="text-lg font-medium">{current}</span>
          <span className="text-cap text-muted-foreground">{t('Up to date')}</span>
        </p>
      )}
      {next && publishedAt ? (
        <span className={cn('flex flex-[0_1_180px] flex-col')}>
          <span className="text-cap text-muted-foreground tabular-nums">
            {t('Released {date}', { date: formatDay(publishedAt) })}
          </span>
          {notesUrl ? (
            <a
              className="w-fit text-cap text-primary underline underline-offset-[3px]"
              href={notesUrl}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={t("What's new in {title} {version}", { title, version: next })}
            >
              {t("What's new")}
            </a>
          ) : null}
        </span>
      ) : null}
      {action}
    </li>
  )
}
