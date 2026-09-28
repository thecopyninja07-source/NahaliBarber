// src/routes/loyalty.js
// Loyalty routes - rewards management (owner only)

const express = require('express');
const { query } = require('../config/database');
const { authenticate, requireOwner } = require('../middleware/auth');
const { v4: uuidv4 } = require('uuid');

const { uuidParam } = require('../middleware/validateUuid');

const router = express.Router();

router.param('id', uuidParam('reward ID'));
router.param('clientId', uuidParam('client ID'));

// =============================================
// GET /api/loyalty/rewards
// Get all rewards (public)
// =============================================
router.get('/rewards', async (req, res) => {
  try {
    const { include_inactive } = req.query;
    
    let sql = 'SELECT * FROM loyalty_rewards';
    if (include_inactive !== 'true') {
      sql += ' WHERE is_active = true';
    }
    sql += ' ORDER BY points_required ASC';
    
    const result = await query(sql);
    res.json({
      success: true,
      data: result.rows
    });
  } catch (error) {
    console.error('Error fetching rewards:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch rewards: ' + error.message
    });
  }
});

// =============================================
// POST /api/loyalty/rewards
// Create a new reward (owner only)
// =============================================
router.post('/rewards', authenticate, requireOwner, async (req, res) => {
  try {
    const { name, description, points_required, reward_type, value, is_active } = req.body;

    // Validate required fields
    if (!name || !points_required || !reward_type) {
      return res.status(400).json({
        success: false,
        error: 'Name, points_required, and reward_type are required'
      });
    }

    if (points_required < 1) {
      return res.status(400).json({
        success: false,
        error: 'Points required must be at least 1'
      });
    }

    // Validate reward type
    const validTypes = ['discount', 'free_service', 'gift'];
    if (!validTypes.includes(reward_type)) {
      return res.status(400).json({
        success: false,
        error: 'Invalid reward_type. Must be: discount, free_service, or gift'
      });
    }

    const id = uuidv4();
    const result = await query(
      `INSERT INTO loyalty_rewards (
        id, name, description, points_required, reward_type, value, is_active
      ) VALUES ($1, $2, $3, $4, $5, $6, $7)
      RETURNING *`,
      [
        id,
        name,
        description || null,
        points_required,
        reward_type,
        value || null,
        is_active !== undefined ? is_active : true
      ]
    );

    res.status(201).json({
      success: true,
      data: result.rows[0],
      message: 'Reward created successfully'
    });

  } catch (error) {
    console.error('Error creating reward:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to create reward: ' + error.message
    });
  }
});

// =============================================
// PUT /api/loyalty/rewards/:id
// Update a reward (owner only)
// =============================================
router.put('/rewards/:id', authenticate, requireOwner, async (req, res) => {
  try {
    const { id } = req.params;
    const { name, description, points_required, reward_type, value, is_active } = req.body;

    // Check if reward exists
    const existing = await query(
      'SELECT * FROM loyalty_rewards WHERE id = $1',
      [id]
    );

    if (existing.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'Reward not found'
      });
    }

    // Build update query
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
      if (points_required < 1) {
        return res.status(400).json({
          success: false,
          error: 'Points required must be at least 1'
        });
      }
      updates.push(`points_required = $${paramCount++}`);
      values.push(points_required);
    }
    if (reward_type !== undefined) {
      const validTypes = ['discount', 'free_service', 'gift'];
      if (!validTypes.includes(reward_type)) {
        return res.status(400).json({
          success: false,
          error: 'Invalid reward_type. Must be: discount, free_service, or gift'
        });
      }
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
      return res.status(400).json({
        success: false,
        error: 'No fields to update'
      });
    }

    updates.push(`updated_at = CURRENT_TIMESTAMP`);
    values.push(id);

    const result = await query(
      `UPDATE loyalty_rewards SET ${updates.join(', ')} 
       WHERE id = $${paramCount}
       RETURNING *`,
      values
    );

    res.json({
      success: true,
      data: result.rows[0],
      message: 'Reward updated successfully'
    });

  } catch (error) {
    console.error('Error updating reward:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to update reward: ' + error.message
    });
  }
});

