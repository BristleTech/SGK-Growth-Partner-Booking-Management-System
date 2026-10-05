-- Phase 10 (R17, R18): partner in-app templates (V0.5 wording for no-show and completion); external drafts inactive (Phase 9 rule).
INSERT INTO platform.notification_templates (event_type, audience, channel, title, subject, body, is_active) VALUES
  ('NO_SHOW', 'PARTNER', 'IN_APP', 'Marked as no-show', NULL, 'We missed you for {{slotLine}}. Book a new slot any time.', true),
  ('NO_SHOW', 'PARTNER', 'SMS', 'Marked as no-show', NULL, 'SGK: Marked as no-show. We missed you for {{slotLine}}. Book a new slot any time.', false),
  ('NO_SHOW', 'PARTNER', 'WHATSAPP', 'Marked as no-show', NULL, 'SGK: Marked as no-show. We missed you for {{slotLine}}. Book a new slot any time.', false),
  ('NO_SHOW', 'PARTNER', 'EMAIL', 'Marked as no-show', 'SGK · Marked as no-show', 'We missed you for {{slotLine}}. Book a new slot any time.

Open in SGK: {{link}}

— Shri Gurukeshav Projects', false),
  ('MEETING_COMPLETED', 'PARTNER', 'IN_APP', 'Meeting completed', NULL, 'Thank you for visiting SGK. {{ref}} is complete.', true),
  ('MEETING_COMPLETED', 'PARTNER', 'SMS', 'Meeting completed', NULL, 'SGK: Meeting completed. Thank you for visiting SGK. {{ref}} is complete.', false),
  ('MEETING_COMPLETED', 'PARTNER', 'WHATSAPP', 'Meeting completed', NULL, 'SGK: Meeting completed. Thank you for visiting SGK. {{ref}} is complete.', false),
  ('MEETING_COMPLETED', 'PARTNER', 'EMAIL', 'Meeting completed', 'SGK · Meeting completed', 'Thank you for visiting SGK. {{ref}} is complete.

Open in SGK: {{link}}

— Shri Gurukeshav Projects', false),
  ('SLOT_ENDING_10_MIN', 'PARTNER', 'IN_APP', 'Meeting ends in 10 minutes', NULL, '{{slotLine}} ends in 10 minutes. Thank you for wrapping up on time.', true),
  ('SLOT_ENDING_10_MIN', 'PARTNER', 'SMS', 'Meeting ends in 10 minutes', NULL, 'SGK: Meeting ends in 10 minutes. {{slotLine}} ends in 10 minutes. Thank you for wrapping up on time.', false),
  ('SLOT_ENDING_10_MIN', 'PARTNER', 'WHATSAPP', 'Meeting ends in 10 minutes', NULL, 'SGK: Meeting ends in 10 minutes. {{slotLine}} ends in 10 minutes. Thank you for wrapping up on time.', false),
  ('SLOT_ENDING_10_MIN', 'PARTNER', 'EMAIL', 'Meeting ends in 10 minutes', 'SGK · Meeting ends in 10 minutes', '{{slotLine}} ends in 10 minutes. Thank you for wrapping up on time.

Open in SGK: {{link}}

— Shri Gurukeshav Projects', false);
