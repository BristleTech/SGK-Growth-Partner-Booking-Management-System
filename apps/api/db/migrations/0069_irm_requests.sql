-- IRM Phase 5: investor requests (questions, exit, transfer, nominee claim) with message threads; nominee transfers.
-- PRD 4.8 FR-REQ-01..03; Architecture §3 "Money and requests"; screens I09, A09, A07.

ALTER TABLE irm.files DROP CONSTRAINT irm_files_kind;
ALTER TABLE irm.files ADD CONSTRAINT irm_files_kind CHECK (kind IN (
  'BANK_PROOF', 'PAYOUT_RECEIPT', 'APPROVAL_LETTER', 'MEDIA_ORIGINAL', 'MEDIA_STAMPED', 'MATERIAL_INVOICE', 'QUALITY_REPORT',
  'DEATH_CERTIFICATE', 'NOMINEE_KYC'));

CREATE TABLE irm.requests (
  id                   uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
  investor_id          uuid          NOT NULL REFERENCES irm.investors(id),
  holding_id           uuid          REFERENCES irm.holdings(id),
  kind                 varchar(16)   NOT NULL,
  status               varchar(12)   NOT NULL DEFAULT 'OPEN',
  subject              varchar(150)  NOT NULL,
  body                 varchar(2000) NOT NULL,
  outcome              varchar(500),
  -- nominee claim (opened by Admin): who receives the holding, and the proof
  nominee_name         varchar(120),
  nominee_pan          varchar(10),
  nominee_mobile_e164  varchar(16),
  nominee_email        varchar(254),
  certificate_file_id  uuid          REFERENCES irm.files(id),
  kyc_file_id          uuid          REFERENCES irm.files(id),
  opened_by_type       varchar(10)   NOT NULL,
  opened_by_id         uuid          NOT NULL,
  closed_by            uuid          REFERENCES identity.staff_users(id),
  closed_at            timestamptz,
  created_at           timestamptz   NOT NULL DEFAULT now(),
  updated_at           timestamptz   NOT NULL DEFAULT now(),
  CONSTRAINT irm_req_kind    CHECK (kind IN ('QUESTION', 'EXIT', 'TRANSFER', 'NOMINEE_CLAIM')),
  CONSTRAINT irm_req_status  CHECK (status IN ('OPEN', 'IN_REVIEW', 'ANSWERED', 'APPROVED', 'DECLINED', 'CLOSED')),
  CONSTRAINT irm_req_opened  CHECK (opened_by_type IN ('INVESTOR', 'STAFF')),
  CONSTRAINT irm_req_holding CHECK (kind = 'QUESTION' OR holding_id IS NOT NULL),
  CONSTRAINT irm_req_closed  CHECK ((status IN ('APPROVED', 'DECLINED', 'CLOSED')) = (closed_at IS NOT NULL)),
  CONSTRAINT irm_req_outcome CHECK (status NOT IN ('APPROVED', 'DECLINED') OR outcome IS NOT NULL),
  CONSTRAINT irm_req_nominee CHECK (kind <> 'NOMINEE_CLAIM' OR (nominee_name IS NOT NULL AND nominee_pan IS NOT NULL AND nominee_mobile_e164 IS NOT NULL
                                     AND nominee_email IS NOT NULL AND certificate_file_id IS NOT NULL AND kyc_file_id IS NOT NULL))
);
CREATE INDEX ix_irm_requests_investor ON irm.requests (investor_id, created_at DESC);
CREATE INDEX ix_irm_requests_open ON irm.requests (status, created_at) WHERE closed_at IS NULL;
-- One open exit / transfer / claim per holding at a time.
CREATE UNIQUE INDEX ux_irm_requests_open_holding ON irm.requests (holding_id, kind) WHERE closed_at IS NULL AND kind <> 'QUESTION';
GRANT SELECT, INSERT, UPDATE ON irm.requests TO sgk_app_role;

CREATE TABLE irm.request_messages (
  id           uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id   uuid          NOT NULL REFERENCES irm.requests(id),
  author_type  varchar(10)   NOT NULL,
  author_id    uuid          NOT NULL,
  body         varchar(2000) NOT NULL,
  created_at   timestamptz   NOT NULL DEFAULT now(),
  CONSTRAINT irm_msg_author CHECK (author_type IN ('INVESTOR', 'STAFF'))
);
CREATE INDEX ix_irm_request_messages ON irm.request_messages (request_id, created_at);
GRANT SELECT, INSERT ON irm.request_messages TO sgk_app_role;

-- A holding moved to a nominee after an approved claim (the money history stays on the holding).
CREATE TABLE irm.holding_transfers (
  id                uuid         PRIMARY KEY DEFAULT gen_random_uuid(),
  holding_id        uuid         NOT NULL REFERENCES irm.holdings(id),
  from_investor_id  uuid         NOT NULL REFERENCES irm.investors(id),
  to_investor_id    uuid         NOT NULL REFERENCES irm.investors(id),
  request_id        uuid         NOT NULL REFERENCES irm.requests(id),
  reason            varchar(500) NOT NULL,
  transferred_by    uuid         NOT NULL REFERENCES identity.staff_users(id),
  created_at        timestamptz  NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT ON irm.holding_transfers TO sgk_app_role;
