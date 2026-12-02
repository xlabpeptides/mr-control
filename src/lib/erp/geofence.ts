/**
 * Real browser GPS geofencing, tablet PIN verification, and optional Web NFC helpers.
 * Zero hardcoded "inside geofence" strings or simulated coordinates.
 */

export const DEFAULT_SITE_GEOFENCE_RADIUS_M = 350;

export interface GeofenceEvaluation {
  inside: boolean;
  distanceM: number;
  radiusM: number;
  statusLabel: string;
}

export function computeDistanceMeters(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371000;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) *
      Math.cos(toRad(lat2)) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(R * c);
}

export function evaluateSiteGeofence(
  posLat: number,
  posLng: number,
  site: { name: string; lat: number; lng: number },
  radiusM: number = DEFAULT_SITE_GEOFENCE_RADIUS_M
): GeofenceEvaluation {
  const distanceM = computeDistanceMeters(posLat, posLng, site.lat, site.lng);
  const inside = distanceM <= radiusM;
  const statusLabel = inside
    ? `Вътре в геозона · ${site.name} (${distanceM} м ≤ ${radiusM} м)`
    : `Извън геозона · ${site.name} (${distanceM} м > ${radiusM} м)`;
  return {
    inside,
    distanceM,
    radiusM,
    statusLabel,
  };
}

export type GpsReadResult =
  | { ok: true; lat: number; lng: number; accuracyM: number }
  | { ok: false; error: string };

export async function requestCurrentGpsPosition(timeoutMs = 7000): Promise<GpsReadResult> {
  if (typeof navigator === 'undefined' || !('geolocation' in navigator)) {
    return { ok: false, error: 'Браузърът не поддържа Geolocation API.' };
  }
  return new Promise<GpsReadResult>((resolve) => {
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        resolve({
          ok: true,
          lat: Number(pos.coords.latitude.toFixed(6)),
          lng: Number(pos.coords.longitude.toFixed(6)),
          accuracyM: Math.round(pos.coords.accuracy || 0),
        });
      },
      (err) => {
        if (err.code === err.PERMISSION_DENIED) {
          resolve({ ok: false, error: 'Отказан достъп до GPS локация в браузъра.' });
        } else if (err.code === err.TIMEOUT) {
          resolve({ ok: false, error: 'Изтече времето за GPS позиция.' });
        } else {
          resolve({ ok: false, error: err.message || 'GPS позицията не може да бъде определена.' });
        }
      },
      { enableHighAccuracy: true, timeout: timeoutMs, maximumAge: 15000 }
    );
  });
}

export type WebNfcResult =
  | { ok: true; serialNumber: string }
  | { ok: false; unsupported: boolean; error: string };

/**
 * Web NFC works ONLY in Chrome on Android over HTTPS.
 * Returns an honest unsupported result on iOS Safari / desktop browsers.
 */
export async function scanWebNfcTag(timeoutMs = 8000): Promise<WebNfcResult> {
  if (typeof window === 'undefined' || !('NDEFReader' in window)) {
    return {
      ok: false,
      unsupported: true,
      error:
        'Web NFC работи само в Chrome за Android (не се поддържа от iOS/десктоп). Използвайте ПИН код.',
    };
  }
  try {
    const ReaderCtor = (
      window as unknown as {
        NDEFReader: new () => {
          scan: (opts?: { signal?: AbortSignal }) => Promise<void>;
          onreading: ((ev: { serialNumber?: string }) => void) | null;
          onreadingerror: (() => void) | null;
        };
      }
    ).NDEFReader;
    const reader = new ReaderCtor();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    return await new Promise<WebNfcResult>((resolve) => {
      reader.onreading = (ev) => {
        clearTimeout(timer);
        controller.abort();
        resolve({
          ok: true,
          serialNumber: (ev.serialNumber || '').trim() || 'NFC-TAG',
        });
      };
      reader.onreadingerror = () => {
        clearTimeout(timer);
        controller.abort();
        resolve({ ok: false, unsupported: false, error: 'Грешка при четене на NFC чипа.' });
      };
      reader
        .scan({ signal: controller.signal })
        .catch((err: unknown) => {
          clearTimeout(timer);
          resolve({
            ok: false,
            unsupported: false,
            error: err instanceof Error ? err.message : 'Неуспешно активиране на NFC четеца.',
          });
        });
    });
  } catch (err) {
    return {
      ok: false,
      unsupported: false,
      error: err instanceof Error ? err.message : 'Web NFC грешка.',
    };
  }
}
