// src/models/Credibility.js
// Credibility model - client trust scores
// All rule values are read from shop_settings.credibility_rules (editable by the owner).

const { query } = require('../config/database');
const { v4: uuidv4 } = require('uuid');
const { localDateStr } = require('../utils/date');

// =============================================
// DEFAULT RULES (used when shop_settings has no credibility_rules)
// =============================================
const DEFAULT_RULES = {
  show_up_bonus: 5,
  no_show_penalty: 15,
  streak_bonus: 10,
  min_credibility: 30,
  late_cancellation_penalty: 8,
  free_cancellation_threshold: 100,
  early_cancellation_penalty: 2,
  reschedule_penalty: 1,
  streak_bonus_interval: 3,   // bonus awarded every N consecutive completions
  late_cancellation_hours: 24 // cancel within this many hours of the slot = "late"
};

// =============================================
// HELPER: Load current credibility rules from shop settings
// =============================================
async function getRules() {
  try {
    const result = await query(
      'SELECT credibility_rules FROM shop_settings WHERE id = 1'
    );
    const stored = result.rows[0]?.credibility_rules || {};
    return {
      show_up_bonus: stored.show_up_bonus ?? DEFAULT_RULES.show_up_bonus,
      no_show_penalty: stored.no_show_penalty ?? DEFAULT_RULES.no_show_penalty,
      streak_bonus: stored.streak_bonus ?? DEFAULT_RULES.streak_bonus,
      min_credibility: stored.min_credibility ?? DEFAULT_RULES.min_credibility,
      late_cancellation_penalty: stored.late_cancellation_penalty ?? DEFAULT_RULES.late_cancellation_penalty,
      free_cancellation_threshold: stored.free_cancellation_threshold ?? DEFAULT_RULES.free_cancellation_threshold,
      early_cancellation_penalty: stored.early_cancellation_penalty ?? DEFAULT_RULES.early_cancellation_penalty,
      reschedule_penalty: stored.reschedule_penalty ?? DEFAULT_RULES.reschedule_penalty,
      streak_bonus_interval: stored.streak_bonus_interval ?? DEFAULT_RULES.streak_bonus_interval,
      late_cancellation_hours: stored.late_cancellation_hours ?? DEFAULT_RULES.late_cancellation_hours
    };
  } catch (error) {
    console.error('⚠️ Could not load credibility rules, using defaults:', error.message);
    return { ...DEFAULT_RULES };
  }
}

// =============================================
// HELPER: Classify a cancellation as 'no-show' | 'late' | 'early'
// =============================================
async function getCancellationType(appointmentDate, appointmentTime) {
  const rules = await getRules();
  const d = localDateStr(appointmentDate);
  // pg returns TIME columns as strings ('HH:MM:SS'); guard against any other shape
  const rawTime = typeof appointmentTime === 'string'
    ? appointmentTime
    : String(appointmentTime || '');
  const tMatch = rawTime.match(/^(\d{2}):(\d{2})/);
  if (!tMatch) return 'early';
  const t = `${tMatch[1]}:${tMatch[2]}`;

  const appointment = new Date(`${d}T${t}:00`);
  if (isNaN(appointment.getTime())) return 'early';

  const diffMs = appointment.getTime() - Date.now();

  if (diffMs < 0) return 'no-show'; // appointment time already passed
  if (diffMs <= rules.late_cancellation_hours * 60 * 60 * 1000) return 'late';
  return 'early';
}

// =============================================
// CREDIBILITY FUNCTIONS
// =============================================

/**
 * Get a client's credibility score
 */
async function getByClientId(clientId) {
  const result = await query(
    `SELECT * FROM credibility WHERE client_id = $1`,
    [clientId]
  );

  if (result.rows.length === 0) {
    // Create default record if it doesn't exist
    const id = uuidv4();
    await query(
      `INSERT INTO credibility (id, client_id, score, total_completed, total_no_shows, total_cancellations, current_streak)
       VALUES ($1, $2, 50, 0, 0, 0, 0)`,
      [id, clientId]
    );

    const newResult = await query(
      `SELECT * FROM credibility WHERE client_id = $1`,
      [clientId]
    );
    return newResult.rows[0];
  }

  return result.rows[0];
}

/**
 * Update a client's credibility score
 */
async function updateScore(clientId, change, reason) {
  // Get current record
  const record = await getByClientId(clientId);
  const currentScore = record.score;

  // Calculate new score (0-100 range)
  let newScore = Math.max(0, Math.min(100, currentScore + change));

  // Update the record
  await query(
    `UPDATE credibility 
     SET score = $1, updated_at = CURRENT_TIMESTAMP 
     WHERE client_id = $2`,
    [newScore, clientId]
  );

  // Log the change
  console.log(`📊 Credibility: Client ${clientId} changed by ${change} (${reason}) → ${newScore}`);

  return {
    clientId,
    oldScore: currentScore,
    newScore,
    change,
    reason
  };
}

/**
 * Record a completed appointment (increase score, track streak)
 * ✅ Uses configured show_up_bonus + streak_bonus every N consecutive completions
 */
