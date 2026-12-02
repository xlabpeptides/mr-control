'use client';
import { useEffect, useState } from 'react';
import { GanttChart } from 'lucide-react';
import { GoogleAuthProvider, signInWithPopup, signInWithRedirect, signOut } from 'firebase/auth';
import { auth } from '@/lib/firebase';
import { useDeviceLayout } from '@/lib/device';
import { seedIfNeeded, useAuthUser, useSites } from '@/lib/store';
import { SaveIndicator } from './ui';
import { HomeHubView } from './HomeHubView';
import { SitesView } from './SitesView';
import { SiteView } from './SiteView';
import { OfficeView } from './OfficeView';
import { ExportView } from './ExportView';
import { ReportView } from './ReportView';
import { AnalyticsView } from './AnalyticsView';
import { DemoTabletView } from './DemoTabletView';
import { RegistersView } from './RegistersView';
import { DocumentsView } from './DocumentsView';
import { LinearSchedulesView } from './LinearSchedulesView';
import { ArteksErpRoot } from './erp/ArteksErpRoot';

const ALLOWED_EMAIL = 'evgeni.gelov@gmail.com';

function useHash() {
  const [h, setH] = useState('/');
  useEffect(() => {
    const f = () => setH(location.hash.replace(/^#/, '') || '/');
    f(); window.addEventListener('hashchange', f);
    return () => window.removeEventListener('hashchange', f);
  }, []);
  return h;
}

function useCorporateLightTheme() {
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', 'light');
  }, []);
}

function Login() {
  const [err, setErr] = useState('');
  const go = async () => {
    const p = new GoogleAuthProvider();
    p.setCustomParameters({ prompt: 'select_account' });
    try { await signInWithPopup(auth, p); }
    catch (e: unknown) {
      const code = (e as { code?: string }).code ?? '';
      if (code.includes('popup')) await signInWithRedirect(auth, p); else setErr(String(e));
    }
  };
  return (
    <div className="login">
      <div className="login-card">
        <div className="login-brand-wrap">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/artex-logo.png" alt="АРТЕКС ИНЖЕНЕРИНГ" className="login-corp-logo" />
        </div>
        <p className="eyebrow">Оперативен Контролинг и Теренен Одит</p>
        <h1 className="h1">Артекс Контрол</h1>
        <p className="muted">Информационна система за оперативен контрол на строителни обекти, складове и ERP регистри.</p>
        <button className="btn btn-primary btn-lg" onClick={go}>Вход с Google</button>
        <small className="muted">Достъп само за {ALLOWED_EMAIL}</small>
        {err && <p className="err">{err}</p>}
      </div>
    </div>
  );
}

function AccessDenied({ email }: { email?: string | null }) {
  return (
    <div className="login">
      <div className="login-card">
        <p className="eyebrow">Ограничен достъп</p>
        <h1 className="h1">Нямате права за достъп</h1>
        <p className="muted">
          В момента сте влезли с <b>{email || 'неизвестен профил'}</b>. Приложението „Артекс Контрол“ е лично и е разрешено само за <b>{ALLOWED_EMAIL}</b>.
        </p>
        <button className="btn btn-danger btn-lg" onClick={() => signOut(auth)}>Изход и смяна на профила</button>
      </div>
    </div>
  );
}

export default function App() {
  const user = useAuthUser();
  const hash = useHash();
  useCorporateLightTheme();
  const device = useDeviceLayout();

  useEffect(() => {
    if ('serviceWorker' in navigator && location.hostname !== 'localhost') {
      navigator.serviceWorker
        .register('/sw.js')
        .then((reg) => {
          reg.update().catch(() => {});
        })
        .catch(() => {});
    }
  }, []);

  if (user === undefined) {
    return (
      <div className="login">
        <div className="login-card" style={{ textAlign: 'center', alignItems: 'center' }}>
          <div className="login-brand-wrap">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/artex-logo.png" alt="АРТЕКС ИНЖЕНЕРИНГ" className="login-corp-logo" />
          </div>
          <span className="spinner" />
          <p className="muted small" style={{ margin: 0 }}>Зареждане на Артекс Контрол…</p>
        </div>
      </div>
    );
  }
  if (!user) return <Login />;
  if (user.email?.toLowerCase() !== ALLOWED_EMAIL) return <AccessDenied email={user.email} />;
  return (
    <Shell
      uid={user.uid}
      hash={hash}
      isMobile={device.isMobile}
      deviceWidth={device.width}
      userEmail={user.email || ALLOWED_EMAIL}
      userName={('displayName' in user ? user.displayName : null) || 'Евгени Георгиев'}
    />
  );
}

