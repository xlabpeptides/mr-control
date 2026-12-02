'use client';
import { useEffect, useState } from 'react';

export interface DeviceLayout {
  isMobile: boolean;
  isTablet: boolean;
  isDesktop: boolean;
  width: number;
  height: number;
}

const DEFAULT_LAYOUT: DeviceLayout = {
  isMobile: false,
  isTablet: false,
  isDesktop: true,
  width: 1280,
  height: 800,
};

function detectDevice(): DeviceLayout {
  if (typeof window === 'undefined') {
    return DEFAULT_LAYOUT;
  }
  const w = window.innerWidth || document.documentElement.clientWidth || 390;
  const h = window.innerHeight || document.documentElement.clientHeight || 844;
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  const mobileUa = /iPhone|iPod|Android.*Mobile|Windows Phone/i.test(ua);

  const isMobile = w < 768 || (mobileUa && w < 900);
  const isTablet = !isMobile && w < 1024;
  const isDesktop = !isMobile && !isTablet;

  return { isMobile, isTablet, isDesktop, width: w, height: h };
}

export function useDeviceLayout(): DeviceLayout {
  const [layout, setLayout] = useState<DeviceLayout>(DEFAULT_LAYOUT);

  useEffect(() => {
    const update = () => {
      const next = detectDevice();
      setLayout(next);
      const root = document.documentElement;
      const mode = next.isMobile ? 'mobile' : next.isTablet ? 'tablet' : 'desktop';
      root.setAttribute('data-device', mode);
      root.style.setProperty('--vw-px', `${next.width}px`);
      root.style.setProperty('--vh-px', `${next.height}px`);
    };
    update();
    window.addEventListener('resize', update, { passive: true });
    window.addEventListener('orientationchange', update, { passive: true });
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('orientationchange', update);
    };
  }, []);

  return layout;
}
