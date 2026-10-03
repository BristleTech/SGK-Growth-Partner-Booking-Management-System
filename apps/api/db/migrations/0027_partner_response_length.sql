-- Phase 6 fix: Schema V1.2 §8.3 allows partner_response 'NO_RESPONSE' (11 characters), but 0019 created the column as
-- varchar(10). Widen it; the allowed values and their CHECK are unchanged.
ALTER TABLE booking.booking_decisions ALTER COLUMN partner_response TYPE varchar(12);
