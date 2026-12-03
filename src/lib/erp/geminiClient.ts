import type { ErpCompanyProfile, ErpMaterial, ErpSupplier, KssMappingKind } from './types';
import { resolveAiBriefingTargetTab, type ErpValidSubTabId } from './routing';
import { parseDateBgToIso } from './invoiceAiMapper';
import {
  extractSupplierRequisitesFromText,
  isBuyerOwnCompanyIdentity,
} from './supplierExtractor';

export const BGN_TO_EUR_RATE = 1.95583;
export const AI_CONFIDENCE_THRESHOLD = 92;

export type GeminiModelId = 'gemini-flash-latest' | 'gemini-2.5-flash' | 'gemini-2.5-pro';

export interface GeminiAiConfig {
  apiKey: string;
  model: GeminiModelId;
  enabled: boolean;
  customEndpoint?: string;
  updatedAt?: string;
}

export interface GeminiConnectionTestResult {
  ok: boolean;
  latencyMs: number;
  model: string;
  endpointLabel: string;
  replyText?: string;
  error?: string;
}

export interface AiParsedInvoiceLine {
  skuCode?: string;
  rawDescription: string;
  quantity: number;
  unit: string;
  unitPriceEur: number;
  originalUnitPrice?: number;
  originalCurrency?: 'EUR' | 'BGN';
  lineTotalEur: number;
  confidencePct: number;
}

export interface AiInvoiceParseResult {
  supplierName: string;
  supplierEik?: string;
  supplierVatNumber?: string;
  supplierAddress?: string;
  supplierMol?: string;
  supplierPhone?: string;
  supplierEmail?: string;
  supplierBankName?: string;
  supplierIban?: string;
  supplierBic?: string;
  explicitOrderNumber?: string;
  documentNumber?: string;
  documentDate?: string;
  siteCodeOrName?: string;
  warehouseCode?: string;
  currency: 'EUR' | 'BGN';
  convertedFromBgn: boolean;
  netAmountEur?: number;
  vatAmountEur?: number;
  grossAmountEur?: number;
  hasCertificate?: boolean;
  batchNo?: string;
  confidencePct: number;
  lowConfidenceWarning: boolean;
  model: string;
  notes?: string;
  items: AiParsedInvoiceLine[];
}

export interface AiOfferContractParseResult {
  title?: string;
  offerNumber?: string;
  supplierName?: string;
  supplierEik?: string;
  siteCodeOrName?: string;
  warehouseCode?: string;
  validUntil?: string;
  deliveryDays?: number;
  paymentTerms?: string;
  paymentTermsDays?: number;
  incoterms?: string;
  advancePct?: number;
  retentionPct?: number;
  retroBonusPct?: number;
  currency: 'EUR' | 'BGN';
  convertedFromBgn: boolean;
  confidencePct: number;
  lowConfidenceWarning: boolean;
  model: string;
  notes?: string;
  items: AiParsedInvoiceLine[];
}

export interface AiKssMappingSuggestion {
  mappingKind: KssMappingKind;
  recommendedMaterialId?: string;
  recommendedSkuCode?: string;
  conversionFactor: number;
  serviceUnitPriceEur?: number;
  confidencePct: number;
  lowConfidenceWarning: boolean;
  rationaleBg: string;
  model: string;
}

export interface AiBriefingItem {
  title: string;
  detail: string;
  amountEur?: number;
  targetTab?: ErpValidSubTabId;
  actionLabel?: string;
  ownerRole?: string;
}

export interface AiOkdBriefingResult {
  generatedAt: string;
  model: string;
  headline: string;
  totalAmountAtRiskEur: number;
  criticalRisks: AiBriefingItem[];
  savingsOpportunities: AiBriefingItem[];
  priorityActions: AiBriefingItem[];
}

const LOCAL_STORAGE_KEY = 'arteks_erp_gemini_ai_config_v1';

export const DEFAULT_GEMINI_CONFIG: GeminiAiConfig = {
  apiKey: '',
  model: 'gemini-2.5-flash',
  enabled: true,
  customEndpoint: '',
};

function canUseBrowserStorage(): boolean {
  return typeof window !== 'undefined' && typeof window.localStorage !== 'undefined';
}

function normalizeGeminiModel(raw?: string): GeminiModelId {
  if (raw === 'gemini-flash-latest') return 'gemini-flash-latest';
  if (raw === 'gemini-2.5-pro') return 'gemini-2.5-pro';
  return 'gemini-2.5-flash';
}

export function readLocalGeminiConfig(): GeminiAiConfig {
  if (!canUseBrowserStorage()) return { ...DEFAULT_GEMINI_CONFIG };
  try {
    const raw = window.localStorage.getItem(LOCAL_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_GEMINI_CONFIG };
    const parsed = JSON.parse(raw) as Partial<GeminiAiConfig>;
    return {
      apiKey: typeof parsed.apiKey === 'string' ? parsed.apiKey.trim() : '',
      model: normalizeGeminiModel(parsed.model),
      enabled: parsed.enabled !== false,
      customEndpoint: typeof parsed.customEndpoint === 'string' ? parsed.customEndpoint.trim() : '',
      updatedAt: parsed.updatedAt,
    };
  } catch {
    return { ...DEFAULT_GEMINI_CONFIG };
  }
}

export function writeLocalGeminiConfig(cfg: GeminiAiConfig): void {
  if (!canUseBrowserStorage()) return;
  try {
    if (!cfg.apiKey.trim()) {
      window.localStorage.removeItem(LOCAL_STORAGE_KEY);
      return;
    }
    window.localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(cfg));
  } catch {
    // Ignore private-mode storage errors
  }
}

/**
 * Loads Gemini AI config from owner-only Firestore doc users/{uid}/erp_meta/ai_config,
 * falling back cleanly to browser localStorage in demo / offline mode.
 */
