import { stampLines } from '../src/irm/irm-stamp';

describe('IRM proof stamp', () => {
  const p = { projectName: 'Green Acres', capturedAt: new Date('2026-12-14T05:12:00Z'), lat: 13.2468, lng: 77.7122, accuracyM: 8, byName: 'R. Prakash', byRole: 'PM' };
  it('camera shots carry the project, time and GPS', () => {
    expect(stampLines(p)).toEqual({ line1: 'Green Acres · 14 Dec 2026, 10:42 AM IST', line2: '13.2468° N, 77.7122° E · ±8 m · R. Prakash (PM)' });
  });
  it('gallery files also say that the time and GPS are those of the upload', () => {
    expect(stampLines({ ...p, fromGallery: true }).line3).toBe('From gallery · time and GPS of upload');
  });
});
