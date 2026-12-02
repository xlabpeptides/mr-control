'use client';
import { useEffect, useRef, useState } from 'react';
import type { Answer, Photo, Status } from '@/lib/types';
import { STATUS_META, type Question } from '@/lib/questions';
import { compressImage, evalQuestion } from '@/lib/report';
import { usePending, useOnline } from '@/lib/store';

interface SpeechRecognitionResultItem {
  transcript: string;
}
interface SpeechRecognitionResult {
  isFinal: boolean;
  0: SpeechRecognitionResultItem;
}
interface SpeechRecognitionEvent {
  results: {
    length: number;
    [index: number]: SpeechRecognitionResult;
  };
}
interface SpeechRecognitionErrorEvent {
  error: string;
}
interface SpeechRecognitionInstance {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((e: SpeechRecognitionEvent) => void) | null;
  onerror: ((e: SpeechRecognitionErrorEvent) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

const GEMINI_API_KEY = 'AIzaSyBBwQBeJwb67jClBvlrS0C7E2NuXH65Ufc';

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const res = String(reader.result || '');
      const comma = res.indexOf(',');
      resolve(comma >= 0 ? res.slice(comma + 1) : res);
    };
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

async function transcribeAudioWithAI(blob: Blob): Promise<string> {
  const b64 = await blobToBase64(blob);
  const rawMime = (blob.type || 'audio/mp4').split(';')[0].trim() || 'audio/mp4';
  const models = ['gemini-3.1-flash-lite', 'gemini-3-flash-preview'];

  for (const model of models) {
    try {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${GEMINI_API_KEY}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [
              {
                parts: [
                  {
                    text: 'Транскрибирай точно на български език какво се казва в този аудио запис (теренен одит на строителен обект/склад в Артекс). Върни САМО чистия транскрибиран текст на български, без кавички и без никакви обяснения. Ако няма никакъв говор, върни само думата ПРАЗНО.',
                  },
                  {
                    inlineData: {
                      mimeType: rawMime,
                      data: b64,
                    },
                  },
                ],
              },
            ],
          }),
        }
      );
      if (!res.ok) continue;
      const data = await res.json();
      const text = (data?.candidates?.[0]?.content?.parts?.[0]?.text ?? '').trim();
      if (text && text !== 'ПРАЗНО') {
        return text;
      }
      return '';
    } catch {
      // try next model
    }
  }
  throw new Error('transcribe-failed');
}

/* Auto-saving text field with Dual-Engine Bulgarian voice dictation:
   1. Calls navigator.mediaDevices.getUserMedia({ audio: true }) so iPhone/Android/Browser ALWAYS opens the native Microphone Permission prompt.
   2. Records audio via MediaRecorder + runs Web Speech API in parallel if supported.
   3. On stop, if Web Speech didn't produce text (e.g. iOS Safari / Home Screen PWA), transcribes the recorded audio in Bulgarian via Gemini Audio AI. */
