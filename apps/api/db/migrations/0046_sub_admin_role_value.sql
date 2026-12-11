-- Sub Admin, part 1 of 2: the new role name. Kept on its own because PostgreSQL only lets a new enum value be
-- used after the transaction that added it has committed. Part 2 (0047) adds the role, its permissions and the flag.
ALTER TYPE identity.staff_role ADD VALUE IF NOT EXISTS 'SUB_ADMIN';
