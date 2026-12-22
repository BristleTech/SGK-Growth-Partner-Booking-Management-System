-- GP PRM (Layer 2), Phase 1, part 1 of 2: the new staff role names for the Projects (PRM) teams.
-- Kept on its own because PostgreSQL only lets a new enum value be used after the transaction that added it has
-- committed (same pattern as 0046/0047). Part 2 (0051) adds the roles, the PRM permissions and the prm schema.
-- Number 0049 is left free for the registration "reference" field migration that is being finished on its own branch.
ALTER TYPE identity.staff_role ADD VALUE IF NOT EXISTS 'INTERNAL';
ALTER TYPE identity.staff_role ADD VALUE IF NOT EXISTS 'LEGAL';
ALTER TYPE identity.staff_role ADD VALUE IF NOT EXISTS 'ACCOUNTS';