// =============================================
// DELETE /api/loyalty/rewards/:id
// Delete a reward (owner only)
// =============================================
router.delete('/rewards/:id', authenticate, requireOwner, async (req, res) => {
  try {
    const { id } = req.params;

    const result = await query(
      'DELETE FROM loyalty_rewards WHERE id = $1 RETURNING id',
      [id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'Reward not found'
      });
    }

    res.json({
      success: true,
      message: 'Reward deleted successfully'
    });

  } catch (error) {
    console.error('Error deleting reward:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to delete reward: ' + error.message
    });
  }
});

// =============================================
// POST /api/loyalty/redeem
// Redeem points for a reward (client only)
// =============================================
router.post('/redeem', authenticate, async (req, res) => {
  try {
    const { reward_id } = req.body;
    const clientId = req.userId;
    const userRole = req.userRole;

    if (userRole !== 'client') {
      return res.status(403).json({
        success: false,
        error: 'Only clients can redeem rewards'
      });
    }

    if (!reward_id) {
      return res.status(400).json({
        success: false,
        error: 'Reward ID is required'
      });
    }

    // Get the reward
    const rewardResult = await query(
      'SELECT * FROM loyalty_rewards WHERE id = $1 AND is_active = true',
      [reward_id]
    );

    if (rewardResult.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'Reward not found or inactive'
      });
    }

    const reward = rewardResult.rows[0];

    // Get client's loyalty
    const loyaltyResult = await query(
      'SELECT * FROM loyalty WHERE client_id = $1',
      [clientId]
    );

    if (loyaltyResult.rows.length === 0) {
      return res.status(400).json({
        success: false,
        error: 'No loyalty record found'
      });
    }

    const loyalty = loyaltyResult.rows[0];

    // Check if client has enough points
    if (loyalty.points < reward.points_required) {
      return res.status(400).json({
        success: false,
        error: `Insufficient points. Need ${reward.points_required}, have ${loyalty.points}`
      });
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

    // Log redemption
    console.log(`🎁 Client ${clientId} redeemed ${reward.points_required} points for ${reward.name}`);

    res.json({
      success: true,
      data: {
        reward: reward.name,
        points_spent: reward.points_required,
        remaining_points: newPoints,
        new_tier: newTier
      },
      message: `Successfully redeemed ${reward.name}!`
    });

  } catch (error) {
    console.error('Error redeeming reward:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to redeem reward: ' + error.message
    });
  }
});

// =============================================
// GET /api/loyalty/:clientId
// Get client's loyalty info
// =============================================
router.get('/:clientId', authenticate, async (req, res) => {
  try {
    const { clientId } = req.params;
    const userId = req.userId;
    const userRole = req.userRole;

    // Check permissions
    if (userRole === 'client' && userId !== clientId) {
      return res.status(403).json({
        success: false,
        error: 'You can only view your own loyalty'
      });
    }

    const result = await query(
      'SELECT * FROM loyalty WHERE client_id = $1',
      [clientId]
    );

    if (result.rows.length === 0) {
      // Create default record
      const id = uuidv4();
      await query(
        `INSERT INTO loyalty (id, client_id, points, tier)
         VALUES ($1, $2, 0, 'Bronze')`,
        [id, clientId]
      );
      
      const newResult = await query(
        'SELECT * FROM loyalty WHERE client_id = $1',
        [clientId]
      );
      return res.json({
        success: true,
        data: newResult.rows[0]
      });
    }

    res.json({
      success: true,
      data: result.rows[0]
    });

  } catch (error) {
    console.error('Error fetching loyalty:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch loyalty: ' + error.message
    });
  }
});

// =============================================
// HELPER: Get tier from points
// =============================================
function getTierFromPoints(points) {
  if (points >= 500) return 'Platinum';
  if (points >= 200) return 'Gold';
  if (points >= 100) return 'Silver';
  return 'Bronze';
}

module.exports = router;