export function Field(props: {
  value?: string; onCommit: (v: string) => void; placeholder?: string;
  multiline?: boolean; type?: string; label?: string; inputMode?: 'numeric' | 'tel' | 'text' | 'decimal';
}) {
  const { value, multiline, placeholder, type, label, inputMode } = props;
  const [draft, setDraft] = useState<string | null>(null);
  const [listening, setListening] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [micErr, setMicErr] = useState<string | null>(null);

  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const commitRef = useRef(props.onCommit);
  const lastCommitted = useRef(value ?? '');
  const latestValRef = useRef(value ?? '');
  const baseTextRef = useRef('');
  const webSpeechCapturedRef = useRef(false);
  const recRef = useRef<SpeechRecognitionInstance | null>(null);
  const mediaRecRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<BlobPart[]>([]);
  const inputElRef = useRef<HTMLTextAreaElement & HTMLInputElement>(null);

  useEffect(() => { commitRef.current = props.onCommit; });
  useEffect(() => {
    lastCommitted.current = value ?? '';
    if (draft === null) latestValRef.current = value ?? '';
  }, [value, draft]);
  useEffect(() => () => {
    clearTimeout(timer.current);
    try { recRef.current?.stop(); } catch { /* ignore */ }
    try { mediaRecRef.current?.stop(); } catch { /* ignore */ }
    streamRef.current?.getTracks().forEach((t) => t.stop());
  }, []);

  const v = draft ?? value ?? '';
  const showMic = Boolean(multiline || placeholder?.includes('🎙️')) && type !== 'tel' && inputMode !== 'numeric';

  const commit = (nv: string) => {
    clearTimeout(timer.current);
    if (nv !== lastCommitted.current) {
      lastCommitted.current = nv;
      commitRef.current(nv);
    }
  };
  const onChange = (nv: string) => {
    latestValRef.current = nv;
    setDraft(nv);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => commit(nv), 600);
  };

  const stopDictation = () => {
    try { recRef.current?.stop(); } catch { /* ignore */ }
    if (mediaRecRef.current && mediaRecRef.current.state !== 'inactive') {
      try { mediaRecRef.current.stop(); } catch { /* ignore */ }
    } else {
      streamRef.current?.getTracks().forEach((t) => t.stop());
      setListening(false);
      commit(latestValRef.current);
    }
  };

  const toggleDictation = async (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setMicErr(null);

    if (listening) {
      stopDictation();
      return;
    }

    if (!navigator.mediaDevices?.getUserMedia) {
      setMicErr('Браузърът не поддържа директен микрофон. Ползвай микрофона на клавиатурата си.');
      inputElRef.current?.focus();
      return;
    }

    baseTextRef.current = (draft ?? value ?? '').trim();
    webSpeechCapturedRef.current = false;
    chunksRef.current = [];

    // 1. Always request real microphone stream first — this opens the native OS/Browser "Allow Microphone" popup!
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
    } catch {
      setMicErr('Достъпът до микрофона е отказан. Натисни иконката до адреса горе в браузъра (🔒 / AA) и избери Микрофон: Разреши.');
      return;
    }

    setListening(true);

    // 2. Start MediaRecorder on the granted microphone stream (works on iPhone, iPad, Android, Desktop)
    try {
      const mimeType =
        typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported?.('audio/webm;codecs=opus')
          ? 'audio/webm;codecs=opus'
          : typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported?.('audio/mp4')
            ? 'audio/mp4'
            : '';
      const mr = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      mediaRecRef.current = mr;

      mr.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunksRef.current.push(ev.data);
      };

      mr.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        setListening(false);

        // If live Web Speech already captured the transcript, commit it right away
        if (webSpeechCapturedRef.current) {
          commit(latestValRef.current);
          return;
        }

        const blob = new Blob(chunksRef.current, { type: mr.mimeType || 'audio/mp4' });
        if (blob.size < 400) {
          return;
        }

        setTranscribing(true);
        try {
          const text = await transcribeAudioWithAI(blob);
          if (text) {
            const combined = [baseTextRef.current, text].filter(Boolean).join(' ');
            latestValRef.current = combined;
            setDraft(combined);
            commit(combined);
          }
        } catch {
          setMicErr('Не успях да разбера записа. Опитай отново.');
        } finally {
          setTranscribing(false);
        }
      };

      mr.start(250);
    } catch {
      // MediaRecorder fallback
    }

    // 3. Also run live Web Speech API in parallel where supported (e.g. Chrome) for instant live preview
    const w = window as unknown as {
      SpeechRecognition?: new () => SpeechRecognitionInstance;
      webkitSpeechRecognition?: new () => SpeechRecognitionInstance;
    };
    const SpeechRec = w.SpeechRecognition || w.webkitSpeechRecognition;
    if (SpeechRec) {
      try {
        const rec = new SpeechRec();
        recRef.current = rec;
        rec.lang = 'bg-BG';
        rec.continuous = true;
        rec.interimResults = true;

        rec.onresult = (ev: SpeechRecognitionEvent) => {
          let sessionText = '';
          for (let i = 0; i < ev.results.length; i++) {
            sessionText += ev.results[i]?.[0]?.transcript ?? '';
          }
          const cleanSession = sessionText.trim();
          if (cleanSession) {
            webSpeechCapturedRef.current = true;
            const combined = [baseTextRef.current, cleanSession].filter(Boolean).join(' ');
            latestValRef.current = combined;
            setDraft(combined);
            clearTimeout(timer.current);
            timer.current = setTimeout(() => commit(combined), 500);
          }
        };

        rec.onerror = () => {
          // Ignore WebSpeech errors (such as iOS service-not-allowed) because MediaRecorder is actively recording!
        };

        rec.start();
      } catch {
        // Ignore; MediaRecorder handles transcription on stop
      }
    }
  };

  const common = {
    value: v, placeholder,
    onFocus: () => { setDraft(value ?? ''); },
    onBlur: () => {
      if (!listening && !transcribing) {
        commit(v);
        setDraft(null);
      }
    },
  };
  return (
    <div className="field">
      {(label || showMic) && (
        <div className="field-head-row">
          {label ? <span className="field-label">{label}</span> : <span className="field-label">Бележка / Отговор</span>}
          {showMic && (
            <button
              type="button"
              disabled={transcribing}
              className={`mic-btn ${listening ? 'listening' : ''} ${transcribing ? 'transcribing' : ''}`}
              onClick={toggleDictation}
              title={listening ? 'Спри диктуването и запиши текста' : 'Диктувай с глас на български'}
            >
              <span className="mic-dot">{transcribing ? '⏳' : listening ? '⏹️' : '🎙️'}</span>
              <span>
                {transcribing
                  ? 'Записвам текста…'
                  : listening
                    ? 'Говори… (Натисни за Стоп)'
                    : 'Диктувай'}
              </span>
            </button>
          )}
        </div>
      )}
      <div className={`field-input-wrap ${listening ? 'is-listening' : ''}`}>
        {multiline
          ? <textarea ref={inputElRef} className="input textarea" rows={2} {...common} onChange={(e) => onChange(e.target.value)} />
          : <input ref={inputElRef} className="input" type={type ?? 'text'} inputMode={inputMode} {...common} onChange={(e) => onChange(e.target.value)} />}
      </div>
      {micErr && <small className="mic-err-msg">{micErr}</small>}
    </div>
  );
}

