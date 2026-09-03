// src/utils/validation.js
// Input validation helpers

const { localTodayStr } = require('./date');

// =============================================
// EMAIL VALIDATION
// =============================================

/**
 * Validate email format
 */
function isValidEmail(email) {
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  return emailRegex.test(email);
}

/**
 * Validate phone number (basic)
 */
function isValidPhone(phone) {
  // Remove spaces, dashes, parentheses
  const cleaned = phone.replace(/[\s\-\(\)]/g, '');
  // Check if it's a valid phone number (at least 8 digits)
  return /^\+?[0-9]{8,15}$/.test(cleaned);
}

/**
 * Validate password strength
 */
function isStrongPassword(password) {
  if (password.length < 6) {
    return { valid: false, message: 'Password must be at least 6 characters' };
  }
  return { valid: true, message: '' };
}

// =============================================
// DATE/TIME VALIDATION
// =============================================

/**
 * Validate date format (YYYY-MM-DD)
 */
function isValidDate(dateStr) {
  const regex = /^\d{4}-\d{2}-\d{2}$/;
  if (!regex.test(dateStr)) return false;
  
  const date = new Date(dateStr + 'T00:00:00');
  return date instanceof Date && !isNaN(date);
}

/**
 * Validate time format (HH:MM)
 */
function isValidTime(timeStr) {
  const regex = /^([0-1]?[0-9]|2[0-3]):[0-5][0-9]$/;
  return regex.test(timeStr);
}

/**
 * Check if date is in the past
 */
function isPastDate(dateStr) {
  const today = localTodayStr();
  return dateStr < today;
}

/**
 * Check if date is today
 */
function isToday(dateStr) {
  const today = localTodayStr();
  return dateStr === today;
}

/**
 * Check if time is in the past (for today)
 */
function isPastTime(timeStr) {
  const now = new Date();
  const [hours, minutes] = timeStr.split(':').map(Number);
  const currentHours = now.getHours();
  const currentMinutes = now.getMinutes();
  
  return hours < currentHours || (hours === currentHours && minutes < currentMinutes);
}

// =============================================
// APPOINTMENT VALIDATION
// =============================================

/**
 * Validate appointment data
 */
function validateAppointment(data) {
  const errors = [];

  if (!data.barber_id) {
    errors.push('Barber ID is required');
  }

  if (!data.service_id) {
    errors.push('Service ID is required');
  }

  if (!data.date) {
    errors.push('Date is required');
  } else if (!isValidDate(data.date)) {
    errors.push('Invalid date format. Use YYYY-MM-DD');
  }

  if (!data.time) {
    errors.push('Time is required');
  } else if (!isValidTime(data.time)) {
    errors.push('Invalid time format. Use HH:MM');
  }

  if (data.date && isPastDate(data.date)) {
    errors.push('Cannot book appointments in the past');
  }

  if (data.date && isToday(data.date) && data.time && isPastTime(data.time)) {
    errors.push('Cannot book appointments in the past');
  }

  return {
    valid: errors.length === 0,
    errors
  };
}

// =============================================
// USER VALIDATION
// =============================================

/**
 * Validate user registration data
 */
function validateRegistration(data) {
  const errors = [];

  if (!data.email) {
    errors.push('Email is required');
  } else if (!isValidEmail(data.email)) {
    errors.push('Invalid email format');
  }

  if (!data.password) {
    errors.push('Password is required');
  } else {
    const passwordCheck = isStrongPassword(data.password);
    if (!passwordCheck.valid) {
      errors.push(passwordCheck.message);
    }
  }

  if (!data.name || data.name.trim().length < 2) {
    errors.push('Name must be at least 2 characters');
  }

  if (data.role && !['client', 'barber', 'owner'].includes(data.role)) {
    errors.push('Invalid role. Must be client, barber, or owner');
  }

  if (data.phone && !isValidPhone(data.phone)) {
    errors.push('Invalid phone number');
  }

  return {
    valid: errors.length === 0,
    errors
  };
}

