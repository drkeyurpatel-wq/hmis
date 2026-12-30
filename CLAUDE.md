# Health1 HMIS/ERP — Hospital Management Information System

## Stack

- Supabase (project: bmuupgrzbfmddjwcqlss, Tokyo region `ap-northeast-1`; Indian patient data — confirm data-residency plan before go-live)
- Vercel: hmis-brown.vercel.app
- Repo: drkeyurpatel-wq/hmis

## Auth

- Working. Keyur UID: 4193cb77-92d8-4d85-b1eb-3a6ad8a1ef75
- Username-based login: user types `{username}`; login page maps it to `{username}@health1.in` (`app/auth/login/page.tsx`). A full email is accepted as-is.

## Go-Live Status (March 29, 2026)

- **Build:** 86 pages, 0 TypeScript errors, `ignoreBuildErrors` REMOVED
- **All modules active:** Every module accessible from sidebar and command palette
- **Sidebar structure:** Role-based primary nav (5-8 items per role) + "More" with 6 groups (Clinical, Diagnostics & Pharmacy, Revenue & Billing, Patient Experience, Operations, Admin & Analytics)
- **Branding:** `lib/config/hospital.ts` is single source of truth. All prints use `HOSPITAL` constant.
- **Security:** 18/19 API routes auth-guarded, no service_role in client, no PHI in logs
- **Pending SQL:** `sql/DAY1_RLS_CRITICAL.sql` (22 tables), `sql/DAY1_AUDIT_TRIGGERS.sql` (15 tables)

## Modules That Carry Forward (DO NOT rebuild — extend)

- **CDSS engine:** NEWS2, vitals scoring, 20 drug interaction pairs, 19 dose validation rules, 55 ICD-10 codes
- **Smart Complaint Builder:** 12 templates
- **Smart Exam Builder:** 6 systems
- **Drug DB:** 50+ Indian drugs with brand names
- **Medication Set templates:** 10 pre-built sets

## Integrations

- Shilaj hematology analyzer: Mindray BC-5000 (HL7 v2.3.1, TCP port 5100, MLLP)
- HFR ID: IN2410013685
- NHCX sandbox registration pending

## Critical Rules — NON-NEGOTIABLE

- **NEVER apply RLS or DB schema changes in bulk** — test each change against a real user session first
- PHI/PII must be tagged at schema level
- Zero-error policy on mathematics and grammar — absolute, no exceptions
- Audit trail required for every data modification
- No PHI/PII in error messages, logs, or console output
- **Hospital branding:** always use `HOSPITAL` from `lib/config/hospital.ts`, never hardcode

## Development Rules

- TDD: RED → GREEN → REFACTOR — no code without a failing test first
- Brainstorm BEFORE code: context-prime → questions → approaches → spec → sign-off
- Decompose big asks: spec → plan → implement per sub-project
- Verify: proof, not claims. YAGNI. 1 file = 1 job.
- Debug: reproduce → evidence → root-cause → test-fix; 3+ fails = rethink architecture
- Two-stage review: spec compliance first, then quality

## Security — HIGHEST PRIORITY (PHI)

- All Supabase queries MUST go through RLS — no service_role key in client code
- Encrypt sensitive patient data at rest
- Session timeout for clinical users
- Audit log for all patient record access (DB triggers on 15 core tables)
- WCAG AA compliance (4.5:1 contrast minimum)
- Tag every PHI/PII column in schema with metadata

## UI/UX Rules

- Healthcare = Accessible style
- Lucide SVG icons only (no emoji in UI)
- cursor-pointer, hover 150-300ms, focus states
- Responsive: 375/768/1024/1440 breakpoints
- Skeleton loading, empty states with guidance, errors near field
- Charts: visible legends, tooltips, axis labels with units
- No neon/AI gradients/gamification on medical data
- Disable button + spinner on async operations

## ECC v4 Additions (Apr 2026)

13. **Spec-First Flow**: /brainstorm → /write-plan → /execute-plan before coding.
14. **Error-to-Lesson Pipeline**: Every bug fix → LESSONS.md entry. Read LESSONS.md on session start.
15. **Progressive Skill Disclosure**: Load EMR skills for EMR files, Lab skills for lab, Pharmacy for pharmacy.
16. **Injection Scanning**: All tool I/O scanned for secrets and injection patterns.
17. **Safe Bash**: Auto-approve reads, prompt for destructive ops.
18. **Drift Detection**: Weekly schema/security/dead-code checks.
19. **Multi-Agent Review**: db-reviewer + security-reviewer in parallel on PRs.

## CRITICAL RULE (NEVER OVERRIDE)

- NEVER apply RLS or schema changes in bulk. One table, one test, one verify.
- RLS hardening status: 9 RCM tables secured (Apr 11, 2026). 50+ PHI tables need policy tightening.

## Deploy Rules

1. `npx next build` before EVERY push. Build fail = DO NOT push.
2. One fix, one push, one verify. Never batch.
3. Never declare "✅ Fixed" without verifying on live URL.
