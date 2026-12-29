// tests/portal-otp.test.ts
// Patient portal OTP login: phone matching, code generation, send/verify flows.
// Uses an in-memory repo so no Supabase connection is needed.

import { describe, it, expect, beforeEach } from 'vitest';
import {
  normalizePhone, phoneMatchPattern, generateOtp, otpEquals,
} from '@/lib/portal/otp';
import {
  sendOtp, verifyOtp, OTP_SEND_LIMIT, GENERIC_SENT_MESSAGE,
  type PortalAuthRepo, type PortalPatient, type OtpSender,
} from '@/lib/portal/otp-auth';

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

describe('normalizePhone', () => {
  it('keeps the last 10 digits of formatted numbers', () => {
    expect(normalizePhone('+91 98765-43210')).toBe('9876543210');
    expect(normalizePhone('09876543210')).toBe('9876543210');
    expect(normalizePhone('9876543210')).toBe('9876543210');
  });

  it('returns null when fewer than 10 digits', () => {
    expect(normalizePhone('98765')).toBeNull();
    expect(normalizePhone('')).toBeNull();
    expect(normalizePhone(undefined)).toBeNull();
    expect(normalizePhone(12345 as unknown as string)).toBeNull();
  });
});

describe('phoneMatchPattern', () => {
  it('allows separators between digits and anchors to the end', () => {
    expect(phoneMatchPattern('9876543210')).toBe('%9%8%7%6%5%4%3%2%1%0');
  });
});

describe('generateOtp', () => {
  it('always returns exactly 6 digits', () => {
    for (let i = 0; i < 500; i++) expect(generateOtp()).toMatch(/^\d{6}$/);
  });
});

describe('otpEquals', () => {
  it('matches equal codes and rejects different or malformed ones', () => {
    expect(otpEquals('123456', '123456')).toBe(true);
    expect(otpEquals('123456', '123457')).toBe(false);
    expect(otpEquals('123456', '12345')).toBe(false);
    expect(otpEquals('123456', undefined)).toBe(false);
    expect(otpEquals('123456', 123456 as unknown as string)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// In-memory fakes
// ---------------------------------------------------------------------------

interface FakeOtp {
  id: string; patient_id: string; phone: string; otp_code: string;
  otp_expires_at: string; is_verified: boolean; created_at: string;
  session_token?: string; session_expires_at?: string;
}

class FakeRepo implements PortalAuthRepo {
  patients: PortalPatient[] = [];
  otps: FakeOtp[] = [];
  accessLog: { patientId: string; action: string }[] = [];
  private seq = 0;

  async findPatientsByPhone() { return this.patients; } // over-fetch on purpose; logic must filter
  async countRecentOtps(phone: string, sinceIso: string) {
    return this.otps.filter(o => o.phone === phone && o.created_at >= sinceIso).length;
  }
  async expireOpenOtps(phone: string, nowIso: string) {
    this.otps.filter(o => o.phone === phone && !o.is_verified && o.otp_expires_at > nowIso)
      .forEach(o => { o.otp_expires_at = nowIso; });
  }
  async insertOtp(rec: { patient_id: string; phone: string; otp_code: string; otp_expires_at: string }) {
    this.otps.push({ ...rec, id: `otp-${++this.seq}`, is_verified: false, created_at: new Date().toISOString() });
  }
  async findLatestOpenOtp(phone: string, nowIso: string) {
    const open = this.otps.filter(o => o.phone === phone && !o.is_verified && o.otp_expires_at > nowIso);
    const latest = open[open.length - 1];
    return latest ? { id: latest.id, patient_id: latest.patient_id, otp_code: latest.otp_code } : null;
  }
  async claimOtp(id: string, nowIso: string) {
    const o = this.otps.find(x => x.id === id && !x.is_verified && x.otp_expires_at > nowIso);
    if (!o) return false;
    o.otp_expires_at = nowIso;
    return true;
  }
  async createSession(id: string, sessionToken: string, expiresIso: string) {
    const o = this.otps.find(x => x.id === id)!;
    o.is_verified = true; o.session_token = sessionToken; o.session_expires_at = expiresIso;
  }
  async logAccess(patientId: string, action: string) { this.accessLog.push({ patientId, action }); }
  async getPatientFirstName(id: string) { return this.patients.find(p => p.id === id)?.first_name ?? null; }
}

class FakeSender implements OtpSender {
  sent: { phone: string; otp: string }[] = [];
  async send(phone: string, otp: string) { this.sent.push({ phone, otp }); return true; }
}

const PHONE = '9876543210';
const ASHA: PortalPatient = { id: 'p1', uhid: 'H1-0001', first_name: 'Asha', phone_primary: '+91 98765 43210' };
const RAVI: PortalPatient = { id: 'p2', uhid: 'H1-0002', first_name: 'Ravi', phone_primary: '98765-43210' };
const OTHER: PortalPatient = { id: 'p3', uhid: 'H1-0003', first_name: 'Meena', phone_primary: '19876543210999' };

let repo: FakeRepo;
let sender: FakeSender;

beforeEach(() => {
  repo = new FakeRepo();
  sender = new FakeSender();
});

// ---------------------------------------------------------------------------
// sendOtp
// ---------------------------------------------------------------------------

describe('sendOtp', () => {
  it('rejects an invalid phone with 400', async () => {
    const r = await sendOtp(repo, sender, { phone: '123' });
    expect(r.status).toBe(400);
    expect(sender.sent).toHaveLength(0);
  });

  it('sends a code to a single exact match without revealing the name', async () => {
    repo.patients = [ASHA];
    const r = await sendOtp(repo, sender, { phone: PHONE });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ success: true, message: GENERIC_SENT_MESSAGE });
    expect(JSON.stringify(r.body)).not.toContain('Asha');
    expect(sender.sent).toEqual([{ phone: PHONE, otp: repo.otps[0].otp_code }]);
    expect(repo.otps[0].patient_id).toBe('p1');
  });

  it('gives the same response for an unregistered number and sends nothing', async () => {
    repo.patients = [OTHER]; // contains the digits but is not an exact match
    const r = await sendOtp(repo, sender, { phone: PHONE });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ success: true, message: GENERIC_SENT_MESSAGE });
    expect(sender.sent).toHaveLength(0);
    expect(repo.otps).toHaveLength(0);
  });

  it('asks for UHID when several patients share the phone', async () => {
    repo.patients = [ASHA, RAVI];
    const r = await sendOtp(repo, sender, { phone: PHONE });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ success: true, needsUhid: true });
    expect(JSON.stringify(r.body)).not.toMatch(/Asha|Ravi|H1-000/);
    expect(sender.sent).toHaveLength(0);
  });

  it('uses UHID (case-insensitive) to pick the right patient on a shared phone', async () => {
    repo.patients = [ASHA, RAVI];
    const r = await sendOtp(repo, sender, { phone: PHONE, uhid: ' h1-0002 ' });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ success: true, message: GENERIC_SENT_MESSAGE });
    expect(repo.otps[0].patient_id).toBe('p2');
  });

  it('gives the generic response for a wrong UHID and sends nothing', async () => {
    repo.patients = [ASHA, RAVI];
    const r = await sendOtp(repo, sender, { phone: PHONE, uhid: 'H1-9999' });
    expect(r.body).toEqual({ success: true, message: GENERIC_SENT_MESSAGE });
    expect(sender.sent).toHaveLength(0);
  });

  it(`allows at most ${3} codes per phone in the window, then returns 429`, async () => {
    expect(OTP_SEND_LIMIT).toBe(3);
    repo.patients = [ASHA];
    for (let i = 0; i < OTP_SEND_LIMIT; i++) {
      expect((await sendOtp(repo, sender, { phone: PHONE })).status).toBe(200);
    }
    const r = await sendOtp(repo, sender, { phone: PHONE });
    expect(r.status).toBe(429);
    expect(sender.sent).toHaveLength(OTP_SEND_LIMIT);
  });

  it('cancels any earlier open code when a new one is sent', async () => {
    repo.patients = [ASHA];
    await sendOtp(repo, sender, { phone: PHONE });
    const first = sender.sent[0].otp;
    await sendOtp(repo, sender, { phone: PHONE });
    const r = await verifyOtp(repo, { phone: PHONE, otp: first });
    // Only valid if both codes happen to be equal (1 in a million); otherwise the old one is dead.
    if (first !== sender.sent[1].otp) expect(r.status).toBe(401);
  });
});

