// src/routes/auth.js
// Authentication routes - register, login, profile, avatar

const express = require('express');
const path = require('path');
const jwt = require('jsonwebtoken');
const User = require('../models/User');
const { uploadAvatar, deleteAvatarFile, uploadAvatarBuffer } = require('../middleware/upload');
const { authenticate } = require('../middleware/auth');
const { validateRegistration } = require('../utils/validation');
const { createLogger } = require('../utils/logger');
const log = createLogger('AUTH');

const router = express.Router();

// =============================================
// HELPER: Generate JWT Token
// =============================================

function generateToken(user) {
  return jwt.sign(
    { 
      id: user.id, 
      email: user.email, 
      role: user.role 
    },
    process.env.JWT_SECRET,
    { expiresIn: '7d' }
  );
}

// =============================================
// ROUTES
// =============================================

/**
 * POST /api/auth/register
 * Register a new user
 */
router.post('/register', async (req, res) => {
  const { email, password, name, phone, role } = req.body;
  log.info(`Register: ${email} as ${role}`);

  try {
    // Validate input: email format, password length, name length, role, phone
    const validation = validateRegistration({ email, password, name, phone, role });
    if (!validation.valid) {
      log.warn(`Register rejected: ${validation.errors.join('; ')}`);
      return res.status(400).json({
        success: false,
        error: validation.errors.join('; ')
      });
    }

    // Check if user already exists
    const existing = await User.findByEmail(email);
    if (existing) {
      log.warn(`Register blocked: ${email} already exists (${existing.role})`);
      return res.status(400).json({
        success: false,
        error: 'Email already registered'
      });
    }

    // Owner registration requires a secret key
    if (role === 'owner') {
      const ownerSecret = req.headers['x-owner-secret'];
      if (ownerSecret !== process.env.OWNER_REGISTRATION_SECRET) {
        log.warn(`Owner register blocked: invalid secret`);
        return res.status(403).json({
          success: false,
          error: 'Owner registration is restricted. Please contact support.'
        });
      }
    }

    // Create the user
    const user = await User.create({ email, password, name, phone, role });
    log.info(`User created: ${user.email} (${user.role})`);

    // Real-time: owner barber/client lists should update instantly when a user is
    // created. A directory listing exists only in the owner portal.
    const realtime = require('../services/realtime');
    realtime.emit(
      'users:changed',
      { type: 'created', userId: user.id, role: user.role },
      { roles: ['owner'] }
    );

    // Generate token
    const token = generateToken(user);

    res.status(201).json({
      success: true,
      data: {
        user,
        token
      },
      message: `Welcome ${user.name}!`
    });

  } catch (error) {
    log.error(`Registration failed: ${error.message}`);
    res.status(500).json({
      success: false,
      error: 'Registration failed: ' + error.message
    });
  }
});

/**
 * POST /api/auth/login
 * Login a user
 * ✅ FIXED: Added is_active check
 */
router.post('/login', async (req, res) => {
  const { email, password } = req.body;
  log.info(`Login: ${email}`);

  try {
    // Validate required fields
    if (!email || !password) {
      log.warn(`Login rejected: missing fields`);
      return res.status(400).json({
        success: false,
        error: 'Email and password are required'
      });
    }

    // Find user
    const user = await User.findByEmail(email);
    if (!user) {
      return res.status(401).json({
        success: false,
        error: 'Invalid email or password'
      });
    }

    // ✅ CHECK IF USER IS ACTIVE
    if (user.is_active === false) {
      log.warn(`Login blocked: ${email} deactivated`);
      return res.status(403).json({
        success: false,
        error: 'Your account has been deactivated. Please contact the administrator.'
      });
    }

    // Check password
    const isMatch = await User.comparePassword(password, user.password_hash);
    if (!isMatch) {
      log.warn(`Login failed: wrong password (${email})`);
      return res.status(401).json({
        success: false,
        error: 'Invalid email or password'
      });
    }

    // Remove password_hash from response
    const { password_hash, ...userWithoutPassword } = user;

    // Generate token
    const token = generateToken(user);
    log.info(`Login OK: ${user.email} (${user.role})`);

    res.json({
      success: true,
      data: {
        user: userWithoutPassword,
        token
      },
      message: `Welcome back ${user.name}!`
    });

  } catch (error) {
    log.error(`Login failed: ${error.message}`);
    res.status(500).json({
      success: false,
      error: 'Login failed: ' + error.message
    });
  }
});

/**
 * GET /api/auth/me
 * Get current user (requires authentication)
 */
router.get('/me', async (req, res) => {
  try {
    // Get token from header
    const token = req.headers.authorization?.split(' ')[1];
    if (!token) {
      return res.status(401).json({
        success: false,
        error: 'No token provided'
      });
    }

    // Verify token
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    
    // Get user
    const user = await User.findById(decoded.id);
    if (!user) {
      return res.status(404).json({
        success: false,
        error: 'User not found'
      });
    }

    res.json({
      success: true,
      data: user
    });

  } catch (error) {
    if (error.name !== 'JsonWebTokenError') console.error('Get user error:', error.message);
    
    if (error.name === 'JsonWebTokenError') {
      return res.status(401).json({
        success: false,
        error: 'Invalid token'
      });
    }
    
    res.status(500).json({
      success: false,
      error: 'Failed to get user: ' + error.message
    });
  }
});

/**
 * PUT /api/auth/profile
 * Update user profile (requires authentication)
 */
