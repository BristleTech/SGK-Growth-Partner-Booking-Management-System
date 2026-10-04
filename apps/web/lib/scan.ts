import { api, ApiCallError } from './api';
import { ScanOutcome } from '../components/ScanResult';

/** Calls POST /reception/qr/verify and maps the approved outcomes. The payload is sent in the body, never in a URL. */
export async function verifyPass(qrPayload: string): Promise<ScanOutcome> {
  try {
    const r = await api<{ booking: Extract<ScanOutcome, { kind: 'VALID' }>['booking']; verifiedAt: string }>('/reception/qr/verify', { method: 'POST', body: { qrPayload } });
    return { kind: 'VALID', booking: r.booking, verifiedAt: r.verifiedAt };
  } catch (e) {
    if (e instanceof ApiCallError) {
      const d = (e.details ?? {}) as Record<string, string>; // QR_EXPIRED: referenceId, meetingDate, validUntil only
      if (e.code === 'QR_EXPIRED') return { kind: 'QR_EXPIRED', referenceId: d.referenceId, meetingDate: d.meetingDate, validUntil: d.validUntil };
      if (e.code === 'QR_NOT_ISSUED') return { kind: 'QR_NOT_ISSUED', referenceId: d.referenceId, status: d.status };
      if (e.code === 'QR_INVALID') return { kind: 'QR_INVALID' };
    }
    throw e;
  }
}
