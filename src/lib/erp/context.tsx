'use client';

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { db } from '@/lib/firebase';
import { track } from '@/lib/store';
import {
  getRootModuleNumber,
  MENU_BY_ROLE,
  refsToItems,
  SHORT_LABELS,
} from './catalog';
import {
  normalizeTargetTab,
  resolveRouteForRole,
  type ErpValidSubTabId,
  type ErpValidTargetTab,
} from './routing';
import { computeSiteAnalytics, ErpEngine } from './engine';
import { resolveErpSessionBootstrap } from './authGuard';
import {
  type AuthenticatedRole,
  canPerformAction,
  canSeePrices,
  canViewModule,
  getLockedSiteIdForRole,
  isReadOnlyRole,
  resolveAuthenticatedRole,
  resolveEffectiveRole,
} from './rbac';
import { FirestoreErpRepository, loadPilotAccessUser } from './repository';
import { buildDemoSeedState, createEmptyErpStateSnapshot } from './seed';
import {
  type ActionKind,
  type ActorContext,
  ErpError,
  type ErpStateSnapshot,
  type ErpUser,
  type MenuRootItem,
  type MenuSubItem,
  type ModuleNumber,
  type RoleId,
  type SpecItem,
  type ViewMode,
} from './types';

export type ErpWorkTab = 'work' | 'scope';
export type ErpDevTab = 'requirements' | 'access';

export type ErpDrawerPayload =
  | { kind: 'site'; id: string }
  | { kind: 'dma'; id: string }
  | { kind: 'request'; id: string }
  | { kind: 'order'; id: string }
  | { kind: 'delivery'; id: string }
  | { kind: 'invoice'; id: string }
  | { kind: 'material'; id: string }
  | { kind: 'subcontractor'; id: string }
  | { kind: 'contract'; id: string }
  | { kind: 'act19'; id: string }
  | { kind: 'claim'; id: string }
  | { kind: 'concrete'; id: string }
  | { kind: 'rebar'; id: string }
  | { kind: 'gps'; id: string }
  | { kind: 'camera'; id: string }
  | { kind: 'movement'; id: string }
  | { kind: 'kss'; id: string }
  | { kind: 'supplier'; id: string }
  | { kind: 'offer'; id: string }
  | { kind: 'vip'; id: string }
  | { kind: 'schedule'; id: string }
  | { kind: 'drawing'; id: string }
  | { kind: 'user'; id: string }
  | { kind: 'brigade'; id: string }
  | { kind: 'inspection'; id: string }
  | { kind: 'notification'; id: string }
  | { kind: 'warehouse'; id: string }
  | {
      kind: 'approval';
      approvalKind: 'storno' | 'invoice' | 'claim' | 'act19' | 'vip';
      id: string;
    }
  | { kind: 'spec'; code: string }
  | { kind: 'audit'; id: string }
  | { kind: 'notifications' }
  | { kind: 'profile' };

export interface ErpToastState {
  id: number;
  message: string;
  tone: 'ok' | 'err' | 'warn';
}

export interface ErpRequestPrefill {
  siteId: string;
  levelCode?: string;
  stageId?: string;
  neededDate?: string;
  note?: string;
}

export type ErpEditableDocumentKind = 'request' | 'order' | 'delivery' | 'invoice' | 'claim';

export interface ErpEditingDocumentState {
  kind: ErpEditableDocumentKind;
  id: string;
}

