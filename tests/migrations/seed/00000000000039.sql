-- Seed at migration 00000000000039_work_defects (ADR-0191 Decision 4, PT-16a, ADR-0243). Data only: upgrade.sh
-- applies the migrations up to this level, runs this file in one transaction, then applies the head's remaining set.
--
-- Adversarial but valid here: every step and every family, a code two families share under each of them (the job's
-- plan and its version's composition), two codes on one subject, and two organizations. Closed values only, as the
-- CHECK requires. The subjects name the PT-8b seed's jobs and versions, each in its row's organization, though no
-- foreign key holds them. Each row's organization holds seed35, so check.sql finds these rows by "organizationId".

INSERT INTO work_defects (id, "organizationId", step, "subjectId", family, code, "createdAt") VALUES
  ('wdf_seed39_1', 'org_seed35_a', 'COMPOSITION_PLAN', 'gj_seed35_09', 'COMPOSITION_PLAN',
    'CURRENT_DELIVERABLE_POINTER_MOVED', '2026-01-01'),
  ('wdf_seed39_2', 'org_seed35_a', 'COMPOSITION', 'gdv_seed35_01', 'COMPOSITION_EXECUTION',
    'CURRENT_DELIVERABLE_POINTER_MOVED', '2026-01-01'),
  ('wdf_seed39_3', 'org_seed35_a', 'COMPOSITION', 'gdv_seed35_01', 'COMPOSITION_EXECUTION', 'CLEAN_MASTER_MISSING',
    '2026-01-02'),
  ('wdf_seed39_4', 'org_seed35_a', 'COMPOSITION', 'gdv_seed35_02', 'DELIVERABLE_SETTLEMENT',
    'RESERVATION_NOT_SETTLEABLE', '2026-01-02'),
  ('wdf_seed39_5', 'org_seed35_a', 'DELIVERABLE_VALIDATION', 'gdv_seed35_03', 'DELIVERABLE_VALIDATION',
    'VALIDATOR_FAILED', '2026-01-03'),
  ('wdf_seed39_6', 'org_seed35_a', 'DELIVERABLE_VALIDATION', 'gdv_seed35_03', 'DELIVERABLE_SETTLEMENT',
    'SETTLEMENT_LOST_UNDER_LOCK', '2026-01-03'),
  ('wdf_seed39_7', 'org_seed35_b', 'COMPOSITION_PLAN', 'gj_seed35_12', 'COMPOSITION_PLAN', 'PARTIAL_PLAN_STATE',
    '2026-01-04');