const ORDER: Status[] = ['yes', 'partial', 'no', 'problem'];

export function StatusButtons({ value, labels, onChange }: {
  value?: Status;
  labels?: Partial<Record<Status, string>>;
  onChange: (s: Status | null) => void;
}) {
  return (
    <div className="status-row">
      {ORDER.map((s) => (
        <button key={s} type="button"
          className={`status-btn ${STATUS_META[s].cls} ${value === s ? 'active' : ''}`}
          onClick={() => onChange(value === s ? null : s)}>
          <span>{labels?.[s] ?? STATUS_META[s].label}</span>
          <small className="status-risk-tag">Риск {STATUS_META[s].risk}%</small>
        </button>
      ))}
      <button
        type="button"
        className={`status-btn status-btn-na st-na ${value === 'na' ? 'active' : ''}`}
        onClick={() => onChange(value === 'na' ? null : 'na')}
      >
        <span>{labels?.na ?? '⚪ Неприложимо (Не се оценява на този етап / Централен склад)'}</span>
        <small className="status-risk-tag">Не влиза в % риск · Не се печата в PDF</small>
      </button>
    </div>
  );
}

export function Segmented<T extends string>({ options, value, onChange }: {
  options: { v: T; label: string; cls?: string }[]; value?: T; onChange: (v: T | null) => void;
}) {
  return (
    <div className="seg">
      {options.map((o) => (
        <button key={o.v} type="button" className={`seg-btn ${o.cls ?? ''} ${value === o.v ? 'active' : ''}`}
          onClick={() => onChange(value === o.v ? null : o.v)}>{o.label}</button>
      ))}
    </div>
  );
}

export function Stars({ value, onChange }: { value: number; onChange: (n: number) => void }) {
  return (
    <div className="stars">
      {[1, 2, 3, 4, 5].map((n) => (
        <button key={n} type="button" className={`star ${n <= value ? 'on' : ''}`}
          onClick={() => onChange(n === value ? 0 : n)} aria-label={`${n} звезди`}>★</button>
      ))}
    </div>
  );
}

