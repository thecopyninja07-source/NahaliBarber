// frontend/src/components/ConfirmDialog.tsx
// One non-blocking confirmation for destructive or irreversible actions.
//
// This replaces the native window.confirm(): that dialog suspends the
// renderer's main thread while it waits for an answer, and when the browser
// suppresses it (automation, embedded webviews, some mobile/PWA shells) the
// tap sends nothing and the page looks frozen. The question itself is
// unchanged — only the mechanism is now part of the app.
//
// Usage:
//   <ConfirmDialog
//     open={!!target}
//     title={t('owner.settings.delete')}
//     message={t('owner.settings.deleteRewardConfirm')}
//     danger
//     onCancel={() => setTarget(null)}
//     onConfirm={doDelete}
//   />

'use client';

import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useI18n } from '@/lib/i18n';
import { IconAlert, IconCheck } from '@/components/icons';

type ConfirmDialogProps = {
  open: boolean;
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  /** Red confirm button — deletes, cancellations, penalties. */
  danger?: boolean;
  /** The confirmed action is in flight: both buttons lock, confirm spins. */
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
};

export default function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel,
  cancelLabel,
  danger = false,
  busy = false,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const { t } = useI18n();
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
    return () => setMounted(false);
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onCancel();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, busy, onCancel]);

  if (!open || !mounted) return null;

  return createPortal(
    <>
      <div
        className="fixed inset-0 bg-black/30 backdrop-blur-sm z-[999] animate-fade-in"
        onClick={() => {
          if (!busy) onCancel();
        }}
      />
      <div
        className="fixed top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 bg-white rounded-2xl shadow-2xl border border-gray-200 p-5 sm:p-6 w-[340px] sm:w-[400px] max-w-[calc(100vw-32px)] animate-pop z-[1000]"
        role="alertdialog"
        aria-modal="true"
        aria-label={title}
      >
        <div className="flex items-start gap-3">
          <span
            className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
              danger ? 'bg-red-100 text-red-600' : 'bg-amber-100 text-amber-700'
            }`}
          >
            {danger ? <IconAlert width={16} height={16} /> : <IconCheck width={16} height={16} />}
          </span>
          <div className="min-w-0">
            <h3 className="text-base font-bold text-gray-900">{title}</h3>
            <p className="text-xs text-gray-500 mt-1 leading-relaxed whitespace-pre-line">{message}</p>
          </div>
        </div>
        <div className="flex gap-2 mt-5">
          <button
            onClick={onCancel}
            disabled={busy}
            className="flex-1 py-2.5 bg-gray-100 text-gray-600 rounded-xl text-sm font-medium hover:bg-gray-200 transition-colors disabled:opacity-50"
          >
            {cancelLabel ?? t('common.cancel')}
          </button>
          <button
            onClick={onConfirm}
            disabled={busy}
            className={`flex-1 py-2.5 text-white rounded-xl text-sm font-medium transition-colors flex items-center justify-center gap-2 disabled:opacity-60 ${
              danger ? 'bg-red-600 hover:bg-red-700' : 'bg-amber-600 hover:bg-amber-700'
            }`}
          >
            {busy && (
              <span className="w-3.5 h-3.5 border-2 border-white/60 border-t-white rounded-full animate-spin" />
            )}
            {confirmLabel ?? t('common.confirm')}
          </button>
        </div>
      </div>
    </>,
    document.body
  );
}
