# eCW → HMIS Migration Toolkit

Three importers, all **dry-run by default**. Nothing is written until `--commit` is passed.
Every run prints the exact payload (first 3 rows) before writing anything.

## Prerequisites
```bash
export NEXT_PUBLIC_SUPABASE_URL=https://bmuupgrzbfmddjwcqlss.supabase.co
export SUPABASE_SERVICE_ROLE_KEY=<service role key>
```
Run from repo root with `npx tsx`.

## 1. Patients
```bash
npx tsx scripts/migration/import-patients.ts --file=patients.csv --centre=SHI            # dry run
npx tsx scripts/migration/import-patients.ts --file=patients.csv --centre=SHI --commit   # write
```
CSV columns: `MRN, FirstName, MiddleName, LastName, Gender, DOB, Phone, Phone2, Email, Address1, Address2, City, State, Zip, BloodGroup`

**eCW export path:** Registry/Report → Patient Demographics → export CSV. Map eCW's `Patient Acct No` → `MRN`, `Cell Phone` → `Phone`.
- UHID is stored as `ECW-<MRN>` — legacy number preserved, searchable. Moving imported patients onto the Health1 UHID series is a one-time decision, not forced by this script.
- eCW dates are US format (`MM/DD/YYYY`) — default. Pass `--date-style=IN` if the export is `DD/MM/YYYY`.
- Duplicates (same phone+name+DOB) within the file are dropped and counted. Re-runs skip already-imported UHIDs — safe to re-run.

## 2. Pharmacy Opening Stock
```bash
npx tsx scripts/migration/import-pharmacy-stock.ts --file=stock.csv --centre=SHI [--commit]
```
CSV columns: `GenericName, BrandName, Formulation, Strength, Unit, BatchNumber, ExpiryDate, Quantity, PurchaseRate, MRP, Supplier, HSN, GSTRate`

This is usually a **physical stock count**, not an eCW export. One row per batch.
- Missing drugs are auto-created in `hmis_drug_master`.
- Expired batches are excluded and reported (dispose physically, don't import).
- Default date style `IN` (`DD/MM/YYYY`).

## 3. Tariff / Service Rates
```bash
npx tsx scripts/migration/import-tariff.ts --file=tariff.csv --centre=SHI [--commit]
```
CSV columns: `ServiceCode, ServiceName, Category, RateSelf, RateInsurance, RatePMJAY, RateCGHS, GSTRate`
- Existing `(centre, service_code)` rows are never overwritten — skipped and reported.
- ₹ symbols and commas in rate columns are tolerated.

## Recommended cutover order (per centre)
1. Tariff → 2. Patients → 3. Pharmacy opening stock (count on go-live eve) → 4. Go live with new registrations → 5. Historical balances stay in eCW (read-only) — do not migrate open AR.

## Not covered (deliberately)
- Open insurance claims / AR balances — reconcile in eCW, start clean.
- Clinical notes — keep eCW read-only for lookback; do not bulk-import EMR.
- Appointments — re-book forward-dated appointments manually in week 1.
