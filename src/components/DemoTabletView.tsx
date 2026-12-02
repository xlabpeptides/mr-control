'use client';
import { useEffect, useRef, useState } from 'react';

type Screen =
  | 'home'
  | 'receive-step1'
  | 'receive-step2'
  | 'receive-damage'
  | 'receive-done'
  | 'issue-menu'
  | 'machines-qr'
  | 'machines-passport'
  | 'machines-nfc'
  | 'machines-done'
  | 'materials'
  | 'materials-nfc-wait'
  | 'materials-nfc-confirm'
  | 'materials-done'
  | 'transfer'
  | 'transfer-done'
  | 'scrap'
  | 'scrap-done'
  | 'formwork'
  | 'formwork-nfc-wait'
  | 'formwork-nfc-confirm'
  | 'formwork-done'
  | 'waste'
  | 'waste-done';

type DeviceInfo = {
  kind: 'phone' | 'tablet' | 'desktop';
  nativeLandscape: boolean;
};

function detectDevice(): DeviceInfo {
  if (typeof window === 'undefined') {
    return { kind: 'phone', nativeLandscape: false };
  }
  const w = window.innerWidth;
  const h = window.innerHeight;
  const minSide = Math.min(w, h);
  const maxSide = Math.max(w, h);
  const ua = navigator.userAgent || '';
  const isTouch = navigator.maxTouchPoints > 0 || 'ontouchstart' in window;

  let kind: 'phone' | 'tablet' | 'desktop' = 'desktop';
  if (minSide <= 540 || /iPhone|Android.*Mobile|Windows Phone/i.test(ua)) {
    kind = 'phone';
  } else if ((isTouch && maxSide <= 1366) || /iPad|Android/i.test(ua)) {
    kind = 'tablet';
  }
  return {
    kind,
    nativeLandscape: w > h,
  };
}

type SoundKind = 'scan' | 'nfc' | 'success' | 'alert';

/** Warm, modern Apple Pay / iOS-style harmonic chime synthesizer */
function playSound(kind: SoundKind = 'scan') {
  try {
    const Ctx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new Ctx();
    const now = ctx.currentTime;

    const playNote = (
      freq: number,
      startOffset: number,
      duration: number,
      peakGain = 0.09,
      type: OscillatorType = 'sine'
    ) => {
      const osc = ctx.createOscillator();
      const sub = ctx.createOscillator();
      const filter = ctx.createBiquadFilter();
      const gain = ctx.createGain();

      osc.type = type;
      osc.frequency.setValueAtTime(freq, now + startOffset);

      // Soft warm harmonic overtone
      sub.type = 'triangle';
      sub.frequency.setValueAtTime(freq * 2, now + startOffset);

      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(2400, now + startOffset);

      const subGain = ctx.createGain();
      subGain.gain.setValueAtTime(0.18, now + startOffset);

      gain.gain.setValueAtTime(0.0001, now + startOffset);
      gain.gain.linearRampToValueAtTime(peakGain, now + startOffset + 0.018);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + startOffset + duration);

      osc.connect(filter);
      sub.connect(subGain);
      subGain.connect(filter);
      filter.connect(gain);
      gain.connect(ctx.destination);

      osc.start(now + startOffset);
      sub.start(now + startOffset);
      osc.stop(now + startOffset + duration + 0.02);
      sub.stop(now + startOffset + duration + 0.02);
    };

    if (kind === 'scan') {
      // Crisp, warm two-note fifth (C5 -> G5)
      playNote(523.25, 0, 0.18, 0.08, 'sine');
      playNote(783.99, 0.065, 0.26, 0.1, 'sine');
    } else if (kind === 'nfc') {
      // Contactless badge read arpeggio (F5 -> A5 -> C6)
      playNote(698.46, 0, 0.16, 0.08, 'sine');
      playNote(880.0, 0.055, 0.18, 0.09, 'sine');
      playNote(1046.5, 0.11, 0.32, 0.11, 'sine');
    } else if (kind === 'success') {
      // Apple Pay style confirmation chime (E5 -> B5 -> E6)
      playNote(659.25, 0, 0.22, 0.08, 'sine');
      playNote(987.77, 0.07, 0.26, 0.09, 'sine');
      playNote(1318.51, 0.14, 0.45, 0.11, 'sine');
    } else if (kind === 'alert') {
      // Warm attention two-tone (E5 -> C5)
      playNote(659.25, 0, 0.2, 0.09, 'triangle');
      playNote(523.25, 0.11, 0.32, 0.09, 'triangle');
    }

    setTimeout(() => {
      ctx.close().catch(() => {});
    }, 900);
  } catch {
    // Audio optional
  }
}

