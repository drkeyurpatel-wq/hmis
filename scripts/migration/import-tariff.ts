// scripts/migration/import-tariff.ts
// Service tariff (eCW fee schedule / rate list export) → hmis_tariff_master.
// Usage:
//   npx tsx scripts/migration/import-tariff.ts --file=tariff.csv --centre=SHI [--commit]
//
// Expected CSV columns:
//   ServiceCode, ServiceName, Category, RateSelf, RateInsurance, RatePMJAY, RateCGHS, GSTRate
//   (RateInsurance/RatePMJAY/RateCGHS optional — blank = NULL)
//
// Behaviour:
//   - Existing (centre_id, service_code) rows are skipped and reported — no silent rate overwrites
//   - Category defaults to 'general' if blank
//   - DRY RUN unless --commit

import { adminClient, parseCsv, arg, flag, resolveCentre, chunkedInsert, printPayloadPreview, summarize } from './_lib';

async function main() {
  const file = arg('file'); const centreCode = arg('centre');
  const commit = flag('commit');
  if (!file || !centreCode) { console.error('Required: --file=<csv> --centre=<CODE>'); process.exit(1); }

  const sb = adminClient();
  const centre = await resolveCentre(sb, centreCode);
  const rows = parseCsv(file);
  console.log(`Read ${rows.length} rows from ${file} → centre ${centre.name}`);

  const required = ['ServiceCode', 'ServiceName', 'RateSelf'];
  const missing = required.filter(c => !(c in (rows[0] || {})));
  if (missing.length) { console.error(`CSV missing required columns: ${missing.join(', ')}`); process.exit(1); }

  const { data: existingRows, error } = await sb.from('hmis_tariff_master')
    .select('service_code').eq('centre_id', centre.id);
  if (error) { console.error(error.message); process.exit(1); }
  const existing = new Set((existingRows || []).map(r => r.service_code));

  const num = (v: string) => { const n = Number((v || '').replace(/[₹,\s]/g, '')); return Number.isFinite(n) ? n : null; };
  const payload: Record<string, unknown>[] = [];
  const seen = new Set<string>();
  let skippedExisting = 0, dupesInFile = 0, badRows = 0;

  for (const r of rows) {
    const code = r.ServiceCode?.trim();
    const rateSelf = num(r.RateSelf);
    if (!code || !r.ServiceName || rateSelf === null) { badRows++; continue; }
    if (existing.has(code)) { skippedExisting++; continue; }
    if (seen.has(code)) { dupesInFile++; continue; }
    seen.add(code);
    const gst = num(r.GSTRate);
    payload.push({
      centre_id: centre.id,
      service_code: code, service_name: r.ServiceName,
      category: r.Category?.trim() || 'general',
      rate_self: rateSelf,
      rate_insurance: num(r.RateInsurance),
      rate_pmjay: num(r.RatePMJAY),
      rate_cghs: num(r.RateCGHS),
      gst_applicable: gst !== null && gst > 0,
      gst_rate: gst,
      is_active: true,
    });
  }

  printPayloadPreview('hmis_tariff_master', payload);
  const report = await chunkedInsert(sb, 'hmis_tariff_master', payload, commit);
  summarize('TARIFF IMPORT', commit, report, {
    skipped_existing_codes: skippedExisting,
    duplicates_within_file: dupesInFile,
    rejected_bad_rows: badRows,
  });
}
main();
