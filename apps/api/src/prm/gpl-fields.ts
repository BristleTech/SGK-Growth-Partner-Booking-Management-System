import { isDeliverableEmail } from '../auth/otp-delivery';
import { normaliseIndianMobile } from '../common/mobile';

const cleanEmail = (v: unknown): string | null => {
  const e = typeof v === 'string' ? v.trim().toLowerCase() : '';
  return isDeliverableEmail(e) ? e : null;
};

/**
 * The GPL form's fields (PRM screen designs, partner "Add land deal": Land · Documents · Owner · Site visit · Review).
 * A draft may be saved with any subset; submission needs every required field (REQUIRED_FIELDS) and files (REQUIRED_FILES).
 */
export const SIZE_UNITS = ['ACRES', 'GUNTAS', 'CENTS', 'SQ_FT', 'SQ_YD', 'HECTARES'] as const;
export const GENDERS = ['MALE', 'FEMALE', 'OTHER'] as const;
const MAX_AMOUNT = 999_999_999_999; // numeric(14, 2)

export interface GplPatch {
  title?: string;
  projectStage?: string | null;
  sizeValue?: number | null;
  sizeUnit?: string | null;
  askingPrice?: number | null;
  govtValue?: number | null;
  dealKind?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  address?: string | null;
  surveyDetails?: string | null;
  ownerName?: string | null;
  ownerMobile?: string | null; // stored as +91…
  ownerEmail?: string | null; // the landowner accepts the price by an email code
  ownerGender?: string | null;
  ownerPanNumber?: string | null;
  ownerConsent?: boolean;
}

/** DB column for each field (prm.gpl_details; title lives on prm.deals). */
export const COLUMN: Record<Exclude<keyof GplPatch, 'title'>, string> = {
  projectStage: 'project_stage', sizeValue: 'size_value', sizeUnit: 'size_unit', askingPrice: 'asking_price', govtValue: 'govt_value',
  dealKind: 'deal_kind', latitude: 'latitude', longitude: 'longitude', address: 'address', surveyDetails: 'survey_details',
  ownerName: 'owner_name', ownerMobile: 'owner_mobile_e164', ownerEmail: 'owner_email', ownerGender: 'owner_gender', ownerPanNumber: 'owner_pan_number',
  ownerConsent: 'owner_consent',
};

export const REQUIRED_FIELDS: Array<[keyof GplPatch, string]> = [
  ['title', 'Enter the land or project name'],
  ['sizeValue', 'Enter the land size'],
  ['sizeUnit', 'Choose the unit'],
  ['askingPrice', 'Enter the asking price'],
  ['latitude', 'Drop the map pin on the land'],
  ['address', 'Enter the address'],
  ['surveyDetails', 'Enter the survey / khata details'],
  ['ownerName', "Enter the owner's name"],
  ['ownerMobile', "Enter the owner's mobile number"],
  ['ownerEmail', "Enter the owner's email"],
  ['ownerGender', "Choose the owner's gender"],
  ['ownerPanNumber', "Enter the owner's PAN"],
];

/** Files the partner must add before submitting (one each, land documents 1–10). */
export const REQUIRED_FILES: Array<[string, string]> = [
  ['LAND_DOCUMENT', 'Add at least one land document'],
  ['OWNER_PHOTO', "Add the owner's photo"],
  ['OWNER_AADHAAR', "Add the owner's Aadhaar"],
  ['OWNER_PAN', "Add the owner's PAN card"],
  ['SITE_PHOTO', 'Take the site photo'],
  ['SELFIE', 'Take a selfie at the site'],
];
/** The boxes on the land documents step. */
export const LAND_DOC_TYPES = ['RTC', 'SALE_DEED', 'EC', 'SKETCH', 'OTHER'] as const;
export const PARTNER_UPLOAD_KINDS = ['LAND_DOCUMENT', 'OWNER_PHOTO', 'OWNER_AADHAAR', 'OWNER_PAN', 'SITE_PHOTO', 'SELFIE'] as const;
/** Kinds with one current file: a new upload replaces the old one. */
export const SINGLE_KINDS = ['OWNER_PHOTO', 'OWNER_AADHAAR', 'OWNER_PAN', 'SITE_PHOTO', 'SELFIE'];

function text(v: unknown, max: number): string | null | undefined {
  if (v === null || v === '') return null;
  if (typeof v !== 'string') return undefined;
  const t = v.trim().replace(/\s+/g, ' ');
  return t === '' ? null : t.length <= max ? t : undefined;
}

function amount(v: unknown, max = MAX_AMOUNT): number | null | undefined {
  if (v === null || v === '') return null;
  const n = typeof v === 'string' ? Number(v.replace(/,/g, '')) : v;
  if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0 || n > max) return undefined;
  return Math.round(n * 100) / 100;
}

