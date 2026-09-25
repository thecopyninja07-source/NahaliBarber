'use client';

// ============================================
// RESCHEDULE PROPOSAL
//
// The barber's suggestion of a new time is a question, not a change: the
// appointment keeps the slot it already has until the client answers. So the
// offer, the two answers and the deadline all have to be visible on whatever
// screen the client actually opens — and it is one question, so it is one
// component, not one per screen. Two copies of a countdown are two chances to
// disagree about when the offer ends.
//
// Tones: 'light' for a card on the page background (the appointments list) and
// 'dark' for the upcoming-appointment card, which is a dark hero panel.
// ============================================

import { useEffect, useState } from 'react';
import { useI18n } from '@/lib/i18n';
import { formatDisplayDate } from '@/lib/dates';
import { IconCheck, IconClock, IconX } from '@/components/icons';

/** A proposal only counts while its deadline is still in the future. */
export const isLiveProposal = (appt: any, now: number = Date.now()) =>
  Boolean(appt?.proposed_time) &&
  (!appt.proposal_expires_at || new Date(appt.proposal_expires_at).getTime() > now);

/**
 * A clock that only runs while something is actually counting down, and only
 * re-renders once a minute — the deadline is shown to the minute, so a faster
 * tick would be re-rendering a page for nothing.
 */
export const useProposalClock = (active: boolean) => {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    // Catch the case where the page was open across the deadline: the first
    // tick has to reflect the time now, not the time this mounted.
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(id);
  }, [active]);
  return now;
};

/** "2 h 15 min left to answer", from the proposal's own deadline. */
export const proposalWindowLabel = (t: any, appt: any, now: number) => {
  if (!appt?.proposal_expires_at) return '';
  const minutes = Math.max(
    0,
    Math.round((new Date(appt.proposal_expires_at).getTime() - now) / 60000)
  );
  if (minutes < 60) return t('client.proposal.withinMin', { n: minutes });
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest
    ? t('client.proposal.withinHourMin', { h: hours, m: rest })
    : t('client.proposal.withinHour', { n: hours });
};

const ProposalNotice = ({
  appointment,
  onAnswer,
  busy,
  tone = 'light',
  now,
}: {
  appointment: any;
  /** (appointment, accept) — the caller owns the request and its feedback. */
  onAnswer: (appointment: any, accept: boolean) => void;
  busy?: boolean;
  tone?: 'light' | 'dark';
  /**
   * The caller's ticking clock (`useProposalClock`), required rather than
   * defaulted: one timer per page beats one per card, and reading the clock
   * during render is exactly the impurity React warns about.
   */
  now: number;
}) => {
  const { t, dateLocale } = useI18n();
  const dark = tone === 'dark';

  return (
    <div
      className={`mt-3 rounded-xl px-3 py-3 ${
        dark ? 'border border-gold-400/30 bg-white/5' : 'border border-gold-200 bg-gold-50'
      }`}
    >
      <div className="flex items-start gap-2.5">
        <span
          className={`mt-px w-7 h-7 rounded-lg flex items-center justify-center shrink-0 ${
            dark ? 'bg-gold-500/20 text-gold-300' : 'bg-gold-500/15 text-gold-700'
          }`}
        >
          <IconClock width={14} height={14} />
        </span>
        <div className="min-w-0 flex-1">
          <p className={`text-xs font-bold ${dark ? 'text-white' : 'text-gray-900'}`}>
            {t('client.proposal.title')}
          </p>
          <p className={`text-[11px] mt-0.5 ${dark ? 'text-gray-300' : 'text-gray-600'}`}>
            {t('client.proposal.body', {
              barber: appointment.barber_name || t('auth.barber'),
              date: formatDisplayDate(t, dateLocale, appointment.proposed_date),
              time: appointment.proposed_time,
            })}
          </p>
          {appointment.proposal_expires_at && (
            <p className={`text-[10px] mt-1 font-semibold ${dark ? 'text-gold-300' : 'text-gold-700'}`}>
              {proposalWindowLabel(t, appointment, now)}
            </p>
          )}
        </div>
      </div>
      <div className="flex gap-2 mt-2.5">
        <button
          type="button"
          onClick={() => onAnswer(appointment, true)}
          disabled={busy}
          className={
            dark
              ? 'flex-1 inline-flex items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-[11px] font-bold bg-gold-500 text-gray-950 hover:bg-gold-400 disabled:opacity-60 transition-colors'
              : 'flex-1 btn-primary !px-2 sm:!px-3 !py-2 !text-[10px] sm:!text-xs'
          }
        >
          <IconCheck width={12} height={12} />
          {t('client.proposal.accept')}
        </button>
        <button
          type="button"
          onClick={() => onAnswer(appointment, false)}
          disabled={busy}
          className={
            dark
              ? 'flex-1 inline-flex items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-[11px] font-semibold bg-white/10 text-white border border-white/10 hover:bg-white/20 disabled:opacity-60 transition-colors'
              : 'flex-1 btn-secondary !px-2 sm:!px-3 !py-2 !text-[10px] sm:!text-xs'
          }
        >
          <IconX width={12} height={12} />
          {t('client.proposal.decline')}
        </button>
      </div>
    </div>
  );
};

export default ProposalNotice;