export async function loadGeminiConfig(uid?: string): Promise<GeminiAiConfig> {
  const localCfg = readLocalGeminiConfig();
  if (!uid) return localCfg;
  try {
    const [{ doc, getDoc }, { db }] = await Promise.all([
      import('firebase/firestore'),
      import('../firebase'),
    ]);
    if (!db) return localCfg;
    const snap = await getDoc(doc(db, 'users', uid, 'erp_meta', 'ai_config'));
    if (!snap.exists()) return localCfg;
    const data = snap.data() as Partial<GeminiAiConfig>;
    const merged: GeminiAiConfig = {
      apiKey: typeof data.apiKey === 'string' ? data.apiKey.trim() : localCfg.apiKey,
      model: normalizeGeminiModel(data.model || localCfg.model),
      enabled: data.enabled !== false,
      customEndpoint:
        typeof data.customEndpoint === 'string' ? data.customEndpoint.trim() : localCfg.customEndpoint || '',
      updatedAt: data.updatedAt,
    };
    writeLocalGeminiConfig(merged);
    return merged;
  } catch {
    return localCfg;
  }
}

export async function saveGeminiConfig(uid: string | undefined, config: GeminiAiConfig): Promise<GeminiAiConfig> {
  const clean: GeminiAiConfig = {
    apiKey: config.apiKey.trim(),
    model: normalizeGeminiModel(config.model),
    enabled: config.enabled !== false,
    customEndpoint: config.customEndpoint?.trim() || '',
    updatedAt: new Date().toISOString(),
  };
  writeLocalGeminiConfig(clean);
  if (uid) {
    try {
      const [{ doc, setDoc }, { db }] = await Promise.all([
        import('firebase/firestore'),
        import('../firebase'),
      ]);
      if (db) {
        await setDoc(doc(db, 'users', uid, 'erp_meta', 'ai_config'), clean, { merge: true });
      }
    } catch {
      // Keeps localStorage config when running in demo/offline without Firestore permissions
    }
  }
  return clean;
}

export async function clearGeminiConfig(uid?: string): Promise<void> {
  if (canUseBrowserStorage()) {
    try {
      window.localStorage.removeItem(LOCAL_STORAGE_KEY);
    } catch {
      // ignore
    }
  }
  if (uid) {
    try {
      const [{ deleteDoc, doc }, { db }] = await Promise.all([
        import('firebase/firestore'),
        import('../firebase'),
      ]);
      if (db) {
        await deleteDoc(doc(db, 'users', uid, 'erp_meta', 'ai_config'));
      }
    } catch {
      // ignore
    }
  }
}

export function isGeminiConfigured(cfg: GeminiAiConfig | null | undefined): boolean {
  return Boolean(cfg && cfg.enabled && cfg.apiKey && cfg.apiKey.trim().length >= 10);
}

/**
 * Resolves the appropriate Gemini REST endpoint chain.
 * - Custom endpoint overrides auto-detection (supports `{model}` placeholder).
 * - Google Cloud / Vertex AI Express auth keys starting with `AQ.` try:
 *   1. aiplatform.googleapis.com for the selected model
 *   2. generativelanguage.googleapis.com for the selected model
 *   3. automatic fallback to `gemini-flash-latest` on generativelanguage.googleapis.com & aiplatform.googleapis.com
 *      if the selected model returns HTTP 404 (so AQ. keys work out-of-the-box without a custom endpoint).
 * - Standard AI Studio keys (`AIza...`) try generativelanguage.googleapis.com first, with automatic
 *   `gemini-flash-latest` fallback on 404.
 */
export function resolveGeminiEndpoints(
  cfg: GeminiAiConfig
): Array<{ url: string; label: string; model?: GeminiModelId }> {
  const model: GeminiModelId = normalizeGeminiModel(cfg.model);
  const custom = cfg.customEndpoint?.trim();
  if (custom) {
    return [{ url: custom.replace(/\{model\}/g, model), label: 'Персонализиран ендпойнт', model }];
  }
  const genLang = {
    url: `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
    label: 'Gemini API (generativelanguage)',
    model,
  };
  const vertexExpress = {
    url: `https://aiplatform.googleapis.com/v1/publishers/google/models/${model}:generateContent`,
    label: 'Vertex AI Express (aiplatform)',
    model,
  };
  const genLangLatestFallback = {
    url: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-flash-latest:generateContent',
    label: 'Gemini API · gemini-flash-latest (авто-резервен)',
    model: 'gemini-flash-latest' as GeminiModelId,
  };
  const vertexLatestFallback = {
    url: 'https://aiplatform.googleapis.com/v1/publishers/google/models/gemini-flash-latest:generateContent',
    label: 'Vertex AI Express · gemini-flash-latest (авто-резервен)',
    model: 'gemini-flash-latest' as GeminiModelId,
  };

  if (cfg.apiKey.trim().startsWith('AQ.')) {
    return model === 'gemini-flash-latest'
      ? [vertexExpress, genLang]
      : [vertexExpress, genLang, genLangLatestFallback, vertexLatestFallback];
  }
  return model === 'gemini-flash-latest'
    ? [genLang, vertexExpress]
    : [genLang, genLangLatestFallback, vertexExpress];
}

function translateHttpErrorBg(status: number, bodyText: string): string {
  const lower = bodyText.toLowerCase();
  if (status === 401) {
    return 'Невалиден или изтекъл Gemini API ключ (HTTP 401). Проверете ключа в Системни настройки.';
  }
  if (status === 403) {
    if (lower.includes('api_key_invalid') || lower.includes('invalid')) {
      return 'Отказан достъп: невалиден API ключ или липсващи права за модела (HTTP 403).';
    }
    return 'Отказан достъп от Google API (HTTP 403). Проверете ограниченията на ключа (HTTP referrer / Vertex AI / Generative Language API).';
  }
  if (status === 429) {
    return 'Достигнат е лимитът на заявките към Gemini API (HTTP 429). Изчакайте кратко и опитайте отново.';
  }
  if (status === 404) {
    return 'Избраният AI модел или ендпойнт не е наличен за този ключ (HTTP 404).';
  }
  return `Грешка при връзка с Gemini API (HTTP ${status}). ${bodyText.slice(0, 140)}`;
}

function extractJsonText(rawReply: string): string {
  const trimmed = rawReply.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced && fenced[1]) return fenced[1].trim();
  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    return trimmed.slice(firstBrace, lastBrace + 1);
  }
  return trimmed;
}

