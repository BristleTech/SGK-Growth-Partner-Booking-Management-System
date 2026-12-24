/** Reading the phone's location for site photos: any accuracy is accepted and recorded. */
export interface Position { lat: number; lng: number; acc: number }

export const LOCATION_BLOCKED = 'Allow location for this app: phone Settings › the browser › Location. The GPS is recorded on every photo.';
const NO_FIX = 'The phone could not find its location. Turn on Location (GPS) and try again.';

const read = (o: PositionOptions) => new Promise<Position>((resolve, reject) => navigator.geolocation.getCurrentPosition(
  (p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude, acc: p.coords.accuracy }), reject, o));

/** GPS first; indoors, where GPS often gives nothing, the phone's network location. Throws an Error to show the person. */
export async function currentPosition(): Promise<Position> {
  if (!navigator.geolocation) throw new Error('This browser cannot read the location. Open the app in Chrome or Safari.');
  try {
    return await read({ enableHighAccuracy: true, maximumAge: 0, timeout: 12_000 });
  } catch (e) {
    if ((e as GeolocationPositionError).code === 1) throw new Error(LOCATION_BLOCKED);
  }
  try {
    return await read({ enableHighAccuracy: false, maximumAge: 60_000, timeout: 15_000 });
  } catch (e) {
    throw new Error((e as GeolocationPositionError).code === 1 ? LOCATION_BLOCKED : NO_FIX);
  }
}
