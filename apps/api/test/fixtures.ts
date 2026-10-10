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
  kyc?: Partial<Record<'AADHAAR' | 'PAN' | 'DRIVING_LICENCE' | 'VOTER_ID', { buf: Buffer; name: string }>>;
  profile?: { buf: Buffer; name: string } | null;
  consent?: boolean;
  code?: string; // override the OTP
}

export const DEFAULT_KYC = { AADHAAR: { buf: PDF, name: 'aadhaar.pdf' }, PAN: { buf: JPEG, name: 'pan.jpg' } };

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
    age: '42',
    gender: 'MALE',
    categoryId: '1',
    ...(o.consent === false ? {} : { consent: 'true' }),
    ...o.fields,
  };
  let req = request(app.getHttpServer()).post('/api/v1/growth-partners/register');
  for (const [k, v] of Object.entries(fields)) req = req.field(k, v);
  const profile = o.profile === undefined ? { buf: PNG, name: 'me.png' } : o.profile;
  if (profile) req = req.attach('profileImage', profile.buf, { filename: profile.name });
  for (const [t, f] of Object.entries(o.kyc ?? DEFAULT_KYC)) if (f) req = req.attach(`kyc_${t}`, f.buf, { filename: f.name });
  const res = await req;
  const jar: Jar = res.status === 201 ? absorb({}, res) : {};
  return { res, jar, mobile };
}
