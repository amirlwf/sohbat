'use strict';

// Local structured logging for SohBat desktop.
// - JSON Lines file in <userData>/logs/sohbat.log
// - Size cap with rotation: sohbat.log -> .1 -> .2 -> .3 (oldest dropped)
// - Secrets are redacted: values under token/password/secret/authorization
//   keys and Bearer tokens in strings never reach disk.

const fs = require('node:fs');
const path = require('node:path');

const MAX_BYTES = 1024 * 1024; // 1 MB per file
const KEEP = 3; // rotated files kept besides the active one
const SECRET_KEY = /token|password|passwd|secret|authorization|api[_-]?key|cookie/i;

let logDir = null;
let logFile = null;

function redact(value, depth = 0) {
  if (depth > 4) return '[depth]';
  if (typeof value === 'string') {
    return value
      .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]')
      .replace(/([?&](?:token|password|secret)=)[^&\s]+/gi, '$1[redacted]');
  }
  if (value instanceof Error) {
    return { name: value.name, message: redact(value.message), stack: redact(value.stack || '') };
  }
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = SECRET_KEY.test(k) ? '[redacted]' : redact(v, depth + 1);
    }
    return out;
  }
  return value;
}

function rotateIfNeeded() {
  try {
    if (!fs.existsSync(logFile) || fs.statSync(logFile).size < MAX_BYTES) return;
    for (let i = KEEP; i >= 1; i--) {
      const from = i === 1 ? logFile : `${logFile}.${i - 1}`;
      const to = `${logFile}.${i}`;
      if (fs.existsSync(from)) fs.renameSync(from, to);
    }
  } catch {
    // Logging must never crash the app.
  }
}

function init(userDataDir) {
  logDir = path.join(userDataDir, 'logs');
  logFile = path.join(logDir, 'sohbat.log');
  try {
    fs.mkdirSync(logDir, { recursive: true });
  } catch {
    logDir = null;
    logFile = null;
  }
  return logDir;
}

function write(level, event, details) {
  if (!logFile) return;
  try {
    rotateIfNeeded();
    const entry = { ts: new Date().toISOString(), level, event, ...(details ? { details: redact(details) } : {}) };
    fs.appendFileSync(logFile, JSON.stringify(entry) + '\n');
  } catch {
    // Logging must never crash the app.
  }
}

module.exports = {
  init,
  get logDir() { return logDir; },
  info: (event, details) => write('info', event, details),
  warn: (event, details) => write('warn', event, details),
  error: (event, details) => write('error', event, details),
};
