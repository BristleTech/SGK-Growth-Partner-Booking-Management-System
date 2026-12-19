import { PartnerSettings } from '../settings/settings.service';

export const GENDERS = ['MALE', 'FEMALE', 'OTHER', 'PREFER_NOT_TO_SAY'] as const;
export const KYC_TYPES = ['AADHAAR', 'PAN', 'DRIVING_LICENCE', 'VOTER_ID'] as const;
/** Every kind of document kept in partner.kyc_documents: identity documents (KYC_TYPES) plus, from registration V2, bank proof and signature. */
export type KycType = (typeof KYC_TYPES)[number] | 'BANK_PROOF' | 'SIGNATURE';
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

export const NOMINEE_RELATIONS = ['Spouse', 'Father', 'Mother', 'Son', 'Daughter', 'Brother', 'Sister', 'Other'] as const;
/** Registration V2 file fields: all four are required. */
export const REGISTRATION_DOC_TYPES = ['PAN', 'AADHAAR', 'BANK_PROOF', 'SIGNATURE'] as const;
export type RegistrationDocType = (typeof REGISTRATION_DOC_TYPES)[number];
/** Only these count towards "at least N identity documents" (bank proof and signature are not identity documents). */
export const IDENTITY_DOC_SQL = `('AADHAAR', 'PAN', 'DRIVING_LICENCE', 'VOTER_ID')`;

export interface RegistrationDetails {
  fatherName: string;
  dateOfBirth: string; // YYYY-MM-DD
  altMobile: string | null; // +91…
  address: string;
  city: string;
  district: string;
  state: string;
  pinCode: string;
  linkedin: string | null;
  website: string | null;
  qualification: string;
  organisation: string;
  designation: string;
  industry: string;
  experience: string;
  reference: string | null;
  panNumber: string;
  aadhaarLast4: string;
  nomineeName: string;
  nomineeRelation: string;
  nomineeMobile: string; // +91…
}

/** Whole years between a YYYY-MM-DD birth date and today in India. */
export function ageOn(dateOfBirth: string, today = new Date()): number {
  const [y, m, d] = dateOfBirth.split('-').map(Number);
  const [ty, tm, td] = today.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }).split('-').map(Number);
  return ty - y - (tm < m || (tm === m && td < d) ? 1 : 0);
}

function validDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const dt = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(dt.getTime()) && dt.toISOString().slice(0, 10) === s;
}

/** Registration form V2 fields beyond the core partner fields. Messages are short and plain, as on the form. */
export function validateRegistrationDetails(
  body: Record<string, unknown>,
  s: PartnerSettings,
  normaliseMobile: (v: unknown) => string | null,
): { details: RegistrationDetails; age: number | null; errors: Record<string, string> } {
  const str = (k: string) => (typeof body[k] === 'string' ? (body[k] as string).trim() : '');
  const errors: Record<string, string> = {};
  const text = (k: string, max: number, min = 2) => {
    const v = str(k);
    if (v.length < min || v.length > max) errors[k] = v.length > max ? `Use at most ${max} characters` : 'This field is required.';
    return v;
  };
  const optional = (k: string, max: number) => {
    const v = str(k);
    if (v.length > max) errors[k] = `Use at most ${max} characters`;
    return v || null;
  };
  const fatherName = text('fatherName', 120);
  const dateOfBirth = str('dateOfBirth');
  let age: number | null = null;
  if (!validDate(dateOfBirth)) errors.dateOfBirth = 'Enter your date of birth';
  else {
    age = ageOn(dateOfBirth);
    if (age < s.minAge || age > s.maxAge) errors.dateOfBirth = `You must be ${s.minAge}–${s.maxAge} years old`;
  }
  const altRaw = str('altMobile');
  const altMobile = altRaw ? normaliseMobile(altRaw) : null;
  if (altRaw && !altMobile) errors.altMobile = 'Enter a 10-digit mobile number';
  const address = text('address', 300, 5);
  const city = text('city', 80);
  const district = text('district', 80);
  const state = text('state', 80);
  const pinCode = str('pinCode');
  if (!/^[1-9]\d{5}$/.test(pinCode)) errors.pinCode = 'Enter a 6-digit PIN code';
  const linkedin = optional('linkedin', 300);
  const website = optional('website', 300);
  const qualification = text('qualification', 120);
  const organisation = text('organisation', 120);
  const designation = text('designation', 120);
  const industry = text('industry', 120);
  const experience = text('experience', 120, 1);
  const reference = optional('reference', 120);
  const panNumber = str('panNumber').toUpperCase();
  if (!/^[A-Z]{5}\d{4}[A-Z]$/.test(panNumber)) errors.panNumber = 'Enter a valid PAN, like ABCDE1234F';
  const aadhaarLast4 = str('aadhaarLast4');
  if (!/^\d{4}$/.test(aadhaarLast4)) errors.aadhaarLast4 = 'Enter the last 4 digits of your Aadhaar';
  const nomineeName = text('nomineeName', 120);
  const nomineeRelation = str('nomineeRelation');
  if (!NOMINEE_RELATIONS.includes(nomineeRelation as never)) errors.nomineeRelation = 'Select the nominee relation';
  const nomineeMobile = normaliseMobile(str('nomineeMobile'));
  if (!nomineeMobile) errors.nomineeMobile = 'Enter a 10-digit mobile number';
  return {
    details: {
      fatherName, dateOfBirth, altMobile, address, city, district, state, pinCode, linkedin, website, qualification,
      organisation, designation, industry, experience, reference, panNumber, aadhaarLast4, nomineeName, nomineeRelation, nomineeMobile: nomineeMobile ?? '',
    },
    age,
    errors,
  };
}

export function ticked(body: Record<string, unknown>, k: string): boolean {
  return body[k] === true || body[k] === 'true' || body[k] === 'Yes';
}
