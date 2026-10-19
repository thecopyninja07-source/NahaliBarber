'use client';

/**
 * WriteFeedback — tells the user the result of a write they just asked for.
 *
 * This is the write-side counterpart to ApiStatusBar, and it is deliberately
 * NOT a toast: a failed write does not fade away after three seconds. The user
 * just asked for something to happen, so "did it?" must stay answerable until
 * they resolve or dismiss it. A success, by contrast, is reassurance and gets
 * out of the way on its own.
 *
 * Mounted once by PortalShell, so every console page gets it — including pages
 * written later.
 */

import { useEffect, useState } from 'react';
import { useI18n } from '@/lib/i18n';
// The retry countdown is a count of seconds, and Arabic changes the word with
// it (ثانية واحدة · ثانيتان · ثوانٍ), so it goes through the ladder.
import { counted } from '@/lib/duration';
import { translateApiError } from '@/lib/translateError';
import {
  useWriteNotices,
  retryWrite,
  dismissWriteNotice,
  type WriteFailureKind,
  type WriteNotice,
} from '@/lib/writeFeedback';
import { IconAlert, IconRefresh, IconX, IconCheck } from '@/components/icons';

const TONE: Record<WriteFailureKind, string> = {
  offline:
    'border-slate-200 bg-slate-50 text-slate-700 dark:border-slate-400/20 dark:bg-slate-800 dark:text-slate-100',
  unreachable:
    'border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-400/25 dark:bg-amber-950/60 dark:text-amber-100',
  throttled:
    'border-orange-200 bg-orange-50 text-orange-900 dark:border-orange-400/25 dark:bg-orange-950/60 dark:text-orange-100',
  server:
    'border-rose-200 bg-rose-50 text-rose-900 dark:border-rose-400/25 dark:bg-rose-950/60 dark:text-rose-100',
  session:
    'border-sky-200 bg-sky-50 text-sky-900 dark:border-sky-400/25 dark:bg-sky-950/60 dark:text-sky-100',
  rejected:
    'border-rose-200 bg-rose-50 text-rose-900 dark:border-rose-400/25 dark:bg-rose-950/60 dark:text-rose-100',
};

const TILE: Record<WriteFailureKind, string> = {
  offline: 'bg-slate-200/80 text-slate-600 dark:bg-slate-400/20 dark:text-slate-100',
  unreachable: 'bg-amber-200/70 text-amber-800 dark:bg-amber-400/20 dark:text-amber-100',
  throttled: 'bg-orange-200/70 text-orange-800 dark:bg-orange-400/20 dark:text-orange-100',
  server: 'bg-rose-200/70 text-rose-800 dark:bg-rose-400/20 dark:text-rose-100',
  session: 'bg-sky-200/70 text-sky-800 dark:bg-sky-400/20 dark:text-sky-100',
  rejected: 'bg-rose-200/70 text-rose-800 dark:bg-rose-400/20 dark:text-rose-100',
};

const REASON_KEY: Record<WriteFailureKind, string> = {
  offline: 'write.failed.offline',
  unreachable: 'write.failed.unreachable',
  throttled: 'write.failed.throttled',
  server: 'write.failed.server',
  session: 'write.failed.session',
  rejected: 'write.failed.rejected',
};

export default function WriteFeedback() {
  const notices = useWriteNotices();

  if (notices.length === 0) return null;

  return (
    <div
      // Above the mobile tab bar (h-16 + safe area), and clear of the bottom
      // edge on desktop. `pointer-events-none` on the container so the empty
      // space around the cards never blocks a tap on the page beneath.
      className="fixed inset-x-3 bottom-[calc(4.75rem+env(safe-area-inset-bottom))] z-[60] flex flex-col items-stretch gap-2 pointer-events-none sm:inset-x-auto sm:right-5 sm:bottom-5 sm:w-[24rem] sm:items-end"
    >
      {notices.map((notice) => (
        <Card key={notice.id} notice={notice} />
      ))}
    </div>
  );
}