export interface ErpContextValue {
  uid: string;
  /** UID, под чието дърво се качват файловете в Storage (собственикът за пилотните служители) */
  storageUid: string;
  userEmail: string;
  userName: string;
  loading: boolean;
  busy: boolean;
  loadError: string | null;
  state: ErpStateSnapshot;
  engine: ErpEngine;
  actorCtx: ActorContext;
  realRole: AuthenticatedRole;
  simulatedRole: RoleId;
  effectiveRole: RoleId;
  effectiveUser: ErpUser | null;
  lockedSiteId: string | null;
  canSeePrices: boolean;
  readOnly: boolean;
  viewMode: ViewMode;
  devTab: ErpDevTab;
  workTab: ErpWorkTab;
  collapsedSidebar: boolean;
  mobileMenuOpen: boolean;
  selectedSiteId: string; // 'all' or specific siteId
  activeMenuIdx: number;
  activeChildIdx: number;
  activeTargetTab: ErpValidSubTabId;
  currentRootMenu: MenuRootItem;
  currentChildMenu: MenuSubItem | null;
  activeSubFilter: string;
  currentModuleNumber: ModuleNumber;
  currentSpecRefs: SpecItem[];
  setActiveSubFilter: (filter: string) => void;
  drawer: ErpDrawerPayload | null;
  searchOpen: boolean;
  gpsSelectedId: string;
  gpsShowStops: boolean;
  gpsZoom: number;
  gpsPlaying: boolean;
  toast: ErpToastState | null;
  onExitErp: () => void;
  setViewMode: (mode: ViewMode) => void;
  setDevTab: (tab: ErpDevTab) => void;
  setWorkTab: (tab: ErpWorkTab) => void;
  setCollapsedSidebar: (collapsed: boolean) => void;
  setMobileMenuOpen: (open: boolean) => void;
  setSelectedSiteId: (siteId: string) => void;
  setSimulatedRole: (role: RoleId) => void;
  navigateMenu: (menuIdx: number, childIdx?: number, explicitTargetTab?: ErpValidSubTabId) => void;
  navigateByTarget: (targetTab: ErpValidTargetTab) => void;
  setDrawer: (payload: ErpDrawerPayload | null) => void;
  setSearchOpen: (open: boolean) => void;
  setGpsSelectedId: (id: string) => void;
  setGpsShowStops: (show: boolean) => void;
  setGpsZoom: (zoom: number) => void;
  setGpsPlaying: (playing: boolean) => void;
  pendingRequestPrefill: ErpRequestPrefill | null;
  openPrefilledRequestWorkspace: (prefill: ErpRequestPrefill) => void;
  clearPendingRequestPrefill: () => void;
  editingDocument: ErpEditingDocumentState | null;
  openDocumentEditor: (kind: ErpEditableDocumentKind, id: string) => void;
  closeDocumentEditor: () => void;
  machineAuditFocusMode: boolean;
  setMachineAuditFocusMode: (active: boolean) => void;
  pendingMachineAuditNav: {
    siteId: string;
    inspectionId: string;
    filter?: 'unchecked' | 'all' | 'diff';
  } | null;
  openMachineAuditSession: (opts: {
    siteId: string;
    inspectionId: string;
    filter?: 'unchecked' | 'all' | 'diff';
  }) => void;
  clearPendingMachineAuditNav: () => void;
  showToast: (message: string, tone?: 'ok' | 'err' | 'warn') => void;
  dismissToast: () => void;
  can: (action: ActionKind, module?: ModuleNumber) => boolean;
  canSeeModule: (module: ModuleNumber) => boolean;
  runMutation: <T>(
    fn: (engine: ErpEngine, ctx: ActorContext) => Promise<T>,
    successMessage?: string,
    idempotencyKey?: string
  ) => Promise<T | null>;
  shortLabel: (full: string) => string;
  siteAnalytics: ReturnType<typeof computeSiteAnalytics> | null;
  unreadNotificationsCount: number;
}

const ErpContext = createContext<ErpContextValue | null>(null);

const FALLBACK_SNAPSHOT = buildDemoSeedState(1);
const EMPTY_SNAPSHOT = createEmptyErpStateSnapshot();