export async function callGeminiJson<T>(
  cfg: GeminiAiConfig,
  parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }>,
  opts?: { fetchImpl?: typeof fetch; timeoutMs?: number }
): Promise<{ data: T; latencyMs: number; endpointLabel: string; model: string }> {
  if (!isGeminiConfigured(cfg)) {
    throw new Error('Gemini AI не е конфигуриран. Въведете API ключ в Системни настройки.');
  }

  const fetchFn = opts?.fetchImpl || globalThis.fetch;
  if (typeof fetchFn !== 'function') {
    throw new Error('Мрежовият клиент (fetch) не е наличен в текущата среда.');
  }

  const endpoints = resolveGeminiEndpoints(cfg);
  const body = JSON.stringify({
    contents: [
      {
        role: 'user',
        parts,
      },
    ],
    generationConfig: {
      responseMimeType: 'application/json',
      temperature: 0.1,
      maxOutputTokens: 8192,
    },
  });

  let lastError: Error | null = null;
  const started = Date.now();

  for (let i = 0; i < endpoints.length; i += 1) {
    const ep = endpoints[i];
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer =
      controller && (opts?.timeoutMs ?? 45000) > 0
        ? setTimeout(() => controller.abort(), opts?.timeoutMs ?? 45000)
        : null;

    try {
      const resp = await fetchFn(ep.url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': cfg.apiKey.trim(),
        },
        body,
        signal: controller?.signal,
      });

      if (timer) clearTimeout(timer);

      if (!resp.ok) {
        const errText = await resp.text().catch(() => '');
        lastError = new Error(translateHttpErrorBg(resp.status, errText));
        // If there is a fallback endpoint (e.g. AQ key vs AIza endpoint mismatch), retry once on 400/401/403/404
        if (i + 1 < endpoints.length && [400, 401, 403, 404].includes(resp.status)) {
          continue;
        }
        throw lastError;
      }

      const json = (await resp.json()) as {
        candidates?: Array<{
          content?: { parts?: Array<{ text?: string }> };
        }>;
      };
      const textOut =
        json.candidates?.[0]?.content?.parts
          ?.map((p) => p.text || '')
          .join('\n')
          .trim() || '';

      if (!textOut) {
        throw new Error('Gemini върна празен отговор. Опитайте отново с по-ясен файл.');
      }

      const cleanJson = extractJsonText(textOut);
      const parsed = JSON.parse(cleanJson) as T;
      return {
        data: parsed,
        latencyMs: Math.max(1, Date.now() - started),
        endpointLabel: ep.label,
        model: ep.model || cfg.model,
      };
    } catch (err) {
      if (timer) clearTimeout(timer);
      if (err instanceof Error && err.name === 'AbortError') {
        lastError = new Error('Заявката към Gemini AI изтече (timeout). Проверете интернет връзката.');
      } else if (err instanceof TypeError && /fetch|network|cors/i.test(err.message)) {
        lastError = new Error(
          'Мрежова или CORS грешка при заявка към Google API. Проверете връзката и ограниченията на ключа.'
        );
      } else if (err instanceof Error) {
        lastError = err;
      } else {
        lastError = new Error('Неочаквана грешка при връзка с Gemini AI.');
      }
      if (i + 1 < endpoints.length) {
        continue;
      }
      throw lastError;
    }
  }

  throw lastError || new Error('Неуспешна връзка с Gemini AI.');
}

export async function testGeminiConnection(
  cfg: GeminiAiConfig,
  fetchImpl?: typeof fetch
): Promise<GeminiConnectionTestResult> {
  const started = Date.now();
  try {
    const res = await callGeminiJson<{ status: string; message?: string }>(
      cfg,
      [
        {
          text: 'Отговори единствено с валиден JSON: {"status":"ok","message":"Връзката с Gemini AI е успешна."}',
        },
      ],
      { fetchImpl, timeoutMs: 20000 }
    );
    return {
      ok: true,
      latencyMs: res.latencyMs,
      model: res.model,
      endpointLabel: res.endpointLabel,
      replyText: res.data?.message || 'Връзката с Gemini AI е активна.',
    };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Math.max(1, Date.now() - started),
      model: cfg.model,
      endpointLabel: resolveGeminiEndpoints(cfg)[0]?.label || 'Gemini API',
      error: err instanceof Error ? err.message : 'Грешка при тест на връзката.',
    };
  }
}

export async function fileToBase64(file: File): Promise<{ base64: string; mimeType: string }> {
  const buf = await file.arrayBuffer();
  const bytes = new Uint8Array(buf);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  const base64 =
    typeof btoa === 'function'
      ? btoa(binary)
      : Buffer.from(buf).toString('base64');
  const mimeType =
    file.type || (file.name.toLowerCase().endsWith('.pdf') ? 'application/pdf' : 'image/jpeg');
  return { base64, mimeType };
}

export async function urlToBase64(
  url: string,
  fileName: string
): Promise<{ base64: string; mimeType: string }> {
  if (url.startsWith('data:')) {
    const commaIdx = url.indexOf(',');
    if (commaIdx > 0) {
      const header = url.slice(5, commaIdx);
      const mimeMatch = header.match(/^([^;]+)/);
      const mimeType =
        mimeMatch?.[1] ||
        (fileName.toLowerCase().endsWith('.pdf') ? 'application/pdf' : 'image/jpeg');
      return {
        base64: url.slice(commaIdx + 1),
        mimeType,
      };
    }
  }
  const resp = await fetch(url);
  if (!resp.ok) {
    throw new Error('Неуспешно зареждане на прикачения файл за AI анализ.');
  }
  const blob = await resp.blob();
  const buf = await blob.arrayBuffer();
  const bytes = new Uint8Array(buf);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  const base64 =
    typeof btoa === 'function'
      ? btoa(binary)
      : Buffer.from(buf).toString('base64');
  const mimeType =
    blob.type || (fileName.toLowerCase().endsWith('.pdf') ? 'application/pdf' : 'image/jpeg');
  return { base64, mimeType };
}

function round2(n: number): number {
  return Number((Number.isFinite(n) ? n : 0).toFixed(2));
}

function normalizeCurrency(raw?: string): 'EUR' | 'BGN' {
  const s = String(raw || '').toUpperCase();
  if (s.includes('BGN') || s.includes('ЛВ') || s.includes('LEV')) return 'BGN';
  return 'EUR';
}

