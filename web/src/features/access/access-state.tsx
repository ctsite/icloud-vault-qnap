import { useTranslation } from 'react-i18next'

import type { ApiError } from '@/api/client'
import {
  AlertCircleIcon,
  LockIcon,
  PackageIcon,
  RetryIcon,
  UnplugIcon,
} from '@/components/icons/icons'
import { Main } from '@/components/shell/header'
import { Button } from '@/components/ui/button'
import { MsgText } from '@/components/ui/msg-text'
import { cn } from '@/lib/utils'

/**
 * A state that replaces the page: the QTS session ended, the user is not an
 * administrator, Container Station is stopped, QTS or the NAS does not
 * answer. What happened, what to do, and "Try again".
 */
export function AccessState({ error, onRetry }: { error: ApiError; onRetry: () => void }) {
  const { t } = useTranslation()
  const inFrame = window.top !== window.self
  let title: string
  let text: string
  let icon = <AlertCircleIcon size={28} />
  let tone: 'warn' | 'err' | 'off' = 'warn'
  let signIn = false
  let details = false
  if (error.status === 401) {
    title = t('Your QTS session has ended')
    text = inFrame
      ? t(
          'Vault for iCloud can be managed only while you are signed in to QTS as an administrator. Sign in to QTS again, then press “Try again”.',
        )
      : t(
          'Vault for iCloud can be managed only while you are signed in to QTS as an administrator. Sign in to QTS, come back to this page and press “Try again”.',
        )
    icon = <LockIcon size={28} />
    signIn = !inFrame
  } else if (error.status === 403 && error.code === 'admin_required') {
    title = t('Only for administrators')
    text = t(
      'Managing Vault for iCloud means choosing NAS folders and running a container, so only QTS administrators can do it. Sign in to QTS with an administrator account.',
    )
    icon = <LockIcon size={28} />
    tone = 'off'
  } else if (error.code === 'docker_unavailable') {
    title = t('Container Station is not running')
    text = t(
      'Vault for iCloud runs in a container on the Docker that comes with Container Station. Start Container Station in the App Center, wait until it is running, then press “Try again”.',
    )
    icon = <PackageIcon size={28} />
  } else if (error.code === 'qts_unavailable') {
    title = t("Can't confirm your sign-in right now")
    text = t('QTS did not answer the sign-in check. This usually clears up in a few seconds.')
  } else if (error.code === 'network') {
    title = t("Can't reach the NAS")
    text = t('Make sure this device and the NAS are on the same network, then press “Try again”.')
    icon = <UnplugIcon size={28} />
    tone = 'err'
  } else {
    title = t("This page can't be shown right now")
    text = ''
    tone = 'err'
    details = true
  }
  return (
    <Main narrow>
      <section
        aria-labelledby="state-title"
        className="mt-6 flex flex-col items-center gap-4 text-center md:mt-14"
      >
        <span
          className={cn(
            'grid size-16 place-items-center rounded-2xl',
            tone === 'warn' && 'bg-st-warn-bg text-st-warn',
            tone === 'err' && 'bg-st-err-bg text-st-err',
            tone === 'off' && 'bg-st-off-bg text-st-off',
          )}
        >
          {icon}
        </span>
        <h1 id="state-title" className="text-xl">
          {title}
        </h1>
        <p className="max-w-[52ch] text-body text-muted-foreground">
          {text || <MsgText msg={error.msg} />}
        </p>
        {details ? (
          <p className="text-cap text-muted-foreground">
            {t('Code: {code}', { code: error.code })}
          </p>
        ) : null}
        <div className="mt-2 flex flex-wrap justify-center gap-2.5">
          {signIn ? (
            <Button asChild variant="secondary" size="lg">
              <a href="/">{t('Sign in to QTS')}</a>
            </Button>
          ) : null}
          <Button variant="primary" size="lg" onClick={onRetry}>
            <RetryIcon />
            {t('Try again')}
          </Button>
        </div>
      </section>
    </Main>
  )
}
