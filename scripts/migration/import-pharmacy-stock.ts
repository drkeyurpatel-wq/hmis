// scripts/migration/import-pharmacy-stock.ts
// Pharmacy opening stock (physical count / eCW inventory export) → hmis_drug_master + hmis_pharmacy_stock.
// Usage:
//   npx tsx scripts/migration/import-pharmacy-stock.ts --file=stock.csv --centre=SHI [--date-style=IN] [--commit]
//
// Expected CSV columns:
//   GenericName, BrandName, Formulation, Strength, Unit, BatchNumber, ExpiryDate,
//   Quantity, PurchaseRate, MRP, Supplier, HSN, GSTRate
//
// Behaviour:
//   - Drug matched on (generic_name, strength, formulation) case-insensitive; created in drug_master if missing
//   - One hmis_pharmacy_stock row per batch; quantity_available = quantity_received = Quantity, dispensed = 0
//   - Expired batches (ExpiryDate < today) are REPORTED and EXCLUDED
//   - DRY RUN unless --commit

import { adminClient, parseCsv, arg, flag, resolveCentre, toIsoDate, chunkedInsert, printPayloadPreview, summarize } from './_lib';

async function main() {
  const file = arg('file'); const centreCode = arg('centre');
  const dateStyle = (arg('date-style') || 'IN') as 'US' | 'IN';
  const commit = flag('commit');
  if (!file || !centreCode) { console.error('Required: --file=<csv> --centre=<CODE>'); process.exit(1); }

  const sb = adminClient();
  const centre = await resolveCentre(sb, centreCode);
  const rows = parseCsv(file);
  console.log(`Read ${rows.length} rows from ${file} → centre ${centre.name}`);

  const required = ['GenericName', 'Formulation', 'Unit', 'BatchNumber', 'ExpiryDate', 'Quantity', 'PurchaseRate', 'MRP'];
  const missing = required.filter(c => !(c in (rows[0] || {})));
  if (missing.length) { console.error(`CSV missing required columns: ${missing.join(', ')}`); process.exit(1); }

  // Load drug master index
  const { data: drugs, error: dErr } = await sb.from('hmis_drug_master')
    .select('id,generic_name,strength,formulation');
  if (dErr) { console.error(dErr.message); process.exit(1); }
  const drugKey = (g: string, s: string, f: string) =>
    `${g.toLowerCase().trim()}|${(s || '').toLowerCase().trim()}|${(f || '').toLowerCase().trim()}`;
  const drugIndex = new Map<string, string>();
  (drugs || []).forEach(d => drugIndex.set(drugKey(d.generic_name, d.strength || '', d.formulation), d.id));

  // Pass 1: create missing drugs
  const newDrugs: Record<string, unknown>[] = [];
  const newDrugKeys = new Set<string>();
  for (const r of rows) {
    if (!r.GenericName) continue;
    const key = drugKey(r.GenericName, r.Strength || '', r.Formulation || '');
    if (!drugIndex.has(key) && !newDrugKeys.has(key)) {
      newDrugKeys.add(key);
      newDrugs.push({
        generic_name: r.GenericName, brand_name: r.BrandName || null,
        formulation: r.Formulation || 'tablet', strength: r.Strength || null,
        unit: r.Unit || 'unit', hsn_code: r.HSN || null,
        gst_rate: r.GSTRate ? Number(r.GSTRate) : null,
        is_narcotic: false, is_antibiotic: false, is_active: true,
      });
    }
  }
  if (newDrugs.length) {
    printPayloadPreview('hmis_drug_master (new drugs)', newDrugs);
    if (commit) {
      const { data: inserted, error } = await sb.from('hmis_drug_master')
        .insert(newDrugs).select('id,generic_name,strength,formulation');
      if (error) { console.error('Drug master insert failed: ' + error.message); process.exit(1); }
      (inserted || []).forEach(d => drugIndex.set(drugKey(d.generic_name, d.strength || '', d.formulation), d.id));
      console.log(`Created ${inserted?.length || 0} drug master entries.`);
    }
  }

  // Pass 2: stock batches
  const today = new Date().toISOString().slice(0, 10);
  const payload: Record<string, unknown>[] = [];
  let expired = 0, badRows = 0, unresolvedDrug = 0;
  for (const r of rows) {
    if (!r.GenericName || !r.BatchNumber) { badRows++; continue; }
    const exp = toIsoDate(r.ExpiryDate, dateStyle);
    const qty = Math.round(Number(r.Quantity));
    if (!exp || !Number.isFinite(qty) || qty <= 0) { badRows++; continue; }
    if (exp < today) { expired++; continue; }
    const drugId = drugIndex.get(drugKey(r.GenericName, r.Strength || '', r.Formulation || ''));
    if (!drugId) { unresolvedDrug++; continue; } // dry-run: new drugs not yet inserted → resolved on commit
    payload.push({
      centre_id: centre.id, drug_id: drugId,
      batch_number: r.BatchNumber, expiry_date: exp,
      purchase_rate: Number(r.PurchaseRate) || 0, mrp: Number(r.MRP) || 0,
      quantity_received: qty, quantity_available: qty, quantity_dispensed: 0,
      supplier: r.Supplier || 'Opening Stock', received_date: today,
      generic_name: r.GenericName, brand_name: r.BrandName || null,
      strength: r.Strength || null, formulation: r.Formulation || null, unit: r.Unit || null,
    });
  }

  printPayloadPreview('hmis_pharmacy_stock', payload);
  const report = await chunkedInsert(sb, 'hmis_pharmacy_stock', payload, commit);
  summarize('PHARMACY OPENING STOCK', commit, report, {
    new_drug_master_entries: newDrugs.length,
    expired_batches_excluded: expired,
    rejected_bad_rows: badRows,
    unresolved_drug_refs: unresolvedDrug + (commit ? 0 : 0),
    note: commit ? '' : `dry-run: ${newDrugs.length ? 'batches for new drugs resolve on --commit' : 'all drugs matched'}`,
  });
}
main();