/**
 * Validate user login data
 */
function validateLogin(data) {
  const errors = [];

  if (!data.email) {
    errors.push('Email is required');
  } else if (!isValidEmail(data.email)) {
    errors.push('Invalid email format');
  }

  if (!data.password) {
    errors.push('Password is required');
  }

  return {
    valid: errors.length === 0,
    errors
  };
}

/**
 * Validate profile update data
 */
function validateProfileUpdate(data) {
  const errors = [];

  if (data.name && data.name.trim().length < 2) {
    errors.push('Name must be at least 2 characters');
  }

  if (data.phone && !isValidPhone(data.phone)) {
    errors.push('Invalid phone number');
  }

  if (data.email && !isValidEmail(data.email)) {
    errors.push('Invalid email format');
  }

  return {
    valid: errors.length === 0,
    errors
  };
}

// =============================================
// SERVICE VALIDATION
// =============================================

/**
 * Validate service data
 */
function validateService(data) {
  const errors = [];

  if (!data.name || data.name.trim().length < 2) {
    errors.push('Service name must be at least 2 characters');
  }

  if (data.price === undefined || data.price === null) {
    errors.push('Price is required');
  } else if (isNaN(data.price) || data.price < 0) {
    errors.push('Price must be a positive number');
  }

  if (!data.duration_minutes) {
    errors.push('Duration is required');
  } else if (isNaN(data.duration_minutes) || data.duration_minutes < 5) {
    errors.push('Duration must be at least 5 minutes');
  }

  return {
    valid: errors.length === 0,
    errors
  };
}

// =============================================
// MESSAGE VALIDATION
// =============================================

/**
 * Validate message data
 */
function validateMessage(data) {
  const errors = [];

  if (!data.content || data.content.trim().length === 0) {
    errors.push('Message content is required');
  }

  if (data.content && data.content.length > 10000) {
    errors.push('Message is too long (max 10,000 characters)');
  }

  if (!data.receiver_id && !data.conversation_id) {
    errors.push('Either receiver_id or conversation_id is required');
  }

  return {
    valid: errors.length === 0,
    errors
  };
}

// =============================================
// SHOP SETTINGS VALIDATION
// =============================================

/**
 * Validate shop settings
 */
function validateShopSettings(data) {
  const errors = [];

  if (data.shop_name && data.shop_name.trim().length < 2) {
    errors.push('Shop name must be at least 2 characters');
  }

  if (data.email && !isValidEmail(data.email)) {
    errors.push('Invalid email format');
  }

  if (data.phone && !isValidPhone(data.phone)) {
    errors.push('Invalid phone number');
  }

  return {
    valid: errors.length === 0,
    errors
  };
}

// =============================================
// WAITING LIST VALIDATION
// =============================================

/**
 * Validate waiting list join data
 */
function validateWaitingListJoin(data) {
  const errors = [];

  if (!data.barber_id) {
    errors.push('Barber ID is required');
  }

  if (!data.preferred_date) {
    errors.push('Preferred date is required');
  } else if (!isValidDate(data.preferred_date)) {
    errors.push('Invalid date format. Use YYYY-MM-DD');
  }

  if (data.preferred_time && !isValidTime(data.preferred_time)) {
    errors.push('Invalid time format. Use HH:MM');
  }

  return {
    valid: errors.length === 0,
    errors
  };
}

// =============================================
// EXPORTS
// =============================================

module.exports = {
  // Email
  isValidEmail,
  isValidPhone,
  isStrongPassword,

  // Date/Time
  isValidDate,
  isValidTime,
  isPastDate,
  isToday,
  isPastTime,

  // Appointment
  validateAppointment,

  // User
  validateRegistration,
  validateLogin,
  validateProfileUpdate,

  // Service
  validateService,

  // Message
  validateMessage,

  // Shop
  validateShopSettings,

  // Waiting List
  validateWaitingListJoin,
};