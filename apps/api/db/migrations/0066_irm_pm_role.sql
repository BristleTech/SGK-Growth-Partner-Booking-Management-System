-- IRM Phase 3, part 1 of 2: the Project Manager staff role. Kept on its own because PostgreSQL only lets a new enum value
-- be used after the transaction that added it has committed (same pattern as 0046 / 0050). Part 2 is 0067.
ALTER TYPE identity.staff_role ADD VALUE IF NOT EXISTS 'PROJECT_MANAGER';
