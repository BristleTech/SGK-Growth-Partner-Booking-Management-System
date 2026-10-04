-- Phase 9 — templates (N4). In-app: V0.5 wording, active. SMS / WhatsApp / email: DRAFTS for later review,
-- inactive and NOT approved for production (enforced by tpl_external_inactive_in_phase9). Variables come only from
-- the allow-list in src/notifications/templates.ts; no OTP, KYC, QR token/link or guest mobile is ever available.
INSERT INTO platform.notification_templates (event_type, audience, channel, title, subject, body, is_active) VALUES
  ('GP_REGISTRATION_SUBMITTED', 'PARTNER', 'IN_APP', 'Registration received', NULL, 'SGK admin is reviewing your details and KYC. We''ll notify you when your account is active.', true),
  ('GP_REGISTRATION_SUBMITTED', 'PARTNER', 'SMS', 'Registration received', NULL, 'SGK: Registration received. SGK admin is reviewing your details and KYC. We''ll notify you when your account is active.', false),
  ('GP_REGISTRATION_SUBMITTED', 'PARTNER', 'WHATSAPP', 'Registration received', NULL, 'SGK: Registration received. SGK admin is reviewing your details and KYC. We''ll notify you when your account is active.', false),
  ('GP_REGISTRATION_SUBMITTED', 'PARTNER', 'EMAIL', 'Registration received', 'SGK · Registration received', 'SGK admin is reviewing your details and KYC. We''ll notify you when your account is active.

Open in SGK: {{link}}

— Shri Gurukeshav Projects', false),
  ('GP_REGISTRATION_RESUBMITTED', 'PARTNER', 'IN_APP', 'Registration resubmitted', NULL, 'SGK admin will review your updated details.', true),
  ('GP_REGISTRATION_RESUBMITTED', 'PARTNER', 'SMS', 'Registration resubmitted', NULL, 'SGK: Registration resubmitted. SGK admin will review your updated details.', false),
  ('GP_REGISTRATION_RESUBMITTED', 'PARTNER', 'WHATSAPP', 'Registration resubmitted', NULL, 'SGK: Registration resubmitted. SGK admin will review your updated details.', false),
  ('GP_REGISTRATION_RESUBMITTED', 'PARTNER', 'EMAIL', 'Registration resubmitted', 'SGK · Registration resubmitted', 'SGK admin will review your updated details.

Open in SGK: {{link}}

— Shri Gurukeshav Projects', false),
  ('GP_ACTIVATED', 'PARTNER', 'IN_APP', 'Account activated', NULL, 'Your Growth Partner account is active. You can now book a cabin at SGK.', true),
  ('GP_ACTIVATED', 'PARTNER', 'SMS', 'Account activated', NULL, 'SGK: Account activated. Your Growth Partner account is active. You can now book a cabin at SGK.', false),
  ('GP_ACTIVATED', 'PARTNER', 'WHATSAPP', 'Account activated', NULL, 'SGK: Account activated. Your Growth Partner account is active. You can now book a cabin at SGK.', false),
  ('GP_ACTIVATED', 'PARTNER', 'EMAIL', 'Account activated', 'SGK · Account activated', 'Your Growth Partner account is active. You can now book a cabin at SGK.

Open in SGK: {{link}}

— Shri Gurukeshav Projects', false),
  ('GP_REJECTED', 'PARTNER', 'IN_APP', 'Registration not approved', NULL, 'Reason: {{reason}}. You can update your details and resubmit.', true),
  ('GP_REJECTED', 'PARTNER', 'SMS', 'Registration not approved', NULL, 'SGK: Registration not approved. Reason: {{reason}}. You can update your details and resubmit.', false),
  ('GP_REJECTED', 'PARTNER', 'WHATSAPP', 'Registration not approved', NULL, 'SGK: Registration not approved. Reason: {{reason}}. You can update your details and resubmit.', false),
  ('GP_REJECTED', 'PARTNER', 'EMAIL', 'Registration not approved', 'SGK · Registration not approved', 'Reason: {{reason}}. You can update your details and resubmit.

Open in SGK: {{link}}

— Shri Gurukeshav Projects', false),
  ('BOOKING_SUBMITTED', 'PARTNER', 'IN_APP', 'Booking request submitted', NULL, '{{slotLine}}. Status: Under review.', true),
  ('BOOKING_SUBMITTED', 'PARTNER', 'SMS', 'Booking request submitted', NULL, 'SGK: Booking request submitted. {{slotLine}}. Status: Under review.', false),
  ('BOOKING_SUBMITTED', 'PARTNER', 'WHATSAPP', 'Booking request submitted', NULL, 'SGK: Booking request submitted. {{slotLine}}. Status: Under review.', false),
  ('BOOKING_SUBMITTED', 'PARTNER', 'EMAIL', 'Booking request submitted', 'SGK · Booking request submitted', '{{slotLine}}. Status: Under review.

Open in SGK: {{link}}

— Shri Gurukeshav Projects', false),
  ('RESCHEDULE_REQUESTED', 'PARTNER', 'IN_APP', 'Reschedule requested', NULL, '{{slotLine}}. Status: Under review. {{originalRef}} stays reserved until SGK confirms the new slot.', true),
  ('RESCHEDULE_REQUESTED', 'PARTNER', 'SMS', 'Reschedule requested', NULL, 'SGK: Reschedule requested. {{slotLine}}. Status: Under review. {{originalRef}} stays reserved until SGK confirms the new slot.', false),
  ('RESCHEDULE_REQUESTED', 'PARTNER', 'WHATSAPP', 'Reschedule requested', NULL, 'SGK: Reschedule requested. {{slotLine}}. Status: Under review. {{originalRef}} stays reserved until SGK confirms the new slot.', false),
  ('RESCHEDULE_REQUESTED', 'PARTNER', 'EMAIL', 'Reschedule requested', 'SGK · Reschedule requested', '{{slotLine}}. Status: Under review. {{originalRef}} stays reserved until SGK confirms the new slot.

Open in SGK: {{link}}

— Shri Gurukeshav Projects', false),
  ('BOOKING_CREATED_BY_SGK', 'PARTNER', 'IN_APP', 'Booking request created by SGK', NULL, 'SGK created a booking request for you: {{slotLine}}. Status: Under review.', true),
  ('BOOKING_CREATED_BY_SGK', 'PARTNER', 'SMS', 'Booking request created by SGK', NULL, 'SGK: Booking request created by SGK. SGK created a booking request for you: {{slotLine}}. Status: Under review.', false),
  ('BOOKING_CREATED_BY_SGK', 'PARTNER', 'WHATSAPP', 'Booking request created by SGK', NULL, 'SGK: Booking request created by SGK. SGK created a booking request for you: {{slotLine}}. Status: Under review.', false),
  ('BOOKING_CREATED_BY_SGK', 'PARTNER', 'EMAIL', 'Booking request created by SGK', 'SGK · Booking request created by SGK', 'SGK created a booking request for you: {{slotLine}}. Status: Under review.

Open in SGK: {{link}}

— Shri Gurukeshav Projects', false),
  ('RESCHEDULE_CREATED_BY_SGK', 'PARTNER', 'IN_APP', 'Reschedule requested by SGK', NULL, 'SGK asked to move {{originalRef}} to {{slotLine}}. Your current booking stays reserved until SGK confirms the new slot.', true),
  ('RESCHEDULE_CREATED_BY_SGK', 'PARTNER', 'SMS', 'Reschedule requested by SGK', NULL, 'SGK: Reschedule requested by SGK. SGK asked to move {{originalRef}} to {{slotLine}}. Your current booking stays reserved until SGK confirms the new slot.', false),
  ('RESCHEDULE_CREATED_BY_SGK', 'PARTNER', 'WHATSAPP', 'Reschedule requested by SGK', NULL, 'SGK: Reschedule requested by SGK. SGK asked to move {{originalRef}} to {{slotLine}}. Your current booking stays reserved until SGK confirms the new slot.', false),
  ('RESCHEDULE_CREATED_BY_SGK', 'PARTNER', 'EMAIL', 'Reschedule requested by SGK', 'SGK · Reschedule requested by SGK', 'SGK asked to move {{originalRef}} to {{slotLine}}. Your current booking stays reserved until SGK confirms the new slot.

Open in SGK: {{link}}

— Shri Gurukeshav Projects', false),
  ('BOOKING_SENT_TO_LEADER', 'PARTNER', 'IN_APP', 'Sent to the {{leaderTitle}}', NULL, 'Your request for {{slotLine}} is with the {{leaderTitle}} for a decision.', true),
  ('BOOKING_SENT_TO_LEADER', 'PARTNER', 'SMS', 'Sent to the {{leaderTitle}}', NULL, 'SGK: Sent to the {{leaderTitle}}. Your request for {{slotLine}} is with the {{leaderTitle}} for a decision.', false),
  ('BOOKING_SENT_TO_LEADER', 'PARTNER', 'WHATSAPP', 'Sent to the {{leaderTitle}}', NULL, 'SGK: Sent to the {{leaderTitle}}. Your request for {{slotLine}} is with the {{leaderTitle}} for a decision.', false),
  ('BOOKING_SENT_TO_LEADER', 'PARTNER', 'EMAIL', 'Sent to the {{leaderTitle}}', 'SGK · Sent to the {{leaderTitle}}', 'Your request for {{slotLine}} is with the {{leaderTitle}} for a decision.

Open in SGK: {{link}}

— Shri Gurukeshav Projects', false),
  ('BOOKING_SENT_BACK_TO_LEADER', 'PARTNER', 'IN_APP', 'Booking moved · back with the {{leaderTitle}}', NULL, 'SGK moved your booking to {{slotLine}}. It is back with the {{leaderTitle}} for approval.', true),
  ('BOOKING_SENT_BACK_TO_LEADER', 'PARTNER', 'SMS', 'Booking moved · back with the {{leaderTitle}}', NULL, 'SGK: Booking moved · back with the {{leaderTitle}}. SGK moved your booking to {{slotLine}}. It is back with the {{leaderTitle}} for approval.', false),
  ('BOOKING_SENT_BACK_TO_LEADER', 'PARTNER', 'WHATSAPP', 'Booking moved · back with the {{leaderTitle}}', NULL, 'SGK: Booking moved · back with the {{leaderTitle}}. SGK moved your booking to {{slotLine}}. It is back with the {{leaderTitle}} for approval.', false),
  ('BOOKING_SENT_BACK_TO_LEADER', 'PARTNER', 'EMAIL', 'Booking moved · back with the {{leaderTitle}}', 'SGK · Booking moved · back with the {{leaderTitle}}', 'SGK moved your booking to {{slotLine}}. It is back with the {{leaderTitle}} for approval.

Open in SGK: {{link}}

— Shri Gurukeshav Projects', false),
  ('LEADERSHIP_APPROVED', 'PARTNER', 'IN_APP', 'Approved by the {{leaderTitle}}', NULL, '{{slotLine}} is approved. SGK admin will confirm it shortly.', true),
  ('LEADERSHIP_APPROVED', 'PARTNER', 'SMS', 'Approved by the {{leaderTitle}}', NULL, 'SGK: Approved by the {{leaderTitle}}. {{slotLine}} is approved. SGK admin will confirm it shortly.', false),
  ('LEADERSHIP_APPROVED', 'PARTNER', 'WHATSAPP', 'Approved by the {{leaderTitle}}', NULL, 'SGK: Approved by the {{leaderTitle}}. {{slotLine}} is approved. SGK admin will confirm it shortly.', false),
  ('LEADERSHIP_APPROVED', 'PARTNER', 'EMAIL', 'Approved by the {{leaderTitle}}', 'SGK · Approved by the {{leaderTitle}}', '{{slotLine}} is approved. SGK admin will confirm it shortly.

Open in SGK: {{link}}

— Shri Gurukeshav Projects', false),
  ('LEADERSHIP_REJECTED', 'PARTNER', 'IN_APP', 'Request not approved', NULL, '{{slotLine}} was not approved. Reason: {{reason}}. The slot has been released.', true),
  ('LEADERSHIP_REJECTED', 'PARTNER', 'SMS', 'Request not approved', NULL, 'SGK: Request not approved. {{slotLine}} was not approved. Reason: {{reason}}. The slot has been released.', false),
  ('LEADERSHIP_REJECTED', 'PARTNER', 'WHATSAPP', 'Request not approved', NULL, 'SGK: Request not approved. {{slotLine}} was not approved. Reason: {{reason}}. The slot has been released.', false),
  ('LEADERSHIP_REJECTED', 'PARTNER', 'EMAIL', 'Request not approved', 'SGK · Request not approved', '{{slotLine}} was not approved. Reason: {{reason}}. The slot has been released.

Open in SGK: {{link}}

— Shri Gurukeshav Projects', false),
  ('BOOKING_REJECTED_BY_ADMIN', 'PARTNER', 'IN_APP', 'Request not approved', NULL, '{{slotLine}} was not approved. Reason: {{reason}}. The slot has been released.', true),
  ('BOOKING_REJECTED_BY_ADMIN', 'PARTNER', 'SMS', 'Request not approved', NULL, 'SGK: Request not approved. {{slotLine}} was not approved. Reason: {{reason}}. The slot has been released.', false),
  ('BOOKING_REJECTED_BY_ADMIN', 'PARTNER', 'WHATSAPP', 'Request not approved', NULL, 'SGK: Request not approved. {{slotLine}} was not approved. Reason: {{reason}}. The slot has been released.', false),
  ('BOOKING_REJECTED_BY_ADMIN', 'PARTNER', 'EMAIL', 'Request not approved', 'SGK · Request not approved', '{{slotLine}} was not approved. Reason: {{reason}}. The slot has been released.

Open in SGK: {{link}}

— Shri Gurukeshav Projects', false),
  ('ALTERNATIVE_SLOT_SUGGESTED', 'PARTNER', 'IN_APP', 'Alternative time suggested', NULL, 'The {{leaderTitle}} suggested {{altLine}}. Respond by {{expiresAt}}.', true),
  ('ALTERNATIVE_SLOT_SUGGESTED', 'PARTNER', 'SMS', 'Alternative time suggested', NULL, 'SGK: Alternative time suggested. The {{leaderTitle}} suggested {{altLine}}. Respond by {{expiresAt}}.', false),
  ('ALTERNATIVE_SLOT_SUGGESTED', 'PARTNER', 'WHATSAPP', 'Alternative time suggested', NULL, 'SGK: Alternative time suggested. The {{leaderTitle}} suggested {{altLine}}. Respond by {{expiresAt}}.', false),
  ('ALTERNATIVE_SLOT_SUGGESTED', 'PARTNER', 'EMAIL', 'Alternative time suggested', 'SGK · Alternative time suggested', 'The {{leaderTitle}} suggested {{altLine}}. Respond by {{expiresAt}}.

Open in SGK: {{link}}

— Shri Gurukeshav Projects', false),
  ('ALTERNATIVE_SLOT_ACCEPTED', 'PARTNER', 'IN_APP', 'New slot accepted', NULL, '{{slotLine}} is approved. SGK admin will confirm it shortly.', true),
  ('ALTERNATIVE_SLOT_ACCEPTED', 'PARTNER', 'SMS', 'New slot accepted', NULL, 'SGK: New slot accepted. {{slotLine}} is approved. SGK admin will confirm it shortly.', false),
  ('ALTERNATIVE_SLOT_ACCEPTED', 'PARTNER', 'WHATSAPP', 'New slot accepted', NULL, 'SGK: New slot accepted. {{slotLine}} is approved. SGK admin will confirm it shortly.', false),
  ('ALTERNATIVE_SLOT_ACCEPTED', 'PARTNER', 'EMAIL', 'New slot accepted', 'SGK · New slot accepted', '{{slotLine}} is approved. SGK admin will confirm it shortly.

Open in SGK: {{link}}

— Shri Gurukeshav Projects', false),
  ('ALTERNATIVE_SLOT_EXPIRING', 'PARTNER', 'IN_APP', 'Suggested time expiring soon', NULL, 'Please respond to the suggested time {{altLine}} by {{expiresAt}}, or it will expire.', true),
  ('ALTERNATIVE_SLOT_EXPIRING', 'PARTNER', 'SMS', 'Suggested time expiring soon', NULL, 'SGK: Suggested time expiring soon. Please respond to the suggested time {{altLine}} by {{expiresAt}}, or it will expire.', false),
  ('ALTERNATIVE_SLOT_EXPIRING', 'PARTNER', 'WHATSAPP', 'Suggested time expiring soon', NULL, 'SGK: Suggested time expiring soon. Please respond to the suggested time {{altLine}} by {{expiresAt}}, or it will expire.', false),
  ('ALTERNATIVE_SLOT_EXPIRING', 'PARTNER', 'EMAIL', 'Suggested time expiring soon', 'SGK · Suggested time expiring soon', 'Please respond to the suggested time {{altLine}} by {{expiresAt}}, or it will expire.

Open in SGK: {{link}}

— Shri Gurukeshav Projects', false),
  ('BOOKING_EXPIRED', 'PARTNER', 'IN_APP', 'Request expired', NULL, '{{slotLine}} was not confirmed in time. The slot has been released.', true),
  ('BOOKING_EXPIRED', 'PARTNER', 'SMS', 'Request expired', NULL, 'SGK: Request expired. {{slotLine}} was not confirmed in time. The slot has been released.', false),
  ('BOOKING_EXPIRED', 'PARTNER', 'WHATSAPP', 'Request expired', NULL, 'SGK: Request expired. {{slotLine}} was not confirmed in time. The slot has been released.', false),
  ('BOOKING_EXPIRED', 'PARTNER', 'EMAIL', 'Request expired', 'SGK · Request expired', '{{slotLine}} was not confirmed in time. The slot has been released.

Open in SGK: {{link}}

— Shri Gurukeshav Projects', false),
  ('BOOKING_CONFIRMED', 'PARTNER', 'IN_APP', 'Booking confirmed', NULL, '{{slotLine}} is confirmed. Show your QR pass {{ref}} at reception.', true),
  ('BOOKING_CONFIRMED', 'PARTNER', 'SMS', 'Booking confirmed', NULL, 'SGK: Booking confirmed. {{slotLine}} is confirmed. Show your QR pass {{ref}} at reception.', false),
  ('BOOKING_CONFIRMED', 'PARTNER', 'WHATSAPP', 'Booking confirmed', NULL, 'SGK: Booking confirmed. {{slotLine}} is confirmed. Show your QR pass {{ref}} at reception.', false),
  ('BOOKING_CONFIRMED', 'PARTNER', 'EMAIL', 'Booking confirmed', 'SGK · Booking confirmed', '{{slotLine}} is confirmed. Show your QR pass {{ref}} at reception.

Open in SGK: {{link}}

— Shri Gurukeshav Projects', false),
  ('BOOKING_RESCHEDULED', 'PARTNER', 'IN_APP', 'Rescheduled', NULL, 'Your meeting moved to {{slotLine}}. Status: Confirmed. Show your QR pass {{ref}} at reception.', true),
  ('BOOKING_RESCHEDULED', 'PARTNER', 'SMS', 'Rescheduled', NULL, 'SGK: Rescheduled. Your meeting moved to {{slotLine}}. Status: Confirmed. Show your QR pass {{ref}} at reception.', false),
  ('BOOKING_RESCHEDULED', 'PARTNER', 'WHATSAPP', 'Rescheduled', NULL, 'SGK: Rescheduled. Your meeting moved to {{slotLine}}. Status: Confirmed. Show your QR pass {{ref}} at reception.', false),
  ('BOOKING_RESCHEDULED', 'PARTNER', 'EMAIL', 'Rescheduled', 'SGK · Rescheduled', 'Your meeting moved to {{slotLine}}. Status: Confirmed. Show your QR pass {{ref}} at reception.

Open in SGK: {{link}}

— Shri Gurukeshav Projects', false),
  ('BOOKING_CANCELLED', 'PARTNER', 'IN_APP', 'Booking cancelled', NULL, '{{slotLine}} was cancelled. The slot has been released.', true),
  ('BOOKING_CANCELLED', 'PARTNER', 'SMS', 'Booking cancelled', NULL, 'SGK: Booking cancelled. {{slotLine}} was cancelled. The slot has been released.', false),
  ('BOOKING_CANCELLED', 'PARTNER', 'WHATSAPP', 'Booking cancelled', NULL, 'SGK: Booking cancelled. {{slotLine}} was cancelled. The slot has been released.', false),
  ('BOOKING_CANCELLED', 'PARTNER', 'EMAIL', 'Booking cancelled', 'SGK · Booking cancelled', '{{slotLine}} was cancelled. The slot has been released.

Open in SGK: {{link}}

— Shri Gurukeshav Projects', false),
  ('BOOKING_CANCELLED_BY_SGK', 'PARTNER', 'IN_APP', 'Booking cancelled by SGK', NULL, '{{slotLine}} was cancelled: {{reason}}. The slot has been released.', true),
  ('BOOKING_CANCELLED_BY_SGK', 'PARTNER', 'SMS', 'Booking cancelled by SGK', NULL, 'SGK: Booking cancelled by SGK. {{slotLine}} was cancelled: {{reason}}. The slot has been released.', false),
  ('BOOKING_CANCELLED_BY_SGK', 'PARTNER', 'WHATSAPP', 'Booking cancelled by SGK', NULL, 'SGK: Booking cancelled by SGK. {{slotLine}} was cancelled: {{reason}}. The slot has been released.', false),
  ('BOOKING_CANCELLED_BY_SGK', 'PARTNER', 'EMAIL', 'Booking cancelled by SGK', 'SGK · Booking cancelled by SGK', '{{slotLine}} was cancelled: {{reason}}. The slot has been released.

Open in SGK: {{link}}

— Shri Gurukeshav Projects', false),
  ('BOOKING_UPDATED_BY_SGK', 'PARTNER', 'IN_APP', 'Booking updated by SGK', NULL, 'SGK updated the details of your booking {{slotLine}}.', true),
  ('BOOKING_UPDATED_BY_SGK', 'PARTNER', 'SMS', 'Booking updated by SGK', NULL, 'SGK: Booking updated by SGK. SGK updated the details of your booking {{slotLine}}.', false),
  ('BOOKING_UPDATED_BY_SGK', 'PARTNER', 'WHATSAPP', 'Booking updated by SGK', NULL, 'SGK: Booking updated by SGK. SGK updated the details of your booking {{slotLine}}.', false),
  ('BOOKING_UPDATED_BY_SGK', 'PARTNER', 'EMAIL', 'Booking updated by SGK', 'SGK · Booking updated by SGK', 'SGK updated the details of your booking {{slotLine}}.

Open in SGK: {{link}}

— Shri Gurukeshav Projects', false),
  ('BOOKING_MOVED_BY_SGK', 'PARTNER', 'IN_APP', 'Booking moved by SGK', NULL, 'Your booking moved to {{slotLine}}. Status: {{statusLabel}}.', true),
  ('BOOKING_MOVED_BY_SGK', 'PARTNER', 'SMS', 'Booking moved by SGK', NULL, 'SGK: Booking moved by SGK. Your booking moved to {{slotLine}}. Status: {{statusLabel}}.', false),
  ('BOOKING_MOVED_BY_SGK', 'PARTNER', 'WHATSAPP', 'Booking moved by SGK', NULL, 'SGK: Booking moved by SGK. Your booking moved to {{slotLine}}. Status: {{statusLabel}}.', false),
  ('BOOKING_MOVED_BY_SGK', 'PARTNER', 'EMAIL', 'Booking moved by SGK', 'SGK · Booking moved by SGK', 'Your booking moved to {{slotLine}}. Status: {{statusLabel}}.

Open in SGK: {{link}}

— Shri Gurukeshav Projects', false),
  ('MEETING_REMINDER', 'PARTNER', 'IN_APP', 'Meeting reminder', NULL, 'Your meeting is tomorrow: {{slotLine}}. Show your QR pass {{ref}} at reception.', true),
  ('MEETING_REMINDER', 'PARTNER', 'SMS', 'Meeting reminder', NULL, 'SGK: Meeting reminder. Your meeting is tomorrow: {{slotLine}}. Show your QR pass {{ref}} at reception.', false),
  ('MEETING_REMINDER', 'PARTNER', 'WHATSAPP', 'Meeting reminder', NULL, 'SGK: Meeting reminder. Your meeting is tomorrow: {{slotLine}}. Show your QR pass {{ref}} at reception.', false),
  ('MEETING_REMINDER', 'PARTNER', 'EMAIL', 'Meeting reminder', 'SGK · Meeting reminder', 'Your meeting is tomorrow: {{slotLine}}. Show your QR pass {{ref}} at reception.

Open in SGK: {{link}}

— Shri Gurukeshav Projects', false),
  ('GP_REGISTRATION_SUBMITTED', 'ADMIN', 'IN_APP', 'New registration', NULL, '{{partnerName}} registered as a Growth Partner. KYC is waiting for review.', true),
  ('GP_REGISTRATION_SUBMITTED', 'ADMIN', 'EMAIL', 'New registration', 'SGK · New registration', '{{partnerName}} registered as a Growth Partner. KYC is waiting for review.

Open in SGK: {{link}}

— Shri Gurukeshav Projects', false),
  ('GP_REGISTRATION_RESUBMITTED', 'ADMIN', 'IN_APP', 'Registration resubmitted', NULL, '{{partnerName}} corrected their details and resubmitted for activation.', true),
  ('GP_REGISTRATION_RESUBMITTED', 'ADMIN', 'EMAIL', 'Registration resubmitted', 'SGK · Registration resubmitted', '{{partnerName}} corrected their details and resubmitted for activation.

Open in SGK: {{link}}

— Shri Gurukeshav Projects', false),
  ('BOOKING_SUBMITTED', 'ADMIN', 'IN_APP', 'New booking request', NULL, '{{partnerName}} requested {{slotLine}} · {{decisionMaker}}.', true),
  ('BOOKING_SUBMITTED', 'ADMIN', 'EMAIL', 'New booking request', 'SGK · New booking request', '{{partnerName}} requested {{slotLine}} · {{decisionMaker}}.

Open in SGK: {{link}}

— Shri Gurukeshav Projects', false),
  ('RESCHEDULE_REQUESTED', 'ADMIN', 'IN_APP', 'New booking request · reschedule', NULL, '{{partnerName}} asked to move {{originalRef}} to {{slotLine}} · {{decisionMaker}}.', true),
  ('RESCHEDULE_REQUESTED', 'ADMIN', 'EMAIL', 'New booking request · reschedule', 'SGK · New booking request · reschedule', '{{partnerName}} asked to move {{originalRef}} to {{slotLine}} · {{decisionMaker}}.

Open in SGK: {{link}}

— Shri Gurukeshav Projects', false),
  ('LEADERSHIP_APPROVED', 'ADMIN', 'IN_APP', 'Approved by the {{leaderTitle}}', NULL, '{{slotLine}} for {{partnerName}} is approved. Ready for your 8-point confirmation.', true),
  ('LEADERSHIP_APPROVED', 'ADMIN', 'EMAIL', 'Approved by the {{leaderTitle}}', 'SGK · Approved by the {{leaderTitle}}', '{{slotLine}} for {{partnerName}} is approved. Ready for your 8-point confirmation.

Open in SGK: {{link}}

— Shri Gurukeshav Projects', false),
  ('LEADERSHIP_REJECTED', 'ADMIN', 'IN_APP', 'Rejected by the {{leaderTitle}}', NULL, '{{slotLine}} for {{partnerName}} was not approved. Reason: {{reason}}.', true),
  ('LEADERSHIP_REJECTED', 'ADMIN', 'EMAIL', 'Rejected by the {{leaderTitle}}', 'SGK · Rejected by the {{leaderTitle}}', '{{slotLine}} for {{partnerName}} was not approved. Reason: {{reason}}.

Open in SGK: {{link}}

— Shri Gurukeshav Projects', false),
  ('ALTERNATIVE_SLOT_SUGGESTED', 'ADMIN', 'IN_APP', 'Alternative time suggested', NULL, 'The {{leaderTitle}} suggested {{altLine}} to {{partnerName}}.', true),
  ('ALTERNATIVE_SLOT_SUGGESTED', 'ADMIN', 'EMAIL', 'Alternative time suggested', 'SGK · Alternative time suggested', 'The {{leaderTitle}} suggested {{altLine}} to {{partnerName}}.

Open in SGK: {{link}}

— Shri Gurukeshav Projects', false),
  ('ALTERNATIVE_SLOT_ACCEPTED', 'ADMIN', 'IN_APP', 'New slot accepted', NULL, '{{partnerName}} accepted {{slotLine}} suggested by the {{leaderTitle}}.', true),
  ('ALTERNATIVE_SLOT_ACCEPTED', 'ADMIN', 'EMAIL', 'New slot accepted', 'SGK · New slot accepted', '{{partnerName}} accepted {{slotLine}} suggested by the {{leaderTitle}}.

Open in SGK: {{link}}

— Shri Gurukeshav Projects', false),
  ('ALTERNATIVE_SLOT_DECLINED', 'ADMIN', 'IN_APP', 'Suggested slot declined', NULL, '{{partnerName}} declined {{altLine}}. Both slots have been released.', true),
  ('ALTERNATIVE_SLOT_DECLINED', 'ADMIN', 'EMAIL', 'Suggested slot declined', 'SGK · Suggested slot declined', '{{partnerName}} declined {{altLine}}. Both slots have been released.

Open in SGK: {{link}}

— Shri Gurukeshav Projects', false),
  ('BOOKING_EXPIRED', 'ADMIN', 'IN_APP', 'Request expired', NULL, '{{slotLine}} for {{partnerName}} was not confirmed in time. The slot has been released.', true),
  ('BOOKING_EXPIRED', 'ADMIN', 'EMAIL', 'Request expired', 'SGK · Request expired', '{{slotLine}} for {{partnerName}} was not confirmed in time. The slot has been released.

Open in SGK: {{link}}

— Shri Gurukeshav Projects', false),
  ('BOOKING_CANCELLED', 'ADMIN', 'IN_APP', 'Booking cancelled by the partner', NULL, '{{partnerName}} cancelled {{slotLine}}. The slot has been released.', true),
  ('BOOKING_CANCELLED', 'ADMIN', 'EMAIL', 'Booking cancelled by the partner', 'SGK · Booking cancelled by the partner', '{{partnerName}} cancelled {{slotLine}}. The slot has been released.

Open in SGK: {{link}}

— Shri Gurukeshav Projects', false),
  ('BOOKING_SENT_TO_LEADER', 'LEADER', 'IN_APP', 'Meeting request for you', NULL, '{{partnerName}} requested {{slotLine}}. Waiting for your decision.', true),
  ('BOOKING_SENT_TO_LEADER', 'LEADER', 'EMAIL', 'Meeting request for you', 'SGK · Meeting request for you', '{{partnerName}} requested {{slotLine}}. Waiting for your decision.

Open in SGK: {{link}}

— Shri Gurukeshav Projects', false),
  ('BOOKING_SENT_BACK_TO_LEADER', 'LEADER', 'IN_APP', 'Meeting request for you', NULL, 'Back for your approval: {{slotLine}}, moved by SGK admin.', true),
  ('BOOKING_SENT_BACK_TO_LEADER', 'LEADER', 'EMAIL', 'Meeting request for you', 'SGK · Meeting request for you', 'Back for your approval: {{slotLine}}, moved by SGK admin.

Open in SGK: {{link}}

— Shri Gurukeshav Projects', false),
  ('ALTERNATIVE_SLOT_ACCEPTED', 'LEADER', 'IN_APP', 'Partner accepted your suggested slot', NULL, '{{partnerName}} accepted {{slotLine}}. SGK admin will confirm it.', true),
  ('ALTERNATIVE_SLOT_ACCEPTED', 'LEADER', 'EMAIL', 'Partner accepted your suggested slot', 'SGK · Partner accepted your suggested slot', '{{partnerName}} accepted {{slotLine}}. SGK admin will confirm it.

Open in SGK: {{link}}

— Shri Gurukeshav Projects', false),
  ('ALTERNATIVE_SLOT_DECLINED', 'LEADER', 'IN_APP', 'Partner declined your suggested slot', NULL, '{{partnerName}} declined {{altLine}}. Both slots have been released.', true),
  ('ALTERNATIVE_SLOT_DECLINED', 'LEADER', 'EMAIL', 'Partner declined your suggested slot', 'SGK · Partner declined your suggested slot', '{{partnerName}} declined {{altLine}}. Both slots have been released.

Open in SGK: {{link}}

— Shri Gurukeshav Projects', false);
