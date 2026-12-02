'use client';

import React, { useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  CalendarRange,
  CheckCircle2,
  Clock,
  FileUp,
  FolderOpen,
  GanttChart,
  Layers,
  Search,
  Trash2,
  Building2,
} from 'lucide-react';
import type { LinearScheduleRecord, Site } from '@/lib/types';
import { MppParseError, parseScheduleFile } from '@/lib/mppParser';
import {
  deleteLinearSchedule,
  loadLinearScheduleFull,
  saveLinearSchedule,
  useLinearSchedules,
} from '@/lib/store';
import { LinearGanttViewer } from './LinearGanttViewer';

function fmtDateBg(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const yyyy = d.getUTCFullYear();
  return `${dd}.${mm}.${yyyy}`;
}

function fmtTimestampBg(ts: number): string {
  if (!ts) return '—';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '—';
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const yyyy = d.getFullYear();
  const hh = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  return `${dd}.${mm}.${yyyy} · ${hh}:${min}`;
}

export function LinearSchedulesView({
  uid,
  sites,
  userName,
}: {
  uid: string;
  sites: Site[] | null;
  userName: string;
}) {
  const { schedules, loading, localFallback } = useLinearSchedules(uid);
  const siteList = useMemo(() => sites ?? [], [sites]);

  const [selectedSiteMode, setSelectedSiteMode] = useState<string>('auto');
  const [customSiteName, setCustomSiteName] = useState<string>('');
  const [notes, setNotes] = useState<string>('');
  const [isDragging, setIsDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [openingId, setOpeningId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const [filterSite, setFilterSite] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [activeSchedule, setActiveSchedule] = useState<LinearScheduleRecord | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const resolveSiteInfo = (): { siteId?: string; siteName: string } => {
    if (selectedSiteMode === '__custom__') {
      return { siteName: customSiteName.trim() || 'Неуточнен обект' };
    }
    if (selectedSiteMode === 'auto') {
      if (customSiteName.trim()) return { siteName: customSiteName.trim() };
      return { siteName: siteList[0]?.name || 'Общ проект' };
    }
    const found = siteList.find((s) => s.id === selectedSiteMode);
    if (found) return { siteId: found.id, siteName: found.name };
    return { siteName: customSiteName.trim() || 'Общ проект' };
  };

  const handleFile = async (file: File | null | undefined) => {
    if (!file) return;
    setErrorMsg(null);
    setSuccessMsg(null);
    setBusy(true);
    try {
      const parsed = await parseScheduleFile(file);
      const { siteId, siteName } = resolveSiteInfo();
      const saved = await saveLinearSchedule(uid, {
        ...parsed,
        fileName: file.name,
        siteId,
        siteName,
        notes: notes.trim() || undefined,
        uploadedAt: Date.now(),
        uploadedBy: userName || 'Потребител',
      });
      setNotes('');
      setSuccessMsg(
        `Графикът „${saved.projectName}“ (${saved.taskCount} дейности, ${saved.dependencies.length} зависимости) е качен и запазен успешно.`
      );
      setActiveSchedule(saved);
    } catch (err) {
      if (err instanceof MppParseError) {
        setErrorMsg(err.message);
      } else {
        console.error('Schedule parse error:', err);
        setErrorMsg(
          'Файлът не можа да бъде разчетен директно — проверете дали не е защитен с парола или го експортирайте от MS Project като XML (.xml).'
        );
      }
    } finally {
      setBusy(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleOpenSchedule = async (rec: LinearScheduleRecord) => {
    setErrorMsg(null);
    setOpeningId(rec.id);
    try {
      const full = await loadLinearScheduleFull(uid, rec);
      setActiveSchedule(full);
    } finally {
      setOpeningId(null);
    }
  };

  const handleDeleteSchedule = async (rec: LinearScheduleRecord) => {
    const ok = window.confirm(
      `Сигурни ли сте, че искате да изтриете линейния график „${rec.projectName}“ (${rec.siteName})?`
    );
    if (!ok) return;
    await deleteLinearSchedule(uid, rec);
    if (activeSchedule?.id === rec.id) setActiveSchedule(null);
  };

  const uniqueSiteNames = useMemo(() => {
    const set = new Set<string>();
    for (const s of schedules) {
      if (s.siteName) set.add(s.siteName);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'bg'));
  }, [schedules]);

  const filteredSchedules = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return schedules.filter((s) => {
      if (filterSite !== 'all' && s.siteName !== filterSite) return false;
      if (!q) return true;
      return (
        s.projectName.toLowerCase().includes(q) ||
        s.siteName.toLowerCase().includes(q) ||
        s.fileName.toLowerCase().includes(q) ||
        (s.notes || '').toLowerCase().includes(q)
      );
    });
  }, [schedules, filterSite, searchQuery]);

  const totalTasksAcrossAll = useMemo(
    () => schedules.reduce((acc, s) => acc + (s.taskCount || 0), 0),
    [schedules]
  );

  const totalCriticalAcrossAll = useMemo(
    () => schedules.reduce((acc, s) => acc + (s.criticalCount || 0), 0),
    [schedules]
  );

  // Ако има отворен график — показваме просторния интерактивен Gantt Viewer
  if (activeSchedule) {
    return (
      <div className="view ls-viewer-page">
        <LinearGanttViewer
          schedule={activeSchedule}
          onClose={() => setActiveSchedule(null)}
        />
      </div>
    );
  }

  return (
    <div className="view ls-view">
      {/* Компактна заглавна KPI лента */}
      <section className="erp-kpi-grid">
        <div className="erp-kpi-card">
          <div className="erp-kpi-top">
            <span>Качени графици</span>
            <span className="erp-badge blue">MS Project</span>
          </div>
          <div className="erp-kpi-val">{schedules.length}</div>
        </div>
        <div className="erp-kpi-card">
          <div className="erp-kpi-top">
            <span>Обекти с график</span>
            <span className="erp-badge slate">Проекти</span>
          </div>
          <div className="erp-kpi-val">{uniqueSiteNames.length}</div>
        </div>
        <div className="erp-kpi-card">
          <div className="erp-kpi-top">
            <span>Общо дейности</span>
            <span className="erp-badge slate">WBS</span>
          </div>
          <div className="erp-kpi-val">{totalTasksAcrossAll}</div>
        </div>
        <div className="erp-kpi-card">
          <div className="erp-kpi-top">
            <span>Критичен път</span>
            <span className="erp-badge red">Фокус</span>
          </div>
          <div className="erp-kpi-val" style={{ color: totalCriticalAcrossAll > 0 ? 'var(--red)' : undefined }}>
            {totalCriticalAcrossAll}
          </div>
        </div>
      </section>

      {/* Панел за качване на .mpp / .xml график */}
      <section className="erp-panel">
        <div className="erp-panel-head">
          <span className="erp-panel-title" style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            <GanttChart size={18} color="var(--primary)" />
            Качване на нов линеен график (.mpp / .xml)
          </span>
          <span className="erp-badge blue">100% в браузъра · без MS Project</span>
        </div>
        <div className="erp-panel-body">
          <div className="ls-upload-meta-grid">
            <div className="field">
              <label className="field-label" htmlFor="ls-site-select">
                Обект / Проект
              </label>
              <select
                id="ls-site-select"
                className="input"
                value={selectedSiteMode}
                onChange={(e) => setSelectedSiteMode(e.target.value)}
              >
                <option value="auto">
                  {siteList[0] ? `По подразбиране (${siteList[0].name})` : 'Общ проект'}
                </option>
                {siteList.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} ({s.stage})
                  </option>
                ))}
                <option value="__custom__">Друг обект (въведи ръчно)…</option>
              </select>
            </div>

            {(selectedSiteMode === '__custom__' || selectedSiteMode === 'auto') && (
              <div className="field">
                <label className="field-label" htmlFor="ls-custom-site">
                  {selectedSiteMode === '__custom__'
                    ? 'Име на обекта / проекта'
                    : 'Алтернативно име на обект (по избор)'}
                </label>
                <input
                  id="ls-custom-site"
                  className="input"
                  type="text"
                  value={customSiteName}
                  onChange={(e) => setCustomSiteName(e.target.value)}
                  placeholder="Напр. Диамант 2 · Корпус Б"
                />
              </div>
            )}

            <div className="field">
              <label className="field-label" htmlFor="ls-note-input">
                Бележка / Ревизия (по избор)
              </label>
              <input
                id="ls-note-input"
                className="input"
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Напр. Актуализация ноември 2026 · Груб строеж"
              />
            </div>
          </div>

          {/* Drag & Drop зона */}
          <div
            className={`ls-dropzone ${isDragging ? 'is-dragging' : ''} ${busy ? 'is-busy' : ''}`}
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setIsDragging(false);
              const f = e.dataTransfer.files?.[0];
              if (f) void handleFile(f);
            }}
            onClick={() => !busy && fileInputRef.current?.click()}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if ((e.key === 'Enter' || e.key === ' ') && !busy) {
                e.preventDefault();
                fileInputRef.current?.click();
              }
            }}
          >
            <input
              ref={fileInputRef}
              type="file"
              accept=".mpp,.xml"
              style={{ display: 'none' }}
              onChange={(e) => void handleFile(e.target.files?.[0])}
            />
            <div className="ls-dropzone-icon">
              <FileUp size={28} />
            </div>
            <div className="ls-dropzone-title">
              {busy
                ? 'Разчитане на MS Project графика…'
                : 'Пуснете .mpp или .xml файл тук или кликнете за избор'}
            </div>
            <div className="ls-dropzone-sub">
              Поддържа Microsoft Project 2010–2024 (<b>.mpp</b> MPP14) и резервен формат MS Project <b>XML (.xml)</b>
            </div>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={busy}
              onClick={(e) => {
                e.stopPropagation();
                fileInputRef.current?.click();
              }}
            >
              <FileUp size={15} />
              <span>{busy ? 'Обработка…' : 'Качи .mpp / .xml файл'}</span>
            </button>
          </div>

          {errorMsg && (
            <div className="ls-alert error" role="alert">
              <AlertCircle size={18} style={{ flexShrink: 0 }} />
              <span>{errorMsg}</span>
            </div>
          )}

          {successMsg && (
            <div className="ls-alert success" role="status">
              <CheckCircle2 size={18} style={{ flexShrink: 0 }} />
              <span>{successMsg}</span>
            </div>
          )}

          {localFallback && (
            <div className="ls-alert info">
              <AlertCircle size={16} style={{ flexShrink: 0 }} />
              <span>
                Работи с локален кеш в браузъра (Firestore колекцията <code>linear_schedules</code> ще се синхронизира след обновяване на правилата).
              </span>
            </div>
          )}
        </div>
      </section>

      {/* Списък със запазени линейни графици */}
      <section className="erp-panel">
        <div className="erp-panel-head" style={{ flexWrap: 'wrap', gap: 10 }}>
          <span className="erp-panel-title" style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            <CalendarRange size={18} color="var(--primary)" />
            Запазени линейни графици ({filteredSchedules.length})
          </span>
          <div className="ls-list-filters">
            <div className="gantt-search-box" style={{ minWidth: 220 }}>
              <Search size={14} className="muted" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Търси проект, обект, бележка..."
              />
            </div>
            <select
              className="input"
              style={{ width: 'auto', minWidth: 170, minHeight: 36, padding: '6px 10px' }}
              value={filterSite}
              onChange={(e) => setFilterSite(e.target.value)}
              aria-label="Филтър по обект"
            >
              <option value="all">Всички обекти ({schedules.length})</option>
              {uniqueSiteNames.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="erp-panel-body">
          {loading && schedules.length === 0 ? (
            <div className="ls-empty-state">Зареждане на запазените графици…</div>
          ) : filteredSchedules.length === 0 ? (
            <div className="ls-empty-state">
              <GanttChart size={36} color="var(--muted)" />
              <b>Няма намерени линейни графици</b>
              <p className="muted small" style={{ margin: 0 }}>
                Качете файл от Microsoft Project (<code>.mpp</code> или <code>.xml</code>) от зоната по-горе, за да го прегледате в интерактивен Gantt изглед.
              </p>
            </div>
          ) : (
            <div className="ls-cards-grid">
              {filteredSchedules.map((rec) => (
                <article key={rec.id} className="ls-card">
                  <div className="ls-card-top">
                    <div className="ls-card-badges">
                      <span className="erp-badge blue">
                        <Building2 size={12} /> {rec.siteName}
                      </span>
                      <span className="erp-badge slate">{rec.format.toUpperCase()}</span>
                    </div>
                    <span className="muted small">{fmtTimestampBg(rec.uploadedAt)}</span>
                  </div>

                  <h3 className="ls-card-title">{rec.projectName}</h3>
                  <div className="ls-card-file muted small">{rec.fileName}</div>
                  {rec.notes && <div className="ls-card-note">{rec.notes}</div>}

                  <div className="ls-card-stats">
                    <div className="ls-stat-pill">
                      <CalendarRange size={14} />
                      <span>
                        {fmtDateBg(rec.startDate)} – {fmtDateBg(rec.finishDate)}
                      </span>
                    </div>
                    <div className="ls-stat-pill">
                      <Clock size={14} />
                      <span>{rec.totalDurationDays} раб. дни</span>
                    </div>
                    <div className="ls-stat-pill">
                      <Layers size={14} />
                      <span>
                        {rec.taskCount} дейности · {rec.summaryCount} етапа
                      </span>
                    </div>
                  </div>

                  <div className="ls-card-foot">
                    <span className="muted small">Качил: {rec.uploadedBy}</span>
                    <div className="ls-card-actions">
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        disabled={openingId === rec.id}
                        onClick={() => void handleOpenSchedule(rec)}
                      >
                        <FolderOpen size={15} />
                        <span>{openingId === rec.id ? 'Отваряне…' : 'Отвори график'}</span>
                      </button>
                      <button
                        type="button"
                        className="btn btn-danger btn-sm"
                        onClick={() => void handleDeleteSchedule(rec)}
                        title="Изтрий линейния график"
                      >
                        <Trash2 size={15} />
                        <span>Изтрий</span>
                      </button>
                    </div>
                  </div>
                </article>
              ))}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