function coord(v: unknown, limit: number): number | null | undefined {
  if (v === null || v === '') return null;
  const n = typeof v === 'string' ? Number(v) : v;
  if (typeof n !== 'number' || !Number.isFinite(n) || Math.abs(n) > limit) return undefined;
  return Math.round(n * 1e6) / 1e6;
}

/** Reads the fields that are present in body. Returns the patch and a field → message map of what is invalid. */
export function parseGplPatch(body: Record<string, unknown>): { patch: GplPatch; errors: Record<string, string> } {
  const patch: GplPatch = {};
  const errors: Record<string, string> = {};
  const has = (k: string) => Object.prototype.hasOwnProperty.call(body, k);
  const setText = (k: keyof GplPatch, max: number, msg: string) => {
    if (!has(k)) return;
    const v = text(body[k], max);
    if (v === undefined) errors[k] = msg;
    else (patch as Record<string, unknown>)[k] = v;
  };

  if (has('title')) {
    const v = text(body.title, 160);
    if (!v) errors.title = 'Enter the land or project name (up to 160 characters)';
    else patch.title = v;
  }
  setText('projectStage', 80, 'Up to 80 characters');
  setText('dealKind', 80, 'Up to 80 characters');
  setText('address', 400, 'Up to 400 characters');
  setText('surveyDetails', 400, 'Up to 400 characters');
  setText('ownerName', 120, 'Up to 120 characters');

  if (has('sizeValue')) {
    const v = amount(body.sizeValue, 9_999_999_999);
    if (v === undefined) errors.sizeValue = 'Enter a size above 0';
    else patch.sizeValue = v;
  }
  if (has('sizeUnit')) {
    const v = body.sizeUnit === null || body.sizeUnit === '' ? null : body.sizeUnit;
    if (v !== null && !(SIZE_UNITS as readonly unknown[]).includes(v)) errors.sizeUnit = 'Choose a unit';
    else patch.sizeUnit = v as string | null;
  }
  for (const k of ['askingPrice', 'govtValue'] as const) {
    if (!has(k)) continue;
    const v = amount(body[k]);
    if (v === undefined) errors[k] = 'Enter an amount in rupees, above 0';
    else patch[k] = v;
  }
  if (has('latitude') || has('longitude')) {
    const lat = coord(body.latitude, 90);
    const lng = coord(body.longitude, 180);
    if (lat === undefined || lng === undefined || (lat === null) !== (lng === null)) errors.latitude = 'The map pin is not valid';
    else Object.assign(patch, { latitude: lat, longitude: lng });
  }
  if (has('ownerMobile')) {
    if (body.ownerMobile === null || body.ownerMobile === '') patch.ownerMobile = null;
    else {
      const m = normaliseIndianMobile(body.ownerMobile);
      if (!m) errors.ownerMobile = 'Enter a valid 10-digit Indian mobile number';
      else patch.ownerMobile = m;
    }
  }
  if (has('ownerEmail')) {
    if (body.ownerEmail === null || body.ownerEmail === '') patch.ownerEmail = null;
    else {
      const e = cleanEmail(body.ownerEmail);
      if (!e) errors.ownerEmail = 'Enter a valid email address';
      else patch.ownerEmail = e;
    }
  }
  if (has('ownerGender')) {
    const v = body.ownerGender === null || body.ownerGender === '' ? null : body.ownerGender;
    if (v !== null && !(GENDERS as readonly unknown[]).includes(v)) errors.ownerGender = 'Choose one';
    else patch.ownerGender = v as string | null;
  }
  if (has('ownerPanNumber')) {
    if (body.ownerPanNumber === null || body.ownerPanNumber === '') patch.ownerPanNumber = null;
    else {
      const v = typeof body.ownerPanNumber === 'string' ? body.ownerPanNumber.trim().toUpperCase() : '';
      if (!/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(v)) errors.ownerPanNumber = 'Enter a valid PAN, like ABCDE1234F';
      else patch.ownerPanNumber = v;
    }
  }
  if (has('ownerConsent')) {
    if (typeof body.ownerConsent !== 'boolean') errors.ownerConsent = 'Must be true or false';
    else patch.ownerConsent = body.ownerConsent;
  }
  return { patch, errors };
}

/** Survey details compared without spaces, punctuation or case ("Sy. No. 45/2A" = "sy no 452a"). */
export const surveyKey = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]/g, '');

/** Metres between two points (haversine). */
export function distanceM(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const R = 6_371_000;
  const r = (d: number) => (d * Math.PI) / 180;
  const dLat = r(b.lat - a.lat);
  const dLng = r(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(dLng / 2) ** 2;
  return Math.round(2 * R * Math.asin(Math.sqrt(h)));
}

/** Two sent deals with the same survey details and pins this close are treated as the same land. */
export const SAME_LAND_RADIUS_M = 300;

/** The legal checklist (4 items). */
export const LEGAL_ITEMS = ['TITLE_CLEAR', 'NO_ENCUMBRANCE', 'LAND_USE', 'OWNER_IDENTITY'] as const;
export type LegalItem = (typeof LEGAL_ITEMS)[number];
