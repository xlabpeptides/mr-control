'use client';

import React, { useEffect, useMemo, useState } from 'react';
import {
  ACCESS_LABELS,
  computeRootMenuBadge,
  computeSubItemBadge,
  ERP_MODULE_NAMES,
  ERP_ROLES,
  ERP_SECTION_ZONE,
  ERP_SPEC_ITEMS,
  type ErpSidebarSection,
  IMPL_STATUS_LABELS,
  MENU_BY_ROLE,
  PRIORITY_LABELS,
  SCREEN_LABELS,
  STAGE_LABELS,
} from '@/lib/erp/catalog';
import { useErp, type ErpDrawerPayload } from '@/lib/erp/context';
import {
  defaultVatNumberFromEik,
  formatBgTimestamp,
  formatDeliveryCodeBg,
  formatDirectionZoneBg,
  normalizeCameraEventStructured,
  resolveKnownVehicleOwner,
  resolveSiteResponsibleContacts,
  sanitizeAlarmTextBg,
} from '@/lib/erp/codeGenerator';
import { filterEntityAuditLogs, getDocumentLines } from '@/lib/erp/engine';
import {
  computeInvoiceVatBreakdown,
  getInvoiceGrossAmount,
  getInvoiceNetAmount,
  getInvoiceVatAmount,
  INVOICE_DOC_TYPE_META,
  normalizeInvoiceVat,
  resolveTaxRegimeMeta,
} from '@/lib/erp/vatAndBank';
import { resolveActiveBaselinePrice } from '@/lib/erp/offerMatcher';
import { getModuleAccess } from '@/lib/erp/rbac';
import { normalizeTargetTab, resolveNotificationTargetTab } from '@/lib/erp/routing';
import { uploadErpEvidencePhoto } from '@/lib/erp/storage';
import { ACCEPT_ALL_BUSINESS_DOCS } from '@/lib/erp/universalDocReader';
import type {
  EmploymentStatus,
  ErpAuditLogEntry,
  ErpStateSnapshot,
  IncotermsCode,
  RoleId,
  SystemMode,
} from '@/lib/erp/types';
import { EntityPhotoUploader, EntityThumbnail } from './EntityPhotoUploader';
import { OkdAiBriefingPanel } from './ErpAiComponents';
import { ARTEKS_LOGO_DATA_URI } from './ErpBrandLogo';
import { ErpCombobox } from './ErpCombobox';
import {
  ErpIcon,
  exportRowsToCsv,
  exportRowsToXlsx,
  fmtAuditActionBg,
  fmtAuditSummaryBg,
  fmtEur,
  fmtMovementTypeBg,
  fmtPackBreakdown,
  fmtScopedEur,
  fmtStatusBg,
  fmtUnitBg,
  fmtUnitConversionLabel,
  OriginBadge,
} from './ErpIcons';
import {
  buildMachineInventoryExportRows,
  cleanMachineDisplayName,
  machineConditionLabelBg,
} from './ErpMachineInventoryView';

const IS_ERP_DEV = process.env.NEXT_PUBLIC_ERP_DEV === '1';

export function PrototypeBar() {
  const {
    state,
    realRole,
    effectiveRole,
    viewMode,
    devTab,
    setViewMode,
    setDevTab,
    setSimulatedRole,
    runMutation,
  } = useErp();

  const isLive = state.settings.mode === 'live';
  const canSwitchRole = realRole === 'okd';

  if (!IS_ERP_DEV) {
    return (
      <div className="prototype-bar">
        <div className="proto-left">
          <span className="proto-badge">
            <span className={`proto-dot ${isLive ? 'live' : ''}`} />
            АРТЕКС ERP
          </span>
        </div>

        <div className="proto-right">
          {canSwitchRole && (
            <>
              <span className="proto-role-label">Роля:</span>
              <ErpCombobox
                variant="proto"
                size="sm"
                popoverMinWidth={360}
                value={effectiveRole}
                onChange={async (e) => {
                  const nextRole = e.target.value as RoleId;
                  if (nextRole === effectiveRole) return;
                  if (isLive && nextRole !== realRole) {
                    const updated = await runMutation(
                      (eng, ctx) => eng.updateGlobalSettings(ctx, { mode: 'demo' as SystemMode }),
                      `Активна роля: ${ERP_ROLES[nextRole].name}`
                    );
                    if (!updated) return;
                  }
                  setSimulatedRole(nextRole);
                }}
                aria-label="Избор на активна ERP роля"
              >
                {(Object.keys(ERP_ROLES) as RoleId[]).map((r) => (
                  <option key={r} value={r}>
                    {ERP_ROLES[r].name}
                  </option>
                ))}
              </ErpCombobox>
            </>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="prototype-bar">
      <div className="proto-left">
        <span className="proto-badge" title="АРТЕКС Инженеринг · ERP Система">
          <span className={`proto-dot ${isLive ? 'live' : ''}`} />
          АРТЕКС ERP
        </span>

        <div className="mode-switch" role="tablist" aria-label="Режим на ERP">
          <button
            type="button"
            className={`mode-btn ${viewMode === 'work' ? 'active' : ''}`}
            onClick={() => setViewMode('work')}
          >
            Работен изглед
          </button>
          <button
            type="button"
            className={`mode-btn ${viewMode === 'presentation' ? 'active' : ''}`}
            style={
              viewMode === 'presentation'
                ? { background: '#be123c', color: '#ffffff', borderColor: '#be123c', fontWeight: 700 }
                : { color: '#be123c', borderColor: '#fecdd3', background: '#fff1f2', fontWeight: 700 }
            }
            onClick={() => setViewMode('presentation')}
            title="Интерактивна 3D архитектурна презентация на всички 12 модула и жива връзка със софтуера"
          >
            Интерактивна Презентация (12 стъпки)
          </button>
          <button
            type="button"
            className={`mode-btn ${viewMode === 'developer' && devTab === 'requirements' ? 'active' : ''} ${realRole !== 'okd' ? 'locked' : ''}`}
            onClick={() => {
              setDevTab('requirements');
              setViewMode('developer');
            }}
            title={
              realRole === 'okd'
                ? `Преглед и управление на ${ERP_SPEC_ITEMS.length}-те точки от ТЗ и NFR`
                : 'Само за роля Ръководител ОКД'
            }
          >
            {realRole === 'okd' ? (
              `Задание (${ERP_SPEC_ITEMS.length})`
            ) : (
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                <ErpIcon name="lock" size={12} />
                <span>Задание (ОКД)</span>
              </span>
            )}
          </button>
          <button
            type="button"
            className={`mode-btn ${viewMode === 'developer' && devTab === 'access' ? 'active' : ''} ${realRole !== 'okd' ? 'locked' : ''}`}
            onClick={() => {
              if (realRole !== 'okd') {
                setViewMode('developer');
                return;
              }
              setDevTab('access');
              setViewMode('developer');
            }}
          >
            Матрица на достъпа
          </button>
        </div>
      </div>

      <div className="proto-right">
        <span className="proto-role-label">Роля:</span>
        <ErpCombobox
          variant="proto"
          size="sm"
          popoverMinWidth={360}
          value={effectiveRole}
          disabled={!canSwitchRole}
          title={
            canSwitchRole
              ? 'Превключете активната роля, за да видите нейния екран, менюта и права.'
              : 'Само администратор (ОКД) може да превключва симулирани роли.'
          }
          onChange={async (e) => {
            const nextRole = e.target.value as RoleId;
            if (!canSwitchRole || nextRole === effectiveRole) return;
            if (isLive && nextRole !== realRole) {
              const updated = await runMutation(
                (eng, ctx) => eng.updateGlobalSettings(ctx, { mode: 'demo' as SystemMode }),
                `Активна роля: ${ERP_ROLES[nextRole].name}`
              );
              if (!updated) return;
            }
            setSimulatedRole(nextRole);
          }}
          aria-label="Избор на активна ERP роля"
        >
          {(Object.keys(ERP_ROLES) as RoleId[]).map((r) => (
            <option key={r} value={r}>
              {ERP_ROLES[r].name}
            </option>
          ))}
        </ErpCombobox>
      </div>
    </div>
  );
}

function getNavPinKey(entry: Exclude<(typeof MENU_BY_ROLE)['okd'][number], string>): string {
  return entry.targetTab || `${entry.icon}:${entry.label}`;
}

function loadFavoritesFromStorage(storageKey: string): string[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(storageKey);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export function ErpSidebar() {
  const {
    state,
    selectedSiteId,
    effectiveRole,
    effectiveUser,
    collapsedSidebar,
    setCollapsedSidebar,
    mobileMenuOpen,
    setMobileMenuOpen,
    activeMenuIdx,
    activeChildIdx,
    navigateMenu,
    navigateByTarget,
    shortLabel,
  } = useErp();

  const entries = MENU_BY_ROLE[effectiveRole] || MENU_BY_ROLE.okd;
  const [flyoutMenu, setFlyoutMenu] = useState<{ idx: number; top: number } | null>(null);
  const flyoutEntry =
    collapsedSidebar && flyoutMenu !== null ? entries[flyoutMenu.idx] : undefined;

  // Group menu entries into logical sections
  const sections = useMemo(() => {
    const groups: Array<{
      key: string;
      caption: string | null;
      items: Array<{ idx: number; entry: Exclude<(typeof entries)[number], string> }>;
    }> = [];
    let current: (typeof groups)[number] | null = null;
    entries.forEach((entry, idx) => {
      if (typeof entry === 'string') {
        current = { key: entry, caption: entry, items: [] };
        groups.push(current);
      } else {
        if (!current) {
          current = { key: '__root__', caption: null, items: [] };
          groups.push(current);
        }
        current.items.push({ idx, entry });
      }
    });
    return groups;
  }, [entries]);

  const activeSectionKey = useMemo(() => {
    const found = sections.find((s) => s.items.some((it) => it.idx === activeMenuIdx));
    return found?.key || null;
  }, [sections, activeMenuIdx]);

  // Strict Single-Group Accordion: at most 1 group open at any time
  const [openGroupKey, setOpenGroupKey] = useState<string | null>(() =>
    activeSectionKey && activeSectionKey !== '__root__' ? activeSectionKey : null
  );

  // Automatically sync open group with active screen or collapse all when on Табло / Одобрения
  useEffect(() => {
    if (activeSectionKey && activeSectionKey !== '__root__') {
      setOpenGroupKey(activeSectionKey);
    } else {
      setOpenGroupKey(null);
    }
  }, [effectiveRole, activeSectionKey]);

  // Favorites („Любими“) persisted per user & role in localStorage
  const favStorageKey = `arteks_favorites_${effectiveUser?.id || 'USR'}_${effectiveRole}`;
  const [pinnedKeys, setPinnedKeys] = useState<string[]>(() =>
    loadFavoritesFromStorage(favStorageKey)
  );

  useEffect(() => {
    setPinnedKeys(loadFavoritesFromStorage(favStorageKey));
  }, [favStorageKey]);

  const togglePin = (key: string) => {
    if (key === 'home') return;
    setPinnedKeys((prev) => {
      const next = prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key];
      try {
        window.localStorage.setItem(favStorageKey, JSON.stringify(next));
      } catch {
        // Ignore storage quota errors in restricted environments
      }
      return next;
    });
  };

  // RBAC-filtered Favorites: only items allowed in the active role's MENU_BY_ROLE are rendered
  const pinnedItems = useMemo(() => {
    if (pinnedKeys.length === 0) return [];
    const byKey = new Map<string, { idx: number; entry: Exclude<(typeof entries)[number], string> }>();
    entries.forEach((entry, idx) => {
      if (typeof entry !== 'string' && entry.targetTab !== 'home') {
        byKey.set(getNavPinKey(entry), { idx, entry });
      }
    });
    return pinnedKeys
      .map((k) => byKey.get(k))
      .filter((x): x is NonNullable<typeof x> => Boolean(x));
  }, [entries, pinnedKeys]);

  // Tablet Storekeeper mode: hide the full left sidebar (PrototypeBar & ErpTopbar remain 100% accessible)
  if (effectiveRole === 'storekeeper') {
    return null;
  }

  const renderNavItem = (
    entry: Exclude<(typeof entries)[number], string>,
    idx: number,
    inQuickAccess = false
  ) => {
    const isSelected = activeMenuIdx === idx;
    const rootBadge = computeRootMenuBadge(entry, state, selectedSiteId);
    const pinKey = getNavPinKey(entry);
    const isPinned = pinnedKeys.includes(pinKey);
    const canPin = entry.targetTab !== 'home';

    return (
      <div key={`${inQuickAccess ? 'pin' : 'nav'}-${entry.label}-${idx}`}>
        <div className={`nav-item-row ${isSelected ? 'active' : ''}`}>
          <button
            type="button"
            className={`nav-item ${isSelected ? 'active' : ''}`}
            onClick={() => {
              setFlyoutMenu(null);
              navigateMenu(idx, 0);
            }}
            onMouseEnter={(e) => {
              if (!collapsedSidebar) return;
              const rect = e.currentTarget.getBoundingClientRect();
              const top = Math.max(44, Math.min(window.innerHeight - 240, rect.top));
              setFlyoutMenu({ idx, top });
            }}
            onFocus={(e) => {
              if (!collapsedSidebar) return;
              const rect = e.currentTarget.getBoundingClientRect();
              const top = Math.max(44, Math.min(window.innerHeight - 240, rect.top));
              setFlyoutMenu({ idx, top });
            }}
            title={entry.label}
            aria-label={entry.label}
          >
            <span className="nav-item-left">
              <ErpIcon name={entry.icon} size={15} />
              {!collapsedSidebar && (
                <span className="nav-item-label">{shortLabel(entry.label)}</span>
              )}
            </span>
            {!collapsedSidebar && rootBadge.count > 0 ? (
              <span className={`nav-badge ${rootBadge.alert ? 'alert' : ''}`}>
                {rootBadge.count}
              </span>
            ) : null}
          </button>
          {!collapsedSidebar && canPin && (
            <button
              type="button"
              className={`nav-pin-btn ${isPinned ? 'pinned' : ''}`}
              onClick={(e) => {
                e.stopPropagation();
                togglePin(pinKey);
              }}
              title={isPinned ? 'Премахни от Любими' : 'Добави в Любими'}
              aria-label={isPinned ? 'Премахни от Любими' : 'Добави в Любими'}
            >
              {isPinned ? '★' : '☆'}
            </button>
          )}
        </div>

        {!collapsedSidebar && !inQuickAccess && isSelected && entry.children.length > 0 && (
          <div className="nav-children">
            {entry.children.map((ch, cIdx) => {
              const isSubActive = activeChildIdx === cIdx;
              const subBadge = computeSubItemBadge(ch.targetTab, state, selectedSiteId);
              return (
                <button
                  key={`${ch.label}-${cIdx}`}
                  type="button"
                  className={`nav-sub ${isSubActive ? 'active' : ''}`}
                  onClick={() => navigateMenu(idx, cIdx, normalizeTargetTab(ch.targetTab) ?? undefined)}
                >
                  <span className="nav-sub-label">
                    {shortLabel(ch.label)}
                  </span>
                  {subBadge.count > 0 ? (
                    <span className={`nav-badge ${subBadge.alert ? 'alert' : ''}`}>
                      {subBadge.count}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
        )}
      </div>
    );
  };

  let lastRenderedZone: string | null = null;

  return (
    <>
      {mobileMenuOpen && (
        <div
          className="sidebar-mobile-backdrop"
          onClick={() => setMobileMenuOpen(false)}
          aria-hidden="true"
        />
      )}
      <aside
        className={`sidebar ${collapsedSidebar ? 'collapsed' : ''} ${mobileMenuOpen ? 'mobile-open' : ''}`}
        onMouseLeave={() => setFlyoutMenu(null)}
      >
        <div className="sidebar-brand">
          <div
            className="brand-link"
            onClick={() => navigateByTarget('home')}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === 'Enter') navigateByTarget('home');
            }}
          >
            <div className="brand-mark">
              <img src={ARTEKS_LOGO_DATA_URI} alt="ARTEKS ENGINEERING" />
            </div>
            {!collapsedSidebar && (
              <div className="brand-caption">СИСТЕМА ЗА УПРАВЛЕНИЕ НА СТРОИТЕЛСТВОТО</div>
            )}
          </div>

          <button
            type="button"
            className="collapse-btn"
            onClick={() => setCollapsedSidebar(!collapsedSidebar)}
            title={collapsedSidebar ? 'Разгъни менюто' : 'Свий менюто'}
            aria-label="Свий/разгъни страничното меню"
          >
            {collapsedSidebar ? '»' : '«'}
          </button>
          <button
            type="button"
            className="mobile-close-btn"
            onClick={() => setMobileMenuOpen(false)}
            aria-label="Затвори менюто"
          >
            ✕
          </button>
        </div>

      <div className="nav-scroll">
        {collapsedSidebar ? (
          entries.map((entry, idx) =>
            typeof entry === 'string' ? null : renderNavItem(entry, idx, false)
          )
        ) : (
          <>
            {sections.map((sec) => {
              if (!sec.caption) {
                return (
                  <React.Fragment key={sec.key}>
                    <div className="nav-section">
                      <div className="nav-zone-divider" style={{ marginTop: 2 }}>НАЧАЛО</div>
                      {sec.items.map(({ entry, idx }) => renderNavItem(entry, idx, false))}
                    </div>

                    <div className="nav-section nav-quick-access">
                      <div className="nav-group-label nav-quick-label">
                        <ErpIcon name="starFilled" size={11} />
                        <span>ЛЮБИМИ</span>
                      </div>
                      {pinnedItems.length === 0 ? (
                        <div className="nav-favorites-empty">
                          Натиснете ☆ до меню за бърз достъп
                        </div>
                      ) : (
                        pinnedItems.map(({ entry, idx }) => renderNavItem(entry, idx, true))
                      )}
                    </div>
                  </React.Fragment>
                );
              }

              const zoneName =
                ERP_SECTION_ZONE[sec.caption as ErpSidebarSection] || 'ОПЕРАТИВНИ ПРОЦЕСИ';
              const showZoneHeader = zoneName !== lastRenderedZone;
              lastRenderedZone = zoneName;

              const isOpen = openGroupKey === sec.key;
              const hasActiveChild = sec.items.some((it) => it.idx === activeMenuIdx);

              return (
                <React.Fragment key={sec.key}>
                  {showZoneHeader && <div className="nav-zone-divider">{zoneName}</div>}
                  <div className={`nav-section ${isOpen ? 'open' : 'closed'}`}>
                    <button
                      type="button"
                      className={`nav-group-btn ${hasActiveChild ? 'has-active' : ''}`}
                      aria-expanded={isOpen}
                      onClick={() =>
                        setOpenGroupKey((prev) => (prev === sec.key ? null : sec.key))
                      }
                    >
                      <span className="nav-group-btn-left">
                        <span className="nav-group-arrow" aria-hidden="true">
                          {isOpen ? '▾' : '▸'}
                        </span>
                        <span className="nav-group-title">{shortLabel(sec.caption)}</span>
                      </span>
                    </button>
                    {isOpen && (
                      <div className="nav-section-items">
                        {sec.items.map(({ entry, idx }) => renderNavItem(entry, idx, false))}
                      </div>
                    )}
                  </div>
                </React.Fragment>
              );
            })}
          </>
        )}
      </div>

      {collapsedSidebar && flyoutMenu && flyoutEntry && typeof flyoutEntry !== 'string' && (
        <div
          className="nav-collapsed-flyout"
          style={{ top: flyoutMenu.top }}
          role="menu"
          aria-label={flyoutEntry.label}
        >
          <button
            type="button"
            className="nav-collapsed-flyout-title"
            onClick={() => {
              navigateMenu(flyoutMenu.idx, 0);
              setFlyoutMenu(null);
            }}
          >
            <span>{shortLabel(flyoutEntry.label)}</span>
            {computeRootMenuBadge(flyoutEntry, state, selectedSiteId).count > 0 ? (
              <span className={`nav-badge ${computeRootMenuBadge(flyoutEntry, state, selectedSiteId).alert ? 'alert' : ''}`}>
                {computeRootMenuBadge(flyoutEntry, state, selectedSiteId).count}
              </span>
            ) : null}
          </button>
          {flyoutEntry.children.length > 0 && (
            <div className="nav-collapsed-flyout-items">
              {flyoutEntry.children.map((ch, cIdx) => {
                const isSubActive = activeMenuIdx === flyoutMenu.idx && activeChildIdx === cIdx;
                const subBadge = computeSubItemBadge(ch.targetTab, state, selectedSiteId);
                return (
                  <button
                    key={`${ch.label}-${cIdx}`}
                    type="button"
                    className={`nav-sub ${isSubActive ? 'active' : ''}`}
                    onClick={() => {
                      navigateMenu(flyoutMenu.idx, cIdx, normalizeTargetTab(ch.targetTab) ?? undefined);
                      setFlyoutMenu(null);
                    }}
                  >
                    <span>{shortLabel(ch.label)}</span>
                    {subBadge.count > 0 ? (
                      <span className={`nav-badge ${subBadge.alert ? 'alert' : ''}`}>
                        {subBadge.count}
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      <div className="sidebar-foot">
        <div className="system-state">
          <i className="system-dot" />
          {!collapsedSidebar && <span>Системите работят нормално</span>}
        </div>
      </div>
    </aside>
    </>
  );
}

export function ErpTopbar() {
  const {
    state,
    effectiveRole,
    effectiveUser,
    lockedSiteId,
    viewMode,
    devTab,
    currentRootMenu,
    activeChildIdx,
    selectedSiteId,
    setSelectedSiteId,
    setSearchOpen,
    setDrawer,
    unreadNotificationsCount,
    shortLabel,
    workTab,
    setWorkTab,
    currentSpecRefs,
    currentModuleNumber,
    activeTargetTab,
    busy,
    setMobileMenuOpen,
  } = useErp();

  const isHomeScreen = activeTargetTab === 'home';
  const showScopeToggle = viewMode === 'work' && !isHomeScreen;
  const scopeCount =
    currentSpecRefs.length > 0
      ? currentSpecRefs.length
      : ERP_SPEC_ITEMS.filter((s) => s.module === currentModuleNumber).length;

  const activeSites = state.sites.filter((s) => !s.archived && (!lockedSiteId || s.id === lockedSiteId));
  const child =
    currentRootMenu.children.find((ch) => ch.targetTab === activeTargetTab) ||
    currentRootMenu.children[activeChildIdx];
  const displayName =
    effectiveUser?.name ||
    (effectiveRole === 'okd' ? 'Евгени Георгиев' : ERP_ROLES[effectiveRole].shortName);
  const avatarChar =
    displayName
      .replace(/^(инж\.|арх\.)\s*/i, '')
      .charAt(0)
      .toUpperCase() || 'A';

  const activeScreenTitle = SCREEN_LABELS[activeTargetTab] || shortLabel(currentRootMenu.label);
  const heading =
    viewMode === 'developer'
      ? devTab === 'access'
        ? `Матрица на достъпа (${Object.keys(ERP_ROLES).length} роли × 12 модула)`
        : `Задание за разработчика · ${ERP_SPEC_ITEMS.length} позиции + 10 NFR (ТЗ v7)`
      : child
        ? `${shortLabel(currentRootMenu.label)} - ${shortLabel(child.label)}`
        : activeScreenTitle;

  return (
    <header className="topbar">
      <div className="topbar-heading-row">
        <button
          type="button"
          className="mobile-menu-btn"
          onClick={() => setMobileMenuOpen(true)}
          aria-label="Отвори менюто на АРТЕКС ERP"
        >
          <ErpIcon name="menu" size={15} />
          <span>Меню</span>
        </button>
        <div className="crumb-box">
          <div className="crumb-path">
            <span>ARTEKS ENGINEERING ERP</span>
            <span>/</span>
            <span>
              {viewMode === 'developer'
                ? 'Разработка и управление'
                : shortLabel(currentRootMenu.label)}
            </span>
          </div>
          <div className="crumb-title">{heading}</div>
        </div>
      </div>

      <div className="topbar-actions">
        <ErpCombobox
          variant="topbar"
          size="sm"
          popoverMinWidth={380}
          searchable
          value={lockedSiteId || selectedSiteId}
          disabled={Boolean(lockedSiteId)}
          onChange={(e) => setSelectedSiteId(e.target.value)}
          aria-label="Глобален филтър по строителен обект или склад"
          title={lockedSiteId ? 'Обектът е заключен по роля (Домакин / ТР вижда само своя обект)' : 'Филтър по обект'}
        >
          {!lockedSiteId && <option value="all">Всички обекти ({activeSites.length})</option>}
          {!lockedSiteId && <option value="WH-CS">Централен склад</option>}
          {activeSites.map((s) => (
            <option key={s.id} value={s.id}>
              {lockedSiteId ? `${s.code} · ${s.name} (Заключен обект)` : `${s.code} · ${s.name}`}
            </option>
          ))}
        </ErpCombobox>

        <button
          type="button"
          className="search-trigger"
          onClick={() => setSearchOpen(true)}
          title="Бързо търсене в ERP (⌘K / Ctrl+K)"
        >
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, overflow: 'hidden', textOverflow: 'ellipsis' }}>
            <ErpIcon name="search" size={14} />
            Бързо търсене...
          </span>
        </button>

        <button
          type="button"
          className="icon-pill"
          onClick={() => setDrawer({ kind: 'notifications' })}
          title="Известия и аларми"
        >
          <ErpIcon name="bell" size={15} />
          Известия
          {unreadNotificationsCount > 0 && (
            <span className="notif-count">{unreadNotificationsCount}</span>
          )}
        </button>

        {showScopeToggle && (
          <button
            type="button"
            className={`icon-pill scope-toggle ${workTab === 'scope' ? 'active' : ''}`}
            onClick={() => setWorkTab(workTab === 'scope' ? 'work' : 'scope')}
            title={workTab === 'scope' ? 'Обратно към оперативната работа' : 'Покажи обхвата по ТЗ v7.2 за този екран'}
          >
            <ErpIcon name="clipboard" size={14} />
            {workTab === 'scope' ? '← Работа' : `Обхват по ТЗ (${scopeCount})`}
          </button>
        )}
        {busy && <span className="badge amber">Запис...</span>}

        <button
          type="button"
          className="profile-button"
          onClick={() => setDrawer({ kind: 'profile' })}
          title="Профил и активни права"
        >
          <span className="avatar">{avatarChar}</span>
          <span className="profile-copy">
            <b>{displayName}</b>
            <small>{ERP_ROLES[effectiveRole].shortName}</small>
          </span>
        </button>
      </div>
    </header>
  );
}

export function ErpSearchModal() {
  const {
    searchOpen,
    setSearchOpen,
    state,
    effectiveRole,
    setDrawer,
    setSelectedSiteId,
    navigateByTarget,
    canSeePrices,
    lockedSiteId,
  } = useErp();
  const [query, setQuery] = useState('');

  const results = useMemo(() => {
    const q = query.trim().toLowerCase();
    const out: Array<{
      group: string;
      title: string;
      sub: string;
      onSelect: () => void;
    }> = [];

    if (q) {
      const roleMenu = MENU_BY_ROLE[effectiveRole] || MENU_BY_ROLE.okd;
      let currentSec = 'Навигация';
      for (const entry of roleMenu) {
        if (typeof entry === 'string') {
          currentSec = entry;
          continue;
        }
        if (entry.children.length === 0 && entry.targetTab) {
          const validTab = normalizeTargetTab(entry.targetTab);
          if (validTab && `${entry.label} ${currentSec}`.toLowerCase().includes(q)) {
            out.push({
              group: 'Екрани',
              title: entry.label,
              sub: currentSec,
              onSelect: () => navigateByTarget(validTab),
            });
          }
        } else {
          for (const ch of entry.children) {
            const validTab = normalizeTargetTab(ch.targetTab);
            if (validTab && `${ch.label} ${entry.label} ${currentSec}`.toLowerCase().includes(q)) {
              out.push({
                group: 'Екрани',
                title: `${entry.label} · ${ch.label}`,
                sub: currentSec,
                onSelect: () => navigateByTarget(validTab),
              });
            }
          }
        }
      }
    }

    for (const s of state.sites.filter((x) => !x.archived && (!lockedSiteId || x.id === lockedSiteId))) {
      if (!q || `${s.code} ${s.name} ${s.location}`.toLowerCase().includes(q)) {
        out.push({
          group: 'Обекти',
          title: `${s.code} · ${s.name}`,
          sub: canSeePrices ? `${s.location} · Бюджет ${fmtEur(s.budgetEur)}` : s.location,
          onSelect: () => {
            setSelectedSiteId(s.id);
            setDrawer({ kind: 'site', id: s.id });
          },
        });
      }
    }

    for (const m of state.materials.filter((x) => !x.archived)) {
      if (!q || `${m.code} ${m.name}`.toLowerCase().includes(q)) {
        out.push({
          group: 'Номенклатура',
          title: `${m.code} · ${m.name}`,
          sub: canSeePrices ? `${fmtEur(m.unitPriceEur)} / ${fmtUnitBg(m.unit)}` : fmtUnitBg(m.unit),
          onSelect: () => setDrawer({ kind: 'material', id: m.id }),
        });
      }
    }

    for (const d of state.dmaAssets.filter((x) => !x.archived)) {
      if (!q || `${d.inventoryNo} ${d.name} ${d.serialNumber}`.toLowerCase().includes(q)) {
        out.push({
          group: 'Машини ДМА',
          title: `${d.inventoryNo} · ${d.name}`,
          sub: `${d.manufacturer} ${d.model} · ${d.responsiblePerson}`,
          onSelect: () => setDrawer({ kind: 'dma', id: d.id }),
        });
      }
    }

    for (const r of state.requests) {
      if (!q || `${r.code} ${r.comment}`.toLowerCase().includes(q)) {
        out.push({
          group: 'Заявки',
          title: r.code,
          sub: `${r.quantity} ${fmtUnitBg(r.unit)} · ${r.comment}`,
          onSelect: () => setDrawer({ kind: 'request', id: r.id }),
        });
      }
    }

    for (const o of state.orders) {
      if (!q || `${o.code} ${o.buyerName}`.toLowerCase().includes(q)) {
        out.push({
          group: 'Поръчки',
          title: o.code,
          sub: canSeePrices
            ? `${fmtEur(o.totalAmountEur)} · ${fmtStatusBg(o.status, 'order')}`
            : fmtStatusBg(o.status, 'order'),
          onSelect: () => setDrawer({ kind: 'order', id: o.id }),
        });
      }
    }

    if (canSeePrices) {
      for (const i of state.invoices) {
        if (!q || `${i.number}`.toLowerCase().includes(q)) {
          out.push({
            group: 'Фактури',
            title: i.number,
            sub: `${fmtEur(i.totalAmountEur)} · ${fmtStatusBg(i.threeWayMatch.status, 'invoice')}`,
            onSelect: () => setDrawer({ kind: 'invoice', id: i.id }),
          });
        }
      }
    }

    for (const g of state.gpsUnits) {
      if (!q || `${g.plateOrCode} ${g.driver} ${g.siteName}`.toLowerCase().includes(q)) {
        out.push({
          group: 'GPS автопарк',
          title: `${g.plateOrCode} · ${g.kind}`,
          sub: `${g.state} (${g.speedKmh} км/ч) · ${g.driver}`,
          onSelect: () => setDrawer({ kind: 'gps', id: g.id }),
        });
      }
    }

    return out.slice(0, 16);
  }, [query, state, effectiveRole, setSelectedSiteId, setDrawer, navigateByTarget, canSeePrices, lockedSiteId]);

  if (!searchOpen) return null;

  return (
    <div className="modal-backdrop" onClick={() => setSearchOpen(false)}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="overlay-head">
          <div style={{ display: 'flex', alignItems: 'center', gap: 9, flex: 1 }}>
            <ErpIcon name="search" size={16} />
            <input
              autoFocus
              className="input"
              style={{ flex: 1, border: 'none', boxShadow: 'none', padding: '4px 0' }}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Търси обект, материал, ДМА, заявка, камион или GPS..."
            />
          </div>
          <button type="button" className="btn btn-sm" onClick={() => setSearchOpen(false)}>
            Затвори (Esc)
          </button>
        </div>

        <div className="overlay-body" style={{ maxHeight: 420 }}>
          {results.length === 0 ? (
            <div style={{ textAlign: 'center', color: 'var(--erp-muted)', padding: 28 }}>
              Няма съвпадения за „{query}“.
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {results.map((item, i) => (
                <button
                  key={`${item.group}-${i}`}
                  type="button"
                  className="btn"
                  style={{
                    justifyContent: 'space-between',
                    textAlign: 'left',
                    padding: '10px 12px',
                    width: '100%',
                  }}
                  onClick={() => {
                    setSearchOpen(false);
                    item.onSelect();
                  }}
                >
                  <div>
                    <div style={{ fontWeight: 700, color: 'var(--erp-navy)' }}>{item.title}</div>
                    <div style={{ fontSize: 11.5, color: 'var(--erp-muted)', fontWeight: 500 }}>
                      {item.sub}
                    </div>
                  </div>
                  <span className="badge blue">{item.group}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

type LinkedDocChip = {
  tag: string;
  label: string;
  drawer: Extract<NonNullable<ErpDrawerPayload>, { id: string }>;
};

/** Build clickable 3-Way & upstream/downstream document links for any document master card. */
function buildLinkedDocumentChain(
  state: ErpStateSnapshot,
  kind: 'request' | 'order' | 'delivery' | 'invoice' | 'act19' | 'contract' | 'claim',
  id: string
): LinkedDocChip[] {
  const chips: LinkedDocChip[] = [];
  const pushUnique = (chip: LinkedDocChip) => {
    if (!chips.some((c) => c.drawer.kind === chip.drawer.kind && c.drawer.id === chip.drawer.id)) {
      chips.push(chip);
    }
  };

  if (kind === 'request') {
    const req = state.requests.find((r) => r.id === id);
    if (!req) return chips;
    const site = state.sites.find((s) => s.id === req.siteId);
    if (site) pushUnique({ tag: 'Обект', label: `${site.name} (${site.code})`, drawer: { kind: 'site', id: site.id } });
    const mat = state.materials.find((m) => m.id === req.materialId);
    if (mat) pushUnique({ tag: 'Артикул', label: mat.name, drawer: { kind: 'material', id: mat.id } });
    for (const o of state.orders.filter((ord) => ord.requestIds.includes(req.id))) {
      pushUnique({ tag: 'Поръчка', label: o.code, drawer: { kind: 'order', id: o.id } });
      for (const d of state.deliveries.filter((del) => del.orderId === o.id)) {
        pushUnique({ tag: 'Разписка', label: d.code, drawer: { kind: 'delivery', id: d.id } });
      }
      for (const inv of state.invoices.filter((i) => i.orderId === o.id)) {
        pushUnique({ tag: 'Фактура', label: inv.number, drawer: { kind: 'invoice', id: inv.id } });
      }
    }
  } else if (kind === 'order') {
    const ord = state.orders.find((o) => o.id === id);
    if (!ord) return chips;
    const sup = state.suppliers.find((s) => s.id === ord.supplierId);
    if (sup) pushUnique({ tag: 'Доставчик', label: sup.name, drawer: { kind: 'supplier', id: sup.id } });
    if (ord.contractId) {
      const con = state.contracts.find((c) => c.id === ord.contractId);
      if (con) pushUnique({ tag: 'Договор', label: con.code, drawer: { kind: 'contract', id: con.id } });
    }
    for (const rId of ord.requestIds) {
      const r = state.requests.find((x) => x.id === rId);
      if (r) pushUnique({ tag: 'Заявка', label: r.code, drawer: { kind: 'request', id: r.id } });
    }
    for (const d of state.deliveries.filter((del) => del.orderId === ord.id)) {
      pushUnique({ tag: 'Разписка', label: d.code, drawer: { kind: 'delivery', id: d.id } });
    }
    for (const inv of state.invoices.filter((i) => i.orderId === ord.id)) {
      pushUnique({ tag: 'Фактура', label: inv.number, drawer: { kind: 'invoice', id: inv.id } });
    }
  } else if (kind === 'delivery') {
    const del = state.deliveries.find((d) => d.id === id);
    if (!del) return chips;
    if (del.orderId) {
      const ord = state.orders.find((o) => o.id === del.orderId);
      if (ord) {
        pushUnique({ tag: 'Поръчка', label: ord.code, drawer: { kind: 'order', id: ord.id } });
        for (const rId of ord.requestIds) {
          const r = state.requests.find((x) => x.id === rId);
          if (r) pushUnique({ tag: 'Заявка', label: r.code, drawer: { kind: 'request', id: r.id } });
        }
      }
    }
    if (del.requestId) {
      const r = state.requests.find((x) => x.id === del.requestId);
      if (r) pushUnique({ tag: 'Заявка', label: r.code, drawer: { kind: 'request', id: r.id } });
    }
    for (const inv of state.invoices.filter((i) => i.deliveryId === del.id)) {
      pushUnique({ tag: 'Фактура', label: inv.number, drawer: { kind: 'invoice', id: inv.id } });
    }
    for (const clm of state.claims.filter((c) => c.deliveryId === del.id)) {
      pushUnique({ tag: 'Рекламация', label: clm.code, drawer: { kind: 'claim', id: clm.id } });
    }
  } else if (kind === 'invoice') {
    const inv = state.invoices.find((i) => i.id === id);
    if (!inv) return chips;
    const sup = state.suppliers.find((s) => s.id === inv.supplierId);
    if (sup) pushUnique({ tag: 'Доставчик', label: sup.name, drawer: { kind: 'supplier', id: sup.id } });
    if (inv.orderId) {
      const ord = state.orders.find((o) => o.id === inv.orderId);
      if (ord) pushUnique({ tag: 'Поръчка', label: ord.code, drawer: { kind: 'order', id: ord.id } });
    }
    if (inv.deliveryId) {
      const del = state.deliveries.find((d) => d.id === inv.deliveryId);
      if (del) pushUnique({ tag: 'Разписка', label: del.code, drawer: { kind: 'delivery', id: del.id } });
    }
    for (const alloc of inv.siteAllocations) {
      const s = state.sites.find((x) => x.id === alloc.siteId);
      if (s) pushUnique({ tag: `Обект ${alloc.pct}%`, label: `${s.name} (${s.code})`, drawer: { kind: 'site', id: s.id } });
    }
    for (const clm of state.claims.filter((c) => c.invoiceId === inv.id)) {
      pushUnique({ tag: 'Рекламация', label: clm.code, drawer: { kind: 'claim', id: clm.id } });
    }
  } else if (kind === 'claim') {
    const clm = state.claims.find((c) => c.id === id);
    if (!clm) return chips;
    const site = state.sites.find((s) => s.id === clm.siteId);
    if (site) pushUnique({ tag: 'Обект', label: `${site.name} (${site.code})`, drawer: { kind: 'site', id: site.id } });
    if (clm.deliveryId) {
      const del = state.deliveries.find((d) => d.id === clm.deliveryId);
      if (del) pushUnique({ tag: 'Разписка', label: del.code, drawer: { kind: 'delivery', id: del.id } });
    }
    if (clm.orderId) {
      const ord = state.orders.find((o) => o.id === clm.orderId);
      if (ord) pushUnique({ tag: 'Поръчка', label: ord.code, drawer: { kind: 'order', id: ord.id } });
    }
    if (clm.invoiceId) {
      const inv = state.invoices.find((i) => i.id === clm.invoiceId);
      if (inv) pushUnique({ tag: 'Фактура', label: inv.number, drawer: { kind: 'invoice', id: inv.id } });
    }
    if (clm.materialId) {
      const mat = state.materials.find((m) => m.id === clm.materialId);
      if (mat) pushUnique({ tag: 'Артикул', label: mat.name, drawer: { kind: 'material', id: mat.id } });
    }
    if (clm.subcontractorId) {
      const sub = state.subcontractors.find((s) => s.id === clm.subcontractorId);
      if (sub) pushUnique({ tag: 'Подизпълнител', label: sub.name, drawer: { kind: 'subcontractor', id: sub.id } });
    }
  } else if (kind === 'act19') {
    const act = state.act19List.find((a) => a.id === id);
    if (!act) return chips;
    const sub = state.subcontractors.find((s) => s.id === act.subcontractorId);
    if (sub) pushUnique({ tag: 'Подизпълнител', label: sub.name, drawer: { kind: 'subcontractor', id: sub.id } });
    const con = state.contracts.find((c) => c.id === act.contractId);
    if (con) pushUnique({ tag: 'Договор', label: con.code, drawer: { kind: 'contract', id: con.id } });
    const site = state.sites.find((s) => s.id === act.siteId);
    if (site) pushUnique({ tag: 'Обект', label: `${site.name} (${site.code})`, drawer: { kind: 'site', id: site.id } });
  } else if (kind === 'contract') {
    const con = state.contracts.find((c) => c.id === id);
    if (!con) return chips;
    const site = state.sites.find((s) => s.id === con.siteId);
    if (site) pushUnique({ tag: 'Обект', label: `${site.name} (${site.code})`, drawer: { kind: 'site', id: site.id } });
    const sub = state.subcontractors.find((s) => s.id === con.partnerId);
    if (sub) pushUnique({ tag: 'Подизпълнител', label: sub.name, drawer: { kind: 'subcontractor', id: sub.id } });
    const sup = state.suppliers.find((s) => s.id === con.partnerId);
    if (sup) pushUnique({ tag: 'Доставчик', label: sup.name, drawer: { kind: 'supplier', id: sup.id } });
    for (const act of state.act19List.filter((a) => a.contractId === con.id)) {
      pushUnique({ tag: 'Акт 19', label: act.code, drawer: { kind: 'act19', id: act.id } });
    }
    for (const ord of state.orders.filter((o) => o.contractId === con.id)) {
      pushUnique({ tag: 'Поръчка', label: ord.code, drawer: { kind: 'order', id: ord.id } });
    }
  }
  return chips;
}

export { filterEntityAuditLogs };

export function EntityHistoryTab({
  entityId,
  entityCode,
  auditLogs,
  onSelectAuditLog,
}: {
  entityId: string;
  entityCode?: string;
  auditLogs: ErpAuditLogEntry[];
  onSelectAuditLog?: (auditId: string) => void;
}) {
  const entries = useMemo(
    () => filterEntityAuditLogs(auditLogs, entityId, entityCode),
    [auditLogs, entityId, entityCode]
  );

  return (
    <div className="panel" style={{ padding: 14, flexShrink: 0 }}>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          marginBottom: 10,
          flexWrap: 'wrap',
          gap: 8,
        }}
      >
        <div>
          <strong style={{ fontSize: 13.5, color: '#0f294a' }}>
            Одитна история на промените ({entries.length})
          </strong>
          <div style={{ fontSize: 11.5, color: '#64748b' }}>
            Хронологичен запис на всички редакции, потребители, точни часове и стойности Преди / След
          </div>
        </div>
        <span className="badge slate">Неизтриваем журнал</span>
      </div>

      {entries.length === 0 ? (
        <div
          style={{
            padding: '22px 14px',
            textAlign: 'center',
            background: '#f8fafc',
            borderRadius: 8,
            border: '1px solid #e2e8f0',
            color: '#64748b',
            fontSize: 12.5,
          }}
        >
          Все още няма регистрирани промени в одитния журнал за този запис.
        </div>
      ) : (
        <div className="table-wrap">
          <table className="erp-table">
            <thead>
              <tr>
                <th>Дата и точен час</th>
                <th>Потребител и роля</th>
                <th>Действие</th>
                <th>Разлика (Преди → След)</th>
              </tr>
            </thead>
            <tbody>
              {entries.map((log) => {
                const roleLabel =
                  ERP_ROLES[log.effectiveRole]?.shortName || fmtStatusBg(log.effectiveRole);
                const tsFormatted = log.timestamp.slice(0, 19).replace('T', ' ');
                return (
                  <tr
                    key={log.id}
                    className={onSelectAuditLog ? 'clickable-row' : undefined}
                    onClick={() => onSelectAuditLog && onSelectAuditLog(log.id)}
                  >
                    <td style={{ whiteSpace: 'nowrap', fontSize: 11.5, fontFamily: 'monospace' }}>
                      {tsFormatted}
                    </td>
                    <td>
                      <div style={{ fontWeight: 700, fontSize: 12, color: '#0f294a' }}>
                        {log.actorName}
                      </div>
                      <div style={{ fontSize: 11, color: '#64748b' }}>{roleLabel}</div>
                    </td>
                    <td>
                      <span className="badge blue">{fmtAuditActionBg(log.action)}</span>
                    </td>
                    <td style={{ fontSize: 11.5, color: '#334155' }}>
                      <div>
                        <span style={{ color: '#64748b' }}>Преди:</span>{' '}
                        {fmtAuditSummaryBg(log.beforeSummary)}
                      </div>
                      <div style={{ fontWeight: 700, color: '#0f294a', marginTop: 2 }}>
                        <span style={{ color: '#15803d' }}>След:</span>{' '}
                        {fmtAuditSummaryBg(log.afterSummary)}
                      </div>
                      {log.reason && (
                        <div style={{ fontSize: 11, color: '#b45309', marginTop: 2 }}>
                          Причина: {log.reason}
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export function ErpGlobalDrawer() {
  const {
    drawer,
    setDrawer,
    state,
    storageUid,
    actorCtx,
    effectiveRole,
    canSeePrices,
    setSimulatedRole,
    runMutation,
    navigateByTarget,
    setSelectedSiteId,
    openDocumentEditor,
    openMachineAuditSession,
    can,
  } = useErp();

  const safeEur = (val: number) => (canSeePrices ? fmtEur(val) : 'Скрита цена');
  const roleReadOnly = Boolean(ERP_ROLES[effectiveRole]?.readOnly);

  const [matTab, setMatTab] = useState<'general' | 'stock' | 'ledger' | 'suppliers' | 'history'>('general');
  const [dmaTab, setDmaTab] = useState<'passport' | 'movements' | 'service' | 'history'>('passport');
  const [siteTab, setSiteTab] = useState<'passport' | 'kss' | 'assets' | 'schedule' | 'history'>('passport');
  const [docTab, setDocTab] = useState<'overview' | 'edit' | 'audit'>('overview');
  const [kssTab, setKssTab] = useState<'overview' | 'movements' | 'edit' | 'history'>('overview');
  const [offerTab, setOfferTab] = useState<'items' | 'terms' | 'edit' | 'history'>('items');
  const [concreteCardTab, setConcreteCardTab] = useState<'overview' | 'samples' | 'history'>('overview');
  const [rebarCardTab, setRebarCardTab] = useState<'overview' | 'balance' | 'history'>('overview');
  const [subCardTab, setSubCardTab] = useState<'overview' | 'acts' | 'contracts' | 'history'>('overview');
  const [vipCardTab, setVipCardTab] = useState<'overview' | 'history'>('overview');
  const [whCardTab, setWhCardTab] = useState<'overview' | 'edit' | 'history'>('overview');
  const [masterCardTab, setMasterCardTab] = useState<'overview' | 'history'>('overview');
  const [machinePrintOpen, setMachinePrintOpen] = useState<boolean>(false);
  const [machinePrintScope, setMachinePrintScope] = useState<'unchecked' | 'all'>('unchecked');

  // Material modal inline states
  const [editPrice, setEditPrice] = useState<string>('');
  const [editSecUnit, setEditSecUnit] = useState<string>('');
  const [editConvFactor, setEditConvFactor] = useState<string>('');
  const [editNormM2, setEditNormM2] = useState<string>('');
  const [calcSecondaryQty, setCalcSecondaryQty] = useState<string>('2');
  const [calcOpenRollUsed, setCalcOpenRollUsed] = useState<string>('120');
  const [newAlias, setNewAlias] = useState<string>('');
  const [quickActionWhId, setQuickActionWhId] = useState<string>('');
  const [quickActionMode, setQuickActionMode] = useState<'transfer' | 'issue'>('transfer');
  const [quickTargetWhId, setQuickTargetWhId] = useState<string>('WH-AV01');
  const [quickBrigadeId, setQuickBrigadeId] = useState<string>('BRG-01');
  const [quickQty, setQuickQty] = useState<string>('10');
  const [quickUsePack, setQuickUsePack] = useState<boolean>(false);

  // Document Edit states (for Request / Order / Delivery / Invoice / Act19 / Contract / Claim modals)
  const [docEditState, setDocEditState] = useState<Record<string, string>>({});
  const getMasterEditVal = (entityKey: string, field: string, fallback: string | number | undefined) => {
    const k = `${entityKey}_${field}`;
    return docEditState[k] !== undefined ? docEditState[k] : String(fallback ?? '');
  };
  const setMasterEditVal = (entityKey: string, field: string, val: string) => {
    const k = `${entityKey}_${field}`;
    setDocEditState((prev) => ({ ...prev, [k]: val }));
  };
  // Задължителен коментар при отключване на фактура с mismatch_hold (ОКД / Изп. директор)
  const [invoiceUnlockReason, setInvoiceUnlockReason] = useState<string>('');

  // DMA modal inline states
  const [dmaMoveSiteId, setDmaMoveSiteId] = useState<string>('SITE-AV01');
  const [dmaMoveToCs, setDmaMoveToCs] = useState<boolean>(false);
  const [dmaMovePerson, setDmaMovePerson] = useState<string>('Инж. П. Димитров');
  const [dmaMoveNote, setDmaMoveNote] = useState<string>('Планово пребазиране по график');
  const [dmaSrvDesc, setDmaSrvDesc] = useState<string>('');
  const [dmaSrvCost, setDmaSrvCost] = useState<string>('');
  const [dmaSrvVendor, setDmaSrvVendor] = useState<string>('Оторизиран сервиз Бош / Хилти БГ');
  const [alarmResolutionNote, setAlarmResolutionNote] = useState<string>('');
  const [approvalDecisionNote, setApprovalDecisionNote] = useState<Record<string, string>>({});
  const [approvalModalTab, setApprovalModalTab] = useState<'overview' | 'audit'>('overview');

  if (!drawer) return null;

  const close = () => setDrawer(null);

  if (drawer.kind === 'approval') {
    const { approvalKind, id } = drawer;
    const noteKey = `${approvalKind}_${id}`;
    const decisionReason = approvalDecisionNote[noteKey] ?? '';
    const setDecisionReason = (val: string) =>
      setApprovalDecisionNote((prev) => ({ ...prev, [noteKey]: val }));

    let docNumber = id;
    let docTypeLabel = 'Документ за одобрение';
    let statusBadgeLabel = 'Чака одобрение';
    let statusBadgeTone = 'amber';
    let siteObj: (typeof state.sites)[number] | undefined;
    let counterpartyLabel = '—';
    let amountPrimaryEur = 0;
    let amountBreakdownText = '';
    let submittedAt = '—';
    let submittedBy = '—';
    let deviationTitle = 'Описание на отклонението / основанието';
    let deviationBody = '—';
    const linkedChips: Array<{ label: string; onClick: () => void }> = [];
    const evidenceItems: Array<{ name: string; url?: string }> = [];
    let linkedEntityType = '';
    let canApproveThis = false;
    let approveRequiresReason = false;
    let approveButtonLabel = 'Одобри документа';
    let moduleTargetTab: 'rep_ledger' | 'wh_invoices' | 'ramp_claims' | 'sub_act19' | 'vip_main' =
      'wh_invoices';
    let onApproveAction: () => Promise<void> = async () => {};
    let onRejectAction: () => Promise<void> = async () => {};
    let isStillPending = false;

    if (approvalKind === 'invoice') {
      const inv = state.invoices.find((i) => i.id === id);
      if (!inv) return null;
      const sup = state.suppliers.find((s) => s.id === inv.supplierId);
      const ord = inv.orderId ? state.orders.find((o) => o.id === inv.orderId) : undefined;
      const del = inv.deliveryId ? state.deliveries.find((d) => d.id === inv.deliveryId) : undefined;
      const siteId = inv.siteAllocations?.[0]?.siteId || ord?.siteId || del?.siteId;
      siteObj = siteId ? state.sites.find((s) => s.id === siteId) : undefined;
      const kssLine = siteId
        ? state.kssLimits.find(
            (k) =>
              k.siteId === siteId &&
              (inv.lineItems?.some((li) => li.materialId === k.materialId) ||
                del?.materialId === k.materialId)
          )
        : undefined;

      docNumber = inv.number;
      docTypeLabel = 'Входяща фактура (Задържана при тройна сверка)';
      isStillPending =
        !inv.archived &&
        inv.threeWayMatch.status === 'mismatch_hold' &&
        inv.approvalStatus !== 'rejected';
      statusBadgeLabel =
        inv.approvalStatus === 'rejected'
          ? 'Отхвърлена'
          : isStillPending
            ? 'Задържана (Тройна сверка)'
            : 'Освободена / Одобрена';
      statusBadgeTone = inv.approvalStatus === 'rejected' || isStillPending ? 'red' : 'green';
      counterpartyLabel = sup ? `${sup.name} (ЕИК ${sup.eik})` : inv.supplierId;
      amountPrimaryEur = inv.totalAmountEur;
      const netVal = inv.netAmount ?? inv.totalAmountEur;
      const vatVal = inv.vatAmount ?? 0;
      const grossVal = inv.grossAmount ?? netVal + vatVal;
      amountBreakdownText = `ДО: ${fmtScopedEur(netVal, canSeePrices)} · ДДС: ${fmtScopedEur(vatVal, canSeePrices)} · Общо с ДДС: ${fmtScopedEur(grossVal, canSeePrices)} · Отклонение: ${fmtScopedEur(inv.threeWayMatch.varianceEur, canSeePrices)}`;
      submittedAt = inv.issuedAt;
      submittedBy = inv.aiExtracted ? 'Оператор офис (AI разчитане)' : 'Оператор офис';
      deviationTitle = 'Установено отклонение при тройна сверка (Поръчка ↔ Приемане ↔ Фактура)';
      deviationBody = `${inv.threeWayMatch.notes} (Поръчано: ${inv.threeWayMatch.orderQty} · Прието на рампа: ${inv.threeWayMatch.receiptQty} · Фактурирано: ${inv.threeWayMatch.invoiceQty})`;
      if (ord) {
        linkedChips.push({
          label: `Поръчка ${ord.code}`,
          onClick: () => setDrawer({ kind: 'order', id: ord.id }),
        });
      }
      if (del) {
        linkedChips.push({
          label: `Доставка ${del.code}`,
          onClick: () => setDrawer({ kind: 'delivery', id: del.id }),
        });
        for (const att of del.rampAttachments || []) {
          evidenceItems.push({ name: att.name, url: att.url });
        }
        for (const p of del.photoNames || []) {
          if (!evidenceItems.some((e) => e.name === p)) evidenceItems.push({ name: p });
        }
      }
      if (kssLine) {
        linkedChips.push({
          label: `КСС ${kssLine.kssCode} (${kssLine.categoryName})`,
          onClick: () => setDrawer({ kind: 'kss', id: kssLine.id }),
        });
      }
      const relClm = state.claims.find(
        (c) => c.invoiceId === inv.id || (del && c.deliveryId === del.id)
      );
      if (relClm) {
        linkedChips.push({
          label: `Рекламация ${relClm.code}`,
          onClick: () => setDrawer({ kind: 'claim', id: relClm.id }),
        });
      }
      linkedEntityType = 'invoice';
      canApproveThis =
        can('approve_invoice', 2) && (effectiveRole === 'okd' || effectiveRole === 'ceo');
      approveRequiresReason = true;
      approveButtonLabel = `Одобри и освободи (${effectiveRole === 'ceo' ? 'Изп. директор' : 'ОКД'})`;
      moduleTargetTab = 'wh_invoices';
      onApproveAction = async () => {
        const res = await runMutation(
          (eng, ctx) =>
            eng.approveInvoice(ctx, {
              invoiceId: inv.id,
              approvalStatus: 'approved',
              overrideReason: decisionReason.trim(),
            }),
          `Фактура ${inv.number} е освободена за плащане и свързаната аларма е приключена.`
        );
        if (res) close();
      };
      onRejectAction = async () => {
        const res = await runMutation(
          (eng, ctx) =>
            eng.rejectInvoice(ctx, {
              invoiceId: inv.id,
              reason: decisionReason.trim(),
            }),
          `Фактура ${inv.number} е отхвърлена и свързаната аларма е приключена.`
        );
        if (res) close();
      };
    } else if (approvalKind === 'claim') {
      const clm = state.claims.find((c) => c.id === id);
      if (!clm) return null;
      siteObj = state.sites.find((s) => s.id === clm.siteId);
      const del = clm.deliveryId ? state.deliveries.find((d) => d.id === clm.deliveryId) : undefined;
      const ord = clm.orderId
        ? state.orders.find((o) => o.id === clm.orderId)
        : del?.orderId
          ? state.orders.find((o) => o.id === del.orderId)
          : undefined;
      const inv = clm.invoiceId ? state.invoices.find((i) => i.id === clm.invoiceId) : undefined;
      const supId = clm.supplierId || del?.supplierId || ord?.supplierId || inv?.supplierId;
      const sup = supId ? state.suppliers.find((s) => s.id === supId) : undefined;
      const sub = clm.subcontractorId
        ? state.subcontractors.find((s) => s.id === clm.subcontractorId)
        : undefined;
      const matId = clm.materialId || clm.items?.[0]?.materialId;
      const mat = matId ? state.materials.find((m) => m.id === matId) : undefined;
      const kssLine = matId
        ? state.kssLimits.find((k) => k.siteId === clm.siteId && k.materialId === matId)
        : undefined;

      docNumber = clm.code;
      docTypeLabel =
        clm.kind === 'supplier_claim'
          ? 'Рекламация към доставчик'
          : clm.kind === 'brigade_damage'
            ? 'Протокол за щета / преправка'
            : 'Протокол за непредвидени СМР';
      isStillPending = clm.status === 'pending';
      statusBadgeLabel = fmtStatusBg(clm.status);
      statusBadgeTone =
        clm.status === 'pending' ? 'amber' : clm.status === 'rejected' ? 'red' : 'green';
      counterpartyLabel = sup?.name || sub?.name || 'По обект / бригада';
      amountPrimaryEur = clm.amountEur;
      amountBreakdownText = `${mat ? `${mat.code} · ${mat.name}` : 'По протокол'}${clm.qty ? ` · Количество: ${clm.qty} ${fmtUnitBg(mat?.unit || '')}` : ''} · ${clm.holdPayment ? 'Плащането е задържано' : 'Без блокиране на плащане'}`;
      submittedAt = clm.createdAt.slice(0, 16).replace('T', ' ');
      submittedBy = clm.createdBy || siteObj?.storekeeperName || siteObj?.technicalManager || 'Отдел ОКД';
      deviationTitle = 'Описание на констатираната щета / рекламация';
      deviationBody = clm.reason;

      if (inv) {
        linkedChips.push({
          label: `Фактура ${inv.number}`,
          onClick: () => setDrawer({ kind: 'invoice', id: inv.id }),
        });
      }
      if (del) {
        linkedChips.push({
          label: `Доставка ${del.code}`,
          onClick: () => setDrawer({ kind: 'delivery', id: del.id }),
        });
      }
      if (ord) {
        linkedChips.push({
          label: `Поръчка ${ord.code}`,
          onClick: () => setDrawer({ kind: 'order', id: ord.id }),
        });
      }
      if (kssLine) {
        linkedChips.push({
          label: `КСС ${kssLine.kssCode}`,
          onClick: () => setDrawer({ kind: 'kss', id: kssLine.id }),
        });
      }
      const urls = clm.photoUrls || [];
      const names =
        clm.photoNames && clm.photoNames.length > 0
          ? clm.photoNames
          : clm.photoAttachmentName
            ? [clm.photoAttachmentName]
            : [];
      names.forEach((nm, idx) => {
        evidenceItems.push({ name: nm, url: urls[idx] });
      });
      if (del?.photoNames) {
        for (const p of del.photoNames) {
          if (!evidenceItems.some((e) => e.name === p)) evidenceItems.push({ name: p });
        }
      }

      linkedEntityType = 'claim';
      canApproveThis = can('approve_claim', 1);
      approveButtonLabel = 'Одобри рекламацията';
      moduleTargetTab = 'ramp_claims';
      onApproveAction = async () => {
        const res = await runMutation(
          (eng, ctx) => eng.approveClaim(ctx, clm.id, decisionReason.trim() || undefined),
          `Рекламация ${clm.code} е одобрена и свързаната аларма е приключена.`
        );
        if (res) close();
      };
      onRejectAction = async () => {
        const res = await runMutation(
          (eng, ctx) =>
            eng.rejectClaim(ctx, {
              claimId: clm.id,
              reason: decisionReason.trim(),
            }),
          `Рекламация ${clm.code} е отхвърлена и свързаната аларма е приключена.`
        );
        if (res) close();
      };
    } else if (approvalKind === 'act19') {
      const act = state.act19List.find((a) => a.id === id);
      if (!act) return null;
      siteObj = state.sites.find((s) => s.id === act.siteId);
      const sub = state.subcontractors.find((s) => s.id === act.subcontractorId);
      const con = state.contracts.find((c) => c.id === act.contractId);
      const stg = act.stageId
        ? state.scheduleStages.find((s) => s.id === act.stageId)
        : undefined;

      docNumber = act.code;
      docTypeLabel = 'Протокол Образец 19 (Подизпълнител)';
      isStillPending = act.status === 'for_approval';
      statusBadgeLabel = fmtStatusBg(act.status);
      statusBadgeTone =
        act.status === 'for_approval' ? 'amber' : act.status === 'rejected' ? 'red' : 'green';
      counterpartyLabel = sub ? `${sub.name} (ЕИК ${sub.eik})` : act.subcontractorId;
      amountPrimaryEur = act.netPayableEur;
      amountBreakdownText = `Бруто: ${fmtScopedEur(act.grossAmountEur, canSeePrices)} · Удържани материали: −${fmtScopedEur(act.materialsDeductedEur, canSeePrices)} · Възстановен аванс: −${fmtScopedEur(act.advanceRecoveryEur, canSeePrices)} · Гаранция: −${fmtScopedEur(act.retentionAmountEur, canSeePrices)} → Нето: ${fmtScopedEur(act.netPayableEur, canSeePrices)}`;
      submittedAt = `${act.period} (${act.createdAt.slice(0, 10)})`;
      submittedBy = siteObj?.technicalManager || 'ПТО / Техн. ръководител';
      deviationTitle = 'Контрол по договор, остатък и ЗУТ документация';
      deviationBody = `Остатък по договор преди актуване: ${fmtScopedEur(act.contractRemainingBeforeEur, canSeePrices)} · ЗУТ актове: ${act.zudReady ? 'Изрядни и приложени' : 'Липсващ ЗУТ документ'} · ${act.exceedsContractLimit ? 'ВНИМАНИЕ: Надвишава договорения лимит!' : 'В рамките на договорения лимит.'}${act.notes ? ` · Бележка: ${act.notes}` : ''}`;

      if (con) {
        linkedChips.push({
          label: `Договор ${con.code}`,
          onClick: () => setDrawer({ kind: 'contract', id: con.id }),
        });
      }
      if (sub) {
        linkedChips.push({
          label: `Подизпълнител ${sub.name}`,
          onClick: () => setDrawer({ kind: 'subcontractor', id: sub.id }),
        });
      }
      if (stg) {
        linkedChips.push({
          label: `Етап график: ${stg.name}`,
          onClick: () => setDrawer({ kind: 'schedule', id: stg.id }),
        });
      }
      if (act.attachmentName) {
        evidenceItems.push({ name: act.attachmentName });
      }

      linkedEntityType = 'act19';
      canApproveThis = can('approve_act19', 8) && !act.exceedsContractLimit && act.zudReady;
      approveButtonLabel = 'Одобри Акт 19 за плащане';
      moduleTargetTab = 'sub_act19';
      onApproveAction = async () => {
        const res = await runMutation(
          (eng, ctx) => eng.approveAct19(ctx, act.id, decisionReason.trim() || undefined),
          `Протокол ${act.code} е одобрен и свързаната аларма е приключена.`
        );
        if (res) close();
      };
      onRejectAction = async () => {
        const res = await runMutation(
          (eng, ctx) =>
            eng.rejectAct19(ctx, {
              act19Id: act.id,
              reason: decisionReason.trim(),
            }),
          `Протокол ${act.code} е отхвърлен и свързаната аларма е приключена.`
        );
        if (res) close();
      };
    } else if (approvalKind === 'vip') {
      const vip = state.vipChanges.find((v) => v.id === id);
      if (!vip) return null;
      siteObj = state.sites.find((s) => s.id === vip.siteId);
      const blockedMat = vip.standardMaterialBlockedId
        ? state.materials.find((m) => m.id === vip.standardMaterialBlockedId)
        : undefined;
      const kssLine = blockedMat
        ? state.kssLimits.find((k) => k.siteId === vip.siteId && k.materialId === blockedMat.id)
        : undefined;

      docNumber = vip.code;
      docTypeLabel = 'VIP клиентска промяна и корекция на КСС лимит';
      isStillPending = vip.status === 'for_approval';
      statusBadgeLabel = fmtStatusBg(vip.status);
      statusBadgeTone =
        vip.status === 'for_approval' ? 'amber' : vip.status === 'rejected' ? 'red' : 'green';
      counterpartyLabel = `${vip.clientName} (${vip.propertyUnit})`;
      amountPrimaryEur = vip.costDeltaEur;
      amountBreakdownText = `Ценова делта по анекс: ${fmtScopedEur(vip.costDeltaEur, canSeePrices)}${blockedMat ? ` · Блокиран стандартен артикул: ${blockedMat.code} (${blockedMat.name})` : ''}`;
      submittedAt = vip.createdAt.slice(0, 16).replace('T', ' ');
      submittedBy = vip.owner || 'ПТО · Интериор';
      deviationTitle = 'Заявена клиентска промяна по имот';
      deviationBody = vip.requestedChange;

      if (kssLine) {
        linkedChips.push({
          label: `КСС ${kssLine.kssCode} (${kssLine.categoryName})`,
          onClick: () => setDrawer({ kind: 'kss', id: kssLine.id }),
        });
      }
      if (blockedMat) {
        linkedChips.push({
          label: `Артикул ${blockedMat.code}`,
          onClick: () => setDrawer({ kind: 'material', id: blockedMat.id }),
        });
      }
      if (vip.annexFileName) {
        evidenceItems.push({ name: vip.annexFileName, url: vip.annexUrl });
      }

      linkedEntityType = 'vip';
      canApproveThis = can('create_vip_change', 9);
      approveButtonLabel = 'Одобри VIP промяната';
      moduleTargetTab = 'vip_main';
      onApproveAction = async () => {
        const res = await runMutation(
          (eng, ctx) =>
            eng.approveVipChange(ctx, {
              vipId: vip.id,
              status: 'approved',
              kssReduceQty: vip.kssReducedQty,
              reason: decisionReason.trim() || undefined,
            }),
          `VIP промяна ${vip.code} е одобрена и свързаната аларма е приключена.`
        );
        if (res) close();
      };
      onRejectAction = async () => {
        const res = await runMutation(
          (eng, ctx) =>
            eng.approveVipChange(ctx, {
              vipId: vip.id,
              status: 'rejected',
              reason: decisionReason.trim(),
            }),
          `VIP промяна ${vip.code} е отхвърлена и свързаната аларма е приключена.`
        );
        if (res) close();
      };
    } else if (approvalKind === 'storno') {
      const mov = state.stockMovements.find((m) => m.id === id);
      if (!mov) return null;
      siteObj = mov.siteId ? state.sites.find((s) => s.id === mov.siteId) : undefined;
      const wh = state.warehouses.find((w) => w.id === mov.warehouseId);
      const mat = state.materials.find((m) => m.id === mov.materialId);
      const origMov = mov.reversedMovementId
        ? state.stockMovements.find((x) => x.id === mov.reversedMovementId)
        : undefined;
      const kssLine = mov.kssLimitId
        ? state.kssLimits.find((k) => k.id === mov.kssLimitId)
        : undefined;

      docNumber = mov.referenceDoc || mov.id;
      docTypeLabel = '2-степенно сторно на складово движение';
      isStillPending = mov.stornoStatus === 'pending_approval';
      statusBadgeLabel =
        mov.stornoStatus === 'pending_approval'
          ? 'Чака 2-ро одобрение'
          : mov.stornoStatus === 'rejected'
            ? 'Отхвърлено'
            : 'Одобрено';
      statusBadgeTone =
        mov.stornoStatus === 'pending_approval'
          ? 'amber'
          : mov.stornoStatus === 'rejected'
            ? 'red'
            : 'green';
      counterpartyLabel = wh?.name || mov.warehouseId;
      amountPrimaryEur = mov.totalCostEur;
      const estDelta = origMov ? -origMov.qtyDelta : mov.qtyDelta;
      amountBreakdownText = `${mat ? `${mat.code} · ${mat.name}` : mov.materialId} · Корекция: ${estDelta > 0 ? `+${estDelta}` : estDelta} ${fmtUnitBg(mat?.unit || mov.unit)} · Стойност: ${fmtScopedEur(mov.totalCostEur, canSeePrices)}`;
      submittedAt = mov.createdAt.slice(0, 16).replace('T', ' ');
      submittedBy = mov.actorName;
      deviationTitle = 'Основание за 2-степенно сторно';
      deviationBody = mov.reason;

      if (origMov) {
        linkedChips.push({
          label: `Първично движение ${origMov.referenceDoc || origMov.id}`,
          onClick: () => setDrawer({ kind: 'movement', id: origMov.id }),
        });
      }
      if (kssLine) {
        linkedChips.push({
          label: `КСС ${kssLine.kssCode}`,
          onClick: () => setDrawer({ kind: 'kss', id: kssLine.id }),
        });
      }
      linkedEntityType = 'movement';
      canApproveThis = can('approve_storno', 1);
      approveButtonLabel = 'Одобри 2-степенно сторно';
      moduleTargetTab = 'rep_ledger';
      onApproveAction = async () => {
        const res = await runMutation(
          (eng, ctx) =>
            eng.approveStornoMovement(ctx, {
              stornoMovementId: mov.id,
              approve: true,
              note: decisionReason.trim() || undefined,
            }),
          `Сторно ${docNumber} е одобрено и свързаната аларма е приключена.`
        );
        if (res) close();
      };
      onRejectAction = async () => {
        const res = await runMutation(
          (eng, ctx) =>
            eng.approveStornoMovement(ctx, {
              stornoMovementId: mov.id,
              approve: false,
              note: decisionReason.trim(),
            }),
          `Сторно ${docNumber} е отхвърлено и свързаната аларма е приключена.`
        );
        if (res) close();
      };
    }

    const linkedAlarm = state.notifications.find(
      (n) =>
        (n.entityType === linkedEntityType && n.entityId === id) ||
        (!n.entityId && docNumber && n.title.includes(docNumber))
    );
    const approvalAuditLogs = state.auditLogs.filter(
      (l) =>
        l.entityId === id ||
        (docNumber && l.entityLabel.includes(docNumber)) ||
        (linkedAlarm && l.entityId === linkedAlarm.id)
    );
    const cleanDeviationBody = sanitizeAlarmTextBg(deviationBody);
    const docOriginBadge =
      approvalKind === 'invoice'
        ? state.invoices.find((x) => x.id === id)?.recordOrigin
        : approvalKind === 'claim'
          ? state.claims.find((x) => x.id === id)?.recordOrigin
          : approvalKind === 'act19'
            ? state.act19List.find((x) => x.id === id)?.recordOrigin
            : approvalKind === 'vip'
              ? state.vipChanges.find((x) => x.id === id)?.recordOrigin
              : state.stockMovements.find((x) => x.id === id)?.recordOrigin;

    return (
      <div className="modal-backdrop" onClick={close}>
        <div
          className="modal-card erp-drawer-modal"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="erp-drawer-head">
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <span style={{ fontSize: 17, fontWeight: 800, color: '#0f294a' }}>
                  {docNumber}
                </span>
                <span className={`badge ${statusBadgeTone}`}>{statusBadgeLabel}</span>
                <span className="badge blue">Преглед преди одобрение</span>
                <OriginBadge origin={docOriginBadge} />
              </div>
              <div style={{ fontSize: 12, color: '#64748b' }}>{docTypeLabel}</div>
            </div>
            <button type="button" className="btn btn-sm" onClick={close}>
              Затвори
            </button>
          </div>

          <div className="erp-drawer-tabs" role="tablist">
            <button
              type="button"
              className={`erp-drawer-tab ${approvalModalTab === 'overview' ? 'active' : ''}`}
              onClick={() => setApprovalModalTab('overview')}
            >
              Преглед и доказателства ({evidenceItems.length})
            </button>
            <button
              type="button"
              className={`erp-drawer-tab ${approvalModalTab === 'audit' ? 'active' : ''}`}
              onClick={() => setApprovalModalTab('audit')}
            >
              История ({approvalAuditLogs.length})
            </button>
          </div>

          <div
            className="overlay-body"
            style={{
              overflowY: 'auto',
              padding: 18,
              background: '#f4f7fb',
              display: 'flex',
              flexDirection: 'column',
              gap: 14,
            }}
          >
            {approvalModalTab === 'overview' ? (
              <>
                {/* 1. Стандартна 3-колонна секция (като при Акт 19 и Картон на стоките) */}
                <div className="erp-drawer-3col">
                  <div className="erp-drawer-col">
                    <div className="erp-drawer-col-title">Документ</div>
                    <div className="erp-drawer-kv">
                      <span>Номер</span>
                      <strong>{docNumber}</strong>
                    </div>
                    <div className="erp-drawer-kv">
                      <span>Дата</span>
                      <strong>{submittedAt}</strong>
                    </div>
                    <div className="erp-drawer-kv">
                      <span>Статус</span>
                      <strong>{statusBadgeLabel}</strong>
                    </div>
                  </div>

                  <div className="erp-drawer-col">
                    <div className="erp-drawer-col-title">Локация и участници</div>
                    <div className="erp-drawer-kv">
                      <span>Контрагент</span>
                      <strong>{counterpartyLabel}</strong>
                    </div>
                    <div className="erp-drawer-kv">
                      <span>Обект</span>
                      <strong>
                        {siteObj ? `${siteObj.code} · ${siteObj.name.split('·')[0].trim()}` : 'Централен обхват'}
                      </strong>
                    </div>
                    <div className="erp-drawer-kv">
                      <span>Подател</span>
                      <strong>{submittedBy}</strong>
                    </div>
                  </div>

                  <div className="erp-drawer-col fin">
                    <div className="erp-drawer-col-title">Обобщение</div>
                    <div className="erp-drawer-kv">
                      <span>Точна сума</span>
                      <strong style={{ fontSize: 15, color: '#15803d' }}>
                        {fmtScopedEur(amountPrimaryEur, canSeePrices)}
                      </strong>
                    </div>
                    <div style={{ fontSize: 11.5, color: '#334155', lineHeight: 1.45, marginTop: 2 }}>
                      {sanitizeAlarmTextBg(amountBreakdownText)}
                    </div>
                  </div>
                </div>

                {/* 2. Свързани документи и обекти */}
                {(linkedChips.length > 0 || siteObj) && (
                  <div className="erp-drawer-col">
                    <div className="erp-drawer-col-title">Свързани документи и обекти</div>
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 2 }}>
                      {siteObj && (
                        <button
                          type="button"
                          className="btn btn-sm"
                          style={{ background: '#ffffff', fontSize: 12 }}
                          onClick={() => setDrawer({ kind: 'site', id: siteObj!.id })}
                        >
                          Обект: <strong>{siteObj.name.split('·')[0].trim()} ({siteObj.code})</strong>
                        </button>
                      )}
                      {linkedChips.map((chip, idx) => (
                        <button
                          key={idx}
                          type="button"
                          className="btn btn-sm"
                          style={{ background: '#ffffff', fontSize: 12 }}
                          onClick={chip.onClick}
                        >
                          <ErpIcon name="doc" size={12} /> {chip.label}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {/* 3. Описание на отклонението / основанието */}
                <div
                  className="erp-drawer-col"
                  style={{
                    background: '#fffbeb',
                    borderColor: '#fcd34d',
                  }}
                >
                  <div
                    className="erp-drawer-col-title"
                    style={{ color: '#92400e', borderBottomColor: '#fde68a' }}
                  >
                    {deviationTitle}
                  </div>
                  <div style={{ fontSize: 13, color: '#1e293b', lineHeight: 1.5 }}>
                    {cleanDeviationBody}
                  </div>
                </div>

                {/* 4. Прикачени доказателства / снимки и Свързана аларма от ОКД */}
                <div className="grid-2" style={{ gap: 12 }}>
                  <div className="erp-drawer-col">
                    <div className="erp-drawer-col-title">
                      Прикачени доказателства и снимки ({evidenceItems.length})
                    </div>
                    {evidenceItems.length === 0 ? (
                      <div style={{ fontSize: 12, color: '#64748b' }}>
                        Няма прикачени външни файлове към този запис.
                      </div>
                    ) : (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                        {evidenceItems.map((ev, idx) => (
                          <div
                            key={idx}
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              gap: 8,
                              padding: '6px 8px',
                              borderRadius: 6,
                              background: '#f8fafc',
                              border: '1px solid #e2e8f0',
                              fontSize: 12,
                            }}
                          >
                            <span style={{ fontWeight: 600, color: '#0f294a', wordBreak: 'break-all' }}>
                              {ev.name}
                            </span>
                            {ev.url ? (
                              <a
                                href={ev.url}
                                target="_blank"
                                rel="noreferrer"
                                className="badge blue"
                                style={{ textDecoration: 'none' }}
                              >
                                Преглед
                              </a>
                            ) : (
                              <span className="badge slate">Прикачен в досието</span>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="erp-drawer-col">
                    <div className="erp-drawer-col-title">Свързана аларма от ОКД</div>
                    {linkedAlarm ? (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          <span
                            className={`badge ${
                              linkedAlarm.resolved
                                ? 'green'
                                : linkedAlarm.tone === 'red'
                                  ? 'red'
                                  : 'amber'
                            }`}
                          >
                            {linkedAlarm.resolved
                              ? 'Приключена'
                              : linkedAlarm.tone === 'red'
                                ? 'Критична аларма'
                                : 'Внимание'}
                          </span>
                          <strong style={{ fontSize: 12.5, color: '#0f294a' }}>
                            {sanitizeAlarmTextBg(linkedAlarm.title)}
                          </strong>
                        </div>
                        <div style={{ fontSize: 12, color: '#475569' }}>
                          {sanitizeAlarmTextBg(linkedAlarm.desc)}
                        </div>
                        <div style={{ fontSize: 11.5, color: '#0b4f8a', fontWeight: 600, marginTop: 2 }}>
                          {linkedAlarm.resolved
                            ? `Приключена от ${linkedAlarm.resolvedBy || 'ОКД'}`
                            : 'При одобрение или отхвърляне тази аларма се приключва автоматично в журнала.'}
                        </div>
                      </div>
                    ) : (
                      <div style={{ fontSize: 12, color: '#64748b' }}>
                        Няма активна аларма от ОКД за този документ.
                      </div>
                    )}
                  </div>
                </div>

                {/* 5. Поле за мотив / причина преди решение */}
                {isStillPending && canApproveThis && (
                  <div className="erp-drawer-col">
                    <div className="erp-drawer-col-title">Мотив и основание за одитния журнал</div>
                    <label className="form-field" style={{ margin: 0 }}>
                      <span className="form-label">
                        Причина за решението{' '}
                        <span style={{ color: '#dc2626' }}>
                          (задължителна при отхвърляне
                          {approveRequiresReason ? ' и при отключване на фактура с отклонение' : ''})
                        </span>
                      </span>
                      <input
                        className="input"
                        placeholder="Въведете мотивирано основание за одитния журнал..."
                        value={decisionReason}
                        onChange={(e) => setDecisionReason(e.target.value)}
                      />
                    </label>
                  </div>
                )}
              </>
            ) : (
              <div className="erp-drawer-col">
                <div className="erp-drawer-col-title">Одитна следа по документа</div>
                {approvalAuditLogs.length === 0 ? (
                  <div style={{ fontSize: 12.5, color: '#64748b' }}>
                    Все още няма записани промени в одитния журнал за този документ.
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {approvalAuditLogs.map((log) => (
                      <button
                        key={log.id}
                        type="button"
                        className="btn"
                        style={{
                          justifyContent: 'space-between',
                          textAlign: 'left',
                          background: '#f8fafc',
                        }}
                        onClick={() => setDrawer({ kind: 'audit', id: log.id })}
                      >
                        <span style={{ fontSize: 12 }}>
                          <strong>{fmtAuditActionBg(log.action)}</strong> — {fmtAuditSummaryBg(log.afterSummary)}
                        </span>
                        <span className="muted" style={{ fontSize: 11, whiteSpace: 'nowrap' }}>
                          {log.actorName} · {log.timestamp.slice(0, 16).replace('T', ' ')}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="erp-drawer-footer">
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  close();
                  navigateByTarget(moduleTargetTab);
                }}
              >
                Отвори в основния модул →
              </button>
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              {isStillPending &&
                (canApproveThis ? (
                  <>
                    <button
                      type="button"
                      className="btn btn-danger-outline btn-sm"
                      disabled={!decisionReason.trim()}
                      title={
                        decisionReason.trim()
                          ? 'Отхвърли документа със запис в одитния журнал'
                          : 'Въведете задължителна причина за отхвърляне'
                      }
                      onClick={() => void onRejectAction()}
                    >
                      Отхвърли (с причина)
                    </button>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      disabled={approveRequiresReason && !decisionReason.trim()}
                      title={
                        approveRequiresReason && !decisionReason.trim()
                          ? 'Въведете задължителен мотив за отключване на задържаната фактура'
                          : approveButtonLabel
                      }
                      onClick={() => void onApproveAction()}
                      style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}
                    >
                      <ErpIcon name="check" size={14} />
                      <span>{approveButtonLabel}</span>
                    </button>
                  </>
                ) : (
                  <span className="badge slate">Само преглед (изисква права за одобрение)</span>
                ))}
              <button type="button" className="btn btn-sm" onClick={close}>
                Затвори
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (drawer.kind === 'material') {
    const mat = state.materials.find((m) => m.id === drawer.id);
    if (!mat) return null;

    const balances = state.warehouses.map((wh) => {
      const bal = state.inventory.find(
        (i) => i.warehouseId === wh.id && i.materialId === mat.id
      );
      return {
        warehouse: wh,
        qty: bal?.qty || 0,
        reservedQty: bal?.reservedQty || 0,
        unit: mat.unit,
      };
    });
    const totalQty = balances.reduce((s, b) => s + b.qty, 0);
    const totalValueEur = totalQty * mat.unitPriceEur;
    const moves = state.stockMovements.filter((mv) => mv.materialId === mat.id);
    const matOffers = state.offers.filter((o) => o.materialId === mat.id && !o.archived);
    const matHistoryLogs = filterEntityAuditLogs(state.auditLogs, mat.id, mat.code);
    const conv = mat.conversionFactor && mat.conversionFactor > 0 ? mat.conversionFactor : 1;
    const secLabel = mat.secondaryUnit || 'опак.';

    const curPrice = editPrice !== '' ? editPrice : String(mat.unitPriceEur);
    const curSecUnit = editSecUnit !== '' ? editSecUnit : mat.secondaryUnit || '';
    const curConv = editConvFactor !== '' ? editConvFactor : String(mat.conversionFactor || 1);
    const curNorm = editNormM2 !== '' ? editNormM2 : String(mat.consumptionNormPerM2 || '');
    const mKey = `mat_${mat.id}`;
    const curMatName = getMasterEditVal(mKey, 'name', mat.name);
    const curMatCode = getMasterEditVal(mKey, 'code', mat.code);
    const curMatUnit = getMasterEditVal(mKey, 'unit', mat.unit);
    const curMatMinStock = getMasterEditVal(mKey, 'minStockAlert', mat.minStockAlert);

    return (
      <div className="modal-backdrop" onClick={close}>
        <div
          className="modal-card erp-drawer-modal"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="erp-drawer-head">
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 }}>
              <EntityThumbnail
                photoUrl={mat.photoUrl}
                alt={mat.name}
                size={44}
                fallbackText={mat.code}
                icon="box"
              />
              <div style={{ display: 'flex', flexDirection: 'column', gap: 5, minWidth: 0 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <span style={{ fontSize: 17, fontWeight: 800, color: '#0f294a' }}>
                    {mat.name}
                  </span>
                  <span
                    className="badge slate"
                    style={{ fontFamily: 'monospace', fontSize: 11.5, fontWeight: 700 }}
                  >
                    {mat.code}
                  </span>
                  <span className="badge blue">{fmtStatusBg(mat.category)}</span>
                  <span className="badge green">
                    Налично: {totalQty.toLocaleString('bg-BG')} {fmtUnitBg(mat.unit)}
                    {canSeePrices ? ` (${fmtEur(totalValueEur)})` : ''}
                  </span>
                  {mat.secondaryUnit && mat.conversionFactor && (
                    <span className="badge amber">
                      {fmtPackBreakdown(totalQty, mat)}
                    </span>
                  )}
                </div>
                <div style={{ fontSize: 12, color: '#64748b' }}>
                  Картон на артикул · {mat.buyerRoleOwner}
                </div>
              </div>
            </div>
            <button type="button" className="btn btn-sm" onClick={close}>
              Затвори
            </button>
          </div>

          <div className="erp-drawer-tabs" role="tablist">
            <button
              type="button"
              className={`erp-drawer-tab ${matTab === 'general' ? 'active' : ''}`}
              onClick={() => setMatTab('general')}
            >
              Общи данни и опаковки
            </button>
            <button
              type="button"
              className={`erp-drawer-tab ${matTab === 'stock' ? 'active' : ''}`}
              onClick={() => setMatTab('stock')}
            >
              Наличности по складове ({balances.filter((b) => b.qty > 0).length})
            </button>
            <button
              type="button"
              className={`erp-drawer-tab ${matTab === 'ledger' ? 'active' : ''}`}
              onClick={() => setMatTab('ledger')}
            >
              Движения ({moves.length})
            </button>
            <button
              type="button"
              className={`erp-drawer-tab ${matTab === 'suppliers' ? 'active' : ''}`}
              onClick={() => setMatTab('suppliers')}
            >
              {canSeePrices ? `Доставчици и оферти (${matOffers.length})` : 'Речник на доставчици'}
            </button>
            <button
              type="button"
              className={`erp-drawer-tab ${matTab === 'history' ? 'active' : ''}`}
              onClick={() => setMatTab('history')}
            >
              История ({matHistoryLogs.length})
            </button>
          </div>

          <div className="overlay-body" style={{ overflowY: 'auto', padding: 18, background: '#f4f7fb' }}>
            {matTab === 'general' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                <div className="erp-drawer-kpi-strip">
                  <div className="erp-drawer-kpi-cell">
                    <div className="erp-drawer-kpi-lbl">Основна мерна единица</div>
                    <div className="erp-drawer-kpi-val">{fmtUnitBg(mat.unit, true)}</div>
                  </div>
                  <div className="erp-drawer-kpi-cell">
                    <div className="erp-drawer-kpi-lbl">Базова ед. цена (без ДДС)</div>
                    <div className="erp-drawer-kpi-val">
                      {canSeePrices ? `${fmtEur(mat.unitPriceEur)} / ${fmtUnitBg(mat.unit)}` : 'Скрита'}
                    </div>
                  </div>
                  <div className="erp-drawer-kpi-cell">
                    <div className="erp-drawer-kpi-lbl">Разходна норма (КСС)</div>
                    <div className="erp-drawer-kpi-val">
                      {mat.consumptionNormPerM2
                        ? `${mat.consumptionNormPerM2} ${fmtUnitBg(mat.unit)} / м²`
                        : 'По проектна КСС'}
                    </div>
                  </div>
                  <div className="erp-drawer-kpi-cell">
                    <div className="erp-drawer-kpi-lbl">Отговорен Баер в ПТО</div>
                    <div className="erp-drawer-kpi-val" style={{ fontSize: 13 }}>
                      {mat.buyerRoleOwner}
                    </div>
                  </div>
                </div>

                <div className="panel" style={{ padding: 16, flexShrink: 0, overflow: 'visible' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12, flexWrap: 'wrap', gap: 8 }}>
                    <div>
                      <strong style={{ fontSize: 14, color: '#0f294a' }}>
                        Двойна мерна единица и разпадане на опаковка
                      </strong>
                      <div style={{ fontSize: 12, color: '#64748b' }}>
                        Автоматично преобразуване между транспортна опаковка и основна мерна единица.
                      </div>
                    </div>
                    <span className="badge blue" style={{ fontSize: 12 }}>
                      {mat.secondaryUnit && mat.conversionFactor
                        ? fmtUnitConversionLabel(mat)
                        : `Стандартна единица: 1 ${fmtUnitBg(mat.unit)}`}
                    </span>
                  </div>

                  <div className="grid-2 erp-form-aligned" style={{ gap: 14 }}>
                    <div style={{ background: '#f8fafc', padding: 14, borderRadius: 8, border: '1px solid #cbd5e1' }}>
                      <div style={{ fontWeight: 700, fontSize: 12.5, marginBottom: 10, color: '#0f294a' }}>
                        Калкулатор за отворена опаковка / ролка
                      </div>
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                        <label className="form-field">
                          <span className="form-label">Приети ({secLabel})</span>
                          <input
                            className="input"
                            type="number"
                            value={calcSecondaryQty}
                            onChange={(e) => setCalcSecondaryQty(e.target.value)}
                          />
                        </label>
                        <label className="form-field">
                          <span className="form-label">Изписани ({fmtUnitBg(mat.unit)})</span>
                          <input
                            className="input"
                            type="number"
                            value={calcOpenRollUsed}
                            onChange={(e) => setCalcOpenRollUsed(e.target.value)}
                          />
                        </label>
                      </div>
                      <div style={{ marginTop: 12, fontSize: 12, color: 'var(--erp-text-2)', display: 'flex', flexDirection: 'column', gap: 5, background: '#fff', padding: 10, borderRadius: 7, border: '1px solid #e2e8f0' }}>
                        <div>
                          • Заприходени в основна МЕ:{' '}
                          <strong>
                            {(Number(calcSecondaryQty || 0) * conv).toLocaleString('bg-BG')} {fmtUnitBg(mat.unit)}
                          </strong>
                        </div>
                        <div>
                          • Остатък след изписване:{' '}
                          <strong style={{ color: 'var(--erp-green)' }}>
                            {Math.max(0, Number(calcSecondaryQty || 0) * conv - Number(calcOpenRollUsed || 0)).toLocaleString('bg-BG')} {fmtUnitBg(mat.unit)}
                          </strong>
                        </div>
                        {conv > 1 && (
                          <div style={{ color: 'var(--erp-cobalt-dark)', fontWeight: 700 }}>
                            • Разбивка:{' '}
                            {fmtPackBreakdown(
                              Math.max(0, Number(calcSecondaryQty || 0) * conv - Number(calcOpenRollUsed || 0)),
                              mat
                            )}
                          </div>
                        )}
                      </div>
                    </div>

                    <div style={{ background: '#f8fafc', padding: 14, borderRadius: 8, border: '1px solid #cbd5e1' }}>
                      <div style={{ fontWeight: 700, fontSize: 12.5, marginBottom: 10, color: '#0f294a' }}>
                        {canSeePrices ? 'Редакция на артикул, цена, опаковка и снимка' : 'Редакция на артикул, опаковка и снимка'}
                      </div>
                      <div style={{ marginBottom: 10 }}>
                        <EntityPhotoUploader
                          uid={storageUid}
                          folder="materials"
                          photoUrl={mat.photoUrl}
                          label={`Снимка на артикул (${mat.code})`}
                          canEdit={!roleReadOnly && can('create_material', 2)}
                          onChanged={async ({ photoUrl, photoStoragePath }) => {
                            await runMutation(
                              (eng, ctx) =>
                                eng.updateMaterialDetails(ctx, {
                                  materialId: mat.id,
                                  photoUrl,
                                  photoStoragePath,
                                }),
                              photoUrl
                                ? `Снимката на ${mat.name} е обновена.`
                                : `Снимката на ${mat.name} е премахната.`
                            );
                          }}
                        />
                      </div>
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                        <label className="form-field">
                          <span className="form-label">Наименование</span>
                          <input
                            className="input"
                            value={curMatName}
                            onChange={(e) => setMasterEditVal(mKey, 'name', e.target.value)}
                          />
                        </label>
                        <label className="form-field">
                          <span className="form-label">Код и Мярка</span>
                          <div style={{ display: 'flex', gap: 6 }}>
                            <input
                              className="input"
                              value={curMatCode}
                              onChange={(e) => setMasterEditVal(mKey, 'code', e.target.value)}
                            />
                            <input
                              className="input"
                              style={{ width: 70 }}
                              value={curMatUnit}
                              onChange={(e) => setMasterEditVal(mKey, 'unit', e.target.value)}
                            />
                          </div>
                        </label>
                        {canSeePrices && (
                          <label className="form-field">
                            <span className="form-label">Ед. цена (€/{fmtUnitBg(mat.unit)})</span>
                            <input
                              className="input"
                              type="number"
                              step="0.01"
                              value={curPrice}
                              onChange={(e) => setEditPrice(e.target.value)}
                            />
                          </label>
                        )}
                        <label className="form-field">
                          <span className="form-label">Опаковка (палет/ролка)</span>
                          <input
                            className="input"
                            value={curSecUnit}
                            placeholder="напр. макара / палет"
                            onChange={(e) => setEditSecUnit(e.target.value)}
                          />
                        </label>
                        <label className="form-field">
                          <span className="form-label">Коефициент ({fmtUnitBg(mat.unit)}/опак.)</span>
                          <input
                            className="input"
                            type="number"
                            value={curConv}
                            onChange={(e) => setEditConvFactor(e.target.value)}
                          />
                        </label>
                        <label className="form-field">
                          <span className="form-label">Норма ({fmtUnitBg(mat.unit)}/м²) / Мин. запас</span>
                          <div style={{ display: 'flex', gap: 6 }}>
                            <input
                              className="input"
                              type="number"
                              step="0.01"
                              value={curNorm}
                              onChange={(e) => setEditNormM2(e.target.value)}
                            />
                            <input
                              className="input"
                              type="number"
                              style={{ width: 75 }}
                              value={curMatMinStock}
                              onChange={(e) => setMasterEditVal(mKey, 'minStockAlert', e.target.value)}
                            />
                          </div>
                        </label>
                      </div>
                      <div style={{ marginTop: 12, display: 'flex', justifyContent: 'flex-end' }}>
                        <button
                          type="button"
                          className="btn btn-sm btn-primary"
                          onClick={() =>
                            runMutation(
                              (eng, ctx) =>
                                eng.updateMaterialDetails(ctx, {
                                  materialId: mat.id,
                                  name: curMatName,
                                  code: curMatCode,
                                  unit: curMatUnit,
                                  minStockAlert: Number(curMatMinStock || mat.minStockAlert),
                                  unitPriceEur: canSeePrices ? Number(curPrice) : mat.unitPriceEur,
                                  secondaryUnit: curSecUnit,
                                  conversionFactor: Number(curConv),
                                  consumptionNormPerM2: curNorm ? Number(curNorm) : undefined,
                                }),
                              `Обновени параметри за ${curMatName}.`
                            )
                          }
                        >
                          Запази промените
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {matTab === 'stock' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                <div className="panel" style={{ flexShrink: 0, overflow: 'visible' }}>
                  <div className="table-wrap">
                    <table className="erp-table">
                      <thead>
                        <tr>
                          <th>Склад / Обект</th>
                          <th>Тип склад</th>
                          <th>Налично</th>
                          <th>Опаковки</th>
                          <th>Резервирано</th>
                          {canSeePrices && <th>Стойност (€)</th>}
                          <th>Действие</th>
                        </tr>
                      </thead>
                      <tbody>
                        {balances.map((b) => {
                          const site = state.sites.find((s) => s.id === b.warehouse.siteId);
                          const packInfo = fmtPackBreakdown(b.qty, mat);
                          return (
                            <tr key={b.warehouse.id}>
                              <td>
                                <div style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--erp-navy)' }}>
                                  {b.warehouse.name}
                                </div>
                                <div style={{ fontSize: 11, fontFamily: 'monospace', color: 'var(--erp-muted)', fontWeight: 500 }}>
                                  {b.warehouse.code} {site ? `· ${site.name}` : ''}
                                </div>
                              </td>
                              <td>
                                <span className={`badge ${b.warehouse.type === 'buffer' ? 'amber' : b.warehouse.type === 'central' ? 'blue' : 'slate'}`}>
                                  {b.warehouse.type === 'central'
                                    ? 'Централен склад'
                                    : b.warehouse.type === 'buffer'
                                    ? 'Свободен буфер'
                                    : 'Обектов склад'}
                                </span>
                              </td>
                              <td>
                                <strong style={{ color: b.qty > 0 ? 'var(--erp-green)' : 'var(--erp-muted)', fontSize: 13.5 }}>
                                  {b.qty.toLocaleString('bg-BG')} {fmtUnitBg(mat.unit)}
                                </strong>
                              </td>
                              <td>
                                {packInfo ? (
                                  <span className="badge blue" style={{ fontSize: 11.5 }}>
                                    {packInfo}
                                  </span>
                                ) : (
                                  '-'
                                )}
                              </td>
                              <td>{b.reservedQty} {fmtUnitBg(mat.unit)}</td>
                              {canSeePrices && <td><strong>{fmtEur(b.qty * mat.unitPriceEur)}</strong></td>}
                              <td>
                                <button
                                  type="button"
                                  className="btn btn-sm btn-primary"
                                  onClick={() => {
                                    setQuickActionWhId(b.warehouse.id);
                                    setQuickTargetWhId(
                                      b.warehouse.id === 'WH-CS' ? 'WH-AV01' : 'WH-CS'
                                    );
                                  }}
                                >
                                  Бързо прехвърляне / Изписване
                                </button>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>

                {quickActionWhId && (() => {
                  const whBal = balances.find((x) => x.warehouse.id === quickActionWhId)?.qty || 0;
                  const hasPack = Boolean(mat.secondaryUnit && mat.conversionFactor && mat.conversionFactor > 0);
                  const factor = hasPack ? mat.conversionFactor! : 1;
                  const baseDelta = Number(quickQty || 0) * (quickUsePack && hasPack ? factor : 1);
                  const afterBal = Math.max(0, whBal - baseDelta);
                  return (
                    <div className="panel" style={{ padding: 14, background: '#f6f9fd', flexShrink: 0, overflow: 'visible' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10, flexWrap: 'wrap', gap: 8 }}>
                        <strong style={{ fontSize: 13.5, color: 'var(--erp-navy)' }}>
                          Бърза складова операция за {mat.name} от склад{' '}
                          {state.warehouses.find((w) => w.id === quickActionWhId)?.name}
                        </strong>
                        <div style={{ display: 'flex', gap: 6 }}>
                          <button
                            type="button"
                            className={`btn btn-sm ${quickActionMode === 'transfer' ? 'btn-primary' : ''}`}
                            onClick={() => setQuickActionMode('transfer')}
                          >
                            Вътрешен трансфер
                          </button>
                          <button
                            type="button"
                            className={`btn btn-sm ${quickActionMode === 'issue' ? 'btn-primary' : ''}`}
                            onClick={() => setQuickActionMode('issue')}
                          >
                            Изписване към бригада
                          </button>
                        </div>
                      </div>
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1.3fr auto', gap: 12, alignItems: 'end' }}>
                        {quickActionMode === 'transfer' ? (
                          <label className="form-field">
                            <span className="form-label">Към целеви склад:</span>
                            <ErpCombobox
                              className="select"
                              value={quickTargetWhId}
                              onChange={(e) => setQuickTargetWhId(e.target.value)}
                            >
                              {state.warehouses
                                .filter((w) => w.id !== quickActionWhId)
                                .map((w) => (
                                  <option key={w.id} value={w.id}>
                                    {w.name} ({w.code})
                                  </option>
                                ))}
                            </ErpCombobox>
                          </label>
                        ) : (
                          <label className="form-field">
                            <span className="form-label">Към бригада:</span>
                            <ErpCombobox
                              className="select"
                              value={quickBrigadeId}
                              onChange={(e) => setQuickBrigadeId(e.target.value)}
                            >
                              {state.brigades.map((br) => (
                                <option key={br.id} value={br.id}>
                                  {br.name} ({br.leaderName})
                                </option>
                              ))}
                            </ErpCombobox>
                          </label>
                        )}
                        <div className="form-field">
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                            <span className="form-label">
                              Количество ({quickUsePack && hasPack ? mat.secondaryUnit : fmtUnitBg(mat.unit)}):
                            </span>
                            {hasPack && (
                              <div className="tab-pills" style={{ padding: 2 }}>
                                <button
                                  type="button"
                                  className={`tab-pill ${!quickUsePack ? 'active' : ''}`}
                                  style={{ padding: '2px 8px', fontSize: 11 }}
                                  onClick={() => setQuickUsePack(false)}
                                >
                                  В {fmtUnitBg(mat.unit)}
                                </button>
                                <button
                                  type="button"
                                  className={`tab-pill ${quickUsePack ? 'active' : ''}`}
                                  style={{ padding: '2px 8px', fontSize: 11 }}
                                  onClick={() => setQuickUsePack(true)}
                                >
                                  В {mat.secondaryUnit} ({fmtUnitConversionLabel(mat)})
                                </button>
                              </div>
                            )}
                          </div>
                          <input
                            className="input"
                            type="number"
                            value={quickQty}
                            onChange={(e) => setQuickQty(e.target.value)}
                          />
                        </div>
                        <button
                          type="button"
                          className="btn btn-primary"
                          onClick={() => {
                            if (quickActionMode === 'transfer') {
                              runMutation(
                                (eng, ctx) =>
                                  eng.transferMaterial(ctx, {
                                    fromWarehouseId: quickActionWhId,
                                    toWarehouseId: quickTargetWhId,
                                    materialId: mat.id,
                                    quantity: baseDelta,
                                    reason: 'Бърз трансфер от картон на артикула',
                                  }),
                                `Прехвърлени ${baseDelta} ${fmtUnitBg(mat.unit)} ${mat.name}.`
                              );
                            } else {
                              const wh = state.warehouses.find((w) => w.id === quickActionWhId);
                              runMutation(
                                (eng, ctx) =>
                                  eng.issueMaterial(ctx, {
                                    warehouseId: quickActionWhId,
                                    siteId: wh?.siteId || 'SITE-AV01',
                                    materialId: mat.id,
                                    brigadeId: quickBrigadeId,
                                    quantity: baseDelta,
                                    reason: 'Изписване през картон на артикула',
                                  }),
                                `Изписани ${baseDelta} ${fmtUnitBg(mat.unit)} ${mat.name} към бригада.`
                              );
                            }
                          }}
                        >
                          Изпълни ({baseDelta} {fmtUnitBg(mat.unit)}{canSeePrices ? ` · ${fmtEur(baseDelta * mat.unitPriceEur)}` : ''})
                        </button>
                      </div>
                      {hasPack && (
                        <div style={{ marginTop: 10, padding: '8px 12px', borderRadius: 8, background: '#eef5fc', border: '1px solid #cfe0f5', fontSize: 12, color: 'var(--erp-navy)' }}>
                          Налично преди операцията: <strong>{whBal} {fmtUnitBg(mat.unit)}</strong> ({fmtPackBreakdown(whBal, mat)}) → След операцията ({baseDelta} {fmtUnitBg(mat.unit)}) остават: <strong>{afterBal} {fmtUnitBg(mat.unit)}</strong> ({fmtPackBreakdown(afterBal, mat)})
                        </div>
                      )}
                    </div>
                  );
                })()}
              </div>
            )}

            {matTab === 'ledger' && (
              <div className="table-wrap">
                <table className="erp-table">
                  <thead>
                    <tr>
                      <th>Дата, тип и документ</th>
                      <th>Склад и обект</th>
                      <th>Отговорник и основание</th>
                      <th>К-во и салдо</th>
                      {canSeePrices && <th>Ед. цена</th>}
                      {can('storno_movement', 1) && <th style={{ width: 92 }}>Действие</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {moves.length === 0 ? (
                      <tr>
                        <td colSpan={4 + (canSeePrices ? 1 : 0) + (can('storno_movement', 1) ? 1 : 0)} style={{ textAlign: 'center', color: 'var(--erp-muted)' }}>
                          Няма регистрирани движения за този артикул.
                        </td>
                      </tr>
                    ) : (
                      moves.map((mv) => {
                        const wh = state.warehouses.find((w) => w.id === mv.warehouseId);
                        const site = state.sites.find((s) => s.id === mv.siteId);
                        const brig = state.brigades.find((b) => b.id === mv.brigadeId);
                        return (
                          <tr key={mv.id}>
                            <td>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                <strong style={{ fontFamily: 'monospace', fontSize: 12, color: 'var(--erp-navy)' }}>
                                  {mv.referenceDoc}
                                </strong>
                                <span
                                  className={`badge ${
                                    mv.type === 'receipt' || mv.type === 'return_buffer' || mv.type === 'transfer_in'
                                      ? 'green'
                                      : mv.type === 'storno' || mv.type === 'scrap'
                                      ? 'red'
                                      : 'blue'
                                  }`}
                                >
                                  {fmtMovementTypeBg(mv.type)}
                                </span>
                              </div>
                              <div style={{ fontSize: 11, color: 'var(--erp-muted)', marginTop: 2 }}>
                                {mv.createdAt.slice(0, 16).replace('T', ' ')}
                              </div>
                            </td>
                            <td>
                              <div style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--erp-navy)' }}>
                                {wh?.name || mv.warehouseId}
                              </div>
                              {site && (
                                <div style={{ fontSize: 11, color: 'var(--erp-muted)' }}>{site.name}</div>
                              )}
                            </td>
                            <td>
                              <div style={{ fontSize: 12, fontWeight: 600 }}>
                                {brig ? brig.name : mv.actorName}
                              </div>
                              <div style={{ fontSize: 11, color: 'var(--erp-muted)' }}>{mv.reason}</div>
                            </td>
                            <td>
                              <div>
                                <strong
                                  style={{
                                    color: mv.qtyDelta >= 0 ? 'var(--erp-green)' : 'var(--erp-red)',
                                    fontSize: 13,
                                  }}
                                >
                                  {mv.qtyDelta > 0 ? `+${mv.qtyDelta}` : mv.qtyDelta} {fmtUnitBg(mv.unit)}
                                </strong>
                                <span style={{ fontSize: 11.5, color: 'var(--erp-muted)', marginLeft: 6 }}>
                                  (салдо: <strong>{mv.balanceAfter}</strong>)
                                </span>
                              </div>
                            </td>
                            {canSeePrices && (
                              <td>
                                <div style={{ fontSize: 12, fontWeight: 600 }}>
                                  {fmtEur(mv.unitCostEur)}
                                </div>
                              </td>
                            )}
                            {can('storno_movement', 1) && (
                              <td>
                                {mv.type !== 'storno' && (
                                  <button
                                    type="button"
                                    className="btn btn-sm btn-danger"
                                    onClick={() =>
                                      runMutation(
                                        (eng, ctx) =>
                                          eng.stornoMovement(ctx, {
                                            movementId: mv.id,
                                            reason: `Контролирано сторно от картон на ${mat.code}`,
                                          }),
                                        `Сторнирано движение ${mv.referenceDoc}.`
                                      )
                                    }
                                  >
                                    Сторно
                                  </button>
                                )}
                              </td>
                            )}
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            )}

            {matTab === 'suppliers' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                <div className="panel" style={{ padding: 14, flexShrink: 0, overflow: 'visible' }}>
                  <div style={{ fontWeight: 700, fontSize: 13.5, color: 'var(--erp-navy)', marginBottom: 6 }}>
                    Речник за разпознаване от фактури на доставчици
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--erp-muted)', marginBottom: 10 }}>
                    Когато доставчик фактурира артикула под различно търговско наименование, речникът автоматично го свързва с <strong>{mat.name} ({mat.code})</strong>.
                  </div>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
                    {mat.supplierMappings.length === 0 ? (
                      <span style={{ fontSize: 12, color: 'var(--erp-muted)' }}>Няма въведени синоними.</span>
                    ) : (
                      mat.supplierMappings.map((alias, idx) => (
                        <span key={idx} className="badge blue" style={{ fontSize: 12, padding: '5px 10px' }}>
                          „{alias}“ → {mat.code}
                        </span>
                      ))
                    )}
                  </div>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <input
                      className="input"
                      style={{ flex: 1 }}
                      placeholder="Въведете ново наименование от фактура на доставчик..."
                      value={newAlias}
                      onChange={(e) => setNewAlias(e.target.value)}
                    />
                    <button
                      type="button"
                      className="btn btn-primary"
                      onClick={() => {
                        if (!newAlias.trim()) return;
                        runMutation(
                          (eng, ctx) =>
                            eng.updateMaterialDetails(ctx, {
                              materialId: mat.id,
                              addSupplierMapping: newAlias.trim(),
                            }),
                          `Добавен синоним „${newAlias.trim()}“ към речника на ${mat.name}.`
                        ).then(() => setNewAlias(''));
                      }}
                    >
                      + Добави в речника
                    </button>
                  </div>
                </div>

                {canSeePrices && (
                  <div className="panel" style={{ padding: 14, flexShrink: 0, overflow: 'visible' }}>
                    <div style={{ fontWeight: 700, fontSize: 13.5, color: 'var(--erp-navy)', marginBottom: 10 }}>
                      Активни оферти от Трезора за оферти ({matOffers.length})
                    </div>
                    <div className="table-wrap">
                      <table className="erp-table">
                        <thead>
                          <tr>
                            <th>Доставчик</th>
                            <th>Офертна цена (€/{fmtUnitBg(mat.unit)})</th>
                            <th>Код на оферта</th>
                            <th>Рамкова оферта</th>
                            <th>Валидна до</th>
                            <th>Статус</th>
                          </tr>
                        </thead>
                        <tbody>
                          {matOffers.length === 0 ? (
                            <tr>
                              <td colSpan={6} style={{ textAlign: 'center', color: 'var(--erp-muted)' }}>
                                Няма активни оферти за този артикул.
                              </td>
                            </tr>
                          ) : (
                            matOffers.map((o) => {
                              const sup = state.suppliers.find((s) => s.id === o.supplierId);
                              return (
                                <tr key={o.id}>
                                  <td>
                                    <div style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--erp-navy)' }}>
                                      {sup?.name || o.supplierId}
                                    </div>
                                    <div style={{ fontSize: 11, fontFamily: 'monospace', color: 'var(--erp-muted)' }}>
                                      ЕИК: {sup?.eik || '-'}
                                    </div>
                                  </td>
                                  <td>
                                    <strong style={{ color: 'var(--erp-green)' }}>
                                      {fmtEur(o.unitPriceEur)} / {fmtUnitBg(mat.unit)}
                                    </strong>
                                  </td>
                                  <td><span style={{ fontFamily: 'monospace', fontSize: 12 }}>{o.code}</span></td>
                                  <td>{o.isFramework ? 'Рамкова' : 'Стандартна'}</td>
                                  <td>{o.validUntil}</td>
                                  <td>
                                    <span className="badge green">{fmtStatusBg(o.status)}</span>
                                  </td>
                                </tr>
                              );
                            })
                          )}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
              </div>
            )}

            {matTab === 'history' && (
              <EntityHistoryTab
                entityId={mat.id}
                entityCode={mat.code}
                auditLogs={state.auditLogs}
                onSelectAuditLog={(aId) => setDrawer({ kind: 'audit', id: aId })}
              />
            )}
          </div>
          <div className="erp-drawer-footer">
            <div style={{ fontSize: 11.5, color: '#64748b' }}>
              Номенклатурен код: <strong style={{ color: '#0f294a' }}>{mat.code}</strong>
            </div>
            <button type="button" className="btn btn-sm btn-primary" onClick={close}>
              Затвори
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (
    drawer.kind === 'request' ||
    drawer.kind === 'order' ||
    drawer.kind === 'delivery' ||
    drawer.kind === 'invoice' ||
    drawer.kind === 'act19' ||
    drawer.kind === 'contract' ||
    drawer.kind === 'claim'
  ) {
    const getEditVal = (key: string, fallback: string | number | undefined) => {
      const compositeKey = `${drawer.kind}_${drawer.id}_${key}`;
      return docEditState[compositeKey] !== undefined
        ? docEditState[compositeKey]
        : String(fallback ?? '');
    };
    const setEditVal = (key: string, val: string) => {
      const compositeKey = `${drawer.kind}_${drawer.id}_${key}`;
      setDocEditState((prev) => ({ ...prev, [compositeKey]: val }));
    };

    let docTitle = 'Документ';
    let docCode = '';
    let docStatus = '';
    let docOrigin: import('@/lib/erp/types').RecordOrigin | undefined;
    let collectionName:
      | 'erp_requests'
      | 'erp_orders'
      | 'erp_deliveries'
      | 'erp_invoices'
      | 'erp_act19'
      | 'erp_contracts'
      | 'erp_claims' = 'erp_requests';
    let linkedMaterialId: string | undefined;
    let detailsGrid: Array<{ label: string; value: React.ReactNode }> = [];
    let quickActions: React.ReactNode = null;
    let editFields: React.ReactNode = null;
    let handleSaveEdit: (() => void) | null = null;
    let isArchived = false;

    if (drawer.kind === 'request') {
      const req = state.requests.find((r) => r.id === drawer.id);
      if (!req) return null;
      const mat = state.materials.find((m) => m.id === req.materialId);
      const site = state.sites.find((s) => s.id === req.siteId);
      const brig = state.brigades.find((b) => b.id === req.brigadeId);
      const csBal =
        state.inventory.find((i) => i.warehouseId === 'WH-CS' && i.materialId === req.materialId)
          ?.qty || 0;
      const linkedOrder = state.orders.find(
        (o) => req.orderIds.includes(o.id) || o.requestIds.includes(req.id)
      );
      const linkedOrderSup = linkedOrder
        ? state.suppliers.find((s) => s.id === linkedOrder.supplierId)
        : undefined;

      docTitle = 'Заявка за материали от обект';
      docCode = req.code;
      docStatus = req.status;
      docOrigin = req.recordOrigin;
      isArchived = !!req.archived;
      collectionName = 'erp_requests';
      linkedMaterialId = req.materialId;

      detailsGrid = [
        {
          label: 'Строителен обект (За къде е)',
          value: (
            <strong>
              {site ? `${site.name} (${site.code})` : req.siteId}
            </strong>
          ),
        },
        {
          label: 'Заявител / Бригада (От кого е подадена)',
          value: (
            <strong>
              {req.requestedBy} {brig ? `· ${brig.name}` : ''}
            </strong>
          ),
        },
        {
          label: 'Дата на подаване / Необходима до дата',
          value: `${req.createdAt.slice(0, 10)} → Нужна до: ${req.neededDate}`,
        },
        {
          label: 'Заявен артикул',
          value: (
            <button
              type="button"
              className="erp-link-btn"
              onClick={() => setDrawer({ kind: 'material', id: req.materialId })}
              title="Отвори картон на артикула"
            >
              <strong>{mat?.name || req.materialId}</strong>{' '}
              <span style={{ fontFamily: 'monospace', fontSize: 11.5, color: 'var(--erp-muted)' }}>
                ({mat?.code || req.materialId})
              </span>
            </button>
          ),
        },
        {
          label: 'Заявено количество',
          value: (
            <div>
              <strong style={{ fontSize: 15, color: 'var(--erp-navy)' }}>
                {req.quantity.toLocaleString('bg-BG')} {fmtUnitBg(mat?.unit || req.unit)}
              </strong>
              {mat?.secondaryUnit && mat?.conversionFactor ? (
                <div style={{ fontSize: 11.5, color: 'var(--erp-cobalt-dark)', fontWeight: 600 }}>
                  {fmtPackBreakdown(req.quantity, mat)}
                </div>
              ) : null}
            </div>
          ),
        },
        {
          label: 'Наличност в Централен склад (WH-CS)',
          value: (
            <span style={{ fontWeight: 700, color: csBal >= req.quantity ? 'var(--erp-green)' : 'var(--erp-orange)' }}>
              {csBal.toLocaleString('bg-BG')} {fmtUnitBg(mat?.unit || req.unit)}{' '}
              {csBal >= req.quantity ? '(Достатъчна за вътрешен трансфер)' : '(Изисква поръчка към доставчик)'}
            </span>
          ),
        },
        {
          label: 'Свързана Поръчка към доставчик',
          value: linkedOrder ? (
            <button
              type="button"
              className="btn btn-sm"
              style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}
              onClick={() => setDrawer({ kind: 'order', id: linkedOrder.id })}
            >
              <ErpIcon name="link" size={13} />
              <span>{linkedOrder.code} ({linkedOrderSup?.name || linkedOrder.supplierId})</span>
            </button>
          ) : (
            'Все още няма генерирана поръчка'
          ),
        },
        {
          label: 'Коментар / Обосновка по заявката',
          value: req.comment || 'Няма въведен коментар',
        },
      ];

      const editSiteId = getEditVal('siteId', req.siteId);
      const editMaterialId = getEditVal('materialId', req.materialId);
      const editQty = getEditVal('quantity', req.quantity);
      const editNeededBy = getEditVal('neededDate', req.neededDate);
      const editRequestedBy = getEditVal('requestedBy', req.requestedBy);
      const editStatus = getEditVal('status', req.status);
      const editComment = getEditVal('comment', req.comment);

      quickActions = (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {req.status === 'new' && can('create_order', 3) && (
            <button
              type="button"
              className="btn btn-primary btn-sm"
              style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}
              onClick={() =>
                runMutation(
                  (eng, ctx) =>
                    eng.createOrder(ctx, {
                      requestIds: [req.id],
                      supplierId: state.suppliers[0]?.id || 'SUP-01',
                      siteId: req.siteId,
                      cashPurchase: false,
                      items: [
                        {
                          materialId: req.materialId,
                          quantity: req.quantity,
                          unitPriceEur: mat?.unitPriceEur || 50,
                          siteId: req.siteId,
                        },
                      ],
                    }),
                  `Генерирана е Поръчка от заявка ${req.code}.`
                )
              }
            >
              <ErpIcon name="cart" size={14} />
              <span>Генерирай Поръчка от тази заявка</span>
            </button>
          )}
          {csBal >= req.quantity && can('transfer_material', 1) && (
            <button
              type="button"
              className="btn btn-sm"
              style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}
              onClick={() => {
                const targetWh =
                  state.warehouses.find((w) => w.siteId === req.siteId)?.id || 'WH-AV01';
                runMutation(
                  (eng, ctx) =>
                    eng.transferMaterial(ctx, {
                      fromWarehouseId: 'WH-CS',
                      toWarehouseId: targetWh,
                      materialId: req.materialId,
                      quantity: req.quantity,
                      reason: `Вътрешен трансфер по заявка ${req.code}`,
                    }),
                  `Изпълнен вътрешен трансфер от ЦС по заявка ${req.code}.`
                );
              }}
            >
              <ErpIcon name="refresh" size={14} />
              <span>Изпълни чрез Вътрешен трансфер от ЦС</span>
            </button>
          )}
        </div>
      );

      editFields = (
        <div className="grid-3" style={{ gap: 10 }}>
          <label className="form-field">
            <span className="form-label">Обект:</span>
            <ErpCombobox
              className="select"
              value={editSiteId}
              onChange={(e) => setEditVal('siteId', e.target.value)}
            >
              {state.sites.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} ({s.code})
                </option>
              ))}
            </ErpCombobox>
          </label>
          <label className="form-field">
            <span className="form-label">Артикул:</span>
            <ErpCombobox
              className="select"
              value={editMaterialId}
              onChange={(e) => setEditVal('materialId', e.target.value)}
            >
              {state.materials.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name} ({m.code}) - {fmtUnitBg(m.unit)}
                </option>
              ))}
            </ErpCombobox>
          </label>
          <label className="form-field">
            <span className="form-label">Количество ({fmtUnitBg(mat?.unit || req.unit)}):</span>
            <input
              className="input"
              type="number"
              value={editQty}
              onChange={(e) => setEditVal('quantity', e.target.value)}
            />
          </label>
          <label className="form-field">
            <span className="form-label">Заявител (От кого):</span>
            <input
              className="input"
              value={editRequestedBy}
              onChange={(e) => setEditVal('requestedBy', e.target.value)}
            />
          </label>
          <label className="form-field">
            <span className="form-label">Необходима до дата:</span>
            <input
              className="input"
              type="date"
              value={editNeededBy}
              onChange={(e) => setEditVal('neededDate', e.target.value)}
            />
          </label>
          <label className="form-field">
            <span className="form-label">Статус на заявката:</span>
            <ErpCombobox
              className="select"
              value={editStatus}
              onChange={(e) => setEditVal('status', e.target.value)}
            >
              <option value="new">Нова</option>
              <option value="consolidated">Обединена</option>
              <option value="ordered">Поръчана</option>
              <option value="partially_delivered">Частично доставена</option>
              <option value="delivered">Доставена</option>
            </ErpCombobox>
          </label>
          <label className="form-field" style={{ gridColumn: '1 / -1' }}>
            <span className="form-label">Коментар / Бележка:</span>
            <input
              className="input"
              value={editComment}
              onChange={(e) => setEditVal('comment', e.target.value)}
            />
          </label>
        </div>
      );

      handleSaveEdit = () => {
        const newMat = state.materials.find((m) => m.id === editMaterialId);
        runMutation(
          (eng, ctx) =>
            eng.updateDocumentRecord(ctx, {
              collection: 'erp_requests',
              id: req.id,
              label: req.code,
              siteId: editSiteId,
              patch: {
                siteId: editSiteId,
                materialId: editMaterialId,
                unit: newMat?.unit || req.unit,
                quantity: Number(editQty) || req.quantity,
                neededDate: editNeededBy,
                requestedBy: editRequestedBy,
                status: editStatus,
                comment: editComment,
              },
            }),
          `Заявка ${req.code} е обновена успешно.`
        );
      };
    } else if (drawer.kind === 'order') {
      const ord = state.orders.find((o) => o.id === drawer.id);
      if (!ord) return null;
      const sup = state.suppliers.find((s) => s.id === ord.supplierId);
      const siteNames = (ord.siteIds && ord.siteIds.length > 0 ? ord.siteIds : [ord.siteId])
        .map((sId) => state.sites.find((x) => x.id === sId)?.name || sId)
        .join(', ');

      docTitle = 'Поръчка към доставчик';
      docCode = ord.code;
      docStatus = ord.status;
      docOrigin = ord.recordOrigin;
      isArchived = !!ord.archived;
      collectionName = 'erp_orders';
      linkedMaterialId = ord.items[0]?.materialId;

      detailsGrid = [
        { label: 'Доставчик', value: <strong>{sup?.name || ord.supplierId}</strong> },
        { label: 'Обекти в поръчката', value: siteNames || 'Централен склад' },
        { label: 'Дата на поръчката / Баер', value: `${ord.createdAt.slice(0, 10)} · ${ord.buyerName}` },
        {
          label: 'Начин на плащане',
          value: ord.cashPurchase ? 'В брой (Каса с касов бон)' : 'Банков превод',
        },
        ...(canSeePrices
          ? [
              {
                label: 'Обща стойност (без ДДС)',
                value: <strong style={{ fontSize: 15, color: 'var(--erp-navy)' }}>{fmtEur(ord.totalAmountEur)}</strong>,
              },
            ]
          : []),
        {
          label: 'Позиции в поръчката',
          value: (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              {ord.items.map((ln, idx) => {
                const m = state.materials.find((x) => x.id === ln.materialId);
                return (
                  <div key={idx} style={{ fontSize: 12.5, display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
                    <span>•</span>
                    <button
                      type="button"
                      className="erp-link-btn"
                      onClick={() => setDrawer({ kind: 'material', id: ln.materialId })}
                      title="Отвори картон на артикула"
                    >
                      <strong>{ln.materialName}</strong>
                    </button>
                    <span>({m?.code || ln.materialId}) - Поръчани:</span>
                    <strong>
                      {ln.qtyOrdered} {fmtUnitBg(ln.unit)}
                    </strong>{' '}
                    <span>
                      / Доставени: {ln.qtyDelivered} {fmtUnitBg(ln.unit)}
                      {canSeePrices ? ` × ${fmtEur(ln.unitPriceEur)}` : ''}
                    </span>
                  </div>
                );
              })}
            </div>
          ),
        },
      ];

      const editSupplierId = getEditVal('supplierId', ord.supplierId);
      const editTotalEur = getEditVal('totalAmountEur', ord.totalAmountEur);
      const editCash = getEditVal('cashPurchase', ord.cashPurchase ? 'cash' : 'bank');
      const editStatus = getEditVal('status', ord.status);

      editFields = (
        <div className="grid-4" style={{ gap: 10 }}>
          <label className="form-field">
            <span className="form-label">Доставчик:</span>
            <ErpCombobox
              className="select"
              value={editSupplierId}
              onChange={(e) => setEditVal('supplierId', e.target.value)}
            >
              {state.suppliers.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </ErpCombobox>
          </label>
          <label className="form-field">
            <span className="form-label">Обща стойност (€):</span>
            <input
              className="input"
              type="number"
              value={editTotalEur}
              onChange={(e) => setEditVal('totalAmountEur', e.target.value)}
            />
          </label>
          <label className="form-field">
            <span className="form-label">Начин на плащане:</span>
            <ErpCombobox
              className="select"
              value={editCash}
              onChange={(e) => setEditVal('cashPurchase', e.target.value)}
            >
              <option value="bank">Банков превод</option>
              <option value="cash">В брой</option>
            </ErpCombobox>
          </label>
          <label className="form-field">
            <span className="form-label">Статус:</span>
            <ErpCombobox
              className="select"
              value={editStatus}
              onChange={(e) => setEditVal('status', e.target.value)}
            >
              <option value="draft">Чернова</option>
              <option value="sent">Изпратена</option>
              <option value="partially_delivered">Частично доставена</option>
              <option value="delivered">Доставена</option>
              <option value="matched">Сверена</option>
            </ErpCombobox>
          </label>
        </div>
      );

      handleSaveEdit = () => {
        runMutation(
          (eng, ctx) =>
            eng.updateDocumentRecord(ctx, {
              collection: 'erp_orders',
              id: ord.id,
              label: ord.code,
              siteId: ord.siteId,
              patch: {
                supplierId: editSupplierId,
                totalAmountEur: Number(editTotalEur) || ord.totalAmountEur,
                cashPurchase: editCash === 'cash',
                status: editStatus,
              },
            }),
          `Поръчка ${ord.code} е обновена успешно.`
        );
      };
    } else if (drawer.kind === 'delivery') {
      const del = state.deliveries.find((d) => d.id === drawer.id);
      if (!del) return null;
      const mat = state.materials.find((m) => m.id === del.materialId);
      const sup = state.suppliers.find((s) => s.id === del.supplierId);
      const site = state.sites.find((s) => s.id === del.siteId);
      const wh = state.warehouses.find((w) => w.id === del.toWarehouseId);
      const ord = state.orders.find((o) => o.id === del.orderId);

      docTitle = 'Стокова разписка / Доставка на рампа';
      docCode = del.code;
      docStatus = del.status;
      docOrigin = del.recordOrigin;
      collectionName = 'erp_deliveries';
      linkedMaterialId = del.materialId;

      detailsGrid = [
        {
          label: 'Доставчик',
          value: sup ? (
            <button
              type="button"
              className="erp-link-btn"
              onClick={() => setDrawer({ kind: 'supplier', id: sup.id })}
            >
              <strong>{sup.name}</strong>
            </button>
          ) : (
            <strong>{del.supplierId || 'Вътрешен трансфер'}</strong>
          ),
        },
        {
          label: 'Обект / Приемащ склад',
          value: (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
              {site ? (
                <button
                  type="button"
                  className="erp-link-btn"
                  onClick={() => setDrawer({ kind: 'site', id: site.id })}
                >
                  <strong>{site.name} ({site.code})</strong>
                </button>
              ) : (
                <span>-</span>
              )}
              <span>·</span>
              {wh ? (
                <button
                  type="button"
                  className="erp-link-btn"
                  onClick={() => setDrawer({ kind: 'warehouse', id: wh.id })}
                >
                  <strong>{wh.name}</strong>
                </button>
              ) : (
                <strong>{del.toWarehouseId}</strong>
              )}
            </div>
          ),
        },
        {
          label: 'Свързана Поръчка',
          value: ord ? (
            <button
              type="button"
              className="erp-link-btn"
              onClick={() => setDrawer({ kind: 'order', id: ord.id })}
            >
              <strong>{ord.code}</strong>
            </button>
          ) : (
            del.orderId || 'Без поръчка'
          ),
        },
        {
          label: 'Артикул',
          value: (
            <button
              type="button"
              className="erp-link-btn"
              onClick={() => setDrawer({ kind: 'material', id: del.materialId })}
              title="Отвори картон на стоката"
            >
              <strong>{mat?.name || del.materialId}</strong>{' '}
              <span style={{ fontFamily: 'monospace', fontSize: 11.5 }}>
                ({mat?.code || del.materialId})
              </span>
            </button>
          ),
        },
        {
          label: 'Очаквано срещу Прието к-во',
          value: (
            <div>
              Очаквано: <strong>{del.qtyExpected} {fmtUnitBg(mat?.unit || del.unit)}</strong> → Прието:{' '}
              <strong style={{ color: 'var(--erp-green)' }}>
                {del.qtyReceived} {fmtUnitBg(mat?.unit || del.unit)}
              </strong>{' '}
              {del.hasDamage ? `(Констатирана щета: ${del.damageNotes || 'Да'})` : '(Без забележки)'}
              {mat?.secondaryUnit && mat?.conversionFactor ? (
                <div style={{ fontSize: 11.5, color: 'var(--erp-cobalt-dark)', fontWeight: 600 }}>
                  {fmtPackBreakdown(del.qtyReceived, mat)}
                </div>
              ) : null}
            </div>
          ),
        },
        {
          label: 'Камион (ANPR) / Партида',
          value: `${del.anprPlate || '-'} · Партида: ${del.batchNo}`,
        },
        {
          label: 'Приел на рампата / Време',
          value: `${del.createdBy} (${del.createdAt.slice(0, 16)})`,
        },
        {
          label: 'Сертификат & Снимки от рампата',
          value: `Сертификат: ${del.certificateAttached ? 'Приложен' : 'Липсва'} · Снимки: ${del.photoNames.length} бр.`,
        },
      ];

      const editReceivedQty = getEditVal('qtyReceived', del.qtyReceived);
      const editExpectedQty = getEditVal('qtyExpected', del.qtyExpected);
      const editTruckPlate = getEditVal('anprPlate', del.anprPlate || '');
      const editBatchNo = getEditVal('batchNo', del.batchNo);
      const editStatus = getEditVal('status', del.status);

      editFields = (
        <div className="grid-3" style={{ gap: 10 }}>
          <label className="form-field">
            <span className="form-label">Очаквано к-во ({fmtUnitBg(mat?.unit || del.unit)}):</span>
            <input
              className="input"
              type="number"
              value={editExpectedQty}
              onChange={(e) => setEditVal('qtyExpected', e.target.value)}
            />
          </label>
          <label className="form-field">
            <span className="form-label">Прието к-во ({fmtUnitBg(mat?.unit || del.unit)}):</span>
            <input
              className="input"
              type="number"
              value={editReceivedQty}
              onChange={(e) => setEditVal('qtyReceived', e.target.value)}
            />
          </label>
          <label className="form-field">
            <span className="form-label">ДКН на камион (ANPR):</span>
            <input
              className="input"
              value={editTruckPlate}
              onChange={(e) => setEditVal('anprPlate', e.target.value)}
            />
          </label>
          <label className="form-field">
            <span className="form-label">Партида №:</span>
            <input
              className="input"
              value={editBatchNo}
              onChange={(e) => setEditVal('batchNo', e.target.value)}
            />
          </label>
          <label className="form-field">
            <span className="form-label">Статус на приемане:</span>
            <ErpCombobox
              className="select"
              value={editStatus}
              onChange={(e) => setEditVal('status', e.target.value)}
            >
              <option value="draft_ramp">Чернова от рампа</option>
              <option value="pending_office">Чака офис проверка</option>
              <option value="confirmed">Потвърдена</option>
              <option value="claim_hold">Задържана (Рекламация)</option>
            </ErpCombobox>
          </label>
        </div>
      );

      handleSaveEdit = () => {
        runMutation(
          (eng, ctx) =>
            eng.updateDocumentRecord(ctx, {
              collection: 'erp_deliveries',
              id: del.id,
              label: del.code,
              siteId: del.siteId,
              patch: {
                qtyExpected: Number(editExpectedQty),
                qtyReceived: Number(editReceivedQty),
                anprPlate: editTruckPlate,
                batchNo: editBatchNo,
                status: editStatus,
              },
            }),
          `Доставка ${del.code} е обновена успешно.`
        );
      };
    } else if (drawer.kind === 'invoice') {
      const rawInv = state.invoices.find((i) => i.id === drawer.id);
      if (!rawInv) return null;
      const sup = state.suppliers.find((s) => s.id === rawInv.supplierId);
      const inv = normalizeInvoiceVat(rawInv, sup?.paymentTermsDays ?? 30);
      const ord = state.orders.find((o) => o.id === inv.orderId);
      const del = state.deliveries.find((d) => d.id === inv.deliveryId);
      const docTypeMeta = INVOICE_DOC_TYPE_META[inv.docType || '01_invoice'];
      const vatRegimeMeta = resolveTaxRegimeMeta(inv.vatRegime || '20_standard', state.settings.taxRegimes);
      const supVatNo =
        vatRegimeMeta.isExemptNoVat
          ? 'Нерегистриран по ЗДДС'
          : sup?.vatNumber || defaultVatNumberFromEik(sup?.eik) || '-';

      docTitle = 'Входяща фактура и тройна сверка (ЗДДС)';
      docCode = inv.number;
      docStatus = inv.threeWayMatch.status;
      docOrigin = inv.recordOrigin;
      isArchived = !!inv.archived;
      collectionName = 'erp_invoices';

      detailsGrid = [
        {
          label: 'Вид документ',
          value: docTypeMeta.label,
        },
        {
          label: 'Доставчик / ДДС №',
          value: sup ? (
            <span style={{ display: 'inline-flex', flexDirection: 'column', alignItems: 'flex-end', gap: 1 }}>
              <button
                type="button"
                className="erp-link-btn"
                onClick={() => setDrawer({ kind: 'supplier', id: sup.id })}
              >
                <strong>{sup.name}</strong>
              </button>
              <span style={{ fontSize: 11, color: '#64748b' }}>
                ЕИК {sup.eik} · {supVatNo}
              </span>
            </span>
          ) : (
            <strong>{inv.supplierId}</strong>
          ),
        },
        {
          label: 'Дата / Дан. събитие',
          value: `${inv.issuedAt.slice(0, 10)} / ${(inv.taxEventDate || inv.issuedAt).slice(0, 10)}`,
        },
        {
          label: 'Падеж',
          value: inv.dueDate || '-',
        },
        {
          label: 'Поръчка / Доставка',
          value: (
            <span style={{ display: 'inline-flex', flexWrap: 'wrap', gap: 4, justifyContent: 'flex-end' }}>
              {ord ? (
                <button type="button" className="erp-link-btn" onClick={() => setDrawer({ kind: 'order', id: ord.id })}>
                  <strong>{ord.code}</strong>
                </button>
              ) : (
                <span>{inv.orderId || '-'}</span>
              )}
              <span>/</span>
              {del ? (
                <button type="button" className="erp-link-btn" onClick={() => setDrawer({ kind: 'delivery', id: del.id })}>
                  <strong>{del.code}</strong>
                </button>
              ) : (
                <span>{inv.deliveryId || '-'}</span>
              )}
            </span>
          ),
        },
        {
          label: 'Обекти',
          value:
            inv.siteAllocations
              .map((sp) => {
                const st = state.sites.find((s) => s.id === sp.siteId);
                return `${st?.code ? `${st.code} · ` : ''}${st?.name || sp.siteId} (${sp.pct}%)`;
              })
              .join(', ') || '-',
        },
        {
          label: 'Оригинал',
          value: inv.physicalOriginalReceived
            ? 'Хартиен оригинал потвърден'
            : 'Оперативно по снимка (чака оригинал)',
        },
        {
          label: 'Одобрение',
          value: `${fmtStatusBg(inv.approvalStatus || 'unapproved', 'invoice')}${inv.approvedBy ? ` · ${inv.approvedBy}` : ''}`,
        },
        {
          label: 'ДДС режим',
          value: vatRegimeMeta.shortLabel,
        },
        {
          label: 'По поръчка (без ДДС)',
          value: safeEur(inv.threeWayMatch.orderAmountEur),
        },
        {
          label: 'Плащане (по Общо с ДДС)',
          value: `${fmtStatusBg(inv.paymentStatus, 'invoice')}${inv.bankBatchRef ? ` · ${inv.bankBatchRef}` : ''}`,
        },
      ];

      quickActions = (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {!inv.physicalOriginalReceived && (
            <button
              type="button"
              className="btn btn-primary btn-sm"
              style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}
              onClick={() =>
                runMutation(
                  (eng, ctx) => eng.confirmPhysicalOriginal(ctx, { invoiceId: inv.id }),
                  `Хартиеният оригинал на ${inv.number} е потвърден.`
                )
              }
            >
              <ErpIcon name="doc" size={14} />
              <span>Потвърди хартиен оригинал</span>
            </button>
          )}
          {inv.paymentStatus !== 'paid_bank' &&
            inv.threeWayMatch.status === 'matched' &&
            can('approve_invoice', 2) && (
              <>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}
                  onClick={() =>
                    runMutation(
                      (eng, ctx) =>
                        eng.approveInvoice(ctx, {
                          invoiceId: inv.id,
                          approvalStatus: 'approved',
                        }),
                      `Фактура ${inv.number} е одобрена за плащане.`
                    )
                  }
                >
                  <ErpIcon name="check" size={14} />
                  <span>Одобри за плащане</span>
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  style={{ background: '#fef2f2', borderColor: '#fca5a5', color: '#991b1b', display: 'inline-flex', alignItems: 'center', gap: 5 }}
                  onClick={() =>
                    runMutation(
                      (eng, ctx) =>
                        eng.approveInvoice(ctx, {
                          invoiceId: inv.id,
                          approvalStatus: 'urgent_approved',
                        }),
                      `Фактура ${inv.number} е маркирана като спешна за плащане.`
                    )
                  }
                >
                  <ErpIcon name="alert" size={14} />
                  <span>Спешна за плащане</span>
                </button>
              </>
            )}
          {inv.paymentStatus !== 'paid_bank' &&
            inv.threeWayMatch.status === 'mismatch_hold' &&
            can('approve_invoice', 2) &&
            (effectiveRole === 'okd' || effectiveRole === 'ceo' ? (
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                <input
                  className="input"
                  style={{ minWidth: 210, fontSize: 12 }}
                  placeholder="Задължителен коментар за одитния дневник..."
                  value={invoiceUnlockReason}
                  onChange={(e) => setInvoiceUnlockReason(e.target.value)}
                />
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}
                  disabled={!invoiceUnlockReason.trim()}
                  title={
                    invoiceUnlockReason.trim()
                      ? 'Отключи и одобри фактурата със запис в одитния дневник'
                      : 'Въведете задължителен коментар преди отключване'
                  }
                  onClick={() => {
                    const reason = invoiceUnlockReason.trim();
                    void runMutation(
                      (eng, ctx) =>
                        eng.approveInvoice(ctx, {
                          invoiceId: inv.id,
                          approvalStatus: 'approved',
                          overrideReason: reason,
                        }),
                      `Фактура ${inv.number} е отключена и одобрена за плащане.`
                    );
                    setInvoiceUnlockReason('');
                  }}
                >
                  <ErpIcon name="check" size={14} />
                  <span>Освободи задържане ({effectiveRole === 'ceo' ? 'ИД' : 'ОКД'})</span>
                </button>
              </div>
            ) : (
              <button
                type="button"
                className="btn btn-sm"
                disabled
                title="Одобрението е забранено при разминаване: Баерът може само да подаде рекламация/коментар. Отключване: само ОКД или Изп. директор."
                style={{ opacity: 0.65, cursor: 'not-allowed', display: 'inline-flex', alignItems: 'center', gap: 4 }}
              >
                <ErpIcon name="lock" size={12} />
                <span>Одобри (Блокирано: Тройна сверка - само ОКД / ИД)</span>
              </button>
            ))}
        </div>
      );

      const editInvNum = getEditVal('number', inv.number);
      const editAmount = getEditVal('totalAmountEur', inv.totalAmountEur);
      const editThreeWay = getEditVal('threeWayStatus', inv.threeWayMatch.status);
      const editPayStatus = getEditVal('paymentStatus', inv.paymentStatus);

      editFields = (
        <div className="grid-4" style={{ gap: 10 }}>
          <label className="form-field">
            <span className="form-label">Фактура №:</span>
            <input
              className="input"
              value={editInvNum}
              onChange={(e) => setEditVal('number', e.target.value)}
            />
          </label>
          <label className="form-field">
            <span className="form-label">Сума по фактура (€):</span>
            <input
              className="input"
              type="number"
              value={editAmount}
              onChange={(e) => setEditVal('totalAmountEur', e.target.value)}
            />
          </label>
          <label className="form-field">
            <span className="form-label">Статус на тройната сверка:</span>
            <ErpCombobox
              className="select"
              value={editThreeWay}
              onChange={(e) => setEditVal('threeWayStatus', e.target.value)}
            >
              <option value="matched">Тристранно съвпада</option>
              <option value="mismatch_hold">Задържана (Разлика)</option>
              <option value="pending_review">Чака преглед</option>
            </ErpCombobox>
          </label>
          <label className="form-field">
            <span className="form-label">Статус на плащане:</span>
            <ErpCombobox
              className="select"
              value={editPayStatus}
              onChange={(e) => setEditVal('paymentStatus', e.target.value)}
            >
              <option value="pending">Чака плащане / Одобрение</option>
              <option value="urgent">Спешно плащане</option>
              <option value="paid_bank">Платена по банка</option>
              <option value="blocked_claim">Блокирана (Рекламация)</option>
            </ErpCombobox>
          </label>
        </div>
      );

      handleSaveEdit = () => {
        const nextEnteredAmt = Number(editAmount) || inv.totalAmountEur;
        const vat = computeInvoiceVatBreakdown(
          nextEnteredAmt,
          inv.priceMode || state.settings.defaultInvoicePriceMode || 'excl_vat',
          inv.vatRegime || '20_standard',
          state.settings.taxRegimes
        );
        runMutation(
          (eng, ctx) =>
            eng.updateDocumentRecord(ctx, {
              collection: 'erp_invoices',
              id: inv.id,
              label: inv.number,
              patch: {
                number: editInvNum,
                totalAmountEur: vat.costingAmount,
                netAmount: vat.netAmount,
                vatAmount: vat.vatAmount,
                grossAmount: vat.grossAmount,
                vatRate: vat.vatRate,
                paymentStatus: editPayStatus,
                threeWayMatch: {
                  ...inv.threeWayMatch,
                  status: editThreeWay,
                  invoiceAmountEur: vat.costingAmount,
                },
              },
            }),
          `Фактура ${inv.number} е обновена успешно (ДО €${vat.netAmount.toFixed(2)} · ДДС €${vat.vatAmount.toFixed(2)}).`
        );
      };
    } else if (drawer.kind === 'act19') {
      const act = state.act19List.find((a) => a.id === drawer.id);
      if (!act) return null;
      const sub = state.subcontractors.find((s) => s.id === act.subcontractorId);
      const site = state.sites.find((s) => s.id === act.siteId);
      const con = state.contracts.find((c) => c.id === act.contractId);

      docTitle = 'Протокол Образец 19 (Подизпълнители)';
      docCode = act.code;
      docStatus = act.status;
      docOrigin = act.recordOrigin;
      collectionName = 'erp_act19';

      detailsGrid = [
        { label: 'Период', value: act.period },
        { label: 'Договор', value: con ? con.code : act.contractId },
        { label: 'ЗУТ готовност', value: act.zudReady ? 'Изряден' : 'Липсва ЗУТ' },
        { label: 'Подизпълнител', value: <strong>{sub?.name || act.subcontractorId}</strong> },
        { label: 'Обект', value: <strong>{site?.name || act.siteId}</strong> },
        { label: 'Скан протокол', value: act.attachmentName || 'Не е прикачен' },
        { label: 'Брутна сума', value: <strong>{safeEur(act.grossAmountEur)}</strong> },
        {
          label: 'Удръжки общо',
          value: safeEur(act.retentionAmountEur + act.materialsDeductedEur + act.advanceRecoveryEur),
        },
        {
          label: 'Нетно за плащане',
          value: (
            <strong style={{ fontSize: 15, color: '#15803d' }}>
              {safeEur(act.netPayableEur)}
            </strong>
          ),
        },
      ];

      const retentionLeftEur = Math.max(
        0,
        Math.round((act.retentionAmountEur - (act.retentionReleasedEur || 0)) * 100) / 100
      );
      quickActions =
        act.status !== 'approved' && act.status !== 'paid' ? (
          <button
            type="button"
            className="btn btn-primary btn-sm"
            style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}
            onClick={() =>
              runMutation(
                (eng, ctx) => eng.approveAct19(ctx, act.id),
                `Акт 19 (${act.code}) е одобрен.`
              )
            }
          >
            <ErpIcon name="check" size={14} />
            <span>Одобри Акт 19</span>
          </button>
        ) : retentionLeftEur > 0 ? (
          <button
            type="button"
            className="btn btn-sm"
            style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}
            title="Освобождаване на оставащата гаранционна удръжка към подизпълнителя"
            onClick={() => {
              if (
                typeof window !== 'undefined' &&
                !window.confirm(`Освобождаване на гаранция €${retentionLeftEur} по ${act.code}?`)
              ) {
                return;
              }
              void runMutation(
                (eng, ctx) =>
                  eng.releaseSubcontractorRetention(ctx, {
                    act19Id: act.id,
                    amountEur: retentionLeftEur,
                    referenceDoc: act.code,
                    reason: `Освобождаване на гаранционна удръжка по ${act.code}`,
                  }),
                `Освободена гаранция €${retentionLeftEur} по ${act.code}.`
              );
            }}
          >
            <ErpIcon name="check" size={14} />
            <span>Освободи гаранция (€{retentionLeftEur})</span>
          </button>
        ) : null;

      const editPeriod = getEditVal('period', act.period);
      const editGross = getEditVal('grossAmountEur', act.grossAmountEur);
      const editMatDed = getEditVal('materialsDeductedEur', act.materialsDeductedEur);
      const editAdvDed = getEditVal('advanceRecoveryEur', act.advanceRecoveryEur);
      const editStatus = getEditVal('status', act.status);

      editFields = (
        <div className="grid-3" style={{ gap: 10 }}>
          <label className="form-field">
            <span className="form-label">Отчетен период:</span>
            <input
              className="input"
              value={editPeriod}
              onChange={(e) => setEditVal('period', e.target.value)}
            />
          </label>
          <label className="form-field">
            <span className="form-label">Брутна сума (€):</span>
            <input
              className="input"
              type="number"
              value={editGross}
              onChange={(e) => setEditVal('grossAmountEur', e.target.value)}
            />
          </label>
          <label className="form-field">
            <span className="form-label">Удръжка материали (€):</span>
            <input
              className="input"
              type="number"
              value={editMatDed}
              onChange={(e) => setEditVal('materialsDeductedEur', e.target.value)}
            />
          </label>
          <label className="form-field">
            <span className="form-label">Приспадане аванс (€):</span>
            <input
              className="input"
              type="number"
              value={editAdvDed}
              onChange={(e) => setEditVal('advanceRecoveryEur', e.target.value)}
            />
          </label>
          <label className="form-field">
            <span className="form-label">Статус:</span>
            <ErpCombobox
              className="select"
              value={editStatus}
              onChange={(e) => setEditVal('status', e.target.value)}
            >
              <option value="checking">В проверка</option>
              <option value="for_approval">За одобрение</option>
              <option value="approved">Одобрен</option>
              <option value="paid">Изплатен</option>
            </ErpCombobox>
          </label>
        </div>
      );

      handleSaveEdit = () => {
        const gross = Number(editGross) || act.grossAmountEur;
        const matDed = Number(editMatDed) || 0;
        const advDed = Number(editAdvDed) || 0;
        const net = Math.max(0, gross - act.retentionAmountEur - matDed - advDed);
        runMutation(
          (eng, ctx) =>
            eng.updateDocumentRecord(ctx, {
              collection: 'erp_act19',
              id: act.id,
              label: act.code,
              siteId: act.siteId,
              patch: {
                period: editPeriod,
                grossAmountEur: gross,
                materialsDeductedEur: matDed,
                advanceRecoveryEur: advDed,
                netPayableEur: net,
                status: editStatus,
              },
            }),
          `Акт 19 (${act.code}) е обновен успешно.`
        );
      };
    } else if (drawer.kind === 'contract') {
      const con = state.contracts.find((c) => c.id === drawer.id);
      if (!con) return null;
      const site = state.sites.find((s) => s.id === con.siteId);
      docTitle =
        con.kind === 'supplier_framework'
          ? 'Рамков договор с доставчик'
          : con.kind === 'subcontractor_act19'
            ? 'Договор с подизпълнител (Акт 19)'
            : 'Клиентски анекс (VIP)';
      docCode = con.code;
      docStatus = con.status;
      docOrigin = con.recordOrigin;
      isArchived = !!con.archived;
      collectionName = 'erp_contracts';

      detailsGrid = [
        { label: 'Предмет', value: con.title },
        { label: 'Валидност', value: `${con.startDate} → ${con.endDate}` },
        { label: 'Отговорник', value: con.responsiblePerson || 'ОКД / ПТО' },
        { label: 'Контрагент', value: <strong>{con.partnerName}</strong> },
        { label: 'Обект', value: <strong>{site?.name || con.siteId}</strong> },
        {
          label: 'Подписан скан',
          value: con.signedScanName ? (
            <span className="badge green">{con.signedScanName}</span>
          ) : (
            <span className="badge amber">Не е прикачен</span>
          ),
        },
        { label: 'Договорена стойност', value: <strong style={{ fontSize: 15, color: '#0f294a' }}>{safeEur(con.totalValueEur)}</strong> },
        {
          label: con.kind === 'supplier_framework' ? 'Ретро-бонус / Срок' : 'Аванс / Гаранция',
          value:
            con.kind === 'supplier_framework'
              ? `${con.retroBonusPct ?? 0}% · ${con.paymentTermsDays ?? 30} дни`
              : `${safeEur(con.advancePaidEur)} · ${con.retentionPct}% гар.`,
        },
        {
          label: 'Позиции / Приложения',
          value: `${con.items?.length || 0} поз. · ${con.attachments?.length || (con.signedScanName ? 1 : 0)} файла`,
        },
      ];

      quickActions = can('create_contract', 8) ? (
        <label className="btn btn-primary btn-sm" style={{ cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 5 }}>
          <ErpIcon name="doc" size={14} />
          <span>{con.signedScanName ? 'Прикачи нов анекс / файл' : '+ Качи договор / файл'}</span>
          <input
            type="file"
            accept={ACCEPT_ALL_BUSINESS_DOCS}
            style={{ display: 'none' }}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (!f) return;
              void (async () => {
                let uploadedUrl: string | undefined;
                let storagePath: string | undefined;
                if (storageUid) {
                  try {
                    const up = await uploadErpEvidencePhoto({ uid: storageUid, folder: 'contracts', file: f });
                    uploadedUrl = up.downloadUrl;
                    storagePath = up.storagePath;
                  } catch {
                    // Fallback to metadata-only record if offline/demo
                  }
                }
                await runMutation(
                  (eng, ctx) =>
                    eng.attachContractScan(ctx, {
                      contractId: con.id,
                      fileName: f.name,
                      kind: con.signedScanName ? 'annex' : 'signed_contract',
                      url: uploadedUrl,
                      storagePath,
                    }),
                  uploadedUrl
                    ? `Файлът ${f.name} е качен постоянно към договор ${con.code}.`
                    : `Файлът ${f.name} е прикачен към договор ${con.code}.`
                );
              })();
              e.target.value = '';
            }}
          />
        </label>
      ) : null;

      const editTitle = getEditVal('title', con.title);
      const editValEur = getEditVal('totalValueEur', con.totalValueEur);
      const editRetPct = getEditVal('retentionPct', con.retentionPct);
      const editEndDate = getEditVal('endDate', con.endDate);
      const editStatus = getEditVal('status', con.status);

      editFields = (
        <div className="grid-3" style={{ gap: 10 }}>
          <label className="form-field" style={{ gridColumn: '1 / -1' }}>
            <span className="form-label">Предмет на договора:</span>
            <input
              className="input"
              value={editTitle}
              onChange={(e) => setEditVal('title', e.target.value)}
            />
          </label>
          <label className="form-field">
            <span className="form-label">Стойност на договора (€):</span>
            <input
              className="input"
              type="number"
              value={editValEur}
              onChange={(e) => setEditVal('totalValueEur', e.target.value)}
            />
          </label>
          <label className="form-field">
            <span className="form-label">Гаранционна удръжка (%):</span>
            <input
              className="input"
              type="number"
              value={editRetPct}
              onChange={(e) => setEditVal('retentionPct', e.target.value)}
            />
          </label>
          <label className="form-field">
            <span className="form-label">Краен срок:</span>
            <input
              className="input"
              type="date"
              value={editEndDate}
              onChange={(e) => setEditVal('endDate', e.target.value)}
            />
          </label>
          <label className="form-field">
            <span className="form-label">Статус:</span>
            <ErpCombobox
              className="select"
              value={editStatus}
              onChange={(e) => setEditVal('status', e.target.value)}
            >
              <option value="active">Активен</option>
              <option value="negotiation">В преговори</option>
              <option value="completed">Приключен</option>
            </ErpCombobox>
          </label>
        </div>
      );

      handleSaveEdit = () => {
        runMutation(
          (eng, ctx) =>
            eng.updateDocumentRecord(ctx, {
              collection: 'erp_contracts',
              id: con.id,
              label: con.code,
              siteId: con.siteId,
              patch: {
                title: editTitle,
                totalValueEur: Number(editValEur) || con.totalValueEur,
                retentionPct: Number(editRetPct) || con.retentionPct,
                endDate: editEndDate,
                status: editStatus,
              },
            }),
          `Договор ${con.code} е обновен успешно.`
        );
      };
    } else if (drawer.kind === 'claim') {
      const clm = state.claims.find((c) => c.id === drawer.id);
      if (!clm) return null;
      const site = state.sites.find((s) => s.id === clm.siteId);
      const wh = clm.warehouseId ? state.warehouses.find((w) => w.id === clm.warehouseId) : undefined;
      const sub = state.subcontractors.find((s) => s.id === clm.subcontractorId);
      const brig = state.brigades.find((b) => b.id === clm.brigadeId);
      const clmOrd = clm.orderId ? state.orders.find((o) => o.id === clm.orderId) : undefined;
      const clmDel = clm.deliveryId ? state.deliveries.find((d) => d.id === clm.deliveryId) : undefined;
      const clmInv = clm.invoiceId
        ? state.invoices.find((i) => i.id === clm.invoiceId)
        : state.invoices.find((i) => clm.reason.includes(i.number));
      const clmSupId = clm.supplierId || clmOrd?.supplierId || clmDel?.supplierId || clmInv?.supplierId;
      const clmSup = clmSupId ? state.suppliers.find((s) => s.id === clmSupId) : undefined;
      const creatorAudit = state.auditLogs.find(
        (a) => a.entityId === clm.id || a.entityLabel.includes(clm.code)
      );
      const authorLabel =
        clm.createdBy ||
        creatorAudit?.actorName ||
        clm.assignedBuyerName ||
        site?.technicalManager ||
        'Служител ОКД / ПТО';
      const settlementLabel =
        clm.resolutionType === 'replacement'
          ? 'Замяна на стока'
          : clm.resolutionType === 'deduction'
            ? 'Удръжка от Акт 19'
            : 'Кредитно известие';

      docTitle =
        clm.subMode === 'scrap'
          ? 'Протокол за брак / фира'
          : clm.kind === 'supplier_claim'
            ? 'Рекламация към доставчик'
            : clm.kind === 'brigade_damage'
              ? 'Протокол за щета / преправка'
              : 'Протокол за непредвидени СМР';
      docCode = clm.code;
      docStatus = clm.status;
      docOrigin = clm.recordOrigin;
      collectionName = 'erp_claims';
      linkedMaterialId = clm.materialId || clm.items?.[0]?.materialId;

      detailsGrid = [
        { label: 'Дата и час', value: clm.createdAt.slice(0, 16).replace('T', ' ') },
        { label: 'Съставил', value: <strong>{authorLabel}</strong> },
        {
          label: 'Одобрил / Резолюция',
          value: clm.resolvedBy ? `${clm.resolvedBy} (${clm.resolvedAt?.slice(0, 10) || ''})` : 'Чака решение',
        },
        {
          label: 'Строителен обект',
          value: site ? (
            <button type="button" className="erp-link-btn" onClick={() => setDrawer({ kind: 'site', id: site.id })}>
              <strong>{site.name}</strong>
            </button>
          ) : (
            <strong>{clm.siteId}</strong>
          ),
        },
        {
          label: 'Контрагент / Бригада',
          value: clmSup ? (
            <button type="button" className="erp-link-btn" onClick={() => setDrawer({ kind: 'supplier', id: clmSup.id })}>
              <strong>{clmSup.name}</strong>
            </button>
          ) : sub ? (
            <button type="button" className="erp-link-btn" onClick={() => setDrawer({ kind: 'subcontractor', id: sub.id })}>
              <strong>{sub.name}</strong>
            </button>
          ) : (
            <strong>{brig?.name || 'По доставчик / обект'}</strong>
          ),
        },
        {
          label: 'Свързан документ',
          value: clmInv ? (
            <button type="button" className="erp-link-btn" onClick={() => setDrawer({ kind: 'invoice', id: clmInv.id })}>
              <strong>Фактура {clmInv.number}</strong>
            </button>
          ) : clmDel ? (
            <button type="button" className="erp-link-btn" onClick={() => setDrawer({ kind: 'delivery', id: clmDel.id })}>
              <strong>Доставка {clmDel.code}</strong>
            </button>
          ) : clmOrd ? (
            <button type="button" className="erp-link-btn" onClick={() => setDrawer({ kind: 'order', id: clmOrd.id })}>
              <strong>Поръчка {clmOrd.code}</strong>
            </button>
          ) : wh ? (
            wh.name
          ) : (
            'Общ протокол'
          ),
        },
        {
          label: clm.subMode === 'scrap' ? 'Себестойност брак' : 'Сума претенция',
          value: <strong style={{ color: '#dc2626', fontSize: 16 }}>{fmtScopedEur(clm.amountEur, canSeePrices)}</strong>,
        },
        {
          label: 'Уреждане / Плащане',
          value: clm.subMode === 'scrap'
            ? 'Отписване от склад'
            : `${settlementLabel} · ${clm.holdPayment ? 'Плащане задържано' : 'Активно'}`,
        },
        {
          label: 'Позиции / Снимки',
          value: `${clm.items?.length || (clm.materialId ? 1 : 0)} поз. · ${clm.photoNames?.length || (clm.photoAttachmentName ? 1 : 0)} снимки`,
        },
      ];

      quickActions =
        clm.status === 'pending' ? (
          <button
            type="button"
            className="btn btn-primary btn-sm"
            style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}
            onClick={() =>
              runMutation(
                (eng, ctx) => eng.approveClaim(ctx, clm.id),
                `Рекламация ${clm.code} е одобрена от ОКД.`
              )
            }
          >
            <ErpIcon name="check" size={14} />
            <span>Одобри рекламацията (ОКД)</span>
          </button>
        ) : null;

      const editReason = getEditVal('reason', clm.reason);
      const editAmt = getEditVal('amountEur', clm.amountEur);
      const editStatus = getEditVal('status', clm.status);

      editFields = (
        <div className="grid-3" style={{ gap: 10 }}>
          <label className="form-field" style={{ gridColumn: '1 / -1' }}>
            <span className="form-label">Описание на рекламацията / забележката:</span>
            <input
              className="input"
              value={editReason}
              onChange={(e) => setEditVal('reason', e.target.value)}
            />
          </label>
          <label className="form-field">
            <span className="form-label">Сума на претенцията (€):</span>
            <input
              className="input"
              type="number"
              value={editAmt}
              onChange={(e) => setEditVal('amountEur', e.target.value)}
            />
          </label>
          <label className="form-field">
            <span className="form-label">Статус:</span>
            <ErpCombobox
              className="select"
              value={editStatus}
              onChange={(e) => setEditVal('status', e.target.value)}
            >
              <option value="pending">Чака одобрение</option>
              <option value="approved">Одобрена / Удържана</option>
              <option value="resolved">Приключена / Възстановена</option>
              <option value="rejected">Отхвърлена</option>
            </ErpCombobox>
          </label>
        </div>
      );

      handleSaveEdit = () => {
        runMutation(
          (eng, ctx) =>
            eng.updateDocumentRecord(ctx, {
              collection: 'erp_claims',
              id: clm.id,
              label: clm.code,
              siteId: clm.siteId,
              patch: {
                reason: editReason,
                amountEur: Number(editAmt) || clm.amountEur,
                status: editStatus,
              },
            }),
          `Документ ${clm.code} е обновен успешно.`
        );
      };
    }

    // Resolve 3-Way Chain & clickable line items + proof attachments for the active document
    const currentInv =
      drawer.kind === 'invoice'
        ? state.invoices.find((i) => i.id === drawer.id)
        : drawer.kind === 'delivery'
          ? state.invoices.find((i) => i.deliveryId === drawer.id)
          : drawer.kind === 'order'
            ? state.invoices.find((i) => i.orderId === drawer.id)
            : undefined;
    const currentDel =
      drawer.kind === 'delivery'
        ? state.deliveries.find((d) => d.id === drawer.id)
        : currentInv?.deliveryId
          ? state.deliveries.find((d) => d.id === currentInv.deliveryId)
          : drawer.kind === 'order'
            ? state.deliveries.find((d) => d.orderId === drawer.id)
            : undefined;
    const currentOrd =
      drawer.kind === 'order'
        ? state.orders.find((o) => o.id === drawer.id)
        : currentInv?.orderId
          ? state.orders.find((o) => o.id === currentInv.orderId)
          : currentDel?.orderId
            ? state.orders.find((o) => o.id === currentDel.orderId)
            : drawer.kind === 'request'
              ? state.orders.find(
                  (o) =>
                    o.requestIds.includes(drawer.id) ||
                    state.requests
                      .find((r) => r.id === drawer.id)
                      ?.orderIds.includes(o.id)
                )
              : undefined;
    const currentReq =
      drawer.kind === 'request'
        ? state.requests.find((r) => r.id === drawer.id)
        : currentOrd?.requestIds?.[0]
          ? state.requests.find((r) => r.id === currentOrd.requestIds[0])
          : undefined;

    const docLogs = state.auditLogs
      .filter((a) => a.entityId === drawer.id || (docCode && a.entityLabel.includes(docCode)))
      .slice(0, 10);
    const linkedDocs = buildLinkedDocumentChain(state, drawer.kind, drawer.id);

    const deliveryMovement =
      currentDel
        ? state.stockMovements.find(
            (m) =>
              (m.deliveryId === currentDel.id || m.referenceDoc === currentDel.code) &&
              m.type !== 'storno' &&
              !state.stockMovements.some((rev) => rev.reversedMovementId === m.id)
          )
        : undefined;

    // Build clickable document line items across order / invoice / delivery / transfer / request / claim / contract / act19
    const docLineRows: Array<{
      key: string;
      materialId?: string;
      name: string;
      code: string;
      qtyLabel: string;
      priceLabel: string;
      totalLabel: string;
      note?: string;
    }> = [];
    if (drawer.kind === 'invoice' && currentInv) {
      if (currentInv.lineItems && currentInv.lineItems.length > 0) {
        currentInv.lineItems.forEach((it, i) => {
          const mat = state.materials.find((m) => m.id === it.materialId);
          docLineRows.push({
            key: `inv-it-${i}`,
            materialId: it.materialId,
            name: it.materialName || mat?.name || it.materialId,
            code: mat?.code || it.materialId,
            qtyLabel: `ПОР ${it.orderedQty} / Рампа ${it.receivedQty} / Факт ${it.invoicedQty} ${fmtUnitBg(it.unit)}`,
            priceLabel: safeEur(it.unitPriceEur),
            totalLabel: safeEur(it.totalEur),
          });
        });
      } else if (currentOrd && currentOrd.items.length > 0) {
        currentOrd.items.forEach((it, i) => {
          const mat = state.materials.find((m) => m.id === it.materialId);
          docLineRows.push({
            key: `inv-ord-it-${i}`,
            materialId: it.materialId,
            name: it.materialName || mat?.name || it.materialId,
            code: mat?.code || it.materialId,
            qtyLabel: `${it.qtyOrdered} ${fmtUnitBg(it.unit)} (по поръчка ${currentOrd.code})`,
            priceLabel: safeEur(it.unitPriceEur),
            totalLabel: safeEur(Math.round(it.qtyOrdered * it.unitPriceEur)),
          });
        });
      } else if (currentDel) {
        getDocumentLines(currentDel, state.materials).forEach((it, i) => {
          const mat = state.materials.find((m) => m.id === it.materialId);
          const qty = it.qtyReceived ?? it.qtyOrdered ?? 0;
          docLineRows.push({
            key: `inv-del-it-${i}`,
            materialId: it.materialId,
            name: it.materialName || mat?.name || it.materialId,
            code: it.code || mat?.code || it.materialId,
            qtyLabel: `${qty} ${fmtUnitBg(mat?.unit || it.unit)} (по доставка ${currentDel.code})`,
            priceLabel: safeEur(it.unitPriceEur),
            totalLabel: safeEur(it.lineTotalEur),
          });
        });
      }
    } else if (drawer.kind === 'order' && currentOrd) {
      currentOrd.items.forEach((it, i) => {
        const mat = state.materials.find((m) => m.id === it.materialId);
        docLineRows.push({
          key: `ord-it-${i}`,
          materialId: it.materialId,
          name: it.materialName || mat?.name || it.materialId,
          code: mat?.code || it.materialId,
          qtyLabel: `${it.qtyOrdered} ${fmtUnitBg(it.unit)} (дост. ${it.qtyDelivered})`,
          priceLabel: safeEur(it.unitPriceEur),
          totalLabel: safeEur(Math.round(it.qtyOrdered * it.unitPriceEur)),
        });
      });
    } else if (drawer.kind === 'delivery' && currentDel) {
      const delLines = getDocumentLines(currentDel, state.materials);
      delLines.forEach((it, i) => {
        const mat = state.materials.find((m) => m.id === it.materialId);
        const unitLabel = fmtUnitBg(mat?.unit || it.unit);
        const lineQty = it.qtyReceived ?? it.qtyIssued ?? it.qtyOrdered ?? it.qtyRequested ?? 0;
        const qtyStr =
          currentDel.kind === 'internal_transfer' || currentDel.kind === 'supplier_return'
            ? `${lineQty} ${unitLabel}${it.isPartialRoll ? ' · Отворена ролка' : ''}`
            : `${it.qtyReceived ?? lineQty} / оч. ${it.qtyOrdered ?? lineQty} ${unitLabel}`;
        docLineRows.push({
          key: `del-it-${i}`,
          materialId: it.materialId,
          name: it.materialName || mat?.name || it.materialId,
          code: it.code || mat?.code || it.materialId,
          qtyLabel: qtyStr,
          priceLabel: safeEur(it.unitPriceEur),
          totalLabel: safeEur(it.lineTotalEur),
          note: it.note,
        });
      });
    } else if (drawer.kind === 'request' && currentReq) {
      const reqLines = getDocumentLines(currentReq, state.materials);
      reqLines.forEach((it, i) => {
        const mat = state.materials.find((m) => m.id === it.materialId);
        docLineRows.push({
          key: `req-it-${i}`,
          materialId: it.materialId,
          name: it.materialName || mat?.name || it.materialId,
          code: it.code || mat?.code || it.materialId,
          qtyLabel: `${it.qtyRequested ?? it.qtyOrdered ?? 0} ${fmtUnitBg(mat?.unit || it.unit)}`,
          priceLabel: safeEur(it.unitPriceEur),
          totalLabel: safeEur(it.lineTotalEur),
          note: it.note,
        });
      });
    } else if (drawer.kind === 'claim') {
      const currentClm = state.claims.find((c) => c.id === drawer.id);
      if (currentClm) {
        const clmLines = getDocumentLines(currentClm, state.materials);
        if (clmLines.length > 0) {
          clmLines.forEach((it, i) => {
            const mat = state.materials.find((m) => m.id === it.materialId);
            const discLabel =
              it.discrepancyType === 'damaged_packaging'
                ? 'Повредена опаковка'
                : it.discrepancyType === 'defective_material'
                  ? 'Некачествен материал'
                  : it.discrepancyType === 'price_variance'
                    ? 'Ценова разлика'
                    : it.discrepancyType === 'shortage'
                      ? 'Липса'
                      : '';
            docLineRows.push({
              key: `clm-it-${i}`,
              materialId: it.materialId,
              name: it.materialName || mat?.name || it.materialId,
              code: it.code || mat?.code || it.materialId,
              qtyLabel: `${it.qtyClaimed ?? it.qtyIssued ?? it.qtyReceived ?? 0} ${fmtUnitBg(mat?.unit || it.unit)}${discLabel ? ` · ${discLabel}` : ''}`,
              priceLabel: safeEur(it.unitPriceEur),
              totalLabel: safeEur(it.lineTotalEur),
              note: it.note,
            });
          });
        } else {
          docLineRows.push({
            key: 'clm-summary-0',
            name: currentClm.reason.replace(/\s*\(2\.5\)/g, ''),
            code: currentClm.code,
            qtyLabel: 'Финансова претенция',
            priceLabel: safeEur(currentClm.amountEur),
            totalLabel: safeEur(currentClm.amountEur),
          });
        }
      }
    } else if (drawer.kind === 'contract') {
      const currentCon = state.contracts.find((c) => c.id === drawer.id);
      if (currentCon?.items && currentCon.items.length > 0) {
        currentCon.items.forEach((it, i) => {
          const mat = state.materials.find((m) => m.id === it.materialId);
          const catalogPrice = mat?.unitPriceEur || it.activeCatalogPriceEur || it.unitPriceEur;
          const diffPct =
            catalogPrice > 0
              ? Number((((it.unitPriceEur - catalogPrice) / catalogPrice) * 100).toFixed(1))
              : 0;
          const qty = it.quantity || it.minQty || 1;
          docLineRows.push({
            key: `con-it-${i}`,
            materialId: it.materialId,
            name: it.materialName || mat?.name || it.materialId,
            code: it.materialCode || mat?.code || it.materialId,
            qtyLabel: `${it.quantity ? `${it.quantity}` : it.minQty ? `мин. ${it.minQty}` : 'Рамкова'} ${fmtUnitBg(mat?.unit || it.unit || 'бр.')}`,
            priceLabel: `${safeEur(it.unitPriceEur)}${diffPct !== 0 ? ` (${diffPct > 0 ? `+${diffPct}%` : `${diffPct}%`} спрямо каталог)` : ''}`,
            totalLabel: safeEur(Number((qty * it.unitPriceEur).toFixed(2))),
            note: it.note,
          });
        });
      }
    } else if (drawer.kind === 'act19') {
      const currentAct = state.act19List.find((a) => a.id === drawer.id);
      if (currentAct?.items && currentAct.items.length > 0) {
        currentAct.items.forEach((it, i) => {
          docLineRows.push({
            key: `act-it-${i}`,
            name: it.description,
            code: `СМР-${String(i + 1).padStart(2, '0')}`,
            qtyLabel: `${it.qty} ${it.unit}`,
            priceLabel: safeEur(it.unitPriceEur),
            totalLabel: safeEur(it.totalEur),
          });
        });
      }
    }

    const extraRoleActions = (
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
        {drawer.kind === 'delivery' &&
          !currentDel?.physicalOriginalReceived &&
          can('create_invoice', 2) && (
            <button
              type="button"
              className="btn btn-sm"
              onClick={() =>
                runMutation(
                  (eng, ctx) => eng.confirmPhysicalOriginal(ctx, { deliveryId: drawer.id }),
                  `Хартиеният оригинал на ${docCode} е потвърден.`
                )
              }
            >
              Отбележи хартиен оригинал
            </button>
          )}
        {drawer.kind === 'invoice' &&
          currentInv &&
          currentInv.paymentStatus !== 'blocked_claim' &&
          can('create_claim', 8) && (
            <button
              type="button"
              className="btn btn-danger-outline btn-sm"
              onClick={() =>
                runMutation(
                  (eng, ctx) =>
                    eng.createReworkOrClaim(ctx, {
                      kind: 'supplier_claim',
                      siteId: currentInv.siteAllocations[0]?.siteId || state.sites[0]?.id || 'SITE-AV01',
                      subcontractorId: currentInv.supplierId,
                      amountEur: Math.max(50, Math.abs(currentInv.threeWayMatch.varianceEur) || Math.round(currentInv.totalAmountEur * 0.1)),
                      reason: `Задържане на плащане по фактура ${currentInv.number}`,
                    }),
                  `Плащането по ${currentInv.number} е задържано.`
                )
              }
            >
              Задръж плащане
            </button>
          )}
      </div>
    );

    const colSize = Math.max(1, Math.ceil(detailsGrid.length / 3));
    const detailCol1 = detailsGrid.slice(0, colSize);
    const detailCol2 = detailsGrid.slice(colSize, colSize * 2);
    const detailCol3 = detailsGrid.slice(colSize * 2);

    const currentClaimDoc = drawer.kind === 'claim' ? state.claims.find((c) => c.id === drawer.id) : undefined;
    const currentContractDoc = drawer.kind === 'contract' ? state.contracts.find((c) => c.id === drawer.id) : undefined;

    return (
      <div className="modal-backdrop" onClick={close}>
        <div
          className="modal-card erp-drawer-modal"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="erp-drawer-head">
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <span style={{ fontSize: 17, fontWeight: 800, color: '#0f294a' }}>
                  {docCode}
                </span>
                <span className="badge blue">{fmtStatusBg(docStatus)}</span>
                <OriginBadge origin={docOrigin} />
                {isArchived && <span className="badge red">Архивиран</span>}
              </div>
              <div style={{ fontSize: 12, color: '#64748b' }}>{docTitle}</div>
            </div>
            <button type="button" className="btn btn-sm" onClick={close}>
              Затвори
            </button>
          </div>

          {/* 3-Way Traceability Visual Progress Chain */}
          {(drawer.kind === 'request' ||
            drawer.kind === 'order' ||
            drawer.kind === 'delivery' ||
            drawer.kind === 'invoice') && (
            <div
              style={{
                padding: '8px 18px',
                background: '#f8fafc',
                borderBottom: '1px solid #e2e8f0',
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                flexWrap: 'wrap',
                fontSize: 12,
                flexShrink: 0,
              }}
            >
              <span style={{ fontWeight: 700, color: '#475569' }}>Верига:</span>
              {[
                {
                  step: 'Заявка',
                  doc: currentReq
                    ? { kind: 'request' as const, id: currentReq.id, label: currentReq.code }
                    : null,
                  active: drawer.kind === 'request',
                },
                {
                  step: 'Поръчка',
                  doc: currentOrd
                    ? { kind: 'order' as const, id: currentOrd.id, label: currentOrd.code }
                    : null,
                  active: drawer.kind === 'order',
                },
                {
                  step: 'Доставка',
                  doc: currentDel
                    ? { kind: 'delivery' as const, id: currentDel.id, label: currentDel.code }
                    : null,
                  active: drawer.kind === 'delivery',
                },
                {
                  step: 'Фактура',
                  doc: currentInv
                    ? { kind: 'invoice' as const, id: currentInv.id, label: currentInv.number }
                    : null,
                  active: drawer.kind === 'invoice',
                },
              ].map((stage, i) => (
                <React.Fragment key={stage.step}>
                  {i > 0 && <span style={{ color: '#94a3b8' }}>→</span>}
                  {stage.doc ? (
                    <button
                      type="button"
                      className={`badge ${stage.active ? 'blue' : 'green'}`}
                      style={{
                        cursor: 'pointer',
                        border: stage.active ? '1px solid #1d4ed8' : '1px solid transparent',
                      }}
                      onClick={() => setDrawer({ kind: stage.doc!.kind, id: stage.doc!.id })}
                    >
                      {stage.step}: {stage.doc.label}
                    </button>
                  ) : (
                    <span className="badge slate" style={{ opacity: 0.65 }}>
                      {stage.step}: Няма
                    </span>
                  )}
                </React.Fragment>
              ))}
            </div>
          )}

          {/* Clean Acumatica Single-Row Underline Tabs */}
          <div className="erp-drawer-tabs" role="tablist">
            <button
              type="button"
              className={`erp-drawer-tab ${docTab === 'overview' ? 'active' : ''}`}
              onClick={() => setDocTab('overview')}
            >
              Преглед и позиции ({docLineRows.length})
            </button>
            {!roleReadOnly && (
              <button
                type="button"
                className={`erp-drawer-tab ${docTab === 'edit' ? 'active' : ''}`}
                onClick={() => setDocTab('edit')}
              >
                Редакция
              </button>
            )}
            <button
              type="button"
              className={`erp-drawer-tab ${docTab === 'audit' ? 'active' : ''}`}
              onClick={() => setDocTab('audit')}
            >
              История ({docLogs.length})
            </button>
          </div>

          <div
            className="overlay-body"
            style={{
              overflowY: 'auto',
              padding: 18,
              background: '#f4f7fb',
              display: 'flex',
              flexDirection: 'column',
              gap: 14,
            }}
          >
            {docTab === 'overview' && (
              <>
                <div className="erp-drawer-3col">
                  <div className="erp-drawer-col">
                    <div className="erp-drawer-col-title">Документ</div>
                    {detailCol1.map((item, idx) => (
                      <div key={idx} className="erp-drawer-kv">
                        <span>{item.label}</span>
                        <strong>{item.value}</strong>
                      </div>
                    ))}
                  </div>
                  <div className="erp-drawer-col">
                    <div className="erp-drawer-col-title">Локация и участници</div>
                    {detailCol2.length > 0 ? (
                      detailCol2.map((item, idx) => (
                        <div key={idx} className="erp-drawer-kv">
                          <span>{item.label}</span>
                          <strong>{item.value}</strong>
                        </div>
                      ))
                    ) : (
                      <div className="erp-drawer-kv">
                        <span>Статус</span>
                        <strong>{fmtStatusBg(docStatus)}</strong>
                      </div>
                    )}
                  </div>
                  <div className="erp-drawer-col fin">
                    <div className="erp-drawer-col-title">Обобщение</div>
                    {detailCol3.length > 0 ? (
                      detailCol3.map((item, idx) => (
                        <div key={idx} className="erp-drawer-kv">
                          <span>{item.label}</span>
                          <strong>{item.value}</strong>
                        </div>
                      ))
                    ) : (
                      <div className="erp-drawer-kv">
                        <span>Брой позиции</span>
                        <strong>{docLineRows.length} арт.</strong>
                      </div>
                    )}
                  </div>
                </div>

                {/* 3-line Bulgarian VAT (ЗДДС) Summary Box for Invoices */}
                {drawer.kind === 'invoice' && currentInv && (() => {
                  const sup = state.suppliers.find((s) => s.id === currentInv.supplierId);
                  const norm = normalizeInvoiceVat(
                    currentInv,
                    sup?.paymentTermsDays ?? state.settings.defaultPaymentTermsDays ?? 30,
                    state.settings.taxRegimes
                  );
                  const regMeta = resolveTaxRegimeMeta(norm.vatRegime || '20_standard', state.settings.taxRegimes);
                  return (
                    <div className="erp-vat-summary-box">
                      <div className="erp-vat-summary-row">
                        <span>
                          Данъчна основа (без ДДС){' '}
                          <span style={{ fontSize: 11, color: '#64748b' }}>
                            (база за склад, КСС и Тройна сверка)
                          </span>
                        </span>
                        <strong>{safeEur(getInvoiceNetAmount(norm))}</strong>
                      </div>
                      <div className="erp-vat-summary-row">
                        <span>ДДС ({regMeta.shortLabel})</span>
                        <strong>{safeEur(getInvoiceVatAmount(norm))}</strong>
                      </div>
                      <div className="erp-vat-summary-row total">
                        <span>
                          Общо за плащане (с ДДС){' '}
                          <span style={{ fontSize: 11, fontWeight: 600, color: '#475569' }}>
                            (база за SEPA / Банков файл)
                          </span>
                        </span>
                        <span style={{ color: '#0b4f8a', fontSize: 15 }}>
                          {safeEur(getInvoiceGrossAmount(norm))}
                        </span>
                      </div>
                    </div>
                  );
                })()}

                {/* Clickable Structured Line Items Table */}
                {docLineRows.length > 0 && (
                  <div className="panel" style={{ padding: 0, flexShrink: 0, overflow: 'hidden' }}>
                    <div
                      style={{
                        padding: '10px 14px',
                        background: '#f8fafc',
                        borderBottom: '1px solid #e2e8f0',
                        fontWeight: 700,
                        fontSize: 12.5,
                        color: '#0f294a',
                      }}
                    >
                      Позиции по документа ({docLineRows.length})
                    </div>
                    <div className="table-wrap">
                      <table className="erp-doc-table">
                        <thead>
                          <tr>
                            <th style={{ width: 34 }}>№</th>
                            <th>Код / Артикул</th>
                            <th>Количество</th>
                            <th>Ед. цена</th>
                            <th>Стойност (€)</th>
                          </tr>
                        </thead>
                        <tbody>
                          {docLineRows.map((row, idx) => (
                            <tr
                              key={row.key}
                              className={row.materialId ? 'clickable-row' : undefined}
                              onClick={() => row.materialId && setDrawer({ kind: 'material', id: row.materialId })}
                            >
                              <td style={{ color: '#94a3b8', fontWeight: 700 }}>
                                {String(idx + 1).padStart(2, '0')}
                              </td>
                              <td>
                                <span className={row.materialId ? 'erp-link-btn' : undefined} style={{ fontWeight: 700, color: '#0f294a' }}>
                                  {row.name}
                                </span>
                                <div style={{ fontSize: 11, color: '#64748b' }}>
                                  {row.code}
                                  {row.note ? ` · ${row.note}` : ''}
                                </div>
                              </td>
                              <td>{row.qtyLabel}</td>
                              <td style={{ fontVariantNumeric: 'tabular-nums' }}>{row.priceLabel}</td>
                              <td style={{ fontWeight: 700, fontVariantNumeric: 'tabular-nums', color: '#0f294a' }}>
                                {row.totalLabel}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

                {/* Claim Detailed Description & Photo Evidence Strip */}
                {currentClaimDoc && (
                  <div className="panel" style={{ padding: 14, flexShrink: 0, display: 'flex', flexDirection: 'column', gap: 10 }}>
                    <div>
                      <div style={{ fontSize: 11, fontWeight: 800, color: '#1e3a5f', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                        Основание и констатация по протокола
                      </div>
                      <div style={{ fontSize: 13.5, fontWeight: 600, color: '#0f294a', marginTop: 4 }}>
                        {currentClaimDoc.reason.replace(/\s*\(2\.5\)/g, '')}
                      </div>
                    </div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
                      <span className={`badge ${currentClaimDoc.holdPayment ? 'red' : 'slate'}`}>
                        {currentClaimDoc.holdPayment ? 'Плащане задържано до уреждане' : 'Без блокиране на плащане'}
                      </span>
                      {currentClaimDoc.resolutionDocCode && (
                        <span className="badge green">Уреден с документ: {currentClaimDoc.resolutionDocCode}</span>
                      )}
                      {(currentClaimDoc.photoNames?.length
                        ? currentClaimDoc.photoNames
                        : currentClaimDoc.photoAttachmentName
                          ? [currentClaimDoc.photoAttachmentName]
                          : []
                      ).map((p, idx) => {
                        const photoUrl = currentClaimDoc.photoUrls?.[idx];
                        return photoUrl ? (
                          <a
                            key={idx}
                            href={photoUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="badge blue"
                            style={{ textDecoration: 'underline', cursor: 'pointer' }}
                          >
                            Доказателство: {p}
                          </a>
                        ) : (
                          <span key={idx} className="badge blue">
                            Доказателство: {p}
                          </span>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Signed Contract Scan & Attachments Strip */}
                {currentContractDoc && (
                  <div className="panel" style={{ padding: 14, flexShrink: 0 }}>
                    <div style={{ fontSize: 12, fontWeight: 800, color: '#0f294a', marginBottom: 8 }}>
                      Сканиран подписан договор и приложения
                    </div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                      {currentContractDoc.signedScanName ? (
                        currentContractDoc.signedScanUrl ? (
                          <a
                            href={currentContractDoc.signedScanUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="badge green"
                            style={{ textDecoration: 'underline', cursor: 'pointer' }}
                          >
                            Подписан договор: {currentContractDoc.signedScanName} (Отвори)
                          </a>
                        ) : (
                          <span className="badge green">
                            Подписан договор: {currentContractDoc.signedScanName}
                            {currentContractDoc.signedScanUploadedBy ? ` (${currentContractDoc.signedScanUploadedBy})` : ''}
                          </span>
                        )
                      ) : (
                        <span className="badge amber">Няма прикачен сканиран екземпляр</span>
                      )}
                      {(currentContractDoc.attachments || []).map((att, idx) =>
                        att.url ? (
                          <a
                            key={idx}
                            href={att.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="badge blue"
                            style={{ textDecoration: 'underline', cursor: 'pointer' }}
                          >
                            {att.kind === 'annex' ? 'Анекс' : 'Файл'}: {att.name} (Отвори)
                          </a>
                        ) : (
                          <span key={idx} className="badge blue">
                            {att.kind === 'annex' ? 'Анекс' : 'Файл'}: {att.name}
                          </span>
                        )
                      )}
                      {currentContractDoc.notes && (
                        <div style={{ width: '100%', fontSize: 12.5, color: '#334155', marginTop: 4 }}>
                          Клаузи / Бележки: <strong>{currentContractDoc.notes}</strong>
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {/* Ramp Photos & Quality Certificate Strip */}
                {currentDel && (
                  <div className="panel" style={{ padding: 14, flexShrink: 0 }}>
                    <div
                      style={{
                        fontWeight: 700,
                        fontSize: 12.5,
                        color: '#0f294a',
                        marginBottom: 8,
                      }}
                    >
                      Прикачени снимки и сертификати
                    </div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                      <span className="badge blue">Рег. №: {currentDel.anprPlate || '-'}</span>
                      <span className="badge slate">Партида: {currentDel.batchNo}</span>
                      <span className={`badge ${currentDel.certificateAttached ? 'green' : 'amber'}`}>
                        {currentDel.certificateAttached
                          ? `Сертификат: ${currentDel.certificateName || 'Прикачен'}`
                          : 'Без сертификат'}
                      </span>
                      {currentDel.photoNames.map((p, idx) => (
                        <span key={idx} className="badge slate">
                          Снимка: {p}
                        </span>
                      ))}
                      {currentDel.hasDamage && (
                        <span className="badge red">
                          Щета/Липса: {currentDel.damageNotes || 'Отбелязана на рампа'}
                        </span>
                      )}
                    </div>
                  </div>
                )}

                {linkedDocs.length > 0 && (
                  <div className="panel" style={{ padding: 12, flexShrink: 0 }}>
                    <div
                      style={{
                        fontSize: 12.5,
                        fontWeight: 700,
                        color: '#0f294a',
                        marginBottom: 8,
                      }}
                    >
                      Свързани документи и обекти
                    </div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                      {linkedDocs.map((chip) => (
                        <button
                          key={`${chip.drawer.kind}-${chip.drawer.id}`}
                          type="button"
                          className="btn btn-sm"
                          onClick={() => setDrawer(chip.drawer)}
                        >
                          <span className="muted" style={{ fontSize: 11 }}>{chip.tag}:</span>{' '}
                          <strong>{chip.label}</strong>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </>
            )}

            {docTab === 'edit' && (
              <div className="panel" style={{ padding: 16, flexShrink: 0, overflow: 'visible' }}>
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    marginBottom: 12,
                    flexWrap: 'wrap',
                    gap: 8,
                  }}
                >
                  <div>
                    <strong style={{ fontSize: 13.5, color: '#0f294a' }}>
                      Редакция на реквизити и редове
                    </strong>
                    <div style={{ fontSize: 11.5, color: '#64748b' }}>
                      Промените се записват автоматично в одитната история.
                    </div>
                  </div>
                  {(drawer.kind === 'request' ||
                    drawer.kind === 'order' ||
                    drawer.kind === 'delivery' ||
                    drawer.kind === 'invoice' ||
                    drawer.kind === 'claim') && (
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => openDocumentEditor(drawer.kind as 'request' | 'order' | 'delivery' | 'invoice' | 'claim', drawer.id)}
                      style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
                    >
                      <ErpIcon name="doc" size={14} />
                      <span>Отвори за пълна редакция (всички редове и артикули)</span>
                    </button>
                  )}
                </div>

                {editFields}

                <div
                  style={{
                    marginTop: 14,
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    flexWrap: 'wrap',
                    gap: 10,
                  }}
                >
                  <button
                    type="button"
                    className="btn btn-danger-outline btn-sm"
                    onClick={() =>
                      runMutation(
                        (eng, ctx) =>
                          eng.archiveEntity(ctx, {
                            collection: collectionName,
                            id: drawer.id,
                            label: docCode,
                            archived: !isArchived,
                          }),
                        isArchived
                          ? `Документ ${docCode} е възстановен.`
                          : `Документ ${docCode} е архивиран.`
                      ).then(close)
                    }
                  >
                    {isArchived ? 'Възстанови документа' : 'Архивирай документа'}
                  </button>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button type="button" className="btn btn-sm" onClick={close}>
                      Отказ
                    </button>
                    {handleSaveEdit && (
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        onClick={handleSaveEdit}
                      >
                        Запази промените
                      </button>
                    )}
                  </div>
                </div>
              </div>
            )}

            {docTab === 'audit' && (
              <EntityHistoryTab
                entityId={drawer.id}
                entityCode={docCode}
                auditLogs={state.auditLogs}
                onSelectAuditLog={(aId) => setDrawer({ kind: 'audit', id: aId })}
              />
            )}
          </div>

          <div className="erp-drawer-footer">
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              {!roleReadOnly &&
                (drawer.kind === 'request' ||
                  drawer.kind === 'order' ||
                  drawer.kind === 'delivery' ||
                  drawer.kind === 'invoice' ||
                  drawer.kind === 'claim') && (
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() =>
                      openDocumentEditor(
                        drawer.kind as 'request' | 'order' | 'delivery' | 'invoice' | 'claim',
                        drawer.id
                      )
                    }
                  >
                    Отвори за пълна редакция
                  </button>
                )}
              {deliveryMovement && can('storno_movement', 1) && (
                <button
                  type="button"
                  className="btn btn-danger-outline btn-sm"
                  onClick={() =>
                    runMutation(
                      (eng, ctx) =>
                        eng.stornoMovement(ctx, {
                          movementId: deliveryMovement.id,
                          reason: `Контролирано сторно на ${docCode}`,
                        }),
                      `Създадено е контролирано сторно по ${docCode}.`
                    )
                  }
                >
                  Сторно
                </button>
              )}
              {linkedMaterialId && (
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setDrawer({ kind: 'material', id: linkedMaterialId! })}
                >
                  Картон на артикул
                </button>
              )}
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              {quickActions}
              {extraRoleActions}
              <button type="button" className="btn btn-sm" onClick={close}>
                Затвори
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (drawer.kind === 'dma') {
    const asset = state.dmaAssets.find((d) => d.id === drawer.id);
    if (!asset) return null;

    const site = state.sites.find((s) => s.id === asset.siteId);
    const wh = state.warehouses.find((w) => w.id === asset.warehouseId);
    const todayIso = new Date().toISOString().slice(0, 10);
    const inWarranty = asset.warrantyUntil >= todayIso;
    const totalRepairsEur = asset.serviceHistory.reduce((s, r) => s + r.costEur, 0);
    const repairRatioPct = asset.priceEur > 0 ? Math.round((totalRepairsEur / asset.priceEur) * 100) : 0;
    const hasExpensiveSingleRepair = asset.serviceHistory.some(
      (r) => asset.priceEur > 0 && r.costEur / asset.priceEur > 0.4
    );
    const isUnprofitable = hasExpensiveSingleRepair || repairRatioPct > 70;
    const dmaHistoryLogs = filterEntityAuditLogs(state.auditLogs, asset.id, asset.inventoryNo);
    const dKey = `dma_${asset.id}`;
    const editDmaName = getMasterEditVal(dKey, 'name', asset.name);
    const editDmaMfg = getMasterEditVal(dKey, 'manufacturer', asset.manufacturer);
    const editDmaModel = getMasterEditVal(dKey, 'model', asset.model);
    const editDmaSerial = getMasterEditVal(dKey, 'serialNumber', asset.serialNumber);
    const editDmaResp = getMasterEditVal(dKey, 'responsiblePerson', asset.responsiblePerson);
    const editDmaStatus = getMasterEditVal(dKey, 'status', asset.status);
    const editDmaDailyRate = getMasterEditVal(dKey, 'dailyInternalRateEur', asset.dailyInternalRateEur ?? 15);
    const editDmaHourlyRate = getMasterEditVal(dKey, 'hourlyInternalRateEur', asset.hourlyInternalRateEur ?? 25);
    const editDmaWarranty = getMasterEditVal(dKey, 'warrantyUntil', asset.warrantyUntil);
    const editDmaNextSrv = getMasterEditVal(dKey, 'nextServiceDate', asset.nextServiceDate);
    const canEditDma =
      !roleReadOnly &&
      (effectiveRole === 'okd' ||
        effectiveRole === 'operator' ||
        effectiveRole === 'inspector' ||
        effectiveRole === 'cs' ||
        effectiveRole === 'buyer');

    return (
      <div className="modal-backdrop" onClick={close}>
        <div
          className="modal-card erp-drawer-modal"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="erp-drawer-head">
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 }}>
              <EntityThumbnail
                photoUrl={asset.photoUrl}
                alt={asset.name}
                size={44}
                fallbackText={asset.inventoryNo}
                icon="tool"
              />
              <div style={{ display: 'flex', flexDirection: 'column', gap: 5, minWidth: 0 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <span style={{ fontSize: 17, fontWeight: 800, color: '#0f294a' }}>
                    {asset.name}
                  </span>
                  <span
                    className="badge slate"
                    style={{ fontFamily: 'monospace', fontSize: 11.5, fontWeight: 700 }}
                  >
                    {asset.inventoryNo}
                  </span>
                  <span className="badge blue">{fmtStatusBg(asset.category)}</span>
                  <span className={`badge ${inWarranty ? 'green' : 'slate'}`}>
                    {inWarranty ? `В гаранция до ${asset.warrantyUntil}` : `Изтекла гаранция (${asset.warrantyUntil})`}
                  </span>
                  <span className={`badge ${asset.status === 'in_use' || asset.status === 'free' ? 'green' : asset.status === 'service' ? 'amber' : 'red'}`}>
                    {fmtStatusBg(asset.status)}
                  </span>
                </div>
                <div style={{ fontSize: 12, color: '#64748b' }}>
                  Картон на ДМА · {asset.manufacturer} {asset.model}
                </div>
              </div>
            </div>
            <button type="button" className="btn btn-sm" onClick={close}>
              Затвори
            </button>
          </div>

          <div className="erp-drawer-tabs" role="tablist">
            <button
              type="button"
              className={`erp-drawer-tab ${dmaTab === 'passport' ? 'active' : ''}`}
              onClick={() => setDmaTab('passport')}
            >
              Паспорт и редакция
            </button>
            <button
              type="button"
              className={`erp-drawer-tab ${dmaTab === 'movements' ? 'active' : ''}`}
              onClick={() => setDmaTab('movements')}
            >
              Движения по обекти ({asset.movementHistory.length})
            </button>
            <button
              type="button"
              className={`erp-drawer-tab ${dmaTab === 'service' ? 'active' : ''}`}
              onClick={() => setDmaTab('service')}
            >
              Сервизна история ({asset.serviceHistory.length})
            </button>
            <button
              type="button"
              className={`erp-drawer-tab ${dmaTab === 'history' ? 'active' : ''}`}
              onClick={() => setDmaTab('history')}
            >
              История ({dmaHistoryLogs.length})
            </button>
          </div>

          <div className="overlay-body" style={{ overflowY: 'auto', padding: 18, background: '#f4f7fb' }}>
            {dmaTab === 'passport' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                <div className="erp-drawer-kpi-strip">
                  <div className="erp-drawer-kpi-cell">
                    <div className="erp-drawer-kpi-lbl">Производител и модел</div>
                    <div className="erp-drawer-kpi-val" style={{ fontSize: 13.5 }}>
                      {asset.manufacturer} · {asset.model}
                    </div>
                    <div style={{ fontSize: 11, fontFamily: 'monospace', color: '#64748b', marginTop: 2 }}>
                      Сер. № {asset.serialNumber}
                    </div>
                  </div>
                  <div className="erp-drawer-kpi-cell">
                    <div className="erp-drawer-kpi-lbl">Покупна стойност</div>
                    <div className="erp-drawer-kpi-val">
                      {canSeePrices ? fmtEur(asset.priceEur) : 'Скрита'}
                    </div>
                    <div style={{ fontSize: 11, color: '#64748b', marginTop: 2 }}>
                      Придобит: {asset.acquiredAt}
                    </div>
                  </div>
                  <div className="erp-drawer-kpi-cell">
                    <div className="erp-drawer-kpi-lbl">QR код / NFC чип</div>
                    <div className="erp-drawer-kpi-val" style={{ fontSize: 13, fontFamily: 'monospace' }}>
                      {asset.qrCode}
                    </div>
                    <div style={{ fontSize: 11, fontFamily: 'monospace', color: '#64748b', marginTop: 2 }}>
                      NFC: {asset.nfcId}
                    </div>
                  </div>
                  <div className="erp-drawer-kpi-cell">
                    <div className="erp-drawer-kpi-lbl">Текуща локация и МОЛ</div>
                    <div className="erp-drawer-kpi-val" style={{ fontSize: 13 }}>
                      {site ? site.name : wh ? wh.name : 'Централен склад'}
                    </div>
                    <div style={{ fontSize: 11, color: '#64748b', marginTop: 2 }}>
                      МОЛ: {asset.responsiblePerson}
                    </div>
                  </div>
                </div>

                <div className="panel" style={{ padding: 16 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
                    <div>
                      <strong style={{ fontSize: 14, color: '#0f294a' }}>
                        Гаранционен статус и експлоатационен ресурс
                      </strong>
                      <div style={{ fontSize: 12.5, color: '#475569', marginTop: 4 }}>
                        Отработени моточасове: <strong>{asset.hoursWorked} ч.</strong> · Натоварване: <strong>{asset.utilizationPct}%</strong> · Следваща профилактика: <strong>{asset.nextServiceDate}</strong>
                      </div>
                    </div>
                    <span className={`badge ${inWarranty ? 'green' : 'slate'}`} style={{ fontSize: 12.5, padding: '6px 12px' }}>
                      {inWarranty ? `В гаранция до ${asset.warrantyUntil}` : `Изтекла гаранция (${asset.warrantyUntil})`}
                    </span>
                  </div>
                </div>

                <div className="panel" style={{ padding: 14, flexShrink: 0 }}>
                  <div style={{ marginBottom: 12 }}>
                    <EntityPhotoUploader
                      uid={storageUid}
                      folder="dma"
                      photoUrl={asset.photoUrl}
                      placeholderIcon="tool"
                      label={`Снимка на ДМА / Кофраж (${asset.inventoryNo})`}
                      canEdit={canEditDma}
                      onChanged={async ({ photoUrl, photoStoragePath }) => {
                        await runMutation(
                          (eng, ctx) =>
                            eng.updateDmaAsset(ctx, {
                              dmaId: asset.id,
                              photoUrl,
                              photoStoragePath,
                            }),
                          photoUrl
                            ? `Снимката на ${asset.name} е обновена.`
                            : `Снимката на ${asset.name} е премахната.`
                        );
                      }}
                    />
                  </div>

                  {canEditDma && (
                    <>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
                        <strong style={{ fontSize: 13.5, color: '#0f294a' }}>
                          Редакция на паспорт и вътрешни ставки на ДМА
                        </strong>
                        <span className="badge slate">Одитирана редакция</span>
                      </div>
                      <div className="grid-3" style={{ gap: 10 }}>
                        <label className="form-field">
                          <span className="form-label">Наименование на актива</span>
                          <input className="input" value={editDmaName} onChange={(e) => setMasterEditVal(dKey, 'name', e.target.value)} />
                        </label>
                        <label className="form-field">
                          <span className="form-label">Производител и Модел</span>
                          <div style={{ display: 'flex', gap: 6 }}>
                            <input className="input" value={editDmaMfg} onChange={(e) => setMasterEditVal(dKey, 'manufacturer', e.target.value)} />
                            <input className="input" value={editDmaModel} onChange={(e) => setMasterEditVal(dKey, 'model', e.target.value)} />
                          </div>
                        </label>
                        <label className="form-field">
                          <span className="form-label">Сериен № и МОЛ</span>
                          <div style={{ display: 'flex', gap: 6 }}>
                            <input className="input" value={editDmaSerial} onChange={(e) => setMasterEditVal(dKey, 'serialNumber', e.target.value)} />
                            <input className="input" value={editDmaResp} onChange={(e) => setMasterEditVal(dKey, 'responsiblePerson', e.target.value)} />
                          </div>
                        </label>
                        <label className="form-field">
                          <span className="form-label">Статус</span>
                          <ErpCombobox
                            className="select"
                            value={editDmaStatus}
                            onChange={(e) => setMasterEditVal(dKey, 'status', e.target.value)}
                          >
                            <option value="in_use">В експлоатация</option>
                            <option value="free">Свободен в склад</option>
                            <option value="service">В сервиз</option>
                            <option value="damaged">Повреден</option>
                          </ErpCombobox>
                        </label>
                        <label className="form-field">
                          <span className="form-label">Дневна ставка (€/ден) / Часова (€/ч.)</span>
                          <div style={{ display: 'flex', gap: 6 }}>
                            <input className="input" type="number" step="0.5" value={editDmaDailyRate} onChange={(e) => setMasterEditVal(dKey, 'dailyInternalRateEur', e.target.value)} />
                            <input className="input" type="number" step="0.5" value={editDmaHourlyRate} onChange={(e) => setMasterEditVal(dKey, 'hourlyInternalRateEur', e.target.value)} />
                          </div>
                        </label>
                        <label className="form-field">
                          <span className="form-label">Гаранция до / Следващ сервиз</span>
                          <div style={{ display: 'flex', gap: 6 }}>
                            <input className="input" type="date" value={editDmaWarranty} onChange={(e) => setMasterEditVal(dKey, 'warrantyUntil', e.target.value)} />
                            <input className="input" type="date" value={editDmaNextSrv} onChange={(e) => setMasterEditVal(dKey, 'nextServiceDate', e.target.value)} />
                          </div>
                        </label>
                      </div>
                      <div style={{ marginTop: 10, display: 'flex', justifyContent: 'flex-end' }}>
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          onClick={() =>
                            runMutation(
                              (eng, ctx) =>
                                eng.updateDmaAsset(ctx, {
                                  dmaId: asset.id,
                                  name: editDmaName,
                                  manufacturer: editDmaMfg,
                                  model: editDmaModel,
                                  serialNumber: editDmaSerial,
                                  responsiblePerson: editDmaResp,
                                  status: editDmaStatus as 'in_use' | 'free' | 'service' | 'damaged',
                                  dailyInternalRateEur: Number(editDmaDailyRate || 0),
                                  hourlyInternalRateEur: Number(editDmaHourlyRate || 0),
                                  warrantyUntil: editDmaWarranty,
                                  nextServiceDate: editDmaNextSrv,
                                }),
                              `Паспортът на ДМА ${editDmaName} е обновен успешно.`
                            )
                          }
                        >
                          Запази промените по ДМА
                        </button>
                      </div>
                    </>
                  )}
                </div>
              </div>
            )}

            {dmaTab === 'movements' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                <div className="panel" style={{ padding: 14, background: '#f6f9fd', flexShrink: 0, overflow: 'visible' }}>
                  <div style={{ fontWeight: 700, fontSize: 13.5, color: 'var(--erp-navy)', marginBottom: 10 }}>
                    Незабавно преместване на машината към обект или връщане в Централен склад
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr auto', gap: 10, alignItems: 'end' }}>
                    <label className="form-field">
                      <span className="form-label">Дестинация:</span>
                      <ErpCombobox
                        className="select"
                        value={dmaMoveToCs ? 'WH-CS' : dmaMoveSiteId}
                        onChange={(e) => {
                          if (e.target.value === 'WH-CS') {
                            setDmaMoveToCs(true);
                          } else {
                            setDmaMoveToCs(false);
                            setDmaMoveSiteId(e.target.value);
                          }
                        }}
                      >
                        <option value="WH-CS">Връщане в Централен склад (WH-CS)</option>
                        {state.sites
                          .filter((s) => !s.archived)
                          .map((s) => (
                            <option key={s.id} value={s.id}>
                              {s.name} ({s.code})
                            </option>
                          ))}
                      </ErpCombobox>
                    </label>
                    <label className="form-field">
                      <span className="form-label">Нов МОЛ / Отговорник:</span>
                      <input
                        className="input"
                        value={dmaMovePerson}
                        onChange={(e) => setDmaMovePerson(e.target.value)}
                      />
                    </label>
                    <label className="form-field">
                      <span className="form-label">Основание / Бележка:</span>
                      <input
                        className="input"
                        value={dmaMoveNote}
                        onChange={(e) => setDmaMoveNote(e.target.value)}
                      />
                    </label>
                    <button
                      type="button"
                      className="btn btn-primary"
                      onClick={() =>
                        runMutation(
                          (eng, ctx) =>
                            eng.moveDmaAsset(ctx, {
                              dmaId: asset.id,
                              targetLocationType: dmaMoveToCs ? 'warehouse' : 'site',
                              targetWarehouseId: 'WH-CS',
                              targetSiteId: dmaMoveSiteId,
                              responsiblePerson: dmaMovePerson,
                              note: dmaMoveNote,
                            }),
                          `Машината ${asset.name} (${asset.inventoryNo}) е преместена успешно.`
                        )
                      }
                    >
                      Премести ДМА
                    </button>
                  </div>
                </div>

                <div className="table-wrap">
                  <table className="erp-table">
                    <thead>
                      <tr>
                        <th>Дата</th>
                        <th>От локация</th>
                        <th>Към локация</th>
                        <th>Извършил / МОЛ</th>
                        <th>Бележка</th>
                      </tr>
                    </thead>
                    <tbody>
                      {asset.movementHistory.map((m, idx) => (
                        <tr key={idx}>
                          <td><strong>{m.date}</strong></td>
                          <td>{m.from}</td>
                          <td><strong style={{ color: 'var(--erp-navy)' }}>{m.to}</strong></td>
                          <td>{m.actor}</td>
                          <td>{m.note}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {dmaTab === 'service' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                <div className="grid-3">
                  <div className="panel" style={{ padding: 12 }}>
                    <div style={{ fontSize: 11.5, color: 'var(--erp-muted)' }}>
                      {canSeePrices ? 'Покупна стойност на актива' : 'Отработени моточасове'}
                    </div>
                    <div style={{ fontSize: 16, fontWeight: 800, color: 'var(--erp-navy)', marginTop: 4 }}>
                      {canSeePrices ? fmtEur(asset.priceEur) : `${asset.hoursWorked} ч.`}
                    </div>
                  </div>
                  <div className="panel" style={{ padding: 12 }}>
                    <div style={{ fontSize: 11.5, color: 'var(--erp-muted)' }}>
                      {canSeePrices ? 'Общо разходи за ремонти' : 'Брой регистрирани ремонти'}
                    </div>
                    <div style={{ fontSize: 16, fontWeight: 800, color: isUnprofitable ? 'var(--erp-red)' : 'var(--erp-navy)', marginTop: 4 }}>
                      {canSeePrices
                        ? `${fmtEur(totalRepairsEur)} (${asset.serviceHistory.length} ремонта)`
                        : `${asset.serviceHistory.length} ремонта`}
                    </div>
                  </div>
                  <div className="panel" style={{ padding: 12 }}>
                    <div style={{ fontSize: 11.5, color: 'var(--erp-muted)' }}>
                      {canSeePrices ? 'Коефициент ремонти / покупна цена' : 'Техническо състояние'}
                    </div>
                    <div style={{ fontSize: 16, fontWeight: 800, color: isUnprofitable ? 'var(--erp-red)' : 'var(--erp-green)', marginTop: 4 }}>
                      {canSeePrices ? `${repairRatioPct}% ` : ''}
                      {isUnprofitable ? '(Неизгоден актив!)' : '(Рентабилен)'}
                    </div>
                  </div>
                </div>

                {isUnprofitable && (
                  <div
                    className="panel"
                    style={{
                      padding: 12,
                      borderLeft: '4px solid var(--erp-red)',
                      background: '#fff5f5',
                      color: '#8a1f1f',
                      fontSize: 12.5,
                      fontWeight: 600,
                    }}
                  >
                    АЛАРМА ЗА РЕНТАБИЛНОСТ: Разходите за ремонт на {asset.name} надвишават прага за икономическа целесъобразност (единичен ремонт &gt; 40% или общи ремонти &gt; 70% от покупната стойност{canSeePrices ? ` ${fmtEur(asset.priceEur)}` : ''}). Препоръчва се предложение за бракуване и замяна.
                  </div>
                )}

                <div className="panel" style={{ padding: 14, background: '#f6f9fd' }}>
                  {inWarranty && (
                    <div
                      style={{
                        padding: '8px 12px',
                        marginBottom: 10,
                        borderRadius: 6,
                        background: '#e6f6ec',
                        border: '1px solid #8fd1a8',
                        color: '#145a32',
                        fontSize: 12,
                        fontWeight: 700,
                      }}
                    >
                      ВНИМАНИЕ: Машината е в активна гаранция до {asset.warrantyUntil}! Проверете за безплатен гаранционен сервиз преди да одобрите платен ремонт.
                    </div>
                  )}
                  <div style={{ fontWeight: 700, fontSize: 13.5, color: 'var(--erp-navy)', marginBottom: 10 }}>
                    Запиши нов сервизен ремонт / профилактика
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr 1.5fr auto', gap: 10, alignItems: 'end' }}>
                    <label className="form-field">
                      <span className="form-label">Описание на повредата / ремонта:</span>
                      <input
                        className="input"
                        placeholder="напр. Смяна на ротор и четки..."
                        value={dmaSrvDesc}
                        onChange={(e) => setDmaSrvDesc(e.target.value)}
                      />
                    </label>
                    <label className="form-field">
                      <span className="form-label">Стойност (€):</span>
                      <input
                        className="input"
                        type="number"
                        placeholder="0.00"
                        value={dmaSrvCost}
                        onChange={(e) => setDmaSrvCost(e.target.value)}
                      />
                    </label>
                    <label className="form-field">
                      <span className="form-label">Сервизен център:</span>
                      <input
                        className="input"
                        value={dmaSrvVendor}
                        onChange={(e) => setDmaSrvVendor(e.target.value)}
                      />
                    </label>
                    <button
                      type="button"
                      className="btn btn-primary"
                      onClick={() =>
                        runMutation(
                          (eng, ctx) =>
                            eng.addDmaService(ctx, {
                              dmaId: asset.id,
                              description: dmaSrvDesc,
                              costEur: Number(dmaSrvCost),
                              hoursWorked: asset.hoursWorked + 10,
                              nextServiceDate: '2027-06-01',
                              performedBy: dmaSrvVendor,
                            }),
                          `Добавен сервизен запис за ${asset.name}.`
                        ).then(() => {
                          setDmaSrvDesc('');
                          setDmaSrvCost('');
                        })
                      }
                    >
                      + Запиши сервиз
                    </button>
                  </div>
                </div>

                <div className="table-wrap">
                  <table className="erp-table">
                    <thead>
                      <tr>
                        <th>Дата</th>
                        <th>Описание на сервизната дейност</th>
                        <th>Сервиз / Изпълнител</th>
                        {canSeePrices && <th>Стойност (€)</th>}
                        <th>% от покупна цена</th>
                        <th>Гаранционен статус</th>
                      </tr>
                    </thead>
                    <tbody>
                      {asset.serviceHistory.length === 0 ? (
                        <tr>
                          <td colSpan={canSeePrices ? 6 : 5} style={{ textAlign: 'center', color: 'var(--erp-muted)' }}>
                            Няма вписани ремонти за този актив.
                          </td>
                        </tr>
                      ) : (
                        asset.serviceHistory.map((s) => {
                          const pct = asset.priceEur > 0 ? Math.round((s.costEur / asset.priceEur) * 100) : 0;
                          return (
                            <tr key={s.id}>
                              <td><strong>{s.date}</strong></td>
                              <td>{s.description}</td>
                              <td>{s.performedBy}</td>
                              {canSeePrices && (
                                <td>
                                  <strong style={{ color: pct > 40 ? 'var(--erp-red)' : 'var(--erp-navy)' }}>
                                    {fmtEur(s.costEur)}
                                  </strong>
                                </td>
                              )}
                              <td>
                                <span className={`badge ${pct > 40 ? 'red' : 'slate'}`}>{pct}%</span>
                              </td>
                              <td>
                                <span className={`badge ${s.date <= asset.warrantyUntil ? 'green' : 'amber'}`}>
                                  {s.date <= asset.warrantyUntil ? 'В гаранционен срок' : 'Извънгаранционен'}
                                </span>
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {dmaTab === 'history' && (
              <EntityHistoryTab
                entityId={asset.id}
                entityCode={asset.inventoryNo}
                auditLogs={state.auditLogs}
                onSelectAuditLog={(aId) => setDrawer({ kind: 'audit', id: aId })}
              />
            )}
          </div>
          <div className="erp-drawer-footer">
            <div style={{ fontSize: 11.5, color: '#64748b' }}>
              Инвентарен №: <strong style={{ color: '#0f294a' }}>{asset.inventoryNo}</strong> · QR: {asset.qrCode}
            </div>
            <button type="button" className="btn btn-sm btn-primary" onClick={close}>
              Затвори
            </button>
          </div>
        </div>
      </div>
    );
  }

  let title = 'Картон на обект / документ';
  let subtitle = 'Пълно досие, свързани документи и оперативни действия в реално време';
  let body: React.ReactNode = null;

  if (drawer.kind === 'notifications') {
    title = `Системни известия и аларми (${state.notifications.length})`;
    subtitle = 'Автоматични аларми от рампа, КСС лимити, тройна сверка, лаборатория и графици';
    body = (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        {(effectiveRole === 'okd' || effectiveRole === 'ceo') && <OkdAiBriefingPanel compact />}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span style={{ fontSize: 12.5, color: 'var(--erp-muted)' }}>
            Кликнете върху известие за преглед на детайлен картон или директен преход към модула
          </span>
          <button
            type="button"
            className="btn btn-sm btn-primary"
            onClick={() =>
              runMutation((eng, ctx) => eng.markAllNotificationsRead(ctx), 'Всички известия са маркирани като прочетени.')
            }
          >
            Маркирай всички като прочетени
          </button>
        </div>
        {state.notifications.map((n) => (
          <div
            key={n.id}
            className="panel"
            style={{
              padding: 14,
              cursor: 'pointer',
              borderLeft: `4px solid ${
                n.tone === 'red' ? 'var(--erp-red)' : n.tone === 'amber' ? 'var(--erp-orange)' : 'var(--erp-cobalt)'
              }`,
              opacity: n.read ? 0.78 : 1,
            }}
            onClick={() => setDrawer({ kind: 'notification', id: n.id })}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
              <strong style={{ fontSize: 13.5, color: 'var(--erp-navy)' }}>{n.title}</strong>
              <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                <span className={`badge ${n.tone === 'red' ? 'red' : n.tone === 'amber' ? 'amber' : 'blue'}`}>
                  {n.tone === 'red' ? 'Критична аларма' : n.tone === 'amber' ? 'Внимание' : 'Информация'}
                </span>
                <span className="badge slate">Модул {String(n.module).padStart(2, '0')}</span>
              </div>
            </div>
            <div style={{ fontSize: 12.5, color: 'var(--erp-text-2)' }}>{n.desc}</div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 8 }}>
              <span style={{ fontSize: 11.5, color: 'var(--erp-muted)' }}>{n.timeLabel}</span>
              <span style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--erp-cobalt)' }}>Отвори картон на алармата →</span>
            </div>
          </div>
        ))}
      </div>
    );
  } else if (drawer.kind === 'notification') {
    const n = state.notifications.find((x) => x.id === drawer.id);
    if (n) {
      const site = state.sites.find((s) => s.id === n.siteId);
      title = `Картон на Системна Аларма · ${n.title}`;
      subtitle = `Модул ${String(n.module).padStart(2, '0')} (${ERP_MODULE_NAMES[n.module]}) · ${n.timeLabel}`;
      body = (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div className="erp-field-grid">
            <div className="erp-field-box">
              <div className="erp-field-label">Ниво на критичност</div>
              <div className="erp-field-value">
                <span className={`badge ${n.tone === 'red' ? 'red' : n.tone === 'amber' ? 'amber' : 'blue'}`}>
                  {n.tone === 'red' ? 'КРИТИЧНА АЛАРМА' : n.tone === 'amber' ? 'ПРЕДУПРЕЖДЕНИЕ' : 'ИНФОРМАЦИЯ'}
                </span>
              </div>
            </div>
            <div className="erp-field-box">
              <div className="erp-field-label">Източник (Модул)</div>
              <div className="erp-field-value">Модул {String(n.module).padStart(2, '0')} · {ERP_MODULE_NAMES[n.module]}</div>
            </div>
            <div className="erp-field-box">
              <div className="erp-field-label">Строителен обект</div>
              <div className="erp-field-value">{site ? `${site.name} (${site.code})` : 'Централен склад / Всички обекти'}</div>
            </div>
            <div className="erp-field-box">
              <div className="erp-field-label">Статус и Реакция</div>
              <div className="erp-field-value">
                <span className={`badge ${n.resolved ? 'green' : n.read ? 'blue' : 'amber'}`}>
                  {n.resolved ? 'Закрита / Решена' : n.read ? 'Прегледано' : 'Чака реакция'}
                </span>
                {n.ownerName && <span style={{ marginLeft: 8, fontSize: 12 }}>Отговорник: <strong>{n.ownerName}</strong></span>}
                {n.deadlineAt && <span style={{ marginLeft: 8, fontSize: 12 }}>Срок: <strong>{n.deadlineAt}</strong></span>}
              </div>
            </div>
          </div>
          <div className="panel" style={{ padding: 16 }}>
            <div style={{ fontWeight: 700, color: 'var(--erp-navy)', marginBottom: 6 }}>Пълно описание на събитието / сигнала:</div>
            <div style={{ fontSize: 13.5, color: 'var(--erp-text)', lineHeight: 1.5 }}>{n.desc}</div>
            {n.resolved && (
              <div style={{ marginTop: 10, padding: '8px 12px', borderRadius: 8, background: '#ecfdf5', fontSize: 12.5, color: '#065f46' }}>
                <strong>Решение ({n.resolvedBy || 'ОКД'} · {n.resolvedAt?.slice(0, 10) || ''}):</strong> {n.resolutionNote}
              </div>
            )}
          </div>
          {!n.resolved && can('resolve_alarm', 10) && (
            <div className="panel" style={{ padding: 14, background: '#fff7ed', display: 'flex', flexDirection: 'column', gap: 8 }}>
              <strong style={{ fontSize: 13, color: 'var(--erp-navy)' }}>Закриване на аларма с предприето действие:</strong>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <input
                  className="input"
                  style={{ flex: 1, minWidth: 240 }}
                  placeholder="Напр.: Издаден протокол, проверена партида / уведомен доставчик..."
                  value={alarmResolutionNote}
                  onChange={(e) => setAlarmResolutionNote(e.target.value)}
                />
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => {
                    if (!alarmResolutionNote.trim()) return;
                    void runMutation(
                      (eng, ctx) =>
                        eng.resolveNotification(ctx, {
                          notificationId: n.id,
                          resolutionNote: alarmResolutionNote,
                        }),
                      'Алармата е закрита и записана в Одит лога.'
                    ).then(() => setAlarmResolutionNote(''));
                  }}
                >
                  ✓ Закрий алармата
                </button>
              </div>
            </div>
          )}
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                if (n.siteId) setSelectedSiteId(n.siteId);
                navigateByTarget(resolveNotificationTargetTab(n));
                close();
              }}
            >
              Отиди към оперативния екран (Модул {String(n.module).padStart(2, '0')})
            </button>
            {site && (
              <button type="button" className="btn" onClick={() => setDrawer({ kind: 'site', id: site.id })}>
                Отвори Картон на обект {site.name}
              </button>
            )}
            <button type="button" className="btn" onClick={() => setDrawer({ kind: 'notifications' })}>
              ← Всички известия
            </button>
          </div>
        </div>
      );
    }
  } else if (drawer.kind === 'movement') {
    const m = state.stockMovements.find((x) => x.id === drawer.id);
    if (m) {
      const mat = state.materials.find((x) => x.id === m.materialId);
      const site = state.sites.find((s) => s.id === m.siteId);
      const wh = state.warehouses.find((w) => w.id === m.warehouseId);
      const targetWh = m.targetWarehouseId
        ? state.warehouses.find((w) => w.id === m.targetWarehouseId)
        : undefined;
      const brig = state.brigades.find((b) => b.id === m.brigadeId);
      const balanceBefore = Number((m.balanceAfter - m.qtyDelta).toFixed(3));
      const packInfo = fmtPackBreakdown(Math.abs(m.qtyDelta), mat);
      const siblingMoves = m.referenceDoc
        ? state.stockMovements.filter(
            (x) => x.referenceDoc === m.referenceDoc && x.type === m.type
          )
        : [m];
      const movementRows = siblingMoves.length > 0 ? siblingMoves : [m];
      const totalDocValueEur = Number(
        movementRows.reduce((s, r) => s + (r.totalCostEur || 0), 0).toFixed(2)
      );

      return (
        <div className="modal-backdrop" onClick={close}>
          <div
            className="modal-card erp-drawer-modal"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="erp-drawer-head">
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <span style={{ fontSize: 17, fontWeight: 800, color: '#0f294a' }}>
                    {m.referenceDoc || m.id}
                  </span>
                  <span
                    className={`badge ${
                      m.qtyDelta >= 0
                        ? 'green'
                        : m.type === 'scrap' || m.type === 'storno'
                          ? 'red'
                          : 'blue'
                    }`}
                  >
                    {fmtMovementTypeBg(m.type)}
                  </span>
                  <OriginBadge origin={m.recordOrigin} />
                </div>
                <div style={{ fontSize: 12, color: '#64748b' }}>
                  Картон на складово движение · {new Date(m.createdAt).toLocaleString('bg-BG')}
                </div>
              </div>
              <button type="button" className="btn btn-sm" onClick={close}>
                Затвори
              </button>
            </div>

            <div
              className="overlay-body"
              style={{
                overflowY: 'auto',
                padding: 18,
                background: '#f4f7fb',
                display: 'flex',
                flexDirection: 'column',
                gap: 14,
              }}
            >
              {/* 3-Column Acumatica Header (Zero empty holes) */}
              <div className="erp-drawer-3col">
                <div className="erp-drawer-col">
                  <div className="erp-drawer-col-title">Документ</div>
                  <div className="erp-drawer-kv">
                    <span>Номер</span>
                    <strong style={{ fontFamily: 'monospace' }}>{m.referenceDoc || m.id}</strong>
                  </div>
                  <div className="erp-drawer-kv">
                    <span>Операция</span>
                    <strong>{fmtMovementTypeBg(m.type)}</strong>
                  </div>
                  <div className="erp-drawer-kv">
                    <span>Дата и час</span>
                    <strong>{m.createdAt.slice(0, 16).replace('T', ' ')}</strong>
                  </div>
                </div>

                <div className="erp-drawer-col">
                  <div className="erp-drawer-col-title">Локация и Отговорник</div>
                  <div className="erp-drawer-kv">
                    <span>Обект</span>
                    <strong>{site ? `${site.name} (${site.code})` : 'Централен склад'}</strong>
                  </div>
                  <div className="erp-drawer-kv">
                    <span>Склад</span>
                    <strong>
                      {wh ? wh.name : m.warehouseId}
                      {targetWh ? ` → ${targetWh.name}` : ''}
                    </strong>
                  </div>
                  <div className="erp-drawer-kv">
                    <span>Отговорник / Получател</span>
                    <strong>
                      {m.actorName}
                      {brig ? ` · ${brig.name}` : ''}
                    </strong>
                  </div>
                </div>

                <div className="erp-drawer-col fin">
                  <div className="erp-drawer-col-title">Количествено и финансово обобщение</div>
                  <div className="erp-drawer-kv">
                    <span>Позиции</span>
                    <strong>{movementRows.length} арт.</strong>
                  </div>
                  <div className="erp-drawer-kv">
                    <span>Салдо (текущ ред)</span>
                    <strong>
                      {balanceBefore} → {m.balanceAfter} {fmtUnitBg(m.unit)}
                    </strong>
                  </div>
                  {canSeePrices && (
                    <div className="erp-drawer-kv">
                      <span>Обща стойност</span>
                      <strong style={{ fontSize: 15, color: '#0f294a' }}>
                        {fmtEur(totalDocValueEur)}
                      </strong>
                    </div>
                  )}
                </div>
              </div>

              {/* Structured Positions Table */}
              <div className="panel" style={{ padding: 0, overflow: 'hidden', flexShrink: 0 }}>
                <div
                  style={{
                    padding: '10px 14px',
                    background: '#f8fafc',
                    borderBottom: '1px solid #e2e8f0',
                    fontWeight: 700,
                    fontSize: 12.5,
                    color: '#0f294a',
                  }}
                >
                  Позиции по операцията ({movementRows.length})
                </div>
                <div className="table-wrap">
                  <table className="erp-doc-table">
                    <thead>
                      <tr>
                        <th style={{ width: 34 }}>№</th>
                        <th>Код</th>
                        <th>Артикул</th>
                        <th>Количество и опаковки</th>
                        <th>Салдо преди → след</th>
                        {canSeePrices && <th>Ед. цена (€)</th>}
                        {canSeePrices && <th>Стойност (€)</th>}
                      </tr>
                    </thead>
                    <tbody>
                      {movementRows.map((rowMv, idx) => {
                        const rowMat = state.materials.find((x) => x.id === rowMv.materialId);
                        const rowBefore = Number((rowMv.balanceAfter - rowMv.qtyDelta).toFixed(3));
                        const rowPack = fmtPackBreakdown(Math.abs(rowMv.qtyDelta), rowMat);
                        const unitPrice =
                          Math.abs(rowMv.qtyDelta) > 0
                            ? Number(((rowMv.totalCostEur || 0) / Math.abs(rowMv.qtyDelta)).toFixed(2))
                            : rowMat?.unitPriceEur || 0;
                        return (
                          <tr
                            key={rowMv.id}
                            className="clickable-row"
                            onClick={() => rowMat && setDrawer({ kind: 'material', id: rowMat.id })}
                          >
                            <td style={{ color: '#94a3b8', fontWeight: 700 }}>
                              {String(idx + 1).padStart(2, '0')}
                            </td>
                            <td style={{ fontFamily: 'monospace', fontWeight: 700, color: '#3b6ea5' }}>
                              {rowMat?.code || rowMv.materialId}
                            </td>
                            <td>
                              <span className="erp-link-btn" style={{ fontWeight: 700 }}>
                                {rowMat?.name || rowMv.materialId}
                              </span>
                            </td>
                            <td>
                              <strong style={{ color: rowMv.qtyDelta >= 0 ? '#15803d' : '#dc2626' }}>
                                {rowMv.qtyDelta > 0 ? `+${rowMv.qtyDelta}` : rowMv.qtyDelta}{' '}
                                {fmtUnitBg(rowMv.unit)}
                              </strong>
                              {rowPack && (
                                <div style={{ fontSize: 11, color: '#64748b' }}>{rowPack}</div>
                              )}
                            </td>
                            <td style={{ whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>
                              {rowBefore} → <strong>{rowMv.balanceAfter}</strong> {fmtUnitBg(rowMv.unit)}
                            </td>
                            {canSeePrices && (
                              <td style={{ fontVariantNumeric: 'tabular-nums' }}>
                                {fmtEur(unitPrice)}
                              </td>
                            )}
                            {canSeePrices && (
                              <td style={{ fontWeight: 700, fontVariantNumeric: 'tabular-nums', color: '#0f294a' }}>
                                {fmtEur(rowMv.totalCostEur)}
                              </td>
                            )}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Reason / Comment Block */}
              <div className="panel" style={{ padding: 13, flexShrink: 0 }}>
                <div style={{ fontSize: 11, color: '#64748b', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                  Основание / Коментар
                </div>
                <div style={{ fontSize: 13.5, fontWeight: 600, color: '#0f294a', marginTop: 4 }}>
                  {m.reason}
                  {packInfo && movementRows.length === 1 ? ` · (${packInfo})` : ''}
                </div>
              </div>
            </div>

            {/* Single Horizontal Acumatica Footer Bar */}
            <div className="erp-drawer-footer">
              <div>
                {m.type !== 'storno' && can('storno_movement', 1) && (
                  <button
                    type="button"
                    className="btn btn-danger-outline btn-sm"
                    onClick={() =>
                      runMutation(
                        (eng, ctx) =>
                          eng.stornoMovement(ctx, {
                            movementId: m.id,
                            reason: 'Контролирано сторно от картон на движение',
                          }),
                        'Складовото движение е сторнирано успешно.'
                      ).then(close)
                    }
                  >
                    Сторно
                  </button>
                )}
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                {m.deliveryId && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => setDrawer({ kind: 'delivery', id: m.deliveryId! })}
                  >
                    Свързан документ
                  </button>
                )}
                {site && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => setDrawer({ kind: 'site', id: site.id })}
                  >
                    Картон на обект
                  </button>
                )}
                {mat && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => setDrawer({ kind: 'material', id: mat.id })}
                  >
                    Картон на артикул
                  </button>
                )}
                <button type="button" className="btn btn-sm btn-primary" onClick={close}>
                  Затвори
                </button>
              </div>
            </div>
          </div>
        </div>
      );
    }
  } else if (drawer.kind === 'kss') {
    const k = state.kssLimits.find((x) => x.id === drawer.id);
    if (k) {
      const site = state.sites.find((s) => s.id === k.siteId);
      const mat = state.materials.find((m) => m.id === k.materialId);
      const pct = k.limitQty > 0 ? Math.round((k.consumedQty / k.limitQty) * 100) : 0;
      const remaining = Math.max(0, Number((k.limitQty - k.consumedQty).toFixed(2)));
      const relatedMoves = state.stockMovements.filter(
        (mv) => mv.siteId === k.siteId && mv.materialId === k.materialId
      );
      const kssHistoryLogs = filterEntityAuditLogs(state.auditLogs, k.id, k.kssCode);
      const budgetEur = k.estimatedBudgetEur ?? Number((k.limitQty * k.plannedPriceEur).toFixed(2));

      return (
        <div className="modal-backdrop" onClick={close}>
          <div className="modal-card erp-drawer-modal" onClick={(e) => e.stopPropagation()}>
            <div className="erp-drawer-head">
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <span style={{ fontSize: 17, fontWeight: 800, color: '#0f294a' }}>
                    {k.kssCode} · {k.categoryName}
                  </span>
                  <span className={`badge ${k.limitMode === 'hard' ? 'red' : 'blue'}`}>
                    {k.limitMode === 'hard' ? 'Твърд лимит' : 'Мек лимит'}
                  </span>
                  <span className={`badge ${pct >= 95 ? 'red' : pct >= 85 ? 'amber' : 'green'}`}>
                    Усвоено {pct}%
                  </span>
                </div>
                <div style={{ fontSize: 12, color: '#64748b' }}>
                  Картон на КСС позиция · {site?.name || k.siteId}
                  {k.levelLabel ? ` · ${k.levelLabel}` : ''}
                </div>
              </div>
              <button type="button" className="btn btn-sm" onClick={close}>
                Затвори
              </button>
            </div>

            <div className="erp-drawer-tabs" role="tablist">
              <button
                type="button"
                className={`erp-drawer-tab ${kssTab === 'overview' ? 'active' : ''}`}
                onClick={() => setKssTab('overview')}
              >
                Общ преглед и лимит
              </button>
              <button
                type="button"
                className={`erp-drawer-tab ${kssTab === 'movements' ? 'active' : ''}`}
                onClick={() => setKssTab('movements')}
              >
                Вложени движения ({relatedMoves.length})
              </button>
              {effectiveRole === 'okd' && (
                <button
                  type="button"
                  className={`erp-drawer-tab ${kssTab === 'edit' ? 'active' : ''}`}
                  onClick={() => setKssTab('edit')}
                >
                  Режим и актуализация
                </button>
              )}
              <button
                type="button"
                className={`erp-drawer-tab ${kssTab === 'history' ? 'active' : ''}`}
                onClick={() => setKssTab('history')}
              >
                История ({kssHistoryLogs.length})
              </button>
            </div>

            <div
              className="overlay-body"
              style={{ overflowY: 'auto', padding: 18, background: '#f4f7fb', display: 'flex', flexDirection: 'column', gap: 14 }}
            >
              {kssTab === 'overview' && (
                <>
                  <div className="erp-drawer-kpi-strip">
                    <div className="erp-drawer-kpi-cell">
                      <div className="erp-drawer-kpi-lbl">Общ лимит / Отключен</div>
                      <div className="erp-drawer-kpi-val">
                        {k.limitQty} {fmtUnitBg(k.unit)}
                      </div>
                      <div style={{ fontSize: 11, color: '#64748b' }}>
                        Отключено: {k.unlockedQty} {fmtUnitBg(k.unit)}
                      </div>
                    </div>
                    <div className="erp-drawer-kpi-cell">
                      <div className="erp-drawer-kpi-lbl">Вложено / Остатък</div>
                      <div className="erp-drawer-kpi-val" style={{ color: pct >= 95 ? '#dc2626' : '#15803d' }}>
                        {k.consumedQty} {fmtUnitBg(k.unit)}
                      </div>
                      <div style={{ fontSize: 11, color: '#64748b' }}>
                        Остатък: {remaining} {fmtUnitBg(k.unit)}
                      </div>
                    </div>
                    <div className="erp-drawer-kpi-cell">
                      <div className="erp-drawer-kpi-lbl">Планов бюджет</div>
                      <div className="erp-drawer-kpi-val">{safeEur(budgetEur)}</div>
                      <div style={{ fontSize: 11, color: '#64748b' }}>
                        Ед. цена: {safeEur(k.plannedPriceEur)}
                      </div>
                    </div>
                    <div className="erp-drawer-kpi-cell">
                      <div className="erp-drawer-kpi-lbl">Реален разход</div>
                      <div className="erp-drawer-kpi-val">{safeEur(k.actualCostEur)}</div>
                      <div style={{ fontSize: 11, color: '#64748b' }}>
                        Режим: {k.limitMode === 'hard' ? 'Твърд (блок)' : 'Мек (аларма)'}
                      </div>
                    </div>
                  </div>

                  <div className="erp-drawer-3col">
                    <div className="erp-drawer-col">
                      <div className="erp-drawer-col-title">Позиция</div>
                      <div className="erp-drawer-kv">
                        <span>КСС код</span>
                        <strong style={{ fontFamily: 'monospace' }}>{k.kssCode}</strong>
                      </div>
                      <div className="erp-drawer-kv">
                        <span>Наименование</span>
                        <strong>{k.categoryName}</strong>
                      </div>
                      <div className="erp-drawer-kv">
                        <span>Ниво / Кота</span>
                        <strong>{k.levelLabel || k.levelCode || 'Общо за обекта'}</strong>
                      </div>
                    </div>
                    <div className="erp-drawer-col">
                      <div className="erp-drawer-col-title">Обект и артикул</div>
                      <div className="erp-drawer-kv">
                        <span>Обект</span>
                        <strong>{site ? `${site.name} (${site.code})` : k.siteId}</strong>
                      </div>
                      <div className="erp-drawer-kv">
                        <span>Свързан артикул</span>
                        <strong>{mat ? `${mat.name} (${mat.code})` : k.materialId}</strong>
                      </div>
                      <div className="erp-drawer-kv">
                        <span>Мерна единица</span>
                        <strong>{fmtUnitBg(k.unit, true)}</strong>
                      </div>
                    </div>
                    <div className="erp-drawer-col fin">
                      <div className="erp-drawer-col-title">Контрол и лимит</div>
                      <div className="erp-drawer-kv">
                        <span>Усвояване</span>
                        <strong>{pct}%</strong>
                      </div>
                      <div className="erp-drawer-kv">
                        <span>Резервирано</span>
                        <strong>{k.committedQty} {fmtUnitBg(k.unit)}</strong>
                      </div>
                      <div className="erp-drawer-kv">
                        <span>Технологичен брак</span>
                        <strong>{k.wastePct ?? 0}%</strong>
                      </div>
                    </div>
                  </div>

                  <div className="panel" style={{ padding: 14, flexShrink: 0 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12.5, fontWeight: 700, marginBottom: 8, color: '#0f294a' }}>
                      <span>Усвояване на КСС лимит ({pct}%)</span>
                      <span style={{ color: '#64748b', fontWeight: 600 }}>
                        При 85% предупреждение · При 100% блокировка (при Твърд режим)
                      </span>
                    </div>
                    <div className="progress-track" style={{ height: 12 }}>
                      <div
                        className={`progress-fill ${pct >= 95 ? 'red' : pct >= 85 ? 'amber' : ''}`}
                        style={{ width: `${Math.min(100, pct)}%` }}
                      />
                    </div>
                  </div>
                </>
              )}

              {kssTab === 'movements' && (
                <div className="panel" style={{ padding: 0, overflow: 'hidden', flexShrink: 0 }}>
                  <div className="table-wrap">
                    <table className="erp-doc-table">
                      <thead>
                        <tr>
                          <th>Дата</th>
                          <th>Операция</th>
                          <th>Количество</th>
                          <th>Стойност (€)</th>
                          <th>Основание / Изпълнител</th>
                        </tr>
                      </thead>
                      <tbody>
                        {relatedMoves.length === 0 ? (
                          <tr>
                            <td colSpan={5} style={{ textAlign: 'center', padding: 26, color: '#64748b' }}>
                              Няма регистрирани складови движения по тази КСС позиция.
                            </td>
                          </tr>
                        ) : (
                          relatedMoves.map((mv) => (
                            <tr
                              key={mv.id}
                              className="clickable-row"
                              onClick={() => setDrawer({ kind: 'movement', id: mv.id })}
                            >
                              <td>{mv.createdAt.slice(0, 16).replace('T', ' ')}</td>
                              <td><span className="badge blue">{fmtMovementTypeBg(mv.type)}</span></td>
                              <td style={{ fontWeight: 700 }}>{mv.qtyDelta} {fmtUnitBg(mv.unit)}</td>
                              <td style={{ fontWeight: 700 }}>{safeEur(mv.totalCostEur)}</td>
                              <td>{mv.reason} · {mv.actorName}</td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {kssTab === 'edit' && effectiveRole === 'okd' && (
                <div className="panel" style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 12, flexShrink: 0 }}>
                  <div style={{ fontWeight: 700, fontSize: 13.5, color: '#0f294a' }}>
                    Управление на лимит и контролен режим (ОКД)
                  </div>
                  <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() =>
                        runMutation(
                          (eng, ctx) =>
                            eng.updateKssLimit(ctx, {
                              kssId: k.id,
                              limitQty: Number((k.limitQty * 1.1).toFixed(2)),
                              limitMode: k.limitMode,
                            }),
                          `КСС лимитът за „${k.kssCode}“ е увеличен с +10%.`
                        )
                      }
                    >
                      +10% Актуализация на КСС лимит (Анекс)
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() =>
                        runMutation(
                          (eng, ctx) =>
                            eng.updateKssLimit(ctx, {
                              kssId: k.id,
                              limitQty: k.limitQty,
                              limitMode: k.limitMode === 'hard' ? 'soft' : 'hard',
                            }),
                          `Режимът на „${k.kssCode}“ е сменен на ${k.limitMode === 'hard' ? 'Мек' : 'Твърд'}.`
                        )
                      }
                    >
                      Превключи режим на: {k.limitMode === 'hard' ? 'Мек (Предупреждение)' : 'Твърд (Блок)'}
                    </button>
                  </div>
                </div>
              )}

              {kssTab === 'history' && (
                <EntityHistoryTab
                  entityId={k.id}
                  entityCode={k.kssCode}
                  auditLogs={state.auditLogs}
                  onSelectAuditLog={(aId) => setDrawer({ kind: 'audit', id: aId })}
                />
              )}
            </div>

            <div className="erp-drawer-footer">
              <div>
                {effectiveRole === 'okd' && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() =>
                      runMutation(
                        (eng, ctx) =>
                          eng.updateKssLimit(ctx, {
                            kssId: k.id,
                            limitQty: Number((k.limitQty * 1.1).toFixed(2)),
                            limitMode: k.limitMode,
                          }),
                        `КСС лимитът за „${k.kssCode}“ е увеличен с +10%.`
                      )
                    }
                  >
                    +10% Анекс КСС
                  </button>
                )}
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                {site && (
                  <button type="button" className="btn btn-sm" onClick={() => setDrawer({ kind: 'site', id: site.id })}>
                    Картон на обект
                  </button>
                )}
                {mat && (
                  <button type="button" className="btn btn-sm" onClick={() => setDrawer({ kind: 'material', id: mat.id })}>
                    Картон на артикул
                  </button>
                )}
                <button type="button" className="btn btn-sm btn-primary" onClick={close}>
                  Затвори
                </button>
              </div>
            </div>
          </div>
        </div>
      );
    }
  } else if (drawer.kind === 'supplier') {
    const sup = state.suppliers.find((x) => x.id === drawer.id);
    if (sup) {
      const supOrders = state.orders.filter((o) => o.supplierId === sup.id);
      const supOffers = state.offers.filter((o) => o.supplierId === sup.id);
      const supInvoices = state.invoices.filter((i) => i.supplierId === sup.id);
      const eKey = `sup_${sup.id}`;
      const editName = getMasterEditVal(eKey, 'name', sup.name);
      const editEik = getMasterEditVal(eKey, 'eik', sup.eik);
      const editVatNo = getMasterEditVal(eKey, 'vatNumber', sup.vatNumber || `BG${sup.eik}`);
      const editMol = getMasterEditVal(eKey, 'molName', sup.molName || '');
      const editRegAddr = getMasterEditVal(eKey, 'registeredAddress', sup.registeredAddress || '');
      const editWhAddr = getMasterEditVal(eKey, 'warehouseAddress', sup.warehouseAddress || '');
      const editBank = getMasterEditVal(eKey, 'bankName', sup.bankName || 'УниКредит Булбанк АД');
      const editIban = getMasterEditVal(eKey, 'iban', sup.iban || '');
      const editBic = getMasterEditVal(eKey, 'bic', sup.bic || 'UNCRBGSF');
      const editCat = getMasterEditVal(eKey, 'category', sup.category);
      const editTerms = getMasterEditVal(eKey, 'paymentTermsDays', sup.paymentTermsDays);
      const editLimit = getMasterEditVal(eKey, 'creditLimitEur', sup.creditLimitEur || 85000);
      const editIncoterms = getMasterEditVal(eKey, 'incoterms', sup.incoterms || 'DDP Обект');
      const editBonus = getMasterEditVal(eKey, 'retroBonusPct', sup.retroBonusPct);
      const editContact = getMasterEditVal(eKey, 'contactName', sup.contactName);
      const editPhone = getMasterEditVal(eKey, 'phone', sup.phone);
      const editEmail = getMasterEditVal(eKey, 'email', sup.email);
      const editLogContact = getMasterEditVal(eKey, 'logisticsContactName', sup.logisticsContactName || '');
      const editLogPhone = getMasterEditVal(eKey, 'logisticsPhone', sup.logisticsPhone || '');
      const editAccContact = getMasterEditVal(eKey, 'accountingContactName', sup.accountingContactName || '');
      const editAccPhone = getMasterEditVal(eKey, 'accountingPhone', sup.accountingPhone || '');
      const editAccEmail = getMasterEditVal(eKey, 'accountingEmail', sup.accountingEmail || '');

      title = `Картон на Доставчик · ${sup.code || sup.id} · ${sup.name}`;
      subtitle = `ЕИК: ${sup.eik} · ЗДДС: ${sup.vatRegistered !== false ? (sup.vatNumber || `BG${sup.eik}`) : 'Без ЗДДС'} · Категория: ${sup.category} · Рейтинг: ${sup.rating.toFixed(1)} / 5.0`;
      body = (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {/* 3 Sectioned Master-Data Columns ("Библията на Артекс") */}
          <div className="erp-drawer-3col">
            <div className="erp-drawer-col">
              <div className="erp-drawer-col-title">1. Фирмени и данъчни данни</div>
              <div className="erp-drawer-kv">
                <span>Код / Фирма</span>
                <strong>{sup.code || sup.id} · {sup.name}</strong>
              </div>
              <div className="erp-drawer-kv">
                <span>ЕИК / ЗДДС №</span>
                <strong style={{ fontFamily: 'monospace' }}>
                  {sup.eik} · {sup.vatRegistered !== false ? (sup.vatNumber || `BG${sup.eik}`) : 'Без ЗДДС'}
                </strong>
              </div>
              <div className="erp-drawer-kv">
                <span>МОЛ / Управител</span>
                <strong>{sup.molName || sup.contactName}</strong>
              </div>
              <div className="erp-drawer-kv">
                <span>Седалище</span>
                <strong>{sup.registeredAddress || 'гр. София'}</strong>
              </div>
              <div className="erp-drawer-kv">
                <span>Склад / Товарене</span>
                <strong>{sup.warehouseAddress || 'Централна складова база'}</strong>
              </div>
            </div>

            <div className="erp-drawer-col">
              <div className="erp-drawer-col-title">2. Банкови и търговски условия</div>
              <div className="erp-drawer-kv">
                <span>Обслужваща банка</span>
                <strong>{sup.bankName || 'УниКредит Булбанк АД'} ({sup.bic || 'UNCRBGSF'})</strong>
              </div>
              <div className="erp-drawer-kv">
                <span>IBAN сметка</span>
                <strong style={{ fontFamily: 'monospace', fontSize: 12 }}>{sup.iban || '-'}</strong>
              </div>
              <div className="erp-drawer-kv">
                <span>Категория</span>
                <strong>{sup.category}</strong>
              </div>
              <div className="erp-drawer-kv">
                <span>Падеж и Incoterms</span>
                <strong>{sup.paymentTermsDays} дни · {sup.incoterms || 'DDP Обект'}</strong>
              </div>
              <div className="erp-drawer-kv">
                <span>Кредитен лимит / Бонус</span>
                <strong>{safeEur(sup.creditLimitEur || 85000)} · {sup.retroBonusPct}% бонус</strong>
              </div>
            </div>

            <div className="erp-drawer-col fin">
              <div className="erp-drawer-col-title">3. Контакти за бърза връзка</div>
              <div className="erp-drawer-kv">
                <span>Търговски мениджър</span>
                <strong>
                  {sup.contactName} ·{' '}
                  <a href={`tel:${sup.phone}`} style={{ color: '#0f4c81' }}>
                    {sup.phone}
                  </a>
                </strong>
              </div>
              <div className="erp-drawer-kv">
                <span>Търговски имейл</span>
                <strong>
                  <a href={`mailto:${sup.email}`} style={{ color: '#0f4c81' }}>
                    {sup.email}
                  </a>
                </strong>
              </div>
              <div className="erp-drawer-kv">
                <span>Експедиция / Логистика</span>
                <strong>
                  {sup.logisticsContactName || 'Дежурен диспечер'} ·{' '}
                  <a href={`tel:${sup.logisticsPhone || sup.phone}`} style={{ color: '#0f4c81' }}>
                    {sup.logisticsPhone || sup.phone}
                  </a>
                </strong>
              </div>
              <div className="erp-drawer-kv">
                <span>Счетоводство</span>
                <strong>
                  {sup.accountingContactName || 'Гл. счетоводител'} ·{' '}
                  <a href={`tel:${sup.accountingPhone || sup.phone}`} style={{ color: '#0f4c81' }}>
                    {sup.accountingPhone || sup.phone}
                  </a>
                </strong>
              </div>
              {sup.accountingEmail && (
                <div className="erp-drawer-kv">
                  <span>Счетоводен имейл</span>
                  <strong>
                    <a href={`mailto:${sup.accountingEmail}`} style={{ color: '#0f4c81' }}>
                      {sup.accountingEmail}
                    </a>
                  </strong>
                </div>
              )}
            </div>
          </div>

          {!roleReadOnly && (can('edit_supplier', 3) || can('create_supplier', 3)) && (
            <div className="panel" style={{ padding: 14 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
                <strong style={{ fontSize: 13.5, color: 'var(--erp-navy)' }}>
                  Редактирай картон на доставчика („Библията на Артекс“)
                </strong>
                <span className="badge slate">Одитирана редакция</span>
              </div>
              <div className="grid-3" style={{ gap: 10 }}>
                <label className="form-field">
                  <span className="form-label">Фирма / Наименование</span>
                  <input className="input" value={editName} onChange={(e) => setMasterEditVal(eKey, 'name', e.target.value)} />
                </label>
                <label className="form-field">
                  <span className="form-label">ЕИК и ЗДДС №</span>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <input className="input" value={editEik} onChange={(e) => setMasterEditVal(eKey, 'eik', e.target.value)} />
                    <input className="input" value={editVatNo} onChange={(e) => setMasterEditVal(eKey, 'vatNumber', e.target.value)} />
                  </div>
                </label>
                <label className="form-field">
                  <span className="form-label">МОЛ / Управител</span>
                  <input className="input" value={editMol} onChange={(e) => setMasterEditVal(eKey, 'molName', e.target.value)} />
                </label>
                <label className="form-field">
                  <span className="form-label">Адрес по регистрация</span>
                  <input className="input" value={editRegAddr} onChange={(e) => setMasterEditVal(eKey, 'registeredAddress', e.target.value)} />
                </label>
                <label className="form-field">
                  <span className="form-label">Склад / Адрес за товарене</span>
                  <input className="input" value={editWhAddr} onChange={(e) => setMasterEditVal(eKey, 'warehouseAddress', e.target.value)} />
                </label>
                <label className="form-field">
                  <span className="form-label">Обслужваща банка и BIC</span>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <input className="input" value={editBank} onChange={(e) => setMasterEditVal(eKey, 'bankName', e.target.value)} />
                    <input className="input" style={{ width: 95 }} value={editBic} onChange={(e) => setMasterEditVal(eKey, 'bic', e.target.value)} />
                  </div>
                </label>
                <label className="form-field">
                  <span className="form-label">IBAN сметка</span>
                  <input className="input" value={editIban} onChange={(e) => setMasterEditVal(eKey, 'iban', e.target.value)} />
                </label>
                <label className="form-field">
                  <span className="form-label">Падеж (дни) / Лимит (€) / Бонус %</span>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <input className="input" type="number" style={{ width: 70 }} value={editTerms} onChange={(e) => setMasterEditVal(eKey, 'paymentTermsDays', e.target.value)} />
                    <input className="input" type="number" value={editLimit} onChange={(e) => setMasterEditVal(eKey, 'creditLimitEur', e.target.value)} />
                    <input className="input" type="number" step="0.1" style={{ width: 70 }} value={editBonus} onChange={(e) => setMasterEditVal(eKey, 'retroBonusPct', e.target.value)} />
                  </div>
                </label>
                <label className="form-field">
                  <span className="form-label">Incoterms / Категория</span>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <ErpCombobox
                      className="select"
                      value={editIncoterms}
                      onChange={(e) => setMasterEditVal(eKey, 'incoterms', e.target.value)}
                    >
                      <option value="DDP Обект">DDP Обект</option>
                      <option value="EXW Склад доставчик">EXW Склад доставчик</option>
                      <option value="FCA База">FCA База</option>
                    </ErpCombobox>
                    <input className="input" value={editCat} onChange={(e) => setMasterEditVal(eKey, 'category', e.target.value)} />
                  </div>
                </label>
                <label className="form-field">
                  <span className="form-label">Търговски контакт (Име, Тел., Имейл)</span>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <input className="input" value={editContact} onChange={(e) => setMasterEditVal(eKey, 'contactName', e.target.value)} />
                    <input className="input" value={editPhone} onChange={(e) => setMasterEditVal(eKey, 'phone', e.target.value)} />
                    <input className="input" value={editEmail} onChange={(e) => setMasterEditVal(eKey, 'email', e.target.value)} />
                  </div>
                </label>
                <label className="form-field">
                  <span className="form-label">Експедиция / Логистика (Име и Тел.)</span>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <input className="input" value={editLogContact} onChange={(e) => setMasterEditVal(eKey, 'logisticsContactName', e.target.value)} />
                    <input className="input" value={editLogPhone} onChange={(e) => setMasterEditVal(eKey, 'logisticsPhone', e.target.value)} />
                  </div>
                </label>
                <label className="form-field">
                  <span className="form-label">Счетоводство (Име, Тел., Имейл)</span>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <input className="input" value={editAccContact} onChange={(e) => setMasterEditVal(eKey, 'accountingContactName', e.target.value)} />
                    <input className="input" value={editAccPhone} onChange={(e) => setMasterEditVal(eKey, 'accountingPhone', e.target.value)} />
                    <input className="input" value={editAccEmail} onChange={(e) => setMasterEditVal(eKey, 'accountingEmail', e.target.value)} />
                  </div>
                </label>
              </div>
              <div style={{ marginTop: 10 }}>
                <EntityPhotoUploader
                  uid={storageUid || actorCtx.actorId}
                  folder="partners"
                  recordId={sup.id}
                  label="Снимка / Лого на доставчика"
                  photoUrl={getMasterEditVal(eKey, 'photoUrl', sup.photoUrl || '') || undefined}
                  photoStoragePath={getMasterEditVal(eKey, 'photoStoragePath', sup.photoStoragePath || '') || undefined}
                  onChange={({ photoUrl, photoStoragePath }) => {
                    setMasterEditVal(eKey, 'photoUrl', photoUrl || '');
                    setMasterEditVal(eKey, 'photoStoragePath', photoStoragePath || '');
                  }}
                />
              </div>
              <div style={{ marginTop: 10, display: 'flex', justifyContent: 'flex-end' }}>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() =>
                    runMutation(
                      (eng, ctx) =>
                        eng.updateSupplier(ctx, {
                          supplierId: sup.id,
                          name: editName,
                          eik: editEik,
                          vatNumber: editVatNo,
                          molName: editMol,
                          registeredAddress: editRegAddr,
                          warehouseAddress: editWhAddr,
                          bankName: editBank,
                          iban: editIban,
                          bic: editBic,
                          category: editCat,
                          paymentTermsDays: Number(editTerms || 30),
                          creditLimitEur: Number(editLimit || 85000),
                          incoterms: editIncoterms as IncotermsCode,
                          retroBonusPct: Number(editBonus || 0),
                          contactName: editContact,
                          phone: editPhone,
                          email: editEmail,
                          logisticsContactName: editLogContact,
                          logisticsPhone: editLogPhone,
                          accountingContactName: editAccContact,
                          accountingPhone: editAccPhone,
                          accountingEmail: editAccEmail,
                          photoUrl: getMasterEditVal(eKey, 'photoUrl', sup.photoUrl || ''),
                          photoStoragePath: getMasterEditVal(eKey, 'photoStoragePath', sup.photoStoragePath || ''),
                        }),
                      `Картонът на доставчик ${sup.name} е обновен успешно.`
                    )
                  }
                >
                  Запази картона на доставчика
                </button>
              </div>
            </div>
          )}

          <div className="panel" style={{ padding: 14 }}>
            <div style={{ fontWeight: 700, color: 'var(--erp-navy)', marginBottom: 8 }}>
              Активни поръчки ({supOrders.length}), Оферти ({supOffers.length}) и Фактури ({supInvoices.length})
            </div>
            {supOrders.length > 0 && (
              <div className="table-wrap">
                <table className="erp-table">
                  <thead>
                    <tr>
                      <th>Поръчка №</th>
                      <th>Позиции</th>
                      <th>Стойност (€)</th>
                      <th>Статус</th>
                    </tr>
                  </thead>
                  <tbody>
                    {supOrders.map((o) => (
                      <tr key={o.id} className="clickable-row" onClick={() => setDrawer({ kind: 'order', id: o.id })}>
                        <td><strong>{o.code}</strong></td>
                        <td>{o.items.map((it) => `${it.materialName} (${it.qtyOrdered} ${fmtUnitBg(it.unit)})`).join(', ')}</td>
                        <td><strong>{fmtEur(o.totalAmountEur)}</strong></td>
                        <td><span className="badge blue">{fmtStatusBg(o.status, 'order')}</span></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      );
    }
  } else if (drawer.kind === 'offer') {
    const off = state.offers.find((x) => x.id === drawer.id);
    if (off) {
      const sup = state.suppliers.find((s) => s.id === off.supplierId);
      const mat = state.materials.find((m) => m.id === off.materialId);
      const site = state.sites.find((s) => s.id === off.siteId);
      const offerLines =
        off.items && off.items.length > 0
          ? off.items
          : (() => {
              const base = mat
                ? resolveActiveBaselinePrice(state, mat.id, off.id)
                : { priceEur: off.unitPriceEur, source: 'Каталог' };
              const diffUnit = Number((off.unitPriceEur - base.priceEur).toFixed(2));
              const diffPct =
                base.priceEur > 0 ? Number(((diffUnit / base.priceEur) * 100).toFixed(1)) : 0;
              return [
                {
                  lineId: 'LEG-1',
                  rawDescription: mat?.name || off.materialId,
                  materialId: mat?.id,
                  materialCode: mat?.code || off.materialId,
                  materialName: mat?.name || off.materialId,
                  unit: mat?.unit || 'бр.',
                  quantity: 1,
                  offeredUnitPriceEur: off.unitPriceEur,
                  activePriceEur: base.priceEur,
                  activePriceSource: base.source,
                  varianceEurPerUnit: diffUnit,
                  variancePct: diffPct,
                  lineOfferedTotalEur: off.unitPriceEur,
                  lineActiveTotalEur: base.priceEur,
                  lineSavingsEur: Number((base.priceEur - off.unitPriceEur).toFixed(2)),
                },
              ];
            })();
      const totalOffered = Number(offerLines.reduce((s, r) => s + r.lineOfferedTotalEur, 0).toFixed(2));
      const totalActive = Number(offerLines.reduce((s, r) => s + r.lineActiveTotalEur, 0).toFixed(2));
      const netSavings = Number((totalActive - totalOffered).toFixed(2));
      const netSavingsPct = totalActive > 0 ? Number(((netSavings / totalActive) * 100).toFixed(1)) : 0;
      const offerHistoryLogs = filterEntityAuditLogs(state.auditLogs, off.id, off.code);
      const oKey = `off_${off.id}`;
      const editOffTitle = getMasterEditVal(oKey, 'title', off.title || '');
      const editOffSupId = getMasterEditVal(oKey, 'supplierId', off.supplierId);
      const editOffSiteId = getMasterEditVal(oKey, 'siteId', off.siteId || '');
      const editOffPrice = getMasterEditVal(oKey, 'unitPriceEur', off.unitPriceEur);
      const editOffValid = getMasterEditVal(oKey, 'validUntil', off.validUntil);
      const editOffDays = getMasterEditVal(oKey, 'deliveryDays', off.deliveryDays ?? 5);
      const editOffTerms = getMasterEditVal(oKey, 'paymentTerms', off.paymentTerms || '30 дни');
      const editOffIncoterms = getMasterEditVal(oKey, 'incoterms', off.incoterms || 'DDP Обект');
      const editOffContact = getMasterEditVal(oKey, 'contactPerson', off.contactPerson || sup?.contactName || '');
      const editOffNotes = getMasterEditVal(oKey, 'notes', off.notes || '');
      const editOffStatus = getMasterEditVal(oKey, 'status', off.status);
      const canEditOffer =
        !roleReadOnly &&
        (effectiveRole === 'okd' || effectiveRole === 'operator' || effectiveRole === 'buyer');

      return (
        <div className="modal-backdrop" onClick={close}>
          <div className="modal-card erp-drawer-modal" onClick={(e) => e.stopPropagation()}>
            <div className="erp-drawer-head">
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <span style={{ fontSize: 17, fontWeight: 800, color: '#0f294a' }}>
                    {off.code}
                  </span>
                  <span className={`badge ${off.status === 'selected' ? 'green' : off.status === 'active' ? 'blue' : 'slate'}`}>
                    {fmtStatusBg(off.status)}
                  </span>
                  <span className={`badge ${netSavings >= 0 ? 'green' : 'red'}`}>
                    {netSavings >= 0 ? `Печелим +${safeEur(netSavings)} (+${netSavingsPct}%)` : `По-скъпо ${safeEur(netSavings)} (${netSavingsPct}%)`}
                  </span>
                </div>
                <div style={{ fontSize: 12, color: '#64748b' }}>
                  {off.title || `Оферта от ${sup?.name || off.supplierId}`} · {offerLines.length} поз.
                </div>
              </div>
              <button type="button" className="btn btn-sm" onClick={close}>
                Затвори
              </button>
            </div>

            <div className="erp-drawer-tabs" role="tablist">
              <button
                type="button"
                className={`erp-drawer-tab ${offerTab === 'items' ? 'active' : ''}`}
                onClick={() => setOfferTab('items')}
              >
                Позиции и ценови анализ ({offerLines.length})
              </button>
              <button
                type="button"
                className={`erp-drawer-tab ${offerTab === 'terms' ? 'active' : ''}`}
                onClick={() => setOfferTab('terms')}
              >
                Условия и прикачен скан
              </button>
              {canEditOffer && (
                <button
                  type="button"
                  className={`erp-drawer-tab ${offerTab === 'edit' ? 'active' : ''}`}
                  onClick={() => setOfferTab('edit')}
                >
                  Редакция
                </button>
              )}
              <button
                type="button"
                className={`erp-drawer-tab ${offerTab === 'history' ? 'active' : ''}`}
                onClick={() => setOfferTab('history')}
              >
                История ({offerHistoryLogs.length})
              </button>
            </div>

            <div
              className="overlay-body"
              style={{ overflowY: 'auto', padding: 18, background: '#f4f7fb', display: 'flex', flexDirection: 'column', gap: 14 }}
            >
              <div className="erp-drawer-3col">
                <div className="erp-drawer-col">
                  <div className="erp-drawer-col-title">Документ</div>
                  <div className="erp-drawer-kv">
                    <span>Оферта №</span>
                    <strong>{off.code}</strong>
                  </div>
                  <div className="erp-drawer-kv">
                    <span>Валидна до</span>
                    <strong>{off.validUntil}</strong>
                  </div>
                  <div className="erp-drawer-kv">
                    <span>Тип</span>
                    <strong>{off.isClosedOffer ? 'Закрита тръжна' : off.isFramework ? 'Рамкова' : 'Стандартна'}</strong>
                  </div>
                </div>
                <div className="erp-drawer-col">
                  <div className="erp-drawer-col-title">Доставчик и условия</div>
                  <div className="erp-drawer-kv">
                    <span>Доставчик</span>
                    <strong>{sup?.name || off.supplierId}</strong>
                  </div>
                  <div className="erp-drawer-kv">
                    <span>Обект</span>
                    <strong>{site ? site.name : 'Всички обекти'}</strong>
                  </div>
                  <div className="erp-drawer-kv">
                    <span>Плащане / Срок</span>
                    <strong>{off.paymentTerms || '30 дни'}{off.deliveryDays ? ` · ${off.deliveryDays} д.` : ''}</strong>
                  </div>
                </div>
                <div className="erp-drawer-col fin">
                  <div className="erp-drawer-col-title">Сравнение с ценова листа</div>
                  <div className="erp-drawer-kv">
                    <span>По офертата</span>
                    <strong>{safeEur(totalOffered)}</strong>
                  </div>
                  <div className="erp-drawer-kv">
                    <span>Действаща база</span>
                    <strong>{safeEur(totalActive)}</strong>
                  </div>
                  <div className="erp-drawer-kv">
                    <span>{netSavings >= 0 ? 'Икономия' : 'Оскъпяване'}</span>
                    <strong style={{ color: netSavings >= 0 ? '#15803d' : '#dc2626', fontSize: 15 }}>
                      {netSavings >= 0 ? '+' : ''}
                      {safeEur(netSavings)} ({netSavingsPct}%)
                    </strong>
                  </div>
                </div>
              </div>

              {offerTab === 'items' ? (
                <div className="panel" style={{ padding: 0, overflow: 'hidden', flexShrink: 0 }}>
                  <div className="table-wrap">
                    <table className="erp-doc-table">
                      <thead>
                        <tr>
                          <th style={{ width: 34 }}>№</th>
                          <th>Артикул / Код</th>
                          <th>К-во</th>
                          <th>Офертна цена (€)</th>
                          <th>Действаща цена (€)</th>
                          <th>Печелим / Губим</th>
                          <th>Сума (€)</th>
                        </tr>
                      </thead>
                      <tbody>
                        {offerLines.map((row, idx) => {
                          const gain = row.lineSavingsEur > 0.01;
                          const loss = row.lineSavingsEur < -0.01;
                          return (
                            <tr
                              key={row.lineId}
                              className={row.materialId ? 'clickable-row' : undefined}
                              onClick={() => row.materialId && setDrawer({ kind: 'material', id: row.materialId })}
                            >
                              <td style={{ color: '#94a3b8', fontWeight: 700 }}>{String(idx + 1).padStart(2, '0')}</td>
                              <td>
                                <strong style={{ color: '#0f294a' }}>{row.materialName}</strong>
                                <div style={{ fontSize: 11, color: '#64748b' }}>
                                  {row.materialCode || '-'}
                                  {row.rawDescription && row.rawDescription !== row.materialName
                                    ? ` · Оферта: „${row.rawDescription}“`
                                    : ''}
                                </div>
                              </td>
                              <td style={{ whiteSpace: 'nowrap' }}>{row.quantity} {fmtUnitBg(row.unit)}</td>
                              <td style={{ fontWeight: 700 }}>{safeEur(row.offeredUnitPriceEur)}</td>
                              <td>
                                <div>{safeEur(row.activePriceEur)}</div>
                                <div style={{ fontSize: 10.5, color: '#64748b' }}>{row.activePriceSource}</div>
                              </td>
                              <td>
                                {gain ? (
                                  <span className="badge green">
                                    Печелим {row.variancePct}% (+{safeEur(row.lineSavingsEur)})
                                  </span>
                                ) : loss ? (
                                  <span className="badge red">
                                    По-скъпо +{row.variancePct}% ({safeEur(row.lineSavingsEur)})
                                  </span>
                                ) : (
                                  <span className="badge slate">0%</span>
                                )}
                              </td>
                              <td style={{ fontWeight: 700, color: '#0f294a' }}>{safeEur(row.lineOfferedTotalEur)}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              ) : (
                <div className="panel" style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 10, flexShrink: 0 }}>
                  <div style={{ fontSize: 13, fontWeight: 700, color: '#0f294a' }}>
                    Търговски условия и сканирана оферта
                  </div>
                  <div style={{ fontSize: 12.5, color: '#334155' }}>
                    Франкировка: <strong>{off.incoterms || 'До обект'}</strong> · Контакт: <strong>{off.contactPerson || sup?.contactName || '-'}</strong>
                  </div>
                  <div style={{ fontSize: 12.5, color: '#334155' }}>
                    Прикачен файл:{' '}
                    {off.attachmentName ? (
                      off.attachmentUrl ? (
                        <a
                          href={off.attachmentUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="badge green"
                          style={{ textDecoration: 'underline', cursor: 'pointer' }}
                        >
                          {off.attachmentName} (Отвори скан)
                        </a>
                      ) : (
                        <span className="badge green">{off.attachmentName}</span>
                      )
                    ) : (
                      <span className="badge amber">Няма прикачен файл</span>
                    )}
                  </div>
                  {off.attachmentUrl && (
                    <div
                      style={{
                        border: '1px solid #cbd5e1',
                        borderRadius: 7,
                        overflow: 'hidden',
                        background: '#ffffff',
                        height: 220,
                      }}
                    >
                      {off.attachmentName?.toLowerCase().endsWith('.pdf') ? (
                        <iframe
                          src={off.attachmentUrl}
                          title={off.attachmentName}
                          style={{ width: '100%', height: '100%', border: 0 }}
                        />
                      ) : (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={off.attachmentUrl}
                          alt={off.attachmentName || 'Скан оферта'}
                          style={{ width: '100%', height: '100%', objectFit: 'contain' }}
                        />
                      )}
                    </div>
                  )}
                  {off.aiParsedSummary && (
                    <div style={{ fontSize: 12, color: '#1e3a5f', background: '#f0f6fc', padding: 10, borderRadius: 7 }}>
                      {off.aiParsedSummary}
                    </div>
                  )}
                  {off.notes && (
                    <div style={{ fontSize: 12.5, color: '#475569' }}>
                      Коментар: <strong>{off.notes}</strong>
                    </div>
                  )}
                </div>
              )}

              {offerTab === 'edit' && canEditOffer && (
                <div className="panel" style={{ padding: 14, flexShrink: 0 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
                    <strong style={{ fontSize: 13.5, color: '#0f294a' }}>
                      Редакция на оферта {off.code}
                    </strong>
                    <span className="badge slate">Одитирана редакция</span>
                  </div>
                  <div className="grid-3" style={{ gap: 10 }}>
                    <label className="form-field">
                      <span className="form-label">Заглавие на офертата</span>
                      <input className="input" value={editOffTitle} onChange={(e) => setMasterEditVal(oKey, 'title', e.target.value)} />
                    </label>
                    <label className="form-field">
                      <span className="form-label">Доставчик</span>
                      <ErpCombobox
                        className="select"
                        value={editOffSupId}
                        onChange={(e) => setMasterEditVal(oKey, 'supplierId', e.target.value)}
                      >
                        {state.suppliers.filter((s) => !s.archived).map((s) => (
                          <option key={s.id} value={s.id}>{s.name}</option>
                        ))}
                      </ErpCombobox>
                    </label>
                    <label className="form-field">
                      <span className="form-label">Обект</span>
                      <ErpCombobox
                        className="select"
                        value={editOffSiteId}
                        onChange={(e) => setMasterEditVal(oKey, 'siteId', e.target.value)}
                      >
                        <option value="">Всички обекти (рамкова)</option>
                        {state.sites.filter((s) => !s.archived).map((s) => (
                          <option key={s.id} value={s.id}>{s.code} · {s.name}</option>
                        ))}
                      </ErpCombobox>
                    </label>
                    <label className="form-field">
                      <span className="form-label">Ед. цена (€) и Валидна до</span>
                      <div style={{ display: 'flex', gap: 6 }}>
                        <input className="input" type="number" step="0.01" value={editOffPrice} onChange={(e) => setMasterEditVal(oKey, 'unitPriceEur', e.target.value)} />
                        <input className="input" type="date" value={editOffValid} onChange={(e) => setMasterEditVal(oKey, 'validUntil', e.target.value)} />
                      </div>
                    </label>
                    <label className="form-field">
                      <span className="form-label">Срок доставка (дни) и Плащане</span>
                      <div style={{ display: 'flex', gap: 6 }}>
                        <input className="input" type="number" style={{ width: 80 }} value={editOffDays} onChange={(e) => setMasterEditVal(oKey, 'deliveryDays', e.target.value)} />
                        <input className="input" value={editOffTerms} onChange={(e) => setMasterEditVal(oKey, 'paymentTerms', e.target.value)} />
                      </div>
                    </label>
                    <label className="form-field">
                      <span className="form-label">Франкировка и Статус</span>
                      <div style={{ display: 'flex', gap: 6 }}>
                        <input className="input" value={editOffIncoterms} onChange={(e) => setMasterEditVal(oKey, 'incoterms', e.target.value)} />
                        <ErpCombobox
                          className="select"
                          value={editOffStatus}
                          onChange={(e) => setMasterEditVal(oKey, 'status', e.target.value)}
                        >
                          <option value="active">Активна</option>
                          <option value="selected">Избрана</option>
                          <option value="closed">Затворена</option>
                        </ErpCombobox>
                      </div>
                    </label>
                    <label className="form-field">
                      <span className="form-label">Лице за контакт</span>
                      <input className="input" value={editOffContact} onChange={(e) => setMasterEditVal(oKey, 'contactPerson', e.target.value)} />
                    </label>
                    <label className="form-field" style={{ gridColumn: 'span 2' }}>
                      <span className="form-label">Бележки</span>
                      <input className="input" value={editOffNotes} onChange={(e) => setMasterEditVal(oKey, 'notes', e.target.value)} />
                    </label>
                  </div>
                  <div style={{ marginTop: 10, display: 'flex', justifyContent: 'flex-end' }}>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() =>
                        runMutation(
                          (eng, ctx) =>
                            eng.updateOffer(ctx, {
                              offerId: off.id,
                              title: editOffTitle,
                              supplierId: editOffSupId,
                              siteId: editOffSiteId || undefined,
                              unitPriceEur: Number(editOffPrice || off.unitPriceEur),
                              validUntil: editOffValid,
                              deliveryDays: Number(editOffDays || 5),
                              paymentTerms: editOffTerms,
                              incoterms: editOffIncoterms,
                              contactPerson: editOffContact,
                              notes: editOffNotes,
                              status: editOffStatus as 'active' | 'closed' | 'selected',
                            }),
                          `Оферта ${off.code} е обновена успешно.`
                        )
                      }
                    >
                      Запази промените по офертата
                    </button>
                  </div>
                </div>
              )}

              {offerTab === 'history' && (
                <EntityHistoryTab
                  entityId={off.id}
                  entityCode={off.code}
                  auditLogs={state.auditLogs}
                  onSelectAuditLog={(aId) => setDrawer({ kind: 'audit', id: aId })}
                />
              )}
            </div>

            <div className="erp-drawer-footer">
              <div>
                {can('create_contract', 8) && (
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    onClick={() =>
                      runMutation(
                        (eng, ctx) => eng.convertOfferToFrameworkContract(ctx, { offerId: off.id }),
                        `Оферта ${off.code} е превърната в активен Рамков договор.`
                      ).then((con) => {
                        if (con) setDrawer({ kind: 'contract', id: con.id });
                      })
                    }
                  >
                    Конвертирай в Рамков договор
                  </button>
                )}
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                {sup && (
                  <button type="button" className="btn btn-sm" onClick={() => setDrawer({ kind: 'supplier', id: sup.id })}>
                    Картон на доставчик
                  </button>
                )}
                {mat && (
                  <button type="button" className="btn btn-sm" onClick={() => setDrawer({ kind: 'material', id: mat.id })}>
                    Картон на артикул
                  </button>
                )}
                <button type="button" className="btn btn-sm" onClick={close}>
                  Затвори
                </button>
              </div>
            </div>
          </div>
        </div>
      );
    }
  } else if (drawer.kind === 'subcontractor') {
    const sub = state.subcontractors.find((x) => x.id === drawer.id);
    if (sub) {
      const subActs = state.act19List.filter((a) => a.subcontractorId === sub.id);
      const subContracts = state.contracts.filter((c) => c.partnerId === sub.id || c.partnerName === sub.name);
      const subClaims = state.claims.filter((c) => c.subcontractorId === sub.id);
      const subHistoryLogs = filterEntityAuditLogs(state.auditLogs, sub.id, sub.code || sub.name);
      const totalContractVal = subContracts.reduce((acc, c) => acc + c.totalValueEur, 0);

      return (
        <div className="modal-backdrop" onClick={close}>
          <div className="modal-card erp-drawer-modal" onClick={(e) => e.stopPropagation()}>
            <div className="erp-drawer-head">
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <span style={{ fontSize: 17, fontWeight: 800, color: '#0f294a' }}>{sub.name}</span>
                  <span className="badge slate" style={{ fontFamily: 'monospace' }}>ЕИК {sub.eik}</span>
                  <span className="badge blue">{sub.specialty}</span>
                </div>
                <div style={{ fontSize: 12, color: '#64748b' }}>
                  Картон на подизпълнител · Контакт: {sub.contactPerson} ({sub.phone})
                </div>
              </div>
              <button type="button" className="btn btn-sm" onClick={close}>Затвори</button>
            </div>

            <div className="erp-drawer-tabs" role="tablist">
              <button
                type="button"
                className={`erp-drawer-tab ${subCardTab === 'overview' ? 'active' : ''}`}
                onClick={() => setSubCardTab('overview')}
              >
                Фирмено досие
              </button>
              <button
                type="button"
                className={`erp-drawer-tab ${subCardTab === 'acts' ? 'active' : ''}`}
                onClick={() => setSubCardTab('acts')}
              >
                Протоколи Акт 19 ({subActs.length})
              </button>
              <button
                type="button"
                className={`erp-drawer-tab ${subCardTab === 'contracts' ? 'active' : ''}`}
                onClick={() => setSubCardTab('contracts')}
              >
                Договори и преправки ({subContracts.length + subClaims.length})
              </button>
              <button
                type="button"
                className={`erp-drawer-tab ${subCardTab === 'history' ? 'active' : ''}`}
                onClick={() => setSubCardTab('history')}
              >
                История ({subHistoryLogs.length})
              </button>
            </div>

            <div
              className="overlay-body"
              style={{ overflowY: 'auto', padding: 18, background: '#f4f7fb', display: 'flex', flexDirection: 'column', gap: 14 }}
            >
              <div className="erp-drawer-kpi-strip">
                <div className="erp-drawer-kpi-cell">
                  <div className="erp-drawer-kpi-lbl">Стойност договори</div>
                  <div className="erp-drawer-kpi-val">{safeEur(totalContractVal)}</div>
                </div>
                <div className="erp-drawer-kpi-cell">
                  <div className="erp-drawer-kpi-lbl">Актувано по Акт 19</div>
                  <div className="erp-drawer-kpi-val" style={{ color: '#15803d' }}>{safeEur(sub.totalActedEur)}</div>
                </div>
                <div className="erp-drawer-kpi-cell">
                  <div className="erp-drawer-kpi-lbl">Задържана гаранция</div>
                  <div className="erp-drawer-kpi-val">{safeEur(sub.retentionHeldEur)}</div>
                </div>
                <div className="erp-drawer-kpi-cell">
                  <div className="erp-drawer-kpi-lbl">Материали за приспадане</div>
                  <div className="erp-drawer-kpi-val" style={{ color: '#b45309' }}>{safeEur(sub.materialsIssuedEur)}</div>
                </div>
              </div>

              {subCardTab === 'overview' && (() => {
                const eKey = `sub_${sub.id}`;
                const editName = getMasterEditVal(eKey, 'name', sub.name);
                const editEik = getMasterEditVal(eKey, 'eik', sub.eik);
                const editVatNo = getMasterEditVal(eKey, 'vatNumber', sub.vatNumber || `BG${sub.eik}`);
                const editMol = getMasterEditVal(eKey, 'molName', sub.molName || sub.contactPerson);
                const editAddr = getMasterEditVal(eKey, 'registeredAddress', sub.registeredAddress || 'гр. София');
                const editKsbNo = getMasterEditVal(eKey, 'ksbRegistrationNo', sub.ksbRegistrationNo || 'I-004 025814');
                const editKsbUntil = getMasterEditVal(eKey, 'ksbValidUntil', sub.ksbValidUntil || '2028-12-31');
                const editBank = getMasterEditVal(eKey, 'bankName', sub.bankName || 'Банка ДСК АД');
                const editBic = getMasterEditVal(eKey, 'bic', sub.bic || 'STSABGSF');
                const editIban = getMasterEditVal(eKey, 'iban', sub.iban || '');
                const editSpec = getMasterEditVal(eKey, 'specialty', sub.specialty);
                const editRetPct = getMasterEditVal(eKey, 'retentionPct', sub.retentionPct ?? 5);
                const editWorkers = getMasterEditVal(eKey, 'workersCount', sub.workersCount || sub.chipCardsCount);
                const editContact = getMasterEditVal(eKey, 'contactPerson', sub.contactPerson);
                const editPhone = getMasterEditVal(eKey, 'phone', sub.phone);
                const editEmail = getMasterEditVal(eKey, 'email', sub.email || '');

                return (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                    <div className="erp-drawer-3col">
                      <div className="erp-drawer-col">
                        <div className="erp-drawer-col-title">1. Фирмени, данъчни и КСБ данни</div>
                        <div className="erp-drawer-kv">
                          <span>Код / Фирма</span>
                          <strong>{sub.code || sub.id} · {sub.name}</strong>
                        </div>
                        <div className="erp-drawer-kv">
                          <span>ЕИК / ЗДДС №</span>
                          <strong style={{ fontFamily: 'monospace' }}>
                            {sub.eik} · {sub.vatRegistered !== false ? (sub.vatNumber || `BG${sub.eik}`) : 'Без ЗДДС'}
                          </strong>
                        </div>
                        <div className="erp-drawer-kv">
                          <span>МОЛ / Управител</span>
                          <strong>{sub.molName || sub.contactPerson}</strong>
                        </div>
                        <div className="erp-drawer-kv">
                          <span>Седалище</span>
                          <strong>{sub.registeredAddress || 'гр. София'}</strong>
                        </div>
                        <div className="erp-drawer-kv">
                          <span>КСБ Рег. №</span>
                          <strong>{sub.ksbRegistrationNo || 'I-004'} (до {sub.ksbValidUntil || '2028-12-31'})</strong>
                        </div>
                      </div>
                      <div className="erp-drawer-col">
                        <div className="erp-drawer-col-title">2. Банкови, договорни и СМР условия</div>
                        <div className="erp-drawer-kv">
                          <span>Обслужваща банка</span>
                          <strong>{sub.bankName || 'Банка ДСК АД'} ({sub.bic || 'STSABGSF'})</strong>
                        </div>
                        <div className="erp-drawer-kv">
                          <span>IBAN сметка</span>
                          <strong style={{ fontFamily: 'monospace', fontSize: 12 }}>{sub.iban || '-'}</strong>
                        </div>
                        <div className="erp-drawer-kv">
                          <span>Специалност СМР</span>
                          <strong>{sub.specialty}</strong>
                        </div>
                        <div className="erp-drawer-kv">
                          <span>Гаранционна удръжка</span>
                          <strong>{sub.retentionPct ?? 5}% (от Акт 19)</strong>
                        </div>
                        <div className="erp-drawer-kv">
                          <span>Обекти</span>
                          <strong>{sub.siteIds.map((sid) => state.sites.find((s) => s.id === sid)?.code || sid).join(', ')}</strong>
                        </div>
                      </div>
                      <div className="erp-drawer-col fin">
                        <div className="erp-drawer-col-title">3. Техн. ръководител и NFC чипове</div>
                        <div className="erp-drawer-kv">
                          <span>Техн. ръководител</span>
                          <strong>{sub.contactPerson}</strong>
                        </div>
                        <div className="erp-drawer-kv">
                          <span>Мобилен телефон</span>
                          <strong>
                            <a href={`tel:${sub.phone}`} style={{ color: '#0f4c81' }}>
                              {sub.phone}
                            </a>
                          </strong>
                        </div>
                        {sub.email && (
                          <div className="erp-drawer-kv">
                            <span>Служебен имейл</span>
                            <strong>
                              <a href={`mailto:${sub.email}`} style={{ color: '#0f4c81' }}>
                                {sub.email}
                              </a>
                            </strong>
                          </div>
                        )}
                        <div className="erp-drawer-kv">
                          <span>Персонал и NFC чипове</span>
                          <strong>{sub.workersCount || sub.chipCardsCount} работници · {sub.chipCardsCount} NFC чипа</strong>
                        </div>
                        <div className="erp-drawer-kv">
                          <span>Договори / Акт 19 / Щети</span>
                          <strong>{subContracts.length} дог. · {subActs.length} Акт 19 · {subClaims.length} щети</strong>
                        </div>
                      </div>
                    </div>

                    {!roleReadOnly && (can('edit_subcontractor', 8) || can('create_supplier', 3)) && (
                      <div className="panel" style={{ padding: 14, flexShrink: 0 }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
                          <strong style={{ fontSize: 13.5, color: '#0f294a' }}>
                            Редактирай картон на подизпълнител („Библията на Артекс“)
                          </strong>
                          <span className="badge slate">Одитирана редакция</span>
                        </div>
                        <div className="grid-3" style={{ gap: 10 }}>
                          <label className="form-field">
                            <span className="form-label">Фирма подизпълнител</span>
                            <input className="input" value={editName} onChange={(e) => setMasterEditVal(eKey, 'name', e.target.value)} />
                          </label>
                          <label className="form-field">
                            <span className="form-label">ЕИК и ЗДДС №</span>
                            <div style={{ display: 'flex', gap: 6 }}>
                              <input className="input" value={editEik} onChange={(e) => setMasterEditVal(eKey, 'eik', e.target.value)} />
                              <input className="input" value={editVatNo} onChange={(e) => setMasterEditVal(eKey, 'vatNumber', e.target.value)} />
                            </div>
                          </label>
                          <label className="form-field">
                            <span className="form-label">МОЛ / Управител</span>
                            <input className="input" value={editMol} onChange={(e) => setMasterEditVal(eKey, 'molName', e.target.value)} />
                          </label>
                          <label className="form-field">
                            <span className="form-label">Адрес по регистрация</span>
                            <input className="input" value={editAddr} onChange={(e) => setMasterEditVal(eKey, 'registeredAddress', e.target.value)} />
                          </label>
                          <label className="form-field">
                            <span className="form-label">КСБ Рег. № и Валидност</span>
                            <div style={{ display: 'flex', gap: 6 }}>
                              <input className="input" value={editKsbNo} onChange={(e) => setMasterEditVal(eKey, 'ksbRegistrationNo', e.target.value)} />
                              <input className="input" type="date" value={editKsbUntil} onChange={(e) => setMasterEditVal(eKey, 'ksbValidUntil', e.target.value)} />
                            </div>
                          </label>
                          <label className="form-field">
                            <span className="form-label">Специалност и Гаранционна удръжка %</span>
                            <div style={{ display: 'flex', gap: 6 }}>
                              <input className="input" value={editSpec} onChange={(e) => setMasterEditVal(eKey, 'specialty', e.target.value)} />
                              <input className="input" type="number" style={{ width: 70 }} value={editRetPct} onChange={(e) => setMasterEditVal(eKey, 'retentionPct', e.target.value)} />
                            </div>
                          </label>
                          <label className="form-field">
                            <span className="form-label">Банка, BIC и IBAN</span>
                            <div style={{ display: 'flex', gap: 6 }}>
                              <input className="input" value={editBank} onChange={(e) => setMasterEditVal(eKey, 'bankName', e.target.value)} />
                              <input className="input" style={{ width: 85 }} value={editBic} onChange={(e) => setMasterEditVal(eKey, 'bic', e.target.value)} />
                              <input className="input" value={editIban} onChange={(e) => setMasterEditVal(eKey, 'iban', e.target.value)} />
                            </div>
                          </label>
                          <label className="form-field">
                            <span className="form-label">Техн. ръководител на обекта и Тел.</span>
                            <div style={{ display: 'flex', gap: 6 }}>
                              <input className="input" value={editContact} onChange={(e) => setMasterEditVal(eKey, 'contactPerson', e.target.value)} />
                              <input className="input" value={editPhone} onChange={(e) => setMasterEditVal(eKey, 'phone', e.target.value)} />
                            </div>
                          </label>
                          <label className="form-field">
                            <span className="form-label">Имейл и Брой работници</span>
                            <div style={{ display: 'flex', gap: 6 }}>
                              <input className="input" value={editEmail} onChange={(e) => setMasterEditVal(eKey, 'email', e.target.value)} />
                              <input className="input" type="number" style={{ width: 75 }} value={editWorkers} onChange={(e) => setMasterEditVal(eKey, 'workersCount', e.target.value)} />
                            </div>
                          </label>
                        </div>
                        <div style={{ marginTop: 10 }}>
                          <EntityPhotoUploader
                            uid={storageUid || actorCtx.actorId}
                            folder="partners"
                            recordId={sub.id}
                            label="Снимка / Лого на подизпълнителя"
                            photoUrl={getMasterEditVal(eKey, 'photoUrl', sub.photoUrl || '') || undefined}
                            photoStoragePath={getMasterEditVal(eKey, 'photoStoragePath', sub.photoStoragePath || '') || undefined}
                            onChange={({ photoUrl, photoStoragePath }) => {
                              setMasterEditVal(eKey, 'photoUrl', photoUrl || '');
                              setMasterEditVal(eKey, 'photoStoragePath', photoStoragePath || '');
                            }}
                          />
                        </div>
                        <div style={{ marginTop: 10, display: 'flex', justifyContent: 'flex-end' }}>
                          <button
                            type="button"
                            className="btn btn-primary btn-sm"
                            onClick={() =>
                              runMutation(
                                (eng, ctx) =>
                                  eng.updateSubcontractor(ctx, {
                                    subcontractorId: sub.id,
                                    name: editName,
                                    eik: editEik,
                                    vatNumber: editVatNo,
                                    molName: editMol,
                                    registeredAddress: editAddr,
                                    ksbRegistrationNo: editKsbNo,
                                    ksbValidUntil: editKsbUntil,
                                    bankName: editBank,
                                    bic: editBic,
                                    iban: editIban,
                                    specialty: editSpec,
                                    retentionPct: Number(editRetPct || 5),
                                    workersCount: Number(editWorkers || 12),
                                    contactPerson: editContact,
                                    phone: editPhone,
                                    email: editEmail,
                                    photoUrl: getMasterEditVal(eKey, 'photoUrl', sub.photoUrl || ''),
                                    photoStoragePath: getMasterEditVal(eKey, 'photoStoragePath', sub.photoStoragePath || ''),
                                  }),
                                `Картонът на подизпълнител ${sub.name} е обновен успешно.`
                              )
                            }
                          >
                            Запази картона на подизпълнител
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })()}

              {subCardTab === 'acts' && (
                <div className="panel" style={{ padding: 0, overflow: 'hidden', flexShrink: 0 }}>
                  <div className="table-wrap">
                    <table className="erp-doc-table">
                      <thead>
                        <tr>
                          <th>Акт 19 №</th>
                          <th>Период</th>
                          <th>Бруто (€)</th>
                          <th>Гаранция</th>
                          <th>Нето (€)</th>
                          <th>Статус</th>
                        </tr>
                      </thead>
                      <tbody>
                        {subActs.length === 0 ? (
                          <tr><td colSpan={6} style={{ textAlign: 'center', padding: 24, color: '#64748b' }}>Няма протоколи Акт 19.</td></tr>
                        ) : (
                          subActs.map((a) => (
                            <tr key={a.id} className="clickable-row" onClick={() => setDrawer({ kind: 'act19', id: a.id })}>
                              <td><strong>{a.code}</strong></td>
                              <td>{a.period}</td>
                              <td>{safeEur(a.grossAmountEur)}</td>
                              <td>{safeEur(a.retentionAmountEur)}</td>
                              <td><strong style={{ color: '#15803d' }}>{safeEur(a.netPayableEur)}</strong></td>
                              <td><span className="badge blue">{fmtStatusBg(a.status)}</span></td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {subCardTab === 'contracts' && (
                <div className="panel" style={{ padding: 0, overflow: 'hidden', flexShrink: 0 }}>
                  <div className="table-wrap">
                    <table className="erp-doc-table">
                      <thead>
                        <tr>
                          <th>Договор №</th>
                          <th>Предмет</th>
                          <th>Стойност (€)</th>
                          <th>Гаранция</th>
                          <th>Скан</th>
                          <th>Статус</th>
                        </tr>
                      </thead>
                      <tbody>
                        {subContracts.map((c) => (
                          <tr key={c.id} className="clickable-row" onClick={() => setDrawer({ kind: 'contract', id: c.id })}>
                            <td><strong>{c.code}</strong></td>
                            <td>{c.title}</td>
                            <td><strong>{safeEur(c.totalValueEur)}</strong></td>
                            <td>{c.retentionPct}%</td>
                            <td><span className={`badge ${c.signedScanName ? 'green' : 'amber'}`}>{c.signedScanName ? 'Прикачен' : 'Липсва'}</span></td>
                            <td><span className="badge green">{fmtStatusBg(c.status)}</span></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {subCardTab === 'history' && (
                <EntityHistoryTab
                  entityId={sub.id}
                  entityCode={sub.code || sub.name}
                  auditLogs={state.auditLogs}
                  onSelectAuditLog={(aId) => setDrawer({ kind: 'audit', id: aId })}
                />
              )}
            </div>

            <div className="erp-drawer-footer">
              <div style={{ fontSize: 11.5, color: '#64748b' }}>Подизпълнител · ЕИК {sub.eik}</div>
              <button type="button" className="btn btn-sm btn-primary" onClick={close}>Затвори</button>
            </div>
          </div>
        </div>
      );
    }
  } else if (drawer.kind === 'vip') {
    const v = state.vipChanges.find((x) => x.id === drawer.id);
    if (v) {
      const site = state.sites.find((s) => s.id === v.siteId);
      const blockedMat = state.materials.find((m) => m.id === v.standardMaterialBlockedId);
      const nextStatus: typeof v.status =
        v.status === 'for_approval'
          ? 'for_offer'
          : v.status === 'for_offer'
          ? 'approved'
          : 'completed';
      const vipHistoryLogs = filterEntityAuditLogs(state.auditLogs, v.id, v.code);
      return (
        <div className="modal-backdrop" onClick={close}>
          <div className="modal-card erp-drawer-modal" onClick={(e) => e.stopPropagation()}>
            <div className="erp-drawer-head">
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <span style={{ fontSize: 17, fontWeight: 800, color: '#0f294a' }}>
                    {v.code} · {v.propertyUnit}
                  </span>
                  <span className={`badge ${v.status === 'completed' || v.status === 'approved' ? 'green' : 'amber'}`}>
                    {fmtStatusBg(v.status)}
                  </span>
                  <OriginBadge origin={v.recordOrigin} />
                </div>
                <div style={{ fontSize: 12, color: '#64748b' }}>
                  Клиент: {v.clientName} · Обект: {site?.name || v.siteId}
                  {v.levelLabel ? ` · ${v.levelLabel}` : ''} · Отговорник: {v.owner}
                </div>
              </div>
              <button type="button" className="btn btn-sm" onClick={close}>
                Затвори
              </button>
            </div>

            <div className="erp-drawer-tabs" role="tablist">
              <button
                type="button"
                className={`erp-drawer-tab ${vipCardTab === 'overview' ? 'active' : ''}`}
                onClick={() => setVipCardTab('overview')}
              >
                Преглед и позиции
              </button>
              <button
                type="button"
                className={`erp-drawer-tab ${vipCardTab === 'history' ? 'active' : ''}`}
                onClick={() => setVipCardTab('history')}
              >
                История ({vipHistoryLogs.length})
              </button>
            </div>

            <div
              className="overlay-body"
              style={{
                overflowY: 'auto',
                padding: 18,
                background: '#f4f7fb',
                display: 'flex',
                flexDirection: 'column',
                gap: 14,
              }}
            >
              {vipCardTab === 'history' ? (
                <EntityHistoryTab
                  entityId={v.id}
                  entityCode={v.code}
                  auditLogs={state.auditLogs}
                  onSelectAuditLog={(aId) => setDrawer({ kind: 'audit', id: aId })}
                />
              ) : (
                <>
              <div className="erp-drawer-3col">
                <div className="erp-drawer-col">
                  <div className="erp-drawer-col-title">Имот и Клиент</div>
                  <div className="erp-drawer-kv">
                    <span>Имот</span>
                    <strong>{v.propertyUnit}</strong>
                  </div>
                  <div className="erp-drawer-kv">
                    <span>Клиент</span>
                    <strong>{v.clientName}</strong>
                  </div>
                  <div className="erp-drawer-kv">
                    <span>Ниво / Кота</span>
                    <strong>{v.levelLabel || 'По паспорт'}</strong>
                  </div>
                </div>
                <div className="erp-drawer-col">
                  <div className="erp-drawer-col-title">Обект и Контрол</div>
                  <div className="erp-drawer-kv">
                    <span>Обект</span>
                    <strong>{site?.name || v.siteId}</strong>
                  </div>
                  <div className="erp-drawer-kv">
                    <span>Отговорник</span>
                    <strong>{v.owner}</strong>
                  </div>
                  <div className="erp-drawer-kv">
                    <span>Клиентски анекс</span>
                    <strong>
                      {v.annexFileName ? (
                        v.annexUrl ? (
                          <a href={v.annexUrl} target="_blank" rel="noopener noreferrer" className="erp-link-btn">
                            {v.annexFileName}
                          </a>
                        ) : (
                          v.annexFileName
                        )
                      ) : (
                        'Не е прикачен'
                      )}
                    </strong>
                  </div>
                </div>
                <div className="erp-drawer-col fin">
                  <div className="erp-drawer-col-title">Финансова разлика</div>
                  <div className="erp-drawer-kv">
                    <span>Ценова разлика</span>
                    <strong style={{ color: v.costDeltaEur >= 0 ? '#15803d' : '#dc2626', fontSize: 15 }}>
                      {v.costDeltaEur >= 0 ? '+' : ''}
                      {safeEur(v.costDeltaEur)}
                    </strong>
                  </div>
                  <div className="erp-drawer-kv">
                    <span>Блокирани арт.</span>
                    <strong>{v.blockedMaterials?.length || (blockedMat ? 1 : 0)}</strong>
                  </div>
                  <div className="erp-drawer-kv">
                    <span>Заместващи VIP</span>
                    <strong>{v.replacementItems?.length || 0}</strong>
                  </div>
                </div>
              </div>

              <div className="panel" style={{ padding: 14, flexShrink: 0 }}>
                <div style={{ fontSize: 11, color: '#1e3a5f', fontWeight: 800, textTransform: 'uppercase' }}>
                  Задание за индивидуална промяна по проект
                </div>
                <div style={{ fontSize: 13.5, fontWeight: 600, color: '#0f294a', marginTop: 4 }}>
                  {v.requestedChange}
                </div>
              </div>

              {((v.blockedMaterials && v.blockedMaterials.length > 0) || blockedMat) && (
                <div className="panel" style={{ padding: 0, flexShrink: 0, overflow: 'hidden' }}>
                  <div style={{ padding: '10px 14px', background: '#fef2f2', borderBottom: '1px solid #fecaca', fontWeight: 700, fontSize: 12.5, color: '#991b1b' }}>
                    Блокирани стандартни материали (намаляване от КСС)
                  </div>
                  <div className="table-wrap">
                    <table className="erp-doc-table">
                      <thead>
                        <tr>
                          <th>Артикул / Код</th>
                          <th>К-во за намаляване</th>
                          <th>Ед. цена (€)</th>
                        </tr>
                      </thead>
                      <tbody>
                        {(v.blockedMaterials && v.blockedMaterials.length > 0
                          ? v.blockedMaterials
                          : blockedMat
                            ? [
                                {
                                  materialId: blockedMat.id,
                                  materialCode: blockedMat.code,
                                  materialName: blockedMat.name,
                                  unit: blockedMat.unit,
                                  kssReduceQty: v.kssReducedQty || 0,
                                  unitPriceEur: blockedMat.unitPriceEur,
                                },
                              ]
                            : []
                        ).map((bm, i) => (
                          <tr
                            key={`${bm.materialId}-${i}`}
                            className="clickable-row"
                            onClick={() => setDrawer({ kind: 'material', id: bm.materialId })}
                          >
                            <td>
                              <strong style={{ color: '#0f294a' }}>{bm.materialName}</strong>
                              <div style={{ fontSize: 11, color: '#64748b' }}>{bm.materialCode}</div>
                            </td>
                            <td>
                              {bm.kssReduceQty > 0 ? `-${bm.kssReduceQty} ${fmtUnitBg(bm.unit)}` : 'Пълно блокиране'}
                            </td>
                            <td>{safeEur(bm.unitPriceEur)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {v.replacementItems && v.replacementItems.length > 0 && (
                <div className="panel" style={{ padding: 0, flexShrink: 0, overflow: 'hidden' }}>
                  <div style={{ padding: '10px 14px', background: '#f0fdf4', borderBottom: '1px solid #bbf7d0', fontWeight: 700, fontSize: 12.5, color: '#166534' }}>
                    Заместващи VIP материали и СМР ({v.replacementItems.length})
                  </div>
                  <div className="table-wrap">
                    <table className="erp-doc-table">
                      <thead>
                        <tr>
                          <th>Описание</th>
                          <th>Количество</th>
                          <th>Ед. цена (€)</th>
                          <th>Стойност (€)</th>
                        </tr>
                      </thead>
                      <tbody>
                        {v.replacementItems.map((ri, i) => (
                          <tr key={i}>
                            <td><strong>{ri.description}</strong></td>
                            <td>{ri.qty} {fmtUnitBg(ri.unit)}</td>
                            <td>{safeEur(ri.unitPriceEur)}</td>
                            <td style={{ fontWeight: 700 }}>{safeEur(ri.totalEur)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
                </>
              )}
            </div>

            <div className="erp-drawer-footer">
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                {blockedMat && (
                  <button type="button" className="btn btn-sm" onClick={() => setDrawer({ kind: 'material', id: blockedMat.id })}>
                    Картон на блокирания материал
                  </button>
                )}
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                {v.status !== 'completed' && (
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() =>
                      runMutation(
                        (eng, ctx) => eng.approveVipChange(ctx, { vipId: v.id, status: nextStatus }),
                        `Статусът на VIP промяна ${v.code} е обновен на „${fmtStatusBg(nextStatus)}“.`
                      )
                    }
                  >
                    Придвижи към {fmtStatusBg(nextStatus)}
                  </button>
                )}
                <button type="button" className="btn btn-sm" onClick={close}>
                  Затвори
                </button>
              </div>
            </div>
          </div>
        </div>
      );
    }
  } else if (drawer.kind === 'concrete') {
    const b = state.concreteBatches.find((x) => x.id === drawer.id);
    if (b) {
      const site = state.sites.find((s) => s.id === b.siteId);
      const sup = state.suppliers.find((s) => s.id === b.supplierId);
      const diffM3 = Number((b.tripleVerify.sitePumpM3 - b.tripleVerify.ptoPlannedM3).toFixed(2));
      const concreteHistoryLogs = filterEntityAuditLogs(state.auditLogs, b.id, b.batchCode);
      return (
        <div className="modal-backdrop" onClick={close}>
          <div className="modal-card erp-drawer-modal" onClick={(e) => e.stopPropagation()}>
            <div className="erp-drawer-head">
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <span style={{ fontSize: 17, fontWeight: 800, color: '#0f294a' }}>
                    {b.batchCode} · Бетон {b.grade}
                  </span>
                  <span className={`badge ${b.status === 'verified' ? 'green' : b.status === 'risk' ? 'red' : 'amber'}`}>
                    {fmtStatusBg(b.status)}
                  </span>
                  <span className="badge blue">{b.volumeM3} м³</span>
                </div>
                <div style={{ fontSize: 12, color: '#64748b' }}>
                  Картон на бетонова партида · {site?.name || b.siteId} · {b.levelLabel}
                </div>
              </div>
              <button type="button" className="btn btn-sm" onClick={close}>Затвори</button>
            </div>

            <div className="erp-drawer-tabs" role="tablist">
              <button
                type="button"
                className={`erp-drawer-tab ${concreteCardTab === 'overview' ? 'active' : ''}`}
                onClick={() => setConcreteCardTab('overview')}
              >
                Параметри и тройна сверка
              </button>
              <button
                type="button"
                className={`erp-drawer-tab ${concreteCardTab === 'samples' ? 'active' : ''}`}
                onClick={() => setConcreteCardTab('samples')}
              >
                Лабораторни проби (7 / 28 д.)
              </button>
              <button
                type="button"
                className={`erp-drawer-tab ${concreteCardTab === 'history' ? 'active' : ''}`}
                onClick={() => setConcreteCardTab('history')}
              >
                История ({concreteHistoryLogs.length})
              </button>
            </div>

            <div
              className="overlay-body"
              style={{ overflowY: 'auto', padding: 18, background: '#f4f7fb', display: 'flex', flexDirection: 'column', gap: 14 }}
            >
              <div className="erp-drawer-kpi-strip">
                <div className="erp-drawer-kpi-cell">
                  <div className="erp-drawer-kpi-lbl">Клас / Консистенция</div>
                  <div className="erp-drawer-kpi-val">{b.grade}</div>
                  <div style={{ fontSize: 11, color: '#64748b' }}>{b.slumpClass || 'S4'}</div>
                </div>
                <div className="erp-drawer-kpi-cell">
                  <div className="erp-drawer-kpi-lbl">ПТО план / Помпа</div>
                  <div className="erp-drawer-kpi-val">{b.tripleVerify.ptoPlannedM3} / {b.tripleVerify.sitePumpM3} м³</div>
                  <div style={{ fontSize: 11, color: Math.abs(diffM3) > 3 ? '#dc2626' : '#15803d' }}>
                    Отклонение: {diffM3 > 0 ? `+${diffM3}` : diffM3} м³
                  </div>
                </div>
                <div className="erp-drawer-kpi-cell">
                  <div className="erp-drawer-kpi-lbl">Проба 7-ми ден</div>
                  <div className="erp-drawer-kpi-val">{b.sample7Day ? `${b.sample7Day.actualMpa} MPa` : 'Чака'}</div>
                </div>
                <div className="erp-drawer-kpi-cell">
                  <div className="erp-drawer-kpi-lbl">Проба 28-ми ден</div>
                  <div className="erp-drawer-kpi-val" style={{ color: b.sample28Day?.passed ? '#15803d' : '#0f294a' }}>
                    {b.sample28Day ? `${b.sample28Day.actualMpa} MPa` : 'Чака'}
                  </div>
                </div>
              </div>

              {concreteCardTab === 'overview' ? (
                <div className="erp-drawer-3col">
                  <div className="erp-drawer-col">
                    <div className="erp-drawer-col-title">Партида и елемент</div>
                    <div className="erp-drawer-kv"><span>Партида №</span><strong>{b.batchCode}</strong></div>
                    <div className="erp-drawer-kv"><span>Дата</span><strong>{b.deliveredAt.slice(0, 16).replace('T', ' ')}</strong></div>
                    <div className="erp-drawer-kv"><span>Кота / Плоча</span><strong>{b.levelLabel}</strong></div>
                  </div>
                  <div className="erp-drawer-col">
                    <div className="erp-drawer-col-title">Доставчик и техника</div>
                    <div className="erp-drawer-kv"><span>Бетонов възел</span><strong>{sup?.name || b.supplierId}</strong></div>
                    <div className="erp-drawer-kv"><span>Бетоновоз</span><strong>{b.truckPlate}</strong></div>
                    <div className="erp-drawer-kv"><span>Товарителница</span><strong>{b.deliveryNoteNo || '-'}</strong></div>
                  </div>
                  <div className="erp-drawer-col fin">
                    <div className="erp-drawer-col-title">Верификация</div>
                    <div className="erp-drawer-kv"><span>Обем</span><strong>{b.volumeM3} м³</strong></div>
                    <div className="erp-drawer-kv"><span>ОКД проверка</span><strong>{b.tripleVerify.okdVerified ? 'Потвърдена' : 'В процес'}</strong></div>
                    <div className="erp-drawer-kv"><span>Сертификат</span><strong>{b.attachmentName || 'Прикачен към досие'}</strong></div>
                  </div>
                </div>
              ) : (
                <div className="panel" style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 12, flexShrink: 0 }}>
                  <div className="table-wrap">
                    <table className="erp-doc-table">
                      <thead>
                        <tr>
                          <th>Етап проба</th>
                          <th>Дата на тест</th>
                          <th>Изискуема якост</th>
                          <th>Реална якост</th>
                          <th>Резултат</th>
                        </tr>
                      </thead>
                      <tbody>
                        <tr>
                          <td><strong>7-дневна междинна проба</strong></td>
                          <td>{b.sample7Day?.testedAt || '-'}</td>
                          <td>{b.sample7Day ? `${b.sample7Day.targetMpa} MPa` : '26 MPa'}</td>
                          <td><strong>{b.sample7Day ? `${b.sample7Day.actualMpa} MPa` : 'Очаква се'}</strong></td>
                          <td>
                            <span className={`badge ${b.sample7Day ? (b.sample7Day.passed ? 'green' : 'red') : 'amber'}`}>
                              {b.sample7Day ? (b.sample7Day.passed ? 'Издържана' : 'Под норма') : 'Чака'}
                            </span>
                          </td>
                        </tr>
                        <tr>
                          <td><strong>28-дневна финална проба</strong></td>
                          <td>{b.sample28Day?.testedAt || '-'}</td>
                          <td>{b.sample28Day ? `${b.sample28Day.targetMpa} MPa` : '37 MPa'}</td>
                          <td><strong>{b.sample28Day ? `${b.sample28Day.actualMpa} MPa` : 'Очаква се'}</strong></td>
                          <td>
                            <span className={`badge ${b.sample28Day ? (b.sample28Day.passed ? 'green' : 'red') : 'amber'}`}>
                              {b.sample28Day ? (b.sample28Day.passed ? 'Верифицирана' : 'Под норма') : 'Чака'}
                            </span>
                          </td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {b.notes && (
                <div className="panel" style={{ padding: 12, flexShrink: 0 }}>
                  <div style={{ fontSize: 11, fontWeight: 700, color: '#64748b', textTransform: 'uppercase' }}>Бележка</div>
                  <div style={{ fontSize: 13, color: '#0f294a', marginTop: 4 }}>{b.notes}</div>
                </div>
              )}

              {concreteCardTab === 'history' && (
                <EntityHistoryTab
                  entityId={b.id}
                  entityCode={b.batchCode}
                  auditLogs={state.auditLogs}
                  onSelectAuditLog={(aId) => setDrawer({ kind: 'audit', id: aId })}
                />
              )}
            </div>

            <div className="erp-drawer-footer">
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                {!b.sample7Day && (
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    onClick={() =>
                      runMutation(
                        (eng, ctx) =>
                          eng.recordConcreteLabSample(ctx, { batchId: b.id, day: 7, targetMpa: 26, actualMpa: 28.4 }),
                        `Въведена 7-дневна лабораторна проба за ${b.batchCode}.`
                      )
                    }
                  >
                    + Запиши 7-дневна проба
                  </button>
                )}
                {!b.sample28Day && (
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    onClick={() =>
                      runMutation(
                        (eng, ctx) =>
                          eng.recordConcreteLabSample(ctx, { batchId: b.id, day: 28, targetMpa: 37, actualMpa: 39.8 }),
                        `Въведена 28-дневна лабораторна проба за ${b.batchCode}.`
                      )
                    }
                  >
                    + Запиши 28-дневна проба
                  </button>
                )}
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                {site && (
                  <button type="button" className="btn btn-sm" onClick={() => setDrawer({ kind: 'site', id: site.id })}>
                    Картон на обект
                  </button>
                )}
                <button type="button" className="btn btn-sm" onClick={close}>Затвори</button>
              </div>
            </div>
          </div>
        </div>
      );
    }
  } else if (drawer.kind === 'rebar') {
    const r = state.rebarScrap.find((x) => x.id === drawer.id);
    if (r) {
      const site = state.sites.find((s) => s.id === r.siteId);
      const scrapRatio = r.deliveredTons > 0 ? ((r.scrapTons / r.deliveredTons) * 100).toFixed(1) : '0.0';
      const balanceDiff = Number((r.deliveredTons - r.installedTons - r.scrapTons).toFixed(2));
      const rebarHistoryLogs = filterEntityAuditLogs(state.auditLogs, r.id, r.code);
      return (
        <div className="modal-backdrop" onClick={close}>
          <div className="modal-card erp-drawer-modal" onClick={(e) => e.stopPropagation()}>
            <div className="erp-drawer-head">
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <span style={{ fontSize: 17, fontWeight: 800, color: '#0f294a' }}>{r.code}</span>
                  <span className="badge blue">{fmtStatusBg(r.kind)}</span>
                  <span className={`badge ${r.status === 'confirmed' ? 'green' : 'amber'}`}>{fmtStatusBg(r.status)}</span>
                </div>
                <div style={{ fontSize: 12, color: '#64748b' }}>
                  {r.specLabel} · {site?.name || r.siteId}
                </div>
              </div>
              <button type="button" className="btn btn-sm" onClick={close}>Затвори</button>
            </div>

            <div className="erp-drawer-tabs" role="tablist">
              <button
                type="button"
                className={`erp-drawer-tab ${rebarCardTab === 'overview' ? 'active' : ''}`}
                onClick={() => setRebarCardTab('overview')}
              >
                Параметри и кантар
              </button>
              <button
                type="button"
                className={`erp-drawer-tab ${rebarCardTab === 'balance' ? 'active' : ''}`}
                onClick={() => setRebarCardTab('balance')}
              >
                Баланс метал и скрап
              </button>
              <button
                type="button"
                className={`erp-drawer-tab ${rebarCardTab === 'history' ? 'active' : ''}`}
                onClick={() => setRebarCardTab('history')}
              >
                История ({rebarHistoryLogs.length})
              </button>
            </div>

            <div
              className="overlay-body"
              style={{ overflowY: 'auto', padding: 18, background: '#f4f7fb', display: 'flex', flexDirection: 'column', gap: 14 }}
            >
              <div className="erp-drawer-kpi-strip">
                <div className="erp-drawer-kpi-cell">
                  <div className="erp-drawer-kpi-lbl">Проект по КСС</div>
                  <div className="erp-drawer-kpi-val">{r.designTons} т</div>
                </div>
                <div className="erp-drawer-kpi-cell">
                  <div className="erp-drawer-kpi-lbl">Доставено (кантар)</div>
                  <div className="erp-drawer-kpi-val">{r.deliveredTons} т</div>
                </div>
                <div className="erp-drawer-kpi-cell">
                  <div className="erp-drawer-kpi-lbl">Вложено в конструкция</div>
                  <div className="erp-drawer-kpi-val" style={{ color: '#15803d' }}>{r.installedTons} т</div>
                </div>
                <div className="erp-drawer-kpi-cell">
                  <div className="erp-drawer-kpi-lbl">Извозен скрап</div>
                  <div className="erp-drawer-kpi-val" style={{ color: Number(scrapRatio) > 5 ? '#dc2626' : '#0f294a' }}>
                    {r.scrapTons} т ({scrapRatio}%)
                  </div>
                </div>
              </div>

              {rebarCardTab === 'overview' ? (
                <div className="erp-drawer-3col">
                  <div className="erp-drawer-col">
                    <div className="erp-drawer-col-title">Протокол</div>
                    <div className="erp-drawer-kv"><span>Номер</span><strong>{r.code}</strong></div>
                    <div className="erp-drawer-kv"><span>Дата</span><strong>{r.createdAt.slice(0, 10)}</strong></div>
                    <div className="erp-drawer-kv"><span>Вид</span><strong>{fmtStatusBg(r.kind)}</strong></div>
                  </div>
                  <div className="erp-drawer-col">
                    <div className="erp-drawer-col-title">Обект и транспорт</div>
                    <div className="erp-drawer-kv"><span>Обект</span><strong>{site?.name || r.siteId}</strong></div>
                    <div className="erp-drawer-kv"><span>Кантарна бележка</span><strong>{r.weighbridgeTicketNo || '-'}</strong></div>
                    <div className="erp-drawer-kv"><span>Камион</span><strong>{r.plateNumber || '-'}</strong></div>
                  </div>
                  <div className="erp-drawer-col fin">
                    <div className="erp-drawer-col-title">Отклонение</div>
                    <div className="erp-drawer-kv"><span>Неотчетен баланс</span><strong>{balanceDiff > 0 ? `+${balanceDiff}` : balanceDiff} т</strong></div>
                    <div className="erp-drawer-kv"><span>Дял скрап</span><strong>{scrapRatio}%</strong></div>
                    <div className="erp-drawer-kv"><span>GPS проследяване</span><strong>{r.gpsTracked ? 'Активно' : 'Не'}</strong></div>
                  </div>
                </div>
              ) : (
                <div className="panel" style={{ padding: 0, overflow: 'hidden', flexShrink: 0 }}>
                  <div className="table-wrap">
                    <table className="erp-doc-table">
                      <thead>
                        <tr>
                          <th>Показател</th>
                          <th>Стойност (т)</th>
                          <th>Оценка</th>
                        </tr>
                      </thead>
                      <tbody>
                        <tr><td>Проектна спецификация (КСС)</td><td><strong>{r.designTons} т</strong></td><td>Базов лимит</td></tr>
                        <tr><td>Реално доставено по кантар</td><td><strong>{r.deliveredTons} т</strong></td><td>{r.weighbridgeTicketNo || 'Без бон'}</td></tr>
                        <tr><td>Вложено в арматурен двор</td><td><strong>{r.installedTons} т</strong></td><td>Изпълнено</td></tr>
                        <tr><td>Извозен скрап / изрезки</td><td><strong>{r.scrapTons} т</strong></td><td>{scrapRatio}% технологичен дял</td></tr>
                        <tr>
                          <td><strong>Неотчетен баланс</strong></td>
                          <td><strong style={{ color: balanceDiff < -0.5 ? '#dc2626' : '#15803d' }}>{balanceDiff > 0 ? `+${balanceDiff}` : balanceDiff} т</strong></td>
                          <td>{balanceDiff < -0.5 ? 'Изисква проверка' : 'В норма'}</td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {rebarCardTab === 'history' && (
                <EntityHistoryTab
                  entityId={r.id}
                  entityCode={r.code}
                  auditLogs={state.auditLogs}
                  onSelectAuditLog={(aId) => setDrawer({ kind: 'audit', id: aId })}
                />
              )}
            </div>

            <div className="erp-drawer-footer">
              <div style={{ fontSize: 11.5, color: '#64748b' }}>Спецификация: {r.specLabel}</div>
              <div style={{ display: 'flex', gap: 8 }}>
                {site && (
                  <button type="button" className="btn btn-sm" onClick={() => setDrawer({ kind: 'site', id: site.id })}>
                    Картон на обект
                  </button>
                )}
                <button type="button" className="btn btn-sm btn-primary" onClick={close}>Затвори</button>
              </div>
            </div>
          </div>
        </div>
      );
    }
  } else if (drawer.kind === 'gps') {
    const g = state.gpsUnits.find((x) => x.id === drawer.id);
    if (g) {
      title = `Картон на GPS Транспортна Единица · ${g.plateOrCode}`;
      subtitle = `${g.kind} · Водач: ${g.driver} · Маршрут: ${g.routeLabel}`;
      body = (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div className="erp-field-grid">
            <div className="erp-field-box">
              <div className="erp-field-label">Машина & Рег. номер</div>
              <div className="erp-field-value">{g.kind} ({g.plateOrCode})</div>
            </div>
            <div className="erp-field-box">
              <div className="erp-field-label">Водач / Оператор</div>
              <div className="erp-field-value">{g.driver}</div>
            </div>
            <div className="erp-field-box">
              <div className="erp-field-label">Текущ маршрут & Обект</div>
              <div className="erp-field-value">{g.fromLabel} → {g.toLabel} ({g.siteName})</div>
            </div>
            <div className="erp-field-box">
              <div className="erp-field-label">Скорост, Разстояние и Прогноза</div>
              <div className="erp-field-value">{g.speedKmh} км/ч · {g.distanceKm} · Очаквано: {g.etaLabel}</div>
            </div>
            <div className="erp-field-box">
              <div className="erp-field-label">Геозона и Товар</div>
              <div className="erp-field-value">{g.geofenceStatus} · {g.loadSummary}</div>
            </div>
            <div className="erp-field-box">
              <div className="erp-field-label">Статус & Аларми за отклонение</div>
              <div className="erp-field-value">
                <span className={`badge ${g.stateType === 'moving' ? 'green' : 'red'}`}>{g.state}</span>
                {g.deviationAlert ? ` · ${g.deviationAlert}` : ''}
              </div>
            </div>
          </div>

          {g.events.length > 0 && (
            <div className="panel" style={{ padding: 14 }}>
              <div style={{ fontWeight: 700, color: 'var(--erp-navy)', marginBottom: 8 }}>Хронология на маршрута и спиранията</div>
              <div className="table-wrap">
                <table className="erp-table">
                  <thead>
                    <tr>
                      <th>Час</th>
                      <th>Събитие</th>
                      <th>Детайли</th>
                      <th>Престой</th>
                    </tr>
                  </thead>
                  <tbody>
                    {g.events.map((ev, i) => (
                      <tr key={i}>
                        <td><strong>{ev.time}</strong></td>
                        <td>{ev.title}</td>
                        <td>{ev.detail}</td>
                        <td>{ev.duration || '-'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      );
    }
  } else if (drawer.kind === 'camera') {
    const rawCam = state.cameraEvents.find((x) => x.id === drawer.id);
    if (rawCam) {
      const cam = normalizeCameraEventStructured(rawCam, state.orders, state.deliveries);
      const site = state.sites.find((s) => s.id === cam.siteId);
      const contacts = resolveSiteResponsibleContacts(
        state,
        cam.warehouseId === 'WH-CS' ? 'WH-CS' : cam.siteId
      );
      const linkedOrd = cam.orderId
        ? state.orders.find((o) => o.id === cam.orderId || o.code === cam.orderId)
        : undefined;
      const linkedDel = cam.deliveryId
        ? state.deliveries.find((d) => d.id === cam.deliveryId || d.code === cam.deliveryId)
        : undefined;
      const linkedDelCode = formatDeliveryCodeBg(cam.deliveryId, state.deliveries);
      const zoneBg = formatDirectionZoneBg(cam.directionZone);
      const timeBg = formatBgTimestamp(cam.timestamp);
      const vehicleOwner = cam.knownVehicleOwner || resolveKnownVehicleOwner(cam.plate, state);

      const mismatchBadgeMap: Record<string, string> = {
        no_document: 'Липсва документ / поръчка',
        quantity_mismatch: 'Разминаване в количеството',
        material_mismatch: 'Разминаване във вида на товара',
        after_hours: 'Извънработно влизане',
        none: 'Отклонение при проверка',
      };

      title = `Картон на Камера / Портал събитие · ${cam.gate}`;
      subtitle = `МПС: ${cam.plate} · Точност: ${cam.confidencePct}% · Дата и час: ${timeBg}`;
      body = (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {/* Отчетлив червен информационен блок „Установено отклонение“ (3 ясни колони) при статус Разминаване (Аларма) */}
          {cam.status === 'mismatch' && (
            <div
              style={{
                borderRadius: 10,
                border: '1.5px solid #ef4444',
                background: '#fef2f2',
                padding: '12px 14px',
                display: 'flex',
                flexDirection: 'column',
                gap: 10,
              }}
            >
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: 8,
                  flexWrap: 'wrap',
                  borderBottom: '1px solid #fecaca',
                  paddingBottom: 8,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span className="badge red">УСТАНОВЕНО ОТКЛОНЕНИЕ</span>
                  <strong style={{ fontSize: 13.5, color: '#991b1b' }}>
                    {mismatchBadgeMap[cam.mismatchType || 'none'] || 'Отклонение при портален контрол'}
                  </strong>
                </div>
                <span style={{ fontSize: 11.5, color: '#7f1d1d', fontWeight: 600 }}>
                  {cam.gate} · {zoneBg}
                </span>
              </div>

              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(195px, 1fr))',
                  gap: 10,
                }}
              >
                <div
                  style={{
                    background: '#ffffff',
                    border: '1px solid #fecaca',
                    borderRadius: 8,
                    padding: '9px 11px',
                  }}
                >
                  <div style={{ fontSize: 10.5, fontWeight: 800, color: '#64748b', textTransform: 'uppercase' }}>
                    Очаквано по документ
                  </div>
                  <div style={{ fontSize: 12.5, fontWeight: 700, color: '#0f172a', marginTop: 4 }}>
                    {cam.expectedSummary}
                  </div>
                </div>

                <div
                  style={{
                    background: '#ffffff',
                    border: '1px solid #fecaca',
                    borderRadius: 8,
                    padding: '9px 11px',
                  }}
                >
                  <div style={{ fontSize: 10.5, fontWeight: 800, color: '#64748b', textTransform: 'uppercase' }}>
                    Засечено на портала / кантара
                  </div>
                  <div style={{ fontSize: 12.5, fontWeight: 700, color: '#0f172a', marginTop: 4 }}>
                    {cam.detectedSummary}
                  </div>
                </div>

                <div
                  style={{
                    background: '#fff1f2',
                    border: '1px solid #fca5a5',
                    borderRadius: 8,
                    padding: '9px 11px',
                  }}
                >
                  <div style={{ fontSize: 10.5, fontWeight: 800, color: '#991b1b', textTransform: 'uppercase' }}>
                    Разлика / Причина
                  </div>
                  <div style={{ fontSize: 12.5, fontWeight: 800, color: '#b91c1c', marginTop: 4 }}>
                    {cam.deviationSummary}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* (1) Данни за МПС, доставчик/собственик, документ и обект */}
          <div className="erp-field-grid">
            <div className="erp-field-box">
              <div className="erp-field-label">Обект и портална зона</div>
              <div className="erp-field-value">
                <strong>{site ? `${site.code} · ${site.name}` : 'WH-CS · Централен склад'}</strong>
                <div style={{ fontSize: 12, color: '#475569', marginTop: 2 }}>
                  {cam.gate} · {zoneBg} · {timeBg}
                </div>
              </div>
            </div>
            <div className="erp-field-box">
              <div className="erp-field-label">МПС и превозвач / доставчик</div>
              <div className="erp-field-value">
                <strong style={{ fontFamily: 'monospace', fontSize: 14 }}>{cam.plate}</strong>
                {vehicleOwner ? ` · ${vehicleOwner}` : ''}
              </div>
            </div>
            <div className="erp-field-box">
              <div className="erp-field-label">Свързан документ и товар</div>
              <div className="erp-field-value">
                {cam.mismatchType === 'no_document' || cam.hasDocument === false ? (
                  <span className="badge red">Няма документ / поръчка</span>
                ) : linkedOrd ? (
                  <button
                    type="button"
                    className="erp-link-btn"
                    onClick={() => setDrawer({ kind: 'order', id: linkedOrd.id })}
                  >
                    {linkedOrd.code}
                  </button>
                ) : linkedDel ? (
                  <button
                    type="button"
                    className="erp-link-btn"
                    onClick={() => setDrawer({ kind: 'delivery', id: linkedDel.id })}
                  >
                    {linkedDelCode}
                  </button>
                ) : linkedDelCode ? (
                  <span className="badge blue">{linkedDelCode}</span>
                ) : (
                  <span className="badge slate">По дневен график</span>
                )}{' '}
                · <strong>{cam.recognizedLoad}</strong>
              </div>
            </div>
            <div className="erp-field-box">
              <div className="erp-field-label">Статус на верификация</div>
              <div className="erp-field-value">
                <span className={`badge ${cam.status === 'matched' ? 'green' : cam.status === 'mismatch' ? 'red' : 'amber'}`}>
                  {fmtStatusBg(cam.status)}
                </span>
                {cam.escalatedAlarmId && (
                  <span className="badge red" style={{ marginLeft: 6 }}>
                    Ескалирано в Аларми
                  </span>
                )}
                <div style={{ fontSize: 11.5, color: '#475569', marginTop: 3 }}>
                  Събитие: {cam.eventTitle}
                </div>
              </div>
            </div>
          </div>

          {/* (2) Прикачен кадър от камерата (ако има качен, с преглед) */}
          {cam.photoDataUrl && (
            <div className="panel" style={{ padding: 14 }}>
              <div style={{ fontWeight: 700, fontSize: 12.5, color: 'var(--erp-navy)', marginBottom: 8 }}>
                Заснет кадър от порталната камера ({cam.photoName || cam.plate})
              </div>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={cam.photoDataUrl}
                alt={cam.photoName || 'Кадър от портална камера'}
                style={{ maxHeight: 220, maxWidth: '100%', borderRadius: 8, border: '1px solid #cbd5e1' }}
              />
            </div>
          )}

          {/* (3) Блок „Отговорници на обекта“ с директни tel: бутони за Домакина и ТР */}
          <div className="erp-site-contacts-box">
            <div>
              <div style={{ fontWeight: 800, fontSize: 12, color: '#0f294a', textTransform: 'uppercase' }}>
                Отговорници на обекта · {contacts.siteCode} · {contacts.siteName}
              </div>
              <div style={{ fontSize: 12.5, color: '#334155', marginTop: 3 }}>
                Домакин на рампа: <strong>{contacts.storekeeperName}</strong> · Технически ръководител:{' '}
                <strong>{contacts.technicalManagerName}</strong>
              </div>
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              <a
                className="erp-call-pill"
                href={`tel:${contacts.storekeeperPhone.replace(/\s+/g, '')}`}
              >
                <ErpIcon name="warehouse" size={14} />
                <span>Домакин: {contacts.storekeeperPhone}</span>
              </a>
              <a
                className="erp-call-pill"
                href={`tel:${contacts.technicalManagerPhone.replace(/\s+/g, '')}`}
              >
                <ErpIcon name="user" size={14} />
                <span>ТР: {contacts.technicalManagerPhone}</span>
              </a>
            </div>
          </div>

          {/* (4) Долни бутони за действие (съобразени с RBAC) */}
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', paddingTop: 2 }}>
            <a
              href={`tel:${contacts.storekeeperPhone.replace(/\s+/g, '')}`}
              className="btn btn-sm"
              style={{ textDecoration: 'none', fontWeight: 700, color: '#0f4c81' }}
            >
              Обади се на домакин ({contacts.storekeeperPhone})
            </a>
            {!cam.escalatedAlarmId && cam.status !== 'mismatch' && can('verify_camera_event', 6) && (
              <button
                type="button"
                className="btn btn-danger-outline btn-sm"
                onClick={() =>
                  runMutation(
                    (eng, ctx) =>
                      eng.escalateCameraEventToAlarm(ctx, {
                        cameraEventId: cam.id,
                        note: `Ескалирано от Картон на портално събитие (${cam.plate})`,
                      }),
                    `Порталното събитие (${cam.plate}) е ескалирано в „Аларми и отклонения“.`
                  )
                }
              >
                Ескалирай към Аларми
              </button>
            )}
            {cam.status !== 'matched' && can('verify_camera_event', 6) && (
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() =>
                  runMutation(
                    (eng, ctx) =>
                      eng.verifyCameraEvent(ctx, {
                        cameraEventId: cam.id,
                        status: 'matched',
                        note: 'Потвърдено от Картон на портално събитие',
                      }),
                    `Порталното събитие на ${cam.gate} (${cam.plate}) е потвърдено от ОКД.`
                  )
                }
              >
                Потвърди видео проверка (ОКД)
              </button>
            )}
          </div>
        </div>
      );
    }
  } else if (drawer.kind === 'schedule') {
    const sch = state.scheduleStages.find((x) => x.id === drawer.id);
    if (sch) {
      const site = state.sites.find((s) => s.id === sch.siteId);
      title = `Картон на Етап от Линеен График · ${sch.code} (${sch.name})`;
      subtitle = `Обект: ${site?.name || sch.siteId} · План: ${sch.plannedStart} → ${sch.plannedEnd} (Прогноза: ${sch.forecastEnd})`;
      body = (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div className="erp-field-grid">
            <div className="erp-field-box">
              <div className="erp-field-label">Етап от строителството</div>
              <div className="erp-field-value">{sch.code} · {sch.name}</div>
            </div>
            <div className="erp-field-box">
              <div className="erp-field-label">Строителен обект</div>
              <div className="erp-field-value">{site ? `${site.name} (${site.code})` : sch.siteId}</div>
            </div>
            <div className="erp-field-box">
              <div className="erp-field-label">Планов период / Прогнозен край</div>
              <div className="erp-field-value">{sch.plannedStart} до {sch.plannedEnd} (Прогноза: {sch.forecastEnd})</div>
            </div>
            <div className="erp-field-box">
              <div className="erp-field-label">Отключен КСС % & Закъснение</div>
              <div className="erp-field-value">
                <strong>{sch.unlockPct}% отключен лимит</strong> · {sch.delayDays > 0 ? `+${sch.delayDays} дни закъснение` : 'В график (0 дни)'}
              </div>
            </div>
            <div className="erp-field-box">
              <div className="erp-field-label">Свързани материали по етапа</div>
              <div className="erp-field-value">{sch.linkedMaterialIds.length} номенклатурни позиции</div>
            </div>
            <div className="erp-field-box">
              <div className="erp-field-label">Статус на етапа</div>
              <div className="erp-field-value">
                <span className={`badge ${sch.status === 'on_track' || sch.status === 'completed' ? 'green' : sch.status === 'risk' ? 'red' : 'amber'}`}>
                  {fmtStatusBg(sch.status)}
                </span>
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {sch.unlockPct < 100 && can('update_schedule', 12) && (
              <button
                type="button"
                className="btn btn-primary"
                onClick={() =>
                  runMutation(
                    (eng, ctx) =>
                      eng.updateScheduleStage(ctx, {
                        stageId: sch.id,
                        forecastEnd: sch.forecastEnd,
                        unlockPct: Math.min(100, sch.unlockPct + 15),
                      }),
                    `Отключен лимит по етап "${sch.name}" (+15%).`
                  )
                }
              >
                + Отключи +15% КСС лимит по етапа
              </button>
            )}
          </div>
        </div>
      );
    }
  } else if (drawer.kind === 'drawing') {
    const drw = state.drawings.find((x) => x.id === drawer.id);
    if (drw) {
      const site = state.sites.find((s) => s.id === drw.siteId);
      title = `Картон на Чертеж и Ревизия · ${drw.code}`;
      subtitle = `${drw.title} · Ревизия: ${drw.revision} · Обект: ${site?.name || drw.siteId}`;
      body = (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div className="erp-field-grid">
            <div className="erp-field-box">
              <div className="erp-field-label">Код и Наименование</div>
              <div className="erp-field-value">{drw.code} · {drw.title}</div>
            </div>
            <div className="erp-field-box">
              <div className="erp-field-label">Проектанска част (Дисциплина)</div>
              <div className="erp-field-value">{drw.discipline}</div>
            </div>
            <div className="erp-field-box">
              <div className="erp-field-label">Актуална ревизия & Дата</div>
              <div className="erp-field-value">
                <span className={`badge ${drw.isCurrent ? 'green' : 'slate'}`}>{drw.revision}</span> · {drw.uploadedAt}
              </div>
            </div>
            <div className="erp-field-box">
              <div className="erp-field-label">Проектант / Качил ревизията</div>
              <div className="erp-field-value">{drw.uploadedBy}</div>
            </div>
            {drw.levelLabel && (
              <div className="erp-field-box">
                <div className="erp-field-label">Ниво / Кота</div>
                <div className="erp-field-value">{drw.levelLabel}</div>
              </div>
            )}
            {drw.changeReason && (
              <div className="erp-field-box" style={{ gridColumn: '1 / -1' }}>
                <div className="erp-field-label">Основание за ревизията</div>
                <div className="erp-field-value">{drw.changeReason}</div>
              </div>
            )}
            {drw.fileName && (
              <div className="erp-field-box" style={{ gridColumn: '1 / -1' }}>
                <div className="erp-field-label">Прикачен файл на чертежа</div>
                <div className="erp-field-value">
                  {drw.fileUrl ? (
                    <a
                      href={drw.fileUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="badge green"
                      style={{ textDecoration: 'underline' }}
                    >
                      {drw.fileName} (Отвори чертежа)
                    </a>
                  ) : (
                    <span className="badge blue">{drw.fileName}</span>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      );
    }
  } else if (drawer.kind === 'user') {
    const u = state.users.find((x) => x.id === drawer.id);
    if (u) {
      const roleDef = ERP_ROLES[u.role];
      const userLogs = state.auditLogs.filter((l) => l.actorName === u.name || l.actorId === u.id).slice(0, 8);
      const primarySiteObj = state.sites.find((s) => s.id === u.primarySiteId);
      const eKey = `usr_${u.id}`;
      const editName = getMasterEditVal(eKey, 'name', u.name);
      const editPhone = getMasterEditVal(eKey, 'phone', u.phone || '+359 888 000 000');
      const editEmail = getMasterEditVal(eKey, 'email', u.email);
      const editJobTitle = getMasterEditVal(eKey, 'jobTitle', u.jobTitle || roleDef.shortName);
      const editDept = getMasterEditVal(eKey, 'department', u.department);
      const editRole = getMasterEditVal(eKey, 'role', u.role);
      const editPrimarySite = getMasterEditVal(eKey, 'primarySiteId', u.primarySiteId || u.assignedSiteIds?.[0] || 'ALL');
      const editChipId = getMasterEditVal(eKey, 'chipId', u.chipId);
      const editPin = getMasterEditVal(eKey, 'pinCode', u.pinCode || '1234');
      const editDevice = getMasterEditVal(eKey, 'deviceType', u.deviceType);
      const editTablet = getMasterEditVal(eKey, 'tabletSerial', u.tabletSerial || '');
      const editEmergency = getMasterEditVal(eKey, 'emergencyContact', u.emergencyContact || '');
      const editStatus = getMasterEditVal(eKey, 'employmentStatus', u.employmentStatus || (u.active ? 'active' : 'left'));

      title = `Картон на Служител и Права за Достъп · ${u.name}`;
      subtitle = `${u.jobTitle || roleDef.name} (${roleDef.shortName}) · ${u.phone || '+359 888 000 000'} · ${u.email}`;
      body = (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {u.photoUrl && (
            <div className="nfc-face-card">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={u.photoUrl} alt={u.name} className="nfc-face-img" />
              <div style={{ flex: 1 }}>
                <div style={{ fontWeight: 800, fontSize: 15, color: 'var(--erp-navy)' }}>{u.name}</div>
                <div style={{ fontSize: 12, color: 'var(--erp-muted)' }}>
                  {u.jobTitle || roleDef.shortName} · NFC терминал ({u.chipId} · {u.chipFreq}){u.pinCode ? ` · PIN: ${u.pinCode}` : ''}
                </div>
              </div>
              <span className={`badge ${u.active ? 'green' : 'red'}`}>{u.active ? 'Активен' : 'Спрян'}</span>
            </div>
          )}

          {/* 3 Sectioned Master-Data Columns ("Библията на Артекс") */}
          <div className="erp-drawer-3col">
            <div className="erp-drawer-col">
              <div className="erp-drawer-col-title">1. Служебни данни и Контакти</div>
              <div className="erp-drawer-kv">
                <span>Три имена</span>
                <strong>{u.name}</strong>
              </div>
              <div className="erp-drawer-kv">
                <span>Длъжност / Отдел</span>
                <strong>{u.jobTitle || roleDef.shortName} · {u.department}</strong>
              </div>
              <div className="erp-drawer-kv">
                <span>Мобилен телефон</span>
                <strong>
                  <a href={`tel:${u.phone || '+359888000000'}`} style={{ color: '#0f4c81' }}>
                    {u.phone || '+359 888 000 000'}
                  </a>
                </strong>
              </div>
              <div className="erp-drawer-kv">
                <span>Служебен имейл</span>
                <strong>
                  <a href={`mailto:${u.email}`} style={{ color: '#0f4c81' }}>
                    {u.email}
                  </a>
                </strong>
              </div>
              <div className="erp-drawer-kv">
                <span>Контакт при спешност</span>
                <strong>{u.emergencyContact || 'Не е посочен'}</strong>
              </div>
            </div>

            <div className="erp-drawer-col">
              <div className="erp-drawer-col-title">2. Права в ERP и Обекти</div>
              <div className="erp-drawer-kv">
                <span>Роля в ERP</span>
                <strong>{roleDef.name}</strong>
              </div>
              <div className="erp-drawer-kv">
                <span>Основен обект</span>
                <strong>
                  {primarySiteObj
                    ? `${primarySiteObj.code} · ${primarySiteObj.name}`
                    : u.primarySiteId === 'WH-CS'
                      ? 'WH-CS · Централен склад'
                      : 'Централа / Всички обекти'}
                </strong>
              </div>
              <div className="erp-drawer-kv">
                <span>Достъп до обекти</span>
                <strong>
                  {u.assignedSiteIds && u.assignedSiteIds.length > 0
                    ? u.assignedSiteIds.map((sid) => state.sites.find((s) => s.id === sid)?.code || sid).join(', ')
                    : 'Всички обекти'}
                </strong>
              </div>
              <div className="erp-drawer-kv">
                <span>Заместник при отпуск</span>
                <strong>
                  {u.deputyName ? `${u.deputyName} (до ${u.deputyValidUntil || '-'})` : 'Няма активен заместник'}
                </strong>
              </div>
              <div className="erp-drawer-kv">
                <span>Статус на заетост</span>
                <strong>
                  {u.employmentStatus === 'leave'
                    ? 'В отпуск'
                    : u.employmentStatus === 'left' || !u.active
                      ? 'Напуснал / Спрян'
                      : 'Активен'}
                </strong>
              </div>
            </div>

            <div className="erp-drawer-col fin">
              <div className="erp-drawer-col-title">3. NFC Чип, Таблет и ДМА</div>
              <div className="erp-drawer-kv">
                <span>NFC / RFID Чип</span>
                <strong style={{ fontFamily: 'monospace' }}>{u.chipId} ({u.chipFreq})</strong>
              </div>
              <div className="erp-drawer-kv">
                <span>PIN код за рампа</span>
                <strong style={{ fontFamily: 'monospace' }}>{u.pinCode || '1234'}</strong>
              </div>
              <div className="erp-drawer-kv">
                <span>Устройство / Таблет</span>
                <strong>{u.deviceType} {u.tabletSerial ? `(${u.tabletSerial})` : ''}</strong>
              </div>
              <div className="erp-drawer-kv">
                <span>Зачислени ДМА активи</span>
                <strong>
                  {u.assignedDmaIds && u.assignedDmaIds.length > 0
                    ? u.assignedDmaIds.join(', ')
                    : 'Няма зачислени ДМА'}
                </strong>
              </div>
              {u.productGroups && u.productGroups.length > 0 && (
                <div className="erp-drawer-kv">
                  <span>Продуктови групи</span>
                  <strong>{u.productGroups.join(' · ')}</strong>
                </div>
              )}
            </div>
          </div>

          {!roleReadOnly && (can('edit_user', 10) || can('update_settings', 10)) && (
            <div className="panel" style={{ padding: 14 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
                <strong style={{ fontSize: 13.5, color: 'var(--erp-navy)' }}>
                  Редактирай картон на служител (синхронизира телефон с ANPR, Ревизии и Обекти)
                </strong>
                <span className="badge slate">Единен източник на истина</span>
              </div>
              <div className="grid-3" style={{ gap: 10 }}>
                <label className="form-field">
                  <span className="form-label">Три имена</span>
                  <input className="input" value={editName} onChange={(e) => setMasterEditVal(eKey, 'name', e.target.value)} />
                </label>
                <label className="form-field">
                  <span className="form-label">Мобилен телефон (за ANPR / Ревизии)</span>
                  <input className="input" value={editPhone} onChange={(e) => setMasterEditVal(eKey, 'phone', e.target.value)} />
                </label>
                <label className="form-field">
                  <span className="form-label">Служебен имейл</span>
                  <input className="input" value={editEmail} onChange={(e) => setMasterEditVal(eKey, 'email', e.target.value)} />
                </label>
                <label className="form-field">
                  <span className="form-label">Длъжност и Отдел</span>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <input className="input" value={editJobTitle} onChange={(e) => setMasterEditVal(eKey, 'jobTitle', e.target.value)} />
                    <input className="input" value={editDept} onChange={(e) => setMasterEditVal(eKey, 'department', e.target.value)} />
                  </div>
                </label>
                <label className="form-field">
                  <span className="form-label">Роля в ERP и Основен обект</span>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <ErpCombobox
                      className="select"
                      value={editRole}
                      onChange={(e) => setMasterEditVal(eKey, 'role', e.target.value)}
                    >
                      {Object.entries(ERP_ROLES).map(([rk, rv]) => (
                        <option key={rk} value={rk}>
                          {rv.shortName}
                        </option>
                      ))}
                    </ErpCombobox>
                    <ErpCombobox
                      className="select"
                      value={editPrimarySite}
                      onChange={(e) => setMasterEditVal(eKey, 'primarySiteId', e.target.value)}
                    >
                      <option value="ALL">Централа / Всички</option>
                      <option value="WH-CS">WH-CS · ЦС</option>
                      {state.sites.filter((s) => !s.archived).map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.code} · {s.name}
                        </option>
                      ))}
                    </ErpCombobox>
                  </div>
                </label>
                <label className="form-field">
                  <span className="form-label">NFC Чип ID, PIN и Статус</span>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <input className="input" value={editChipId} onChange={(e) => setMasterEditVal(eKey, 'chipId', e.target.value)} />
                    <input className="input" style={{ width: 70 }} value={editPin} onChange={(e) => setMasterEditVal(eKey, 'pinCode', e.target.value)} />
                    <ErpCombobox
                      className="select"
                      value={editStatus}
                      onChange={(e) => setMasterEditVal(eKey, 'employmentStatus', e.target.value)}
                    >
                      <option value="active">Активен</option>
                      <option value="leave">В отпуск</option>
                      <option value="left">Напуснал</option>
                    </ErpCombobox>
                  </div>
                </label>
                <label className="form-field">
                  <span className="form-label">Устройство и Таблет сер. №</span>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <input className="input" value={editDevice} onChange={(e) => setMasterEditVal(eKey, 'deviceType', e.target.value)} />
                    <input className="input" style={{ width: 110 }} value={editTablet} onChange={(e) => setMasterEditVal(eKey, 'tabletSerial', e.target.value)} />
                  </div>
                </label>
                <label className="form-field" style={{ gridColumn: 'span 2' }}>
                  <span className="form-label">Контакт при спешност</span>
                  <input className="input" value={editEmergency} onChange={(e) => setMasterEditVal(eKey, 'emergencyContact', e.target.value)} />
                </label>
              </div>
              <div style={{ marginTop: 10 }}>
                <EntityPhotoUploader
                  uid={storageUid || actorCtx.actorId}
                  folder="users"
                  recordId={u.id}
                  label="Снимка на служителя (NFC карта)"
                  photoUrl={getMasterEditVal(eKey, 'photoUrl', u.photoUrl || '') || undefined}
                  photoStoragePath={getMasterEditVal(eKey, 'photoStoragePath', u.photoStoragePath || '') || undefined}
                  onChange={({ photoUrl, photoStoragePath }) => {
                    setMasterEditVal(eKey, 'photoUrl', photoUrl || '');
                    setMasterEditVal(eKey, 'photoStoragePath', photoStoragePath || '');
                  }}
                />
              </div>
              <div style={{ marginTop: 10, display: 'flex', justifyContent: 'flex-end' }}>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() =>
                    runMutation(
                      (eng, ctx) =>
                        eng.updateUserAccess(ctx, {
                          userId: u.id,
                          name: editName,
                          phone: editPhone,
                          email: editEmail,
                          jobTitle: editJobTitle,
                          department: editDept,
                          role: editRole as RoleId,
                          primarySiteId: editPrimarySite,
                          chipId: editChipId,
                          chipFreq: u.chipFreq,
                          pinCode: editPin,
                          deviceType: editDevice,
                          tabletSerial: editTablet || undefined,
                          emergencyContact: editEmergency,
                          employmentStatus: editStatus as EmploymentStatus,
                          active: editStatus !== 'left',
                          photoUrl: getMasterEditVal(eKey, 'photoUrl', u.photoUrl || ''),
                          photoStoragePath: getMasterEditVal(eKey, 'photoStoragePath', u.photoStoragePath || ''),
                        }),
                      `Картонът и телефонът на ${editName} са обновени и синхронизирани с всички обекти.`
                    )
                  }
                >
                  Запази картона на служителя
                </button>
              </div>
            </div>
          )}

          {userLogs.length > 0 && (
            <div className="panel" style={{ padding: 14 }}>
              <div style={{ fontWeight: 700, color: 'var(--erp-navy)', marginBottom: 8 }}>Последни действия в одитния журнал</div>
              <div className="table-wrap">
                <table className="erp-table">
                  <thead>
                    <tr>
                      <th>Час</th>
                      <th>Действие</th>
                      <th>Запис</th>
                      <th>Резултат</th>
                    </tr>
                  </thead>
                  <tbody>
                    {userLogs.map((l) => (
                      <tr key={l.id} className="clickable-row" onClick={() => setDrawer({ kind: 'audit', id: l.id })}>
                        <td>{new Date(l.timestamp).toLocaleTimeString('bg-BG')}</td>
                        <td><strong>{fmtAuditActionBg(l.action)}</strong></td>
                        <td>{l.entityLabel}</td>
                        <td>{fmtAuditSummaryBg(l.afterSummary)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      );
    }
  } else if (drawer.kind === 'brigade') {
    const br = state.brigades.find((x) => x.id === drawer.id);
    if (br) {
      const site = state.sites.find((s) => s.id === br.siteId);
      const brigadeMovements = state.stockMovements.filter((m) => m.brigadeId === br.id).slice(0, 8);
      const eKey = `brg_${br.id}`;
      const editName = getMasterEditVal(eKey, 'name', br.name);
      const editLeader = getMasterEditVal(eKey, 'leaderName', br.leaderName);
      const editSpecialty = getMasterEditVal(eKey, 'specialty', br.specialty);
      const editSiteId = getMasterEditVal(eKey, 'siteId', br.siteId);
      const editRate = getMasterEditVal(eKey, 'hourlyRateEur', br.hourlyRateEur ?? 18);
      const editChip = getMasterEditVal(eKey, 'chipId', br.chipId);
      const editPin = getMasterEditVal(eKey, 'pinCode', br.pinCode || '1234');
      const editPhotoUrl = getMasterEditVal(eKey, 'photoUrl', br.photoUrl || '');
      const editPhotoStoragePath = getMasterEditVal(eKey, 'photoStoragePath', br.photoStoragePath || '');

      title = `Картон на Строителна Бригада · ${br.name}`;
      subtitle = `Бригадир (МОЛ): ${br.leaderName} · Специалност: ${br.specialty} · NFC Чип: ${br.chipId}`;
      body = (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <EntityThumbnail photoUrl={br.photoUrl} alt={br.name} fallbackText={br.photoBadgeInitials || 'БР'} size={44} />
            <div className="erp-field-grid" style={{ flex: 1 }}>
              <div className="erp-field-box">
                <div className="erp-field-label">Бригада и Специалност</div>
                <div className="erp-field-value">{br.name} · {br.specialty}</div>
              </div>
              <div className="erp-field-box">
                <div className="erp-field-label">Отговорник (Бригадир)</div>
                <div className="erp-field-value">{br.leaderName} ({br.photoBadgeInitials})</div>
              </div>
              <div className="erp-field-box">
                <div className="erp-field-label">Разпределен строителен обект</div>
                <div className="erp-field-value">{site ? `${site.name} (${site.code})` : br.siteId}</div>
              </div>
              <div className="erp-field-box">
                <div className="erp-field-label">Безконтактна карта за склад (NFC)</div>
                <div className="erp-field-value" style={{ fontFamily: 'monospace' }}>{br.chipId} ({br.chipFreq})</div>
              </div>
            </div>
          </div>

          {!roleReadOnly && (
            <div className="panel" style={{ padding: 14 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
                <strong style={{ fontSize: 13.5, color: 'var(--erp-navy)' }}>
                  Редактирай картон на строителна бригада
                </strong>
                <span className="badge slate">Одитирана редакция</span>
              </div>
              <div className="grid-3" style={{ gap: 10 }}>
                <label className="form-field">
                  <span className="form-label">Наименование на бригада</span>
                  <input className="input" value={editName} onChange={(e) => setMasterEditVal(eKey, 'name', e.target.value)} />
                </label>
                <label className="form-field">
                  <span className="form-label">Бригадир (МОЛ)</span>
                  <input className="input" value={editLeader} onChange={(e) => setMasterEditVal(eKey, 'leaderName', e.target.value)} />
                </label>
                <label className="form-field">
                  <span className="form-label">Специалност СМР</span>
                  <input className="input" value={editSpecialty} onChange={(e) => setMasterEditVal(eKey, 'specialty', e.target.value)} />
                </label>
                <label className="form-field">
                  <span className="form-label">Строителен обект</span>
                  <ErpCombobox
                    className="select"
                    value={editSiteId}
                    onChange={(e) => setMasterEditVal(eKey, 'siteId', e.target.value)}
                  >
                    {state.sites.filter((s) => !s.archived).map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.code} · {s.name}
                      </option>
                    ))}
                  </ErpCombobox>
                </label>
                <label className="form-field">
                  <span className="form-label">Часова ставка (€/ч)</span>
                  <input className="input" type="number" step="0.5" value={editRate} onChange={(e) => setMasterEditVal(eKey, 'hourlyRateEur', e.target.value)} />
                </label>
                <label className="form-field">
                  <span className="form-label">NFC Чип ID и PIN</span>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <input className="input" value={editChip} onChange={(e) => setMasterEditVal(eKey, 'chipId', e.target.value)} />
                    <input className="input" style={{ width: 80 }} value={editPin} onChange={(e) => setMasterEditVal(eKey, 'pinCode', e.target.value)} />
                  </div>
                </label>
              </div>
              <div style={{ marginTop: 10 }}>
                <EntityPhotoUploader
                  uid={storageUid || actorCtx.actorId}
                  folder="brigades"
                  recordId={br.id}
                  label="Снимка на бригадата / бригадира"
                  photoUrl={editPhotoUrl || undefined}
                  photoStoragePath={editPhotoStoragePath || undefined}
                  onChange={({ photoUrl, photoStoragePath }) => {
                    setMasterEditVal(eKey, 'photoUrl', photoUrl || '');
                    setMasterEditVal(eKey, 'photoStoragePath', photoStoragePath || '');
                  }}
                />
              </div>
              <div style={{ marginTop: 10, display: 'flex', justifyContent: 'flex-end' }}>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() =>
                    runMutation(
                      (eng, ctx) =>
                        eng.updateBrigade(ctx, {
                          brigadeId: br.id,
                          name: editName,
                          leaderName: editLeader,
                          specialty: editSpecialty,
                          siteId: editSiteId,
                          hourlyRateEur: Number(editRate || 0),
                          chipId: editChip,
                          pinCode: editPin,
                          photoUrl: editPhotoUrl,
                          photoStoragePath: editPhotoStoragePath,
                        }),
                      `Картонът на бригада ${editName} е обновен успешно.`
                    )
                  }
                >
                  Запази картона на бригадата
                </button>
              </div>
            </div>
          )}

          {brigadeMovements.length > 0 && (
            <div className="panel" style={{ padding: 14 }}>
              <div style={{ fontWeight: 700, color: 'var(--erp-navy)', marginBottom: 8 }}>
                Изписани материали към бригадата ({brigadeMovements.length})
              </div>
              <div className="table-wrap">
                <table className="erp-table">
                  <thead>
                    <tr>
                      <th>Дата</th>
                      <th>Материал</th>
                      <th>Количество</th>
                      <th>Основание</th>
                    </tr>
                  </thead>
                  <tbody>
                    {brigadeMovements.map((m) => {
                      const mat = state.materials.find((x) => x.id === m.materialId);
                      return (
                        <tr key={m.id} className="clickable-row" onClick={() => setDrawer({ kind: 'movement', id: m.id })}>
                          <td>{new Date(m.createdAt).toLocaleDateString('bg-BG')}</td>
                          <td><strong>{mat?.name || m.materialId}</strong></td>
                          <td>{m.qtyDelta} {fmtUnitBg(m.unit)}</td>
                          <td>{m.reason}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      );
    }
  } else if (drawer.kind === 'inspection') {
    const ins = state.inspections.find((x) => x.id === drawer.id);
    if (ins) {
      const site = state.sites.find((s) => s.id === ins.siteId);
      const contacts = resolveSiteResponsibleContacts(state, ins.siteId);
      const riskVal = ins.riskPct ?? Math.max(0, 100 - ins.scorePct);
      if (ins.kind === 'machine_inventory') {
        const okCnt = ins.items.filter((x) => x.passed).length;
        const dmgCnt = ins.items.filter((x) => x.machineCondition === 'damaged').length;
        const repCnt = ins.items.filter((x) => x.machineCondition === 'in_repair').length;
        const missCnt = ins.items.filter((x) => x.machineCondition === 'missing').length;
        const uncheckedCnt = ins.items.filter((x) => x.countedQty === undefined).length;
        title = `Протокол от инвентаризация на машини · ${ins.code}`;
        subtitle = `Обект: ${site ? `${site.code} · ${site.name}` : ins.siteName || ins.siteId} · Инспектор: ${ins.completedBy || ins.inspectorName} · Дата: ${new Date(ins.completedAt || ins.createdAt).toLocaleDateString('bg-BG')}`;
        body = (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div className="erp-field-grid">
              <div className="erp-field-box">
                <div className="erp-field-label">Обект и Статус на ревизията</div>
                <div className="erp-field-value">
                  <strong>{site ? `${site.code} · ${site.name}` : ins.siteName || ins.siteId}</strong> ·{' '}
                  <span className={`badge ${ins.status === 'completed' ? 'green' : 'amber'}`}>
                    {ins.status === 'completed'
                      ? 'Приключен протокол'
                      : ins.status === 'recount'
                        ? `Доброяване (Кръг ${ins.recountRound || 2})`
                        : 'Чернова'}
                  </span>
                </div>
              </div>
              <div className="erp-field-box">
                <div className="erp-field-label">Обобщение на броенето</div>
                <div className="erp-field-value">
                  По система: <strong>{ins.items.length}</strong> · Изправни:{' '}
                  <strong style={{ color: '#15803d' }}>{okCnt}</strong> · Повредени:{' '}
                  <strong style={{ color: '#d97706' }}>{dmgCnt}</strong> · На ремонт:{' '}
                  <strong style={{ color: '#2563eb' }}>{repCnt}</strong> · Липсващи:{' '}
                  <strong style={{ color: '#dc2626' }}>{missCnt}</strong>
                  {uncheckedCnt > 0 ? ` · Непроверени: ${uncheckedCnt}` : ''}
                </div>
              </div>
            </div>

            <div className="mi-no-print" style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              {(ins.status === 'draft' || ins.status === 'recount') && can('create_inspection', 10) && (
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  onClick={() =>
                    openMachineAuditSession({
                      siteId: ins.siteId,
                      inspectionId: ins.id,
                      filter: uncheckedCnt > 0 ? 'unchecked' : 'all',
                    })
                  }
                >
                  {uncheckedCnt > 0
                    ? `Продължи броенето (остават ${uncheckedCnt})`
                    : 'Продължи броенето'}
                </button>
              )}
              {ins.status === 'completed' &&
                (effectiveRole === 'okd' || effectiveRole === 'inspector') &&
                can('create_inspection', 10) && (
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    onClick={async () => {
                      const reopened = await runMutation((eng, ctx) =>
                        eng.reopenMachineInventoryForRecount(ctx, { inspectionId: ins.id })
                      );
                      if (reopened) {
                        openMachineAuditSession({
                          siteId: reopened.siteId,
                          inspectionId: reopened.id,
                          filter: uncheckedCnt > 0 ? 'unchecked' : 'diff',
                        });
                      }
                    }}
                  >
                    Отвори за доброяване (Кръг {(ins.recountRound || 1) + 1})
                  </button>
                )}
              <button
                type="button"
                className="btn btn-sm"
                onClick={() =>
                  exportRowsToXlsx(
                    `${ins.code}_машини.xlsx`,
                    'Инвентаризация',
                    buildMachineInventoryExportRows(ins)
                  )
                }
              >
                Експорт Excel (.xlsx)
              </button>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() =>
                  exportRowsToCsv(`${ins.code}_машини.csv`, buildMachineInventoryExportRows(ins))
                }
              >
                Експорт CSV
              </button>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  setMachinePrintScope(uncheckedCnt > 0 ? 'unchecked' : 'all');
                  setMachinePrintOpen((prev) => !prev);
                }}
              >
                Печат за терен (A4)
              </button>
            </div>

            {machinePrintOpen && (() => {
              const printItems = ins.items.filter((it) =>
                machinePrintScope === 'unchecked' ? it.countedQty === undefined : true
              );
              return (
                <div className="mi-a4-print-sheet">
                  <div className="mi-no-print" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 10, paddingBottom: 8, borderBottom: '1px solid #cbd5e1' }}>
                    <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                      <strong style={{ fontSize: 13 }}>Списък за терен (A4):</strong>
                      <button
                        type="button"
                        className={`btn btn-sm ${machinePrintScope === 'unchecked' ? 'btn-primary' : ''}`}
                        onClick={() => setMachinePrintScope('unchecked')}
                      >
                        Само непроверени ({uncheckedCnt})
                      </button>
                      <button
                        type="button"
                        className={`btn btn-sm ${machinePrintScope === 'all' ? 'btn-primary' : ''}`}
                        onClick={() => setMachinePrintScope('all')}
                      >
                        Всички ({ins.items.length})
                      </button>
                    </div>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        onClick={() => {
                          if (typeof window !== 'undefined') window.print();
                        }}
                      >
                        Отпечатай (A4)
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => setMachinePrintOpen(false)}
                      >
                        Скрий
                      </button>
                    </div>
                  </div>

                  <div className="mi-a4-header">
                    <div>
                      <strong>ПРОТОКОЛ ЗА ДОБРОЯВАНЕ НА МАШИНИ · {ins.code}</strong>
                    </div>
                    <div style={{ fontSize: 11, marginTop: 2 }}>
                      Обект: {site ? `${site.code} - ${site.name}` : ins.siteName || ins.siteId} | Кръг: {ins.recountRound || 1} | Позиции: {printItems.length} | Дата: _______________ | Проверил: _______________________
                    </div>
                    <div style={{ fontSize: 10, marginTop: 2 }}>
                      Легенда: И = Изправна, П = Повредена, Р = На ремонт, Л = Липсва
                    </div>
                  </div>

                  <table className="mi-a4-table">
                    <thead>
                      <tr>
                        <th style={{ width: 28 }}>№</th>
                        <th style={{ width: 76 }}>Инв. код</th>
                        <th>Машина</th>
                        <th style={{ width: 42 }}>Сист.</th>
                        <th style={{ width: 120 }}>И / П / Р / Л</th>
                        <th style={{ width: 150 }}>Бележка</th>
                      </tr>
                    </thead>
                    <tbody>
                      {printItems.map((it, pIdx) => (
                        <tr key={it.id || it.itemId || pIdx}>
                          <td>{pIdx + 1}</td>
                          <td style={{ fontFamily: 'monospace', fontWeight: 700 }}>{it.inventoryCode || '-'}</td>
                          <td>{cleanMachineDisplayName(it.label, it.inventoryCode)}</td>
                          <td style={{ textAlign: 'center' }}>{it.expectedQty ?? 1}</td>
                          <td style={{ whiteSpace: 'nowrap', fontSize: 11 }}>
                            ☐ И &nbsp; ☐ П &nbsp; ☐ Р &nbsp; ☐ Л
                          </td>
                          <td>{it.note || ''}</td>
                        </tr>
                      ))}
                      {printItems.length === 0 && (
                        <tr>
                          <td colSpan={6} style={{ textAlign: 'center', padding: 12 }}>
                            Няма позиции за печат в избрания филтър.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              );
            })()}

            <div className="panel" style={{ padding: 12 }}>
              <div style={{ fontWeight: 700, color: 'var(--erp-navy)', marginBottom: 8 }}>
                Опис на всички машини от ревизията ({ins.items.length}):
              </div>
              <div className="table-wrap">
                <table className="erp-table">
                  <thead>
                    <tr>
                      <th>Инв. код</th>
                      <th>Машина</th>
                      <th>По система</th>
                      <th>Преброено</th>
                      <th>Състояние</th>
                      <th>Сервиз / Бележка / Снимки</th>
                    </tr>
                  </thead>
                  <tbody>
                    {ins.items.map((it, idx) => (
                      <tr key={it.id || it.itemId || idx}>
                        <td>
                          <strong style={{ fontFamily: 'monospace' }}>{it.inventoryCode || '-'}</strong>
                        </td>
                        <td>
                          <strong>{cleanMachineDisplayName(it.label, it.inventoryCode)}</strong>
                          {it.machineCategory && (
                            <div style={{ fontSize: 11, color: '#64748b' }}>{it.machineCategory}</div>
                          )}
                        </td>
                        <td>
                          {it.expectedQty ?? 1} {it.unit || 'бр.'}
                        </td>
                        <td style={{ whiteSpace: 'nowrap' }}>
                          <strong>
                            {it.countedQty !== undefined ? `${it.countedQty} ${it.unit || 'бр.'}` : '—'}
                          </strong>
                          {it.round1Qty !== undefined && (
                            <div style={{ fontSize: 11, color: '#64748b' }}>Кръг 1: {it.round1Qty}</div>
                          )}
                        </td>
                        <td>
                          <span
                            className={`badge ${
                              it.passed
                                ? 'green'
                                : it.machineCondition === 'damaged'
                                  ? 'amber'
                                  : it.machineCondition === 'in_repair'
                                    ? 'blue'
                                    : 'red'
                            }`}
                          >
                            {machineConditionLabelBg(it)}
                          </span>
                        </td>
                        <td style={{ fontSize: 12 }}>
                          {it.serviceLocation && (
                            <div style={{ color: '#1e40af', fontWeight: 700 }}>
                              Сервиз: {it.serviceLocation}
                            </div>
                          )}
                          {it.repairVerificationNote && (
                            <div>Проверка: {it.repairVerificationNote}</div>
                          )}
                          {it.note && <div>{it.note}</div>}
                          {!it.serviceLocation && !it.repairVerificationNote && !it.note && '-'}
                          {(it.photos || []).length > 0 && (
                            <div style={{ display: 'flex', gap: 4, marginTop: 4, flexWrap: 'wrap' }}>
                              {(it.photos || []).map((ph) => (
                                // eslint-disable-next-line @next/next/no-img-element
                                <img
                                  key={ph.id}
                                  src={ph.url}
                                  alt={ph.name || 'Снимка'}
                                  style={{ height: 36, borderRadius: 4, border: '1px solid #cbd5e1' }}
                                />
                              ))}
                            </div>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        );
      } else {
      title = `Картон на ОКД Ревизия / Чеклист · ${ins.code}`;
      subtitle = `${fmtStatusBg(ins.kind)} · Инспектор: ${ins.inspectorName} · Дата: ${new Date(ins.createdAt).toLocaleDateString('bg-BG')}`;
      body = (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div className="erp-field-grid">
            <div className="erp-field-box">
              <div className="erp-field-label">Вид проверка и Обект</div>
              <div className="erp-field-value">
                <span className="badge blue">{fmtStatusBg(ins.kind)}</span> ·{' '}
                <strong>{site ? `${site.code} · ${site.name}` : ins.siteId}</strong>
              </div>
            </div>
            <div className="erp-field-box">
              <div className="erp-field-label">Отговорници на обекта (Бърза връзка)</div>
              <div className="erp-field-value">
                ТР: {contacts.technicalManagerName} (
                <a href={`tel:${contacts.technicalManagerPhone}`} style={{ color: '#0f4c81', fontWeight: 700 }}>
                  {contacts.technicalManagerPhone}
                </a>
                ) · Домакин: {contacts.storekeeperName} (
                <a href={`tel:${contacts.storekeeperPhone}`} style={{ color: '#0f4c81', fontWeight: 700 }}>
                  {contacts.storekeeperPhone}
                </a>
                )
              </div>
            </div>
            <div className="erp-field-box">
              <div className="erp-field-label">Проверени точки & Констатирани нарушения</div>
              <div className="erp-field-value">
                {ins.items.length} точки по чеклист · Нарушения: <strong style={{ color: ins.findingsCount > 0 ? '#dc2626' : '#15803d' }}>{ins.findingsCount}</strong>
              </div>
            </div>
            <div className="erp-field-box">
              <div className="erp-field-label">Съответствие / Индекс на риск / Статус</div>
              <div className="erp-field-value">
                Съответствие: <strong style={{ color: '#15803d' }}>{ins.scorePct}%</strong> · Риск:{' '}
                <strong style={{ color: riskVal >= 15 ? '#dc2626' : '#64748b' }}>{riskVal}%</strong> ·{' '}
                <span className={`badge ${ins.status === 'completed' ? 'green' : 'amber'}`}>
                  {fmtStatusBg(ins.status)}
                </span>
              </div>
            </div>
          </div>

          <div className="panel" style={{ padding: 14 }}>
            <div style={{ fontWeight: 700, color: 'var(--erp-navy)', marginBottom: 8 }}>
              Проверени точки по 20-точков ОКД чеклист и предписания ({ins.items.length}):
            </div>
            <div className="table-wrap">
              <table className="erp-table">
                <thead>
                  <tr>
                    <th>Раздел / Контролна точка</th>
                    <th>Резултат / Тежест</th>
                    <th>Отговорник и Срок</th>
                    <th>Констатация / Доказателство</th>
                    <th>Действие</th>
                  </tr>
                </thead>
                <tbody>
                  {ins.items.map((it, idx) => {
                    const isViolation = !it.passed && it.checkState !== 'na';
                    return (
                      <tr key={it.itemId || idx}>
                        <td>
                          {it.sectionTitle && (
                            <div style={{ fontSize: 10.5, fontWeight: 700, color: '#64748b', textTransform: 'uppercase' }}>
                              {it.sectionTitle}
                            </div>
                          )}
                          <strong>{it.label}</strong>
                          {(it.expectedQty !== undefined || it.countedQty !== undefined) && (
                            <div style={{ fontSize: 11.5, color: '#475569' }}>
                              Очаквано: {it.expectedQty ?? '-'} / Преброено: {it.countedQty ?? '-'}
                            </div>
                          )}
                        </td>
                        <td>
                          {it.checkState === 'na' ? (
                            <span className="badge slate">Н/П</span>
                          ) : it.passed ? (
                            <span className="badge green">✓ Изрядно</span>
                          ) : (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                              <span className="badge red">! Нарушение</span>
                              {it.severity && (
                                <span className={`badge ${it.severity === 'critical' ? 'red' : it.severity === 'medium' ? 'amber' : 'blue'}`}>
                                  {it.severity === 'critical' ? 'Критично' : it.severity === 'medium' ? 'Средно' : 'Леко'}
                                </span>
                              )}
                            </div>
                          )}
                        </td>
                        <td>
                          {isViolation ? (
                            <div>
                              <div style={{ fontWeight: 600 }}>{it.responsibleName || contacts.technicalManagerName}</div>
                              <a
                                href={`tel:${it.responsiblePhone || contacts.technicalManagerPhone}`}
                                style={{ fontSize: 12, color: '#0f4c81', fontWeight: 700 }}
                              >
                                {it.responsiblePhone || contacts.technicalManagerPhone}
                              </a>
                              {it.deadlineDate && (
                                <div style={{ fontSize: 11, color: '#64748b' }}>Срок: {it.deadlineDate}</div>
                              )}
                            </div>
                          ) : (
                            '-'
                          )}
                        </td>
                        <td>
                          <div>{it.note || '-'}</div>
                          {it.resolutionNote && (
                            <div style={{ fontSize: 11.5, color: '#15803d', fontWeight: 600, marginTop: 3 }}>
                              Отстранено: {it.resolutionNote}
                            </div>
                          )}
                          {(it.photoDataUrl || it.resolvedPhotoDataUrl) && (
                            <div style={{ display: 'flex', gap: 6, marginTop: 4 }}>
                              {it.photoDataUrl && (
                                // eslint-disable-next-line @next/next/no-img-element
                                <img
                                  src={it.photoDataUrl}
                                  alt="Снимка нарушение"
                                  style={{ height: 42, borderRadius: 4, border: '1px solid #fca5a5' }}
                                />
                              )}
                              {it.resolvedPhotoDataUrl && (
                                // eslint-disable-next-line @next/next/no-img-element
                                <img
                                  src={it.resolvedPhotoDataUrl}
                                  alt="Снимка отстранено"
                                  style={{ height: 42, borderRadius: 4, border: '1px solid #86efac' }}
                                />
                              )}
                            </div>
                          )}
                        </td>
                        <td>
                          {isViolation && (
                            it.prescriptionStatus === 'resolved' ? (
                              <span className="badge green">Отстранено</span>
                            ) : (
                              <button
                                type="button"
                                className="btn btn-sm btn-primary"
                                onClick={() =>
                                  runMutation(
                                    (eng, ctx) =>
                                      eng.updateInspectionPrescriptionStatus(ctx, {
                                        inspectionId: ins.id,
                                        itemIndex: idx,
                                        prescriptionStatus: 'resolved',
                                        resolutionNote: 'Проверено и отстранено от картон на ревизията.',
                                      }),
                                    'Предписанието е маркирано като отстранено.'
                                  )
                                }
                              >
                                Маркирай отстранено
                              </button>
                            )
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      );
      }
    }
  } else if (drawer.kind === 'profile') {
    const roleDef = ERP_ROLES[effectiveRole];
    title = 'Профил на потребителя и Матрица на правата';
    subtitle = `${actorCtx.actorName} (${actorCtx.actorEmail}) · Активна роля: ${roleDef.shortName}`;
    body = (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div className="panel" style={{ padding: 14 }}>
          <div style={{ fontWeight: 800, fontSize: 15, color: 'var(--erp-navy)' }}>{actorCtx.actorName}</div>
          <div style={{ fontSize: 12.5, color: 'var(--erp-muted)' }}>{actorCtx.actorEmail}</div>
          <div style={{ display: 'flex', gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
            <span className="badge blue">Реална роля: {ERP_ROLES[actorCtx.realRole].shortName}</span>
            <span className="badge green">Активна роля: {roleDef.shortName}</span>
          </div>
          <p style={{ marginTop: 10, fontSize: 12.5, color: 'var(--erp-text-2)' }}>{roleDef.summary}</p>
        </div>

        <div className="panel" style={{ padding: 14 }}>
          <div style={{ fontWeight: 700, marginBottom: 8 }}>Права по 12-те модула за {roleDef.shortName}:</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {Array.from({ length: 12 }, (_, idx) => {
              const modNum = (idx + 1) as keyof typeof ERP_MODULE_NAMES;
              const acc = getModuleAccess(effectiveRole, modNum);
              return (
                <div
                  key={modNum}
                  style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12 }}
                >
                  <span>
                    {String(modNum).padStart(2, '0')}. {ERP_MODULE_NAMES[modNum]}
                  </span>
                  <span className={`access-pill ${acc === '-' ? 'none' : acc}`}>
                    {ACCESS_LABELS[acc]}
                  </span>
                </div>
              );
            })}
          </div>
        </div>

        {actorCtx.realRole === 'okd' && state.settings.mode === 'demo' && (
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                setSimulatedRole('okd');
                close();
              }}
            >
              Върни към Админ (ОКД)
            </button>
          </div>
        )}
      </div>
    );
  } else if (drawer.kind === 'site') {
    const site = state.sites.find((s) => s.id === drawer.id);
    if (site) {
      const siteReqs = state.requests.filter((r) => r.siteId === site.id);
      const siteKss = state.kssLimits.filter((k) => k.siteId === site.id && !k.archived);
      const siteSchedule = state.scheduleStages.filter((s) => s.siteId === site.id);
      const siteWarehouses = state.warehouses.filter((w) => w.siteId === site.id);
      const siteInventory = state.inventory.filter(
        (b) => siteWarehouses.some((w) => w.id === b.warehouseId) && b.qty > 0
      );
      const siteDma = state.dmaAssets.filter((d) => d.siteId === site.id);
      const siteSubs = state.subcontractors.filter((sub) => sub.siteIds.includes(site.id));
      const siteActs = state.act19List.filter((a) => a.siteId === site.id);
      const budgetRemaining = Math.max(0, site.budgetEur - site.spentEur);
      const contacts = resolveSiteResponsibleContacts(state, site.id);
      const eKey = `site_${site.id}`;
      const editName = getMasterEditVal(eKey, 'name', site.name);
      const editCode = getMasterEditVal(eKey, 'code', site.code);
      const editLocation = getMasterEditVal(eKey, 'location', site.location);
      const editAddress = getMasterEditVal(eKey, 'address', site.address);
      const editClient = getMasterEditVal(eKey, 'client', site.client);
      const editBudgetEur = getMasterEditVal(eKey, 'budgetEur', site.budgetEur);
      const editStatus = getMasterEditVal(eKey, 'status', site.status);
      const editNotes = getMasterEditVal(eKey, 'notes', site.notes || '');
      const editPhotoUrl = getMasterEditVal(eKey, 'photoUrl', site.photoUrl || '');
      const editPhotoStoragePath = getMasterEditVal(eKey, 'photoStoragePath', site.photoStoragePath || '');
      const editTrUserId = getMasterEditVal(eKey, 'technicalManagerUserId', contacts.technicalManagerUser?.id || site.technicalManagerUserId || 'USR-08');
      const editSkUserId = getMasterEditVal(eKey, 'storekeeperUserId', contacts.storekeeperUser?.id || site.storekeeperUserId || 'USR-07');
      const editLimitMode = getMasterEditVal(eKey, 'limitMode', site.limitMode);
      const editPermit = getMasterEditVal(eKey, 'permitNumber', site.permitNumber || site.buildingPermitNo || '');
      const editArchitect = getMasterEditVal(eKey, 'chiefArchitect', site.chiefArchitect || '');
      const editUpi = getMasterEditVal(eKey, 'upiNumber', site.upiNumber || '');
      const editRzp = getMasterEditVal(eKey, 'rzpSqm', site.rzpSqm || 14500);
      const siteHistoryLogs = filterEntityAuditLogs(state.auditLogs, site.id, site.code);

      return (
        <div className="modal-backdrop" onClick={close}>
          <div className="modal-card erp-drawer-modal" onClick={(e) => e.stopPropagation()}>
            <div className="erp-drawer-head">
              <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 }}>
                <EntityThumbnail
                  photoUrl={site.photoUrl}
                  alt={site.name}
                  fallbackText={site.code.slice(0, 3)}
                  size={44}
                />
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <span style={{ fontSize: 17, fontWeight: 800, color: '#0f294a' }}>
                      {site.name} ({site.code})
                    </span>
                    <span className={`badge ${site.limitMode === 'hard' ? 'red' : 'amber'}`}>
                      {site.limitMode === 'hard' ? 'Твърд лимит' : 'Мек лимит'}
                    </span>
                    <span className="badge blue">Напредък {site.progressPct}%</span>
                  </div>
                  <div style={{ fontSize: 12, color: '#64748b' }}>
                    {site.location} · {site.address} · ТР: {contacts.technicalManagerName} ({contacts.technicalManagerPhone}) · Домакин: {contacts.storekeeperName} ({contacts.storekeeperPhone})
                  </div>
                </div>
              </div>
              <button type="button" className="btn btn-sm" onClick={close}>
                Затвори
              </button>
            </div>

            <div className="erp-drawer-tabs" role="tablist">
              <button
                type="button"
                className={`erp-drawer-tab ${siteTab === 'passport' ? 'active' : ''}`}
                onClick={() => setSiteTab('passport')}
              >
                Паспорт и Режим
              </button>
              <button
                type="button"
                className={`erp-drawer-tab ${siteTab === 'kss' ? 'active' : ''}`}
                onClick={() => setSiteTab('kss')}
              >
                КСС и Себестойност ({siteKss.length})
              </button>
              <button
                type="button"
                className={`erp-drawer-tab ${siteTab === 'assets' ? 'active' : ''}`}
                onClick={() => setSiteTab('assets')}
              >
                Наличности и ДМА ({siteInventory.length + siteDma.length})
              </button>
              <button
                type="button"
                className={`erp-drawer-tab ${siteTab === 'schedule' ? 'active' : ''}`}
                onClick={() => setSiteTab('schedule')}
              >
                Подизпълнители и График ({siteSubs.length})
              </button>
              <button
                type="button"
                className={`erp-drawer-tab ${siteTab === 'history' ? 'active' : ''}`}
                onClick={() => setSiteTab('history')}
              >
                История ({siteHistoryLogs.length})
              </button>
            </div>

            <div
              className="overlay-body"
              style={{
                overflowY: 'auto',
                padding: 18,
                background: '#f4f7fb',
                display: 'flex',
                flexDirection: 'column',
                gap: 14,
              }}
            >
              {siteTab === 'passport' && (
                <>
                  <div className="erp-drawer-kpi-strip">
                    <div className="erp-drawer-kpi">
                      <span>КСС Бюджет</span>
                      <strong>{safeEur(site.budgetEur)}</strong>
                    </div>
                    <div className="erp-drawer-kpi">
                      <span>Ангажирано (ПОР)</span>
                      <strong>{safeEur(site.committedEur)}</strong>
                    </div>
                    <div className="erp-drawer-kpi">
                      <span>Вложено до момента</span>
                      <strong>{safeEur(site.spentEur)}</strong>
                    </div>
                    <div className="erp-drawer-kpi">
                      <span>Остатък по бюджет</span>
                      <strong style={{ color: '#15803d' }}>{safeEur(budgetRemaining)}</strong>
                    </div>
                  </div>

                  {/* 3 Sectioned Master-Data Columns ("Библията на Артекс") */}
                  <div className="erp-drawer-3col">
                    <div className="erp-drawer-col">
                      <div className="erp-drawer-col-title">1. Паспорт и ЗУТ данни</div>
                      <div className="erp-drawer-kv">
                        <span>Код и Обект</span>
                        <strong>{site.code} · {site.name}</strong>
                      </div>
                      <div className="erp-drawer-kv">
                        <span>Възложител</span>
                        <strong>{site.client}</strong>
                      </div>
                      <div className="erp-drawer-kv">
                        <span>Разрешение за строеж</span>
                        <strong>{site.permitNumber || site.buildingPermitNo || 'РС № 142/2025'} ({site.buildingPermitDate || '2025'})</strong>
                      </div>
                      <div className="erp-drawer-kv">
                        <span>Категория / Етап</span>
                        <strong>{site.constructionCategory || 'II категория (ЗУТ)'} · {site.constructionStage || 'Строителство'}</strong>
                      </div>
                      <div className="erp-drawer-kv">
                        <span>Гл. архитект / Проектант</span>
                        <strong>{site.chiefArchitect || 'Студио Артекс Проект'}</strong>
                      </div>
                    </div>

                    <div className="erp-drawer-col">
                      <div className="erp-drawer-col-title">2. Локация, Габарити и КСС Режим</div>
                      <div className="erp-drawer-kv">
                        <span>Адрес на строежа</span>
                        <strong>{site.location} · {site.address}</strong>
                      </div>
                      <div className="erp-drawer-kv">
                        <span>УПИ / Идентификатор</span>
                        <strong>{site.upiNumber || 'УПИ I-1420'}</strong>
                      </div>
                      <div className="erp-drawer-kv">
                        <span>РЗП и Етажност</span>
                        <strong>{(site.rzpSqm || 14500).toLocaleString('bg-BG')} м² · {site.undergroundLevels ?? 2} подз. / {site.aboveGroundLevels ?? 12} надз.</strong>
                      </div>
                      <div className="erp-drawer-kv">
                        <span>GPS геозона</span>
                        <strong style={{ fontFamily: 'monospace' }}>{site.lat.toFixed(4)}, {site.lng.toFixed(4)} ({site.geofenceRadiusM || 250} м)</strong>
                      </div>
                      <div className="erp-drawer-kv">
                        <span>КСС Режим / Напредък</span>
                        <strong>
                          <span className={`badge ${site.limitMode === 'hard' ? 'red' : 'amber'}`}>
                            {site.limitMode === 'hard' ? 'ТВЪРД ЛИМИТ' : 'МЕК ЛИМИТ'}
                          </span>{' '}
                          · {site.progressPct}%
                        </strong>
                      </div>
                    </div>

                    <div className="erp-drawer-col fin">
                      <div className="erp-drawer-col-title">3. Отговорници на обекта (от „Персонал“)</div>
                      <div className="erp-drawer-kv">
                        <span>Технически ръководител</span>
                        <strong>
                          {contacts.technicalManagerUser ? (
                            <button
                              type="button"
                              className="erp-link-btn"
                              onClick={() => setDrawer({ kind: 'user', id: contacts.technicalManagerUser!.id })}
                            >
                              {contacts.technicalManagerName}
                            </button>
                          ) : (
                            contacts.technicalManagerName
                          )}
                        </strong>
                      </div>
                      <div className="erp-drawer-kv">
                        <span>Телефон на ТР</span>
                        <strong>
                          <a href={`tel:${contacts.technicalManagerPhone}`} style={{ color: '#0f4c81' }}>
                            {contacts.technicalManagerPhone}
                          </a>
                        </strong>
                      </div>
                      <div className="erp-drawer-kv">
                        <span>Домакин на рампа</span>
                        <strong>
                          {contacts.storekeeperUser ? (
                            <button
                              type="button"
                              className="erp-link-btn"
                              onClick={() => setDrawer({ kind: 'user', id: contacts.storekeeperUser!.id })}
                            >
                              {contacts.storekeeperName}
                            </button>
                          ) : (
                            contacts.storekeeperName
                          )}
                        </strong>
                      </div>
                      <div className="erp-drawer-kv">
                        <span>Телефон на Домакин</span>
                        <strong>
                          <a href={`tel:${contacts.storekeeperPhone}`} style={{ color: '#0f4c81' }}>
                            {contacts.storekeeperPhone}
                          </a>
                        </strong>
                      </div>
                      <div className="erp-drawer-kv">
                        <span>Приобектов склад</span>
                        <strong>
                          {siteWarehouses.length > 0 ? (
                            siteWarehouses.map((w) => (
                              <button
                                key={w.id}
                                type="button"
                                className="erp-link-btn"
                                onClick={() => setDrawer({ kind: 'warehouse', id: w.id })}
                              >
                                {w.name} ({w.code})
                              </button>
                            ))
                          ) : (
                            site.warehouseId
                          )}
                        </strong>
                      </div>
                    </div>
                  </div>

                  {!roleReadOnly && can('edit_site', 10) && (
                    <div className="panel" style={{ padding: 14, flexShrink: 0 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
                        <strong style={{ fontSize: 13.5, color: '#0f294a' }}>
                          Пълна редакция на строителен обект, паспорт и отговорници
                        </strong>
                        <span className="badge slate">Одитирана редакция</span>
                      </div>
                      <div className="grid-3" style={{ gap: 10 }}>
                        <label className="form-field">
                          <span className="form-label">Име на обекта и Код</span>
                          <div style={{ display: 'flex', gap: 6 }}>
                            <input className="input" value={editName} onChange={(e) => setMasterEditVal(eKey, 'name', e.target.value)} />
                            <input className="input" style={{ width: 95 }} value={editCode} onChange={(e) => setMasterEditVal(eKey, 'code', e.target.value)} />
                          </div>
                        </label>
                        <label className="form-field">
                          <span className="form-label">Локация / Град и Пълен адрес</span>
                          <div style={{ display: 'flex', gap: 6 }}>
                            <input className="input" style={{ width: 110 }} value={editLocation} onChange={(e) => setMasterEditVal(eKey, 'location', e.target.value)} />
                            <input className="input" value={editAddress} onChange={(e) => setMasterEditVal(eKey, 'address', e.target.value)} />
                          </div>
                        </label>
                        <label className="form-field">
                          <span className="form-label">Възложител и Общ бюджет КСС (€)</span>
                          <div style={{ display: 'flex', gap: 6 }}>
                            <input className="input" value={editClient} onChange={(e) => setMasterEditVal(eKey, 'client', e.target.value)} />
                            <input className="input" type="number" style={{ width: 120 }} value={editBudgetEur} onChange={(e) => setMasterEditVal(eKey, 'budgetEur', e.target.value)} />
                          </div>
                        </label>
                        <label className="form-field">
                          <span className="form-label">Технически ръководител (от Персонал)</span>
                          <ErpCombobox
                            className="select"
                            value={editTrUserId}
                            onChange={(e) => setMasterEditVal(eKey, 'technicalManagerUserId', e.target.value)}
                          >
                            {state.users
                              .filter((u) => !u.archived && (u.role === 'site_manager' || u.role === 'okd' || u.role === 'tpo'))
                              .map((u) => (
                                <option key={u.id} value={u.id}>
                                  {u.name} · {u.phone || '+359 888 000 000'}
                                </option>
                              ))}
                          </ErpCombobox>
                        </label>
                        <label className="form-field">
                          <span className="form-label">Домакин приобектов склад (от Персонал)</span>
                          <ErpCombobox
                            className="select"
                            value={editSkUserId}
                            onChange={(e) => setMasterEditVal(eKey, 'storekeeperUserId', e.target.value)}
                          >
                            {state.users
                              .filter((u) => !u.archived && (u.role === 'storekeeper' || u.role === 'cs'))
                              .map((u) => (
                                <option key={u.id} value={u.id}>
                                  {u.name} · {u.phone || '+359 888 000 000'}
                                </option>
                              ))}
                          </ErpCombobox>
                        </label>
                        <label className="form-field">
                          <span className="form-label">Статус и Режим на КСС лимит (само ОКД)</span>
                          <div style={{ display: 'flex', gap: 6 }}>
                            <ErpCombobox
                              className="select"
                              value={editStatus}
                              onChange={(e) => setMasterEditVal(eKey, 'status', e.target.value)}
                            >
                              <option value="ok">В норма (OK)</option>
                              <option value="warn">Под наблюдение</option>
                              <option value="risk">Критичен риск</option>
                            </ErpCombobox>
                            <ErpCombobox
                              className="select"
                              value={editLimitMode}
                              disabled={effectiveRole !== 'okd'}
                              onChange={(e) => setMasterEditVal(eKey, 'limitMode', e.target.value)}
                            >
                              <option value="hard">Твърд лимит</option>
                              <option value="soft">Мек режим</option>
                            </ErpCombobox>
                          </div>
                        </label>
                        <label className="form-field">
                          <span className="form-label">Разрешение за строеж №</span>
                          <input className="input" value={editPermit} onChange={(e) => setMasterEditVal(eKey, 'permitNumber', e.target.value)} />
                        </label>
                        <label className="form-field">
                          <span className="form-label">Главен архитект / Проектант</span>
                          <input className="input" value={editArchitect} onChange={(e) => setMasterEditVal(eKey, 'chiefArchitect', e.target.value)} />
                        </label>
                        <label className="form-field">
                          <span className="form-label">УПИ и РЗП (м²)</span>
                          <div style={{ display: 'flex', gap: 6 }}>
                            <input className="input" value={editUpi} onChange={(e) => setMasterEditVal(eKey, 'upiNumber', e.target.value)} />
                            <input className="input" type="number" style={{ width: 95 }} value={editRzp} onChange={(e) => setMasterEditVal(eKey, 'rzpSqm', e.target.value)} />
                          </div>
                        </label>
                        <label className="form-field" style={{ gridColumn: '1 / -1' }}>
                          <span className="form-label">Бележки по обекта</span>
                          <input className="input" value={editNotes} onChange={(e) => setMasterEditVal(eKey, 'notes', e.target.value)} />
                        </label>
                      </div>
                      <div style={{ marginTop: 10 }}>
                        <EntityPhotoUploader
                          uid={storageUid || actorCtx.actorId}
                          folder="sites"
                          recordId={site.id}
                          label="Снимка / Визуализация на строителния обект"
                          photoUrl={editPhotoUrl || undefined}
                          photoStoragePath={editPhotoStoragePath || undefined}
                          onChange={({ photoUrl, photoStoragePath }) => {
                            setMasterEditVal(eKey, 'photoUrl', photoUrl || '');
                            setMasterEditVal(eKey, 'photoStoragePath', photoStoragePath || '');
                          }}
                        />
                      </div>
                      <div style={{ marginTop: 10, display: 'flex', justifyContent: 'flex-end' }}>
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          onClick={() => {
                            const nextTr = state.users.find((u) => u.id === editTrUserId);
                            const nextSk = state.users.find((u) => u.id === editSkUserId);
                            void runMutation(
                              (eng, ctx) =>
                                eng.updateSiteConfig(ctx, {
                                  siteId: site.id,
                                  name: editName,
                                  code: editCode,
                                  location: editLocation,
                                  address: editAddress,
                                  client: editClient,
                                  budgetEur: Number(editBudgetEur || site.budgetEur),
                                  status: editStatus as 'ok' | 'warn' | 'risk',
                                  limitMode: effectiveRole === 'okd' ? (editLimitMode as 'hard' | 'soft') : undefined,
                                  technicalManagerUserId: nextTr?.id,
                                  technicalManager: nextTr?.name || site.technicalManager,
                                  technicalManagerPhone: nextTr?.phone,
                                  storekeeperUserId: nextSk?.id,
                                  storekeeperName: nextSk?.name,
                                  storekeeperPhone: nextSk?.phone,
                                  permitNumber: editPermit,
                                  chiefArchitect: editArchitect,
                                  upiNumber: editUpi,
                                  rzpSqm: Number(editRzp || site.rzpSqm || 14500),
                                  notes: editNotes,
                                  photoUrl: editPhotoUrl,
                                  photoStoragePath: editPhotoStoragePath,
                                }),
                              `Паспортът и отговорниците на обект ${editName} са обновени.`
                            );
                          }}
                        >
                          Запази паспорта на обекта
                        </button>
                      </div>
                    </div>
                  )}
                </>
              )}

          {siteTab === 'kss' && (
            <>
              <div className="erp-field-grid">
                <div className="erp-field-box">
                  <div className="erp-field-label">Одобрен КСС Бюджет</div>
                  <div className="erp-field-value"><strong>{fmtEur(site.budgetEur)}</strong></div>
                </div>
                <div className="erp-field-box">
                  <div className="erp-field-label">Ангажирани (Поръчки ПОР)</div>
                  <div className="erp-field-value">{fmtEur(site.committedEur)}</div>
                </div>
                <div className="erp-field-box">
                  <div className="erp-field-label">Вложени / Себестойност</div>
                  <div className="erp-field-value"><strong>{fmtEur(site.spentEur)}</strong></div>
                </div>
                <div className="erp-field-box">
                  <div className="erp-field-label">Свободен остатък по бюджет</div>
                  <div className="erp-field-value" style={{ color: '#15803d', fontWeight: 700 }}>
                    {fmtEur(budgetRemaining)}
                  </div>
                </div>
              </div>

              <div className="table-wrap">
                <table className="erp-table">
                  <thead>
                    <tr>
                      <th>КСС Код</th>
                      <th>Материал (клик за картон)</th>
                      <th>Вложено / Откл. лимит</th>
                      <th>Лимит</th>
                    </tr>
                  </thead>
                  <tbody>
                    {siteKss.map((k) => {
                      const mat = state.materials.find((m) => m.id === k.materialId);
                      const pct = Math.round((k.consumedQty / Math.max(1, k.unlockedQty)) * 100);
                      return (
                        <tr
                          key={k.id}
                          className="clickable-row"
                          onClick={() => setDrawer({ kind: 'material', id: k.materialId })}
                        >
                          <td><code>{k.kssCode}</code></td>
                          <td>
                            <span className="erp-link-btn" style={{ fontWeight: 700 }}>
                              {mat?.name || k.categoryName}
                            </span>
                          </td>
                          <td>
                            {k.consumedQty} / {k.unlockedQty} {fmtUnitBg(k.unit)} ({pct}%)
                          </td>
                          <td>
                            <span className={`badge ${k.limitMode === 'hard' ? 'red' : 'amber'}`}>
                              {k.limitMode === 'hard' ? 'ТВЪРД' : 'МЕК'}
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </>
          )}

          {siteTab === 'assets' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div className="panel" style={{ padding: 12 }}>
                <div style={{ fontWeight: 700, fontSize: 12.5, marginBottom: 8 }}>
                  Налични материали на обекта ({siteInventory.length})
                </div>
                <div className="table-wrap">
                  <table className="erp-table">
                    <thead>
                      <tr>
                        <th>Артикул</th>
                        <th>Наличност</th>
                        <th>Стойност (€)</th>
                      </tr>
                    </thead>
                    <tbody>
                      {siteInventory.length === 0 ? (
                        <tr>
                          <td colSpan={3} className="muted">Няма наличности в склада на обекта.</td>
                        </tr>
                      ) : (
                        siteInventory.map((b) => {
                          const mat = state.materials.find((m) => m.id === b.materialId);
                          return (
                            <tr
                              key={b.id}
                              className="clickable-row"
                              onClick={() => setDrawer({ kind: 'material', id: b.materialId })}
                            >
                              <td>
                                <span className="erp-link-btn" style={{ fontWeight: 700 }}>
                                  {mat?.name || b.materialId}
                                </span>
                              </td>
                              <td><strong>{b.qty} {fmtUnitBg(mat?.unit || b.unit)}</strong></td>
                              <td>{safeEur(Math.round(b.qty * (mat?.unitPriceEur || 0)))}</td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="panel" style={{ padding: 12 }}>
                <div style={{ fontWeight: 700, fontSize: 12.5, marginBottom: 8 }}>
                  Машини, инструменти и кофраж (ДМА) на обекта ({siteDma.length})
                </div>
                <div className="table-wrap">
                  <table className="erp-table">
                    <thead>
                      <tr>
                        <th>Инв. №</th>
                        <th>Наименование</th>
                        <th>МОЛ</th>
                        <th>Статус</th>
                      </tr>
                    </thead>
                    <tbody>
                      {siteDma.length === 0 ? (
                        <tr>
                          <td colSpan={4} className="muted">Няма зачислено ДМА на обекта.</td>
                        </tr>
                      ) : (
                        siteDma.map((asset) => (
                          <tr
                            key={asset.id}
                            className="clickable-row"
                            onClick={() => setDrawer({ kind: 'dma', id: asset.id })}
                          >
                            <td><code>{asset.inventoryNo}</code></td>
                            <td><strong>{asset.name}</strong></td>
                            <td>{asset.responsiblePerson}</td>
                            <td><span className="badge blue">{fmtStatusBg(asset.status)}</span></td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {siteTab === 'schedule' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div className="panel" style={{ padding: 12 }}>
                <div style={{ fontWeight: 700, fontSize: 12.5, marginBottom: 8 }}>
                  Подизпълнители & Актове Образец 19 ({siteSubs.length} фирми · {siteActs.length} акта)
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                  {siteSubs.map((sub) => (
                    <span key={sub.id} className="badge slate">
                      {sub.name} · {sub.specialty}
                    </span>
                  ))}
                  {siteActs.map((act) => (
                    <button
                      key={act.id}
                      type="button"
                      className="btn btn-sm"
                      onClick={() => setDrawer({ kind: 'act19', id: act.id })}
                    >
                      Акт 19 {act.code} ({fmtEur(act.netPayableEur)})
                    </button>
                  ))}
                </div>
              </div>

              <div className="table-wrap">
                <table className="erp-table">
                  <thead>
                    <tr>
                      <th>Код</th>
                      <th>Етап от линейния график</th>
                      <th>План / Прогноза край</th>
                      <th>Откл. (дни)</th>
                      <th>Откл. КСС %</th>
                      <th>Статус</th>
                    </tr>
                  </thead>
                  <tbody>
                    {siteSchedule.map((st) => (
                      <tr key={st.id}>
                        <td><code>{st.code}</code></td>
                        <td><strong>{st.name}</strong></td>
                        <td>{st.plannedEnd} → {st.forecastEnd}</td>
                        <td>{st.delayDays > 0 ? `+${st.delayDays} д.` : 'В срок'}</td>
                        <td>{st.unlockPct}%</td>
                        <td><span className={`badge ${st.status === 'risk' ? 'red' : st.status === 'watch' ? 'amber' : 'green'}`}>{fmtStatusBg(st.status)}</span></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {siteTab === 'history' && (
            <EntityHistoryTab
              entityId={site.id}
              entityCode={site.code}
              auditLogs={state.auditLogs}
              onSelectAuditLog={(aId) => setDrawer({ kind: 'audit', id: aId })}
            />
          )}
            </div>

            <div className="erp-drawer-footer">
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                {can('archive_record', 10) && (
                  <button
                    type="button"
                    className="btn btn-danger-outline btn-sm"
                    onClick={() =>
                      runMutation(
                        (eng, ctx) =>
                          eng.archiveEntity(ctx, {
                            collection: 'erp_sites',
                            id: site.id,
                            label: site.name,
                            archived: !site.archived,
                          }),
                        site.archived ? 'Обектът е възстановен.' : 'Обектът е архивиран.'
                      ).then(close)
                    }
                  >
                    {site.archived ? 'Възстанови обекта' : 'Архивирай обекта'}
                  </button>
                )}
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => {
                    setSelectedSiteId(site.id);
                    close();
                  }}
                >
                  Филтрирай по обект {site.name}
                </button>
                <button type="button" className="btn btn-sm" onClick={close}>
                  Затвори
                </button>
              </div>
            </div>
          </div>
        </div>
      );
    }
  } else if (drawer.kind === 'spec') {
    const spec = ERP_SPEC_ITEMS.find((s) => s.code === drawer.code);
    const prog = state.specProgress[drawer.code];
    if (spec) {
      title = `Картон на Изискване по ТЗ · Точка ${spec.code} (${spec.title})`;
      subtitle = `Модул ${String(spec.module).padStart(2, '0')}: ${ERP_MODULE_NAMES[spec.module]} · Приоритет: ${PRIORITY_LABELS[spec.priority]}`;
      body = (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div className="erp-field-grid">
            <div className="erp-field-box">
              <div className="erp-field-label">Модул</div>
              <div className="erp-field-value">{ERP_MODULE_NAMES[spec.module]}</div>
            </div>
            <div className="erp-field-box">
              <div className="erp-field-label">Отговорни роли</div>
              <div className="erp-field-value">{spec.rolesText}</div>
            </div>
            <div className="erp-field-box">
              <div className="erp-field-label">Приоритет / Етап</div>
              <div className="erp-field-value">{PRIORITY_LABELS[spec.priority]} / {STAGE_LABELS[spec.stage]}</div>
            </div>
            <div className="erp-field-box">
              <div className="erp-field-label">Статус на внедряване</div>
              <div className="erp-field-value"><span className="badge green">{IMPL_STATUS_LABELS[prog?.status || 'done']}</span></div>
            </div>
          </div>
          {prog?.notes && (
            <div className="panel" style={{ padding: 14 }}>
              <div style={{ fontWeight: 700, marginBottom: 4 }}>Бележка по реализацията:</div>
              <div style={{ color: 'var(--erp-text-2)' }}>{prog.notes}</div>
            </div>
          )}
        </div>
      );
    }
  } else if (drawer.kind === 'audit') {
    const a = state.auditLogs.find((x) => x.id === drawer.id);
    if (a) {
      title = `Картон на одитен запис · ${fmtAuditActionBg(a.action)}`;
      subtitle = `${new Date(a.timestamp).toLocaleString('bg-BG')} · Изпълнител: ${a.actorName} (${ERP_ROLES[a.effectiveRole]?.shortName || fmtStatusBg(a.effectiveRole)})`;
      body = (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div className="erp-field-grid">
            <div className="erp-field-box">
              <div className="erp-field-label">Дата и точен час</div>
              <div className="erp-field-value">{new Date(a.timestamp).toLocaleString('bg-BG')}</div>
            </div>
            <div className="erp-field-box">
              <div className="erp-field-label">Потребител & Роля</div>
              <div className="erp-field-value">{a.actorName} ({ERP_ROLES[a.effectiveRole]?.name || fmtStatusBg(a.effectiveRole)})</div>
            </div>
            <div className="erp-field-box">
              <div className="erp-field-label">Засегнат обект / Документ</div>
              <div className="erp-field-value">{a.entityLabel} (<code>{a.entityId}</code>)</div>
            </div>
            <div className="erp-field-box">
              <div className="erp-field-label">Модул</div>
              <div className="erp-field-value">Модул {String(a.module).padStart(2, '0')} · {ERP_MODULE_NAMES[a.module]}</div>
            </div>
          </div>
          <div className="grid-2">
            <div className="panel" style={{ padding: 14 }}>
              <div style={{ fontSize: 11.5, color: 'var(--erp-muted)', fontWeight: 700 }}>СЪСТОЯНИЕ ПРЕДИ ОПЕРАЦИЯТА:</div>
              <div style={{ marginTop: 6, fontFamily: 'monospace', fontSize: 12.5 }}>{fmtAuditSummaryBg(a.beforeSummary)}</div>
            </div>
            <div className="panel" style={{ padding: 14 }}>
              <div style={{ fontSize: 11.5, color: 'var(--erp-muted)', fontWeight: 700 }}>СЪСТОЯНИЕ СЛЕД ОПЕРАЦИЯТА:</div>
              <div style={{ marginTop: 6, fontFamily: 'monospace', fontSize: 12.5, color: 'var(--erp-navy)', fontWeight: 700 }}>{fmtAuditSummaryBg(a.afterSummary)}</div>
            </div>
          </div>
        </div>
      );
    }
  } else if (drawer.kind === 'warehouse') {
    const wh = state.warehouses.find((w) => w.id === drawer.id);
    if (!wh) return null;
    const whSite = wh.siteId ? state.sites.find((s) => s.id === wh.siteId) : undefined;
    const balances = state.inventory
      .filter((b) => b.warehouseId === wh.id && b.qty > 0)
      .sort((a, b) => b.qty - a.qty);
    const totalWhVal = balances.reduce((sum, b) => {
      const m = state.materials.find((x) => x.id === b.materialId);
      return sum + b.qty * (m?.unitPriceEur || 0);
    }, 0);
    const whHistoryLogs = filterEntityAuditLogs(state.auditLogs, wh.id, wh.code);
    const eKey = `wh_${wh.id}`;
    const editName = getMasterEditVal(eKey, 'name', wh.name);
    const editCode = getMasterEditVal(eKey, 'code', wh.code);
    const editLocation = getMasterEditVal(eKey, 'location', wh.location);
    const editManager = getMasterEditVal(eKey, 'managerName', wh.managerName);
    const editType = getMasterEditVal(eKey, 'type', wh.type);
    const editSiteId = getMasterEditVal(eKey, 'siteId', wh.siteId || '');
    const editPhotoUrl = getMasterEditVal(eKey, 'photoUrl', wh.photoUrl || '');
    const editPhotoStoragePath = getMasterEditVal(eKey, 'photoStoragePath', wh.photoStoragePath || '');

    return (
      <div className="erp-master-card-backdrop" onClick={close}>
        <div
          className="erp-master-card"
          style={{ maxWidth: 860 }}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="erp-master-card-header">
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <EntityThumbnail photoUrl={wh.photoUrl} alt={wh.name} fallbackText={wh.code} size={42} />
              <div>
                <div className="erp-master-card-eyebrow">Склад / Локация</div>
                <div className="erp-master-card-title">
                  {wh.name} <span className="badge badge-info">{wh.code}</span>
                </div>
                <div className="erp-master-card-sub">
                  Тип: {wh.type === 'central' ? 'Централен склад' : wh.type === 'buffer' ? 'Свободен буфер' : 'Обектов склад'} ·{' '}
                  Локация: {wh.location} · Отговорник: {wh.managerName}
                </div>
              </div>
            </div>
            <button type="button" className="btn btn-sm" onClick={close}>
              Затвори ✕
            </button>
          </div>

          <div className="erp-drawer-tabs" role="tablist">
            <button
              type="button"
              className={`erp-drawer-tab ${whCardTab === 'overview' ? 'active' : ''}`}
              onClick={() => setWhCardTab('overview')}
            >
              Наличности ({balances.length})
            </button>
            {!roleReadOnly && (
              <button
                type="button"
                className={`erp-drawer-tab ${whCardTab === 'edit' ? 'active' : ''}`}
                onClick={() => setWhCardTab('edit')}
              >
                Редакция на склад
              </button>
            )}
            <button
              type="button"
              className={`erp-drawer-tab ${whCardTab === 'history' ? 'active' : ''}`}
              onClick={() => setWhCardTab('history')}
            >
              История ({whHistoryLogs.length})
            </button>
          </div>

          <div className="erp-master-card-body">
            {whCardTab === 'history' ? (
              <EntityHistoryTab
                entityId={wh.id}
                entityCode={wh.code}
                auditLogs={state.auditLogs}
                onSelectAuditLog={(aId) => setDrawer({ kind: 'audit', id: aId })}
              />
            ) : whCardTab === 'edit' ? (
              <div className="panel" style={{ padding: 14 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
                  <strong style={{ fontSize: 13.5, color: '#0f294a' }}>
                    Пълна редакция на склад / локация
                  </strong>
                  <span className="badge slate">Одитирана редакция</span>
                </div>
                <div className="grid-3" style={{ gap: 10 }}>
                  <label className="form-field">
                    <span className="form-label">Наименование на склад</span>
                    <input className="input" value={editName} onChange={(e) => setMasterEditVal(eKey, 'name', e.target.value)} />
                  </label>
                  <label className="form-field">
                    <span className="form-label">Код на склад</span>
                    <input className="input" value={editCode} onChange={(e) => setMasterEditVal(eKey, 'code', e.target.value)} />
                  </label>
                  <label className="form-field">
                    <span className="form-label">Локация / Адрес</span>
                    <input className="input" value={editLocation} onChange={(e) => setMasterEditVal(eKey, 'location', e.target.value)} />
                  </label>
                  <label className="form-field">
                    <span className="form-label">Отговорник (МОЛ / Домакин)</span>
                    <input className="input" value={editManager} onChange={(e) => setMasterEditVal(eKey, 'managerName', e.target.value)} />
                  </label>
                  <label className="form-field">
                    <span className="form-label">Тип склад</span>
                    <ErpCombobox
                      className="select"
                      value={editType}
                      onChange={(e) => setMasterEditVal(eKey, 'type', e.target.value)}
                    >
                      <option value="central">Централен склад</option>
                      <option value="buffer">Свободен буфер</option>
                      <option value="site">Обектов склад</option>
                    </ErpCombobox>
                  </label>
                  <label className="form-field">
                    <span className="form-label">Свързан строителен обект</span>
                    <ErpCombobox
                      className="select"
                      value={editSiteId}
                      onChange={(e) => setMasterEditVal(eKey, 'siteId', e.target.value)}
                    >
                      <option value="">Без конкретен обект (ЦС)</option>
                      {state.sites.filter((s) => !s.archived).map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.code} · {s.name}
                        </option>
                      ))}
                    </ErpCombobox>
                  </label>
                </div>
                <div style={{ marginTop: 10 }}>
                  <EntityPhotoUploader
                    uid={storageUid || actorCtx.actorId}
                    folder="warehouses"
                    recordId={wh.id}
                    label="Снимка на складовата база"
                    photoUrl={editPhotoUrl || undefined}
                    photoStoragePath={editPhotoStoragePath || undefined}
                    onChange={({ photoUrl, photoStoragePath }) => {
                      setMasterEditVal(eKey, 'photoUrl', photoUrl || '');
                      setMasterEditVal(eKey, 'photoStoragePath', photoStoragePath || '');
                    }}
                  />
                </div>
                <div style={{ marginTop: 12, display: 'flex', justifyContent: 'flex-end' }}>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() =>
                      runMutation(
                        (eng, ctx) =>
                          eng.updateWarehouse(ctx, {
                            warehouseId: wh.id,
                            name: editName,
                            code: editCode,
                            location: editLocation,
                            managerName: editManager,
                            type: editType as 'central' | 'buffer' | 'site',
                            siteId: editSiteId || undefined,
                            photoUrl: editPhotoUrl,
                            photoStoragePath: editPhotoStoragePath,
                          }),
                        `Данните на склад ${editName} са обновени успешно.`
                      )
                    }
                  >
                    Запази промените по склада
                  </button>
                </div>
              </div>
            ) : (
              <>
            <div className="erp-master-kpis" style={{ gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' }}>
              <div className="erp-master-kpi">
                <span>Налични позиции</span>
                <strong>{balances.length}</strong>
              </div>
              <div className="erp-master-kpi">
                <span>Оценка на наличността</span>
                <strong>{safeEur(Math.round(totalWhVal))}</strong>
              </div>
              <div className="erp-master-kpi">
                <span>Обект</span>
                <strong>
                  {whSite ? (
                    <button
                      type="button"
                      className="erp-link-btn"
                      onClick={() => setDrawer({ kind: 'site', id: whSite.id })}
                    >
                      {whSite.name} ({whSite.code})
                    </button>
                  ) : (
                    'Централна логистика'
                  )}
                </strong>
              </div>
            </div>
            <div className="erp-master-section" style={{ marginTop: 14 }}>
              <div className="erp-master-section-title">Наличности в склада (кликнете за картон на стока)</div>
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Артикул</th>
                      <th>Наличност</th>
                      <th>Стойност (€)</th>
                      <th>Последно движение</th>
                    </tr>
                  </thead>
                  <tbody>
                    {balances.length === 0 ? (
                      <tr>
                        <td colSpan={4} className="muted">
                          Няма налични количества в този склад.
                        </td>
                      </tr>
                    ) : (
                      balances.map((b) => {
                        const mat = state.materials.find((m) => m.id === b.materialId);
                        return (
                          <tr key={b.id}>
                            <td>
                              <button
                                type="button"
                                className="erp-link-btn"
                                onClick={() => setDrawer({ kind: 'material', id: b.materialId })}
                              >
                                <div className="erp-item-name">{mat?.name || b.materialId}</div>
                                <div className="erp-item-code">{mat?.code || b.materialId}</div>
                              </button>
                            </td>
                            <td>
                              <strong>
                                {b.qty} {fmtUnitBg(mat?.unit || b.unit)}
                              </strong>
                            </td>
                            <td>{safeEur(Math.round(b.qty * (mat?.unitPriceEur || 0)))}</td>
                            <td className="muted">{b.lastMovementAt.slice(0, 10)}</td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>
              </>
            )}
          </div>
        </div>
      </div>
    );
  }

  const fallbackEntityId = 'id' in drawer ? drawer.id : undefined;
  const fallbackHistoryLogs = fallbackEntityId
    ? filterEntityAuditLogs(state.auditLogs, fallbackEntityId)
    : [];

  return (
    <div className="erp-master-card-backdrop" onClick={close}>
      <div className="erp-master-card" style={{ width: 'min(920px, 95vw)' }} onClick={(e) => e.stopPropagation()}>
        <div className="erp-master-head">
          <div>
            <div className="erp-master-title">{title}</div>
            <div className="erp-master-subtitle">{subtitle}</div>
          </div>
          <button type="button" className="btn btn-sm" onClick={close}>
            Затвори (Esc)
          </button>
        </div>
        {fallbackEntityId && drawer.kind !== 'audit' && (
          <div className="erp-drawer-tabs" role="tablist">
            <button
              type="button"
              className={`erp-drawer-tab ${masterCardTab === 'overview' ? 'active' : ''}`}
              onClick={() => setMasterCardTab('overview')}
            >
              Преглед и редакция
            </button>
            <button
              type="button"
              className={`erp-drawer-tab ${masterCardTab === 'history' ? 'active' : ''}`}
              onClick={() => setMasterCardTab('history')}
            >
              История ({fallbackHistoryLogs.length})
            </button>
          </div>
        )}
        <div className="erp-master-body">
          {fallbackEntityId && drawer.kind !== 'audit' && masterCardTab === 'history' ? (
            <EntityHistoryTab
              entityId={fallbackEntityId}
              auditLogs={state.auditLogs}
              onSelectAuditLog={(aId) => setDrawer({ kind: 'audit', id: aId })}
            />
          ) : (
            body
          )}
        </div>
      </div>
    </div>
  );
}
