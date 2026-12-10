/** Plain-English labels shown beside the exact stored action codes (P11-16). The code stays authoritative and searchable. */
export const ACTION_LABEL: Record<string, string> = {
  BOOKING_SUBMITTED: 'Booking request submitted', BOOKING_CREATED_MANUAL: 'Manual booking created', BOOKING_ROUTED: 'Sent to the leader',
  LEADERSHIP_APPROVED: 'Approved by the leader', LEADERSHIP_REJECTED: 'Not approved by the leader', LEADERSHIP_SUGGESTED_SLOT: 'New time suggested',
  ALTERNATIVE_SLOT_ACCEPTED: 'Suggested time accepted', ALTERNATIVE_SLOT_DECLINED: 'Suggested time declined', BOOKING_CONFIRMED: 'Booking confirmed',
  BOOKING_REJECTED: 'Rejected by SGK admin', BOOKING_CANCELLED: 'Booking cancelled', BOOKING_EXPIRED: 'Booking expired', BOOKING_MODIFIED: 'Booking edited',
  BOOKING_SLOT_CHANGED: 'Cabin or slot changed', RESCHEDULE_REQUESTED: 'Reschedule requested', BOOKING_RESCHEDULED: 'Booking rescheduled',
  RESCHEDULE_ABANDONED: 'Reschedule not completed', BOOKING_CHECKED_IN: 'Booking checked in', BOOKING_NO_SHOW: 'Marked as no-show', MEETING_COMPLETED: 'Meeting completed',
  QR_PASS_ISSUED: 'QR pass issued', QR_PASS_REVOKED: 'QR pass revoked', QR_VERIFIED: 'QR pass verified', QR_VERIFY_FAILED: 'QR pass verification failed',
  PARTNER_REGISTERED: 'Growth Partner registered', PARTNER_RESUBMITTED: 'Registration resubmitted', PARTNER_ACTIVATED: 'Growth Partner activated',
  PARTNER_REJECTED: 'Registration rejected', KYC_DOCUMENT_VIEWED: 'KYC document viewed', CABIN_BLOCKED: 'Cabin slot blocked', CABIN_UNBLOCKED: 'Cabin slot unblocked',
  SETTINGS_CHANGED: 'Settings changed', HOLIDAY_ADDED: 'Holiday added', HOLIDAY_REMOVED: 'Holiday removed', LOGIN_SUCCEEDED: 'Signed in', LOGIN_FAILED: 'Sign-in failed',
  LOGOUT: 'Signed out', ACCOUNT_LOCKED: 'Account locked', RATE_LIMITED: 'Request limit reached', UPLOAD_MALWARE_BLOCKED: 'Upload blocked by malware scan', STAFF_CREATED: 'Staff account created', STAFF_UPDATED: 'Staff account changed',
  RECEPTION_SEARCH: 'Reception search', NOTIFICATION_DELIVERY_FAILED: 'Notification delivery failed', AUDIT_LOG_SEARCHED: 'Audit log searched', AUDIT_RECORD_VIEWED: 'Audit record opened', REPORT_EXPORTED: 'Reports exported',
};
export const actionText = (code: string) => (ACTION_LABEL[code] ? `${code} — ${ACTION_LABEL[code]}` : code);
