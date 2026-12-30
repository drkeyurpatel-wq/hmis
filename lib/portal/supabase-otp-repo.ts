// lib/portal/supabase-otp-repo.ts
// Supabase storage and WhatsApp delivery for the portal OTP flow (see otp-auth.ts).

import type { SupabaseClient } from '@supabase/supabase-js';
import { logger } from '@/lib/logger';
import { phoneMatchPattern } from './otp';
import type { PortalAuthRepo, PortalPatient, OtpRecord, OtpSender } from './otp-auth';

const CANDIDATE_LIMIT = 50;

export function createSupabaseOtpRepo(sb: SupabaseClient): PortalAuthRepo {
  return {
    async findPatientsByPhone(phone10) {
      const { data, error } = await sb.from('hmis_patients')
        .select('id, uhid, first_name, phone_primary')
        .ilike('phone_primary', phoneMatchPattern(phone10))
        .eq('is_active', true)
        .limit(CANDIDATE_LIMIT);
      if (error) throw new Error('Patient lookup failed');
      return (data ?? []) as PortalPatient[];
    },

    async countRecentOtps(phone10, sinceIso) {
      const { count, error } = await sb.from('hmis_portal_tokens')
        .select('id', { count: 'exact', head: true })
        .eq('phone', phone10).gte('created_at', sinceIso);
      if (error) throw new Error('OTP count failed');
      return count ?? 0;
    },

    async expireOpenOtps(phone10, nowIso) {
      const { error } = await sb.from('hmis_portal_tokens')
        .update({ otp_expires_at: nowIso })
        .eq('phone', phone10).eq('is_verified', false).gt('otp_expires_at', nowIso);
      if (error) throw new Error('OTP expiry failed');
    },

    async insertOtp(rec) {
      const { error } = await sb.from('hmis_portal_tokens').insert(rec);
      if (error) throw new Error('OTP insert failed');
    },

    async findLatestOpenOtp(phone10, nowIso) {
      const { data, error } = await sb.from('hmis_portal_tokens')
        .select('id, patient_id, otp_code')
        .eq('phone', phone10).eq('is_verified', false).gt('otp_expires_at', nowIso)
        .order('created_at', { ascending: false }).limit(1);
      if (error) throw new Error('OTP lookup failed');
      return (data?.[0] as OtpRecord | undefined) ?? null;
    },

    async claimOtp(id, nowIso) {
      // Conditional update: only one caller can move an open code to expired.
      const { data, error } = await sb.from('hmis_portal_tokens')
        .update({ otp_expires_at: nowIso })
        .eq('id', id).eq('is_verified', false).gt('otp_expires_at', nowIso)
        .select('id');
      if (error) throw new Error('OTP claim failed');
      return (data?.length ?? 0) === 1;
    },

    async createSession(id, sessionToken, expiresIso) {
      const { error } = await sb.from('hmis_portal_tokens')
        .update({ is_verified: true, session_token: sessionToken, session_expires_at: expiresIso })
        .eq('id', id);
      if (error) throw new Error('Session create failed');
    },

    async logAccess(patientId, action) {
      await sb.from('hmis_portal_access_log').insert({ patient_id: patientId, action });
    },

    async getPatientFirstName(id) {
      const { data } = await sb.from('hmis_patients').select('first_name').eq('id', id).limit(1);
      return (data?.[0]?.first_name as string | undefined) ?? null;
    },
  };
}

export function createWhatsAppOtpSender(): OtpSender {
  return {
    async send(phone10, otp) {
      const url = process.env.WHATSAPP_API_URL;
      const token = process.env.WHATSAPP_API_TOKEN;
      if (!url || !token) {
        logger.warn('[PORTAL OTP] WhatsApp not configured; code stored but not delivered');
        return false;
      }
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            messaging_product: 'whatsapp', to: `91${phone10}`,
            type: 'template', template: {
              name: 'otp_verification', language: { code: 'en' },
              components: [{ type: 'body', parameters: [{ type: 'text', text: otp }] }],
            },
          }),
        });
        const data = await res.json();
        const ok = !!data?.messages?.[0]?.id;
        if (!ok) logger.error('[PORTAL OTP] WhatsApp rejected message', { status: res.status });
        return ok;
      } catch {
        logger.error('[PORTAL OTP] WhatsApp delivery failed');
        return false;
      }
    },
  };
}
