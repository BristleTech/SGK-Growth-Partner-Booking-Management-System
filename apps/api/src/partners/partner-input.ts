import { PartnerSettings } from '../settings/settings.service';

export const GENDERS = ['MALE', 'FEMALE', 'OTHER', 'PREFER_NOT_TO_SAY'] as const;
export const KYC_TYPES = ['AADHAAR', 'PAN', 'DRIVING_LICENCE', 'VOTER_ID'] as const;
export type KycType = (typeof KYC_TYPES)[number];
export const OTHERS_CATEGORY_ID = 29;
const EMAIL_RE = /^\S+@\S+\.\S+$/; // same rule as V0.5

export interface PartnerFields {
  fullName: string;
  email: string;
  age: number;
  gender: string;
  categoryId: number;
  categoryOther: string | null;
}

/** Registration fields: all required (PRD §05). Messages follow the V0.5 wording. */
export function validatePartnerFields(
  body: Record<string, unknown>,
  s: PartnerSettings,
  validCategoryIds: Set<number>,
): { fields: PartnerFields; errors: Record<string, string> } {
  const str = (k: string) => (typeof body[k] === 'string' ? (body[k] as string).trim() : '');
  const errors: Record<string, string> = {};
  const fullName = str('fullName');
  const email = str('email');
  const ageRaw = str('age');
  const gender = str('gender');
  const categoryId = Number(str('categoryId'));
  const other = str('categoryOther');
  if (fullName.length < 2 || fullName.length > 120) errors.fullName = 'Enter your full name';
  if (!EMAIL_RE.test(email) || email.length > 254) errors.email = 'Enter a valid email address';
  const age = Number(ageRaw);
  if (!/^\d{1,3}$/.test(ageRaw) || age < s.minAge || age > s.maxAge) errors.age = `Enter your age (${s.minAge}–${s.maxAge})`;
  if (!GENDERS.includes(gender as never)) errors.gender = 'Select your gender';
  if (!Number.isInteger(categoryId) || !validCategoryIds.has(categoryId)) errors.category = 'Select your category';
  if (categoryId === OTHERS_CATEGORY_ID && (other.length < 2 || other.length > 120)) errors.categoryOther = 'Please specify your category';
  return {
    fields: { fullName, email, age, gender, categoryId, categoryOther: categoryId === OTHERS_CATEGORY_ID ? other : null },
    errors,
  };
}

export function consentGiven(body: Record<string, unknown>): boolean {
  return body.consent === true || body.consent === 'true';
}
