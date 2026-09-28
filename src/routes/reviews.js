// src/routes/reviews.js
// Reviews routes - Client reviews for barbers and services

const express = require('express');
const { query } = require('../config/database');
const { authenticate, requireClient } = require('../middleware/auth');
const { v4: uuidv4 } = require('uuid');

const { uuidParam } = require('../middleware/validateUuid');

const router = express.Router();

router.param('id', uuidParam('review ID'));
router.param('appointmentId', uuidParam('appointment ID'));
router.param('barberId', uuidParam('barber ID'));

// =============================================
// POST /api/reviews
// Submit a review for a completed appointment
// =============================================
router.post('/', authenticate, requireClient, async (req, res) => {
  try {
    const { 
      appointment_id, 
      barber_rating, 
      service_rating, 
      comment 
    } = req.body;
    
    const clientId = req.userId;

    // Validate required fields
    if (!appointment_id) {
      return res.status(400).json({
        success: false,
        error: 'Appointment ID is required'
      });
    }

    if (!barber_rating || barber_rating < 1 || barber_rating > 5) {
      return res.status(400).json({
        success: false,
        error: 'Barber rating must be between 1 and 5'
      });
    }

    // Check if appointment exists and belongs to this client
    const appointmentResult = await query(
      `SELECT a.*, u.name as barber_name, s.name as service_name
       FROM appointments a
       LEFT JOIN users u ON a.barber_id = u.id
       LEFT JOIN services s ON a.service_id = s.id
       WHERE a.id = $1 AND a.client_id = $2 AND a.status = 'completed'`,
      [appointment_id, clientId]
    );

    if (appointmentResult.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'Completed appointment not found'
      });
    }

    const appointment = appointmentResult.rows[0];

    // Check if review already exists for this appointment
    const existingReview = await query(
      'SELECT id FROM reviews WHERE appointment_id = $1',
      [appointment_id]
    );

    if (existingReview.rows.length > 0) {
      return res.status(409).json({
        success: false,
        error: 'A review already exists for this appointment'
      });
    }

    // Create the review
    const id = uuidv4();
    const serviceRating = service_rating || null;

    await query(
      `INSERT INTO reviews (
        id, appointment_id, client_id, barber_id, service_id,
        rating, service_rating, comment
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        id,
        appointment_id,
        clientId,
        appointment.barber_id,
        appointment.service_id || null,
        barber_rating,
        serviceRating,
        comment || null
      ]
    );

    // Get the review with details
    const result = await query(
      `SELECT r.*, 
              u.name as client_name,
              b.name as barber_name,
              s.name as service_name
       FROM reviews r
       LEFT JOIN users u ON r.client_id = u.id
       LEFT JOIN users b ON r.barber_id = b.id
       LEFT JOIN services s ON r.service_id = s.id
       WHERE r.id = $1`,
      [id]
    );

    res.status(201).json({
      success: true,
      data: result.rows[0],
      message: 'Review submitted successfully!'
    });

  } catch (error) {
    console.error('Error submitting review:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to submit review: ' + error.message
    });
  }
});

// =============================================
// GET /api/reviews/appointment/:appointmentId
// Get review for a specific appointment
// =============================================
router.get('/appointment/:appointmentId', authenticate, async (req, res) => {
  try {
    const { appointmentId } = req.params;
    const userId = req.userId;
    const userRole = req.userRole;

    const result = await query(
      `SELECT r.*, 
              u.name as client_name,
              b.name as barber_name,
              s.name as service_name
       FROM reviews r
       LEFT JOIN users u ON r.client_id = u.id
       LEFT JOIN users b ON r.barber_id = b.id
       LEFT JOIN services s ON r.service_id = s.id
       WHERE r.appointment_id = $1`,
      [appointmentId]
    );

    if (result.rows.length === 0) {
      return res.json({
        success: true,
        data: null,
        message: 'No review found for this appointment'
      });
    }

    const review = result.rows[0];

    // Check permissions
    if (userRole === 'client' && review.client_id !== userId) {
      return res.status(403).json({
        success: false,
        error: 'You can only view your own reviews'
      });
    }

    if (userRole === 'barber' && review.barber_id !== userId) {
      return res.status(403).json({
        success: false,
        error: 'You can only view reviews for yourself'
      });
    }

    res.json({
      success: true,
      data: review
    });

  } catch (error) {
    console.error('Error fetching review:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch review: ' + error.message
    });
  }
});

// =============================================
// GET /api/reviews/barber/:barberId
// Get all reviews for a barber
// =============================================
router.get('/barber/:barberId', authenticate, async (req, res) => {
  try {
    const { barberId } = req.params;
    const { limit = 20, offset = 0 } = req.query;
    const userId = req.userId;
    const userRole = req.userRole;

    // Check permissions
    if (userRole === 'client') {
      // Clients can only see reviews if they have an appointment with this barber
      const hasAppointment = await query(
        `SELECT id FROM appointments 
         WHERE client_id = $1 AND barber_id = $2 AND status = 'completed'`,
        [userId, barberId]
      );
      if (hasAppointment.rows.length === 0) {
        return res.status(403).json({
          success: false,
          error: 'You can only view reviews for barbers you have visited'
        });
      }
    }

    if (userRole === 'barber' && userId !== barberId) {
      return res.status(403).json({
        success: false,
        error: 'You can only view your own reviews'
      });
    }

    // Get reviews
    const result = await query(
      `SELECT r.*, 
              u.name as client_name,
              s.name as service_name
       FROM reviews r
       LEFT JOIN users u ON r.client_id = u.id
       LEFT JOIN services s ON r.service_id = s.id
       WHERE r.barber_id = $1
       ORDER BY r.created_at DESC
       LIMIT $2 OFFSET $3`,
      [barberId, parseInt(limit), parseInt(offset)]
    );

    // Get stats
    const statsResult = await query(
      `SELECT 
        COUNT(*) as total_reviews,
        AVG(rating) as avg_rating,
        AVG(service_rating) as avg_service_rating,
        COUNT(*) FILTER (WHERE rating >= 4) as positive_reviews,
        COUNT(*) FILTER (WHERE rating <= 2) as negative_reviews
       FROM reviews
       WHERE barber_id = $1`,
      [barberId]
    );

    const stats = statsResult.rows[0] || {
      total_reviews: 0,
      avg_rating: 0,
      avg_service_rating: 0,
      positive_reviews: 0,
      negative_reviews: 0
    };

    res.json({
      success: true,
      data: {
        reviews: result.rows,
        stats: {
          total: parseInt(stats.total_reviews) || 0,
          averageRating: parseFloat(stats.avg_rating) || 0,
          averageServiceRating: parseFloat(stats.avg_service_rating) || 0,
          positive: parseInt(stats.positive_reviews) || 0,
          negative: parseInt(stats.negative_reviews) || 0
        }
      }
    });

  } catch (error) {
    console.error('Error fetching barber reviews:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch reviews: ' + error.message
    });
  }
});

// =============================================
// GET /api/reviews/barber/:barberId/stats
// Get barber review stats (owner/barber only)
// =============================================
router.get('/barber/:barberId/stats', authenticate, async (req, res) => {
  try {
    const { barberId } = req.params;
    const userId = req.userId;
    const userRole = req.userRole;

    // Check permissions
    if (userRole === 'barber' && userId !== barberId) {
      return res.status(403).json({
        success: false,
        error: 'You can only view your own stats'
      });
    }

    if (userRole === 'client') {
      return res.status(403).json({
        success: false,
        error: 'Clients cannot view barber stats'
      });
    }

    // Get overall stats
    const statsResult = await query(
      `SELECT 
        COUNT(*) as total_reviews,
        AVG(rating) as avg_rating,
        AVG(service_rating) as avg_service_rating,
        MIN(rating) as min_rating,
        MAX(rating) as max_rating,
        COUNT(*) FILTER (WHERE rating >= 4) as positive_reviews,
        COUNT(*) FILTER (WHERE rating <= 2) as negative_reviews,
        COUNT(DISTINCT client_id) as unique_clients
       FROM reviews
       WHERE barber_id = $1`,
      [barberId]
    );

    // Get best services (highest rated services)
    const bestServices = await query(
      `SELECT 
        s.name as service_name,
        COUNT(r.id) as review_count,
        AVG(r.service_rating) as avg_rating
       FROM reviews r
       LEFT JOIN services s ON r.service_id = s.id
       WHERE r.barber_id = $1 AND r.service_id IS NOT NULL
       GROUP BY s.id, s.name
       HAVING COUNT(r.id) >= 3
       ORDER BY avg_rating DESC
       LIMIT 3`,
      [barberId]
    );

    // Get worst services (lowest rated services)
    const worstServices = await query(
      `SELECT 
        s.name as service_name,
        COUNT(r.id) as review_count,
        AVG(r.service_rating) as avg_rating
       FROM reviews r
       LEFT JOIN services s ON r.service_id = s.id
       WHERE r.barber_id = $1 AND r.service_id IS NOT NULL
       GROUP BY s.id, s.name
       HAVING COUNT(r.id) >= 3
       ORDER BY avg_rating ASC
       LIMIT 3`,
      [barberId]
    );

    // Get rating distribution
    const distribution = await query(
      `SELECT 
        rating,
        COUNT(*) as count
       FROM reviews
       WHERE barber_id = $1
       GROUP BY rating
       ORDER BY rating DESC`,
      [barberId]
    );

    // Get recent reviews (last 5)
    const recentReviews = await query(
      `SELECT r.*, 
              u.name as client_name,
              s.name as service_name
       FROM reviews r
       LEFT JOIN users u ON r.client_id = u.id
       LEFT JOIN services s ON r.service_id = s.id
       WHERE r.barber_id = $1
       ORDER BY r.created_at DESC
       LIMIT 5`,
      [barberId]
    );

    const stats = statsResult.rows[0] || {
      total_reviews: 0,
      avg_rating: 0,
      avg_service_rating: 0,
      min_rating: 0,
      max_rating: 0,
      positive_reviews: 0,
      negative_reviews: 0,
      unique_clients: 0
    };

    res.json({
      success: true,
      data: {
        stats: {
          totalReviews: parseInt(stats.total_reviews) || 0,
          averageRating: parseFloat(stats.avg_rating) || 0,
          averageServiceRating: parseFloat(stats.avg_service_rating) || 0,
          minRating: parseFloat(stats.min_rating) || 0,
          maxRating: parseFloat(stats.max_rating) || 0,
          positiveReviews: parseInt(stats.positive_reviews) || 0,
          negativeReviews: parseInt(stats.negative_reviews) || 0,
          uniqueClients: parseInt(stats.unique_clients) || 0
        },
        bestServices: bestServices.rows,
        worstServices: worstServices.rows,
        distribution: distribution.rows,
        recentReviews: recentReviews.rows
      }
    });

  } catch (error) {
    console.error('Error fetching barber stats:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch barber stats: ' + error.message
    });
  }
});

// =============================================
// PUT /api/reviews/:id
// Update a review (client only, within 24 hours)
// =============================================
router.put('/:id', authenticate, requireClient, async (req, res) => {
  try {
    const { id } = req.params;
    const { barber_rating, service_rating, comment } = req.body;
    const clientId = req.userId;

    // Get the review
    const reviewResult = await query(
      'SELECT * FROM reviews WHERE id = $1 AND client_id = $2',
      [id, clientId]
    );

    if (reviewResult.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'Review not found or you do not have permission to edit it'
      });
    }

    const review = reviewResult.rows[0];

    // Check if within 24 hours
    const createdAt = new Date(review.created_at);
    const now = new Date();
    const hoursDiff = (now - createdAt) / (1000 * 60 * 60);

    if (hoursDiff > 24) {
      return res.status(403).json({
        success: false,
        error: 'Reviews can only be edited within 24 hours of submission'
      });
    }

    // Build update query
    const updates = [];
    const values = [];
    let paramCount = 1;

    if (barber_rating !== undefined) {
      if (barber_rating < 1 || barber_rating > 5) {
        return res.status(400).json({
          success: false,
          error: 'Barber rating must be between 1 and 5'
        });
      }
      updates.push(`rating = $${paramCount++}`);
      values.push(barber_rating);
    }

    if (service_rating !== undefined) {
      if (service_rating !== null && (service_rating < 1 || service_rating > 5)) {
        return res.status(400).json({
          success: false,
          error: 'Service rating must be between 1 and 5'
        });
      }
      updates.push(`service_rating = $${paramCount++}`);
      values.push(service_rating);
    }

    if (comment !== undefined) {
      updates.push(`comment = $${paramCount++}`);
      values.push(comment || null);
    }

    if (updates.length === 0) {
      return res.status(400).json({
        success: false,
        error: 'No fields to update'
      });
    }

    updates.push(`updated_at = CURRENT_TIMESTAMP`);
    values.push(id);

    await query(
      `UPDATE reviews SET ${updates.join(', ')} WHERE id = $${paramCount}`,
      values
    );

    const result = await query(
      `SELECT r.*, 
              u.name as client_name,
              b.name as barber_name,
              s.name as service_name
       FROM reviews r
       LEFT JOIN users u ON r.client_id = u.id
       LEFT JOIN users b ON r.barber_id = b.id
       LEFT JOIN services s ON r.service_id = s.id
       WHERE r.id = $1`,
      [id]
    );

    res.json({
      success: true,
      data: result.rows[0],
      message: 'Review updated successfully!'
    });

  } catch (error) {
    console.error('Error updating review:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to update review: ' + error.message
    });
  }
});

// =============================================
// DELETE /api/reviews/:id
// Delete a review (client only, within 24 hours)
// =============================================
router.delete('/:id', authenticate, requireClient, async (req, res) => {
  try {
    const { id } = req.params;
    const clientId = req.userId;

    // Get the review
    const reviewResult = await query(
      'SELECT * FROM reviews WHERE id = $1 AND client_id = $2',
      [id, clientId]
    );

    if (reviewResult.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'Review not found or you do not have permission to delete it'
      });
    }

    const review = reviewResult.rows[0];

    // Check if within 24 hours
    const createdAt = new Date(review.created_at);
    const now = new Date();
    const hoursDiff = (now - createdAt) / (1000 * 60 * 60);

    if (hoursDiff > 24) {
      return res.status(403).json({
        success: false,
        error: 'Reviews can only be deleted within 24 hours of submission'
      });
    }

    await query('DELETE FROM reviews WHERE id = $1', [id]);

    res.json({
      success: true,
      message: 'Review deleted successfully'
    });

  } catch (error) {
    console.error('Error deleting review:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to delete review: ' + error.message
    });
  }
});

module.exports = router;