async function recordCompleted(clientId) {
  const rules = await getRules();

  // Get current record
  const record = await getByClientId(clientId);
  const newStreak = (record.current_streak || 0) + 1;

  // Update counts and streak
  await query(
    `UPDATE credibility 
     SET total_completed = total_completed + 1,
         current_streak = $1,
         updated_at = CURRENT_TIMESTAMP
     WHERE client_id = $2`,
    [newStreak, clientId]
  );

  // Show-up bonus, plus streak bonus on every N-th consecutive completion
  let change = rules.show_up_bonus;
  let reason = 'Completed appointment';

  const interval = Math.max(1, rules.streak_bonus_interval || 1);
  if (newStreak >= interval && newStreak % interval === 0) {
    change += rules.streak_bonus;
    reason = `Completed appointment (${newStreak} streak +${rules.streak_bonus} bonus)`;
  }

  return updateScore(clientId, change, reason);
}

/**
 * Record a no-show (decrease score, reset streak)
 * ✅ Uses configured no_show_penalty
 */
async function recordNoShow(clientId) {
  const rules = await getRules();

  // Update counts and reset streak
  await query(
    `UPDATE credibility 
     SET total_no_shows = total_no_shows + 1,
         current_streak = 0,
         updated_at = CURRENT_TIMESTAMP
     WHERE client_id = $1`,
    [clientId]
  );

  return updateScore(clientId, -rules.no_show_penalty, 'No-show appointment');
}

/**
 * Record a cancellation (decrease score, reset streak)
 * ✅ Uses configured late_cancellation_penalty / early_cancellation_penalty
 * ✅ Free cancellation for clients at/above free_cancellation_threshold
 */
async function recordCancellation(clientId, isLate = false) {
  const rules = await getRules();

  // Get current record (needed for free-cancellation threshold)
  const record = await getByClientId(clientId);

  // Free cancellation for high-credibility clients — truly free:
  // no penalty, no count, no streak reset.
  if (record.score >= rules.free_cancellation_threshold) {
    return updateScore(clientId, 0, 'Free cancellation (high credibility)');
  }

  // Update counts and reset streak
  await query(
    `UPDATE credibility 
     SET total_cancellations = total_cancellations + 1,
         current_streak = 0,
         updated_at = CURRENT_TIMESTAMP
     WHERE client_id = $1`,
    [clientId]
  );

  const penalty = isLate ? -rules.late_cancellation_penalty : -rules.early_cancellation_penalty;
  const reason = isLate ? 'Late cancellation' : 'Early cancellation';

  return updateScore(clientId, penalty, reason);
}

/**
 * Record a reschedule (small penalty)
 * ✅ Uses configured reschedule_penalty
 */
async function recordReschedule(clientId) {
  const rules = await getRules();
  return updateScore(clientId, -rules.reschedule_penalty, 'Rescheduled appointment');
}

/**
 * Check if a client has good standing (score >= min_credibility)
 * ✅ Uses configured min_credibility
 */
async function hasGoodStanding(clientId) {
  const rules = await getRules();
  const record = await getByClientId(clientId);
  return record.score >= rules.min_credibility;
}

/**
 * Get credibility stats for all clients (owner view)
 */
async function getStats() {
  const result = await query(
    `SELECT 
      AVG(score) as avg_score,
      MIN(score) as min_score,
      MAX(score) as max_score,
      COUNT(*) as total_clients,
      COUNT(*) FILTER (WHERE score >= 70) as high_credibility,
      COUNT(*) FILTER (WHERE score >= 50 AND score < 70) as medium_credibility,
      COUNT(*) FILTER (WHERE score < 50) as low_credibility
    FROM credibility`
  );

  return result.rows[0];
}

/**
 * Get clients with low credibility (owner view)
 */
async function getLowCredibilityClients(threshold = 40, limit = 20) {
  const result = await query(
    `SELECT 
      u.id, u.name, u.email, u.phone,
      c.score, c.total_completed, c.total_no_shows, c.total_cancellations, c.current_streak
    FROM credibility c
    LEFT JOIN users u ON c.client_id = u.id
    WHERE c.score < $1
    ORDER BY c.score ASC
    LIMIT $2`,
    [threshold, limit]
  );

  return result.rows;
}

/**
 * Get credibility history for a client
 */
async function getHistory(clientId, limit = 20) {
  // Note: We're not storing history in a separate table yet,
  // so we'll return a summary based on the current record
  const record = await getByClientId(clientId);

  return {
    clientId,
    currentScore: record.score,
    totalCompleted: record.total_completed,
    totalNoShows: record.total_no_shows,
    totalCancellations: record.total_cancellations,
    currentStreak: record.current_streak || 0,
    // We could add a history table later
  };
}

/**
 * Get credibility tier label
 */
function getTier(score) {
  if (score >= 80) return 'Excellent 🌟';
  if (score >= 60) return 'Good ✅';
  if (score >= 40) return 'Fair ⚠️';
  if (score >= 20) return 'Poor ❌';
  return 'Very Poor 🚫';
}

/**
 * Get credibility color (for UI)
 */
function getColor(score) {
  if (score >= 80) return 'green';
  if (score >= 60) return 'blue';
  if (score >= 40) return 'yellow';
  if (score >= 20) return 'orange';
  return 'red';
}

// =============================================
// EXPORTS
// =============================================

module.exports = {
  getRules,
  getCancellationType,
  getByClientId,
  updateScore,
  recordCompleted,
  recordNoShow,
  recordCancellation,
  recordReschedule,
  hasGoodStanding,
  getStats,
  getLowCredibilityClients,
  getHistory,
  getTier,
  getColor,
};
