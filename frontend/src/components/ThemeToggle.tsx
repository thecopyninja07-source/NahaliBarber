// frontend/src/components/ThemeToggle.tsx
// Compact theme toggle: cycles light → dark → system.
// Sun icon for light, moon for dark, half-filled circle for system.

'use client';

import { useEffect, useRef } from 'react';
import { useTheme, type Theme } from '@/lib/theme';

const themes: { value: Theme; icon: React.ReactNode; label: string }[] = [
  {
    value: 'light',
    label: 'Light',
    icon: (
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="12" cy="12" r="5" />
        <line x1="12" y1="1" x2="12" y2="3" />
        <line x1="12" y1="21" x2="12" y2="23" />
        <line x1="4.22" y1="4.22" x2="5.64" y2="5.64" />
        <line x1="18.36" y1="18.36" x2="19.78" y2="19.78" />
        <line x1="1" y1="12" x2="3" y2="12" />
        <line x1="21" y1="12" x2="23" y2="12" />
        <line x1="4.22" y1="19.78" x2="5.64" y2="18.36" />
        <line x1="18.36" y1="5.64" x2="19.78" y2="4.22" />
      </svg>
    ),
  },
  {
    value: 'dark',
    label: 'Dark',
    icon: (
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
      </svg>
    ),
  },
  {
    value: 'system',
    label: 'Auto',
    icon: (
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="12" cy="12" r="10" />
        <path d="M12 2a10 10 0 0 1 0 20z" fill="currentColor" fillOpacity="0.3" />
      </svg>
    ),
  },
];

export default function ThemeToggle({ compact = false }: { compact?: boolean }) {
  const { theme, setTheme } = useTheme();

  // The cycle has to read the newest value, not the last rendered one. `theme`
  // from context only updates on re-render, so two quick clicks used to compute
  // the same next theme twice and skip a step (light → dark — nothing). The ref
  // is advanced synchronously and re-synced from context on every render.
  const themeRef = useRef(theme);
  useEffect(() => {
    themeRef.current = theme;
  }, [theme]);

  // Cycle: light → dark → system → light
  const currentIndex = themes.findIndex((t) => t.value === themeRef.current);
  const nextTheme = themes[(currentIndex + 1) % themes.length];

  const current = themes[currentIndex] || themes[2];

  const cycle = () => {
    const next = themes[(themes.findIndex((t) => t.value === themeRef.current) + 1) % themes.length];
    themeRef.current = next.value;
    setTheme(next.value);
  };

  return (
    <button
      onClick={cycle}
      className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl text-xs font-semibold transition-colors
        text-gray-600 hover:bg-gray-100 hover:text-gray-900
        dark:text-gray-400 dark:hover:bg-gray-200 dark:hover:text-gray-100
      `}
      aria-label={`Theme: ${current.label}. Click to switch to ${nextTheme.label}`}
      title={`Theme: ${current.label}`}
    >
      {current.icon}
      {!compact && <span className="uppercase">{current.label}</span>}
    </button>
  );
}
