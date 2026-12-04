'use client';

import React from 'react';
import dynamic from 'next/dynamic';
import { ErpProvider, useErp } from '@/lib/erp/context';
import { resolveViewScreen } from '@/lib/erp/routing';
import type { ViewMode } from '@/lib/erp/types';
import './erp.css';
import { ErpModuleScopeTab } from './ErpDeveloperAndMatrix';
import {
  AdminAnalyticsScheduleView,
  GpsModuleView,
  SubcontractorsAndVipView,
} from './ErpGpsAndProjectsModules';
import { ErpHomeDashboard } from './ErpHomeDashboards';
import { NomenclatureModuleView, ReportsModuleView } from './ErpNomenclatureAndReports';
import {
  ConcreteAndCamerasView,
  DmaModuleView,
  ProcurementModuleView,
  RampModuleView,
  WarehouseModuleView,
} from './ErpCoreOperationsViews';
import { ErpDocumentWorkspace } from './ErpDocumentWorkspace';

const IS_ERP_DEV = process.env.NEXT_PUBLIC_ERP_DEV === '1';

const DevErpInteractivePresentation = IS_ERP_DEV
  ? dynamic(
      () => import('./ErpInteractivePresentation').then((m) => m.ErpInteractivePresentation),
      { ssr: false }
    )
  : null;

const DevErpDeveloperView = IS_ERP_DEV
  ? dynamic(
      () => import('./ErpDeveloperAndMatrix').then((m) => m.ErpDeveloperView),
      { ssr: false }
    )
  : null;
import {
  ErpGlobalDrawer,
  ErpSearchModal,
  ErpSidebar,
  ErpTopbar,
  PrototypeBar,
} from './ErpShellChrome';