function Card({ notice }: { notice: WriteNotice }) {
  const { t } = useI18n();
  const failed = notice.status === 'failed';
  const kind = notice.kind ?? 'unreachable';

  // A refused write comes with a window it must wait out. Offering an eager
  // "Try again" through it would just burn another refusal.
  const [now, setNow] = useState(0);
  const deadline = failed && kind === 'throttled' ? notice.retryAt ?? 0 : 0;

  useEffect(() => {
    if (!deadline || deadline <= Date.now()) return;

    setNow(Date.now());
    const interval = setInterval(() => setNow(Date.now()), 1000);

    // A guaranteed re-render AT the deadline. Browsers throttle (or suspend)
    // background intervals — this webview does — and a frozen `now` would
    // leave the button locked long after the window had actually passed, with
    // no way for the user to recover. A one-shot timeout still fires (late at
    // worst), so the unlock can never depend on the ticker's good behaviour.
    const settle = setTimeout(
      () => setNow(Date.now()),
      Math.max(0, deadline - Date.now()) + 300
    );

    return () => {
      clearInterval(interval);
      clearTimeout(settle);
    };
  }, [deadline]);

  // The LOCK is decided by the real clock at render time, never by the ticker:
  // `now` only drives the countdown label's digits. So a throttled timer can
  // misreport the number, but it can never leave the button unusable past the
  // window — the next render releases it.
  //
  // Reading the clock during render is flagged by react-hooks/purity, whose
  // real hazard is a hydration mismatch. That cannot happen here: the store's
  // server snapshot is a constant empty list, so this component renders null
  // on the server and through hydration, and this code only ever runs after a
  // user action.
  // eslint-disable-next-line react-hooks/purity -- deliberate: the lock must not depend on a timer firing
  const waitLocked = deadline > 0 && deadline > Date.now();
  // eslint-disable-next-line react-hooks/purity -- falls back to the real clock until the first tick
  const clock = now || Date.now();
  const secondsLeft = deadline ? Math.max(0, Math.ceil((deadline - clock) / 1000)) : 0;

  // The reason is translated here, at render time, so switching language
  // re-renders the message instead of freezing the one it failed in.
  const reason = failed
    ? kind === 'rejected'
      ? translateApiError(t, notice.apiError, REASON_KEY.rejected)
      : t(REASON_KEY[kind])
    : t('write.savedHint');

  return (
    <div
      role={failed ? 'alert' : 'status'}
      aria-live={failed ? 'assertive' : 'polite'}
      className={`pointer-events-auto w-full rounded-2xl border px-3.5 py-3 shadow-lg backdrop-blur-sm animate-[fade-up_0.3s_cubic-bezier(0.22,1,0.36,1)_both] ${
        failed ? TONE[kind] : 'border-emerald-200 bg-emerald-50 text-emerald-900 dark:border-emerald-400/25 dark:bg-emerald-950/60 dark:text-emerald-100'
      }`}
    >
      <div className="flex items-start gap-3">
        <span
          className={`mt-px flex h-8 w-8 shrink-0 items-center justify-center rounded-xl ${
            failed ? TILE[kind] : 'bg-emerald-200/70 text-emerald-800 dark:bg-emerald-400/20 dark:text-emerald-100'
          }`}
          aria-hidden="true"
        >
          {failed ? <IconAlert width={16} height={16} /> : <IconCheck width={16} height={16} />}
        </span>

        <div className="min-w-0 flex-1">
          <p className="text-[13px] font-semibold leading-tight">
            {failed
              ? t('write.notSavedTitle')
              : t(notice.successTitle || 'write.savedTitle')}
          </p>
          {/* Naming the action matters when several writes are in flight: the
              user needs to know WHICH change didn't land. */}
          <p className="mt-0.5 text-xs leading-snug font-medium opacity-90">
            {t(notice.action)}
          </p>
          <p className="mt-0.5 text-xs leading-snug opacity-75">
            {!failed && notice.successHint ? t(notice.successHint) : reason}
          </p>

          {failed && notice.retry && (
            <div className="mt-2 flex items-center gap-2">
              <button
                type="button"
                onClick={() => retryWrite(notice.id)}
                disabled={notice.retrying || waitLocked}
                className="inline-flex items-center gap-1.5 rounded-xl bg-black/5 px-2.5 py-1.5 text-xs font-semibold transition-colors hover:bg-black/10 disabled:cursor-not-allowed disabled:opacity-60 dark:bg-white/10 dark:hover:bg-white/20"
              >
                <IconRefresh
                  width={13}
                  height={13}
                  className={notice.retrying ? 'animate-spin' : undefined}
                />
                <span className="tabular-nums">
                  {notice.retrying
                    ? t('api.retrying')
                    : waitLocked
                      ? counted(t, 'api.tryIn', secondsLeft)
                      : t('api.retry')}
                </span>
              </button>
              {/* Only promised when it is actually true: the action is re-run
                  from scratch, so nothing was applied and nothing is stale. */}
              <span className="text-[11px] opacity-70">{t('write.nothingSaved')}</span>
            </div>
          )}
        </div>

        <button
          type="button"
          onClick={() => dismissWriteNotice(notice.id)}
          aria-label={t('api.dismiss')}
          className="shrink-0 rounded-xl p-1.5 opacity-60 transition-opacity hover:bg-black/5 hover:opacity-100 dark:hover:bg-white/10"
        >
          <IconX width={13} height={13} />
        </button>
      </div>
    </div>
  );
}
