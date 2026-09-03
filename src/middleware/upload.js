// src/middleware/upload.js
// Avatar storage on Supabase Storage (public bucket).
// Files live in Supabase Storage, NOT on the server disk — so avatars
// survive Render redeploys/restarts (Render's disk is ephemeral).

const multer = require('multer');
const path = require('path');

const BUCKET = 'avatars';

// =============================================
// SUPABASE STORAGE HELPERS
// =============================================

function supabaseUrl() {
  return (process.env.SUPABASE_URL || '').replace(/\/+$/, '');
}

function isSupabaseConfigured() {
  return Boolean(supabaseUrl() && process.env.SUPABASE_SERVICE_ROLE_KEY);
}

/**
 * Build the permanent public URL for an avatar file
 * @param {string} filename
 * @returns {string}
 */
function publicUrl(filename) {
  return `${supabaseUrl()}/storage/v1/object/public/${BUCKET}/${encodeURIComponent(filename)}`;
}

/**
 * Upload a file buffer to the Supabase Storage bucket
 * @param {Buffer} buffer - File bytes
 * @param {string} filename - Unique filename
 * @param {string} mimetype - e.g. image/png
 * @returns {Promise<string>} - Public URL
 */
async function uploadAvatarBuffer(buffer, filename, mimetype) {
  if (!isSupabaseConfigured()) {
    throw new Error('Supabase storage is not configured (missing SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY)');
  }
  const res = await fetch(`${supabaseUrl()}/storage/v1/object/${BUCKET}/${encodeURIComponent(filename)}`, {
    method: 'POST',
    headers: {
      apikey: process.env.SUPABASE_SERVICE_ROLE_KEY,
      Authorization: `Bearer ${process.env.SUPABASE_SERVICE_ROLE_KEY}`,
      'Content-Type': mimetype || 'application/octet-stream',
      'x-upsert': 'true',
    },
    body: buffer,
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Supabase storage upload failed (${res.status}): ${text}`);
  }
  return publicUrl(filename);
}

/**
 * Delete an avatar from the bucket. Accepts a public URL or a filename.
 * @param {string} filenameOrUrl
 * @returns {Promise<void>}
 */
async function deleteAvatarObject(filenameOrUrl) {
  if (!filenameOrUrl) return;
  const filename = filenameOrUrl.split('/').pop();
  if (!filename || !isSupabaseConfigured()) return;

  const res = await fetch(`${supabaseUrl()}/storage/v1/object/${BUCKET}/${encodeURIComponent(filename)}`, {
    method: 'DELETE',
    headers: {
      apikey: process.env.SUPABASE_SERVICE_ROLE_KEY,
      Authorization: `Bearer ${process.env.SUPABASE_SERVICE_ROLE_KEY}`,
    },
  });
  if (res.status >= 400 && res.status !== 404) {
    console.error(`❌ Supabase storage delete failed (${res.status}):`, await res.text());
  }
}

// =============================================
// MULTER CONFIGURATION (memory storage — no disk)
// =============================================

const storage = multer.memoryStorage();

// Only allow images
const fileFilter = (req, file, cb) => {
  const allowedTypes = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];
  if (allowedTypes.includes(file.mimetype)) {
    cb(null, true);
  } else {
    cb(new Error('Only JPEG, PNG, GIF, and WEBP images are allowed'), false);
  }
};

const upload = multer({
  storage,
  fileFilter,
  limits: {
    fileSize: 5 * 1024 * 1024, // 5MB max
  },
});

// =============================================
// LEGACY HELPERS (kept for compatibility)
// =============================================

/**
 * Get the public URL for an avatar (kept for compatibility).
 * Legacy relative paths (/uploads/...) are rewritten to the bucket URL.
 * @param {string} filenameOrUrl
 * @returns {string|null}
 */
function getAvatarUrl(filenameOrUrl) {
  if (!filenameOrUrl) return null;
  if (filenameOrUrl.startsWith('http://') || filenameOrUrl.startsWith('https://')) {
    return filenameOrUrl;
  }
  return publicUrl(filenameOrUrl.split('/').pop());
}

/**
 * Extract filename from an avatar URL (kept for compatibility).
 * @param {string} avatarUrl
 * @returns {string|null}
 */
function extractFilename(avatarUrl) {
  if (!avatarUrl) return null;
  return avatarUrl.split('/').pop() || null;
}

// =============================================
// EXPORTS
// =============================================

module.exports = {
  uploadAvatar: upload.single('avatar'),
  getAvatarUrl,
  deleteAvatarFile: deleteAvatarObject,
  extractFilename,
  uploadAvatarBuffer,
};
