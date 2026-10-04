// src/utils/schedulerState.js
// Is the scheduler actually running?
//
// Reminders, expired offers and expired reschedule proposals are all swept by
// one job that fires every minute. In production that job is triggered from
// OUTSIDE the process (cron-job.org → POST /api/v1/cron/run, RUN_CRON=external),
// which means the app has no way of knowing whether anyone is still knocking.
// Nothing recorded that the job ran, so a dead trigger looked exactly like a
// quiet one — and it stayed quiet for days: a proposal that expired on 22 Sep
// was still holding its slot on the 27th.
//
// This is the missing memory. Every run stamps it, whatever the source, and
// /health reports it. So "the cron is not firing" becomes a fact you can read
// rather than a suspicion you have to go hunting for.
//
// Deliberately dependency-free (no database, no config) so it can be required
// from anywhere — including from tests — without side effects.

// An external trigger pings every minute. Three missed pings is not a hiccup.
const STALE_AFTER_MS = parseInt(process.env.CRON_STALE_MS || '', 10) || 3 * 60 * 1000;

// Sources that mean "the schedule is being honoured": the in-process loop, or
// the external trigger. A watchdog run means the intended trigger was silent
// and we covered for it — it must NOT be counted as the schedule working.
const HEALTHY_SOURCES = new Set(['in-process', 'external']);

const state = {
  mode: 'in-process',
  lastRunAt: null,
  lastSuccessAt: null,
  lastSource: null,
  lastDurationMs: null,
  lastError: null,
  runs: 0,
  externalRuns: 0,
  inProcessRuns: 0,
  watchdogRuns: 0,
  bootRuns: 0,
  failures: 0,
  startedAt: Date.now(),
  staleAfterMsOverride: undefined,
};

/** Record which trigger owns the schedule ('in-process' or 'external'). */
function setMode(mode) {
  state.mode = mode;
}

function setStaleAfterMs(ms) {
  if (Number.isFinite(ms) && ms > 0) state.staleAfterMsOverride = ms;
}

function staleAfterMs() {
  return state.staleAfterMsOverride || STALE_AFTER_MS;
}

/**
 * Stamp a completed run. `error` is the failure message when the sweep threw —
 * the run still counts (it was attempted) but is not treated as a healthy beat.
 * `lastSuccessAt` (reported to the owner) only advances on a run that finished
 * without throwing, so a failing trigger cannot look like a working one.
 */
function markRun({ source, durationMs = null, error = null } = {}) {
  state.lastRunAt = Date.now();
  state.lastSource = source || 'unknown';
  state.lastDurationMs = durationMs;
  state.lastError = error || null;
  state.runs += 1;

  if (source === 'external') state.externalRuns += 1;
  else if (source === 'in-process') state.inProcessRuns += 1;
  else if (source === 'watchdog') state.watchdogRuns += 1;
  else if (source === 'boot') state.bootRuns += 1;

  if (error) state.failures += 1;
  else state.lastSuccessAt = Date.now();
}

/**
 * Has the schedule gone quiet for longer than it should?
 *
 * A `boot` or `watchdog` run does not clear this: it proves the sweeps can run,
 * not that the thing meant to run them is alive. That distinction is the whole
 * point — otherwise the watchdog's own cover would hide the outage it is
 * compensating for.
 */
function isStale(now = Date.now()) {
  if (!state.lastRunAt) return true;
  const healthy = HEALTHY_SOURCES.has(state.lastSource);
  const silentFor = now - state.lastRunAt;
  return !healthy || silentFor > staleAfterMs();
}

/** The scheduler's health, ready to embed in an API response. */
function snapshot(now = Date.now()) {
  const ageMs = state.lastRunAt ? now - state.lastRunAt : null;
  return {
    mode: state.mode,
    running: !isStale(now),
    staleAfterMs: staleAfterMs(),
    lastRunAt: state.lastRunAt ? new Date(state.lastRunAt).toISOString() : null,
    lastSuccessAt: state.lastSuccessAt ? new Date(state.lastSuccessAt).toISOString() : null,
    lastRunAgeMs: ageMs,
    lastSource: state.lastSource,
    lastDurationMs: state.lastDurationMs,
    lastError: state.lastError,
    runs: state.runs,
    externalRuns: state.externalRuns,
    inProcessRuns: state.inProcessRuns,
    watchdogRuns: state.watchdogRuns,
    bootRuns: state.bootRuns,
    failures: state.failures,
    uptimeMs: now - state.startedAt,
  };
}

/** Tests need a clean slate; nothing else should call this. */
function reset() {
  state.lastRunAt = null;
  state.lastSuccessAt = null;
  state.lastSource = null;
  state.lastDurationMs = null;
  state.lastError = null;
  state.runs = 0;
  state.externalRuns = 0;
  state.inProcessRuns = 0;
  state.watchdogRuns = 0;
  state.bootRuns = 0;
  state.failures = 0;
  state.startedAt = Date.now();
  state.staleAfterMsOverride = undefined;
}

module.exports = {
  setMode,
  setStaleAfterMs,
  staleAfterMs,
  markRun,
  isStale,
  snapshot,
  reset,
};
