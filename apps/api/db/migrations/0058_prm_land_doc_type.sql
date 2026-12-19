-- PRM: land documents go into named boxes on the GPL form (bug sheet of 18 Dec 2026): RTC / Pahani, Sale deed, EC,
-- Sketch copy, and Other. Older land documents have no type and show under "Other".
ALTER TABLE prm.files ADD COLUMN doc_type varchar(16);
ALTER TABLE prm.files ADD CONSTRAINT prm_files_doc_type
  CHECK (doc_type IS NULL OR (kind = 'LAND_DOCUMENT' AND doc_type IN ('RTC', 'SALE_DEED', 'EC', 'SKETCH', 'OTHER')));
