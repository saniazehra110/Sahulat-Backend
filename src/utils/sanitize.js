import { ROLES } from '../constants/enums.js';
import { AppError } from './errors.js';

const BLOCKED_KEYS = new Set(['__proto__', 'prototype', 'constructor']);
const EMAIL_PATTERN = /^\S+@\S+\.\S+$/;
const PHONE_PATTERN = /^[+\d\s()-]{7,30}$/;

function validationError(details) {
  throw new AppError('Request validation failed', 400, 'VALIDATION_ERROR', details);
}

function assertPlainRecord(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    validationError([`${label} must be an object`]);
  }
  return value;
}

function readTrimmedString(value, field, { required = true, maxLength } = {}) {
  if (value === undefined || value === null) {
    if (!required) return '';
    validationError([`${field} is required`]);
  }
  if (typeof value !== 'string') {
    validationError([`${field} must be a string`]);
  }

  const normalized = value.trim();
  if (required && normalized.length === 0) {
    validationError([`${field} is required`]);
  }
  if (maxLength !== undefined && normalized.length > maxLength) {
    validationError([`${field} exceeds the maximum length`]);
  }
  return normalized;
}

function readEmail(value) {
  const email = readTrimmedString(value, 'Email', { maxLength: 160 }).toLowerCase();
  if (email.length < 5 || !EMAIL_PATTERN.test(email)) {
    validationError(['Please provide a valid email address']);
  }
  return email;
}

function readPassword(value, { enforceSignupRules }) {
  if (typeof value !== 'string' || value.length === 0) {
    validationError(['Password is required']);
  }
  if (enforceSignupRules) {
    if (value.length < 8 || value.length > 128) {
      validationError(['Password must be between 8 and 128 characters']);
    }
    if (!/[A-Za-z]/.test(value) || !/\d/.test(value)) {
      validationError(['Password must include at least one letter and one number']);
    }
  }
  return value;
}

function readOptionalPhone(value) {
  const phone = readTrimmedString(value, 'Phone', { required: false, maxLength: 30 });
  if (phone && !PHONE_PATTERN.test(phone)) {
    validationError(['Please provide a valid phone number']);
  }
  return phone;
}

function readSignupFields(body, role) {
  const fullName = readTrimmedString(body.fullName, 'Full name', { maxLength: 120 });
  if (fullName.length < 2) {
    validationError(['Full name must be between 2 and 120 characters']);
  }

  const city = readTrimmedString(body.city, 'City', { maxLength: 60 });
  if (city.length < 2) {
    validationError(['City must be between 2 and 60 characters']);
  }

  return {
    fullName,
    email: readEmail(body.email),
    password: readPassword(body.password, { enforceSignupRules: true }),
    ...(role !== undefined ? { role } : {}),
    phone: readOptionalPhone(body.phone),
    city,
  };
}

function assertSafeKeys(value) {
  if (Array.isArray(value)) {
    for (const item of value) assertSafeKeys(item);
    return;
  }
  if (!value || typeof value !== 'object') return;

  for (const [key, nestedValue] of Object.entries(value)) {
    if (BLOCKED_KEYS.has(key) || key.startsWith('$') || key.includes('.')) {
      validationError(['Request contains an unsafe field']);
    }
    assertSafeKeys(nestedValue);
  }
}

export function sanitizeBodyMiddleware(req, _res, next) {
  try {
    assertSafeKeys(req.body);
    return next();
  } catch (error) {
    return next(error);
  }
}

export function validateSignupInput(input) {
  const body = assertPlainRecord(input, 'Request body');
  const role = body.role === undefined ? 'customer' : body.role;
  if (role !== ROLES[0] && role !== ROLES[1]) {
    validationError(['Role must be customer or provider']);
  }
  return readSignupFields(body, role);
}

export function validateAdminSignupInput(input) {
  const body = assertPlainRecord(input, 'Request body');
  const adminInviteCode = body.adminInviteCode;
  if (typeof adminInviteCode !== 'string' || adminInviteCode.length === 0) {
    validationError(['Admin invitation code is required']);
  }
  return {
    ...readSignupFields(body),
    adminInviteCode,
  };
}

export function validateLoginInput(input) {
  const body = assertPlainRecord(input, 'Request body');
  return {
    email: readEmail(body.email),
    password: readPassword(body.password, { enforceSignupRules: false }),
  };
}