/** Live camera preview with clean visual fallback */
function CameraBox({
  mode,
  hint,
  badgeText,
}: {
  mode: 'doc' | 'qr' | 'photo';
  hint: string;
  badgeText: string;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [hasCam, setHasCam] = useState(false);

  useEffect(() => {
    let stream: MediaStream | null = null;
    if (navigator.mediaDevices?.getUserMedia) {
      navigator.mediaDevices
        .getUserMedia({ video: { facingMode: 'environment' }, audio: false })
        .then((s) => {
          stream = s;
          if (videoRef.current) {
            videoRef.current.srcObject = s;
            setHasCam(true);
          }
        })
        .catch(() => setHasCam(false));
    }
    return () => {
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  return (
    <div className="dt-cam-box">
      <video ref={videoRef} autoPlay playsInline muted className={`dt-cam-video ${hasCam ? 'on' : ''}`} />
      {!hasCam && (
        <div className="dt-cam-sim-bg">
          {mode === 'doc' && (
            <div className="dt-sim-paper">
              <div className="dt-sim-paper-head">📄 СТОКОВА РАЗПИСКА № 0084921</div>
              <div className="dt-sim-paper-line">Доставчик: „Баумит България“ ЕООД</div>
              <div className="dt-sim-paper-line">1. Лепило ProContact 25кг – 84 торби</div>
              <div className="dt-sim-paper-line">2. Грунд универсален 10л – 12 баки</div>
            </div>
          )}
          {mode === 'qr' && (
            <div className="dt-sim-qr-card">
              <div className="dt-sim-qr-brand">HILTI · ARTEKS QR</div>
              <div className="dt-sim-qr-matrix">
                <span /><span /><span /><span /><span />
                <span /><span /><span /><span /><span />
                <span /><span /><span /><span /><span />
                <span /><span /><span /><span /><span />
                <span /><span /><span /><span /><span />
              </div>
              <div className="dt-sim-qr-code">ART-HLT-0482</div>
            </div>
          )}
          {mode === 'photo' && (
            <div className="dt-sim-pallet">
              <div className="dt-sim-pallet-icons">🧱 📦 🚚</div>
              <div>Камера · Обект „Витезда“</div>
            </div>
          )}
        </div>
      )}

      <div className={`dt-cam-frame ${mode === 'qr' ? 'dt-frame-qr' : 'dt-frame-doc'}`}>
        <div className="dt-laser" />
      </div>

      <div className="dt-cam-top-badge">{badgeText}</div>
      <div className="dt-cam-bottom-hint">{hint}</div>
    </div>
  );
}

/** Interactive NFC Contactless Reader Box that prompts the user to bring the worker's card close */
function NfcReaderPrompt({
  itemSummary,
  onReadComplete,
}: {
  itemSummary: string;
  onReadComplete: () => void;
}) {
  const [reading, setReading] = useState(false);

  const triggerRead = () => {
    if (reading) return;
    setReading(true);
    playSound('nfc');
    setTimeout(() => {
      setReading(false);
      onReadComplete();
    }, 650);
  };

  return (
    <div className="dt-nfc-stage">
      <div className="dt-nfc-item-pill">✔ Избрано за предаване: <b>{itemSummary}</b></div>

      <div className={`dt-nfc-radar-card ${reading ? 'is-reading' : ''}`} onClick={triggerRead}>
        <div className="dt-nfc-rings">
          <span className="dt-ring r1" />
          <span className="dt-ring r2" />
          <span className="dt-ring r3" />
          <div className="dt-nfc-center-icon">{reading ? '📡' : '🪪'}</div>
        </div>

        <h3 className="dt-nfc-main-title">
          {reading
            ? 'ЧЕТЕНЕ НА КАРТАТА...'
            : 'ДОБЛИЖЕТЕ КАРТАТА НА ЧОВЕКА'}
        </h3>
        <p className="dt-nfc-sub-text">
          {reading
            ? 'Разпознаване на работника и зачисляване по партида...'
            : 'Допрете личната NFC карта на работника до устройството, за да я прочете и да му зачисли стоката'}
        </p>

        <button
          type="button"
          className="dt-action-btn dt-btn-green"
          onClick={(e) => {
            e.stopPropagation();
            triggerRead();
          }}
        >
          {reading ? '⏳ ПРОЧИТАНЕ НА NFC БАДЖ...' : '🪪 ДОБЛИЖИ КАРТАТА НА ЧОВЕКА (ТЕСТ)'}
        </button>
      </div>
    </div>
  );
}

/** Finger signature pad on HTML5 Canvas */
function SignaturePad({ label = '✍️ Подпис с пръст на екрана' }: { label?: string }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);
  const [signed, setSigned] = useState(false);

  const getPos = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) / rect.width) * e.currentTarget.width,
      y: ((e.clientY - rect.top) / rect.height) * e.currentTarget.height,
    };
  };

  const start = (e: React.PointerEvent<HTMLCanvasElement>) => {
    drawing.current = true;
    setSigned(true);
    const ctx = canvasRef.current?.getContext('2d');
    if (!ctx) return;
    const { x, y } = getPos(e);
    ctx.strokeStyle = '#0a2259';
    ctx.lineWidth = 3.5;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(x, y);
  };

  const move = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawing.current) return;
    const ctx = canvasRef.current?.getContext('2d');
    if (!ctx) return;
    const { x, y } = getPos(e);
    ctx.lineTo(x, y);
    ctx.stroke();
  };

  const end = () => {
    drawing.current = false;
  };

  const clear = () => {
    const c = canvasRef.current;
    if (!c) return;
    c.getContext('2d')?.clearRect(0, 0, c.width, c.height);
    setSigned(false);
  };

  return (
    <div className="dt-sig-wrap">
      <div className="dt-sig-head">
        <span>{label}</span>
        {signed && (
          <button type="button" className="dt-sig-clear" onClick={clear}>
            Изчисти
          </button>
        )}
      </div>
      <canvas
        ref={canvasRef}
        width={600}
        height={110}
        className="dt-sig-canvas"
        onPointerDown={start}
        onPointerMove={move}
        onPointerUp={end}
        onPointerLeave={end}
      />
    </div>
  );
}