/* ============================================================================
 * AI FUNCTION 1: SCANNED INVOICE & DELIVERY RECEIPT PARSING (HUMAN-IN-THE-LOOP)
 * ========================================================================== */
export async function aiAnalyzeInvoiceOrReceipt(opts: {
  config: GeminiAiConfig;
  fileBase64?: string;
  mimeType?: string;
  fileName?: string;
  textHint?: string;
  materials: ErpMaterial[];
  suppliers: ErpSupplier[];
  companyProfile?: Partial<ErpCompanyProfile>;
  fetchImpl?: typeof fetch;
}): Promise<AiInvoiceParseResult> {
  const catalogSummary = opts.materials
    .filter((m) => !m.archived)
    .slice(0, 60)
    .map((m) => `${m.code}: ${m.name} (${m.unit})`)
    .join('\n');
  const supplierSummary = opts.suppliers
    .filter((s) => !s.archived)
    .slice(0, 30)
    .map((s) => `${s.name} (ЕИК ${s.eik})`)
    .join(', ');

  const buyerNameLabel = opts.companyProfile?.legalName || '„АРТЕКС ИНЖЕНЕРИНГ“ АД';
  const buyerEikLabel = opts.companyProfile?.eik || '121011576';

  const prompt = `Ти си експертен счетоводен и строителен AI анализатор за ARTEKS ERP (България).
Разчети ВСИЧКИ СТРАНИЦИ на прикачения документ (входяща фактура или стокова разписка, вкл. многостранични PDF фактури с 20+ или 50+ позиции) и върни САМО валиден JSON обект със следната структура:
{
  "supplierName": "Точно име на ДОСТАВЧИКА / ИЗДАТЕЛЯ на фактурата (НИКОГА на ПОЛУЧАТЕЛЯ ${buyerNameLabel}!)",
  "supplierEik": "ЕИК на ДОСТАВЧИКА (само 9 или 13 цифри, без интервали; НИКОГА ЕИК ${buyerEikLabel} на получателя!)",
  "supplierVatNumber": "ИД № по ЗДДС на ДОСТАВЧИКА (напр. BG831924394), ако има",
  "supplierAddress": "Адрес по регистрация / управление на ДОСТАВЧИКА от фактурата, ако има",
  "supplierMol": "МОЛ / управител на ДОСТАВЧИКА от блока Доставчик, ако има",
  "supplierPhone": "Телефон на ДОСТАВЧИКА, ако има",
  "supplierEmail": "Имейл на ДОСТАВЧИКА, ако има",
  "supplierBankName": "Банка на ДОСТАВЧИКА (вкл. от банковото каре в долната част на фактурата), ако има",
  "supplierIban": "IBAN на ДОСТАВЧИКА без интервали (вкл. от банковото каре за плащане), ако има",
  "supplierBic": "BIC на банката на ДОСТАВЧИКА, ако има",
  "explicitOrderNumber": "Попълни САМО ако в документа изрично е вписан номер на наша поръчка (напр. ПОР-...), иначе празен низ \"\"",
  "documentNumber": "Номер на фактурата/разписката със запазени водещи нули (НИКОГА не слагай ЕИК/БУЛСТАТ за номер на документ!)",
  "documentDate": "Дата на документа във формат YYYY-MM-DD",
  "siteCodeOrName": "Попълни САМО ако в самия документ изрично е посочен конкретен строителен обект за доставка. Ако пише само адрес на управление на купувача без конкретен обект, върни празен низ \"\"!",
  "warehouseCode": "Попълни САМО ако в документа изрично е посочен код на наш склад, иначе празен низ \"\"!",
  "currency": "EUR или BGN",
  "netAmount": число (данъчна основа без ДДС от рекапитулацията на фактурата, ако има),
  "vatAmount": число (ДДС сума от рекапитулацията, ако има),
  "grossAmount": число (обща сума за плащане с ДДС, ако има),
  "hasCertificate": true/false,
  "batchNo": "Партиден номер ако има",
  "confidencePct": 0-100,
  "notes": "Кратък коментар на български за неясноти или липсващи данни",
  "items": [
    {
      "skuCode": "Точният артикулен/доставчиков код от колоната Код/Ном.№ на документа, ако има (напр. код на доставчика или ARM-0001)",
      "rawDescription": "Точното пълно описание на артикула или услугата от документа (вкл. транспортни услуги, марки, размери, класове B500B/B500C и диаметри Ф12/Ф16)",
      "quantity": число,
      "unit": "точната мярка от документа (бр., м², м³, т, кг, л.м., торба, палет, ролка, курс, усл.)",
      "unitPrice": число (единична цена без ДДС във валутата на документа с пълна точност),
      "lineTotal": число (стойност на реда без ДДС във валутата на документа),
      "confidencePct": 0-100
    }
  ]
}
КРИТИЧНО ЗА ДОСТАВЧИКА СРЕЩУ ПОЛУЧАТЕЛЯ: В българските фактури вляво често стои ПОЛУЧАТЕЛ (${buyerNameLabel}, ЕИК ${buyerEikLabel}), а вдясно стои ДОСТАВЧИК (издателят на фактурата). Извлечи ВСИЧКИ реквизити (име, ЕИК, ИД № по ЗДДС, адрес, МОЛ, телефон, имейл, банка и IBAN) ЕДИНСТВЕНО от блока ДОСТАВЧИК и неговата банкова сметка!
Познати доставчици в справочника: ${supplierSummary || 'няма'} (ако доставчикът от фактурата НЕ е сред тях, върни реалното му име и всички негови реквизити от документа!).
Номенклатура (ориентир — спазвай ТОЧНО кодовете ARM-0001.. само ако съответстват, без да преименуваш чужди артикули или транспортни услуги):
${catalogSummary}
${opts.fileName ? `Име на файла: ${opts.fileName}` : ''}
${opts.textHint ? `Допълнителен текст/контекст: ${opts.textHint}` : ''}
ЗАДЪЛЖИТЕЛНО: Извлечи АБСОЛЮТНО ВСИЧКИ редове от всички страници на документа (от ред 1 до последния ред, включително транспортни услуги), без да пропускаш или обединяваш позиции! Никога не променяй диаметър Ф16 на Ф12 или B500B на B500C. Ако снимката е неясна, намали confidencePct под 92.`;

  const parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [
    { text: prompt },
  ];
  if (opts.fileBase64 && opts.mimeType) {
    parts.push({ inlineData: { mimeType: opts.mimeType, data: opts.fileBase64 } });
  }

  interface RawResp {
    supplierName?: string;
    supplierEik?: string;
    supplierVatNumber?: string;
    supplierAddress?: string;
    supplierMol?: string;
    supplierPhone?: string;
    supplierEmail?: string;
    supplierBankName?: string;
    supplierIban?: string;
    supplierBic?: string;
    explicitOrderNumber?: string;
    documentNumber?: string;
    documentDate?: string;
    siteCodeOrName?: string;
    warehouseCode?: string;
    currency?: string;
    netAmount?: number;
    vatAmount?: number;
    grossAmount?: number;
    hasCertificate?: boolean;
    batchNo?: string;
    confidencePct?: number;
    notes?: string;
    items?: Array<{
      skuCode?: string;
      code?: string;
      rawDescription?: string;
      quantity?: number;
      unit?: string;
      unitPrice?: number;
      unitPriceEur?: number;
      lineTotal?: number;
      lineTotalEur?: number;
      confidencePct?: number;
    }>;
  }

  const res = await callGeminiJson<RawResp>(opts.config, parts, {
    fetchImpl: opts.fetchImpl,
    timeoutMs: 90000,
  });
  const raw = res.data || {};
  const curr = normalizeCurrency(raw.currency);
  const convertedFromBgn = curr === 'BGN';

  const items: AiParsedInvoiceLine[] = (raw.items || [])
    .filter((it) => it && String(it.rawDescription || it.skuCode || it.code || '').trim().length > 0)
    .map((it) => {
      const qty = Math.max(0.001, Number(it.quantity || 1));
      const origPrice = Math.max(0, Number(it.unitPrice ?? it.unitPriceEur ?? 0));
      const eurPrice = convertedFromBgn
        ? round2(origPrice / BGN_TO_EUR_RATE)
        : Number((Number.isFinite(origPrice) ? origPrice : 0).toFixed(4));
      const rawLineTotal = Number(it.lineTotal ?? it.lineTotalEur ?? 0);
      const eurExplicitLineTotal =
        rawLineTotal > 0
          ? convertedFromBgn
            ? round2(rawLineTotal / BGN_TO_EUR_RATE)
            : round2(rawLineTotal)
          : 0;
      const computedLineTotal = round2(qty * eurPrice);
      const finalLineTotalEur =
        eurExplicitLineTotal > 0 && Math.abs(eurExplicitLineTotal - computedLineTotal) <= 0.05
          ? eurExplicitLineTotal
          : computedLineTotal;
      const skuCode = String(it.skuCode || it.code || '').trim() || undefined;
      return {
        skuCode,
        rawDescription: String(it.rawDescription || skuCode || '').trim(),
        quantity: Number(qty.toFixed(3)),
        unit: String(it.unit || 'бр.').trim(),
        unitPriceEur: eurPrice,
        originalUnitPrice: origPrice,
        originalCurrency: curr,
        lineTotalEur: finalLineTotalEur,
        confidencePct: Math.min(100, Math.max(10, Math.round(Number(it.confidencePct ?? raw.confidencePct ?? 88)))),
      };
    });

  const avgItemConf =
    items.length > 0
      ? Math.round(items.reduce((s, x) => s + x.confidencePct, 0) / items.length)
      : 80;
  const confidencePct = Math.min(
    100,
    Math.max(10, Math.round(Number(raw.confidencePct ?? avgItemConf)))
  );

  const hintSupplier = opts.textHint
    ? extractSupplierRequisitesFromText(opts.textHint, [], opts.companyProfile)
    : {};

  const rawReturnedBuyer = isBuyerOwnCompanyIdentity(
    {
      name: raw.supplierName,
      eik: raw.supplierEik,
      vatNumber: raw.supplierVatNumber,
      iban: raw.supplierIban,
    },
    opts.companyProfile
  );

  const safeSupName = (
    !rawReturnedBuyer && raw.supplierName ? String(raw.supplierName).trim() : hintSupplier.supplierName || ''
  ).trim();
  const safeSupEikRaw =
    !rawReturnedBuyer && raw.supplierEik ? String(raw.supplierEik).trim() : hintSupplier.supplierEik;
  const cleanEikDigits = (safeSupEikRaw || '').replace(/^BG\s*/i, '').replace(/\D/g, '');
  const safeVatRaw =
    !rawReturnedBuyer && raw.supplierVatNumber
      ? String(raw.supplierVatNumber).replace(/\s+/g, '').toUpperCase()
      : hintSupplier.supplierVatNumber || (cleanEikDigits ? `BG${cleanEikDigits}` : undefined);
  const safeIbanRaw =
    !rawReturnedBuyer && raw.supplierIban
      ? String(raw.supplierIban).replace(/\s+/g, '').toUpperCase()
      : hintSupplier.supplierIban;
  const safeBicRaw =
    !rawReturnedBuyer && raw.supplierBic
      ? String(raw.supplierBic).replace(/\s+/g, '').toUpperCase()
      : hintSupplier.supplierBic;

  const buyerEikDigits = (opts.companyProfile?.eik || '121011576').replace(/\D/g, '');
  const rawDocNum = raw.documentNumber ? String(raw.documentNumber).trim() : undefined;
  const safeDocNum =
    rawDocNum &&
    (!cleanEikDigits || rawDocNum.replace(/\D/g, '') !== cleanEikDigits) &&
    rawDocNum.replace(/\D/g, '') !== buyerEikDigits &&
    !/^(?:BG)?\d{9}$/i.test(rawDocNum)
      ? rawDocNum
      : undefined;

  const normalizedDocDate = raw.documentDate
    ? parseDateBgToIso(String(raw.documentDate)) || String(raw.documentDate).trim()
    : undefined;

  const toEurOpt = (val?: number) => {
    if (val === undefined || val === null || !Number.isFinite(Number(val))) return undefined;
    const n = Number(val);
    if (n <= 0) return undefined;
    return convertedFromBgn ? round2(n / BGN_TO_EUR_RATE) : round2(n);
  };

  return {
    supplierName: safeSupName,
    supplierEik: safeSupEikRaw || undefined,
    supplierVatNumber: safeVatRaw || undefined,
    supplierAddress:
      (!rawReturnedBuyer && raw.supplierAddress ? String(raw.supplierAddress).trim() : undefined) ||
      hintSupplier.supplierAddress,
    supplierMol:
      (!rawReturnedBuyer && raw.supplierMol ? String(raw.supplierMol).trim() : undefined) ||
      hintSupplier.supplierMol,
    supplierPhone:
      (!rawReturnedBuyer && raw.supplierPhone ? String(raw.supplierPhone).trim() : undefined) ||
      hintSupplier.supplierPhone,
    supplierEmail:
      (!rawReturnedBuyer && raw.supplierEmail ? String(raw.supplierEmail).trim() : undefined) ||
      hintSupplier.supplierEmail,
    supplierBankName:
      (!rawReturnedBuyer && raw.supplierBankName ? String(raw.supplierBankName).trim() : undefined) ||
      hintSupplier.supplierBankName,
    supplierIban: safeIbanRaw || undefined,
    supplierBic: safeBicRaw || undefined,
    explicitOrderNumber: raw.explicitOrderNumber ? String(raw.explicitOrderNumber).trim() : undefined,
    documentNumber: safeDocNum,
    documentDate: normalizedDocDate,
    siteCodeOrName: raw.siteCodeOrName ? String(raw.siteCodeOrName).trim() : undefined,
    warehouseCode: raw.warehouseCode ? String(raw.warehouseCode).trim() : undefined,
    currency: curr,
    convertedFromBgn,
    netAmountEur: toEurOpt(raw.netAmount),
    vatAmountEur: toEurOpt(raw.vatAmount),
    grossAmountEur: toEurOpt(raw.grossAmount),
    hasCertificate: Boolean(raw.hasCertificate),
    batchNo: raw.batchNo ? String(raw.batchNo).trim() : undefined,
    confidencePct,
    lowConfidenceWarning: confidencePct < AI_CONFIDENCE_THRESHOLD,
    model: res.model,
    notes: raw.notes
      ? `${raw.notes}${convertedFromBgn ? ' (Конвертирано автоматично от BGN в EUR по курс 1.95583.)' : ''}`
      : convertedFromBgn
        ? 'Цените в документа са в BGN и са конвертирани автоматично в EUR (курс 1.95583).'
        : undefined,
    items,
  };
}

