// src/services/notify.js
// Localized push notifications.
// Reads the recipient's language (users.locale) and formats the notification
// title/body from the EN/FR/AR dictionaries below, then sends via web-push.

const { query } = require('../config/database');

const LOCALES = ['en', 'fr', 'ar'];

// ------------------------------------------------------------------
// Notification templates per language.
// {placeholder} values are filled with runtime data (names, dates…).
// ------------------------------------------------------------------
const MESSAGES = {
  en: {
    'appointment.booking.client': {
      title: '📅 Appointment Booked!',
      body: 'Your {service} appointment with {barber} is confirmed for {date} at {time}.',
    },
    'appointment.booking.barber': {
      title: '📅 New Booking!',
      body: 'A new booking for {service} on {date} at {time}.',
    },
    'appointment.no_show.client': {
      title: '📵 Marked as No-Show',
      body: 'You were marked as a no-show for {service}. Your credibility score has been updated.',
    },
    'appointment.completed.client': {
      title: '⭐ Rate Your Experience!',
      body: 'How was your {service} appointment with {barber}? Tap to leave a review.',
    },
    'appointment.completed.barber': {
      title: '✅ Appointment Completed!',
      body: "{client}'s {service} appointment has been completed.",
    },
    'appointment.confirmed.client': {
      title: '✅ Appointment Confirmed!',
      body: 'Your {service} appointment with {barber} on {date} at {time} has been confirmed.',
    },
    'appointment.confirmed.barber': {
      title: '✅ Appointment Confirmed!',
      body: "{client}'s {service} appointment on {date} at {time} has been confirmed.",
    },
    'appointment.reschedule.proposed.client': {
      title: '🕐 New time proposed',
      body: '{barber} suggests {date} at {time} for your {service}. Tap to accept it, or keep your current time.',
    },
    'appointment.reschedule.accepted.barber': {
      title: '✅ New time accepted',
      body: '{client} accepted the new time — {date} at {time}.',
    },
    'appointment.reschedule.declined.barber': {
      title: '↩️ New time declined',
      body: '{client} declined the new time. The appointment stays on {date} at {time}.',
    },
    'appointment.reschedule.expired.barber': {
      title: '⌛ No answer on the new time',
      body: '{client} did not answer. The appointment stays on {date} at {time}.',
    },
    'appointment.reschedule.client': {
      title: '🔁 Client rescheduled',
      body: '{client} moved their {service} appointment to {date} at {time}.',
    },
    'appointment.cancelled.client': {
      title: '❌ Appointment Cancelled',
      body: 'Your {service} appointment on {date} at {time} was cancelled by the shop. Tap to book another time.',
    },
    'appointment.cancelled.barber': {
      title: '❌ Appointment Cancelled',
      body: '{client} cancelled their {service} appointment on {date} at {time}.',
    },
    'message.new': {
      title: '💬 New message from {sender}',
      body: '{snippet}',
    },
    'checkin.barber': {
      title: '⏰ Client Check-In',
      body: 'Did {client} show up for {service} at {time}? Mark it completed, or cancel to record a no-show.',
    },
    'reminder.barber.5m': {
      title: '⏰ Appointment in 5 Minutes',
      body: '{client} has an appointment for {service} at {time} — it starts in 5 minutes!',
    },
    'noshow.sweep.client': {
      title: '📵 Missed Appointment',
      body: 'You missed your {service} appointment. Your credibility score has been updated.',
    },
    'reminder.24h': {
      title: '⏰ 24 Hour Reminder',
      body: 'Your {service} appointment with {barber} is TOMORROW at {time}.',
    },
    'reminder.2h': {
      title: '⏰ 2 Hour Reminder',
      body: 'Your {service} appointment with {barber} is in 2 hours at {time}!',
    },
    'reminder.1h': {
      title: '⏰ 1 Hour Reminder',
      body: 'Your {service} appointment with {barber} is in 1 hour at {time}!',
    },
    'reminder.30m': {
      title: '⏰ 30 Minute Reminder',
      body: 'Your {service} appointment with {barber} is in 30 minutes at {time}!',
    },
    'reminder.15m': {
      title: '⏰ 15 Minute Reminder',
      body: 'Your {service} appointment with {barber} is in 15 minutes at {time}!',
    },
    'reminder.5m': {
      title: '⏰ 5 Minute Reminder',
      body: 'Your {service} appointment with {barber} starts in 5 minutes at {time}!',
    },
    'waitinglist.joined.client': {
      title: '🕐 You are on the waiting list!',
      body: 'You are #{position} in line for {date}. We will notify you the moment a spot opens.',
    },
    'waitinglist.offer.client': {
      title: '🕐 A spot opened!',
      body: 'A spot opened at {time} on {date} — you have {window} minutes to accept, or it goes to the next person.',
    },
    'waitinglist.broadcast.client': {
      title: '🕐 A spot opened!',
      body: 'A spot opened at {time} on {date} — book it now before it is gone!',
    },
    'waitinglist.accepted.client': {
      title: '✅ You got the slot!',
      body: 'Your {service} appointment at {time} on {date} is confirmed.',
    },
    'waitinglist.expired.client': {
      title: '⌛ Offer expired',
      body: 'The offer for {time} expired. Do not worry — you stay on the waiting list.',
    },
    'waitinglist.walkin.barber': {
      title: '🚶 Walk-in spot opened',
      body: 'A spot opened at {time} — move {name} up from {oldTime}?',
    },
    'waitinglist.filled.barber': {
      title: '✅ Slot filled!',
      body: 'Your {time} slot was filled by a waiting-list client.',
    },
    'push.test': {
      title: '🔔 Test Notification',
      body: 'This is a test push notification from Nahali Coiff!',
    },
    'error.alert': {
      title: '⚠️ New error in your shop',
      body: '{message}',
    },
  },

  fr: {
    'appointment.booking.client': {
      title: '📅 Rendez-vous réservé !',
      body: 'Votre rendez-vous {service} avec {barber} est confirmé pour le {date} à {time}.',
    },
    'appointment.booking.barber': {
      title: '📅 Nouvelle réservation !',
      body: 'Une nouvelle réservation pour {service} le {date} à {time}.',
    },
    'appointment.no_show.client': {
      title: '📵 Marqué comme absent',
      body: 'Vous avez été marqué comme absent pour {service}. Votre score de fiabilité a été mis à jour.',
    },
    'appointment.completed.client': {
      title: '⭐ Notez votre expérience !',
      body: "Comment s'est passée votre séance {service} avec {barber} ? Appuyez pour laisser un avis.",
    },
    'appointment.completed.barber': {
      title: '✅ Rendez-vous terminé !',
      body: 'Le rendez-vous {service} de {client} est terminé.',
    },
    'appointment.confirmed.client': {
      title: '✅ Rendez-vous confirmé !',
      body: 'Votre rendez-vous {service} avec {barber} le {date} à {time} est confirmé.',
    },
    'appointment.confirmed.barber': {
      title: '✅ Rendez-vous confirmé !',
      body: 'Le rendez-vous {service} de {client} le {date} à {time} est confirmé.',
    },
    'appointment.reschedule.proposed.client': {
      title: '🕐 Nouvel horaire proposé',
      body: '{barber} propose le {date} à {time} pour votre {service}. Touchez pour accepter, ou gardez votre horaire actuel.',
    },
    'appointment.reschedule.accepted.barber': {
      title: '✅ Nouvel horaire accepté',
      body: '{client} a accepté le nouvel horaire — {date} à {time}.',
    },
    'appointment.reschedule.declined.barber': {
      title: '↩️ Nouvel horaire refusé',
      body: "{client} a refusé le nouvel horaire. Le rendez-vous reste le {date} à {time}.",
    },
    'appointment.reschedule.expired.barber': {
      title: '⌛ Sans réponse',
      body: "{client} n'a pas répondu. Le rendez-vous reste le {date} à {time}.",
    },
    'appointment.reschedule.client': {
      title: '🔁 Rendez-vous déplacé par le client',
      body: '{client} a déplacé son rendez-vous {service} au {date} à {time}.',
    },
    'appointment.cancelled.client': {
      title: '❌ Rendez-vous annulé',
      body: 'Votre rendez-vous {service} du {date} à {time} a été annulé par le salon. Touchez pour reprendre un créneau.',
    },
    'appointment.cancelled.barber': {
      title: '❌ Rendez-vous annulé',
      body: '{client} a annulé son rendez-vous {service} du {date} à {time}.',
    },
    'message.new': {
      title: '💬 Nouveau message de {sender}',
      body: '{snippet}',
    },
    'checkin.barber': {
      title: '⏰ Pointage client',
      body: "{client} est-il venu pour {service} à {time} ? Marquez comme terminé, ou annulez pour enregistrer une absence.",
    },
    'reminder.barber.5m': {
      title: '⏰ Rendez-vous dans 5 minutes',
      body: "{client} a un rendez-vous {service} à {time} — ça commence dans 5 minutes !",
    },
    'noshow.sweep.client': {
      title: '📵 Rendez-vous manqué',
      body: 'Vous avez manqué votre rendez-vous {service}. Votre score de fiabilité a été mis à jour.',
    },
    'reminder.24h': {
      title: '⏰ Rappel 24 h',
      body: 'Votre rendez-vous {service} avec {barber} est DEMAIN à {time}.',
    },
    'reminder.2h': {
      title: '⏰ Rappel 2 h',
      body: 'Votre rendez-vous {service} avec {barber} est dans 2 heures à {time} !',
    },
    'reminder.1h': {
      title: '⏰ Rappel 1 h',
      body: 'Votre rendez-vous {service} avec {barber} est dans 1 heure à {time} !',
    },
    'reminder.30m': {
      title: '⏰ Rappel 30 min',
      body: 'Votre rendez-vous {service} avec {barber} est dans 30 minutes à {time} !',
    },
    'reminder.15m': {
      title: '⏰ Rappel 15 min',
      body: 'Votre rendez-vous {service} avec {barber} est dans 15 minutes à {time} !',
    },
    'reminder.5m': {
      title: '⏰ Rappel 5 min',
      body: 'Votre rendez-vous {service} avec {barber} commence dans 5 minutes à {time} !',
    },
    'waitinglist.joined.client': {
      title: '🕐 Vous êtes sur la liste d\'attente !',
      body: 'Vous êtes #{position} en ligne pour le {date}. Nous vous préviendrons dès qu\'un créneau se libère.',
    },
    'waitinglist.offer.client': {
      title: '🕐 Un créneau s\'est libéré !',
      body: 'Un créneau s\'est libéré à {time} le {date} — vous avez {window} minutes pour accepter, sinon il passe au suivant.',
    },
    'waitinglist.broadcast.client': {
      title: '🕐 Un créneau s\'est libéré !',
      body: 'Un créneau s\'est libéré à {time} le {date} — réservez-le maintenant avant qu\'il ne soit pris !',
    },
    'waitinglist.accepted.client': {
      title: '✅ Le créneau est à vous !',
      body: 'Votre rendez-vous {service} à {time} le {date} est confirmé.',
    },
    'waitinglist.expired.client': {
      title: '⌛ Offre expirée',
      body: 'L\'offre pour {time} a expiré. Pas de souci — vous restez sur la liste d\'attente.',
    },
    'waitinglist.walkin.barber': {
      title: '🚶 Créneau sans RDV libéré',
      body: 'Un créneau s\'est libéré à {time} — déplacer {name} de {oldTime} ?',
    },
    'waitinglist.filled.barber': {
      title: '✅ Créneau rempli !',
      body: 'Votre créneau de {time} a été pris par un client de la liste d\'attente.',
    },
    'push.test': {
      title: '🔔 Notification de test',
      body: 'Ceci est une notification de test de Nahali Coiff !',
    },
    'error.alert': {
      title: '⚠️ Nouvelle erreur dans votre salon',
      body: '{message}',
    },
  },

  ar: {
    'appointment.booking.client': {
      title: '📅 تم حجز الموعد!',
      body: 'تم تأكيد موعدك {service} مع {barber} بتاريخ {date} الساعة {time}.',
    },
    'appointment.booking.barber': {
      title: '📅 حجز جديد!',
      body: 'حجز جديد لخدمة {service} بتاريخ {date} الساعة {time}.',
    },
    'appointment.no_show.client': {
      title: '📵 تم تسجيل الغياب',
      body: 'تم تسجيل غيابك عن موعد {service}. تم تحديث درجة الثقة الخاصة بك.',
    },
    'appointment.completed.client': {
      title: '⭐ قيّم تجربتك!',
      body: 'كيف كانت جلستك {service} مع {barber}؟ اضغط للتقييم.',
    },
    'appointment.completed.barber': {
      title: '✅ تم إكمال الموعد!',
      body: 'تم إكمال موعد {service} للعميل {client}.',
    },
    'appointment.confirmed.client': {
      title: '✅ تم تأكيد الموعد!',
      body: 'تم تأكيد موعدك {service} مع {barber} بتاريخ {date} الساعة {time}.',
    },
    'appointment.confirmed.barber': {
      title: '✅ تم تأكيد الموعد!',
      body: 'تم تأكيد موعد {service} للعميل {client} بتاريخ {date} الساعة {time}.',
    },
    'appointment.reschedule.proposed.client': {
      title: '🕐 تم اقتراح وقت جديد',
      body: '{barber} يقترح {date} الساعة {time} لموعد {service}. اضغط للقبول أو للاحتفاظ بوقتك الحالي.',
    },
    'appointment.reschedule.accepted.barber': {
      title: '✅ تم قبول الوقت الجديد',
      body: 'قبل {client} الوقت الجديد — {date} الساعة {time}.',
    },
    'appointment.reschedule.declined.barber': {
      title: '↩️ تم رفض الوقت الجديد',
      body: 'رفض {client} الوقت الجديد. يبقى الموعد في {date} الساعة {time}.',
    },
    'appointment.reschedule.expired.barber': {
      title: '⌛ لا يوجد ردّ',
      body: 'لم يجب {client}. يبقى الموعد في {date} الساعة {time}.',
    },
    'appointment.reschedule.client': {
      title: '🔁 العميل غيّر الموعد',
      body: 'نقل {client} موعد {service} إلى {date} الساعة {time}.',
    },
    'appointment.cancelled.client': {
      title: '❌ تم إلغاء الموعد',
      body: 'تم إلغاء موعدك {service} بتاريخ {date} الساعة {time} من طرف الصالون. اضغط لحجز وقت آخر.',
    },
    'appointment.cancelled.barber': {
      title: '❌ تم إلغاء الموعد',
      body: 'ألغى {client} موعد {service} بتاريخ {date} الساعة {time}.',
    },
    'message.new': {
      title: '💬 رسالة جديدة من {sender}',
      body: '{snippet}',
    },
    'checkin.barber': {
      title: '⏰ التحقق من العميل',
      body: 'هل حضر {client} لموعد {service} في {time}؟ فعّله كمكتمل، أو ألغِه لتسجيل غياب.',
    },
    'reminder.barber.5m': {
      title: '⏰ الموعد بعد 5 دقائق',
      body: 'العميل {client} لديه موعد {service} في {time} — يبدأ بعد 5 دقائق!',
    },
    'noshow.sweep.client': {
      title: '📵 موعد فائت',
      body: 'فاتك موعد {service}. تم تحديث درجة الثقة الخاصة بك.',
    },
    'reminder.24h': {
      title: '⏰ تذكير 24 ساعة',
      body: 'موعدك {service} مع {barber} غداً الساعة {time}.',
    },
    'reminder.2h': {
      title: '⏰ تذكير ساعتين',
      body: 'موعدك {service} مع {barber} بعد ساعتين الساعة {time}!',
    },
    'reminder.1h': {
      title: '⏰ تذكير ساعة',
      body: 'موعدك {service} مع {barber} بعد ساعة الساعة {time}!',
    },
    'reminder.30m': {
      title: '⏰ تذكير 30 دقيقة',
      body: 'موعدك {service} مع {barber} بعد 30 دقيقة الساعة {time}!',
    },
    'reminder.15m': {
      title: '⏰ تذكير 15 دقيقة',
      body: 'موعدك {service} مع {barber} بعد 15 دقيقة الساعة {time}!',
    },
    'reminder.5m': {
      title: '⏰ تذكير 5 دقائق',
      body: 'يبدأ موعدك {service} مع {barber} بعد 5 دقائق الساعة {time}!',
    },
    'waitinglist.joined.client': {
      title: '🕐 أنت على قائمة الانتظار!',
      body: 'موقعك #{position} في الطابور بتاريخ {date}. سنخبرك فور توفر موعد.',
    },
    'waitinglist.offer.client': {
      title: '🕐 توفر موعد!',
      body: 'توفر موعد في {time} بتاريخ {date} — لديك {window} دقائق للقبول، وإلا انتقل للشخص التالي.',
    },
    'waitinglist.broadcast.client': {
      title: '🕐 توفر موعد!',
      body: 'توفر موعد في {time} بتاريخ {date} — احجز الآن قبل أن يختفي!',
    },
    'waitinglist.accepted.client': {
      title: '✅ حصلت على الموعد!',
      body: 'تم تأكيد موعدك {service} في {time} بتاريخ {date}.',
    },
    'waitinglist.expired.client': {
      title: '⌛ انتهى العرض',
      body: 'انتهى عرض موعد {time}. لا تقلق — ستظل في قائمة الانتظار.',
    },
    'waitinglist.walkin.barber': {
      title: '🚶 توفر موعد بدون حجز',
      body: 'توفر موعد في {time} — نقل {name} من {oldTime}؟',
    },
    'waitinglist.filled.barber': {
      title: '✅ تم ملء الموعد!',
      body: 'تم حجز موعدك في {time} من قبل عميل في قائمة الانتظار.',
    },
    'push.test': {
      title: '🔔 إشعار تجريبي',
      body: 'هذا إشعار تجريبي من Nahali Coiff!',
    },
    'error.alert': {
      title: '⚠️ خطأ جديد في صالونك',
      body: '{message}',
    },
  },
};

