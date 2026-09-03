// frontend/src/lib/theme.tsx
// ThemeProvider: light / dark / system mode with localStorage persistence.
// Applies `.dark` class on <html> for Tailwind's dark: variant.
// Respects prefers-color-scheme when in "system" mode.
//
// CSS variables are overridden in globals.css under `.dark { ... }` so that
// Tailwind utilities (bg-gray-50, text-gray-900, etc.) automatically adapt.
// For the <body> element specifically, we set inline styles via JS because
// Tailwind v4's CSS-layer cascade can prevent class-based overrides from
// reaching the body reliably.

'use client';

import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useState } from 'react';
import type { ReactNode } from 'react';

export type Theme = 'light' | 'dark' | 'system';

const STORAGE_KEY = 'nahali-theme';

type ThemeContextType = {
  theme: Theme;
  resolvedTheme: 'light' | 'dark';
  setTheme: (t: Theme) => void;
};

const ThemeContext = createContext<ThemeContextType | null>(null);

function getSystemTheme(): 'light' | 'dark' {
  if (typeof window === 'undefined') return 'light';
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function getInitialTheme(): Theme {
  if (typeof window === 'undefined') return 'system';
  try {
    const saved = localStorage.getItem(STORAGE_KEY) as Theme | null;
    if (saved && ['light', 'dark', 'system'].includes(saved)) return saved;
  } catch {}
  return 'system';
}

function resolveTheme(theme: Theme): 'light' | 'dark' {
  return theme === 'system' ? getSystemTheme() : theme;
}

function applyTheme(resolved: 'light' | 'dark', animate = false) {
  const root = document.documentElement;
  
  // Add transition class for smooth theme switch
  if (animate) {
    root.classList.add('theme-transitioning');
  }
  
  root.classList.remove('light', 'dark');
  root.classList.add(resolved);

  // Update the meta theme-color for mobile browsers / PWA title bar
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    meta.setAttribute('content', resolved === 'dark' ? '#0e0d0b' : '#faf9f6');
  }

  // Apply body styles via inline — Tailwind v4's CSS layers prevent
  // class-based overrides from reaching <body> with enough specificity.
  const body = document.body;
  if (body) {
    if (resolved === 'dark') {
      body.style.backgroundColor = '#0e0d0b';
      body.style.color = '#f0ece8';
      body.style.backgroundImage = 'none';
    } else {
      body.style.backgroundColor = '';
      body.style.color = '';
      body.style.backgroundImage = '';
    }
  }
  
  // Remove transition class after animation completes
  if (animate) {
    const handleEnd = () => {
      root.classList.remove('theme-transitioning');
      root.removeEventListener('transitionend', handleEnd);
    };
    root.addEventListener('transitionend', handleEnd);
    // Fallback: remove after 400ms in case transitionend doesn't fire
    setTimeout(() => root.classList.remove('theme-transitioning'), 400);
  }
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setThemeState] = useState<Theme>('system');
  const [resolvedTheme, setResolvedTheme] = useState<'light' | 'dark'>('light');
  const [mounted, setMounted] = useState(false);

  // Apply theme BEFORE first paint (like LanguageProvider does for direction)
  useLayoutEffect(() => {
    const initial = getInitialTheme();
    const resolved = resolveTheme(initial);
    setThemeState(initial);
    setResolvedTheme(resolved);
    applyTheme(resolved);
    setMounted(true);
  }, []);

  // Listen for system preference changes when in "system" mode
  useEffect(() => {
    if (!mounted) return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const handler = () => {
      if (theme === 'system') {
        const resolved = getSystemTheme();
        setResolvedTheme(resolved);
        applyTheme(resolved);
      }
    };
    mq.addEventListener('change', handler);
    return () => mq.removeEventListener('change', handler);
  }, [theme, mounted]);

  const setTheme = useCallback((newTheme: Theme) => {
    setThemeState(newTheme);
    const resolved = resolveTheme(newTheme);
    setResolvedTheme(resolved);
    applyTheme(resolved, true);
    try {
      localStorage.setItem(STORAGE_KEY, newTheme);
    } catch {}
  }, []);

  return (
    <ThemeContext.Provider value={{ theme, resolvedTheme, setTheme }}>
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme() {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error('useTheme must be used within ThemeProvider');
  return ctx;
}
