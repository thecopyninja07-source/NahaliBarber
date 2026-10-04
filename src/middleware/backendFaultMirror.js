// src/middleware/backendFaultMirror.js
// Response interceptor — watch every JSON answer and mirror the server faults
// (5xx, 429) into the owner's error page. Most routes answer errors inline
// with res.status(500).json(...) and never reach the global error handler, so
// without this an entire class of outages stayed invisible to monitoring.
// One hook at res.json covers every route at once — no call-site changes.
//
// `res.locals.backendRecorded` is the handshake with the global error handler:
// a thrown fault that reached errorHandler was already filed by the time this
// hook runs, and the flag stops a second row for the same failure. The
// recorder's one-per-minute de-duplication is only the second line of defence —
// it collapses identical messages, and the handler's raw message differs from
// the mapped body it sends ('Database error: …'), so the flag is load-bearing.
//
// Extracted from server.js so the whole pipeline — this hook, the global error
// handler and the recorder — can be regression-tested without booting the
// whole server (see scripts/error-pipeline.test.js).
const { recordBackendError } = require('../utils/backendMonitor');

function backendFaultMirror(req, res, next) {
  const originalJson = res.json.bind(res);
  res.json = (body) => {
    try {
      const status = res.statusCode;
      if ((status >= 500 || status === 429) && !res.locals.backendRecorded) {
        res.locals.backendRecorded = true;
        setImmediate(() =>
          recordBackendError({
            status,
            method: req.method,
            path: req.originalUrl,
            message: (body && (body.error || body.message)) || `HTTP ${status}`,
            stack: (body && body.stack) || null,
            severity: status === 429 ? 'warning' : 'error',
          })
        );
      }
    } catch { /* monitoring must never break the response */ }
    return originalJson(body);
  };
  next();
}

module.exports = { backendFaultMirror };