/* ============================================================================
 * AI FUNCTION 2: SCANNED OFFER / CONTRACT PARSER (FEEDS INTO offerMatcher.ts)
 * ========================================================================== */
export async function aiAnalyzeOfferOrContract(opts: {
  config: GeminiAiConfig;
  fileBase64?: string;
  mimeType?: string;
  fileName?: string;
  textHint?: string;
  materials: ErpMaterial[];
  fetchImpl?: typeof fetch;
}): Promise<AiOfferContractParseResult> {
  const catalogSummary = opts.materials
    .filter((m) => !m.archived)
    .slice(0, 60)
    .map((m) => `${m.code}: ${m.name} (${m.unit})`)
    .join('\n');

  const prompt = `Ти си AI специалист по строителни доставки за ARTEKS ERP.
Разчети прикачения файл (оферта от доставчик или рамков договор) и върни САМО валиден JSON обект:
{
  "title": "Предмет или заглавие на офертата/договора (НИКОГА не слагай ЕИК в заглавието като номер на оферта!)",
  "offerNumber": "Реалният номер на офертата/договора (напр. ОФ-2026-045) — НИКОГА не взимай 9-цифрения ЕИК/БУЛСТАТ за номер на оферта!",
  "supplierName": "Име на доставчика",
  "supplierEik": "ЕИК на доставчика (само 9 цифри, отделно от номера на офертата)",
  "siteCodeOrName": "Строителен обект от документа, ако има (напр. OBJ-003, Сграда Авигея, Златен Век)",
  "warehouseCode": "Склад от документа, ако има (напр. WH-003, WH-CS)",
  "validUntil": "YYYY-MM-DD ако е посочено",
  "deliveryDays": число дни за доставка (ако е посочено),
  "paymentTerms": "текстово описание на срока на плащане (напр. 30 дни след доставка)",
  "paymentTermsDays": число дни,
  "incoterms": "условия на доставка (напр. DDP обект София)",
  "advancePct": процент аванс (число),
  "retentionPct": процент гаранционна удръжка (число),
  "retroBonusPct": процент годишен ретро-бонус (число),
  "currency": "EUR или BGN",
  "confidencePct": 0-100,
  "notes": "Кратко резюме на важни клаузи на български",
  "items": [
    {
      "skuCode": "Точният артикулен/каталожен код от документа, ако е изписан (напр. ARM-0001, ARM-0002, ELK-0001)",
      "rawDescription": "Точно описание на артикула от офертата (запази класа стомана B500B/B500C и диаметъра Ф12/Ф16 точно както са!)",
      "quantity": число,
      "unit": "мярка",
      "unitPrice": число (единична цена без ДДС във валутата на документа),
      "confidencePct": 0-100
    }
  ]
}
Каталог за ориентир (спазвай 1:1 кодовете ARM-0001, ARM-0002 и т.н.):
${catalogSummary}
${opts.fileName ? `Име на файла: ${opts.fileName}` : ''}
${opts.textHint ? `Текстови данни:\n${opts.textHint}` : ''}`;

  const parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [
    { text: prompt },
  ];
  if (opts.fileBase64 && opts.mimeType) {
    parts.push({ inlineData: { mimeType: opts.mimeType, data: opts.fileBase64 } });
  }

  interface RawOfferResp {
    title?: string;
    offerNumber?: string;
    supplierName?: string;
    supplierEik?: string;
    siteCodeOrName?: string;
    warehouseCode?: string;
    validUntil?: string;
    deliveryDays?: number;
    paymentTerms?: string;
    paymentTermsDays?: number;
    incoterms?: string;
    advancePct?: number;
    retentionPct?: number;
    retroBonusPct?: number;
    currency?: string;
    confidencePct?: number;
    notes?: string;
    items?: Array<{
      skuCode?: string;
      code?: string;
      rawDescription?: string;
      quantity?: number;
      unit?: string;
      unitPrice?: number;
      confidencePct?: number;
    }>;
  }

  const res = await callGeminiJson<RawOfferResp>(opts.config, parts, { fetchImpl: opts.fetchImpl });
  const raw = res.data || {};
  const curr = normalizeCurrency(raw.currency);
  const convertedFromBgn = curr === 'BGN';

  const items: AiParsedInvoiceLine[] = (raw.items || [])
    .filter(
      (it) =>
        it &&
        String(it.rawDescription || it.skuCode || it.code || '').trim().length > 0 &&
        Number(it.unitPrice || 0) > 0
    )
    .map((it) => {
      const qty = Math.max(0.001, Number(it.quantity || 1));
      const origPrice = Number(it.unitPrice || 0);
      const eurPrice = convertedFromBgn ? round2(origPrice / BGN_TO_EUR_RATE) : round2(origPrice);
      const skuCode = String(it.skuCode || it.code || '').trim() || undefined;
      return {
        skuCode,
        rawDescription: String(it.rawDescription || skuCode || '').trim(),
        quantity: Number(qty.toFixed(3)),
        unit: String(it.unit || 'бр.').trim(),
        unitPriceEur: eurPrice,
        originalUnitPrice: origPrice,
        originalCurrency: curr,
        lineTotalEur: round2(qty * eurPrice),
        confidencePct: Math.min(100, Math.max(10, Math.round(Number(it.confidencePct ?? raw.confidencePct ?? 88)))),
      };
    });

  const confidencePct = Math.min(100, Math.max(10, Math.round(Number(raw.confidencePct ?? 90))));
  const eikDigits = (raw.supplierEik || '').replace(/\D/g, '');
  const rawOfferNum = raw.offerNumber?.trim();
  const safeOfferNumber =
    rawOfferNum &&
    (!eikDigits || rawOfferNum.replace(/\D/g, '') !== eikDigits) &&
    !/^(?:BG)?\d{9}$/i.test(rawOfferNum)
      ? rawOfferNum
      : undefined;

  return {
    title: raw.title?.trim() || undefined,
    offerNumber: safeOfferNumber,
    supplierName: raw.supplierName?.trim() || undefined,
    supplierEik: raw.supplierEik?.trim() || undefined,
    siteCodeOrName: raw.siteCodeOrName?.trim() || undefined,
    warehouseCode: raw.warehouseCode?.trim() || undefined,
    validUntil: raw.validUntil?.trim() || undefined,
    deliveryDays: raw.deliveryDays ? Number(raw.deliveryDays) : undefined,
    paymentTerms: raw.paymentTerms?.trim() || undefined,
    paymentTermsDays: raw.paymentTermsDays ? Number(raw.paymentTermsDays) : undefined,
    incoterms: raw.incoterms?.trim() || undefined,
    advancePct: raw.advancePct !== undefined ? Number(raw.advancePct) : undefined,
    retentionPct: raw.retentionPct !== undefined ? Number(raw.retentionPct) : undefined,
    retroBonusPct: raw.retroBonusPct !== undefined ? Number(raw.retroBonusPct) : undefined,
    currency: curr,
    convertedFromBgn,
    confidencePct,
    lowConfidenceWarning: confidencePct < AI_CONFIDENCE_THRESHOLD,
    model: res.model,
    notes: raw.notes?.trim() || undefined,
    items,
  };
}

