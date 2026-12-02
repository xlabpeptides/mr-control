'use client';

import React, { useRef, useState } from 'react';
import {
  compressImageFileToDataUrl,
  type ErpEvidenceFolder,
  uploadErpEvidencePhoto,
} from '@/lib/erp/storage';
import { ErpIcon } from './ErpIcons';

export interface EntityPhotoUploaderProps {
  uid: string;
  folder: ErpEvidenceFolder;
  recordId?: string;
  photoUrl?: string;
  photoStoragePath?: string;
  label?: string;
  canEdit?: boolean;
  size?: number;
  placeholderIcon?: 'box' | 'tool' | 'pin' | 'user' | 'building' | 'truck';
  onChanged?: (next: { photoUrl: string; photoStoragePath?: string }) => void | Promise<void>;
  onChange?: (next: { photoUrl: string; photoStoragePath?: string }) => void | Promise<void>;
}

export function EntityThumbnail({
  photoUrl,
  alt,
  size = 36,
  fallbackText,
  icon = 'box',
}: {
  photoUrl?: string;
  alt: string;
  size?: number;
  fallbackText?: string;
  icon?: 'box' | 'tool' | 'pin' | 'user' | 'building' | 'truck';
}) {
  const [lightboxOpen, setLightboxOpen] = useState(false);

  if (photoUrl) {
    return (
      <>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            setLightboxOpen(true);
          }}
          title="Кликни за уголемяване на снимката"
          style={{
            width: size,
            height: size,
            minWidth: size,
            minHeight: size,
            borderRadius: 6,
            overflow: 'hidden',
            border: '1px solid #cbd5e1',
            background: '#f8fafc',
            padding: 0,
            cursor: 'zoom-in',
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            flexShrink: 0,
          }}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={photoUrl}
            alt={alt}
            style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
          />
        </button>
        {lightboxOpen && (
          <div
            className="modal-backdrop"
            style={{ zIndex: 9999 }}
            onClick={(e) => {
              e.stopPropagation();
              setLightboxOpen(false);
            }}
          >
            <div
              className="modal-card"
              style={{ maxWidth: 680, padding: 14, textAlign: 'center' }}
              onClick={(e) => e.stopPropagation()}
            >
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  marginBottom: 10,
                }}
              >
                <strong style={{ fontSize: 13.5, color: '#0f294a' }}>{alt}</strong>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setLightboxOpen(false)}
                >
                  Затвори
                </button>
              </div>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={photoUrl}
                alt={alt}
                style={{
                  maxWidth: '100%',
                  maxHeight: '72vh',
                  borderRadius: 8,
                  border: '1px solid #cbd5e1',
                  objectFit: 'contain',
                }}
              />
            </div>
          </div>
        )}
      </>
    );
  }

  return (
    <span
      title={alt}
      style={{
        width: size,
        height: size,
        minWidth: size,
        minHeight: size,
        borderRadius: 6,
        border: '1px solid #dbe4f0',
        background: '#f1f5f9',
        color: '#475569',
        fontSize: Math.max(10, Math.round(size * 0.32)),
        fontWeight: 800,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
      }}
    >
      {fallbackText ? (
        fallbackText.slice(0, 2).toUpperCase()
      ) : (
        <ErpIcon
          name={
            icon === 'tool'
              ? 'tool'
              : icon === 'pin'
                ? 'pin'
                : icon === 'user'
                  ? 'users'
                  : 'box'
          }
          size={Math.max(13, Math.round(size * 0.44))}
        />
      )}
    </span>
  );
}

export function EntityPhotoUploader({
  uid,
  folder,
  photoUrl,
  label = 'Снимка',
  canEdit = true,
  size = 64,
  placeholderIcon = 'box',
  onChanged,
  onChange,
}: EntityPhotoUploaderProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [uploading, setUploading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const emitChange = onChanged || onChange || (() => {});

  const handleSelectFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setUploading(true);
    setErrorMsg(null);
    try {
      try {
        if (uid) {
          const uploaded = await uploadErpEvidencePhoto({ uid, folder, file });
          await emitChange({
            photoUrl: uploaded.downloadUrl,
            photoStoragePath: uploaded.storagePath,
          });
          setUploading(false);
          return;
        }
      } catch {
        // Автоматичен резервен режим с компресиран JPEG dataUrl при офлайн/липсващ Storage
      }
      const compressedDataUrl = await compressImageFileToDataUrl(file, 720, 0.68);
      await emitChange({
        photoUrl: compressedDataUrl,
        photoStoragePath: `${folder}/${Date.now()}_${file.name.replace(/[^a-zA-Z0-9._-]/g, '_')}`,
      });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Неуспешно качване на снимка.');
    } finally {
      setUploading(false);
    }
  };

  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 10,
        padding: '8px 10px',
        borderRadius: 8,
        border: '1px solid #dbe4f0',
        background: '#f8fbff',
      }}
    >
      <EntityThumbnail
        photoUrl={photoUrl}
        alt={label}
        size={size}
        icon={placeholderIcon}
      />
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}>
        <div style={{ fontSize: 12, fontWeight: 700, color: '#0f294a' }}>{label}</div>
        {canEdit ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn btn-sm"
              disabled={uploading}
              onClick={() => fileInputRef.current?.click()}
              style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}
            >
              <ErpIcon name="cam" size={13} />
              <span>
                {uploading ? 'Качване...' : photoUrl ? 'Смени снимка' : 'Качи снимка'}
              </span>
            </button>
            {photoUrl && (
              <button
                type="button"
                className="btn btn-sm"
                disabled={uploading}
                style={{ color: '#dc2626' }}
                onClick={() => void emitChange({ photoUrl: '', photoStoragePath: '' })}
              >
                Премахни
              </button>
            )}
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              capture="environment"
              style={{ display: 'none' }}
              onChange={(e) => void handleSelectFile(e)}
            />
          </div>
        ) : (
          <div style={{ fontSize: 11, color: '#64748b' }}>
            {photoUrl ? 'Кликнете върху миниатюрата за уголемяване' : 'Няма качена снимка'}
          </div>
        )}
        {errorMsg && (
          <div style={{ fontSize: 11, color: '#dc2626', fontWeight: 600 }}>{errorMsg}</div>
        )}
      </div>
    </div>
  );
}
