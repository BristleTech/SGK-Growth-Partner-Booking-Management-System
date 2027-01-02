export interface StaffContext {
  actorType: 'STAFF';
  sessionId: string;
  staffId: string;
  role: string;
  /** "Sub Admin access" ticked on an MD, CEO or BDM account (its permissions are already in `permissions`). */
  subAdminAccess?: boolean;
  permissions: string[];
}

export interface PartnerContext {
  actorType: 'GROWTH_PARTNER';
  sessionId: string;
  partnerId: string;
  /** The demo account for app store reviewers (0074): may look around, changes nothing, sees no real project. */
  demo?: boolean;
}

/** An investor (IRM, Layer 3): signs in with mobile + a code to their verified email; one account per PAN. */
export interface InvestorContext {
  actorType: 'INVESTOR';
  sessionId: string;
  investorId: string;
}

export type AuthContext = StaffContext | PartnerContext | InvestorContext;
export type SessionSubject = 'STAFF' | 'GROWTH_PARTNER' | 'INVESTOR';

export interface RequestMeta {
  ip: string | null;
  userAgent: string | null;
  requestId: string | null;
}
