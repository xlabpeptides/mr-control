'use client';

import {
  buildMaterialComboboxOptions,
  ErpCombobox,
  ErpInlineAutocompletePortal,
  ErpUomQtyInput,
} from './ErpCombobox';
import React, { useMemo, useRef, useState } from 'react';
import { useErp } from '@/lib/erp/context';
import { defaultSiteIdForScope } from '@/lib/erp/catalog';
import {
  buildComparedOfferLine,
  computeOfferPriceComparisonSummary,
  DEMO_SUPPLIER_OFFER_TEXT,
  matchOfferLineToCatalog,
  parseOfferRowsFromText,
} from '@/lib/erp/offerMatcher';
import {
  aiAnalyzeOfferOrContract,
  fileToBase64,
  urlToBase64,
} from '@/lib/erp/geminiClient';
import { uploadErpEvidencePhoto } from '@/lib/erp/storage';
import type { ErpContract, ErpOfferLineItem } from '@/lib/erp/types';
import {
  ACCEPT_ALL_BUSINESS_DOCS,
  extractCleanDocumentNumber,
  readUniversalBusinessDocument,
  resolveSiteAndWarehouseFromText,
  selectSheetFromParsedDoc,
  type UniversalParsedDocument,
} from '@/lib/erp/universalDocReader';
import { useGeminiAiConfig } from './ErpAiComponents';
import {
  ErpIcon,
  fmtEur,
  fmtMaterialPackagingBadge,
  fmtUnitBg,
  fmtUnitPricePerUom,
} from './ErpIcons';
import { ErpUniversalDocViewer } from './ErpUniversalDocPreview';

interface AttachedScanFile {
  name: string;
  url: string;
  storagePath?: string;
  isPdf: boolean;
  uploadedToStorage?: boolean;
  file?: File;
  parsedDoc?: UniversalParsedDocument;
}

export interface ErpOfferContractWorkspaceProps {
  initialMode: 'offer' | 'contract';
  initialContractKind?: ErpContract['kind'];
  onBack: () => void;
}