export function DemoTabletView() {
  const [screen, setScreen] = useState<Screen>('home');
  const [device, setDevice] = useState<DeviceInfo>({ kind: 'phone', nativeLandscape: false });
  const [manualRotate, setManualRotate] = useState(false);

  const [docCaptured, setDocCaptured] = useState(false);
  const [cargoCaptured, setCargoCaptured] = useState(false);
  const [damageCaptured, setDamageCaptured] = useState(false);

  const [matQty, setMatQty] = useState<Record<string, number>>({
    gk: 20,
    glue: 15,
    wool: 0,
    foam: 4,
  });

  const [transferTarget, setTransferTarget] = useState('Обект „Естир“');
  const [transferDocPhoto, setTransferDocPhoto] = useState(false);
  const [transferPhoto, setTransferPhoto] = useState(false);

  const [scrapPhoto, setScrapPhoto] = useState(false);
  const [scrapPlate, setScrapPlate] = useState('СВ 4821 КХ');

  const [fwQty, setFwQty] = useState<Record<string, number>>({
    panels: 24,
    props: 60,
    beams: 40,
  });

  const [wasteReason, setWasteReason] = useState<'brigade' | 'weather'>('brigade');
  const [wastePhoto, setWastePhoto] = useState(false);

  useEffect(() => {
    const update = () => {
      const info = detectDevice();
      setDevice(info);
      if (info.nativeLandscape) {
        setManualRotate(false);
      }
    };
    update();
    window.addEventListener('resize', update);
    window.addEventListener('orientationchange', update);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('orientationchange', update);
    };
  }, []);

  const isLandscape = device.nativeLandscape || manualRotate;

  const handleToggleOrientation = async () => {
    const nextLandscape = !isLandscape;
    try {
      const orient = window.screen?.orientation as unknown as {
        lock?: (mode: string) => Promise<void>;
      };
      if (orient?.lock) {
        await orient.lock(nextLandscape ? 'landscape' : 'portrait');
        setManualRotate(false);
        return;
      }
    } catch {
      // Fallback to CSS rotation when OS locks orientation (e.g. iOS Safari)
    }
    if (device.nativeLandscape) {
      setManualRotate(false);
    } else {
      setManualRotate((v) => !v);
    }
  };

  const resetAllFlowStates = () => {
    setDocCaptured(false);
    setCargoCaptured(false);
    setDamageCaptured(false);
    setTransferDocPhoto(false);
    setTransferPhoto(false);
    setScrapPhoto(false);
    setWastePhoto(false);
  };

  const resetToHome = () => {
    resetAllFlowStates();
    setScreen('home');
    window.scrollTo({ top: 0 });
  };

  const go = (s: Screen) => {
    if (s === 'issue-menu' || s === 'home') {
      resetAllFlowStates();
    }
    setScreen(s);
    window.scrollTo({ top: 0 });
  };

  const deviceLabel =
    device.kind === 'phone'
      ? isLandscape
        ? '📱 Телефон · Хоризонтален'
        : '📱 Телефон · Вертикален'
      : device.kind === 'tablet'
        ? '📟 Таблет'
        : '💻 Екран';

  return (
    <div
      className={`dt-root dt-device-${device.kind} ${isLandscape ? 'dt-is-landscape' : 'dt-is-portrait'} ${
        manualRotate && !device.nativeLandscape ? 'dt-css-rotated' : ''
      }`}
    >
      {/* Corporate Artex Top Status Bar */}
      <header className="dt-statusbar">
        <div className="dt-sb-brand">
          <span className="dt-sb-logo-pill">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/artex-logo.png" alt="ARTEKS" />
          </span>
          <span className="dt-sb-title">АРТЕКС СКЛАД</span>
        </div>

        <div className="dt-sb-pills">
          <span className="dt-sb-pill dt-sb-device">{deviceLabel}</span>
          <span className="dt-sb-pill">📍 Витезда</span>
          <span className="dt-sb-pill dt-hide-xs">🪪 Петър Илиев</span>
          <span className="dt-sb-pill dt-sb-online">🟢 Онлайн</span>
        </div>

        <div className="dt-sb-actions">
          <button
            type="button"
            className="dt-sb-rotate"
            onClick={handleToggleOrientation}
            title="Превключи вертикален / хоризонтален изглед"
          >
            🔄 {isLandscape ? 'Вертикално' : 'Хоризонтално'}
          </button>
          <a href="#/" className="dt-sb-exit">
            ✕ Изход
          </a>
        </div>
      </header>

      {/* Persistent Back Bar inside flows */}
      {screen !== 'home' && (
        <div className="dt-nav-strip">
          <button type="button" className="dt-back-home-btn" onClick={resetToHome}>
            ⬅ Начало
          </button>
          {screen !== 'issue-menu' &&
            (screen.startsWith('machines-') ||
              screen.startsWith('materials') ||
              screen.startsWith('transfer') ||
              screen.startsWith('scrap') ||
              screen.startsWith('formwork') ||
              screen.startsWith('waste')) && (
              <button type="button" className="dt-back-sub-btn" onClick={() => go('issue-menu')}>
                ▤ Категории
              </button>
            )}
        </div>
      )}

      <main className="dt-main">
        {/* ==================== HOME SCREEN (2 BRIGHT CORPORATE CARDS) ==================== */}
        {screen === 'home' && (
          <div className="dt-home-Wrap">
            <div className="dt-welcome-strip">
              <h1>Избери действие с едно докосване</h1>
              <div className="dt-shift-badge">✨ Без клавиатура · Бърз процес</div>
            </div>

            <div className="dt-home-grid">
              <button
                type="button"
                className="dt-giant-btn dt-giant-receive"
                onClick={() => {
                  resetAllFlowStates();
                  go('receive-step1');
                }}
              >
                <span className="dt-giant-icon dt-icon-green">📥</span>
                <div className="dt-giant-text">
                  <span className="dt-giant-title">ПРИЕМАНЕ НА СТОКА</span>
                  <span className="dt-giant-sub">Снимай разписка и палети</span>
                </div>
                <span className="dt-giant-cta dt-cta-green">СТАРТИРАЙ ➔</span>
              </button>

              <button
                type="button"
                className="dt-giant-btn dt-giant-issue"
                onClick={() => go('issue-menu')}
              >
                <span className="dt-giant-icon dt-icon-blue">📤</span>
                <div className="dt-giant-text">
                  <span className="dt-giant-title">ПРЕДАВАНЕ ОТ СКЛАД</span>
                  <span className="dt-giant-sub">Машини, материали, трансфер, скрап</span>
                </div>
                <span className="dt-giant-cta dt-cta-blue">ИЗБЕРИ ➔</span>
              </button>
            </div>
          </div>
        )}

        {/* ==================== SCENARIO 1: RECEIVE DELIVERY ==================== */}
        {screen === 'receive-step1' && (
          <div className="dt-panel">
            <div className="dt-step-header">
              <span className="dt-step-pill dt-pill-green">СТЪПКА 1 ОТ 2</span>
              <h2>📄 Снимай документа (Стокова разписка)</h2>
            </div>

            {!docCaptured ? (
              <div className="dt-split-layout">
                <CameraBox
                  mode="doc"
                  badgeText="✔ Фокус: ОТЛИЧЕН"
                  hint="Постави документа в зелената рамка"
                />
                <div className="dt-split-side">
                  <button
                    type="button"
                    className="dt-action-btn dt-btn-green"
                    onClick={() => {
                      playSound('scan');
                      setDocCaptured(true);
                    }}
                  >
                    📸 СНИМАЙ ДОКУМЕНТА
                  </button>
                </div>
              </div>
            ) : (
              <div className="dt-preview-card">
                <div className="dt-doc-preview">
                  <div className="dt-doc-sheet">
                    <div className="dt-doc-sheet-title">📄 СТОКОВА РАЗПИСКА № 0084921</div>
                    <p><b>Доставчик:</b> „Баумит България“ ЕООД</p>
                    <p>1. Лепило ProContact 25 kg — <b>84 бр. (2 палета)</b></p>
                    <p>2. Универсален грунд 10 l — <b>12 баки</b></p>
                  </div>
                  <div className="dt-watermark">
                    ✔ Записано: 04.11.2026 | 10:42 ч. | 📍 Обект Витезда
                  </div>
                </div>
                <button
                  type="button"
                  className="dt-action-btn dt-btn-blue"
                  onClick={() => go('receive-step2')}
                >
                  ✔ НАПРЕД КЪМ СТЪПКА 2 ➔
                </button>
              </div>
            )}
          </div>
        )}

        {screen === 'receive-step2' && (
          <div className="dt-panel">
            <div className="dt-step-header">
              <span className="dt-step-pill dt-pill-green">СТЪПКА 2 ОТ 2</span>
              <h2>📦 Снимай разтоварената стока</h2>
            </div>

            {!cargoCaptured ? (
              <div className="dt-split-layout">
                <CameraBox
                  mode="photo"
                  badgeText="📷 Снимка на палетите"
                  hint="Насочи към разтоварената стока"
                />
                <div className="dt-split-side">
                  <button
                    type="button"
                    className="dt-action-btn dt-btn-green"
                    onClick={() => {
                      playSound('scan');
                      setCargoCaptured(true);
                    }}
                  >
                    📸 СНИМАЙ СТОКАТА
                  </button>
                </div>
              </div>
            ) : (
              <div className="dt-question-fullscreen">
                <div className="dt-captured-mini">✔ Снимката на стоката е запазена</div>
                <h2 className="dt-big-question">Всичко ли е здраво и точно?</h2>
                <div className="dt-two-huge-choices">
                  <button
                    type="button"
                    className="dt-choice-huge dt-choice-ok"
                    onClick={() => {
                      playSound('success');
                      go('receive-done');
                    }}
                  >
                    <span className="dt-choice-icon">✅</span>
                    <span className="dt-choice-title">ДА – ВСИЧКО Е ТОЧНО</span>
                  </button>

                  <button
                    type="button"
                    className="dt-choice-huge dt-choice-err"
                    onClick={() => {
                      playSound('alert');
                      setDamageCaptured(false);
                      go('receive-damage');
                    }}
                  >
                    <span className="dt-choice-icon">⚠️</span>
                    <span className="dt-choice-title">НЕ – ИМА ЩЕТА ИЛИ ЛИПСА</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {screen === 'receive-damage' && (
          <div className="dt-panel">
            <div className="dt-step-header">
              <span className="dt-step-pill dt-pill-red">ЩЕТА ИЛИ ЛИПСА</span>
              <h2>⚠️ Снимай повредената стока отблизо</h2>
            </div>

            {!damageCaptured ? (
              <div className="dt-split-layout">
                <CameraBox
                  mode="photo"
                  badgeText="⚠️ Снимка на щетата"
                  hint="Снимай скъсания палет или липсата"
                />
                <div className="dt-split-side">
                  <button
                    type="button"
                    className="dt-action-btn dt-btn-red"
                    onClick={() => {
                      playSound('alert');
                      setDamageCaptured(true);
                    }}
                  >
                    📸 СНИМАЙ ЩЕТАТА И ЗАПИШИ
                  </button>
                </div>
              </div>
            ) : (
              <div className="dt-done-card dt-done-warn">
                <div className="dt-done-check">⚠️</div>
                <h2>ЩЕТАТА Е ЗАПИСАНА!</h2>
                <p className="dt-done-lead">Снимките са изпратени автоматично.</p>
                <button type="button" className="dt-action-btn dt-btn-blue" onClick={resetToHome}>
                  ⬅ КЪМ НАЧАЛО
                </button>
              </div>
            )}
          </div>
        )}

        {screen === 'receive-done' && (
          <div className="dt-done-card">
            <div className="dt-done-check">✅</div>
            <h2>ДОСТАВКАТА Е ПРИЕТА!</h2>
            <p className="dt-done-lead">Разписката и снимката на палетите са запазени.</p>
            <button type="button" className="dt-action-btn dt-btn-blue" onClick={resetToHome}>
              ⬅ КЪМ НАЧАЛО
            </button>
          </div>
        )}

        {/* ==================== SCENARIO 2: ISSUE & HANDOVER (6 COLORFUL TILES) ==================== */}
        {screen === 'issue-menu' && (
          <div className="dt-panel">
            <div className="dt-step-header">
              <span className="dt-step-pill dt-pill-blue">ПРЕДАВАНЕ ОТ СКЛАД</span>
              <h2>Избери какво предаваш:</h2>
            </div>

            <div className="dt-tiles-grid">
              <button type="button" className="dt-tile dt-tile-blue" onClick={() => go('machines-qr')}>
                <span className="dt-tile-icon-circle dt-bg-blue">🛠️</span>
                <span className="dt-tile-title">Машини и Техника</span>
                <span className="dt-tile-sub">1. QR Код ➔ 2. Карта на човека</span>
              </button>

              <button type="button" className="dt-tile dt-tile-green" onClick={() => go('materials')}>
                <span className="dt-tile-icon-circle dt-bg-green">🧱</span>
                <span className="dt-tile-title">Материали</span>
                <span className="dt-tile-sub">1. Бройки ➔ 2. Карта на човека</span>
              </button>

              <button type="button" className="dt-tile dt-tile-amber" onClick={() => go('transfer')}>
                <span className="dt-tile-icon-circle dt-bg-amber">🚚</span>
                <span className="dt-tile-title">Трансфер</span>
                <span className="dt-tile-sub">1. Бележка ➔ 2. Натоварен бус</span>
              </button>

              <button type="button" className="dt-tile dt-tile-teal" onClick={() => go('scrap')}>
                <span className="dt-tile-icon-circle dt-bg-teal">♻️</span>
                <span className="dt-tile-title">Скрап (Желязо)</span>
                <span className="dt-tile-sub">Снимай кош и камион</span>
              </button>

              <button type="button" className="dt-tile dt-tile-purple" onClick={() => go('formwork')}>
                <span className="dt-tile-icon-circle dt-bg-purple">🏗️</span>
                <span className="dt-tile-title">Кофраж и Скеле</span>
                <span className="dt-tile-sub">1. Бройки ➔ 2. Карта на човека</span>
              </button>

              <button type="button" className="dt-tile dt-tile-red" onClick={() => go('waste')}>
                <span className="dt-tile-icon-circle dt-bg-red">⚠️</span>
                <span className="dt-tile-title">Брак / Щета</span>
                <span className="dt-tile-sub">Повреден материал</span>
              </button>
            </div>
          </div>
        )}

        {/* ==================== TILE 1: MACHINES & MECHANIZATION (QR + NFC) ==================== */}
        {screen === 'machines-qr' && (
          <div className="dt-panel">
            <div className="dt-step-header">
              <span className="dt-step-pill dt-pill-blue">СТЪПКА 1 ОТ 3 · МАШИНА</span>
              <h2>🛠️ Сканирай QR кода върху машината</h2>
            </div>

            <div className="dt-split-layout">
              <CameraBox
                mode="qr"
                badgeText="🔍 QR Скенер"
                hint="Насочи камерата към QR стикера на машината"
              />
              <div className="dt-split-side">
                <button
                  type="button"
                  className="dt-action-btn dt-btn-blue"
                  onClick={() => {
                    playSound('scan');
                    go('machines-passport');
                  }}
                >
                  🎯 СКАНИРАЙ QR КОД НА МАШИНАТА
                </button>
              </div>
            </div>
          </div>
        )}

        {screen === 'machines-passport' && (
          <div className="dt-panel">
            <div className="dt-step-header">
              <span className="dt-step-pill dt-pill-amber">СТЪПКА 2 ОТ 3 · КОЙ ВЗИМА МАШИНАТА?</span>
              <h2>🪪 Доближете картата на човека</h2>
            </div>

            <NfcReaderPrompt
              itemSummary="Перфоратор HILTI TE 70-ATC/AVR (Код: ART-HLT-0482)"
              onReadComplete={() => go('machines-nfc')}
            />
          </div>
        )}

        {screen === 'machines-nfc' && (
          <div className="dt-panel">
            <div className="dt-step-header">
              <span className="dt-step-pill dt-pill-green">СТЪПКА 3 ОТ 3 · ПОТВЪРЖДЕНИЕ</span>
              <h2>✔ Картата е прочетена — Зачисляване на човека</h2>
            </div>

            <div className="dt-two-cards-row">
              <div className="dt-passport-card">
                <div className="dt-passport-kicker">МАШИНА</div>
                <h3 style={{ margin: '4px 0 6px' }}>🛠️ HILTI TE 70-ATC/AVR</h3>
                <div className="dt-passport-grid">
                  <div><span>Код:</span><b>ART-HLT-0482</b></div>
                  <div><span>Състояние:</span><b style={{ color: '#15803d' }}>🟢 Изправен</b></div>
                </div>
              </div>

              <div className="dt-passport-card dt-worker-card">
                <div className="dt-passport-kicker">✔ ПРОЧЕТЕНА NFC КАРТА НА ЧОВЕКА</div>
                <h3 style={{ margin: '4px 0 6px' }}>👷 Иван Димитров Петров</h3>
                <div className="dt-passport-grid">
                  <div><span>Бригада:</span><b>„Монолит Строй Груп“</b></div>
                  <div><span>NFC Бадж:</span><b>ID-884920</b></div>
                </div>
              </div>
            </div>

            <SignaturePad label="✍️ Подпис на Иван Петров с пръст на екрана" />

            <button
              type="button"
              className="dt-action-btn dt-btn-green"
              onClick={() => {
                playSound('success');
                go('machines-done');
              }}
            >
              ✅ ЗАЧИСЛИ МАШИНАТА НА ИВАН ПЕТРОВ
            </button>
          </div>
        )}

        {screen === 'machines-done' && (
          <div className="dt-done-card">
            <div className="dt-done-check">✅</div>
            <h2>МАШИНАТА Е ЗАЧИСЛЕНА НА ИВАН ПЕТРОВ!</h2>
            <p className="dt-done-lead">
              <b>HILTI TE 70-ATC/AVR</b> ➔ <b>Иван Димитров Петров</b> („Монолит Строй Груп“)
            </p>
            <button type="button" className="dt-action-btn dt-btn-blue" onClick={resetToHome}>
              ⬅ КЪМ НАЧАЛО
            </button>
          </div>
        )}

        {/* ==================== TILE 2: CONSTRUCTION MATERIALS ==================== */}
        {screen === 'materials' && (
          <div className="dt-panel">
            <div className="dt-step-header">
              <span className="dt-step-pill dt-pill-green">СТЪПКА 1 ОТ 3 · МАТЕРИАЛИ</span>
              <h2>🧱 Избери количество</h2>
            </div>

            <div className="dt-mat-list">
              {[
                { key: 'gk', icon: '🟦', name: 'Гипсокартон 12.5 мм', stock: '140 листа', unit: 'листа' },
                { key: 'glue', icon: '🪣', name: 'Лепило Baumit ProContact', stock: '85 торби', unit: 'торби' },
                { key: 'wool', icon: '🟨', name: 'Каменна вата 10 см', stock: '64 пакета', unit: 'пакета' },
                { key: 'foam', icon: '🧴', name: 'Монтажна пяна и дюбели', stock: '48 бр.', unit: 'бр.' },
              ].map((m) => (
                <div key={m.key} className="dt-mat-row">
                  <div className="dt-mat-info">
                    <div className="dt-mat-title">{m.icon} {m.name}</div>
                    <div className="dt-mat-stock">Налични: <b>{m.stock}</b></div>
                  </div>
                  <div className="dt-stepper">
                    <button
                      type="button"
                      onClick={() => setMatQty((p) => ({ ...p, [m.key]: Math.max(0, (p[m.key] || 0) - 5) }))}
                    >
                      −5
                    </button>
                    <button
                      type="button"
                      onClick={() => setMatQty((p) => ({ ...p, [m.key]: Math.max(0, (p[m.key] || 0) - 1) }))}
                    >
                      −
                    </button>
                    <span className="dt-stepper-val">
                      {matQty[m.key] || 0} <small>{m.unit}</small>
                    </span>
                    <button
                      type="button"
                      onClick={() => setMatQty((p) => ({ ...p, [m.key]: (p[m.key] || 0) + 1 }))}
                    >
                      +
                    </button>
                    <button
                      type="button"
                      onClick={() => setMatQty((p) => ({ ...p, [m.key]: (p[m.key] || 0) + 5 }))}
                    >
                      +5
                    </button>
                  </div>
                </div>
              ))}
            </div>

            <button
              type="button"
              className="dt-action-btn dt-btn-blue"
              onClick={() => {
                playSound('scan');
                go('materials-nfc-wait');
              }}
            >
              ✔ НАПРЕД ➔ ДОБЛИЖИ КАРТА НА ЧОВЕКА
            </button>
          </div>
        )}

        {screen === 'materials-nfc-wait' && (
          <div className="dt-panel">
            <div className="dt-step-header">
              <span className="dt-step-pill dt-pill-amber">СТЪПКА 2 ОТ 3 · КОЙ ВЗИМА МАТЕРИАЛИТЕ?</span>
              <h2>🪪 Доближете картата на човека</h2>
            </div>

            <NfcReaderPrompt
              itemSummary={`Гипсокартон (${matQty.gk || 0}), Лепило (${matQty.glue || 0}), Пяна (${matQty.foam || 0})`}
              onReadComplete={() => go('materials-nfc-confirm')}
            />
          </div>
        )}

        {screen === 'materials-nfc-confirm' && (
          <div className="dt-panel">
            <div className="dt-step-header">
              <span className="dt-step-pill dt-pill-green">СТЪПКА 3 ОТ 3 · ПОТВЪРЖДЕНИЕ</span>
              <h2>✔ Картата е прочетена — Зачисляване на материалите</h2>
            </div>

            <div className="dt-passport-card dt-worker-card">
              <div className="dt-passport-kicker">✔ ПРОЧЕТЕНА NFC КАРТА НА ЧОВЕКА</div>
              <h3 style={{ margin: '4px 0' }}>👷 Николай Георгиев — Бригада „Изотерм Билд“ (Етаж 4)</h3>
            </div>

            <SignaturePad label="✍️ Подпис на Николай Георгиев с пръст" />

            <button
              type="button"
              className="dt-action-btn dt-btn-green"
              onClick={() => {
                playSound('success');
                go('materials-done');
              }}
            >
              ✅ ЗАЧИСЛИ МАТЕРИАЛИТЕ НА НИКОЛАЙ ГЕОРГИЕВ
            </button>
          </div>
        )}

        {screen === 'materials-done' && (
          <div className="dt-done-card">
            <div className="dt-done-check">✅</div>
            <h2>МАТЕРИАЛИТЕ СА ЗАЧИСЛЕНИ!</h2>
            <p className="dt-done-lead">Получател: <b>Николай Георгиев</b> („Изотерм Билд“).</p>
            <button type="button" className="dt-action-btn dt-btn-blue" onClick={resetToHome}>
              ⬅ КЪМ НАЧАЛО
            </button>
          </div>
        )}

        {/* ==================== TILE 3: TRANSFER TO ANOTHER SITE ==================== */}
        {screen === 'transfer' && (
          <div className="dt-panel">
            <div className="dt-step-header">
              <span className="dt-step-pill dt-pill-amber">
                {!transferDocPhoto
                  ? 'СТЪПКА 1 ОТ 3 · БЕЛЕЖКА ЗА ТРАНСФЕР'
                  : !transferPhoto
                    ? 'СТЪПКА 2 ОТ 3 · НАТОВАРЕНА СТОКА'
                    : 'СТЪПКА 3 ОТ 3 · ПОТВЪРЖДЕНИЕ'}
              </span>
              <h2>
                {!transferDocPhoto
                  ? '📄 1. Избери обект и снимай предавателната бележка'
                  : !transferPhoto
                    ? `🚚 2. Снимай натоварената стока в буса за ${transferTarget}`
                    : `✍️ 3. Подпис на шофьора и изпращане към ${transferTarget}`}
              </h2>
            </div>

            {!transferDocPhoto ? (
              <>
                <div className="dt-target-grid">
                  {[
                    'Обект „Естир“',
                    'Обект „Евсевия“',
                    'Обект „Тавита“',
                    'Обект „Озарение“',
                    'Обект „Златен век“',
                    'Централен склад',
                  ].map((t) => (
                    <button
                      key={t}
                      type="button"
                      className={`dt-target-btn ${transferTarget === t ? 'active' : ''}`}
                      onClick={() => setTransferTarget(t)}
                    >
                      📍 {t}
                    </button>
                  ))}
                </div>

                <div className="dt-split-layout">
                  <CameraBox
                    mode="doc"
                    badgeText="✔ Фокус: ОТЛИЧЕН"
                    hint="Постави предавателната бележка / списъка на стоката в рамката"
                  />
                  <div className="dt-split-side">
                    <button
                      type="button"
                      className="dt-action-btn dt-btn-amber"
                      onClick={() => {
                        playSound('scan');
                        setTransferDocPhoto(true);
                      }}
                    >
                      📸 СНИМАЙ БЕЛЕЖКАТА ЗА ТРАНСФЕР
                    </button>
                  </div>
                </div>
              </>
            ) : !transferPhoto ? (
              <>
                <div className="dt-captured-mini">
                  ✔ Стъпка 1 готова: Заснета бележка със списъка на стоката за <b>{transferTarget}</b>
                </div>

                <div className="dt-split-layout">
                  <CameraBox
                    mode="photo"
                    badgeText={`📷 Бус за ${transferTarget}`}
                    hint="Снимай натоварената стока в буса"
                  />
                  <div className="dt-split-side">
                    <button
                      type="button"
                      className="dt-action-btn dt-btn-green"
                      onClick={() => {
                        playSound('scan');
                        setTransferPhoto(true);
                      }}
                    >
                      📸 СНИМАЙ НАТОВАРЕНАТА СТОКА
                    </button>
                  </div>
                </div>
              </>
            ) : (
              <>
                <div className="dt-captured-mini">
                  ✔ 1. Заснета предавателна бележка (списък на стоката)
                </div>
                <div className="dt-captured-mini">
                  ✔ 2. Заснета снимка на натоварения бус · Получател: <b>{transferTarget}</b>
                </div>
                <SignaturePad label="✍️ Подпис на шофьора" />
                <button
                  type="button"
                  className="dt-action-btn dt-btn-green"
                  onClick={() => {
                    playSound('success');
                    go('transfer-done');
                  }}
                >
                  ✅ ИЗПРАТИ КЪМ {transferTarget.toUpperCase()}
                </button>
              </>
            )}
          </div>
        )}

        {screen === 'transfer-done' && (
          <div className="dt-done-card">
            <div className="dt-done-check">🚚</div>
            <h2>ТРАНСФЕРЪТ Е ИЗПРАТЕН!</h2>
            <p className="dt-done-lead">
              Бележката и снимката на натоварената стока са изпратени към <b>{transferTarget}</b>.
            </p>
            <button type="button" className="dt-action-btn dt-btn-blue" onClick={resetToHome}>
              ⬅ КЪМ НАЧАЛО
            </button>
          </div>
        )}

        {/* ==================== TILE 4: SCRAP REMOVAL ==================== */}
        {screen === 'scrap' && (
          <div className="dt-panel">
            <div className="dt-step-header">
              <span className="dt-step-pill dt-pill-teal">ИЗВОЗВАНЕ НА СКРАП</span>
              <h2>♻️ Снимай коша отгоре и избери камион</h2>
            </div>

            {!scrapPhoto ? (
              <div className="dt-split-layout">
                <CameraBox
                  mode="photo"
                  badgeText="♻️ Снимка на коша"
                  hint="Снимай контейнера със скрап отгоре"
                />
                <div className="dt-split-side">
                  <button
                    type="button"
                    className="dt-action-btn dt-btn-green"
                    onClick={() => {
                      playSound('scan');
                      setScrapPhoto(true);
                    }}
                  >
                    📸 СНИМАЙ КОША
                  </button>
                </div>
              </div>
            ) : (
              <>
                <div className="dt-captured-mini">✔ Снимката на коша е запазена</div>
                <div className="dt-passport-card">
                  <div className="dt-passport-kicker">НОМЕР НА КАМИОНА</div>
                  <div className="dt-plate-row">
                    {['СВ 4821 КХ', 'СВ 9014 ВМ', 'СА 3310 ТТ'].map((pl) => (
                      <button
                        key={pl}
                        type="button"
                        className={`dt-plate-btn ${scrapPlate === pl ? 'active' : ''}`}
                        onClick={() => setScrapPlate(pl)}
                      >
                        🚛 {pl}
                      </button>
                    ))}
                  </div>
                </div>
                <button
                  type="button"
                  className="dt-action-btn dt-btn-green"
                  onClick={() => {
                    playSound('success');
                    go('scrap-done');
                  }}
                >
                  ✅ ЗАПИШИ И ПУСНИ КАМИОНА
                </button>
              </>
            )}
          </div>
        )}

        {screen === 'scrap-done' && (
          <div className="dt-done-card">
            <div className="dt-done-check">♻️</div>
            <h2>КАМИОНЪТ Е ЗАПИСАН!</h2>
            <p className="dt-done-lead">Рег. номер: <b>{scrapPlate}</b></p>
            <button type="button" className="dt-action-btn dt-btn-blue" onClick={resetToHome}>
              ⬅ КЪМ НАЧАЛО
            </button>
          </div>
        )}

        {/* ==================== TILE 5: FORMWORK & SCAFFOLDING ==================== */}
        {screen === 'formwork' && (
          <div className="dt-panel">
            <div className="dt-step-header">
              <span className="dt-step-pill dt-pill-purple">СТЪПКА 1 ОТ 3 · КОФРАЖ И СКЕЛЕ</span>
              <h2>🏗️ Избери бройки</h2>
            </div>

            <div className="dt-mat-list">
              {[
                { key: 'panels', icon: '🟧', name: 'Кофражни платна Doka', stock: '240 бр.', unit: 'бр.' },
                { key: 'props', icon: '🔩', name: 'Телескопични подпори (хирози)', stock: '480 бр.', unit: 'бр.' },
                { key: 'beams', icon: '🪵', name: 'Дървени греди (трегери) H20', stock: '310 бр.', unit: 'бр.' },
              ].map((m) => (
                <div key={m.key} className="dt-mat-row">
                  <div className="dt-mat-info">
                    <div className="dt-mat-title">{m.icon} {m.name}</div>
                    <div className="dt-mat-stock">Налични: <b>{m.stock}</b></div>
                  </div>
                  <div className="dt-stepper">
                    <button
                      type="button"
                      onClick={() => setFwQty((p) => ({ ...p, [m.key]: Math.max(0, (p[m.key] || 0) - 10) }))}
                    >
                      −10
                    </button>
                    <button
                      type="button"
                      onClick={() => setFwQty((p) => ({ ...p, [m.key]: Math.max(0, (p[m.key] || 0) - 1) }))}
                    >
                      −
                    </button>
                    <span className="dt-stepper-val">
                      {fwQty[m.key] || 0} <small>{m.unit}</small>
                    </span>
                    <button
                      type="button"
                      onClick={() => setFwQty((p) => ({ ...p, [m.key]: (p[m.key] || 0) + 1 }))}
                    >
                      +
                    </button>
                    <button
                      type="button"
                      onClick={() => setFwQty((p) => ({ ...p, [m.key]: (p[m.key] || 0) + 10 }))}
                    >
                      +10
                    </button>
                  </div>
                </div>
              ))}
            </div>

            <button
              type="button"
              className="dt-action-btn dt-btn-blue"
              onClick={() => {
                playSound('scan');
                go('formwork-nfc-wait');
              }}
            >
              ✔ НАПРЕД ➔ ДОБЛИЖИ КАРТА НА ЧОВЕКА
            </button>
          </div>
        )}

        {screen === 'formwork-nfc-wait' && (
          <div className="dt-panel">
            <div className="dt-step-header">
              <span className="dt-step-pill dt-pill-amber">СТЪПКА 2 ОТ 3 · КОЙ ВЗИМА КОФРАЖА?</span>
              <h2>🪪 Доближете картата на човека</h2>
            </div>

            <NfcReaderPrompt
              itemSummary={`Платна Doka (${fwQty.panels || 0} бр.), Подпори (${fwQty.props || 0} бр.), Греди (${fwQty.beams || 0} бр.)`}
              onReadComplete={() => go('formwork-nfc-confirm')}
            />
          </div>
        )}

        {screen === 'formwork-nfc-confirm' && (
          <div className="dt-panel">
            <div className="dt-step-header">
              <span className="dt-step-pill dt-pill-green">СТЪПКА 3 ОТ 3 · ПОТВЪРЖДЕНИЕ</span>
              <h2>✔ Картата е прочетена — Зачисляване на кофража</h2>
            </div>

            <div className="dt-passport-card dt-worker-card">
              <div className="dt-passport-kicker">✔ ПРОЧЕТЕНА NFC КАРТА НА ЧОВЕКА</div>
              <h3 style={{ margin: '4px 0' }}>👷 Иван Димитров Петров — „Монолит Строй Груп“</h3>
            </div>

            <SignaturePad label="✍️ Подпис на Иван Петров с пръст" />

            <button
              type="button"
              className="dt-action-btn dt-btn-green"
              onClick={() => {
                playSound('success');
                go('formwork-done');
              }}
            >
              ✅ ЗАЧИСЛИ КОФРАЖА НА ИВАН ПЕТРОВ
            </button>
          </div>
        )}

        {screen === 'formwork-done' && (
          <div className="dt-done-card">
            <div className="dt-done-check">🏗️</div>
            <h2>КОФРАЖЪТ Е ЗАЧИСЛЕН!</h2>
            <p className="dt-done-lead">Получател: <b>Иван Димитров Петров</b> („Монолит Строй Груп“).</p>
            <button type="button" className="dt-action-btn dt-btn-blue" onClick={resetToHome}>
              ⬅ КЪМ НАЧАЛО
            </button>
          </div>
        )}

        {/* ==================== TILE 6: WASTE / DAMAGED MATERIAL ==================== */}
        {screen === 'waste' && (
          <div className="dt-panel">
            <div className="dt-step-header">
              <span className="dt-step-pill dt-pill-red">БРАК И ЩЕТА</span>
              <h2>⚠️ Снимай материала и избери причина</h2>
            </div>

            {!wastePhoto ? (
              <div className="dt-split-layout">
                <CameraBox
                  mode="photo"
                  badgeText="⚠️ Снимка на брак"
                  hint="Снимай повредения материал"
                />
                <div className="dt-split-side">
                  <button
                    type="button"
                    className="dt-action-btn dt-btn-red"
                    onClick={() => {
                      playSound('alert');
                      setWastePhoto(true);
                    }}
                  >
                    📸 СНИМАЙ МАТЕРИАЛА
                  </button>
                </div>
              </div>
            ) : (
              <>
                <div className="dt-captured-mini">✔ Снимката е запазена</div>
                <div className="dt-two-huge-choices" style={{ marginTop: 8 }}>
                  <button
                    type="button"
                    className={`dt-choice-huge ${wasteReason === 'brigade' ? 'dt-choice-err' : ''}`}
                    onClick={() => setWasteReason('brigade')}
                  >
                    <span className="dt-choice-icon">👷</span>
                    <span className="dt-choice-title">ПО ВИНА НА БРИГАДА</span>
                  </button>
                  <button
                    type="button"
                    className={`dt-choice-huge ${wasteReason === 'weather' ? 'dt-choice-ok' : ''}`}
                    onClick={() => setWasteReason('weather')}
                  >
                    <span className="dt-choice-icon">🌧️</span>
                    <span className="dt-choice-title">ОТ ВРЕМЕТО / СКЛАД</span>
                  </button>
                </div>
                <button
                  type="button"
                  className="dt-action-btn dt-btn-green"
                  onClick={() => {
                    playSound('success');
                    go('waste-done');
                  }}
                >
                  ✅ ЗАПИШИ БРАК
                </button>
              </>
            )}
          </div>
        )}

        {screen === 'waste-done' && (
          <div className="dt-done-card">
            <div className="dt-done-check">✅</div>
            <h2>БРАКЪТ Е ЗАПИСАН!</h2>
            <p className="dt-done-lead">Снимката е запазена успешно.</p>
            <button type="button" className="dt-action-btn dt-btn-blue" onClick={resetToHome}>
              ⬅ КЪМ НАЧАЛО
            </button>
          </div>
        )}
      </main>
    </div>
  );
}