function formatTemplate(template, params = {}) {
  return template.replace(/\{(\w+)\}/g, (_, key) =>
    params[key] !== undefined ? String(params[key]) : `{${key}}`
  );
}

// Read the recipient's language from users.locale (cached for 60s to avoid
// hammering the DB on every notification burst).
const localeCache = new Map();

async function getUserLocale(userId) {
  if (localeCache.has(userId)) return localeCache.get(userId);
  try {
    const result = await query('SELECT locale FROM users WHERE id = $1', [userId]);
    const locale = result.rows[0]?.locale;
    const resolved = LOCALES.includes(locale) ? locale : 'en';
    localeCache.set(userId, resolved);
    setTimeout(() => localeCache.delete(userId), 60 * 1000);
    return resolved;
  } catch (error) {
    return 'en';
  }
}

function localize(key, locale, params = {}) {
  const dict = MESSAGES[locale] || MESSAGES.en;
  const entry = dict[key] || MESSAGES.en[key];
  if (!entry) {
    console.warn(`⚠️ Missing notification key in dictionaries: ${key}`);
    return { title: 'Nahali Coiff', body: '' };
  }
  return {
    title: formatTemplate(entry.title, params),
    body: formatTemplate(entry.body, params),
  };
}

// Send a translated push notification to one user (non-blocking).
// The recipient's locale is passed through so the service worker can render
// localized action buttons (View / Dismiss) on the notification itself.
async function notifyUser(userId, key, params = {}, url = '/') {
  const locale = await getUserLocale(userId);
  const { title, body } = localize(key, locale, params);

  // In-app notification: persist a row (shown in the bell's notification
  // center) and let the SSE bus tell open screens to refresh the badge.
  try {
    const { sendNotification } = require('../routes/notifications');
    await sendNotification(userId, title, body, key, { url, params });
  } catch (error) {
    console.error('In-app notification failed:', error);
  }

  // Lazy require avoids a circular dependency (push.js is the web-push channel).
  const { sendPushNotification } = require('../routes/push');
  return sendPushNotification(userId, title, body, url, locale, key);
}

module.exports = { notifyUser, localize, getUserLocale, LOCALES };