export function ErpOfferContractWorkspace({
  initialMode,
  initialContractKind = 'supplier_framework',
  onBack,
}: ErpOfferContractWorkspaceProps) {
  const { state, storageUid, selectedSiteId, lockedSiteId, canSeePrices, effectiveUser, busy, runMutation, showToast } =
    useErp();

  const [mode, setMode] = useState<'offer' | 'contract'>(initialMode);
  const [activeTab, setActiveTab] = useState<'lines' | 'ai_parse' | 'scan'>('lines');

  const activeSites = useMemo(
    () => state.sites.filter((s) => !s.archived && (!lockedSiteId || s.id === lockedSiteId)),
    [state.sites, lockedSiteId]
  );
  const activeMaterials = useMemo(
    () => state.materials.filter((m) => !m.archived),
    [state.materials]
  );
  const defaultSiteId = lockedSiteId || defaultSiteIdForScope(selectedSiteId, state.sites);

  // Left Scan Pane state (Signed Contract PDF / Offer Scan) + Real Gemini AI parsing
  const { config: geminiConfig, isConfigured: geminiConfigured } = useGeminiAiConfig();
  const [scanPaneOpen, setScanPaneOpen] = useState<boolean>(false);
  const [headerCollapsed, setHeaderCollapsed] = useState<boolean>(false);
  const quickSearchAnchorRef = useRef<HTMLDivElement | null>(null);
  const [scanZoom, setScanZoom] = useState<number>(100);
  const [scanUploading, setScanUploading] = useState<boolean>(false);
  const [scanFiles, setScanFiles] = useState<AttachedScanFile[]>([]);
  const [activeScanIdx, setActiveScanIdx] = useState<number>(0);
  const [geminiParsing, setGeminiParsing] = useState<boolean>(false);
  const [geminiMeta, setGeminiMeta] = useState<{
    model: string;
    confidencePct: number;
    lowConfidenceWarning: boolean;
  } | null>(null);

  // Right-hand Catalog panel toggle (collapses left scan pane when opened)
  const [catalogOpen, setCatalogOpen] = useState<boolean>(false);
  const [catalogSearch, setCatalogSearch] = useState<string>('');
  const [catalogSel, setCatalogSel] = useState<Record<string, number>>({});

  // Shared header fields
  const [siteId, setSiteId] = useState<string>(defaultSiteId);
  const [supplierId, setSupplierId] = useState<string>(
    state.suppliers.find((s) => !s.archived)?.id || ''
  );
  const [subcontractorId, setSubcontractorId] = useState<string>(
    state.subcontractors.find((s) => !s.archived)?.id || ''
  );

  // Offer-specific fields
  const [offerTitle, setOfferTitle] = useState<string>('');
  const [offerValidUntil, setOfferValidUntil] = useState<string>('2026-12-31');
  const [offerIsClosed, setOfferIsClosed] = useState<boolean>(false);
  const [offerIsFramework, setOfferIsFramework] = useState<boolean>(true);
  const [offerOpeningDeadline, setOfferOpeningDeadline] = useState<string>('2026-12-05');
  const [offerDeliveryDays, setOfferDeliveryDays] = useState<string>('5');
  const [offerPaymentTerms, setOfferPaymentTerms] = useState<string>('30 дни след доставка');
  const [offerIncoterms, setOfferIncoterms] = useState<string>('До обект (вкл. транспорт)');
  const [offerContact, setOfferContact] = useState<string>('');
  const [offerNotes, setOfferNotes] = useState<string>('');

  // Contract-specific fields
  const [contractCode, setContractCode] = useState<string>('AUTO');
  const [contractKind, setContractKind] = useState<ErpContract['kind']>(initialContractKind);
  const [contractTitle, setContractTitle] = useState<string>('');
  const [contractStart, setContractStart] = useState<string>(new Date().toISOString().slice(0, 10));
  const [contractEnd, setContractEnd] = useState<string>('2027-12-31');
  const [contractTotalEur, setContractTotalEur] = useState<string>('');
  const [contractAdvancePct, setContractAdvancePct] = useState<string>('10');
  const [contractRetentionPct, setContractRetentionPct] = useState<string>(
    initialContractKind === 'subcontractor_act19' ? '5' : '0'
  );
  const [contractRetroBonusPct, setContractRetroBonusPct] = useState<string>('2.5');
  const [contractPayDays, setContractPayDays] = useState<string>('30');
  const [contractPenaltyPct, setContractPenaltyPct] = useState<string>('0.2');
  const [contractResponsible, setContractResponsible] = useState<string>(effectiveUser?.name || 'Администратор');
  const [contractSourceOfferId, setContractSourceOfferId] = useState<string>('');
  const [contractNotes, setContractNotes] = useState<string>('');

  // Multi-line rows with live active price comparison (used by BOTH Offer and Contract!)
  const [lines, setLines] = useState<ErpOfferLineItem[]>([]);
  const [quickSearch, setQuickSearch] = useState<string>('');
  const [showSuggestions, setShowSuggestions] = useState<boolean>(false);

  // AI Parser Tab state
  const [aiRawText, setAiRawText] = useState<string>('');
  const [aiCurrency, setAiCurrency] = useState<'EUR' | 'BGN'>('EUR');
  const [aiStatusNote, setAiStatusNote] = useState<string>('');

  const summary = useMemo(() => computeOfferPriceComparisonSummary(lines), [lines]);
  const computedContractTotal = useMemo(() => {
    const manual = Number(contractTotalEur || 0);
    if (manual > 0) return manual;
    return summary.totalOfferedEur;
  }, [contractTotalEur, summary.totalOfferedEur]);

  const activeScan = scanFiles[Math.min(activeScanIdx, Math.max(0, scanFiles.length - 1))] || null;
  const showLeftScan = scanPaneOpen && !catalogOpen;

  const searchSuggestions = useMemo(() => {
    const q = quickSearch.trim().toLowerCase();
    if (!q) return [];
    return activeMaterials
      .filter((m) => m.name.toLowerCase().includes(q) || m.code.toLowerCase().includes(q))
      .slice(0, 10);
  }, [quickSearch, activeMaterials]);

  const catalogList = useMemo(() => {
    const q = catalogSearch.trim().toLowerCase();
    return activeMaterials.filter(
      (m) => !q || m.name.toLowerCase().includes(q) || m.code.toLowerCase().includes(q)
    );
  }, [activeMaterials, catalogSearch]);

  const addMaterialLine = (materialId: string, qty = 10, customPrice?: number) => {
    const mat = activeMaterials.find((m) => m.id === materialId);
    if (!mat) return;
    setLines((prev) => {
      const existing = prev.find((l) => l.materialId === materialId);
      if (existing) {
        return prev.map((l) =>
          l.lineId === existing.lineId
            ? buildComparedOfferLine(state, {
                ...l,
                quantity: Number((l.quantity + qty).toFixed(3)),
              })
            : l
        );
      }
      return [
        ...prev,
        buildComparedOfferLine(state, {
          materialId: mat.id,
          quantity: qty,
          offeredUnitPriceEur: customPrice ?? mat.unitPriceEur,
        }),
      ];
    });
    setQuickSearch('');
    setShowSuggestions(false);
  };

  const updateLine = (
    lineId: string,
    patch: Partial<{ materialId: string; quantity: number; offeredUnitPriceEur: number; note: string }>
  ) => {
    setLines((prev) =>
      prev.map((l) => {
        if (l.lineId !== lineId) return l;
        return buildComparedOfferLine(state, {
          lineId: l.lineId,
          rawDescription: l.rawDescription,
          materialId: patch.materialId !== undefined ? patch.materialId || undefined : l.materialId,
          materialName: l.materialName,
          unit: l.unit,
          quantity: patch.quantity !== undefined ? patch.quantity : l.quantity,
          offeredUnitPriceEur:
            patch.offeredUnitPriceEur !== undefined
              ? patch.offeredUnitPriceEur
              : l.offeredUnitPriceEur,
          matchConfidence: patch.materialId ? 100 : l.matchConfidence,
          note: patch.note !== undefined ? patch.note : l.note,
        });
      })
    );
  };

  const applyParsedOfferDocument = (doc: UniversalParsedDocument) => {
    const meta = doc.extractedMeta;
    if (meta.matchedSupplierId) setSupplierId(meta.matchedSupplierId);
    if (meta.matchedSubcontractorId) setSubcontractorId(meta.matchedSubcontractorId);
    if (meta.matchedSiteId) setSiteId(meta.matchedSiteId);

    if (mode === 'offer') {
      if (!offerTitle.trim() && meta.docNumber) {
        setOfferTitle(`Оферта № ${meta.docNumber}`);
      }
      if (meta.validUntil) setOfferValidUntil(meta.validUntil);
      if (meta.deliveryDays) setOfferDeliveryDays(String(meta.deliveryDays));
      if (meta.paymentTerms) setOfferPaymentTerms(meta.paymentTerms);
      if (meta.incoterms) setOfferIncoterms(meta.incoterms);
    } else {
      if (!contractTitle.trim() && meta.docNumber) {
        setContractTitle(`Договор № ${meta.docNumber}`);
      }
      if (meta.validUntil) setContractEnd(meta.validUntil);
      if (meta.paymentTermsDays) setContractPayDays(String(meta.paymentTermsDays));
      if (meta.advancePct !== undefined) setContractAdvancePct(String(meta.advancePct));
      if (meta.retentionPct !== undefined) setContractRetentionPct(String(meta.retentionPct));
    }

    if (doc.extractedText) {
      setAiRawText(doc.extractedText);
    }

    if (doc.extractedLines.length > 0) {
      const compared: ErpOfferLineItem[] = doc.extractedLines.map((ln, idx) =>
        buildComparedOfferLine(state, {
          lineId: `UDR-${idx + 1}-${Date.now().toString(36).slice(-4)}`,
          rawDescription: ln.rawDescription,
          materialId: ln.matchedMaterialId,
          materialName: ln.matchedMaterialName || ln.rawDescription,
          unit: ln.matchedMaterialId
            ? state.materials.find((m) => m.id === ln.matchedMaterialId)?.unit || ln.unit
            : ln.unit,
          quantity: ln.quantity,
          offeredUnitPriceEur: ln.unitPriceEur,
          matchConfidence: ln.matchConfidence,
          note: ln.originalCurrency === 'BGN' ? `От ${ln.originalUnitPrice} лв.` : undefined,
        })
      );
      setLines(compared);
      const sum = computeOfferPriceComparisonSummary(compared);
      setAiStatusNote(
        `Разчетени ${compared.length} позиции от ${doc.fileName} (${compared.length - sum.unmatchedCount} свързани с каталога · икономия ${fmtEur(sum.netSavingsEur)})`
      );
      setActiveTab('lines');
      return compared.length;
    }
    return 0;
  };

  const handleSelectSheetInPreview = (nextSheetIdx: number) => {
    if (!activeScan?.parsedDoc) return;
    const nextDoc = selectSheetFromParsedDoc(activeScan.parsedDoc, nextSheetIdx, {
      materials: state.materials,
      kssMappingRules: state.kssMappingRules,
      suppliers: state.suppliers,
      subcontractors: state.subcontractors,
      sites: state.sites,
      warehouses: state.warehouses,
    });
    const safeIdx = Math.min(activeScanIdx, Math.max(0, scanFiles.length - 1));
    setScanFiles((prev) =>
      prev.map((sf, i) => (i === safeIdx ? { ...sf, parsedDoc: nextDoc } : sf))
    );
    const count = applyParsedOfferDocument(nextDoc);
    if (count > 0) {
      showToast(
        `Превключен лист „${nextDoc.sheets[nextSheetIdx]?.name || nextSheetIdx + 1}“ (${count} позиции).`,
        'ok'
      );
    }
  };

  const handleAttachScanFiles = async (fileList: FileList | File[] | null) => {
    const arr = fileList ? Array.from(fileList) : [];
    if (arr.length === 0) return;
    setScanUploading(true);
    const added: AttachedScanFile[] = [];
    const folder = mode === 'contract' ? 'contracts' : 'offers';
    let persistedCount = 0;
    let totalExtractedRows = 0;

    try {
      for (let i = 0; i < arr.length; i += 1) {
        const f = arr[i];
        const parsedDoc = await readUniversalBusinessDocument(f, {
          catalogContext: {
            materials: state.materials,
            kssMappingRules: state.kssMappingRules,
            suppliers: state.suppliers,
            subcontractors: state.subcontractors,
            sites: state.sites,
            warehouses: state.warehouses,
          },
        });
        const isPdf = parsedDoc.format === 'pdf';
        const isVisual = parsedDoc.format === 'pdf' || parsedDoc.format === 'image';
        let finalUrl = isVisual ? URL.createObjectURL(f) : '';
        let storagePath: string | undefined;
        let uploadedToStorage = false;

        if (storageUid && isVisual) {
          try {
            const uploaded = await uploadErpEvidencePhoto({ uid: storageUid, folder, file: f });
            finalUrl = uploaded.downloadUrl;
            storagePath = uploaded.storagePath;
            uploadedToStorage = true;
            persistedCount += 1;
          } catch {
            // Fallback to local object preview when running offline / without Storage auth
          }
        }
        if (i === 0) {
          totalExtractedRows = applyParsedOfferDocument(parsedDoc);
        }
        added.push({
          name: f.name,
          url: finalUrl,
          storagePath,
          isPdf,
          uploadedToStorage,
          file: f,
          parsedDoc,
        });
      }
      setScanFiles((prev) => {
        const nextIdx = prev.length;
        setActiveScanIdx(nextIdx);
        return [...prev, ...added];
      });
      setScanPaneOpen(true);
      setCatalogOpen(false);
      showToast(
        totalExtractedRows > 0
          ? `Файлът ${added[0].name} е зареден за преглед и са извлечени автоматично ${totalExtractedRows} позиции.`
          : persistedCount > 0
            ? `Качени ${persistedCount} файла постоянно в облачния архив.`
            : `Прикачени ${added.length} файла за преглед.`,
        'ok'
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Грешка при четене на документа.';
      showToast(msg, 'err');
    } finally {
      setScanUploading(false);
    }
  };

  const handleAiSpreadsheetUpload = async (file: File | undefined) => {
    if (!file) return;
    await handleAttachScanFiles([file]);
  };

  const handleRunAiTextParse = (textInput?: string) => {
    const src = (textInput ?? aiRawText).trim();
    if (!src) {
      showToast('Поставете текст или таблица с редове от офертата.', 'warn');
      return;
    }
    const parsed = parseOfferRowsFromText(src, state, aiCurrency);
    if (parsed.length === 0) {
      showToast('Не бяха открити редове с количество и цена. Използвайте формат: Материал; К-во; Мярка; Цена.', 'warn');
      return;
    }
    setLines(parsed);
    const sum = computeOfferPriceComparisonSummary(parsed);
    setAiStatusNote(
      `Разчетени ${parsed.length} позиции (${parsed.length - sum.unmatchedCount} свързани с каталога · ${sum.winningLinesCount} по-изгодни, ${sum.losingLinesCount} по-скъпи)`
    );
    setActiveTab('lines');
    showToast(`Разчетени ${parsed.length} позиции и съпоставени с действащата ценова листа.`, 'ok');
  };

  const handleRunGeminiScanParse = async () => {
    if (!geminiConfigured) {
      showToast(
        'Gemini AI не е конфигуриран. Добавете API ключ в „Системни настройки“ или използвайте Excel/CSV/текст.',
        'warn'
      );
      return;
    }
    if (!activeScan) {
      showToast('Първо качете сканиран PDF или снимка на офертата/договора в левия панел.', 'warn');
      return;
    }

    setGeminiParsing(true);
    try {
      const isVisual =
        !activeScan.parsedDoc ||
        activeScan.parsedDoc.format === 'pdf' ||
        activeScan.parsedDoc.format === 'image';
      const enc = isVisual
        ? activeScan.file
          ? await fileToBase64(activeScan.file)
          : await urlToBase64(activeScan.url, activeScan.name)
        : null;

      const res = await aiAnalyzeOfferOrContract({
        config: geminiConfig,
        fileBase64: enc?.base64,
        mimeType: enc?.mimeType,
        fileName: activeScan.name,
        textHint: activeScan.parsedDoc?.extractedText || undefined,
        materials: state.materials,
      });

      setGeminiMeta({
        model: res.model,
        confidencePct: res.confidencePct,
        lowConfidenceWarning: res.lowConfidenceWarning,
      });

      const cleanEik = (res.supplierEik || '').replace(/\D/g, '');
      if (cleanEik || res.supplierName) {
        const matchedSup = state.suppliers.find(
          (s) =>
            !s.archived &&
            ((cleanEik && s.eik.replace(/\D/g, '') === cleanEik) ||
              (res.supplierName &&
                (s.name.toLowerCase().includes(res.supplierName.toLowerCase()) ||
                  res.supplierName.toLowerCase().includes(s.name.toLowerCase()))))
        );
        if (matchedSup) setSupplierId(matchedSup.id);
      }

      const { matchedSite } = resolveSiteAndWarehouseFromText(
        [res.siteCodeOrName, res.warehouseCode, res.title, res.notes, activeScan.name]
          .filter(Boolean)
          .join(' '),
        state.sites,
        state.warehouses
      );
      if (matchedSite && (!lockedSiteId || lockedSiteId === matchedSite.id)) {
        setSiteId(matchedSite.id);
      }

      const resolvedOfferNumber =
        res.offerNumber ||
        extractCleanDocumentNumber(
          [res.title, res.notes].filter(Boolean).join(' '),
          cleanEik || undefined,
          activeScan.name
        );
      // Scrub EIK digits if AI accidentally placed them inside title
      const cleanedAiTitle = res.title
        ? res.title
            .replace(new RegExp(`\\b(?:BG)?${cleanEik || '999999999'}\\b`, 'gi'), '')
            .replace(/(?:еик|булстат)\s*[:.#№-]*\s*\d*/gi, '')
            .replace(/\s{2,}/g, ' ')
            .trim()
        : '';
      const finalDocLabel = resolvedOfferNumber
        ? cleanedAiTitle && !cleanedAiTitle.includes(resolvedOfferNumber)
          ? `Оферта № ${resolvedOfferNumber} · ${cleanedAiTitle}`
          : `Оферта № ${resolvedOfferNumber}`
        : cleanedAiTitle || activeScan.name.replace(/\.[a-z0-9]{2,5}$/i, '');

      if (mode === 'offer') {
        if (finalDocLabel) setOfferTitle(finalDocLabel);
        if (res.validUntil && /^\d{4}-\d{2}-\d{2}$/.test(res.validUntil)) setOfferValidUntil(res.validUntil);
        if (res.deliveryDays) setOfferDeliveryDays(String(res.deliveryDays));
        if (res.paymentTerms) setOfferPaymentTerms(res.paymentTerms);
        if (res.incoterms) setOfferIncoterms(res.incoterms);
        if (res.notes) setOfferNotes((prev) => prev || res.notes || '');
      } else {
        if (finalDocLabel) setContractTitle(finalDocLabel);
        if (res.validUntil && /^\d{4}-\d{2}-\d{2}$/.test(res.validUntil)) setContractEnd(res.validUntil);
        if (res.paymentTermsDays) setContractPayDays(String(res.paymentTermsDays));
        if (res.advancePct !== undefined) setContractAdvancePct(String(res.advancePct));
        if (res.retentionPct !== undefined) setContractRetentionPct(String(res.retentionPct));
        if (res.retroBonusPct !== undefined) setContractRetroBonusPct(String(res.retroBonusPct));
        if (res.notes) setContractNotes((prev) => prev || res.notes || '');
      }

      if (res.items.length > 0) {
        const compared: ErpOfferLineItem[] = res.items.map((it, idx) => {
          const match = matchOfferLineToCatalog(it.rawDescription, state, it.skuCode);
          const displayRaw = it.skuCode && !it.rawDescription.includes(it.skuCode)
            ? `${it.skuCode} · ${it.rawDescription}`
            : it.rawDescription;
          return buildComparedOfferLine(state, {
            lineId: `GAI-${idx + 1}-${Date.now().toString(36).slice(-4)}`,
            rawDescription: displayRaw,
            materialId: match.material?.id,
            materialName: match.material?.name || it.rawDescription,
            unit: match.material?.unit || it.unit,
            quantity: it.quantity,
            offeredUnitPriceEur: it.unitPriceEur,
            matchConfidence:
              match.confidence === 100
                ? 100
                : Math.min(it.confidencePct, match.confidence || it.confidencePct),
            note: it.originalCurrency === 'BGN' ? `От ${it.originalUnitPrice} лв.` : undefined,
          });
        });
        setLines(compared);
        const sum = computeOfferPriceComparisonSummary(compared);
        setAiStatusNote(
          `Gemini AI (${res.model}, точност ${res.confidencePct}%) разчете ${compared.length} позиции от ${activeScan.name}: ${sum.winningLinesCount} по-изгодни, ${sum.losingLinesCount} по-скъпи (${sum.netSavingsEur >= 0 ? 'икономия +' : 'оскъпяване '}${fmtEur(sum.netSavingsEur)}).`
        );
        setActiveTab('lines');
      } else {
        setAiStatusNote(
          `Gemini AI (${res.model}, точност ${res.confidencePct}%) извлече търговските условия от ${activeScan.name}. Прегледайте и допълнете редовете.`
        );
      }

      showToast(
        res.lowConfidenceWarning
          ? `AI разчитането завърши с ниска сигурност (${res.confidencePct}% < 92%). Проверете внимателно полетата преди запис.`
          : `Gemini AI разчете ${res.items.length} позиции (${res.confidencePct}% точност) и ги съпостави с ценовата листа.`,
        res.lowConfidenceWarning ? 'warn' : 'ok'
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Грешка при AI разчитане на сканирания файл.';
      showToast(msg, 'err');
    } finally {
      setGeminiParsing(false);
    }
  };

  const handleLoadFromExistingOffer = (offerId: string) => {
    setContractSourceOfferId(offerId);
    const off = state.offers.find((o) => o.id === offerId);
    if (!off) return;
    setSupplierId(off.supplierId);
    if (off.siteId) setSiteId(off.siteId);
    if (off.title) setContractTitle(`Рамков договор по ${off.code}: ${off.title}`);
    else setContractTitle(`Рамков договор по оферта ${off.code}`);
    if (off.items && off.items.length > 0) {
      setLines(
        off.items.map((it) =>
          buildComparedOfferLine(state, {
            materialId: it.materialId,
            materialName: it.materialName,
            unit: it.unit,
            quantity: it.quantity,
            offeredUnitPriceEur: it.offeredUnitPriceEur,
            note: it.note,
          })
        )
      );
    } else if (off.materialId) {
      setLines([
        buildComparedOfferLine(state, {
          materialId: off.materialId,
          quantity: 10,
          offeredUnitPriceEur: off.unitPriceEur,
        }),
      ]);
    }
    showToast(`Заредени позиции от оферта ${off.code}.`, 'ok');
  };

  const handleSave = async () => {
    if (mode === 'offer') {
      if (!supplierId) {
        showToast('Изберете доставчик.', 'warn');
        return;
      }
      if (lines.length === 0) {
        showToast('Добавете поне един артикул в офертата (ръчно, от каталога или чрез AI разчитане).', 'warn');
        return;
      }
      const res = await runMutation(
        (eng, rawCtx) => {
          const ctx = geminiMeta
            ? {
                ...rawCtx,
                aiAssisted: true,
                aiModel: geminiMeta.model,
                aiConfidencePct: geminiMeta.confidencePct,
              }
            : rawCtx;
          return eng.createOffer(ctx, {
            title:
              offerTitle.trim() ||
              `Оферта от ${state.suppliers.find((s) => s.id === supplierId)?.name || 'Доставчик'} (${lines.length} поз.)`,
            supplierId,
            siteId: siteId === 'all' ? undefined : siteId,
            materialId: lines[0]?.materialId || activeMaterials[0]?.id || 'MAT-01',
            unitPriceEur: lines[0]?.offeredUnitPriceEur || 1,
            items: lines,
            deliveryDays: Number(offerDeliveryDays || 0) || undefined,
            paymentTerms: offerPaymentTerms,
            incoterms: offerIncoterms,
            contactPerson: offerContact,
            notes: offerNotes,
            attachmentName: scanFiles[0]?.name,
            attachmentUrl: scanFiles[0]?.uploadedToStorage ? scanFiles[0].url : undefined,
            attachmentStoragePath: scanFiles[0]?.storagePath,
            aiParsedSummary: aiStatusNote || undefined,
            validUntil: offerValidUntil,
            isFramework: offerIsFramework,
            isClosedOffer: offerIsClosed,
            openingDeadline: offerIsClosed ? offerOpeningDeadline : undefined,
          });
        },
        `Офертата (${lines.length} поз.) е записана в Офертния трезор.`
      );
      if (res) onBack();
      return;
    }

    // Contract mode
    const isSub = contractKind === 'subcontractor_act19';
    const partnerId = isSub ? subcontractorId : supplierId;
    const partnerObj = isSub
      ? state.subcontractors.find((s) => s.id === partnerId)
      : state.suppliers.find((s) => s.id === partnerId);

    if (!partnerId) {
      showToast('Изберете контрагент.', 'warn');
      return;
    }
    if (!contractTitle.trim()) {
      showToast('Въведете предмет на договора.', 'warn');
      return;
    }
    if (computedContractTotal <= 0) {
      showToast('Въведете обща стойност на договора или добавете позиции с цени.', 'warn');
      return;
    }

    const advancePctNum = Number(contractAdvancePct || 0);
    const advancePaid = Number(((computedContractTotal * advancePctNum) / 100).toFixed(2));

    const res = await runMutation(
      (eng, rawCtx) => {
        const ctx = geminiMeta
          ? {
              ...rawCtx,
              aiAssisted: true,
              aiModel: geminiMeta.model,
              aiConfidencePct: geminiMeta.confidencePct,
            }
          : rawCtx;
        return eng.createContract(ctx, {
          code: contractCode.trim() || 'AUTO',
          kind: contractKind,
          title: contractTitle.trim(),
          partnerId,
          partnerName: partnerObj?.name || 'Партньор',
          siteId,
          totalValueEur: computedContractTotal,
          advancePaidEur: advancePaid,
          advancePct: advancePctNum,
          retentionPct: Number(contractRetentionPct || 0),
          retroBonusPct:
            contractKind === 'supplier_framework' ? Number(contractRetroBonusPct || 0) : undefined,
          paymentTermsDays: Number(contractPayDays || 30),
          penaltyPctPerDay: Number(contractPenaltyPct || 0),
          responsiblePerson: contractResponsible,
          sourceOfferId: contractSourceOfferId || undefined,
          signedScanName: scanFiles[0]?.name,
          signedScanUrl: scanFiles[0]?.uploadedToStorage ? scanFiles[0].url : undefined,
          signedScanStoragePath: scanFiles[0]?.storagePath,
          attachments: scanFiles.map((f, i) => ({
            name: f.name,
            kind: i === 0 ? 'signed_contract' : 'annex',
            uploadedAt: new Date().toISOString(),
            uploadedBy: effectiveUser?.name || 'Администратор',
            url: f.uploadedToStorage ? f.url : undefined,
            storagePath: f.storagePath,
          })),
          notes: contractNotes,
          items: lines
            .filter((l) => Boolean(l.materialId))
            .map((l) => ({
              materialId: l.materialId!,
              materialCode: l.materialCode,
              materialName: l.materialName,
              unit: l.unit,
              unitPriceEur: l.offeredUnitPriceEur,
              quantity: l.quantity,
              activeCatalogPriceEur: l.activePriceEur,
              note: l.note,
            })),
          startDate: contractStart,
          endDate: contractEnd,
        });
      },
      `Договорът „${contractTitle.trim()}“ е регистриран успешно.`
    );
    if (res) onBack();
  };

  return (
    <div
      className={`erp-doc-shell ${
        catalogOpen ? 'catalog-open' : showLeftScan ? 'scan-open' : ''
      }`}
    >
      {/* LEFT SPLIT-SCREEN SCAN PANE (Signed Contract / Supplier Offer PDF or Image) */}
      {showLeftScan && (
        <aside className="erp-scan-pane" aria-label="Преглед на прикачен документ">
          <div className="erp-scan-pane-head">
            <div style={{ minWidth: 0 }}>
              <div style={{ fontWeight: 800, fontSize: 13, color: '#0f294a', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                {mode === 'contract' ? 'Сканиран подписан договор' : 'Сканирана оферта / PDF'}
              </div>
              <div style={{ fontSize: 11, color: '#64748b' }}>
                {scanUploading
                  ? 'Качване в облачния архив...'
                  : scanFiles.length > 0
                    ? `${scanFiles.length} прикачени файла`
                    : 'Качете PDF, снимка или Excel оферта'}
              </div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setScanZoom((z) => Math.max(60, z - 15))}
              >
                -
              </button>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setScanZoom(100)}
              >
                {scanZoom}%
              </button>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setScanZoom((z) => Math.min(200, z + 15))}
              >
                +
              </button>
            </div>
          </div>

          <div className="erp-scan-pane-body">
            {scanFiles.length > 1 && (
              <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                {scanFiles.map((f, i) => (
                  <button
                    key={`${f.name}-${i}`}
                    type="button"
                    className={`filter-pill ${activeScanIdx === i ? 'active' : ''}`}
                    style={{ fontSize: 11, padding: '3px 8px' }}
                    onClick={() => setActiveScanIdx(i)}
                  >
                    {i + 1}. {f.name.slice(0, 20)}
                  </button>
                ))}
              </div>
            )}

            {activeScan ? (
              <ErpUniversalDocViewer
                parsedDoc={activeScan.parsedDoc || null}
                fileUrl={activeScan.url || null}
                zoomPct={scanZoom}
                onZoomChange={setScanZoom}
                onSelectSheet={handleSelectSheetInPreview}
                minHeight={360}
              />
            ) : (
              <label
                className="erp-scan-drop-area"
                style={{ flex: 1 }}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  void handleAttachScanFiles(e.dataTransfer.files);
                }}
              >
                <ErpIcon name="doc" size={26} />
                <div style={{ fontWeight: 700, color: '#0f294a', fontSize: 13 }}>
                  {mode === 'contract'
                    ? 'Прикачи договор или анекс (PDF / Excel / Word / CSV / Снимка)'
                    : 'Прикачи оферта (PDF / Excel / Word / CSV / Снимка)'}
                </div>
                <div style={{ fontSize: 11.5, color: '#64748b' }}>
                  Провлачете файл тук или кликнете за избор от компютъра
                </div>
                <input
                  type="file"
                  accept={ACCEPT_ALL_BUSINESS_DOCS}
                  multiple
                  style={{ display: 'none' }}
                  onChange={(e) => {
                    void handleAttachScanFiles(e.target.files);
                    e.target.value = '';
                  }}
                />
              </label>
            )}

            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {activeScan && (
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  style={{ width: '100%', justifyContent: 'center' }}
                  disabled={geminiParsing}
                  onClick={() => void handleRunGeminiScanParse()}
                >
                  <ErpIcon name="chart" size={13} />
                  <span>
                    {geminiParsing
                      ? 'AI разчита файла...'
                      : 'AI разчитане на файла (Gemini)'}
                  </span>
                </button>
              )}
              <label
                className={`btn btn-sm ${activeScan ? '' : 'btn-primary'}`}
                style={{ cursor: 'pointer', width: '100%', justifyContent: 'center' }}
              >
                <ErpIcon name="upload" size={13} />
                <span>+ Качи файл (PDF / Excel / Word / CSV / Снимка)</span>
                <input
                  type="file"
                  accept={ACCEPT_ALL_BUSINESS_DOCS}
                  multiple
                  style={{ display: 'none' }}
                  onChange={(e) => {
                    void handleAttachScanFiles(e.target.files);
                    e.target.value = '';
                  }}
                />
              </label>
            </div>
          </div>
        </aside>
      )}

      {/* MAIN WORKSPACE */}
      <div className="erp-doc-main">
        {/* TOP ACUMATICA ACTIONBAR */}
        <div className="erp-doc-actionbar">
          <div className="erp-doc-actionbar-left">
            <button type="button" className="erp-doc-btn-ghost" onClick={onBack}>
              ← Назад
            </button>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <span className="erp-doc-title">
                  {mode === 'offer' ? 'Нова многоредова оферта' : 'Нов договор / рамково споразумение'}
                </span>
                <span className="badge blue">
                  {mode === 'offer' ? 'Офертен трезор' : 'Договорен регистър'}
                </span>
                {scanFiles.length > 0 && (
                  <span className="badge green">Скан: {scanFiles[0].name}</span>
                )}
              </div>
              <div style={{ fontSize: 11.5, color: '#64748b', marginTop: 2 }}>
                {mode === 'offer'
                  ? 'Многоредово офериране · AI разчитане и съпоставка с действащата ценова листа (печалба / загуба)'
                  : 'Договорни клаузи, многоредови цени, срокове и прикачен сканиран подписан екземпляр'}
              </div>
            </div>
          </div>

          <div className="erp-doc-actionbar-right">
            <div className="tab-pills" style={{ padding: 3 }}>
              <button
                type="button"
                className={`tab-pill ${mode === 'offer' ? 'active' : ''}`}
                style={{ padding: '4px 11px', fontSize: 12 }}
                onClick={() => setMode('offer')}
              >
                Оферта
              </button>
              <button
                type="button"
                className={`tab-pill ${mode === 'contract' ? 'active' : ''}`}
                style={{ padding: '4px 11px', fontSize: 12 }}
                onClick={() => setMode('contract')}
              >
                Договор
              </button>
            </div>
            <button
              type="button"
              className="erp-doc-btn-ghost"
              onClick={() => setHeaderCollapsed((p) => !p)}
              title={headerCollapsed ? 'Покажи заглавната част на документа' : 'Свий заглавната част за повече място за таблицата'}
            >
              <span>{headerCollapsed ? '▾ Покажи заглавната част' : '▴ Свий заглавната част'}</span>
            </button>
            <button
              type="button"
              className="erp-doc-btn-ghost"
              onClick={() => {
                setScanPaneOpen((p) => {
                  const next = !p;
                  if (next) setCatalogOpen(false);
                  return next;
                });
              }}
            >
              <ErpIcon name="doc" size={14} />
              <span>{showLeftScan ? 'Скрий скан' : 'Покажи скан / Качи PDF'}</span>
            </button>
            <button
              type="button"
              className="erp-doc-btn-primary"
              disabled={busy}
              onClick={() => void handleSave()}
            >
              <ErpIcon name="check" size={14} />
              <span>{mode === 'offer' ? 'Запиши офертата' : 'Запиши договора'}</span>
            </button>
          </div>
        </div>

        {/* 3-COLUMN ACUMATICA HEADER */}
        {!headerCollapsed && (
        <div className="erp-doc-header-3col">
          {/* Col 1: Document */}
          <div className="erp-doc-card">
            <div className="erp-doc-card-title">
              <span>{mode === 'offer' ? 'Параметри на офертата' : 'Реквизити на договора'}</span>
              <span className="badge slate">{mode === 'offer' ? 'ОФ-НОВА' : contractCode}</span>
            </div>
            <div className="erp-doc-field-grid">
              {mode === 'offer' ? (
                <>
                  <div className="erp-doc-field" style={{ gridColumn: '1 / -1' }}>
                    <label>Заглавие / Описание на офертата</label>
                    <input
                      value={offerTitle}
                      onChange={(e) => setOfferTitle(e.target.value)}
                      placeholder="напр. Пакетна оферта Груб строеж - Авигея"
                    />
                  </div>
                  <div className="erp-doc-field">
                    <label>Валидна до *</label>
                    <input
                      type="date"
                      value={offerValidUntil}
                      onChange={(e) => setOfferValidUntil(e.target.value)}
                    />
                  </div>
                  <div className="erp-doc-field">
                    <label>Срок доставка (дни)</label>
                    <input
                      type="number"
                      min="0"
                      value={offerDeliveryDays}
                      onChange={(e) => setOfferDeliveryDays(e.target.value)}
                    />
                  </div>
                  <label className="erp-doc-checkbox-row">
                    <input
                      type="checkbox"
                      checked={offerIsClosed}
                      onChange={(e) => setOfferIsClosed(e.target.checked)}
                    />
                    <span>Запечатана тръжна оферта (скрита до дата на отваряне)</span>
                  </label>
                  {offerIsClosed && (
                    <div className="erp-doc-field" style={{ gridColumn: '1 / -1' }}>
                      <label>Дата за отваряне на трезора *</label>
                      <input
                        type="date"
                        value={offerOpeningDeadline}
                        onChange={(e) => setOfferOpeningDeadline(e.target.value)}
                      />
                    </div>
                  )}
                  <label className="erp-doc-checkbox-row">
                    <input
                      type="checkbox"
                      checked={offerIsFramework}
                      onChange={(e) => setOfferIsFramework(e.target.checked)}
                    />
                    <span>Подходяща за годишен рамков договор</span>
                  </label>
                </>
              ) : (
                <>
                  <div className="erp-doc-field">
                    <label>Номер на договор *</label>
                    <input
                      value={contractCode}
                      onChange={(e) => setContractCode(e.target.value)}
                      placeholder="AUTO или РД-2026-014"
                    />
                  </div>
                  <div className="erp-doc-field">
                    <label>Тип договор *</label>
                    <ErpCombobox
                      value={contractKind}
                      onChange={(e) => {
                        const next = e.target.value as ErpContract['kind'];
                        setContractKind(next);
                        if (next === 'subcontractor_act19') setContractRetentionPct('5');
                      }}
                    >
                      <option value="supplier_framework">Рамков договор (Доставчик)</option>
                      <option value="subcontractor_act19">Договор Подизпълнител (Акт 19)</option>
                      <option value="vip_annex">Клиентски анекс (VIP)</option>
                    </ErpCombobox>
                  </div>
                  <div className="erp-doc-field" style={{ gridColumn: '1 / -1' }}>
                    <label>Предмет на договора *</label>
                    <input
                      value={contractTitle}
                      onChange={(e) => setContractTitle(e.target.value)}
                      placeholder="напр. Годишен рамков договор за арматура и бетон 2026–2027"
                    />
                  </div>
                  <div className="erp-doc-field">
                    <label>Валиден от *</label>
                    <input
                      type="date"
                      value={contractStart}
                      onChange={(e) => setContractStart(e.target.value)}
                    />
                  </div>
                  <div className="erp-doc-field">
                    <label>Валиден до *</label>
                    <input
                      type="date"
                      value={contractEnd}
                      onChange={(e) => setContractEnd(e.target.value)}
                    />
                  </div>
                </>
              )}
            </div>
          </div>

          {/* Col 2: Counterparty, Site & Commercial Terms */}
          <div className="erp-doc-card">
            <div className="erp-doc-card-title">
              <span>Контрагент, Обект и Търговски условия</span>
            </div>
            <div className="erp-doc-field-grid">
              <div className="erp-doc-field" style={{ gridColumn: '1 / -1' }}>
                <label>
                  {mode === 'contract' && contractKind === 'subcontractor_act19'
                    ? 'Подизпълнител *'
                    : 'Доставчик *'}
                </label>
                {mode === 'contract' && contractKind === 'subcontractor_act19' ? (
                  <ErpCombobox searchable value={subcontractorId} onChange={(e) => setSubcontractorId(e.target.value)}>
                    {state.subcontractors
                      .filter((s) => !s.archived)
                      .map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name} · ЕИК {s.eik}
                        </option>
                      ))}
                  </ErpCombobox>
                ) : (
                  <ErpCombobox searchable value={supplierId} onChange={(e) => setSupplierId(e.target.value)}>
                    {state.suppliers
                      .filter((s) => !s.archived)
                      .map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name} · ЕИК {s.eik}
                        </option>
                      ))}
                  </ErpCombobox>
                )}
              </div>
              <div className="erp-doc-field" style={{ gridColumn: '1 / -1' }}>
                <label>Строителен обект</label>
                <ErpCombobox searchable value={siteId} onChange={(e) => setSiteId(e.target.value)}>
                  {mode === 'offer' && <option value="all">Всички обекти (Рамкова)</option>}
                  {activeSites.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.code} · {s.name}
                    </option>
                  ))}
                </ErpCombobox>
              </div>

              {mode === 'offer' ? (
                <>
                  <div className="erp-doc-field">
                    <label>Условия на плащане</label>
                    <input
                      value={offerPaymentTerms}
                      onChange={(e) => setOfferPaymentTerms(e.target.value)}
                    />
                  </div>
                  <div className="erp-doc-field">
                    <label>Франкировка / Транспорт</label>
                    <input
                      value={offerIncoterms}
                      onChange={(e) => setOfferIncoterms(e.target.value)}
                    />
                  </div>
                  <div className="erp-doc-field">
                    <label>Контактно лице (доставчик)</label>
                    <input
                      value={offerContact}
                      onChange={(e) => setOfferContact(e.target.value)}
                      placeholder="Име и телефон"
                    />
                  </div>
                  <div className="erp-doc-field">
                    <label>Коментар / Забележка</label>
                    <input
                      value={offerNotes}
                      onChange={(e) => setOfferNotes(e.target.value)}
                      placeholder="Отстъпки, обемни бонуси..."
                    />
                  </div>
                </>
              ) : (
                <>
                  <div className="erp-doc-field">
                    <label>Обща стойност / Таван (€)</label>
                    <input
                      type="number"
                      min="0"
                      value={contractTotalEur}
                      onChange={(e) => setContractTotalEur(e.target.value)}
                      placeholder={summary.totalOfferedEur > 0 ? `Авто: ${summary.totalOfferedEur}` : 'напр. 120000'}
                    />
                  </div>
                  <div className="erp-doc-field">
                    <label>
                      {contractKind === 'supplier_framework' ? 'Ретро-бонус (%)' : 'Гаранция Акт 19 (%)'}
                    </label>
                    {contractKind === 'supplier_framework' ? (
                      <input
                        type="number"
                        step="0.1"
                        value={contractRetroBonusPct}
                        onChange={(e) => setContractRetroBonusPct(e.target.value)}
                      />
                    ) : (
                      <input
                        type="number"
                        step="0.5"
                        value={contractRetentionPct}
                        onChange={(e) => setContractRetentionPct(e.target.value)}
                      />
                    )}
                  </div>
                  <div className="erp-doc-field">
                    <label>Аванс (%) / Плащане (дни)</label>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                      <input
                        type="number"
                        value={contractAdvancePct}
                        onChange={(e) => setContractAdvancePct(e.target.value)}
                        title="Авансово плащане (%)"
                      />
                      <input
                        type="number"
                        value={contractPayDays}
                        onChange={(e) => setContractPayDays(e.target.value)}
                        title="Срок на плащане (дни)"
                      />
                    </div>
                  </div>
                  <div className="erp-doc-field">
                    <label>Неустойка (%/ден) / Отговорник</label>
                    <div style={{ display: 'grid', gridTemplateColumns: '76px 1fr', gap: 6 }}>
                      <input
                        type="number"
                        step="0.05"
                        value={contractPenaltyPct}
                        onChange={(e) => setContractPenaltyPct(e.target.value)}
                        title="Неустойка за забава (%/ден)"
                      />
                      <input
                        value={contractResponsible}
                        onChange={(e) => setContractResponsible(e.target.value)}
                      />
                    </div>
                  </div>
                  <div className="erp-doc-field" style={{ gridColumn: '1 / -1' }}>
                    <label>Зареди позиции от съществуваща оферта (по избор)</label>
                    <ErpCombobox
                      value={contractSourceOfferId}
                      onChange={(e) => handleLoadFromExistingOffer(e.target.value)}
                    >
                      <option value="">Без свързана оферта (ръчно въвеждане / AI четене)</option>
                      {state.offers
                        .filter((o) => !o.archived)
                        .map((o) => {
                          const sup = state.suppliers.find((s) => s.id === o.supplierId);
                          return (
                            <option key={o.id} value={o.id}>
                              {o.code} · {sup?.name || o.supplierId} · {o.items?.length || 1} поз.
                            </option>
                          );
                        })}
                    </ErpCombobox>
                  </div>
                  <div className="erp-doc-field" style={{ gridColumn: '1 / -1' }}>
                    <label>Особени клаузи / Коментар</label>
                    <input
                      value={contractNotes}
                      onChange={(e) => setContractNotes(e.target.value)}
                      placeholder="Срокове за рекламации, неустойки, анекси..."
                    />
                  </div>
                </>
              )}
            </div>
          </div>

          {/* Col 3: Financial & AI Price Comparison Summary (Profit vs Loss) */}
          <div className="erp-doc-card-fin">
            <div className="erp-doc-card-title">
              <span>Ценови анализ (EUR)</span>
              <span className="badge blue">{lines.length} поз.</span>
            </div>
            {canSeePrices ? (() => {
              const baseNetEur = mode === 'contract' ? computedContractTotal : summary.totalOfferedEur;
              const vat20Eur = Number((baseNetEur * 0.2).toFixed(2));
              const grossWithVatEur = Number((baseNetEur + vat20Eur).toFixed(2));
              return (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <div className="erp-doc-fin-row" style={{ alignItems: 'flex-start' }}>
                  <div>
                    <div>{mode === 'offer' ? 'Стойност по офертата' : 'Стойност позиции / Договор'}</div>
                    <div style={{ fontSize: 10.5, color: '#64748b', fontWeight: 600 }}>
                      (Данъчна основа без ДДС)
                    </div>
                  </div>
                  <strong>{fmtEur(baseNetEur)}</strong>
                </div>
                <div style={{ fontSize: 11, color: '#475569', paddingBottom: 4, borderBottom: '1px dashed #e2e8f0' }}>
                  ДДС 20%: <strong>{fmtEur(vat20Eur)}</strong> · Общо с ДДС: <strong>{fmtEur(grossWithVatEur)}</strong>
                </div>
                <div className="erp-doc-fin-row">
                  <span>По действаща ценова листа (без ДДС)</span>
                  <strong>{fmtEur(summary.totalActiveBaselineEur)}</strong>
                </div>
                <div className="erp-doc-fin-total">
                  <span>{summary.netSavingsEur >= 0 ? 'Икономия (Печелим)' : 'Оскъпяване (Губим)'}</span>
                  <strong style={{ color: summary.netSavingsEur >= 0 ? '#15803d' : '#dc2626' }}>
                    {summary.netSavingsEur >= 0 ? '+' : ''}
                    {fmtEur(summary.netSavingsEur)} ({summary.netSavingsPct > 0 ? '+' : ''}
                    {summary.netSavingsPct}%)
                  </strong>
                </div>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
                  <span className="badge green">По-евтини: {summary.winningLinesCount}</span>
                  <span className="badge red">По-скъпи: {summary.losingLinesCount}</span>
                  {summary.unmatchedCount > 0 && (
                    <span className="badge amber">За мапинг: {summary.unmatchedCount}</span>
                  )}
                </div>
                <div style={{ marginTop: 6, fontSize: 11.5, color: '#334155' }}>
                  Скан документ:{' '}
                  <strong style={{ color: scanFiles.length > 0 ? '#15803d' : '#b45309' }}>
                    {scanFiles.length > 0 ? scanFiles[0].name : 'Не е прикачен'}
                  </strong>
                </div>
              </div>
              );
            })() : (
              <div className="muted" style={{ fontSize: 12 }}>Ценовите данни са скрити за тази роля.</div>
            )}
          </div>
        </div>
        )}

        {/* TOP ACUMATICA TABS */}
        <div className="erp-doc-table-section">
          <div className="erp-doc-tabs" role="tablist">
            <button
              type="button"
              className={`erp-doc-tab ${activeTab === 'lines' ? 'active' : ''}`}
              onClick={() => setActiveTab('lines')}
            >
              Позиции и ценови анализ ({lines.length})
            </button>
            <button
              type="button"
              className={`erp-doc-tab ${activeTab === 'ai_parse' ? 'active' : ''}`}
              onClick={() => setActiveTab('ai_parse')}
            >
              AI Разчитане на оферта (Excel / Текст / PDF)
            </button>
            <button
              type="button"
              className={`erp-doc-tab ${activeTab === 'scan' ? 'active' : ''}`}
              onClick={() => setActiveTab('scan')}
            >
              Прикачени сканове и договори ({scanFiles.length})
            </button>
          </div>

          <div className="erp-doc-table-panel">
            {activeTab === 'lines' && (
              <>
                <div className="erp-doc-addbar">
                  <div className="erp-doc-addbar-row">
                    <div className="erp-doc-search-wrap" ref={quickSearchAnchorRef}>
                      <input
                        placeholder="Добави артикул по име или код (Enter)..."
                        value={quickSearch}
                        onFocus={() => setShowSuggestions(true)}
                        onBlur={() => setTimeout(() => setShowSuggestions(false), 150)}
                        onChange={(e) => {
                          setQuickSearch(e.target.value);
                          setShowSuggestions(true);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && searchSuggestions[0]) {
                            e.preventDefault();
                            addMaterialLine(searchSuggestions[0].id, 10);
                          } else if (e.key === 'Escape') {
                            setShowSuggestions(false);
                          }
                        }}
                      />
                      <ErpInlineAutocompletePortal
                        anchorRef={quickSearchAnchorRef}
                        open={showSuggestions && searchSuggestions.length > 0}
                        minWidth={460}
                        maxHeight={320}
                      >
                        {searchSuggestions.map((m) => {
                          const u = fmtUnitBg(m.unit) || 'бр.';
                          const packLbl = fmtMaterialPackagingBadge(m);
                          return (
                            <button
                              key={m.id}
                              type="button"
                              className="erp-inline-ac-item"
                              onMouseDown={(e) => {
                                e.preventDefault();
                                addMaterialLine(m.id, 10);
                                setShowSuggestions(false);
                              }}
                            >
                              <div style={{ minWidth: 0, flex: 1 }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                  <span className="erp-item-title">{m.name}</span>
                                  <span className="uom-pill">{u}</span>
                                </div>
                                <div style={{ fontSize: 11.5, color: '#64748b', marginTop: 2 }}>
                                  <span style={{ fontFamily: 'monospace', color: '#2d77b4', fontWeight: 700 }}>{m.code}</span>
                                  {packLbl ? <span className="erp-item-pack-sub"> · {packLbl}</span> : null}
                                </div>
                              </div>
                              <strong style={{ fontSize: 12, color: '#0f4c81', whiteSpace: 'nowrap' }}>
                                {fmtUnitPricePerUom(m.unitPriceEur, m.unit, true)}
                              </strong>
                            </button>
                          );
                        })}
                      </ErpInlineAutocompletePortal>
                    </div>

                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => setActiveTab('ai_parse')}
                    >
                      <ErpIcon name="doc" size={14} />
                      <span>AI Разчитане (Excel / Текст)</span>
                    </button>

                    <button
                      type="button"
                      className="erp-doc-btn-primary"
                      onClick={() => {
                        setCatalogOpen((p) => {
                          const next = !p;
                          if (next) setScanPaneOpen(false);
                          return next;
                        });
                      }}
                    >
                      <ErpIcon name="grid" size={14} />
                      <span>{catalogOpen ? 'Скрий каталога' : 'Каталог материали'}</span>
                    </button>
                  </div>
                  {aiStatusNote && (
                    <div style={{ fontSize: 12, color: '#1e3a5f', fontWeight: 600 }}>
                      {aiStatusNote}
                    </div>
                  )}
                  {geminiMeta?.lowConfidenceWarning && (
                    <div
                      style={{
                        marginTop: 6,
                        padding: '8px 10px',
                        borderRadius: 6,
                        border: '1px solid #f59e0b',
                        background: '#fffbeb',
                        color: '#92400e',
                        fontSize: 12,
                        fontWeight: 600,
                      }}
                    >
                      Увереност на AI разчитането: {geminiMeta.confidencePct}% (под 92%, модел {geminiMeta.model}).
                      Проверете внимателно разчетените количества, цени и търговски условия преди запис.
                    </div>
                  )}
                </div>

                <div className="table-wrap">
                  <table className="erp-doc-table">
                    <thead>
                      <tr>
                        <th style={{ width: 34 }}>№</th>
                        <th>Артикул / Съпоставка с каталог</th>
                        <th>Мярка</th>
                        <th>Количество</th>
                        <th>Офертна цена (€)</th>
                        <th>Действаща цена (€)</th>
                        <th>Сравнение (Печелим / Губим)</th>
                        <th>Сума (€)</th>
                        <th style={{ width: 40 }}></th>
                      </tr>
                    </thead>
                    <tbody>
                      {lines.length === 0 ? (
                        <tr>
                          <td colSpan={9} style={{ textAlign: 'center', padding: 30, color: '#64748b' }}>
                            Няма добавени артикули. Потърсете артикул горе, отворете <strong>Каталог материали</strong> или използвайте <strong>AI Разчитане на оферта</strong>.
                          </td>
                        </tr>
                      ) : (
                        lines.map((row, idx) => {
                          const isGain = row.lineSavingsEur > 0.01;
                          const isLoss = row.lineSavingsEur < -0.01;
                          return (
                            <tr key={row.lineId}>
                              <td style={{ color: '#94a3b8', fontWeight: 700 }}>
                                {String(idx + 1).padStart(2, '0')}
                              </td>
                              <td style={{ minWidth: 230 }}>
                                {row.rawDescription && row.rawDescription !== row.materialName && (
                                  <div style={{ fontSize: 11, color: '#64748b', marginBottom: 2 }}>
                                    От оферта: „{row.rawDescription}“
                                  </div>
                                )}
                                <ErpCombobox
                                  size="sm"
                                  searchable
                                  popoverMinWidth={420}
                                  options={buildMaterialComboboxOptions(activeMaterials, {
                                    canSeePrices: true,
                                    includeAllOption: {
                                      value: '',
                                      label: '-- Изберете артикул от каталога --',
                                    },
                                  })}
                                  value={row.materialId || ''}
                                  onChange={(e) => updateLine(row.lineId, { materialId: e.target.value })}
                                />
                                {row.matchConfidence !== undefined && row.matchConfidence > 0 && row.rawDescription && (
                                  <div style={{ fontSize: 10.5, color: '#15803d', marginTop: 2 }}>
                                    AI съвпадение: {row.matchConfidence}%
                                  </div>
                                )}
                              </td>
                              <td style={{ whiteSpace: 'nowrap' }}>
                                <span className="uom-pill">{fmtUnitBg(row.unit) || 'бр.'}</span>
                              </td>
                              <td>
                                <ErpUomQtyInput
                                  value={row.quantity}
                                  unit={row.unit}
                                  onValueChange={(v) =>
                                    updateLine(row.lineId, { quantity: v })
                                  }
                                />
                              </td>
                              <td>
                                <div className="erp-uom-qty-group" style={{ minWidth: 112, height: 30 }}>
                                  <input
                                    className="erp-uom-qty-field"
                                    type="number"
                                    step="0.01"
                                    min="0"
                                    value={row.offeredUnitPriceEur}
                                    onChange={(e) =>
                                      updateLine(row.lineId, {
                                        offeredUnitPriceEur: Number(e.target.value || 0),
                                      })
                                    }
                                  />
                                  <span className="erp-uom-qty-addon">
                                    € / {fmtUnitBg(row.unit) || 'бр.'}
                                  </span>
                                </div>
                              </td>
                              <td style={{ whiteSpace: 'nowrap' }}>
                                <strong>{fmtUnitPricePerUom(row.activePriceEur, row.unit, true)}</strong>
                                <div style={{ fontSize: 10.5, color: '#64748b' }}>
                                  {row.activePriceSource}
                                </div>
                              </td>
                              <td style={{ whiteSpace: 'nowrap' }}>
                                {!row.materialId ? (
                                  <span className="badge amber">Несвързан артикул</span>
                                ) : isGain ? (
                                  <div>
                                    <span className="badge green">
                                      Печелим {row.variancePct}% ({fmtEur(row.lineSavingsEur)})
                                    </span>
                                  </div>
                                ) : isLoss ? (
                                  <div>
                                    <span className="badge red">
                                      По-скъпо +{row.variancePct}% ({fmtEur(row.lineSavingsEur)})
                                    </span>
                                  </div>
                                ) : (
                                  <span className="badge slate">Без разлика (0%)</span>
                                )}
                              </td>
                              <td style={{ fontWeight: 700, whiteSpace: 'nowrap', color: '#0f294a' }}>
                                {fmtEur(row.lineOfferedTotalEur)}
                              </td>
                              <td>
                                <button
                                  type="button"
                                  className="btn btn-sm"
                                  style={{ color: '#dc2626', padding: '2px 7px' }}
                                  onClick={() =>
                                    setLines((prev) => prev.filter((x) => x.lineId !== row.lineId))
                                  }
                                >
                                  ✕
                                </button>
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              </>
            )}

            {activeTab === 'ai_parse' && (
              <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 14 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
                  <div>
                    <strong style={{ fontSize: 14, color: '#0f294a' }}>
                      AI Разчитане и съпоставка с действащата ценова листа
                    </strong>
                    <div style={{ fontSize: 12, color: '#64748b' }}>
                      Качете Excel/CSV оферта или поставете редове от PDF/имейл. Системата разпознава артикулите, конвертира BGN → EUR и изчислява къде печелим и къде губим.
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    {activeScan && (
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        disabled={geminiParsing}
                        onClick={() => void handleRunGeminiScanParse()}
                      >
                        <ErpIcon name="chart" size={14} />
                        <span>
                          {geminiParsing ? 'Анализ с Gemini...' : 'AI разчитане на сканиран файл'}
                        </span>
                      </button>
                    )}
                    <label className="btn btn-sm btn-primary" style={{ cursor: 'pointer' }}>
                      <ErpIcon name="upload" size={14} />
                      <span>+ Качи файл (PDF / Excel / Word / CSV / Снимка)</span>
                      <input
                        type="file"
                        accept={ACCEPT_ALL_BUSINESS_DOCS}
                        style={{ display: 'none' }}
                        onChange={(e) => {
                          void handleAiSpreadsheetUpload(e.target.files?.[0]);
                          e.target.value = '';
                        }}
                      />
                    </label>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => {
                        setAiRawText(DEMO_SUPPLIER_OFFER_TEXT);
                        handleRunAiTextParse(DEMO_SUPPLIER_OFFER_TEXT);
                      }}
                    >
                      Зареди примерна оферта (6 поз.)
                    </button>
                  </div>
                </div>

                <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
                  <span style={{ fontSize: 12, fontWeight: 700, color: '#334155' }}>Валута по подразбиране:</span>
                  <div className="tab-pills" style={{ padding: 3 }}>
                    <button
                      type="button"
                      className={`tab-pill ${aiCurrency === 'EUR' ? 'active' : ''}`}
                      style={{ padding: '3px 10px', fontSize: 11.5 }}
                      onClick={() => setAiCurrency('EUR')}
                    >
                      EUR (€)
                    </button>
                    <button
                      type="button"
                      className={`tab-pill ${aiCurrency === 'BGN' ? 'active' : ''}`}
                      style={{ padding: '3px 10px', fontSize: 11.5 }}
                      onClick={() => setAiCurrency('BGN')}
                    >
                      BGN (лв. → авто EUR)
                    </button>
                  </div>
                </div>

                <textarea
                  className="textarea"
                  rows={8}
                  style={{ width: '100%', fontFamily: 'monospace', fontSize: 12.5 }}
                  placeholder={`Поставете редове от оферта (разделени с ; таб или интервал), напр.:\nАрматура B500B Ф12; 45; т; 875.00\nБетон C30/37 помпен; 180; м³; 106.50`}
                  value={aiRawText}
                  onChange={(e) => setAiRawText(e.target.value)}
                />

                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                  <button
                    type="button"
                    className="erp-doc-btn-primary"
                    onClick={() => handleRunAiTextParse()}
                  >
                    <ErpIcon name="check" size={14} />
                    <span>Разчети и съпостави с ценовата листа</span>
                  </button>
                </div>
              </div>
            )}

            {activeTab === 'scan' && (
              <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 12 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                  <div>
                    <strong style={{ fontSize: 13.5, color: '#0f294a' }}>
                      {mode === 'contract'
                        ? 'Сканиран подписан договор и анекси'
                        : 'Прикачени файлове към офертата'}
                    </strong>
                    <div style={{ fontSize: 12, color: '#64748b' }}>
                      Файловете се показват и в левия панел за преглед за директна сверка.
                    </div>
                  </div>
                  <label className="btn btn-sm btn-primary" style={{ cursor: 'pointer' }}>
                    <ErpIcon name="upload" size={14} />
                    <span>+ Качи файл (PDF / Excel / Word / CSV / Снимка)</span>
                    <input
                      type="file"
                      accept={ACCEPT_ALL_BUSINESS_DOCS}
                      multiple
                      style={{ display: 'none' }}
                      onChange={(e) => {
                        void handleAttachScanFiles(e.target.files);
                        e.target.value = '';
                      }}
                    />
                  </label>
                </div>
                {scanFiles.length === 0 ? (
                  <div style={{ padding: 26, textAlign: 'center', background: '#f8fafc', borderRadius: 8, color: '#64748b' }}>
                    Няма прикачени сканирани документи. Качете подписан PDF договор или оферта.
                  </div>
                ) : (
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: 10 }}>
                    {scanFiles.map((f, idx) => (
                      <div
                        key={`${f.name}-${idx}`}
                        style={{
                          padding: 12,
                          border: '1px solid #cbd5e1',
                          borderRadius: 8,
                          background: '#f8fbff',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 6,
                        }}
                      >
                        <div style={{ fontWeight: 700, fontSize: 12.5, color: '#0f294a', wordBreak: 'break-all' }}>
                          {f.name}
                        </div>
                        <div style={{ display: 'flex', gap: 6 }}>
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => {
                              setActiveScanIdx(idx);
                              setScanPaneOpen(true);
                              setCatalogOpen(false);
                            }}
                          >
                            Преглед
                          </button>
                          <button
                            type="button"
                            className="btn btn-sm"
                            style={{ color: '#dc2626' }}
                            onClick={() => setScanFiles((prev) => prev.filter((_, i) => i !== idx))}
                          >
                            Премахни
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* RIGHT-HAND SPLIT-SCREEN CATALOG */}
      {catalogOpen && (
        <aside className="erp-split-catalog" aria-label="Каталог материали">
          <div className="erp-split-catalog-head">
            <div>
              <div style={{ fontWeight: 800, fontSize: 14, color: '#0f294a' }}>
                Каталог материали ({catalogList.length})
              </div>
              <div style={{ fontSize: 11, color: '#64748b' }}>
                Изберете артикули и количества за добавяне
              </div>
            </div>
            <button type="button" className="btn btn-sm" onClick={() => setCatalogOpen(false)}>
              ✕
            </button>
          </div>
          <div className="erp-split-catalog-body">
            <input
              className="input"
              placeholder="Търси по име или код..."
              value={catalogSearch}
              onChange={(e) => setCatalogSearch(e.target.value)}
            />
            {catalogList.map((m) => {
              const selectedQty = catalogSel[m.id] ?? 0;
              const checked = catalogSel[m.id] !== undefined && selectedQty > 0;
              const u = fmtUnitBg(m.unit) || 'бр.';
              const packLabel = fmtMaterialPackagingBadge(m);
              const csQty =
                state.inventory.find((b) => b.warehouseId === 'WH-CS' && b.materialId === m.id)
                  ?.qty || 0;
              return (
                <div key={m.id} className={`erp-split-catalog-item ${checked ? 'checked' : ''}`}>
                  <div className="erp-split-catalog-row1">
                    <input
                      type="checkbox"
                      checked={checked}
                      style={{ marginTop: 2, flexShrink: 0 }}
                      onChange={(e) => {
                        setCatalogSel((prev) => {
                          const next = { ...prev };
                          if (e.target.checked) next[m.id] = 10;
                          else delete next[m.id];
                          return next;
                        });
                      }}
                    />
                    <div className="erp-split-catalog-name">{m.name}</div>
                    <span className="uom-pill">{u}</span>
                  </div>
                  <div className="erp-split-catalog-sub">
                    <span style={{ fontFamily: 'monospace', color: '#2d77b4', fontWeight: 700 }}>
                      {m.code}
                    </span>
                    {packLabel && <span className="erp-item-pack-sub">· {packLabel}</span>}
                  </div>
                  <div className="erp-split-catalog-row2">
                    <div
                      className="erp-split-catalog-meta"
                      title={`${m.code} · ЦС: ${csQty.toLocaleString('bg-BG')} ${u} · ${fmtUnitPricePerUom(m.unitPriceEur, m.unit, true)}`}
                    >
                      ЦС: <strong>{csQty.toLocaleString('bg-BG')} {u}</strong> ·{' '}
                      <strong style={{ color: '#0f4c81' }}>
                        {fmtUnitPricePerUom(m.unitPriceEur, m.unit, true)}
                      </strong>
                    </div>
                    <div className="erp-split-catalog-qty">
                      <ErpUomQtyInput
                        value={selectedQty}
                        unit={u}
                        placeholder="0"
                        minWidth={98}
                        height={30}
                        onValueChange={(v) => {
                          setCatalogSel((prev) => {
                            const next = { ...prev };
                            if (v > 0) next[m.id] = v;
                            else delete next[m.id];
                            return next;
                          });
                        }}
                      />
                    </div>
                  </div>
                  {selectedQty > 0 && (
                    <div
                      style={{
                        marginLeft: 24,
                        fontSize: 11,
                        fontWeight: 800,
                        color: '#15803d',
                        background: '#f0fdf4',
                        border: '1px solid #bbf7d0',
                        borderRadius: 5,
                        padding: '2px 7px',
                        alignSelf: 'flex-start',
                      }}
                    >
                      {selectedQty.toLocaleString('bg-BG')} {u} = {fmtEur(selectedQty * m.unitPriceEur)}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
          <div className="erp-split-catalog-foot">
            <span style={{ fontSize: 11.5, fontWeight: 700 }}>
              Избрани: {Object.keys(catalogSel).length}
            </span>
            <button
              type="button"
              className="btn btn-sm btn-primary"
              onClick={() => {
                Object.entries(catalogSel).forEach(([id, q]) => {
                  if (q > 0) addMaterialLine(id, q);
                });
                setCatalogSel({});
              }}
            >
              + Добави
            </button>
          </div>
        </aside>
      )}
    </div>
  );
}
