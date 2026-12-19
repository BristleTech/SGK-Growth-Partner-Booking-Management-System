/**
 * GP PRM permissions (migration 0051): one permission per PRM action. Admin gives each PRM staff member (role
 * Internal team, Legal or Accounts) only the actions they are fit for. Final approval and the go-ahead
 * (prm.final_approve) and PRM settings come only with the Admin / Sub Admin role; MD, CEO and BDM see PRM read-only.
 */
export const PRM_ROLES = ['INTERNAL', 'LEGAL', 'ACCOUNTS'] as const;

export const PRM_PERMISSION = {
  view: 'prm.view',
  reviewInternal: 'prm.review.internal',
  kycVerify: 'prm.kyc.verify',
  legalChecklist: 'prm.legal.checklist',
  finalApprove: 'prm.final_approve',
  appointmentBook: 'prm.appointment.book',
  recordPayments: 'prm.record.payments',
  recordRegistration: 'prm.record.registration',
  close: 'prm.close',
  commissionPayout: 'prm.commission.payout',
  projectsPublish: 'prm.projects.publish',
  scheduleManage: 'prm.schedule.manage',
  reports: 'prm.reports',
  settings: 'prm.settings',
  coordinate: 'prm.coordinate',
} as const;

/** Actions Admin can tick for one PRM staff member (identity.permissions.grantable_to_staff). */
export const PRM_GRANTABLE = [
  PRM_PERMISSION.reviewInternal, PRM_PERMISSION.kycVerify, PRM_PERMISSION.legalChecklist, PRM_PERMISSION.appointmentBook,
  PRM_PERMISSION.recordPayments, PRM_PERMISSION.recordRegistration, PRM_PERMISSION.close, PRM_PERMISSION.commissionPayout,
  PRM_PERMISSION.projectsPublish, PRM_PERMISSION.scheduleManage, PRM_PERMISSION.reports,
] as const;

/** Ticked in advance on the Staff page when Admin picks a PRM role; Admin can change them before saving. */
export const PRM_SUGGESTED: Record<(typeof PRM_ROLES)[number], string[]> = {
  INTERNAL: [PRM_PERMISSION.reviewInternal, PRM_PERMISSION.kycVerify, PRM_PERMISSION.appointmentBook],
  LEGAL: [PRM_PERMISSION.legalChecklist],
  ACCOUNTS: [
    PRM_PERMISSION.recordPayments, PRM_PERMISSION.recordRegistration, PRM_PERMISSION.close, PRM_PERMISSION.commissionPayout,
    PRM_PERMISSION.scheduleManage, PRM_PERMISSION.reports,
  ],
};

export const isPrmRole = (role: string): boolean => (PRM_ROLES as readonly string[]).includes(role);