/* ============================================================================
 * AI FUNCTION 3: KSS UNMAPPED ROW MAPPING ASSISTANT (ONLY SUGGESTS, NEVER SAVES)
 * ========================================================================== */
export async function aiSuggestKssMapping(opts: {
  config: GeminiAiConfig;
  rawDescription: string;
  rawUnit: string;
  rawQty: number;
  materials: ErpMaterial[];
  fetchImpl?: typeof fetch;
}): Promise<AiKssMappingSuggestion> {
  const activeMats = opts.materials.filter((m) => !m.archived);
  const catalogList = activeMats
    .map((m) => `${m.id} | ${m.code} | ${m.name} | мярка: ${m.unit} | цена: ${m.unitPriceEur} EUR`)
    .join('\n');

  const prompt = `Ти си строителен инженер ПТО в ARTEKS ERP. Предложи свързване на сурова КСС позиция към номенклатурата.
Сурова КСС позиция: "${opts.rawDescription}"
Мярка в КСС: "${opts.rawUnit}", Количество: ${opts.rawQty}

Налична номенклатура (id | code | name | unit | price):
${catalogList}

Върни САМО валиден JSON обект:
{
  "mappingKind": "direct_sku" | "unit_conversion" | "bom_recipe" | "service_smr",
  "recommendedMaterialId": "MAT-XX (или празен низ при service_smr)",
  "recommendedSkuCode": "SKU код (или празен низ при service_smr)",
  "conversionFactor": число (напр. 1 при директно съответствие, 0.001 за кг->т, 0.55 за м²->торби),
  "serviceUnitPriceEur": число (само при service_smr, ориентировъчна цена за СМР услуга в EUR),
  "confidencePct": 0-100,
  "rationaleBg": "Кратка инженерна обосновка на български (1-2 изречения)"
}`;

  interface RawMapResp {
    mappingKind?: string;
    recommendedMaterialId?: string;
    recommendedSkuCode?: string;
    conversionFactor?: number;
    serviceUnitPriceEur?: number;
    confidencePct?: number;
    rationaleBg?: string;
  }

  const res = await callGeminiJson<RawMapResp>(opts.config, [{ text: prompt }], {
    fetchImpl: opts.fetchImpl,
  });
  const raw = res.data || {};
  const validKinds: KssMappingKind[] = ['direct_sku', 'unit_conversion', 'bom_recipe', 'service_smr'];
  const mappingKind: KssMappingKind = validKinds.includes(raw.mappingKind as KssMappingKind)
    ? (raw.mappingKind as KssMappingKind)
    : 'direct_sku';

  const matchedMat =
    mappingKind === 'service_smr'
      ? undefined
      : activeMats.find((m) => m.id === raw.recommendedMaterialId) ||
        activeMats.find(
          (m) =>
            raw.recommendedSkuCode &&
            m.code.toLowerCase() === String(raw.recommendedSkuCode).toLowerCase()
        );

  const confidencePct = Math.min(100, Math.max(10, Math.round(Number(raw.confidencePct ?? 86))));

  return {
    mappingKind,
    recommendedMaterialId: matchedMat?.id,
    recommendedSkuCode: matchedMat?.code,
    conversionFactor: Number(raw.conversionFactor) > 0 ? Number(raw.conversionFactor) : 1,
    serviceUnitPriceEur:
      mappingKind === 'service_smr'
        ? Math.max(1, round2(Number(raw.serviceUnitPriceEur || 85)))
        : undefined,
    confidencePct,
    lowConfidenceWarning: confidencePct < AI_CONFIDENCE_THRESHOLD,
    rationaleBg:
      raw.rationaleBg?.trim() ||
      (matchedMat
        ? `Препоръчан артикул ${matchedMat.name} (${matchedMat.code}) с коефициент ${raw.conversionFactor || 1}.`
        : 'Предложено класифициране като СМР услуга без складово изписване.'),
    model: res.model,
  };
}

