// frontend/src/lib/translateError.ts
// Translates backend API errors (raw English strings) into the active UI
// language, so alerts/toasts never show English to fr/ar users.
//
// Usage:  alert(translateApiError(t, data, 'client.dashboard.bookFailed'))
// Order:  1) structured errorCode (auth routes) → t(errorCode)
//         2) known backend message → mapped i18n key
//         3) anything else → page-level fallback key

type TFunc = (key: string, vars?: Record<string, string | number>) => string;

// Backend error string → i18n key. Only errors a user can actually hit
// during normal flows are mapped; internal "Failed to …" server errors fall
// back to the page-level fallback key instead of leaking raw English.
const BACKEND_ERROR_MAP: Record<string, string> = {
  // ---- Auth (reuse existing auth.* keys) ----
  'Invalid email or password': 'auth.invalidCreds',
  'Email and password are required': 'auth.fillFields',
  'Your account has been deactivated. Please contact the administrator.': 'auth.accountDeactivated',
  'Too many attempts. Please try again in 15 minutes.': 'auth.rateLimited',
  'Email already registered': 'auth.emailExists',
  // The API's own format rule (src/utils/validation.js). It is also checked at
  // the field, but a stale client still lands here and must not read as a
  // credential problem.
  'Invalid email format': 'auth.invalidEmail',
  'Owner registration is restricted. Please contact support.': 'auth.ownerSecretRestricted',

  // ---- Booking ----
  'Only clients and barbers can book appointments': 'errors.onlyClientsBarbers',
  'Service not found or inactive': 'errors.serviceNotFound',
  'Barber not found or inactive': 'errors.barberNotFound',
  'Barber not found': 'errors.barberNotFound',
  'Your credibility score is below the minimum required to book appointments': 'errors.credibilityTooLow',
  'Barber is not working on this date': 'errors.barberOff',
  'The barber is off on this date': 'errors.barberOff',
  'Time is outside working hours': 'errors.outsideHours',
  "This time overlaps with the barber's break time": 'errors.breakOverlap',
  'This time slot is already booked': 'errors.slotBooked',
  // Raised by the unique index when a cancelled appointment is revived onto a
  // live slot — same meaning to the user, different sentence from the server.
  'That time slot is already taken by another appointment': 'errors.slotBooked',

  // ---- Rate limiting (general API limiter) ----
  'Too many requests. Please slow down.': 'errors.rateLimited',
  'Service, date, and time are required': 'errors.missingBookingFields',
  'This slot is no longer available': 'errors.slotGone',
  'Invalid date or time format. Use YYYY-MM-DD and HH:MM': 'errors.invalidDateTime',

  // ---- Waiting list ----
  'Barber and preferred date are required': 'errors.missingWaitingFields',
  'The preferred date must be today or in the future': 'errors.pastDate',
  'The barber does not work on this day': 'errors.barberNotWorkDay',
  'You are already on the waiting list for this barber on this date': 'errors.alreadyOnWaitingList',
  'The waiting list for this date is full': 'errors.waitingListFull',

  // ---- Offers / walk-ins ----
  'This offer has expired': 'errors.offerExpired',
  'This offer has already been processed': 'errors.offerProcessed',
  'Offer not found or already processed': 'errors.offerProcessed',
  'This is a pending offer — respond to it from the waiting list or the walk-in prompt': 'errors.pendingOffer',
  'This is a pending offer — respond to it from the waiting list screen': 'errors.pendingOffer',
  'This is a pending offer, not a real booking': 'errors.pendingOffer',
  'Walk-in prompt not found or already processed': 'errors.walkinPromptProcessed',
  'Waiting list entry not found or already processed': 'errors.walkinPromptProcessed',

  // ---- Appointments ----
  'Appointment not found': 'errors.appointmentNotFound',
  'Appointment is already cancelled': 'errors.alreadyCancelled',
  'This appointment is already cancelled or completed': 'errors.alreadyCancelled',
  'Cannot cancel a completed appointment': 'errors.cannotCancelCompleted',
  'Cannot reschedule a cancelled appointment': 'errors.cannotRescheduleCancelled',
  'Cannot reschedule a completed appointment': 'errors.cannotRescheduleCompleted',
  'Cannot reschedule to a past time': 'errors.cannotReschedulePast',
  'You can only cancel appointments for yourself': 'errors.ownAppointments',
  'You can only cancel your own appointments': 'errors.ownAppointments',
  'You can only reschedule appointments for yourself': 'errors.ownAppointments',
  'You can only reschedule your own appointments': 'errors.ownAppointments',
  'You can only mark your own appointments as no-shows': 'errors.ownAppointments',
  'You can only update your own appointments': 'errors.ownAppointments',
  'You can only view your own appointments': 'errors.ownAppointments',
  'Completed appointment not found': 'errors.appointmentNotFound',
  // The server's start-time guard (src/utils/appointmentTiming.js). The barber
  // calendar answers these with the appointment's own hour; this keeps the
  // write-failure card from falling back to a generic "rejected".
  'This appointment has not started yet — it cannot be completed before its scheduled time': 'errors.appointmentNotStarted',
  'This appointment has not started yet — a no-show can only be recorded from its scheduled time': 'errors.appointmentNotStarted',

  // ---- Profile / password ----
  'Current password is incorrect': 'errors.wrongPassword',
  'New password must be at least 6 characters': 'profile.passwordTooShort',
  'No image file provided': 'errors.avatarNoImage',

  // ---- Messages ----
  'Message content is required': 'errors.messageContentRequired',
  'You can only message people you have appointments with': 'errors.messageRestricted',
  'Message not found or you are not the receiver': 'errors.messageNotFound',
  'Message not found or you are not the sender': 'errors.messageNotFound',

  // ---- Time off ----
  'Date is required (YYYY-MM-DD)': 'errors.dateRequired',
  'You already have time off on this date': 'errors.timeOffExists',
  'Time off entry not found': 'errors.timeOffNotFound',

  // ---- Reviews ----
  'A review already exists for this appointment': 'errors.reviewExists',
  'Review not found or you do not have permission to delete it': 'errors.reviewNotFound',
  'Review not found or you do not have permission to edit it': 'errors.reviewNotFound',
  'Reviews can only be deleted within 24 hours of submission': 'errors.reviewDeleteWindow',
  'Reviews can only be edited within 24 hours of submission': 'errors.reviewEditWindow',

  // ---- Services / rewards (owner) ----
  'Name, price, and duration are required': 'errors.serviceFieldsRequired',
  'Name, points_required, and reward_type are required': 'errors.rewardFieldsRequired',
  'Reward not found or inactive': 'errors.rewardNotFound',
  'Reward not found': 'errors.rewardNotFound',
  'Duration must be at least 5 minutes': 'errors.durationTooShort',
  'Price cannot be negative': 'errors.priceNegative',
  'Points required must be at least 1': 'errors.pointsTooLow',

  // ---- Search / misc ----
  'Search query must be at least 2 characters': 'errors.searchTooShort',
  'User not found': 'errors.userNotFound',
  'Client not found': 'errors.userNotFound',
  'Invalid role. Must be client, barber, or owner': 'errors.invalidRole',
  'Invalid status. Must be pending, confirmed, completed, or cancelled': 'errors.invalidStatus',
  'Invalid locale. Must be one of: en, fr, ar': 'errors.invalidLocale',
};

export function translateApiError(
  t: TFunc,
  data: { error?: string; errorCode?: string } | undefined | null,
  fallbackKey: string
): string {
  // 1) Structured error code (auth routes) — translate directly if the key exists.
  if (data?.errorCode) {
    const translated = t(data.errorCode);
    if (translated && translated !== data.errorCode) return translated;
  }
  // 2) Known backend message → mapped key.
  const raw = data?.error;
  if (raw && BACKEND_ERROR_MAP[raw]) return t(BACKEND_ERROR_MAP[raw]);
  // 3) Unknown (e.g. server "Failed to …" errors) → page-level fallback.
  return t(fallbackKey);
}
