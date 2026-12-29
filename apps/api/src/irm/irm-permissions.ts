/** IRM (Layer 3) staff permissions, migration 0064. */
export const IRM_PERMISSION = {
  view: 'irm.view',
  projectSetup: 'irm.project.setup',
  updatePost: 'irm.update.post',
  updatePublish: 'irm.update.publish',
  datesChange: 'irm.dates.change',
  paymentRecord: 'irm.payment.record',
  payoutRecord: 'irm.payout.record',
  bankVerify: 'irm.bank.verify',
  investorManage: 'irm.investor.manage',
  settings: 'irm.settings',
} as const;

/** Actions Admin can tick for one IRM staff member (Internal team, Legal, Accounts) on the Staff page. */
export const IRM_GRANTABLE = [
  IRM_PERMISSION.view, IRM_PERMISSION.updatePost, IRM_PERMISSION.paymentRecord, IRM_PERMISSION.payoutRecord, IRM_PERMISSION.bankVerify,
] as const;
