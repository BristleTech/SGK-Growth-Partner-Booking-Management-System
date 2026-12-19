/**
 * The signed-in person, kept in memory for this browser tab only (never in storage), so moving between screens
 * shows the menu at once instead of a blank page while /auth/me loads again. The shells still check with the server
 * on every screen and replace it; logging in or out clears it.
 */
let staff: unknown = null;
let partner: unknown = null;
export const meCache = {
  staff: <T>() => staff as T | null,
  partner: <T>() => partner as T | null,
  setStaff: (v: unknown) => { staff = v; },
  setPartner: (v: unknown) => { partner = v; },
  clear: () => { staff = null; partner = null; },
};
