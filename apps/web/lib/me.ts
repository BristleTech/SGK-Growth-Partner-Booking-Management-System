export interface PartnerMe {
  id: string;
  gpId: string | null;
  fullName: string;
  mobile: string;
  email: string;
  emailVerified?: boolean; // Phase 13: verified addresses are locked at resubmission
  age: number;
  gender: string;
  categoryId: number;
  categoryLabel: string;
  categoryOther: string | null;
  company: string | null;
  designation: string | null;
  location: string | null;
  status: 'PENDING_ACTIVATION' | 'ACTIVE' | 'REJECTED' | 'DEACTIVATED';
  kycStatus: string;
  kycDocumentCount: number;
  kycDocuments: Array<{ documentType: string; status: string }>;
  registeredAt: string;
  activatedAt: string | null;
  rejectionReason: string | null;
  canResubmit: boolean;
  profileImageUrl: string | null;
}
