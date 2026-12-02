import './globals.css';
import type { Metadata, Viewport } from 'next';

export const metadata: Metadata = {
  title: 'Артекс Контрол – Оперативен Контролинг',
  description: 'Мобилен инструмент за теренен одит и картографиране на строителни обекти и складове.',
  manifest: '/manifest.json',
  icons: {
    icon: [
      { url: '/artex-icon-192.png?v=22', sizes: '192x192', type: 'image/png' },
      { url: '/artex-icon-512.png?v=22', sizes: '512x512', type: 'image/png' },
    ],
    apple: [{ url: '/apple-touch-icon.png?v=22', sizes: '512x512', type: 'image/png' }],
  },
  appleWebApp: { capable: true, title: 'Артекс Контрол', statusBarStyle: 'default' },
};

export const viewport: Viewport = {
  themeColor: '#ffffff',
  width: 'device-width',
  initialScale: 1,
};

const BOOT_RECOVERY_SCRIPT = `
(function(){
  try {
    var w = window.innerWidth || document.documentElement.clientWidth || 390;
    var ua = navigator.userAgent || '';
    var isMob = w < 768 || (/iPhone|iPod|Android.*Mobile/i.test(ua) && w < 900);
    document.documentElement.setAttribute('data-device', isMob ? 'mobile' : w < 1024 ? 'tablet' : 'desktop');
  } catch (e) {}
  window.addEventListener('error', function(ev) {
    var t = ev && ev.target;
    if (t && t.tagName === 'SCRIPT' && t.src && t.src.indexOf('/_next/static/') !== -1) {
      try {
        if (!sessionStorage.getItem('artex_chunk_recover_v22')) {
          sessionStorage.setItem('artex_chunk_recover_v22', '1');
          if (window.caches) {
            caches.keys().then(function(ks){ return Promise.all(ks.map(function(k){ return caches.delete(k); })); })
              .finally(function(){ location.replace('/?r=' + Date.now()); });
          } else {
            location.replace('/?r=' + Date.now());
          }
        }
      } catch (e) {}
    }
  }, true);
})();
`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="bg" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: BOOT_RECOVERY_SCRIPT }} />
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&display=swap" />
      </head>
      <body>{children}</body>
    </html>
  );
}
