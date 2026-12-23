/**
 * Production runs the API as a least-privilege database login (member of sgk_app_role). The other suites run as the
 * test superuser, so this file reruns the IRM Phase 1 money suite (accounts, payouts, reversal, holds) as that role.
 * Regression (2026-12-23): reversing a payout locked irm.payouts FOR UPDATE, which needs UPDATE rights the role does
 * not have ("permission denied for table payouts"); it now locks the holding instead.
 */
process.env.TEST_APP_DB_ROLE = 'sgk_app_role';
// eslint-disable-next-line @typescript-eslint/no-require-imports
require('./irm.spec');