/* ============================================================================
 * AI FUNCTION 4: OKD / CEO OPERATIONAL RISK BRIEFING & SAVINGS ANALYSIS
 * ========================================================================== */
export interface OkdBriefingInputSummary {
  siteScopeLabel: string;
  redKssCount: number;
  yellowKssCount: number;
  blockedInvoicesCount: number;
  blockedInvoicesTotalEur: number;
  unapprovedBankPaymentsCount: number;
  unapprovedBankTotalEur: number;
  freeBufferTotalEur: number;
  freeBufferItemsCount: number;
  radar14dItemsCount: number;
  openClaimsCount: number;
  openClaimsTotalEur: number;
  missingOriginalsOver3DaysCount: number;
  concreteRiskBatchesCount: number;
  topIssues: string[];
}

export async function aiGenerateOkdRiskBriefing(opts: {
  config: GeminiAiConfig;
  summary: OkdBriefingInputSummary;
  fetchImpl?: typeof fetch;
}): Promise<AiOkdBriefingResult> {
  const prompt = `Ти си AI съветник по оперативен контрол и финанси (ОКД) в строителната ERP система на АРТЕКС Инженеринг.
Анализирай реалната текуща сводка от базата и изготви кратък, ясен управленски брифинг на чист корпоративен български (без емоджита и без дълги тирета).

Текущи данни (${opts.summary.siteScopeLabel}):
${JSON.stringify(opts.summary, null, 2)}

Допустими targetTab кодове за навигация (използвай САМО от този списък):
- "ramp_claims" (Рекламации и брак)
- "rep_stock" (Наличности и Свободен буфер)
- "ramp_transfers" (Трансфери и връщания)
- "wh_invoices" (Входящи фактури и Заприхождаване)
- "rep_threeway" (Тройна сверка)
- "proc_bank" (Банкови плащания)
- "wh_kss" (КСС и Лимити по нива)
- "sch_timeline" (Линеен график и 14-дневен радар)
- "proc_requests" (Заявки от обекти)
- "proc_orders" (Поръчки)
- "con_concrete" (Бетон и Качество)
- "sub_act19" (Акт 19 и Подизпълнители)

Върни САМО валиден JSON обект:
{
  "headline": "Кратко заглавие с основната оценка за деня",
  "totalAmountAtRiskEur": число (сума под финансов риск в EUR),
  "criticalRisks": [
    { "title": "...", "detail": "...", "amountEur": число, "targetTab": "ramp_claims", "actionLabel": "Отвори рекламациите" }
  ],
  "savingsOpportunities": [
    { "title": "...", "detail": "...", "amountEur": число, "targetTab": "rep_stock", "actionLabel": "Провери буфера" }
  ],
  "priorityActions": [
    { "title": "...", "detail": "...", "ownerRole": "ОКД / Баер / Счетоводство", "targetTab": "wh_invoices", "actionLabel": "Отвори фактурите" }
  ]
}`;

  interface RawBriefingItem {
    title?: string;
    detail?: string;
    amountEur?: number;
    targetTab?: string;
    actionLabel?: string;
    ownerRole?: string;
  }

  interface RawBriefing {
    headline?: string;
    totalAmountAtRiskEur?: number;
    criticalRisks?: RawBriefingItem[];
    savingsOpportunities?: RawBriefingItem[];
    priorityActions?: RawBriefingItem[];
  }

  const normalizeItems = (list: RawBriefingItem[] | undefined, maxCount: number): AiBriefingItem[] => {
    if (!Array.isArray(list)) return [];
    return list
      .filter((it) => it && String(it.title || '').trim().length > 0)
      .slice(0, maxCount)
      .map((it) => ({
        title: String(it.title || '').trim(),
        detail: String(it.detail || '').trim(),
        amountEur:
          it.amountEur !== undefined && Number.isFinite(Number(it.amountEur))
            ? round2(Number(it.amountEur))
            : undefined,
        targetTab: resolveAiBriefingTargetTab(
          it.targetTab,
          `${it.title || ''} ${it.actionLabel || ''} ${it.detail || ''}`
        ),
        actionLabel: it.actionLabel?.trim() || undefined,
        ownerRole: it.ownerRole?.trim() || undefined,
      }));
  };

  const res = await callGeminiJson<RawBriefing>(opts.config, [{ text: prompt }], {
    fetchImpl: opts.fetchImpl,
  });
  const raw = res.data || {};

  return {
    generatedAt: new Date().toISOString(),
    model: res.model,
    headline: raw.headline?.trim() || 'Оперативен AI анализ на риска и възможностите за икономия',
    totalAmountAtRiskEur: round2(
      Number(
        raw.totalAmountAtRiskEur ??
          opts.summary.blockedInvoicesTotalEur +
            opts.summary.unapprovedBankTotalEur +
            opts.summary.openClaimsTotalEur
      )
    ),
    criticalRisks: normalizeItems(raw.criticalRisks, 5),
    savingsOpportunities: normalizeItems(raw.savingsOpportunities, 4),
    priorityActions: normalizeItems(raw.priorityActions, 5),
  };
}
