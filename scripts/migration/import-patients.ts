// scripts/migration/import-patients.ts
// eCW patient master → hmis_patients.
// Usage:
//   npx tsx scripts/migration/import-patients.ts --file=patients.csv --centre=SHI [--date-style=US|IN] [--commit]
//
// Expected CSV columns (case-sensitive; see README for eCW export mapping):
//   MRN, FirstName, MiddleName, LastName, Gender, DOB, Phone, Phone2, Email,
//   Address1, Address2, City, State, Zip, BloodGroup
//
// Behaviour:
//   - uhid = 'ECW-' + MRN  (legacy MRN preserved; switch to Health1 series post-import is a separate decision)
//   - Dedupe key: phone(10-digit) + lower(first_name+last_name) + dob → duplicates REPORTED, not merged
//   - Rows already in hmis_patients with same uhid are skipped
//   - DRY RUN unless --commit

import { adminClient, parseCsv, arg, flag, resolveCentre, toIsoDate, cleanPhone, chunkedInsert, printPayloadPreview, summarize } from './_lib';

async function main() {
  const file = arg('file'); const centreCode = arg('centre');
  const dateStyle = (arg('date-style') || 'US') as 'US' | 'IN';
  const commit = flag('commit');
  if (!file || !centreCode) { console.error('Required: --file=<csv> --centre=<CODE>'); process.exit(1); }

  const sb = adminClient();
  const centre = await resolveCentre(sb, centreCode);
  const rows = parseCsv(file);
  console.log(`Read ${rows.length} rows from ${file} → centre ${centre.name}`);

  const required = ['MRN', 'FirstName', 'LastName'];
  const missing = required.filter(c => !(c in (rows[0] || {})));
  if (missing.length) { console.error(`CSV missing required columns: ${missing.join(', ')}`); process.exit(1); }

  // Existing UHIDs (skip re-imports)
  const existing = new Set<string>();
  for (let from = 0; ; from += 1000) {
    const { data, error } = await sb.from('hmis_patients').select('uhid').range(from, from + 999);
    if (error) { console.error('Failed reading existing patients: ' + error.message); process.exit(1); }
    (data || []).forEach(r => r.uhid && existing.add(r.uhid));
    if (!data || data.length < 1000) break;
  }

  const seen = new Map<string, number>(); // dedupe within file
  const payload: Record<string, unknown>[] = [];
  let skippedExisting = 0, dupesInFile = 0, badRows = 0;

  for (const r of rows) {
    const mrn = r.MRN?.trim();
    if (!mrn || !r.FirstName) { badRows++; continue; }
    const uhid = `ECW-${mrn}`;
    if (existing.has(uhid)) { skippedExisting++; continue; }

    const dob = toIsoDate(r.DOB || '', dateStyle);
    const phone = cleanPhone(r.Phone || '');
    const key = `${phone || 'x'}|${(r.FirstName + r.LastName).toLowerCase()}|${dob || 'x'}`;
    if (seen.has(key)) { dupesInFile++; continue; }
    seen.set(key, 1);

    const gender = (r.Gender || '').toLowerCase().startsWith('m') ? 'male'
      : (r.Gender || '').toLowerCase().startsWith('f') ? 'female'
      : (r.Gender ? 'other' : null);

    payload.push({
      uhid,
      registration_centre_id: centre.id,
      centre_id: centre.id,
      first_name: r.FirstName, middle_name: r.MiddleName || null, last_name: r.LastName || null,
      date_of_birth: dob, gender,
      blood_group: r.BloodGroup || null,
      phone_primary: phone, phone_secondary: cleanPhone(r.Phone2 || ''),
      email: r.Email || null,
      address_line1: r.Address1 || null, address_line2: r.Address2 || null,
      city: r.City || null, state: r.State || null, pincode: r.Zip || null,
      id_type: 'ECW_MRN', id_number: mrn,
      is_active: true,
    });
  }

  printPayloadPreview('hmis_patients', payload);
  const report = await chunkedInsert(sb, 'hmis_patients', payload, commit);
  summarize('PATIENT IMPORT', commit, report, {
    skipped_already_imported: skippedExisting,
    duplicates_within_file: dupesInFile,
    rejected_bad_rows: badRows,
  });
}
main();
