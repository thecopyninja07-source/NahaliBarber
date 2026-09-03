// frontend/src/app/global-error.tsx
// Top-level error boundary — catches unhandled errors that escape
// the root layout or any route. Renders its own <html>/<body>
// because the root layout is no longer mounted.

'use client';

import { useEffect, useState } from 'react';
import { reportError } from '@/lib/errorLogger';

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    console.error('[GlobalError]', error);
    reportError(error, {
      digest: error.digest,
      severity: 'fatal',
    });
  }, [error]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(
        `${error.message}\n\nDigest: ${error.digest || 'N/A'}\n\nStack:\n${error.stack || 'N/A'}`
      );
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard API may be blocked — silently ignore
    }
  };

  return (
    <html lang="en" className="h-full antialiased">
      <head>
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>Something went wrong</title>
      </head>
      <body className="min-h-full flex items-center justify-center bg-gray-50 dark:bg-gray-950 font-sans text-gray-900 dark:text-gray-100 p-4">
        <div className="w-full max-w-md">
          {/* Card */}
          <div className="bg-white dark:bg-gray-900 rounded-3xl shadow-xl border border-gray-200/70 dark:border-gray-200/10 p-8 sm:p-10 text-center">
            {/* Icon */}
            <div className="mx-auto w-16 h-16 rounded-2xl bg-gradient-to-br from-red-100 to-red-200 dark:from-red-900/40 dark:to-red-800/40 flex items-center justify-center mb-6">
              <svg
                xmlns="http://www.w3.org/2000/svg"
                width={28}
                height={28}
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={1.7}
                strokeLinecap="round"
                strokeLinejoin="round"
                className="text-red-500 dark:text-red-400"
              >
                <circle cx="12" cy="12" r="10" />
                <path d="M12 8v4M12 16h.01" />
              </svg>
            </div>

            <h1 className="text-xl sm:text-2xl font-bold tracking-tight">
              Something went wrong
            </h1>
            <p className="mt-3 text-sm text-gray-500 dark:text-gray-400 leading-relaxed">
              An unexpected error crashed the app. You can try reloading the page
              or head back to the home page.
            </p>

            {/* Error digest (useful for support) */}
            {error.digest && (
              <div className="mt-4 px-3 py-2 rounded-xl bg-gray-100 dark:bg-gray-800 text-xs font-mono text-gray-500 dark:text-gray-400 break-all">
                Error ID: {error.digest}
              </div>
            )}

            {/* Actions */}
            <div className="mt-7 flex flex-col sm:flex-row items-center justify-center gap-3">
              <button
                onClick={reset}
                className="inline-flex items-center justify-center gap-2 rounded-xl px-6 py-3 text-sm font-semibold text-white bg-gradient-to-r from-gold-500 to-gold-600 hover:from-gold-600 hover:to-gold-700 shadow-[var(--shadow-gold)] transition-all duration-200 active:scale-[0.98]"
              >
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  width={16}
                  height={16}
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={2}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M3 12a9 9 0 0 1 15.36-6.36L21 8M21 3v5h-5M21 12a9 9 0 0 1-15.36 6.36L3 16M3 21v-5h5" />
                </svg>
                Try again
              </button>

              <button
                onClick={() => (window.location.href = '/')}
                className="inline-flex items-center justify-center gap-2 rounded-xl px-6 py-3 text-sm font-semibold text-gray-700 dark:text-gray-200 bg-gray-100 dark:bg-gray-800 hover:bg-gray-200 dark:hover:bg-gray-700 border border-gray-200 dark:border-gray-700 transition-all duration-200 active:scale-[0.98]"
              >
                Go home
              </button>

              <button
                onClick={handleCopy}
                className="inline-flex items-center justify-center gap-2 rounded-xl px-4 py-3 text-sm font-medium text-gray-400 dark:text-gray-500 hover:text-gray-600 dark:hover:text-gray-300 transition-colors"
                title="Copy error details"
              >
                {copied ? (
                  <>
                    <svg
                      xmlns="http://www.w3.org/2000/svg"
                      width={14}
                      height={14}
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth={2}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <path d="M20 6 9 17l-5-5" />
                    </svg>
                    Copied
                  </>
                ) : (
                  <>
                    <svg
                      xmlns="http://www.w3.org/2000/svg"
                      width={14}
                      height={14}
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth={2}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
                      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                    </svg>
                    Copy details
                  </>
                )}
              </button>
            </div>
          </div>

          {/* Footer hint */}
          <p className="mt-5 text-center text-xs text-gray-400 dark:text-gray-500">
            If this keeps happening, please contact support.
          </p>
        </div>
      </body>
    </html>
  );
}