function ErpWorkspaceContent() {
  const {
    userEmail,
    realRole,
    onExitErp,
    loading,
    loadError,
    viewMode,
    workTab,
    activeTargetTab,
    editingDocument,
    closeDocumentEditor,
    machineAuditFocusMode,
    toast,
    dismissToast,
  } = useErp();

  if (realRole === 'none' && loading) {
    // Проверка на пилотния достъп (erp_access) още тече — без преждевременен екран „Нямате достъп“
    return (
      <div
        className="arteks-erp-root"
        style={{
          minHeight: '100vh',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          color: 'var(--erp-muted)',
          fontSize: 14,
        }}
      >
        Проверка на достъпа…
      </div>
    );
  }

  if (realRole === 'none') {
    return (
      <div
        className="arteks-erp-root"
        style={{
          minHeight: '100vh',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: '#f8fafc',
          padding: 24,
        }}
      >
        <div
          className="panel"
          style={{
            maxWidth: 460,
            width: '100%',
            padding: 28,
            textAlign: 'center',
            borderColor: 'var(--erp-border)',
          }}
        >
          <div
            style={{
              fontSize: 11,
              fontWeight: 700,
              letterSpacing: '0.08em',
              textTransform: 'uppercase',
              color: '#c8102e',
              marginBottom: 8,
            }}
          >
            Ограничен достъп
          </div>
          <h1 style={{ fontSize: 22, fontWeight: 800, color: '#0f172a', margin: '0 0 10px' }}>
            Нямате достъп
          </h1>
          <p style={{ fontSize: 14, color: '#475569', lineHeight: 1.55, margin: '0 0 20px' }}>
            Профилът <strong>{userEmail || 'неизвестен имейл'}</strong> няма права за достъп до
            АРТЕКС ERP. Системата е достъпна единствено за собственика.
          </p>
          <button type="button" className="btn btn-primary" onClick={onExitErp}>
            Към Артекс Контрол
          </button>
        </div>
      </div>
    );
  }

  const renderWorkModule = () => {
    const resolved = resolveViewScreen(activeTargetTab);

    if (resolved.view === 'home') {
      return <ErpHomeDashboard />;
    }

    if (workTab === 'scope') {
      return <ErpModuleScopeTab />;
    }

    const tab = resolved.subTab;
    switch (resolved.view) {
      case 'nomenclature':
        return <NomenclatureModuleView key={tab} targetTab={tab} />;
      case 'reports':
        return <ReportsModuleView key={tab} targetTab={tab} />;
      case 'warehouse':
        return <WarehouseModuleView key={tab} subTab={tab} />;
      case 'ramp':
        return <RampModuleView key={tab} subTab={tab} />;
      case 'procurement':
        return <ProcurementModuleView key={tab} subTab={tab} />;
      case 'dma':
        return <DmaModuleView key={tab} subTab={tab} />;
      case 'concrete':
        return <ConcreteAndCamerasView key={tab} mode="concrete" subTab={tab} />;
      case 'cameras':
        return <ConcreteAndCamerasView key={tab} mode="cameras" subTab={tab} />;
      case 'gps':
        return <GpsModuleView key={tab} subTab={tab} />;
      case 'subcontractors':
        return <SubcontractorsAndVipView key={tab} mode="sub" subTab={tab} />;
      case 'vip':
        return <SubcontractorsAndVipView key={tab} mode="vip" subTab={tab} />;
      case 'schedule':
        return <AdminAnalyticsScheduleView key={tab} mode="schedule" subTab={tab} />;
      case 'admin':
        return <AdminAnalyticsScheduleView key={tab} mode="admin" subTab={tab} />;
      default:
        return <ErpHomeDashboard />;
    }
  };

  const effectiveViewMode: ViewMode = IS_ERP_DEV ? viewMode : 'work';

  return (
    <div className={`arteks-erp-root ${machineAuditFocusMode ? 'mi-focus-active' : ''}`}>
      {IS_ERP_DEV && DevErpInteractivePresentation && effectiveViewMode === 'presentation' ? (
        <div
          className="workspace"
          style={{
            width: '100%',
            minHeight: '100vh',
            display: 'flex',
            flexDirection: 'column',
            background: '#f8fafc',
          }}
        >
          <PrototypeBar />
          <DevErpInteractivePresentation />
        </div>
      ) : (
        <div className="erp-shell">
          <ErpSidebar />

          <div className="workspace">
            <PrototypeBar />
            <ErpTopbar />

            <main className="content-area">
              {loading ? (
                <div className="panel" style={{ padding: 28, textAlign: 'center', fontWeight: 600 }}>
                  Зареждане на ARTEKS ENGINEERING ERP от базата данни...
                </div>
              ) : loadError ? (
                <div className="panel" style={{ padding: 24, borderColor: 'var(--erp-red)', color: 'var(--erp-red)' }}>
                  <strong>Грешка при зареждане:</strong> {loadError}
                </div>
              ) : IS_ERP_DEV && DevErpDeveloperView && effectiveViewMode === 'developer' ? (
                <DevErpDeveloperView />
              ) : editingDocument ? (
                <ErpDocumentWorkspace
                  key={`edit-${editingDocument.kind}-${editingDocument.id}`}
                  kind={editingDocument.kind}
                  mode="edit"
                  editDocumentId={editingDocument.id}
                  onBack={closeDocumentEditor}
                />
              ) : (
                renderWorkModule()
              )}
            </main>
          </div>
        </div>
      )}

      <ErpSearchModal />
      <ErpGlobalDrawer />

      {toast && (
        <div className={`toast-banner ${toast.tone}`} role="status">
          <span>{toast.message}</span>
          <button
            type="button"
            className="btn btn-sm"
            style={{ background: 'rgba(255,255,255,0.18)', color: '#fff', borderColor: 'transparent' }}
            onClick={dismissToast}
          >
            ✕
          </button>
        </div>
      )}
    </div>
  );
}

export function ArteksErpRoot({
  uid,
  userEmail,
  userName,
  onExitErp,
  initialViewMode = 'work',
}: {
  uid: string;
  userEmail: string;
  userName: string;
  onExitErp: () => void;
  initialViewMode?: ViewMode;
}) {
  return (
    <ErpProvider
      uid={uid}
      userEmail={userEmail}
      userName={userName}
      onExitErp={onExitErp}
      initialViewMode={initialViewMode}
    >
      <ErpWorkspaceContent />
    </ErpProvider>
  );
}
