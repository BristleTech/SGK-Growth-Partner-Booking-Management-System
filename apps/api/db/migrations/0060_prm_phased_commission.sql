-- GP PRM: commission follows the money (the user's decisions of 19 Dec 2026).
--   * An investor pays a project in phases. Each phase payment SGK receives (a STAGE_PAYMENT with status SUCCESS) earns:
--       - the GPI partner: their rate × that payment;
--       - the GPL partner whose land the project is: their rate × that payment, the total capped at the final land price;
--       - the landowner: that payment − both commissions (gross) − the Advance SGK already paid them (recovered from the
--         first investor money), paid out by SGK.
--     SGK pays only the Advance; after it the land is offered as an investment project and investor money pays for the
--     land, so the land deal earns from its Advance onwards (on the accepted price until the final price is entered).
--     Before this, each deal had one commission worked out on the whole amount at Close, whatever had been received.
--   * Projects start with 4 payment phases; Admin can add more (up to 20). They still total 100%.

-- More than 4 payment phases.
ALTER TABLE prm.project_stages DROP CONSTRAINT pstage_no;
ALTER TABLE prm.project_stages ADD CONSTRAINT pstage_no CHECK (stage_no BETWEEN 1 AND 20);
ALTER TABLE prm.investment_stages ADD CONSTRAINT istage_no CHECK (stage_no BETWEEN 1 AND 20);

-- One commission line per received phase payment (several per deal). Lines made before this change (one per deal, on the
-- whole amount at Close) keep source_event_id NULL.
ALTER TABLE prm.commissions DROP CONSTRAINT commissions_pkey;
ALTER TABLE prm.commissions
  ADD COLUMN id              uuid     NOT NULL DEFAULT gen_random_uuid(),
  ADD COLUMN source_event_id uuid     REFERENCES prm.money_events(id),   -- the investor's phase payment that earned it
  ADD COLUMN stage_no        smallint,                                  -- that payment's phase
  ADD COLUMN source_deal_id  uuid     REFERENCES prm.deals(id);         -- the investment it came from (for a GPL line)
ALTER TABLE prm.commissions ADD PRIMARY KEY (id);
CREATE UNIQUE INDEX ux_prm_commission_event ON prm.commissions (deal_id, source_event_id) WHERE source_event_id IS NOT NULL;
CREATE UNIQUE INDEX ux_prm_commission_whole ON prm.commissions (deal_id) WHERE source_event_id IS NULL;
CREATE INDEX ix_prm_commission_deal ON prm.commissions (deal_id, created_at);

-- What SGK owes and pays the landowner for each received phase payment on a project made from a land deal.
CREATE TABLE prm.landowner_payouts (
  id               uuid           PRIMARY KEY DEFAULT gen_random_uuid(),
  gpl_deal_id      uuid           NOT NULL REFERENCES prm.deals(id),          -- the land deal (the landowner's)
  source_event_id  uuid           NOT NULL UNIQUE REFERENCES prm.money_events(id),
  received         numeric(14, 2) NOT NULL,                                  -- the investor's phase payment
  land_part        numeric(14, 2) NOT NULL,                                  -- the part of it that pays for the land (all of it until the land price is reached)
  gpl_commission   numeric(14, 2) NOT NULL,                                  -- gross, before TDS
  gpi_commission   numeric(14, 2) NOT NULL,                                  -- the GPI commission on the land part
  advance_recovered numeric(14, 2) NOT NULL DEFAULT 0,                       -- SGK's Advance taken back from this payment
  amount           numeric(14, 2) NOT NULL,                                  -- land part − both commissions − advance recovered
  status           varchar(10)    NOT NULL DEFAULT 'DUE',
  paid_on          date,
  mode             varchar(10),
  utr              varchar(40),
  paid_by          uuid           REFERENCES identity.staff_users(id),
  created_at       timestamptz    NOT NULL DEFAULT now(),
  CONSTRAINT lo_status CHECK (status IN ('DUE', 'PAID')),
  CONSTRAINT lo_paid   CHECK ((status = 'PAID') = (paid_on IS NOT NULL AND utr IS NOT NULL)),
  CONSTRAINT lo_math   CHECK (land_part > 0 AND land_part <= received AND advance_recovered >= 0 AND amount = land_part - gpl_commission - gpi_commission - advance_recovered AND amount >= 0)
);
CREATE INDEX ix_prm_landowner_deal ON prm.landowner_payouts (gpl_deal_id, created_at);
GRANT SELECT, INSERT, UPDATE ON prm.landowner_payouts TO sgk_app_role;

-- The landowner payout is a money event of the land deal too.
ALTER TABLE prm.money_events DROP CONSTRAINT money_kind;
ALTER TABLE prm.money_events ADD CONSTRAINT money_kind CHECK (kind IN ('ADVANCE', 'STAGE_PAYMENT', 'COMMISSION_PAYOUT', 'RETURN_PAYOUT', 'LANDOWNER_PAYOUT'));
