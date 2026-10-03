export interface StaffContext {
  actorType: 'STAFF';
  sessionId: string;
  staffId: string;
  role: string;
  permissions: string[];
}

export interface PartnerContext {
  actorType: 'GROWTH_PARTNER';
  sessionId: string;
  partnerId: string;
}

export type AuthContext = StaffContext | PartnerContext;

export interface RequestMeta {
  ip: string | null;
  userAgent: string | null;
  requestId: string | null;
}
