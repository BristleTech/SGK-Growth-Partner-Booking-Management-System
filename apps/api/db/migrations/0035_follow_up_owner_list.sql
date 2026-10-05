-- Phase 10 (C07): a new reference list for follow-up owners. Added on its own so the next migration can use it.
ALTER TYPE master.reference_list_key ADD VALUE 'FOLLOW_UP_OWNER';
