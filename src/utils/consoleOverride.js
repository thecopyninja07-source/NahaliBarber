// src/utils/consoleOverride.js
// Wraps console methods with beautiful formatting

const C = {
  reset: '\x1b[0m',
  bold:  '\x1b[1m',
  dim:   '\x1b[2m',
  red:   '\x1b[31m',
  yellow:'\x1b[33m',
  gray:  '\x1b[90m',
  white: '\x1b[37m',
  bg: {
    red:    '\x1b[41m',
    yellow: '\x1b[43m',
    gray:   '\x1b[100m',
  }
};

function clock() {
  const d = new Date();
  return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
}
function pad(n) { return String(n).padStart(2, '0'); }

function wrap(method, badge, color) {
  const original = console[method].bind(console);
  console[method] = function (...args) {
    const prefix = C.dim + clock() + C.reset + ' ' + badge + ' ';
    if (typeof args[0] === 'string') {
      args[0] = prefix + args[0];
    }
    original(...args);
  };
}

// Error: red badge
wrap('error', C.bg.red + C.bold + ' ✕ ' + C.reset, C.red);
// Warn: yellow badge
wrap('warn', C.bg.yellow + C.bold + ' ! ' + C.reset, C.yellow);
// Log: gray badge
wrap('log', C.bg.gray + ' • ' + C.reset, C.gray);
// Info: gray badge
wrap('info', C.bg.gray + ' • ' + C.reset, C.gray);
// Debug: dim
wrap('debug', C.dim + ' · ' + C.reset, C.dim);
