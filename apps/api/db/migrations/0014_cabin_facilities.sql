-- Phase 4 — fixed cabin facilities from V0.5 (founder decision P4-10 = A). Cabins stay locked: no editing screen.
-- Descriptions already match V0.5 (seeded in Phase 1).
UPDATE master.cabins SET facilities = '["Meeting table", "Wi-Fi", "Refreshments"]'::jsonb
 WHERE code IN ('CAB-LOTUS', 'CAB-NANDI', 'CAB-VAJRA', 'CAB-AAKASH');
UPDATE master.cabins SET facilities = '["Presentation Screen", "Conference table", "Refreshments"]'::jsonb
 WHERE code = 'CAB-SURYA';
