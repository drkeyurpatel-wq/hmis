// lib/portal/otp-auth.ts
// Patient-portal OTP send/verify flows. Storage and delivery are injected so the
// rules can be tested without Supabase or WhatsApp.
//
// Rules:
// - Responses never reveal whether a phone is registered (beyond "several patients share it").
// - Shared phones need a matching UHID before a code is sent.
// - At most OTP_SEND_LIMIT codes per phone per OTP_SEND_WINDOW_MS.
// - Each code allows exactly one check: it is claimed (expired) before comparison.

import { normalizePhone, generateOtp, otpEquals, generateSessionToken } from './otp';

export const OTP_TTL_MS = 10 * 60 * 1000;
export const OTP_SEND_LIMIT = 3;
export const OTP_SEND_WINDOW_MS = 15 * 60 * 1000;
export const SESSION_TTL_MS = 24 * 60 * 60 * 1000;

export const GENERIC_SENT_MESSAGE =
  "If this number is registered with us, you'll receive a code on WhatsApp shortly. If it doesn't arrive, please contact reception.";
export const NEEDS_UHID_MESSAGE =
  'This number is linked to more than one patient. Please enter your UHID (printed on your registration card or bill).';
const BAD_CODE_MESSAGE = 'Incorrect or expired code. Please request a new code.';

export interface PortalPatient {
  id: string;
  uhid: string | null;
  first_name: string | null;
  phone_primary: string | null;
}

export interface OtpRecord { id: string; patient_id: string; otp_code: string }

export interface PortalAuthRepo {
  /** Candidate patients for a phone. May over-fetch; results are filtered by exact match here. */
  findPatientsByPhone(phone10: string): Promise<PortalPatient[]>;
  countRecentOtps(phone10: string, sinceIso: string): Promise<number>;
  expireOpenOtps(phone10: string, nowIso: string): Promise<void>;
  insertOtp(rec: { patient_id: string; phone: string; otp_code: string; otp_expires_at: string }): Promise<void>;
  findLatestOpenOtp(phone10: string, nowIso: string): Promise<OtpRecord | null>;
  /** Atomically expire the code if it is still open. Returns true only for the caller that expired it. */
  claimOtp(id: string, nowIso: string): Promise<boolean>;
  createSession(id: string, sessionToken: string, expiresIso: string): Promise<void>;
  logAccess(patientId: string, action: string): Promise<void>;
  getPatientFirstName(id: string): Promise<string | null>;
}

export interface OtpSender {
  /** Returns true if the provider accepted the message. */
  send(phone10: string, otp: string): Promise<boolean>;
}

export interface FlowResult { status: number; body: Record<string, unknown> }

const genericSent = (): FlowResult => ({ status: 200, body: { success: true, message: GENERIC_SENT_MESSAGE } });

export async function sendOtp(
  repo: PortalAuthRepo, sender: OtpSender, input: { phone?: unknown; uhid?: unknown },
): Promise<FlowResult> {
  const phone = normalizePhone(input.phone);
  if (!phone) return { status: 400, body: { error: 'Enter a valid 10-digit mobile number' } };

  const candidates = await repo.findPatientsByPhone(phone);
  let matches = candidates.filter(p => normalizePhone(p.phone_primary) === phone);

  const uhid = typeof input.uhid === 'string' ? input.uhid.trim().toLowerCase() : '';
  if (uhid) {
    matches = matches.filter(p => (p.uhid ?? '').trim().toLowerCase() === uhid);
  } else if (matches.length > 1) {
    return { status: 200, body: { success: true, needsUhid: true, message: NEEDS_UHID_MESSAGE } };
  }

  if (matches.length !== 1) return genericSent();
  const patient = matches[0];

  const now = Date.now();
  const recent = await repo.countRecentOtps(phone, new Date(now - OTP_SEND_WINDOW_MS).toISOString());
  if (recent >= OTP_SEND_LIMIT) {
    return { status: 429, body: { error: 'Too many codes requested. Please try again in 15 minutes.' } };
  }

  const nowIso = new Date(now).toISOString();
  await repo.expireOpenOtps(phone, nowIso);

  const otp = generateOtp();
  await repo.insertOtp({
    patient_id: patient.id, phone, otp_code: otp,
    otp_expires_at: new Date(now + OTP_TTL_MS).toISOString(),
  });
  await sender.send(phone, otp);

  return genericSent();
}

export async function verifyOtp(
  repo: PortalAuthRepo, input: { phone?: unknown; otp?: unknown },
): Promise<FlowResult> {
  const phone = normalizePhone(input.phone);
  if (!phone || typeof input.otp !== 'string' || !/^\d{6}$/.test(input.otp)) {
    return { status: 400, body: { error: 'Enter your mobile number and the 6-digit code' } };
  }

  const nowIso = new Date().toISOString();
  const record = await repo.findLatestOpenOtp(phone, nowIso);
  if (!record) return { status: 401, body: { error: BAD_CODE_MESSAGE } };

  // One check per code: claim it first so parallel or repeated guesses cannot reuse it.
  const claimed = await repo.claimOtp(record.id, nowIso);
  if (!claimed || !otpEquals(record.otp_code, input.otp)) {
    return { status: 401, body: { error: BAD_CODE_MESSAGE } };
  }

  const sessionToken = generateSessionToken();
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();
  await repo.createSession(record.id, sessionToken, expiresAt);
  await repo.logAccess(record.patient_id, 'login');
  const patientName = await repo.getPatientFirstName(record.patient_id);

  return {
    status: 200,
    body: { success: true, sessionToken, patientId: record.patient_id, patientName: patientName ?? '', expiresAt },
  };
}
