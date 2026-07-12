// scripts/migration/_lib.ts
// Shared utilities for eCW → HMIS data migration.
// Dependency-free CSV parser (RFC 4180 basics), chunked writes, dry-run reporting.

import { createClient, SupabaseClient } from '@supabase/supabase-js';
import * as fs from 'fs';

export function adminClient(): SupabaseClient {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    console.error('Missing NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY in env.');
    process.exit(1);
  }
  return createClient(url, key, { auth: { persistSession: false } });
}

/** Minimal RFC-4180 CSV parser: quoted fields, escaped quotes, CRLF/LF. */
export function parseCsv(filePath: string): Record<string, string>[] {
  const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let field = '', row: string[] = [], inQuotes = false;
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (inQuotes) {
      if (c === '"') {
        if (raw[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else field += c;
    } else if (c === '"') inQuotes = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && raw[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.length > 1 || row[0] !== '') rows.push(row);
      row = [];
    } else field += c;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  if (rows.length < 2) return [];
  const headers = rows[0].map(h => h.trim());
  return rows.slice(1).map(r => {
    const obj: Record<string, string> = {};
    headers.forEach((h, i) => { obj[h] = (r[i] ?? '').trim(); });
    return obj;
  });
}

export function arg(name: string): string | undefined {
  const hit = process.argv.find(a => a.startsWith(`--${name}=`));
  return hit ? hit.split('=').slice(1).join('=') : undefined;
}
export function flag(name: string): boolean {
  return process.argv.includes(`--${name}`);
}

export async function resolveCentre(sb: SupabaseClient, code: string): Promise<{ id: string; name: string }> {
  const { data, error } = await sb.from('hmis_centres').select('id,name').eq('code', code).single();
  if (error || !data) { console.error(`Centre code '${code}' not found.`); process.exit(1); }
  return data as { id: string; name: string };
}

/** Normalise dd/mm/yyyy, mm/dd/yyyy (eCW default), yyyy-mm-dd → ISO date or null. */
export function toIsoDate(v: string, style: 'US' | 'IN' | 'ISO' = 'US'): string | null {
  if (!v) return null;
  const s = v.trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const m = s.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})/);
  if (!m) return null;
  let [, a, b, y] = m;
  if (y.length === 2) y = (Number(y) > 30 ? '19' : '20') + y;
  const [mm, dd] = style === 'IN' ? [b, a] : [a, b];
  const iso = `${y}-${mm.padStart(2, '0')}-${dd.padStart(2, '0')}`;
  return isNaN(Date.parse(iso)) ? null : iso;
}

export function cleanPhone(v: string): string | null {
  const digits = (v || '').replace(/\D/g, '');
  if (!digits) return null;
  return digits.length > 10 ? digits.slice(-10) : digits;
}

export interface WriteReport { attempted: number; written: number; failed: number; errors: string[] }

/** Chunked insert with per-chunk error capture. Never throws mid-run. */
export async function chunkedInsert(
  sb: SupabaseClient, table: string, rows: Record<string, unknown>[],
  commit: boolean, chunkSize = 500,
): Promise<WriteReport> {
  const report: WriteReport = { attempted: rows.length, written: 0, failed: 0, errors: [] };
  if (!commit) return report;
  for (let i = 0; i < rows.length; i += chunkSize) {
    const chunk = rows.slice(i, i + chunkSize);
    const { error } = await sb.from(table).insert(chunk);
    if (error) {
      report.failed += chunk.length;
      report.errors.push(`rows ${i}–${i + chunk.length - 1}: ${error.message}`);
    } else report.written += chunk.length;
  }
  return report;
}

export function printPayloadPreview(label: string, rows: Record<string, unknown>[], n = 3) {
  console.log(`\n=== PAYLOAD PREVIEW: ${label} (first ${Math.min(n, rows.length)} of ${rows.length}) ===`);
  console.log(JSON.stringify(rows.slice(0, n), null, 2));
}

export function summarize(label: string, commit: boolean, report: WriteReport, extra: Record<string, number | string> = {}) {
  console.log(`\n=== ${label} — ${commit ? 'COMMIT' : 'DRY RUN (no writes; pass --commit to write)'} ===`);
  console.log(`prepared: ${report.attempted}  written: ${report.written}  failed: ${report.failed}`);
  for (const [k, v] of Object.entries(extra)) console.log(`${k}: ${v}`);
  if (report.errors.length) { console.log('errors:'); report.errors.slice(0, 10).forEach(e => console.log('  - ' + e)); }
}
