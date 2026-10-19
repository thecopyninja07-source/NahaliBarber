'use client';

/**
 * ApiStatusBar — tells the user WHY the console might be showing stale or
 * missing data, instead of letting it look like a quiet day at the shop.
 *
 * Rendered by PortalShell so every console page gets it. Four distinct
 * situations get four distinct messages, because "something went wrong" is
 * useless when the real answer is "you're offline" or "you're rate-limited".
 */

import { useEffect, useState } from 'react';
import { useApiStatus, type ApiFailureKind } from '@/lib/apiStatus';
// Subscribing to the write store too: `api.remountBlocked` is computed during
// render, so this re-render is what keeps it in sync with pending writes.
import { useWriteNotices } from '@/lib/writeFeedback';
import { useI18n } from '@/lib/i18n';
// The retry countdown is a count of seconds, and Arabic changes the word with
// it (ثانية واحدة · ثانيتان · ثوانٍ), so it goes through the ladder.
import { counted } from '@/lib/duration';
import { IconAlert, IconRefresh, IconX } from '@/components/icons';

const TONE: Record<ApiFailureKind, string> = {
  offline:
    'border-slate-200 bg-slate-50 text-slate-700 dark:border-slate-400/20 dark:bg-slate-400/10 dark:text-slate-100',
  unreachable:
    'border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-400/25 dark:bg-amber-400/10 dark:text-amber-100',
  throttled:
    'border-orange-200 bg-orange-50 text-orange-900 dark:border-orange-400/25 dark:bg-orange-400/10 dark:text-orange-100',
  server:
    'border-rose-200 bg-rose-50 text-rose-900 dark:border-rose-400/25 dark:bg-rose-400/10 dark:text-rose-100',
};

const TILE: Record<ApiFailureKind, string> = {
  offline: 'bg-slate-200/80 text-slate-600 dark:bg-slate-400/20 dark:text-slate-100',
  unreachable: 'bg-amber-200/70 text-amber-800 dark:bg-amber-400/20 dark:text-amber-100',
  throttled: 'bg-orange-200/70 text-orange-800 dark:bg-orange-400/20 dark:text-orange-100',
  server: 'bg-rose-200/70 text-rose-800 dark:bg-rose-400/20 dark:text-rose-100',
};

const TITLE_KEY: Record<ApiFailureKind, string> = {
  offline: 'api.offlineTitle',
  unreachable: 'api.unreachableTitle',
  throttled: 'api.throttledTitle',
  server: 'api.serverTitle',
};

const SUB_KEY: Record<ApiFailureKind, string> = {
  offline: 'api.offlineSub',
  unreachable: 'api.unreachableSub',
  throttled: 'api.throttledSub',
  server: 'api.serverSub',
};

export default function ApiStatusBar() {
  const api = useApiStatus();
  // Re-renders this banner whenever a write lands or is resolved.
  useWriteNotices();
  const { t } = useI18n();

  // Only tick while a rate-limit window is actually counting down.
  const counting = api.kind === 'throttled' && api.retryAt !== null;
  const [now, setNow] = useState(0);

  const deadline = counting ? api.retryAt ?? 0 : 0;

  useEffect(() => {
    if (!deadline || deadline <= Date.now()) return;

    setNow(Date.now());
    const interval = setInterval(() => setNow(Date.now()), 1000);

    // A guaranteed re-render at the deadline: browsers throttle background
    // intervals, and without this a stale `now` would leave the button locked
    // after the window had actually passed.
    const settle = setTimeout(
      () => setNow(Date.now()),
      Math.max(0, deadline - Date.now()) + 300
    );

    return () => {
      clearInterval(interval);
      clearTimeout(settle);
    };
  }, [deadline]);

  if (!api.visible || !api.kind) return null;

  const kind = api.kind;
  // The lock uses the real clock; `now` only drives the countdown's digits, so
  // a throttled timer can misreport the number but never wedge the button.
  // (Reading the clock during render trips react-hooks/purity, whose hazard is
  // a hydration mismatch — impossible here, since the banner renders nothing
  // until a request has already failed on the client.)
  // eslint-disable-next-line react-hooks/purity -- deliberate: the lock must not depend on a timer firing
  const waitLocked = kind === 'throttled' && !!api.retryAt && api.retryAt > Date.now();
  // eslint-disable-next-line react-hooks/purity -- falls back to the real clock until the first tick
  const clock = now || Date.now();
  const secondsLeft = api.retryAt ? Math.max(0, Math.ceil((api.retryAt - clock) / 1000)) : 0;

  const actionLabel = api.retrying
    ? t('api.retrying')
    : waitLocked
      ? counted(t, 'api.tryIn', secondsLeft)
      : t('api.retry');

  return (
    <div
      role="status"
      aria-live="polite"
      className={`mb-4 flex flex-wrap items-start gap-x-3 gap-y-2 rounded-2xl border px-3.5 py-3 shadow-sm animate-[fade-up_0.35s_cubic-bezier(0.22,1,0.36,1)_both] ${TONE[kind]}`}
    >
      <span
        className={`mt-px flex h-8 w-8 shrink-0 items-center justify-center rounded-xl ${TILE[kind]}`}
        aria-hidden="true"
      >
        <IconAlert width={16} height={16} />
      </span>

      <div className="min-w-0 flex-1">
        <p className="text-[13px] font-semibold leading-tight">{t(TITLE_KEY[kind])}</p>
        <p className="mt-0.5 text-xs leading-snug opacity-80">{t(SUB_KEY[kind])}</p>
      </div>

      <div className="flex shrink-0 items-center gap-1">
        {/* Retrying here means re-mounting the page, which would discard any
            unsaved write the user still has to retry. Say so rather than
            offering a button that would quietly destroy their work. */}
        {api.remountBlocked && !waitLocked ? (
          <span className="px-1 text-[11px] font-medium leading-snug opacity-80">
            {t('api.retryAfterWrite')}
          </span>
        ) : (
          <button
            type="button"
            onClick={api.retry}
            disabled={waitLocked || api.retrying}
            className="inline-flex items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-xs font-semibold transition-colors hover:bg-black/5 disabled:cursor-not-allowed disabled:opacity-60 dark:hover:bg-white/10"
          >
            <IconRefresh
              width={13}
              height={13}
              className={api.retrying ? 'animate-spin' : undefined}
            />
            <span className="tabular-nums">{actionLabel}</span>
          </button>
        )}

        <button
          type="button"
          onClick={api.dismiss}
          aria-label={t('api.dismiss')}
          className="rounded-xl p-1.5 opacity-60 transition-opacity hover:opacity-100 hover:bg-black/5 dark:hover:bg-white/10"
        >
          <IconX width={13} height={13} />
        </button>
      </div>
    </div>
  );
}