function SidebarSvg({ d }: { d: string }) {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ flexShrink: 0 }}>
      <path d={d} />
    </svg>
  );
}

function Shell({
  uid,
  hash,
  isMobile,
  deviceWidth,
  userEmail,
  userName,
}: {
  uid: string;
  hash: string;
  isMobile: boolean;
  deviceWidth: number;
  userEmail: string;
  userName: string;
}) {
  const sites = useSites(uid);
  useEffect(() => { seedIfNeeded(uid); }, [uid]);
  const [, route, param] = hash.split('/');

  if (route === 'report') return <ReportView uid={uid} target={param} sites={sites} />;
  if (route === 'demo-tablet') return <DemoTabletView />;
  const isErpDev = process.env.NEXT_PUBLIC_ERP_DEV === '1';
  if (route === 'erp-pitch' || route === 'erp') {
    const startPresentation = isErpDev && route === 'erp-pitch';
    return (
      <ArteksErpRoot
        uid={uid}
        userEmail={userEmail}
        userName={userName}
        initialViewMode={startPresentation ? 'presentation' : 'work'}
        onExitErp={() => {
          location.hash = '#/';
        }}
      />
    );
  }

  const nav =
    route === 'sites' || route === 'site'
      ? 'sites'
      : route === 'registers'
        ? 'registers'
        : route === 'documents'
          ? 'documents'
          : route === 'schedules'
            ? 'schedules'
            : route === 'analytics'
              ? 'analytics'
              : route === 'office'
                ? 'office'
                : route === 'export'
                  ? 'export'
                  : 'home';

  const pageHeading =
    route === 'site'
      ? 'Теренен одит на обект'
      : nav === 'sites'
        ? 'Одити по обекти и складове'
        : nav === 'registers'
          ? param === 'invoices'
            ? 'Работна таблица · Заявки и Фактури'
            : param === 'machines'
              ? 'Работна таблица · Машини и ДМА по Сер. №'
              : param === 'subcontractors'
                ? 'Работна таблица · Подизпълнители (Акт 19)'
                : 'Работна таблица · Доставчици и Цени'
          : nav === 'documents'
            ? 'Вътрешни документи и стандарти'
            : nav === 'schedules'
              ? 'Линейни графици (MS Project)'
              : nav === 'office'
                ? 'Централен офис · Въпросник по отдели'
                : nav === 'analytics'
                  ? 'Анализи, Карта и Индекс на риска'
                  : nav === 'export'
                    ? 'Доклади, Печат и Експорт на данни'
                    : 'Оперативен Контролинг — Начално табло';

  return (
    <div className={`app erp-shell ${isMobile ? 'is-mobile-device' : 'is-desktop-device'}`}>
      {/* Full-Height Light Corporate Enterprise Sidebar (>= 960px, aligned with Arteks ERP) */}
      <aside className="erp-sidebar">
        <div className="erp-sidebar-brand">
          <a href="#/" className="erp-brand-link">
            <div className="erp-brand-mark">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src="/artex-logo.png" alt="АРТЕКС ИНЖЕНЕРИНГ" />
            </div>
            <div className="erp-brand-caption">ОПЕРАТИВЕН КОНТРОЛИНГ И ОДИТ</div>
          </a>
        </div>

        <div className="erp-nav-scroll">
          <div className="erp-sidebar-section">ОСНОВНИ МОДУЛИ</div>
          <a href="#/" className={`erp-side-link ${nav === 'home' ? 'active' : ''}`}>
            <SidebarSvg d="m3 10 9-7 9 7v10a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z" />
            <span>Начално табло</span>
          </a>
          <a href="#/sites" className={`erp-side-link ${nav === 'sites' ? 'active' : ''}`}>
            <SidebarSvg d="M9 11l3 3L22 4M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11" />
            <span>Одити по обекти</span>
          </a>
          <a href="#/documents" className={`erp-side-link ${nav === 'documents' ? 'active' : ''}`}>
            <SidebarSvg d="M6 3h9l4 4v14H6zM9 12h7M9 16h7" />
            <span>Вътрешни документи</span>
          </a>
          <a href="#/schedules" className={`erp-side-link ${nav === 'schedules' ? 'active' : ''}`}>
            <GanttChart size={16} style={{ flexShrink: 0 }} aria-hidden="true" />
            <span>Линейни графици</span>
          </a>
          <a href="#/office" className={`erp-side-link ${nav === 'office' ? 'active' : ''}`}>
            <SidebarSvg d="M4 2h16v20H4zM9 22v-4h6v4" />
            <span>Централен офис</span>
          </a>
          <a href="#/analytics" className={`erp-side-link ${nav === 'analytics' ? 'active' : ''}`}>
            <SidebarSvg d="M4 20V4M4 20h16M8 16v-5M13 16V8M18 16v-3" />
            <span>Анализи и Риск</span>
          </a>
          <a href="#/export" className={`erp-side-link ${nav === 'export' ? 'active' : ''}`}>
            <SidebarSvg d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3" />
            <span>Доклади и Експорт</span>
          </a>

          <div className="erp-sidebar-section" style={{ marginTop: 14 }}>
            РАБОТНИ ТАБЛИЦИ
          </div>
          <a
            href="#/registers/suppliers"
            className={`erp-side-link sub ${route === 'registers' && (!param || param === 'suppliers') ? 'active' : ''}`}
          >
            <span className="erp-side-code">ДСТ</span> 1. Доставчици и Цени
          </a>
          <a
            href="#/registers/invoices"
            className={`erp-side-link sub ${route === 'registers' && param === 'invoices' ? 'active' : ''}`}
          >
            <span className="erp-side-code">ФКТ</span> 2. Заявки и Фактури
          </a>
          <a
            href="#/registers/machines"
            className={`erp-side-link sub ${route === 'registers' && param === 'machines' ? 'active' : ''}`}
          >
            <span className="erp-side-code">ДМА</span> 3. Машини по Сер. №
          </a>
          <a
            href="#/registers/subcontractors"
            className={`erp-side-link sub ${route === 'registers' && param === 'subcontractors' ? 'active' : ''}`}
          >
            <span className="erp-side-code">ПДЗ</span> 4. Подизпълнители
          </a>
        </div>

        <div className="erp-sidebar-foot">
          <div className="erp-system-state">
            <i className="erp-system-dot" />
            <span>Системите работят нормално</span>
          </div>
          {isErpDev && (
            <a
              href="#/erp-pitch"
              className="erp-side-demo erp-side-pitch"
            >
              🎬 3D Презентация →
            </a>
          )}
          <a href="#/erp" className="erp-side-demo erp-side-primary">
            АРТЕКС ERP Система →
          </a>
          <a href="#/demo-tablet" className="erp-side-demo">
            Демо: Таблет Склад →
          </a>
        </div>
      </aside>

      <div className="erp-workspace">
        <header className="topbar erp-topbar">
          {isMobile ? (
            <a href="#/" className="brand">
              <span className="brand-corp-pill">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src="/artex-logo.png" alt="АРТЕКС" className="brand-corp-logo" />
              </span>
            </a>
          ) : (
            <div className="erp-crumb-box">
              <div className="erp-crumb-path">
                <span>АРТЕКС КОНТРОЛ</span>
                <span>/</span>
                <span>{pageHeading}</span>
              </div>
              <div className="erp-crumb-title">{pageHeading}</div>
            </div>
          )}

          <div className="erp-topbar-right">
            <SaveIndicator />
            {!isMobile && deviceWidth >= 960 && (
              <>
                {isErpDev && (
                  <a
                    href="#/erp-pitch"
                    className="btn btn-sm erp-btn-pitch"
                    title="Отвори Интерактивна 3D Презентация на АРТЕКС ERP (12 стъпки)"
                  >
                    🎬 3D Презентация
                  </a>
                )}
                <a href="#/erp" className="btn btn-sm btn-primary only-desktop" title="Отвори АРТЕКС ERP">
                  АРТЕКС ERP
                </a>
                <a href="#/demo-tablet" className="btn btn-sm dt-topbar-launch" title="Демо режим: Таблет Склад">
                  Таблет Склад
                </a>
              </>
            )}
            <a href="#/export" className="btn btn-sm">PDF</a>
            <button className="btn btn-sm btn-ghost" title="Изход от профила" onClick={() => confirm('Изход от профила?') && signOut(auth)}>Изход</button>
          </div>
        </header>

        {(isMobile || deviceWidth < 960) && (
          <nav
            className="erp-mobile-appbar"
            aria-label={isErpDev ? 'Бърз достъп до Демо Таблет, 3D Презентация и АРТЕКС ERP' : 'Бърз достъп до Демо Таблет и АРТЕКС ERP'}
          >
            <a href="#/demo-tablet" className="erp-mq-btn erp-mq-tablet">
              <span>📱 Таблет Склад</span>
            </a>
            {isErpDev && (
              <a href="#/erp-pitch" className="erp-mq-btn erp-mq-pitch">
                <span>🎬 3D Сцена</span>
              </a>
            )}
            <a href="#/erp" className="erp-mq-btn erp-mq-erp">
              <span>АРТЕКС ERP</span>
            </a>
          </nav>
        )}

        <main className="main erp-main">
          {route === 'site' && param ? (
            <SiteView key={param} uid={uid} id={param} />
          ) : route === 'sites' ? (
            <SitesView uid={uid} sites={sites} />
          ) : route === 'registers' ? (
            <RegistersView uid={uid} sites={sites} initialTab={param} />
          ) : route === 'documents' ? (
            <DocumentsView uid={uid} sites={sites} />
          ) : route === 'schedules' ? (
            <LinearSchedulesView uid={uid} sites={sites} userName={userName} />
          ) : route === 'analytics' ? (
            <AnalyticsView uid={uid} sites={sites} />
          ) : route === 'office' ? (
            <OfficeView uid={uid} />
          ) : route === 'export' ? (
            <ExportView uid={uid} sites={sites} />
          ) : (
            <HomeHubView uid={uid} sites={sites} />
          )}
        </main>
      </div>

      {/* Clean Corporate Mobile Bottom Bar (< 960px) */}
      <nav className="bottomnav bottomnav-7 erp-mobile-dock">
        <a href="#/" className={nav === 'home' ? 'active' : ''}>
          <svg className="ios-sf-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <rect x="3" y="3" width="7" height="7" rx="2" />
            <rect x="14" y="3" width="7" height="7" rx="2" />
            <rect x="14" y="14" width="7" height="7" rx="2" />
            <rect x="3" y="14" width="7" height="7" rx="2" />
          </svg>
          Начало
        </a>
        <a href="#/sites" className={nav === 'sites' ? 'active' : ''}>
          <svg className="ios-sf-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M9 11l3 3L22 4" />
            <path d="M21 12v7a2 2 0 01-2 2H5a2 2 0 01-2-2V5a2 2 0 012-2h11" />
          </svg>
          Обекти
        </a>
        <a href="#/registers" className={nav === 'registers' ? 'active' : ''}>
          <svg className="ios-sf-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <ellipse cx="12" cy="5" rx="9" ry="3" />
            <path d="M21 12c0 1.66-4 3-9 3s-9-1.34-9-3" />
            <path d="M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5" />
          </svg>
          Регистри
        </a>
        <a href="#/documents" className={nav === 'documents' ? 'active' : ''}>
          <svg className="ios-sf-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z" />
            <polyline points="14 2 14 8 20 8" />
            <line x1="16" y1="13" x2="8" y2="13" />
            <line x1="16" y1="17" x2="8" y2="17" />
          </svg>
          Документи
        </a>
        <a href="#/schedules" className={nav === 'schedules' ? 'active' : ''}>
          <GanttChart size={18} className="ios-sf-icon" aria-hidden="true" />
          Графици
        </a>
        <a href="#/office" className={nav === 'office' ? 'active' : ''}>
          <svg className="ios-sf-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <rect x="4" y="2" width="16" height="20" rx="2" ry="2" />
            <path d="M9 22v-4h6v4" />
            <path d="M8 6h.01M16 6h.01M12 6h.01M12 10h.01M12 14h.01M16 10h.01M16 14h.01M8 10h.01M8 14h.01" />
          </svg>
          Офис
        </a>
        <a href="#/analytics" className={nav === 'analytics' ? 'active' : ''}>
          <svg className="ios-sf-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <line x1="18" y1="20" x2="18" y2="10" />
            <line x1="12" y1="20" x2="12" y2="4" />
            <line x1="6" y1="20" x2="6" y2="14" />
          </svg>
          Риск
        </a>
      </nav>
    </div>
  );
}
