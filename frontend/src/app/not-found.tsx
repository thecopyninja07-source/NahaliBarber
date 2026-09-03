'use client';

// frontend/src/app/not-found.tsx
// Custom 404 page — shown when a route doesn't match any layout/page

import Link from 'next/link';

export default function NotFound() {
  return (
    <div className="min-h-dvh bg-gray-50 dark:bg-gray-950 flex items-center justify-center p-4 text-gray-900 dark:text-gray-100">
      <div className="w-full max-w-md text-center">
        {/* Large 404 number */}
        <p className="text-[120px] sm:text-[160px] font-bold leading-none tracking-tighter bg-gradient-to-b from-gold-500/80 to-gold-600/40 bg-clip-text text-transparent select-none">
          404
        </p>

        <h1 className="-mt-4 text-xl sm:text-2xl font-bold tracking-tight">
          Page not found
        </h1>
        <p className="mt-3 text-sm text-gray-500 dark:text-gray-400 leading-relaxed max-w-xs mx-auto">
          The page you&apos;re looking for doesn&apos;t exist or has been moved.
        </p>

        <div className="mt-7 flex flex-col sm:flex-row items-center justify-center gap-3">
          <Link
            href="/"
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
              <path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
              <polyline points="9,22 9,12 15,12 15,22" />
            </svg>
            Go home
          </Link>

          <button
            onClick={() => window.history.back()}
            className="inline-flex items-center justify-center gap-2 rounded-xl px-6 py-3 text-sm font-semibold text-gray-700 dark:text-gray-200 bg-gray-100 dark:bg-gray-800 hover:bg-gray-200 dark:hover:bg-gray-700 border border-gray-200 dark:border-gray-700 transition-all duration-200 active:scale-[0.98]"
          >
            Go back
          </button>
        </div>
      </div>
    </div>
  );
}
