// src/models/Loyalty.js
// Loyalty model - points, tiers, rewards

const { query } = require('../config/database');
const { v4: uuidv4 } = require('uuid');

// =============================================
// LOYALTY CONSTANTS
// =============================================

const TIERS = {
  BRONZE: { name: 'Bronze', minPoints: 0, emoji: '🥉', multiplier: 1 },
  SILVER: { name: 'Silver', minPoints: 100, emoji: '🥈', multiplier: 1.2 },
  GOLD: { name: 'Gold', minPoints: 200, emoji: '🥇', multiplier: 1.5 },
  PLATINUM: { name: 'Platinum', minPoints: 500, emoji: '💎', multiplier: 2 },
};

const POINTS_PER_APPOINTMENT = 10;
const POINTS_PER_BONUS = 5;

// =============================================
// LOYALTY FUNCTIONS
// =============================================

/**
 * Get a client's loyalty record
 */
async function getByClientId(clientId) {
  const result = await query(
    `SELECT * FROM loyalty WHERE client_id = $1`,
    [clientId]
  );

  if (result.rows.length === 0) {
    // Create default record if it doesn't exist
    const id = uuidv4();
    await query(
      `INSERT INTO loyalty (id, client_id, points, tier)
       VALUES ($1, $2, 0, 'Bronze')`,
      [id, clientId]
    );
    
    const newResult = await query(
      `SELECT * FROM loyalty WHERE client_id = $1`,
      [clientId]
    );
    return newResult.rows[0];
  }

  return result.rows[0];
}

/**
 * Determine tier based on points
 */
function getTierFromPoints(points) {
  if (points >= TIERS.PLATINUM.minPoints) return TIERS.PLATINUM.name;
  if (points >= TIERS.GOLD.minPoints) return TIERS.GOLD.name;
  if (points >= TIERS.SILVER.minPoints) return TIERS.SILVER.name;
  return TIERS.BRONZE.name;
}

/**
 * Add points to a client's loyalty account
 */
async function addPoints(clientId, points, reason) {
  // Get current record
  const record = await getByClientId(clientId);
  const currentPoints = record.points;
  const currentTier = record.tier;

  const newPoints = currentPoints + points;
  const newTier = getTierFromPoints(newPoints);

  // Update loyalty
  await query(
    `UPDATE loyalty 
     SET points = $1, tier = $2, updated_at = CURRENT_TIMESTAMP
     WHERE client_id = $3`,
    [newPoints, newTier, clientId]
  );

  // Check if tier upgraded
  let tierUpgraded = false;
  if (newTier !== currentTier && points > 0) {
    tierUpgraded = true;
    console.log(`🌟 Client ${clientId} upgraded from ${currentTier} to ${newTier}`);
  }

  console.log(`🪙 Loyalty: Client ${clientId} +${points} points (${reason}) → ${newPoints} total`);

  return {
    clientId,
    oldPoints: currentPoints,
    newPoints,
    pointsEarned: points,
    oldTier: currentTier,
    newTier,
    tierUpgraded,
    reason
  };
}

/**
 * Record a completed appointment (earn points)
 */
async function recordCompletedAppointment(clientId) {
  return addPoints(clientId, POINTS_PER_APPOINTMENT, 'Completed appointment');
}

/**
 * Record a bonus (extra points)
 */
async function recordBonus(clientId, reason) {
  return addPoints(clientId, POINTS_PER_BONUS, `Bonus: ${reason}`);
}

/**
 * Redeem points for a reward
 */
async function redeemPoints(clientId, rewardId) {
  // Get the reward
  const rewardResult = await query(
    `SELECT * FROM loyalty_rewards WHERE id = $1 AND is_active = true`,
    [rewardId]
  );

  if (rewardResult.rows.length === 0) {
    throw new Error('Reward not found or inactive');
  }

  const reward = rewardResult.rows[0];

  // Get client's loyalty
  const loyalty = await getByClientId(clientId);

  if (loyalty.points < reward.points_required) {
    throw new Error(`Insufficient points. Need ${reward.points_required}, have ${loyalty.points}`);
  }

  // Deduct points
  const newPoints = loyalty.points - reward.points_required;
  const newTier = getTierFromPoints(newPoints);

  await query(
    `UPDATE loyalty 
     SET points = $1, tier = $2, updated_at = CURRENT_TIMESTAMP
     WHERE client_id = $3`,
    [newPoints, newTier, clientId]
  );

  // Log the redemption
  console.log(`🎁 Client ${clientId} redeemed ${reward.points_required} points for ${reward.name}`);

  return {
    clientId,
    rewardName: reward.name,
    pointsSpent: reward.points_required,
    remainingPoints: newPoints,
    message: `Redeemed ${reward.name} for ${reward.points_required} points`
  };
}

/**
 * Get all available rewards
 */
async function getRewards(includeInactive = false) {
  let sql = 'SELECT * FROM loyalty_rewards';
  
  if (!includeInactive) {
    sql += ' WHERE is_active = true';
  }
  
  sql += ' ORDER BY points_required ASC';
  
  const result = await query(sql);
  return result.rows;
}