// ---------------------------------------------------------------------------
// verifyOtp
// ---------------------------------------------------------------------------

describe('verifyOtp', () => {
  beforeEach(async () => {
    repo.patients = [ASHA];
    await sendOtp(repo, sender, { phone: PHONE });
  });

  it('logs in with the right code and returns a session token and name', async () => {
    const r = await verifyOtp(repo, { phone: PHONE, otp: sender.sent[0].otp });
    expect(r.status).toBe(200);
    const body = r.body as { sessionToken: string; patientId: string; patientName: string };
    expect(body.sessionToken).toMatch(/^[0-9a-f]{64}$/);
    expect(body.patientId).toBe('p1');
    expect(body.patientName).toBe('Asha');
    expect(repo.accessLog).toEqual([{ patientId: 'p1', action: 'login' }]);
  });

  it('a wrong code cancels the code, so the right one no longer works', async () => {
    const right = sender.sent[0].otp;
    const wrong = right === '000000' ? '111111' : '000000';
    expect((await verifyOtp(repo, { phone: PHONE, otp: wrong })).status).toBe(401);
    expect((await verifyOtp(repo, { phone: PHONE, otp: right })).status).toBe(401);
  });

  it('a code cannot be used twice', async () => {
    const right = sender.sent[0].otp;
    expect((await verifyOtp(repo, { phone: PHONE, otp: right })).status).toBe(200);
    expect((await verifyOtp(repo, { phone: PHONE, otp: right })).status).toBe(401);
  });

  it('parallel guesses get only one comparison per code', async () => {
    const right = sender.sent[0].otp;
    const guesses = ['000001', '000002', '000003', right];
    const results = await Promise.all(guesses.map(otp => verifyOtp(repo, { phone: PHONE, otp })));
    expect(results.filter(r => r.status === 200).length).toBeLessThanOrEqual(1);
  });

  it('rejects missing or malformed input with 400', async () => {
    expect((await verifyOtp(repo, { phone: PHONE })).status).toBe(400);
    expect((await verifyOtp(repo, { phone: '12', otp: '123456' })).status).toBe(400);
  });

  it('rejects an expired code', async () => {
    repo.otps[0].otp_expires_at = new Date(Date.now() - 1000).toISOString();
    expect((await verifyOtp(repo, { phone: PHONE, otp: sender.sent[0].otp })).status).toBe(401);
  });
});
