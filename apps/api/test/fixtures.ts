import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { OtpDeliveryService } from '../src/auth/otp-delivery';
import { absorb, Jar, uniqueMobile } from './helpers';

export const PDF = Buffer.from('%PDF-1.4\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n');
export const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);
export const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 2)]);
export const TEXT_AS_PDF = Buffer.from('this is not really a pdf');

export interface RegOptions {
  mobile?: string;
  email?: string;
  fields?: Record<string, string>;
  /** Files by type. Bank proof and signature default in unless given (null leaves one out). */
  kyc?: Partial<Record<'AADHAAR' | 'PAN' | 'DRIVING_LICENCE' | 'VOTER_ID' | 'BANK_PROOF' | 'SIGNATURE', { buf: Buffer; name: string } | null>>;
  profile?: { buf: Buffer; name: string } | null;
  consent?: boolean; // false: none of the four declarations is ticked
  code?: string; // override the OTP
}

export const DEFAULT_KYC = { AADHAAR: { buf: PDF, name: 'aadhaar.pdf' }, PAN: { buf: JPEG, name: 'pan.jpg' } };
const EXTRA_DOCS = { BANK_PROOF: { buf: PDF, name: 'cheque.pdf' }, SIGNATURE: { buf: PNG, name: 'signature.png' } };

/** Registration form V2 fields beyond name, email, gender and category (valid values). */
export function v2Fields(mobile: string): Record<string, string> {
  return {
    fatherName: 'Suresh Kumar', dateOfBirth: '1984-05-10', altMobile: '', address: '12, 4th Cross, Jayanagar', city: 'Bengaluru',
    district: 'Bengaluru Urban', state: 'Karnataka', pinCode: '560041', linkedin: '', website: '', qualification: 'B.Com',
    organisation: 'Kumar Associates', designation: 'Partner', industry: 'Real estate', experience: '15 years',
    panNumber: 'ABCDE1234F', aadhaarLast4: '1234', nomineeName: 'Lakshmi Kumar', nomineeRelation: 'Spouse',
    nomineeMobile: mobile.replace(/^9/, '8'), bankDeclaration: 'Yes', termsAccepted: 'Yes', ndaAccepted: 'Yes', declaration: 'Yes',
  };
}

/** Attaches the four files registration V2 needs to a supertest request. */
export function attachV2Docs<T extends { attach(field: string, buf: Buffer, name: string): T }>(r: T): T {
  return r.attach('kyc_AADHAAR', PDF, 'a.pdf').attach('kyc_PAN', JPEG, 'p.jpg').attach('kyc_BANK_PROOF', PDF, 'c.pdf').attach('kyc_SIGNATURE', PNG, 's.png');
}

/** Runs the real registration flow: request code → read it from the test outbox → submit the form. */
export async function register(app: INestApplication, o: RegOptions = {}) {
  const mobile = o.mobile ?? uniqueMobile();
  const email = o.email ?? `ravi.${mobile}@example.test`;
  // Phase 13: the registration code goes to (and is bound to) the email entered on the form
  const otp = await request(app.getHttpServer()).post('/api/v1/growth-partners/register/request-otp').send({ mobile, email });
  const code = o.code ?? app.get(OtpDeliveryService).testOutbox.get(`+91${mobile}`) ?? '000000';
  const fields: Record<string, string> = {
    challengeId: otp.body.challengeId,
    code,
    fullName: 'Ravi Kumar',
    email,
    gender: 'MALE',
    categoryId: '1',
    ...v2Fields(mobile),
    ...o.fields,
  };
  if (o.consent === false) for (const k of ['bankDeclaration', 'termsAccepted', 'ndaAccepted', 'declaration']) delete fields[k];
  let req = request(app.getHttpServer()).post('/api/v1/growth-partners/register');
  for (const [k, v] of Object.entries(fields)) req = req.field(k, v);
  const profile = o.profile === undefined ? { buf: PNG, name: 'me.png' } : o.profile;
  if (profile) req = req.attach('profileImage', profile.buf, { filename: profile.name });
  for (const [t, f] of Object.entries({ ...EXTRA_DOCS, ...(o.kyc ?? DEFAULT_KYC) })) if (f) req = req.attach(`kyc_${t}`, f.buf, { filename: f.name });
  const res = await req;
  const jar: Jar = res.status === 201 ? absorb({}, res) : {};
  return { res, jar, mobile };
}