/**
 * Create a new reward (owner only)
 */
async function createReward(data) {
  const { name, description, points_required, reward_type, value } = data;
  
  const id = uuidv4();

  const result = await query(
    `INSERT INTO loyalty_rewards (id, name, description, points_required, reward_type, value)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING *`,
    [id, name, description || null, points_required, reward_type, value || null]
  );

  return result.rows[0];
}

/**
 * Update a reward (owner only)
 */
async function updateReward(id, data) {
  const { name, description, points_required, reward_type, value, is_active } = data;

  const updates = [];
  const values = [];
  let paramCount = 1;

  if (name !== undefined) {
    updates.push(`name = $${paramCount++}`);
    values.push(name);
  }
  if (description !== undefined) {
    updates.push(`description = $${paramCount++}`);
    values.push(description);
  }
  if (points_required !== undefined) {
    updates.push(`points_required = $${paramCount++}`);
    values.push(points_required);
  }
  if (reward_type !== undefined) {
    updates.push(`reward_type = $${paramCount++}`);
    values.push(reward_type);
  }
  if (value !== undefined) {
    updates.push(`value = $${paramCount++}`);
    values.push(value);
  }
  if (is_active !== undefined) {
    updates.push(`is_active = $${paramCount++}`);
    values.push(is_active);
  }

  if (updates.length === 0) {
    return null;
  }

  updates.push(`updated_at = CURRENT_TIMESTAMP`);
  values.push(id);

  const result = await query(
    `UPDATE loyalty_rewards SET ${updates.join(', ')} 
     WHERE id = $${paramCount}
     RETURNING *`,
    values
  );

  return result.rows[0] || null;
}

/**
 * Delete a reward (owner only)
 */
async function deleteReward(id) {
  const result = await query(
    'DELETE FROM loyalty_rewards WHERE id = $1 RETURNING id',
    [id]
  );
  return result.rows[0] || null;
}

/**
 * Get loyalty stats for all clients (owner view)
 */
async function getStats() {
  const result = await query(
    `SELECT 
      SUM(points) as total_points,
      AVG(points) as avg_points,
      COUNT(*) as total_clients,
      COUNT(*) FILTER (WHERE tier = 'Bronze') as bronze,
      COUNT(*) FILTER (WHERE tier = 'Silver') as silver,
      COUNT(*) FILTER (WHERE tier = 'Gold') as gold,
      COUNT(*) FILTER (WHERE tier = 'Platinum') as platinum
    FROM loyalty`
  );

  return result.rows[0];
}

/**
 * Get top clients by loyalty points
 */
async function getTopClients(limit = 10) {
  const result = await query(
    `SELECT 
      u.id, u.name, u.email, u.avatar_url,
      l.points, l.tier
    FROM loyalty l
    LEFT JOIN users u ON l.client_id = u.id
    WHERE u.role = 'client'
    ORDER BY l.points DESC
    LIMIT $1`,
    [limit]
  );

  return result.rows;
}

/**
 * Get tier benefits (for display)
 */
function getTierBenefits() {
  return {
    Bronze: {
      name: 'Bronze',
      emoji: '🥉',
      minPoints: 0,
      benefits: ['Standard service booking'],
      multiplier: 1,
    },
    Silver: {
      name: 'Silver',
      emoji: '🥈',
      minPoints: 100,
      benefits: ['Priority booking', '5% discount on services'],
      multiplier: 1.2,
    },
    Gold: {
      name: 'Gold',
      emoji: '🥇',
      minPoints: 200,
      benefits: ['VIP priority booking', '10% discount on services', 'Free drink on arrival'],
      multiplier: 1.5,
    },
    Platinum: {
      name: 'Platinum',
      emoji: '💎',
      minPoints: 500,
      benefits: ['Elite priority booking', '15% discount on services', 'Free premium service', 'Personal barber concierge'],
      multiplier: 2,
    },
  };
}

/**
 * Get next tier for a client
 */
async function getNextTier(clientId) {
  const record = await getByClientId(clientId);
  const currentPoints = record.points;
  const currentTier = record.tier;

  const tiers = Object.values(TIERS);
  const currentIndex = tiers.findIndex(t => t.name === currentTier);
  
  if (currentIndex === tiers.length - 1) {
    return null; // Already at highest tier
  }

  const nextTier = tiers[currentIndex + 1];
  const pointsNeeded = nextTier.minPoints - currentPoints;

  return {
    nextTierName: nextTier.name,
    nextTierEmoji: nextTier.emoji,
    pointsNeeded: Math.max(0, pointsNeeded),
    currentPoints,
  };
}

// =============================================
// EXPORTS
// =============================================

module.exports = {
  // Constants
  TIERS,
  POINTS_PER_APPOINTMENT,
  POINTS_PER_BONUS,

  // Core functions
  getByClientId,
  getTierFromPoints,
  addPoints,
  recordCompletedAppointment,
  recordBonus,
  redeemPoints,

  // Rewards
  getRewards,
  createReward,
  updateReward,
  deleteReward,

  // Stats
  getStats,
  getTopClients,
  getTierBenefits,
  getNextTier,
};