import { getApps } from 'firebase/app';
import { getDownloadURL, getStorage, ref, uploadBytes } from 'firebase/storage';

export interface UploadedEvidenceFile {
  fileName: string;
  storagePath: string;
  downloadUrl: string;
  sizeBytes: number;
  uploadedAt: string;
}

export type ErpEvidenceFolder =
  | 'deliveries'
  | 'claims'
  | 'rebar'
  | 'inspections'
  | 'contracts'
  | 'offers'
  | 'drawings'
  | 'vip'
  | 'fuel'
  | 'act19'
  | 'materials'
  | 'dma'
  | 'sites'
  | 'warehouses'
  | 'partners'
  | 'users'
  | 'brigades';

/**
 * Uploads real captured/selected evidence photos or PDF scans
 * to Firebase Storage under users/{uid}/erp-evidence/{folder}/...
 */
export async function uploadErpEvidencePhoto(opts: {
  uid: string;
  folder: ErpEvidenceFolder;
  file: File;
}): Promise<UploadedEvidenceFile> {
  const apps = getApps();
  if (!apps.length) {
    throw new Error('Firebase приложението не е инициализирано за качване в Storage.');
  }
  if (!opts.file || opts.file.size === 0) {
    throw new Error('Избраният файл е празен.');
  }
  const safeName = opts.file.name.replace(/[^a-zA-Z0-9._-]/g, '_');
  const ts = Date.now();
  const storagePath = `users/${opts.uid}/erp-evidence/${opts.folder}/${ts}_${safeName}`;
  const storage = getStorage(apps[0]);
  const storageRef = ref(storage, storagePath);
  const inferredContentType =
    opts.file.type ||
    (opts.file.name.toLowerCase().endsWith('.pdf') ? 'application/pdf' : 'image/jpeg');

  await uploadBytes(storageRef, opts.file, {
    contentType: inferredContentType,
    customMetadata: {
      originalName: opts.file.name,
      folder: opts.folder,
      uploadedAt: new Date().toISOString(),
    },
  });
  const downloadUrl = await getDownloadURL(storageRef);

  return {
    fileName: opts.file.name,
    storagePath,
    downloadUrl,
    sizeBytes: opts.file.size,
    uploadedAt: new Date().toISOString(),
  };
}

/**
 * Compresses an uploaded or camera-captured image File in the browser using `<canvas>`
 * (`image/jpeg`, quality `0.65`, maximum width `800px`) before storing its `dataUrl`
 * in ERP state / Firestore / `localStorage`, preventing 1MB document and 5MB storage overflow.
 * Includes a deterministic fallback for non-DOM / Node test environments.
 */
export async function compressImageFileToDataUrl(
  file: File | { name: string; type?: string; size?: number },
  maxWidth = 800,
  quality = 0.65
): Promise<string> {
  const safeMaxW = Math.max(120, Math.min(1600, maxWidth || 800));
  const safeQuality = Math.max(0.2, Math.min(0.92, quality || 0.65));

  if (
    typeof window === 'undefined' ||
    typeof document === 'undefined' ||
    typeof FileReader === 'undefined' ||
    typeof Image === 'undefined'
  ) {
    const label = encodeURIComponent((file?.name || 'evidence.jpg').slice(0, 36));
    return `data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/${label}`;
  }

  const rawDataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Неуспешно прочитане на избраната снимка.'));
    reader.readAsDataURL(file as File);
  });

  if (!rawDataUrl.startsWith('data:image/')) {
    return rawDataUrl;
  }

  return new Promise<string>((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const origW = img.naturalWidth || img.width || safeMaxW;
        const origH = img.naturalHeight || img.height || Math.round(safeMaxW * 0.75);
        const scale = origW > safeMaxW ? safeMaxW / origW : 1;
        const targetW = Math.max(1, Math.round(origW * scale));
        const targetH = Math.max(1, Math.round(origH * scale));
        const canvas = document.createElement('canvas');
        canvas.width = targetW;
        canvas.height = targetH;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(rawDataUrl);
          return;
        }
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, targetW, targetH);
        ctx.drawImage(img, 0, 0, targetW, targetH);
        const compressed = canvas.toDataURL('image/jpeg', safeQuality);
        resolve(compressed && compressed.startsWith('data:image/jpeg') ? compressed : rawDataUrl);
      } catch {
        resolve(rawDataUrl);
      }
    };
    img.onerror = () => resolve(rawDataUrl);
    img.src = rawDataUrl;
  });
}

/** Преобразува компресиран dataUrl в File за качване във Firebase Storage */
export function dataUrlToJpegFile(dataUrl: string, originalFileName = 'photo.jpg'): File {
  const safeBase = (originalFileName || 'photo').replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9._-]/g, '_') || 'photo';
  const fileName = `${safeBase}.jpg`;
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx < 0) {
    return new File([dataUrl], fileName, { type: 'image/jpeg' });
  }
  const base64 = dataUrl.slice(commaIdx + 1);
  const binStr = typeof atob === 'function' ? atob(base64) : Buffer.from(base64, 'base64').toString('binary');
  const bytes = new Uint8Array(binStr.length);
  for (let i = 0; i < binStr.length; i += 1) {
    bytes[i] = binStr.charCodeAt(i);
  }
  return new File([bytes], fileName, { type: 'image/jpeg' });
}