router.put('/profile', async (req, res) => {
  try {
    // Get token from header
    const token = req.headers.authorization?.split(' ')[1];
    if (!token) {
      return res.status(401).json({
        success: false,
        error: 'No token provided'
      });
    }

    // Verify token
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    
    const { name, phone, avatar_url } = req.body;
    
    // Update user
    const user = await User.update(decoded.id, { name, phone, avatar_url });
    if (!user) {
      return res.status(404).json({
        success: false,
        error: 'User not found'
      });
    }

    // Real-time: owner lists should show the new name/phone without a reload
    const realtime = require('../services/realtime');
    realtime.emit(
      'users:changed',
      { type: 'updated', userId: decoded.id, role: user.role },
      { roles: ['owner'] }
    );

    res.json({
      success: true,
      data: user,
      message: 'Profile updated successfully'
    });

  } catch (error) {
    if (error.name !== 'JsonWebTokenError') console.error('Profile error:', error.message);
    
    if (error.name === 'JsonWebTokenError') {
      return res.status(401).json({
        success: false,
        error: 'Invalid token'
      });
    }
    
    res.status(500).json({
      success: false,
      error: 'Failed to update profile: ' + error.message
    });
  }
});

/**
 * PUT /api/auth/password
 * Change password (requires authentication)
 */
router.put('/password', async (req, res) => {
  try {
    // Get token from header
    const token = req.headers.authorization?.split(' ')[1];
    if (!token) {
      return res.status(401).json({
        success: false,
        error: 'No token provided'
      });
    }

    // Verify token
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    
    const { currentPassword, newPassword } = req.body;
    
    if (!currentPassword || !newPassword) {
      return res.status(400).json({
        success: false,
        error: 'Current password and new password are required'
      });
    }

    if (newPassword.length < 6) {
      return res.status(400).json({
        success: false,
        error: 'New password must be at least 6 characters'
      });
    }

    // Get user with password
    const user = await User.findByEmail(decoded.email);
    if (!user) {
      return res.status(404).json({
        success: false,
        error: 'User not found'
      });
    }

    // Check current password
    const isMatch = await User.comparePassword(currentPassword, user.password_hash);
    if (!isMatch) {
      return res.status(401).json({
        success: false,
        error: 'Current password is incorrect'
      });
    }

    // Update password
    await User.updatePassword(decoded.id, newPassword);

    res.json({
      success: true,
      message: 'Password changed successfully'
    });

  } catch (error) {
    if (error.name !== 'JsonWebTokenError') console.error('Password error:', error.message);
    
    if (error.name === 'JsonWebTokenError') {
      return res.status(401).json({
        success: false,
        error: 'Invalid token'
      });
    }
    
    res.status(500).json({
      success: false,
      error: 'Failed to change password: ' + error.message
    });
  }
});

// =============================================
// ✅ AVATAR UPLOAD & DELETE (FIXED)
// =============================================

/**
 * POST /api/auth/avatar
 * Upload a profile picture (requires authentication)
 */
router.post('/avatar', authenticate, uploadAvatar, async (req, res) => {
  try {
    const userId = req.userId;
    
    if (!req.file) {
      return res.status(400).json({
        success: false,
        error: 'No image file provided'
      });
    }

    console.log('📸 Avatar upload received for user:', userId);

    // Remove the old avatar from Supabase Storage first
    const user = await User.findById(userId);
    if (user && user.avatar_url) {
      try {
        await deleteAvatarFile(user.avatar_url);
      } catch (cleanupError) {
        console.error('❌ Old avatar cleanup failed:', cleanupError.message);
      }
    }

    // Unique filename: avatar-{userId}-{timestamp}-{random}.{ext}
    const ext = path.extname(req.file.originalname) || '.png';
    const filename = `avatar-${userId}-${Date.now()}-${Math.round(Math.random() * 1e9)}${ext}`;

    // Upload to Supabase Storage and get the permanent public URL
    const avatarUrl = await uploadAvatarBuffer(req.file.buffer, filename, req.file.mimetype);
    const updatedUser = await User.update(userId, { avatar_url: avatarUrl });

    console.log('✅ Avatar uploaded to Supabase Storage for user:', userId);

    res.json({
      success: true,
      data: {
        avatar_url: avatarUrl,
        user: updatedUser
      },
      message: 'Profile picture updated successfully'
    });

  } catch (error) {
    console.error('Avatar upload failed:', error.message);
    res.status(500).json({
      success: false,
      error: 'Failed to upload avatar: ' + error.message
    });
  }
});

/**
 * DELETE /api/auth/avatar
 * Delete profile picture (requires authentication)
 */
router.delete('/avatar', authenticate, async (req, res) => {
  try {
    const userId = req.userId;
    
    const user = await User.findById(userId);
    if (!user) {
      return res.status(404).json({
        success: false,
        error: 'User not found'
      });
    }

    console.log('🗑️ Deleting avatar for user:', userId);

    if (user.avatar_url) {
      // Delete the file from Supabase Storage
      try {
        await deleteAvatarFile(user.avatar_url);
      } catch (deleteError) {
        console.error('❌ Avatar delete failed:', deleteError.message);
      }
      // Update user to remove avatar
      await User.update(userId, { avatar_url: null });
    }

    const updatedUser = await User.findById(userId);

    res.json({
      success: true,
      data: {
        user: updatedUser
      },
      message: 'Profile picture removed successfully'
    });

  } catch (error) {
    console.error('Avatar delete failed:', error.message);
    res.status(500).json({
      success: false,
      error: 'Failed to delete avatar: ' + error.message
    });
  }
});

module.exports = router;