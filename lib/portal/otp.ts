// lib/portal/otp.ts
// Pure helpers for patient-portal OTP login: phone normalisation, code generation, comparison.

import crypto from 'crypto';

/** Last 10 digits of an Indian mobile number, or null if there are fewer than 10 digits. */
export function normalizePhone(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const digits = raw.replace(/\D/g, '');
  return digits.length >= 10 ? digits.slice(-10) : null;
}

/**
 * ILIKE pattern that matches the 10 digits in order with any separators between them,
 * anchored to the end of the stored value. Candidates must still be checked with normalizePhone.
 */
export function phoneMatchPattern(phone10: string): string {
  return phone10.split('').map(d => `%${d}`).join('');
}

/** 6-digit one-time code from a cryptographically secure source. */
export function generateOtp(): string {
  return crypto.randomInt(0, 1_000_000).toString().padStart(6, '0');
}

/** Constant-time comparison of a stored code with user input. */
export function otpEquals(stored: string, input: unknown): boolean {
  if (typeof input !== 'string' || !/^\d{6}$/.test(input) || !/^\d{6}$/.test(stored)) return false;
  return crypto.timingSafeEqual(Buffer.from(stored), Buffer.from(input));
}

/** 64-hex-character session token. */
export function generateSessionToken(): string {
  return crypto.randomBytes(32).toString('hex');
}
