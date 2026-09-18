'use client';

/**
 * ApiErrorState — shown in place of a page whose data never arrived.
 *
 * The console used to render such a page with zeros and empty charts, which
 * reads as "no business today" rather than "we couldn't ask the server". This
 * is only used when the page has NO data at all, and only when the failure was
 * the API's fault; a page with real (even stale) data keeps rendering it and
 * gets the banner instead.
 */

import { useApiStatus, type ApiFailureKind } from '@/lib/apiStatus';
import { useI18n } from '@/lib/i18n';
import { IconAlert, IconRefresh } from '@/components/icons';

const REASON_KEY: Record<ApiFailureKind, string> = {
  offline: 'api.offlineSub',
  unreachable: 'api.unreachableSub',
  throttled: 'api.throttledSub',
  server: 'api.serverSub',
};

export default function ApiErrorState() {
  const api = useApiStatus();
  const { t } = useI18n();

  // `kind` can be null here: the API may have recovered since this page failed
  // to load, in which case the page still has nothing to show until a retry.
  const reason = api.kind ? t(REASON_KEY[api.kind]) : t('api.blockedSub');

  return (
    <div className="flex min-h-[52vh] items-center justify-center">
      <div className="card w-full max-w-md p-8 text-center animate-[fade-up_0.4s_cubic-bezier(0.22,1,0.36,1)_both]">
        <span
          className="empty-icon !mb-0 mx-auto !bg-amber-50 !text-amber-600 dark:!bg-amber-400/10 dark:!text-amber-300"
          aria-hidden="true"
        >
          <IconAlert width={26} height={26} />
        </span>

        <h2 className="section-title mt-5">{t('api.blockedTitle')}</h2>
        <p className="mx-auto mt-2 max-w-sm text-sm leading-relaxed text-gray-500">{reason}</p>

        <button
          type="button"
          onClick={api.retry}
          disabled={api.retrying}
          className="btn-primary mt-6 inline-flex items-center justify-center gap-2 disabled:cursor-not-allowed disabled:opacity-60"
        >
          <IconRefresh
            width={15}
            height={15}
            className={api.retrying ? 'animate-spin' : undefined}
          />
          {api.retrying ? t('api.retrying') : t('api.retry')}
        </button>
      </div>
    </div>
  );
}