export function ErpProvider({
  uid,
  userEmail,
  userName,
  onExitErp,
  initialViewMode = 'work',
  children,
}: {
  uid: string;
  userEmail: string;
  userName: string;
  onExitErp: () => void;
  initialViewMode?: ViewMode;
  children: React.ReactNode;
}) {
  const isOwnerEmail = resolveAuthenticatedRole(userEmail) === 'okd';
  /** UID на собственика, под чието дърво users/{ownerUid}/erp_* работят пилотните служители */
  const pilotOwnerUid = process.env.NEXT_PUBLIC_ERP_OWNER_UID || '';
  const [pilotUsers, setPilotUsers] = useState<ErpUser[] | undefined>(undefined);
  useEffect(() => {
    if (isOwnerEmail || !pilotOwnerUid || !userEmail) return;
    let cancelled = false;
    loadPilotAccessUser(db, pilotOwnerUid, userEmail)
      .then((u) => {
        if (!cancelled) setPilotUsers(u ? [u] : []);
      })
      .catch(() => {
        if (!cancelled) setPilotUsers([]);
      });
    return () => {
      cancelled = true;
    };
  }, [isOwnerEmail, pilotOwnerUid, userEmail]);

  const sessionBootstrap = useMemo(
    () => resolveErpSessionBootstrap(userEmail, FALLBACK_SNAPSHOT, pilotUsers),
    [userEmail, pilotUsers]
  );
  const realRole: AuthenticatedRole = sessionBootstrap.realRole;

  const dataUid = isOwnerEmail || !pilotOwnerUid ? uid : pilotOwnerUid;
  /** Проверката на пилотния достъп още не е приключила → показваме зареждане, не „Нямате достъп“ */
  const pilotAccessPending =
    !isOwnerEmail && Boolean(pilotOwnerUid) && Boolean(userEmail) && pilotUsers === undefined;
  const repo = useMemo(
    () => new FirestoreErpRepository(db, dataUid, track, { mirrorSites: isOwnerEmail }),
    [dataUid, isOwnerEmail]
  );
  const engine = useMemo(() => new ErpEngine(repo), [repo]);

  const [state, setState] = useState<ErpStateSnapshot>(() => sessionBootstrap.initialState);
  const [loading, setLoading] = useState(() => sessionBootstrap.allowDataSync);
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [viewMode, setViewModeState] = useState<ViewMode>(initialViewMode);

  useEffect(() => {
    setViewModeState(initialViewMode);
  }, [initialViewMode]);
  const [devTab, setDevTab] = useState<ErpDevTab>('requirements');
  const [workTab, setWorkTab] = useState<ErpWorkTab>('work');
  const [collapsedSidebar, setCollapsedSidebar] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [selectedSiteId, setSelectedSiteId] = useState<string>('all');
  const [simulatedRole, setSimulatedRoleState] = useState<RoleId>('okd');

  const [activeMenuIdx, setActiveMenuIdx] = useState<number>(0);
  const [activeChildIdx, setActiveChildIdx] = useState<number>(0);
  const [activeTargetTab, setActiveTargetTab] = useState<ErpValidSubTabId>('home');
  const [activeSubFilterState, setActiveSubFilterState] = useState<string>('');

  const [drawer, setDrawer] = useState<ErpDrawerPayload | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [pendingRequestPrefill, setPendingRequestPrefill] =
    useState<ErpRequestPrefill | null>(null);
  const [editingDocument, setEditingDocument] =
    useState<ErpEditingDocumentState | null>(null);

  const openDocumentEditor = useCallback(
    (kind: ErpEditableDocumentKind, id: string) => {
      setDrawer(null);
      setEditingDocument({ kind, id });
    },
    []
  );

  const closeDocumentEditor = useCallback(() => {
    setEditingDocument(null);
  }, []);

  const [machineAuditFocusMode, setMachineAuditFocusMode] = useState<boolean>(false);
  const [pendingMachineAuditNav, setPendingMachineAuditNav] = useState<{
    siteId: string;
    inspectionId: string;
    filter?: 'unchecked' | 'all' | 'diff';
  } | null>(null);

  const openMachineAuditSession = useCallback(
    (opts: { siteId: string; inspectionId: string; filter?: 'unchecked' | 'all' | 'diff' }) => {
      setPendingMachineAuditNav(opts);
      setDrawer(null);
      setWorkTab('work');
      navigateByTarget('adm_inspections');
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  const clearPendingMachineAuditNav = useCallback(() => {
    setPendingMachineAuditNav(null);
  }, []);

  const [gpsSelectedId, setGpsSelectedId] = useState<string>('CB 4821 KP');
  const [gpsShowStops, setGpsShowStops] = useState<boolean>(true);
  const [gpsZoom, setGpsZoom] = useState<number>(1);
  const [gpsPlaying, setGpsPlaying] = useState<boolean>(false);

  const [toast, setToast] = useState<ErpToastState | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showToast = useCallback(
    (message: string, tone: 'ok' | 'err' | 'warn' = 'ok') => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
      setToast({ id: Date.now(), message, tone });
      toastTimerRef.current = setTimeout(() => {
        setToast(null);
      }, 4600);
    },
    []
  );

  const dismissToast = useCallback(() => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    setToast(null);
  }, []);

  // Load initial Firestore state + realtime subscriptions (only for authenticated owner)
  useEffect(() => {
    let active = true;
    let unsub: (() => void) | null = null;

    if (realRole === 'none') {
      setState(EMPTY_SNAPSHOT);
      setLoadError(null);
      setLoading(false);
      return () => {
        active = false;
      };
    }

    async function init() {
      try {
        setLoading(true);
        const snap = await repo.seedInitial(false);
        if (!active) return;
        setState(snap);
        setLoadError(null);
        setLoading(false);

        unsub = repo.subscribe((nextSnap) => {
          if (!active) return;
          setState(nextSnap);
        });
      } catch (err) {
        if (!active) return;
        const msg = err instanceof Error ? err.message : 'Грешка при зареждане на ERP данните.';
        setLoadError(msg);
        setLoading(false);
      }
    }

    void init();
    return () => {
      active = false;
      if (unsub) unsub();
    };
  }, [repo, realRole]);

  // Global Cmd+K / Ctrl+K shortcut + Escape closes overlays
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen((prev) => !prev);
      } else if (e.key === 'Escape') {
        setSearchOpen(false);
        setDrawer(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const actorCtx: ActorContext = useMemo(
    () => ({
      actorId: uid,
      actorName: realRole === 'none' ? userName || 'Няма достъп' : userName || 'Евгени Георгиев',
      actorEmail: userEmail,
      realRole: realRole === 'none' ? ('none' as unknown as RoleId) : realRole,
      simulatedRole: realRole === 'none' ? ('none' as unknown as RoleId) : simulatedRole,
      systemMode: state.settings.mode,
    }),
    [uid, userName, userEmail, realRole, simulatedRole, state.settings.mode]
  );

  const effectiveRole = useMemo(() => resolveEffectiveRole(actorCtx), [actorCtx]);
  const readOnly = useMemo(() => isReadOnlyRole(effectiveRole), [effectiveRole]);
  const showPrices = useMemo(() => canSeePrices(effectiveRole), [effectiveRole]);
  const effectiveUser = useMemo(() => {
    const emailNorm = (userEmail || '').trim().toLowerCase();
    const matched = state.users.find(
      (u) => (u.email || '').trim().toLowerCase() === emailNorm && u.role === effectiveRole
    );
    return (
      matched ||
      state.users.find((u) => u.role === effectiveRole && u.active) ||
      state.users.find((u) => u.role === effectiveRole) ||
      null
    );
  }, [state.users, userEmail, effectiveRole]);
  const lockedSiteId = useMemo(
    () => getLockedSiteIdForRole(effectiveRole, state.users, effectiveUser?.email || userEmail),
    [effectiveRole, state.users, effectiveUser, userEmail]
  );
  const scopedSelectedSiteId = lockedSiteId || selectedSiteId;
  const guardedSetSelectedSiteId = useCallback(
    (nextSiteId: string) => {
      if (lockedSiteId && nextSiteId !== lockedSiteId) {
        showToast('Вашата роля е ограничена единствено до зачисления ѝ обект.', 'warn');
        return;
      }
      setSelectedSiteId(nextSiteId);
    },
    [lockedSiteId, showToast]
  );

  // Enforce non-admin lock on Developer Spec Mode using realRole so ОКД can still inspect ТЗ & Matrix while simulating roles
  const setViewMode = useCallback(
    (mode: ViewMode) => {
      if (mode === 'developer' && realRole !== 'okd') {
        showToast(
          'Режимът „Задание за разработчика“ е достъпен само за роля Ръководител ОКД (Админ).',
          'warn'
        );
        return;
      }
      setViewModeState(mode);
    },
    [realRole, showToast]
  );

  const setSimulatedRole = useCallback(
    (role: RoleId) => {
      if (realRole !== 'okd') {
        showToast('Само администратор (ОКД) може да симулира други роли.', 'err');
        return;
      }
      setSimulatedRoleState(role);
      // Reset to home work dashboard for the newly selected role so menus & active screen sync cleanly
      setViewModeState('work');
      setActiveMenuIdx(0);
      setActiveChildIdx(0);
      setActiveTargetTab('home');
      setActiveSubFilterState('');
      setWorkTab('work');
      if (state.settings.mode !== 'live') {
        showToast(
          role === 'okd'
            ? 'Активна роля: ОКД (Администратор).'
            : 'Активната роля е сменена. Виждате работното ѝ табло и менюта.',
          'ok'
        );
      }
    },
    [realRole, state.settings.mode, showToast]
  );

  const menuEntries = useMemo(() => MENU_BY_ROLE[effectiveRole] || MENU_BY_ROLE.okd, [effectiveRole]);

  // Keep activeMenuIdx valid inside role menu
  const safeMenuIdx = useMemo(() => {
    const candidate = menuEntries[activeMenuIdx];
    if (candidate && typeof candidate !== 'string') return activeMenuIdx;
    const firstRoot = menuEntries.findIndex((x) => typeof x !== 'string');
    return firstRoot >= 0 ? firstRoot : 0;
  }, [menuEntries, activeMenuIdx]);

  const currentRootMenu = useMemo(() => {
    const item = menuEntries[safeMenuIdx];
    if (item && typeof item !== 'string') return item;
    return { label: 'Табло', icon: 'home', refs: 'home', children: [] } as MenuRootItem;
  }, [menuEntries, safeMenuIdx]);

  const currentChildMenu = useMemo(() => {
    if (currentRootMenu.children.length === 0) return null;
    const byTarget = currentRootMenu.children.find((ch) => ch.targetTab === activeTargetTab);
    return byTarget || currentRootMenu.children[activeChildIdx] || currentRootMenu.children[0] || null;
  }, [currentRootMenu, activeChildIdx, activeTargetTab]);

  const activeSubFilter = useMemo(() => {
    const filters = currentChildMenu?.filters;
    if (!filters || filters.length === 0) return '';
    return filters.includes(activeSubFilterState) ? activeSubFilterState : filters[0];
  }, [currentChildMenu, activeSubFilterState]);

  const currentModuleNumber = useMemo(() => {
    if (activeTargetTab && activeTargetTab !== 'home') {
      const exactMap: Record<string, ModuleNumber> = {
        nom_catalog: 3,
        nom_partners: 3,
        nom_sites: 10,
        nom_staff: 1,
        rep_stock: 2,
        rep_ledger: 2,
        rep_threeway: 2,
        rep_subcontractors: 8,
        wh_receipts: 2,
        proc_orders: 3,
        ramp_live: 1,
        ramp_issues: 1,
        ramp_transfers: 1,
        sub_rework: 8,
        gps_mech: 7,
        adm_audit: 10,
        adm_abc: 10,
        adm_import: 10,
      };
      if (exactMap[activeTargetTab]) return exactMap[activeTargetTab];
      const prefixMap: Array<[string, ModuleNumber]> = [
        ['ramp_', 1],
        ['wh_', 2],
        ['proc_', 3],
        ['nom_', 3],
        ['dma_', 4],
        ['con_', 5],
        ['cam_', 6],
        ['gps_', 7],
        ['sub_', 8],
        ['vip_', 9],
        ['adm_', 10],
        ['kpi_', 11],
        ['rep_', 11],
        ['sch_', 12],
      ];
      for (const [prefix, modNum] of prefixMap) {
        if (activeTargetTab.startsWith(prefix)) return modNum;
      }
    }
    return getRootModuleNumber(currentRootMenu, activeChildIdx);
  }, [activeTargetTab, currentRootMenu, activeChildIdx]);

  const currentSpecRefs = useMemo(() => {
    if (currentRootMenu.children.length > 0) {
      const ch = currentChildMenu || currentRootMenu.children[0];
      return ch ? refsToItems(ch.refs) : refsToItems(currentRootMenu.refs);
    }
    return refsToItems(currentRootMenu.refs);
  }, [currentRootMenu, currentChildMenu]);

  const navigateMenu = useCallback(
    (menuIdx: number, childIdx = 0, explicitTargetTab?: ErpValidSubTabId) => {
      const entry = menuEntries[menuIdx];
      if (!entry || typeof entry === 'string') return;
      setViewModeState('work');
      setWorkTab('work');
      setActiveMenuIdx(menuIdx);
      setActiveChildIdx(childIdx);
      setEditingDocument(null);
      const nextChild = entry.children.length > 0 ? entry.children[childIdx] || entry.children[0] : null;
      setActiveSubFilterState(nextChild?.filters?.[0] || '');
      const candidate =
        explicitTargetTab ||
        nextChild?.targetTab ||
        entry.targetTab ||
        (entry.refs === 'home' || entry.icon === 'home' ? 'home' : entry.refs === '9.1' ? 'vip_main' : 'home');
      const validTab = normalizeTargetTab(candidate);
      if (!validTab) {
        console.warn('[ARTEKS ERP Router] Невалиден маршрут в navigateMenu, пренасочване към Табло:', candidate);
        setActiveTargetTab('home');
        setPendingRequestPrefill(null);
      } else {
        setActiveTargetTab(validTab);
        if (validTab !== 'proc_requests') {
          setPendingRequestPrefill(null);
        }
      }
      if (entry.children.length === 0 || childIdx > 0 || explicitTargetTab) {
        setMobileMenuOpen(false);
      }
    },
    [menuEntries]
  );

  const navigateByTarget = useCallback(
    (targetTab: ErpValidTargetTab) => {
      setMobileMenuOpen(false);
      if (targetTab === 'matrix') {
        if (realRole !== 'okd') {
          showToast('Матрицата на достъпа е налична само за Ръководител ОКД.', 'warn');
          return;
        }
        setPendingRequestPrefill(null);
        setViewModeState('developer');
        setDevTab('access');
        return;
      }

      const resolved = resolveRouteForRole(effectiveRole, targetTab);
      if (resolved.isFallbackHome && targetTab !== 'home') {
        console.warn(
          '[ARTEKS ERP Router] Невалиден или недостъпен маршрут за ролята, пренасочване към Табло:',
          { role: effectiveRole, requested: targetTab }
        );
      }
      navigateMenu(resolved.menuIdx, resolved.childIdx, resolved.targetTab);
    },
    [effectiveRole, navigateMenu, realRole, showToast]
  );

  const openPrefilledRequestWorkspace = useCallback(
    (prefill: ErpRequestPrefill) => {
      setPendingRequestPrefill(prefill);
      navigateByTarget('proc_requests');
    },
    [navigateByTarget]
  );

  const clearPendingRequestPrefill = useCallback(() => {
    setPendingRequestPrefill(null);
  }, []);

  const can = useCallback(
    (action: ActionKind, module?: ModuleNumber) =>
      realRole === 'none'
        ? false
        : canPerformAction(actorCtx, action, module, state.settings),
    [realRole, actorCtx, state.settings]
  );

  const canSeeModule = useCallback(
    (module: ModuleNumber) =>
      realRole === 'none'
        ? false
        : canViewModule(effectiveRole, module, state.settings),
    [realRole, effectiveRole, state.settings]
  );

  const runMutation = useCallback(
    async <T,>(
      fn: (eng: ErpEngine, ctx: ActorContext) => Promise<T>,
      successMessage?: string,
      idempotencyKey?: string
    ): Promise<T | null> => {
      if (realRole === 'none') {
        showToast('Нямате достъп до системата.', 'err');
        return null;
      }
      setBusy(true);
      try {
        const opCtx: ActorContext = {
          ...actorCtx,
          idempotencyKey:
            idempotencyKey ||
            (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
              ? `OP-${crypto.randomUUID().slice(0, 8).toUpperCase()}`
              : `OP-${Date.now().toString(36).toUpperCase()}`),
        };
        const res = await fn(engine, opCtx);
        // Firestore: активните onSnapshot listeners обновяват кеша мигновено (без пълно getDocs презареждане).
        // InMemory / неинициализиран кеш: пълно четене за мигновена обратна връзка.
        const cached = repo.getCachedSnapshot ? repo.getCachedSnapshot() : null;
        if (cached) {
          setState(cached);
        } else {
          const nextSnap = await repo.getSnapshot();
          setState(nextSnap);
        }
        if (successMessage) {
          showToast(successMessage, 'ok');
        }
        return res;
      } catch (err) {
        const message =
          err instanceof ErpError
            ? err.message
            : err instanceof Error
              ? err.message
              : 'Операцията не можа да бъде изпълнена.';
        showToast(message, 'err');
        return null;
      } finally {
        setBusy(false);
      }
    },
    [actorCtx, engine, realRole, repo, showToast]
  );

  const shortLabel = useCallback((full: string) => SHORT_LABELS[full] || full, []);

  const activeGpsId = useMemo(() => {
    if (state.gpsUnits.some((u) => u.id === gpsSelectedId)) return gpsSelectedId;
    return state.gpsUnits[0]?.id || 'CB 4821 KP';
  }, [state.gpsUnits, gpsSelectedId]);

  const siteAnalytics = useMemo(() => {
    if (scopedSelectedSiteId === 'all' || scopedSelectedSiteId === 'WH-CS') return null;
    return computeSiteAnalytics(state, scopedSelectedSiteId);
  }, [state, scopedSelectedSiteId]);

  const unreadNotificationsCount = useMemo(
    () => state.notifications.filter((n) => !n.read).length,
    [state.notifications]
  );

  const value: ErpContextValue = {
    uid,
    storageUid: dataUid,
    userEmail,
    userName,
    loading: loading || pilotAccessPending,
    busy,
    loadError,
    state,
    engine,
    actorCtx,
    realRole,
    simulatedRole,
    effectiveRole,
    effectiveUser,
    lockedSiteId,
    canSeePrices: showPrices,
    readOnly,
    viewMode,
    devTab,
    workTab,
    collapsedSidebar,
    mobileMenuOpen,
    selectedSiteId: scopedSelectedSiteId,
    activeMenuIdx: safeMenuIdx,
    activeChildIdx,
    activeTargetTab,
    currentRootMenu,
    currentChildMenu,
    activeSubFilter,
    currentModuleNumber,
    currentSpecRefs,
    setActiveSubFilter: setActiveSubFilterState,
    drawer,
    searchOpen,
    gpsSelectedId: activeGpsId,
    gpsShowStops,
    gpsZoom,
    gpsPlaying,
    toast,
    onExitErp,
    setViewMode,
    setDevTab,
    setWorkTab,
    setCollapsedSidebar,
    setMobileMenuOpen,
    setSelectedSiteId: guardedSetSelectedSiteId,
    setSimulatedRole,
    navigateMenu,
    navigateByTarget,
    setDrawer,
    setSearchOpen,
    setGpsSelectedId,
    setGpsShowStops,
    setGpsZoom,
    setGpsPlaying,
    pendingRequestPrefill,
    openPrefilledRequestWorkspace,
    clearPendingRequestPrefill,
    editingDocument,
    openDocumentEditor,
    closeDocumentEditor,
    machineAuditFocusMode,
    setMachineAuditFocusMode,
    pendingMachineAuditNav,
    openMachineAuditSession,
    clearPendingMachineAuditNav,
    showToast,
    dismissToast,
    can,
    canSeeModule,
    runMutation,
    shortLabel,
    siteAnalytics,
    unreadNotificationsCount,
  };

  return <ErpContext.Provider value={value}>{children}</ErpContext.Provider>;
}

export function useErp(): ErpContextValue {
  const ctx = useContext(ErpContext);
  if (!ctx) throw new Error('useErp() must be used inside <ErpProvider>.');
  return ctx;
}