export function PhotoStrip({ photos, onAdd, onDelete }: {
  photos: Photo[]; onAdd: (dataUrls: string[]) => void; onDelete: (id: string) => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<Photo | null>(null);
  const handle = async (files: FileList | null) => {
    if (!files?.length) return;
    setBusy(true);
    try { onAdd(await Promise.all(Array.from(files).map((f) => compressImage(f)))); }
    finally { setBusy(false); if (ref.current) ref.current.value = ''; }
  };
  return (
    <>
      <div className="photo-strip">
        <button type="button" className="photo-add" onClick={() => ref.current?.click()} disabled={busy}>
          {busy ? <span className="spinner" /> : <>📷<small>Снимка</small></>}
        </button>
        {photos.map((p) => (
          <button key={p.id} type="button" className="photo-thumb" onClick={() => setOpen(p)}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={p.data} alt="" />
          </button>
        ))}
        <input ref={ref} type="file" accept="image/*" multiple hidden onChange={(e) => handle(e.target.files)} />
      </div>
      {open && (
        <div className="lightbox" onClick={() => setOpen(null)}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={open.data} alt="" />
          <div className="lightbox-bar" onClick={(e) => e.stopPropagation()}>
            <span>{new Date(open.createdAt).toLocaleString('bg-BG')}</span>
            <button className="btn btn-danger" onClick={() => { if (confirm('Изтриване на снимката?')) { onDelete(open.id); setOpen(null); } }}>Изтрий</button>
            <button className="btn" onClick={() => setOpen(null)}>Затвори</button>
          </div>
        </div>
      )}
    </>
  );
}

export function QuestionCard({ index, q, answer, photos, onPatch, onAddPhotos, onDeletePhoto }: {
  index: number; q: Question; answer?: Answer; photos: Photo[];
  onPatch: (path: string, value: unknown) => void;
  onAddPhotos: (d: string[]) => void; onDeletePhoto: (id: string) => void;
}) {
  const ev = evalQuestion(q, answer);
  const cardCls = ev.isNa ? 'qcard-na' : ev.isProblem ? 'qcard-problem' : ev.isWarning ? 'qcard-partial' : ev.risk === 0 ? 'qcard-yes' : '';

  const pickChoice = (label: string, risk: 0 | 50 | 100) => {
    const active = answer?.choice === label;
    if (active) {
      onPatch('choice', null);
    } else {
      onPatch('choice', label);
      const mapped: Status = risk === 100 ? 'problem' : risk === 50 ? 'partial' : 'yes';
      onPatch('status', mapped);
    }
  };

  return (
    <article className={`qcard ${cardCls}`}>
      <div className="qhead">
        <span className="qnum">{index}</span>
        <p className="qtext">{q.text}</p>
        {ev.isNa ? (
          <span className="qrisk-pill na">⚪ Неприложимо · Скрито в PDF</span>
        ) : (
          ev.risk !== null && (
            <span className={`qrisk-pill ${ev.risk >= 75 ? 'crit' : ev.risk >= 40 ? 'med' : 'low'}`}>
              {ev.risk}% риск
            </span>
          )
        )}
      </div>
      <StatusButtons value={answer?.status} labels={q.buttons} onChange={(s) => onPatch('status', s)} />
      {!ev.isNa && q.choices && (
        <div className="subchoice-block">
          <span className="field-label">Конкретно състояние на място:</span>
          <div className="chips">
            {q.choices.map((c) => {
              const active = answer?.choice === c.label;
              const chipRiskCls = c.risk === 100 ? 'chip-red' : c.risk === 50 ? 'chip-amber' : 'chip-green';
              return (
                <button key={c.label} type="button" className={`chip ${chipRiskCls} ${active ? 'active' : ''}`}
                  onClick={() => pickChoice(c.label, c.risk)}>{c.label}</button>
              );
            })}
          </div>
        </div>
      )}
      {!ev.isNa && q.subChoices?.map((sc) => (
        <div key={sc.key} className="subchoice-block">
          <span className="field-label">{sc.label}:</span>
          <div className="chips">
            {sc.options.map((opt) => {
              const cur = answer?.sub?.[sc.key];
              const active = cur === opt.label;
              const chipRiskCls = opt.risk === 100 ? 'chip-red' : opt.risk === 50 ? 'chip-amber' : 'chip-green';
              return (
                <button key={opt.label} type="button" className={`chip ${chipRiskCls} ${active ? 'active' : ''}`}
                  onClick={() => onPatch(`sub.${sc.key}`, active ? null : opt.label)}>{opt.label}</button>
              );
            })}
          </div>
        </div>
      ))}
      {q.extra && (
        <div className="extra-row">
          {q.extra.map((e) => (
            <Field key={e.key} label={e.label} value={answer?.extra?.[e.key]} inputMode={e.type === 'number' ? 'numeric' : 'text'}
              onCommit={(v) => onPatch(`extra.${e.key}`, v)} />
          ))}
        </div>
      )}
      <Field multiline placeholder="🎙️ Бележка / отговор (диктувай с микрофона)…" value={answer?.note} onCommit={(v) => onPatch('note', v)} />
      <PhotoStrip photos={photos} onAdd={onAddPhotos} onDelete={onDeletePhoto} />
    </article>
  );
}

export function SaveIndicator() {
  const pending = usePending();
  const online = useOnline();
  if (!online) return <span className="save-ind off">● Офлайн{pending ? ` · ${pending} чакат` : ' · пази локално'}</span>;
  if (pending) return <span className="save-ind busy">● Записва…</span>;
  return <span className="save-ind ok">✓ Запазено</span>;
}

export function Progress({ pct }: { pct: number }) {
  return <div className="progress"><div className="progress-fill" style={{ width: `${pct}%` }} /></div>;
}

export function RiskBar({ pct }: { pct: number }) {
  const color = pct >= 75 ? '#ff4d4f' : pct >= 50 ? '#ff8a1f' : pct >= 25 ? '#f59e0b' : '#22c55e';
  return (
    <div className="progress">
      <div className="risk-fill" style={{ width: `${Math.max(4, pct)}%`, background: color }} />
    </div>
  );
}
