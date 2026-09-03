// frontend/src/components/LanguageSwitcher.tsx
// Compact language selector (EN / FR / AR) — Arabic flips the app to RTL.

'use client';

import { useState, useRef, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { useI18n, LOCALES } from '@/lib/i18n';

export default function LanguageSwitcher({ compact = false }: { compact?: boolean }) {
  const { locale, setLocale, t } = useI18n();
  const [open, setOpen] = useState(false);
  const [isMounted, setIsMounted] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setIsMounted(true);
    return () => setIsMounted(false);
  }, []);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (
        dropdownRef.current &&
        !dropdownRef.current.contains(event.target as Node) &&
        buttonRef.current &&
        !buttonRef.current.contains(event.target as Node)
      ) {
        setOpen(false);
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, []);

  // ✅ FIXED: Get position on click, not on render
  const getButtonPosition = () => {
    if (!buttonRef.current) return null;
    const rect = buttonRef.current.getBoundingClientRect();
    return {
      top: rect.bottom + 4,
      left: rect.left + rect.width / 2,
    };
  };

  const handleToggle = () => {
    if (!open) {
      // Only set position when opening
      const pos = getButtonPosition();
      if (pos) {
        // Store position in state
        setOpen(true);
      }
    } else {
      setOpen(false);
    }
  };

  const current = LOCALES.find((l) => l.code === locale) || LOCALES[0];

  // ✅ FIXED: Calculate position dynamically when dropdown renders
  const getDropdownPosition = () => {
    if (!buttonRef.current) return null;
    const rect = buttonRef.current.getBoundingClientRect();
    return {
      top: rect.bottom + 4,
      left: rect.left + rect.width / 2,
    };
  };

  // Dropdown rendered via Portal to avoid clipping
  const DropdownPortal = () => {
    if (!open || !isMounted) return null;
    
    const position = getDropdownPosition();
    if (!position) return null;

    return createPortal(
      <div
        ref={dropdownRef}
        className="fixed bg-white dark:bg-gray-100 rounded-xl shadow-2xl border border-gray-200 dark:border-gray-200/20 py-1.5 min-w-[140px] z-[99999] animate-fade-up"
        style={{
          top: position.top,
          left: position.left,
          transform: 'translateX(-50%)',
        }}
      >
        {LOCALES.map((l) => (
          <button
            key={l.code}
            onClick={() => {
              setLocale(l.code);
              setOpen(false);
            }}
            className={`w-full flex items-center justify-between px-3.5 py-2.5 text-sm transition-colors ${
              l.code === locale 
                ? 'text-gold-700 dark:text-gold-400 font-semibold bg-gold-50 dark:bg-gold-900/30' 
                : 'text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-200'
            }`}
          >
            <span>{l.label}</span>
            {l.code === locale && (
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
                <path d="M20 6 9 17l-5-5" />
              </svg>
            )}
          </button>
        ))}
      </div>,
      document.body
    );
  };

  return (
    <>
      <button
        ref={buttonRef}
        onClick={handleToggle}
        className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl text-xs font-semibold text-gray-600 hover:bg-gray-100 hover:text-gray-900 transition-colors ${
          compact ? '' : ''
        }`}
        aria-label={t('common.changeLanguage')}
        title={current.label}
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="12" cy="12" r="10" />
          <path d="M2 12h20" />
          <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
        </svg>
        {!compact && <span className="uppercase">{locale}</span>}
        <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
          <path d="m6 9 6 6 6-6" />
        </svg>
      </button>
      <DropdownPortal />
    </>
  );
}