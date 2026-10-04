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
const userCache = require('../utils/userCache');
const { tokenVersionAllows } = require('../utils/tokenVersion');
const { roleNeedsOwnerSession, ownerSecretAccepted } = require('../utils/authorization');
const log = createLogger('AUTH');

const router = express.Router();

// =============================================
// HELPER: Generate JWT Token
// =============================================

function generateToken(user) {
  // `tv` is the account's token_version at issue time. authenticate() compares
  // it on every request, so bumping the column (password change, deactivation)
  // revokes every token issued before the bump.
  return jwt.sign(
    {
      id: user.id,
      email: user.email,
      role: user.role,
      tv: Number(user.token_version) || 0
    },
    process.env.JWT_SECRET,
    { expiresIn: '7d' }
  );
}

/**
 * The caller's own account, resolved from the Bearer token — or null.
 *
 * Registration is a PUBLIC route (a client signs themselves up, there is no
 * session to require), so it cannot use the authenticate middleware. But
 * creating a BARBER is not a public act, and that has to be proved somehow —
 * this is how, and it deliberately returns null for anything it cannot
 * positively confirm (no header, bad signature, expired, deleted or
 * deactivated account).
 */
async function authenticatedUserOrNull(req) {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return null;
  try {
    const decoded = jwt.verify(header.slice(7), process.env.JWT_SECRET);
    const user = await userCache.lookup(decoded.id, () => User.findById(decoded.id));
    if (!user || user.is_active === false) return null;
    // Same revocation rule as authenticate(): a stale or malformed `tv` is not
    // a valid session, so an owner gate cannot be passed with an old token.
    if (!tokenVersionAllows(user, decoded)) return null;
    return user;
  } catch {
    return null;
  }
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

    // ── WHO MAY CREATE WHICH ACCOUNT ──────────────────────────────────────
    // Checked BEFORE the email lookup on purpose: an unauthorized caller must
    // not learn from the error whether an address is already registered.
    //
    // A barber is staff, so only the owner creates one. This used to be
    // honoured for anybody who could reach the endpoint, and the new account
    // landed behind every barber-only route (other customers' names, phone
    // numbers and appointments included). The owner portal's "add barber"
    // dialog is the intended caller and sends the owner's session.
    if (roleNeedsOwnerSession(role)) {
      const requester = await authenticatedUserOrNull(req);
      if (!requester || requester.role !== 'owner') {
        log.warn(`Register blocked: ${email} asked for role 'barber' without an owner session`);
        return res.status(403).json({
          success: false,
          error: 'Only the shop owner can create barber accounts.'
        });
      }
    }

    // Owner signup stays gated by the shared secret — but it FAILS CLOSED when
    // the secret is not configured at all. The old comparison checked the
    // header against the env var directly, so on a deployment where
    // OWNER_REGISTRATION_SECRET was never set it compared undefined to
    // undefined, and a request that simply omitted the header became an owner.
    if (role === 'owner') {
      const accepted = ownerSecretAccepted({
        expected: process.env.OWNER_REGISTRATION_SECRET,
        provided: req.headers['x-owner-secret'],
      });
      if (!accepted) {
        if (!process.env.OWNER_REGISTRATION_SECRET) {
          log.error('Owner register refused: OWNER_REGISTRATION_SECRET is not configured');
          return res.status(503).json({
            success: false,
            error: 'Owner registration is not available right now.'
          });
        }
        log.warn(`Owner register blocked: invalid secret`);
        return res.status(403).json({
          success: false,
          error: 'Owner registration is restricted. Please contact support.'
        });
      }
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
router.get('/me', authenticate, async (req, res) => {
  // authenticate() has already verified the signature, expiry, account state
  // and session version, and attached the current row as req.user — a second
  // lookup here would only repeat a ~500 ms read for the same answer.
  res.json({
    success: true,
    data: req.user
  });
});

/**
 * PUT /api/auth/profile
 * Update user profile (requires authentication)
 */
router.put('/profile', authenticate, async (req, res) => {
  try {
    const { name, phone, avatar_url } = req.body;

    // Update user
    const user = await User.update(req.userId, { name, phone, avatar_url });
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
      { type: 'updated', userId: req.userId, role: user.role },
      { roles: ['owner'] }
    );

    res.json({
      success: true,
      data: user,
      message: 'Profile updated successfully'
    });

  } catch (error) {
    console.error('Profile error:', error.message);
    res.status(500).json({
      success: false,
      error: 'Failed to update profile. Please try again.'
    });
  }
});

/**
 * PUT /api/auth/password
 * Change password (requires authentication)
 */
router.put('/password', authenticate, async (req, res) => {
  try {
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
    const user = await User.findByEmail(req.userEmail);
    if (!user) {
      return res.status(404).json({
        success: false,
        error: 'User not found'
      });
    }

    // Check current password
    const isMatch = await User.comparePassword(currentPassword, user.password_hash);
    if (!isMatch) {
      // Deliberately NOT a session failure: the token is fine, the password
      // guess was wrong. The frontend only treats a coded 401 as an expired
      // session, so this keeps the user logged in.
      return res.status(401).json({
        success: false,
        error: 'Current password is incorrect'
      });
    }

    // Update password — this also bumps token_version (User.updatePassword),
    // revoking every token issued before this change. The caller's own token
    // included: their next request asks them to log in again.
    await User.updatePassword(req.userId, newPassword);

    res.json({
      success: true,
      message: 'Password changed successfully'
    });

  } catch (error) {
    console.error('Password error:', error.message);
    res.status(500).json({
      success: false,
      error: 'Failed to change password. Please try again.'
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
    }

    // The column is cleared unconditionally, and never through update(): its
    // COALESCE reads `null` as "leave this field alone", so the old URL
    // survived the delete and the picture reappeared on the next reload. Doing
    // it outside the branch also covers a stale cached read that reported no
    // avatar while the column still held one.
    await User.clearAvatar(userId);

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