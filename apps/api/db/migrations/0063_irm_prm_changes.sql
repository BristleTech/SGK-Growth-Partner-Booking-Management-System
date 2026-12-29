-- IRM (Layer 3), part 3 of 4: what changes in PRM so money can be tracked per investor.
--
-- * A phase payment is recorded for one investor of a GPI (co_investor_id). Each investor owes their part of the phase
--   (phase amount × their share) and may pay it in more than one go. Rows made before IRM have co_investor_id NULL and
--   count for every investor of the deal by their share.
-- * A received payment is never edited or deleted: a mistake is undone by a REVERSAL row pointing at it (reverses_id).
--   A reversed payment no longer counts, and its commission and landowner lines are removed if they are still unpaid
--   (if either was already paid, the reversal is refused).
-- * Return rows get a type: RETURN (yearly return), PRINCIPAL (the money given back at the end) or REFUND.

ALTER TABLE prm.money_events
  ADD COLUMN co_investor_id uuid REFERENCES prm.co_investors(id),
  ADD COLUMN reverses_id    uuid UNIQUE REFERENCES prm.money_events(id);

ALTER TABLE prm.money_events DROP CONSTRAINT money_kind;
ALTER TABLE prm.money_events ADD CONSTRAINT money_kind
  CHECK (kind IN ('ADVANCE', 'STAGE_PAYMENT', 'COMMISSION_PAYOUT', 'RETURN_PAYOUT', 'LANDOWNER_PAYOUT', 'REVERSAL'));
ALTER TABLE prm.money_events ADD CONSTRAINT money_reversal
  CHECK ((kind = 'REVERSAL') = (reverses_id IS NOT NULL) AND (kind <> 'REVERSAL' OR (note IS NOT NULL AND status = 'SUCCESS')));
CREATE INDEX ix_prm_money_investor ON prm.money_events (co_investor_id, stage_no) WHERE co_investor_id IS NOT NULL;

-- A co-investor row with a holding (money recorded against it) must not be deleted; it is only removed while a draft.
-- (irm.holdings and prm.money_events reference it without cascade, so a delete after that fails.)

-- An unpaid commission or landowner line goes when the payment that earned it is reversed.
GRANT DELETE ON prm.commissions TO sgk_app_role;
GRANT DELETE ON prm.landowner_payouts TO sgk_app_role;

ALTER TABLE prm.project_returns    ADD COLUMN row_type varchar(10) NOT NULL DEFAULT 'RETURN';
ALTER TABLE prm.project_returns    ADD CONSTRAINT preturn_type CHECK (row_type IN ('RETURN', 'PRINCIPAL', 'REFUND'));
ALTER TABLE prm.investment_returns ADD COLUMN row_type varchar(10) NOT NULL DEFAULT 'RETURN';
ALTER TABLE prm.investment_returns ADD CONSTRAINT ireturn_type CHECK (row_type IN ('RETURN', 'PRINCIPAL', 'REFUND'));
