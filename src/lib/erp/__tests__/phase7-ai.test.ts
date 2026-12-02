import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ErpEngine } from '../engine';
import { InMemoryErpRepository } from '../repository';
import { buildDemoSeedState } from '../seed';
import type { ActorContext, ErpKssLimit } from '../types';
import {
  aiAnalyzeInvoiceOrReceipt,
  aiAnalyzeOfferOrContract,
  aiGenerateOkdRiskBriefing,
  aiSuggestKssMapping,
  BGN_TO_EUR_RATE,
  resolveGeminiEndpoints,
  testGeminiConnection,
  type GeminiAiConfig,
} from '../geminiClient';
import {
  computeOfferPriceComparisonSummary,
  matchOfferLineToCatalog,
  parseOfferRowsFromText,
} from '../offerMatcher';

function makeOkdCtx(overrides?: Partial<ActorContext>): ActorContext {
  return {
    actorId: 'USR-OKD',
    actorEmail: 'okd@arteks.bg',
    actorName: 'Евгени Георгиев (ОКД)',
    realRole: 'okd',
    simulatedRole: 'okd',
    systemMode: 'demo',
    ...overrides,
  };
}

function makeMockGeminiFetch(
  payloadObj: unknown,
  opts?: {
    status?: number;
    errorBody?: string;
    onCall?: (url: string, init?: RequestInit) => void;
  }
): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    opts?.onCall?.(url, init);
    const status = opts?.status ?? 200;
    if (status !== 200) {
      return new Response(opts?.errorBody ?? '{"error":"mocked error"}', {
        status,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    const body = JSON.stringify({
      candidates: [
        {
          content: {
            parts: [{ text: JSON.stringify(payloadObj) }],
          },
        },
      ],
    });
    return new Response(body, {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;
}

test('Phase 7 Test 1: x-goog-api-key header (never in URL), AQ/AIza endpoint routing, BGN->EUR conversion & <92% warning', async () => {
  const aqConfig: GeminiAiConfig = {
    apiKey: 'AQ.MOCK_VERTEX_EXPRESS_KEY_0001',
    model: 'gemini-2.5-flash',
    enabled: true,
  };
  const aizaConfig: GeminiAiConfig = {
    apiKey: 'AIzaSyMOCK_AISTUDIO_KEY_0002',
    model: 'gemini-2.5-pro',
    enabled: true,
  };

  const aqEndpoints = resolveGeminiEndpoints(aqConfig);
  assert.ok(
    aqEndpoints[0].url.startsWith('https://aiplatform.googleapis.com/v1/publishers/google/models/gemini-2.5-flash'),
    'AQ. keys must target Vertex AI Express endpoint first'
  );
  const aizaEndpoints = resolveGeminiEndpoints(aizaConfig);
  assert.ok(
    aizaEndpoints[0].url.startsWith('https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-pro'),
    'AIza keys must target Generative Language endpoint first'
  );

  const seed = buildDemoSeedState(1);
  let capturedUrl = '';
  let capturedHeaderKey = '';

  const mockFetch = makeMockGeminiFetch(
    {
      supplierName: 'Метал Инвест АД',
      supplierEik: '121456789',
      documentNumber: '0000145890',
      documentDate: '2026-11-23',
      currency: 'BGN',
      hasCertificate: true,
      batchNo: 'LOT-ARM-99',
      confidencePct: 84,
      notes: 'Печатът върху единичната цена е леко размазан.',
      items: [
        {
          rawDescription: 'Арматура B500B ф12',
          quantity: 10,
          unit: 'т',
          unitPrice: 1740.69, // BGN -> 890.00 EUR
          confidencePct: 84,
        },
      ],
    },
    {
      onCall: (url, init) => {
        capturedUrl = url;
        const headers = (init?.headers || {}) as Record<string, string>;
        capturedHeaderKey = headers['x-goog-api-key'] || '';
      },
    }
  );

  const parsed = await aiAnalyzeInvoiceOrReceipt({
    config: aqConfig,
    fileBase64: Buffer.from('mock-scan-bytes').toString('base64'),
    mimeType: 'application/pdf',
    fileName: 'faktura_metal.pdf',
    materials: seed.materials,
    suppliers: seed.suppliers,
    fetchImpl: mockFetch,
  });

  assert.equal(capturedHeaderKey, aqConfig.apiKey, 'API key must be passed in x-goog-api-key header');
  assert.ok(!capturedUrl.includes('key='), 'API key must NEVER be passed as URL query parameter');
  assert.ok(!capturedUrl.includes(aqConfig.apiKey), 'API key must NEVER appear in URL');

  assert.equal(parsed.convertedFromBgn, true);
  assert.equal(parsed.currency, 'BGN');
  assert.equal(parsed.confidencePct, 84);
  assert.equal(parsed.lowConfidenceWarning, true, 'Confidence < 92% must flag lowConfidenceWarning');
  assert.equal(parsed.items.length, 1);
  const expectedEur = Number((1740.69 / BGN_TO_EUR_RATE).toFixed(2));
  assert.equal(parsed.items[0].unitPriceEur, expectedEur);
  assert.equal(parsed.items[0].lineTotalEur, Number((10 * expectedEur).toFixed(2)));
  assert.equal(parsed.model, 'gemini-2.5-flash');

  console.log('✓ Phase 7 Test 1: Auth header, endpoint routing, BGN->EUR conversion & <92% warning verified');
});

test('Phase 7 Test 2: Strict Human-in-the-Loop guarantee — AI analysis NEVER mutates DB; operator confirmation logs aiAssisted audit', async () => {
  const seed = buildDemoSeedState(1);
  const repo = new InMemoryErpRepository(seed);
  const engine = new ErpEngine(repo);

  const before = await repo.getSnapshot();
  const invCountBefore = before.invoices.length;
  const auditCountBefore = before.auditLogs.length;
  const kssCountBefore = before.kssLimits.length;
  const offerCountBefore = before.offers.length;

  const cfg: GeminiAiConfig = {
    apiKey: 'AQ.MOCK_HITL_KEY_12345',
    model: 'gemini-2.5-flash',
    enabled: true,
  };

  // Run all 4 AI read-only assistants via mocked fetch
  const invoiceDraft = await aiAnalyzeInvoiceOrReceipt({
    config: cfg,
    textHint: 'Фактура 550012',
    materials: before.materials,
    suppliers: before.suppliers,
    fetchImpl: makeMockGeminiFetch({
      supplierName: before.suppliers[0].name,
      documentNumber: '550012',
      currency: 'EUR',
      confidencePct: 95,
      items: [{ rawDescription: before.materials[0].name, quantity: 5, unit: before.materials[0].unit, unitPrice: 120, confidencePct: 95 }],
    }),
  });
  assert.equal(invoiceDraft.lowConfidenceWarning, false, '95% confidence must not flag warning');

  await aiAnalyzeOfferOrContract({
    config: cfg,
    textHint: 'Оферта за арматура',
    materials: before.materials,
    fetchImpl: makeMockGeminiFetch({
      title: 'Оферта за арматура',
      currency: 'EUR',
      confidencePct: 93,
      items: [{ rawDescription: 'Арматура B500B ф12', quantity: 20, unit: 'т', unitPrice: 840, confidencePct: 93 }],
    }),
  });

  await aiGenerateOkdRiskBriefing({
    config: cfg,
    summary: {
      siteScopeLabel: 'Всички обекти',
      redKssCount: 1,
      yellowKssCount: 2,
      blockedInvoicesCount: 1,
      blockedInvoicesTotalEur: 12500,
      unapprovedBankPaymentsCount: 1,
      unapprovedBankTotalEur: 5000,
      freeBufferTotalEur: 9800,
      freeBufferItemsCount: 3,
      radar14dItemsCount: 4,
      openClaimsCount: 1,
      openClaimsTotalEur: 8900,
      missingOriginalsOver3DaysCount: 0,
      concreteRiskBatchesCount: 0,
      topIssues: ['Блокирана фактура 3-Way Match'],
    },
    fetchImpl: makeMockGeminiFetch({
      headline: 'Приоритет: освобождаване на блокирани фактури и усвояване на буфер',
      totalAmountAtRiskEur: 26400,
      criticalRisks: [{ title: 'Задържана фактура', detail: 'Отклонение в количество', amountEur: 12500, targetTab: 'wh_invoices' }],
      savingsOpportunities: [{ title: 'Трансфер от буфер', detail: 'Налична арматура в ЦС', amountEur: 9800, targetTab: 'ramp_transfers' }],
      priorityActions: [{ title: 'Преглед от Баер', detail: 'Потвърди ценова разлика', ownerRole: 'Баер', targetTab: 'wh_invoices' }],
    }),
  });

  // Verify ZERO mutations happened in repository!
  const afterAi = await repo.getSnapshot();
  assert.equal(afterAi.invoices.length, invCountBefore, 'AI must NEVER insert invoices automatically');
  assert.equal(afterAi.auditLogs.length, auditCountBefore, 'AI read-only analysis must NEVER write audit records');
  assert.equal(afterAi.kssLimits.length, kssCountBefore, 'AI must NEVER alter KSS automatically');
  assert.equal(afterAi.offers.length, offerCountBefore, 'AI must NEVER save offers automatically');

  // Now simulate explicit operator confirmation of the AI-assisted invoice
  const confirmedCtx = makeOkdCtx({
    aiAssisted: true,
    aiModel: invoiceDraft.model,
    aiConfidencePct: invoiceDraft.confidencePct,
  });
  const createdInv = await engine.createInvoiceWith3WayMatch(confirmedCtx, {
    number: invoiceDraft.documentNumber || '550012',
    supplierId: before.suppliers[0].id,
    invoiceQty: 5,
    totalAmountEur: 600,
    siteAllocations: [{ siteId: 'SITE-AV01', pct: 100 }],
    aiExtracted: true,
  });

  const afterConfirm = await repo.getSnapshot();
  assert.equal(afterConfirm.invoices.length, invCountBefore + 1);
  const invAudit = afterConfirm.auditLogs.find((a) => a.entityId === createdInv.id);
  assert.ok(invAudit, 'Confirmed AI-assisted invoice must produce an erp_audit record');
  assert.equal(invAudit.aiAssisted, true, 'erp_audit must record aiAssisted: true');
  assert.equal(invAudit.aiModel, 'gemini-2.5-flash', 'erp_audit must record aiModel');
  assert.equal(invAudit.aiConfidencePct, 95, 'erp_audit must record aiConfidencePct');
  assert.equal(invAudit.actorName, confirmedCtx.actorName, 'erp_audit must preserve operator actorName');

  console.log('✓ Phase 7 Test 2: Strict Human-in-the-Loop & AI audit trail verified');
});

test('Phase 7 Test 3: KSS Unmapped Row AI Assistant suggests mapping without saving; confirmed resolution logs AI audit', async () => {
  const seed = buildDemoSeedState(1);
  const unmappedId = 'KSS-UNMAPPED-TEST-01';
  const unmappedLine: ErpKssLimit = {
    id: unmappedId,
    siteId: 'SITE-AV01',
    kssCode: '01.02.99',
    categoryName: 'Конструкции',
    materialId: '',
    rawDescription: 'Доставка и монтаж арматурна стомана B500B ф12',
    rawUnit: 'кг',
    rawQty: 5000,
    unit: 'кг',
    limitQty: 5000,
    unlockedQty: 0,
    committedQty: 0,
    consumedQty: 0,
    plannedPriceEur: 0,
    actualCostEur: 0,
    limitMode: 'soft',
    mappingStatus: 'unmapped',
    levelLabel: 'Кота +3.00',
  };
  seed.kssLimits.push(unmappedLine);

  const repo = new InMemoryErpRepository(seed);
  const engine = new ErpEngine(repo);
  const targetMat = seed.materials.find((m) => m.id === 'MAT-01') || seed.materials[0];

  const cfg: GeminiAiConfig = {
    apiKey: 'AQ.MOCK_KSS_KEY_67890',
    model: 'gemini-2.5-flash',
    enabled: true,
  };

  const suggestion = await aiSuggestKssMapping({
    config: cfg,
    rawDescription: unmappedLine.rawDescription || '',
    rawUnit: 'кг',
    rawQty: 5000,
    materials: seed.materials,
    fetchImpl: makeMockGeminiFetch({
      mappingKind: 'unit_conversion',
      recommendedMaterialId: targetMat.id,
      recommendedSkuCode: targetMat.code,
      conversionFactor: 0.001,
      confidencePct: 89,
      rationaleBg: 'КСС позицията е в килограми, а складовият артикул е в тонове (коефициент 0.001).',
    }),
  });

  assert.equal(suggestion.mappingKind, 'unit_conversion');
  assert.equal(suggestion.recommendedMaterialId, targetMat.id);
  assert.equal(suggestion.conversionFactor, 0.001);
  assert.equal(suggestion.lowConfidenceWarning, true, '89% confidence must warn operator (<92%)');
  assert.ok(suggestion.rationaleBg.includes('килограми'));

  // Must STILL be unmapped before operator confirms!
  const beforeConfirmSnap = await repo.getSnapshot();
  const stillUnmapped = beforeConfirmSnap.kssLimits.find((k) => k.id === unmappedId);
  assert.equal(stillUnmapped?.mappingStatus, 'unmapped', 'AI KSS suggestion must NEVER auto-save');

  // Operator confirms the suggestion
  const operatorCtx = makeOkdCtx({
    aiAssisted: true,
    aiModel: suggestion.model,
    aiConfidencePct: suggestion.confidencePct,
  });
  const resolved = await engine.resolveUnmappedKssLine(operatorCtx, {
    kssId: unmappedId,
    mappingKind: suggestion.mappingKind,
    targetMaterialId: suggestion.recommendedMaterialId,
    conversionFactor: suggestion.conversionFactor,
    saveToDictionary: true,
    ruleNotes: suggestion.rationaleBg,
  });

  assert.equal(resolved.updatedLine.mappingStatus, 'mapped');
  assert.equal(resolved.updatedLine.materialId, targetMat.id);
  assert.ok(
    resolved.updatedLine.limitQty >= 5 && resolved.updatedLine.limitQty <= 5.5,
    '5000 kg * 0.001 (with optional standard waste factor) must convert to ~5 t'
  );

  const afterConfirmSnap = await repo.getSnapshot();
  const kssAudit = afterConfirmSnap.auditLogs.find((a) => a.entityId === unmappedId);
  assert.ok(kssAudit, 'Confirmed KSS AI mapping must write an audit entry');
  assert.equal(kssAudit.aiAssisted, true);
  assert.equal(kssAudit.aiConfidencePct, 89);
  assert.equal(kssAudit.actorName, operatorCtx.actorName);

  console.log('✓ Phase 7 Test 3: KSS AI Assistant & operator-confirmed dictionary resolution verified');
});

test('Phase 7 Test 4: Graceful error handling (missing key, 401/429), local offer fallback, rich Site/Warehouse creation & zero hardcoded keys', async () => {
  const seed = buildDemoSeedState(1);
  const repo = new InMemoryErpRepository(seed);
  const engine = new ErpEngine(repo);
  const ctx = makeOkdCtx();

  // 1) Missing API key -> clean Bulgarian error, no crash
  await assert.rejects(
    () =>
      aiAnalyzeInvoiceOrReceipt({
        config: { apiKey: '', model: 'gemini-2.5-flash', enabled: true },
        textHint: 'Тест',
        materials: seed.materials,
        suppliers: seed.suppliers,
      }),
    /Gemini AI не е конфигуриран/
  );

  // 2) HTTP 401 and 429 translated cleanly to Bulgarian
  const test401 = await testGeminiConnection(
    { apiKey: 'AQ.MOCK_BAD_KEY_11111', model: 'gemini-2.5-flash', enabled: true },
    makeMockGeminiFetch({}, { status: 401, errorBody: 'Unauthorized' })
  );
  assert.equal(test401.ok, false);
  assert.ok(test401.error?.includes('401'), 'HTTP 401 must surface clear Bulgarian message');

  const test429 = await testGeminiConnection(
    { apiKey: 'AIzaSyMOCK_RATE_LIMIT_222', model: 'gemini-2.5-flash', enabled: true },
    makeMockGeminiFetch({}, { status: 429, errorBody: 'Too Many Requests' })
  );
  assert.equal(test429.ok, false);
  assert.ok(test429.error?.includes('429'), 'HTTP 429 must surface clear Bulgarian message');

  // 3) Local offer parser fallback works with zero AI key
  const parsedLocal = parseOfferRowsFromText('Арматура B500B Ф12 | 12 | т | 815', seed);
  assert.equal(parsedLocal.length, 1);
  const matchedLocal = matchOfferLineToCatalog(parsedLocal[0].rawDescription || 'Арматура B500B Ф12', seed);
  assert.ok(matchedLocal.material, 'Local matcher must resolve material without API key');
  const cmpSummary = computeOfferPriceComparisonSummary(parsedLocal);
  assert.equal(cmpSummary.unmatchedCount, 0);

  // 4) Rich Acumatica Site & Warehouse creation persists all extended fields
  const { site, warehouse } = await engine.createSite(ctx, {
    code: 'AV-09',
    name: 'Диамант Премиум',
    location: 'София, Витоша',
    address: 'бул. Симеоновско шосе 88',
    lat: 42.648,
    lng: 23.335,
    client: 'АРТЕКС Инженеринг АД',
    technicalManager: 'инж. Николай Стоянов',
    responsiblePersons: 'инж. Николай Стоянов, П. Илиев',
    startDate: '2026-07-01',
    endDate: '2028-12-31',
    budgetEur: 24000000,
    rzpSqm: 18500,
    limitMode: 'hard',
    buildingPermitNo: 'РС-114/2026',
    buildingPermitDate: '2026-06-15',
    constructionCategory: 'Трета категория',
    undergroundLevels: 2,
    aboveGroundLevels: 14,
    rampWorkingHours: '07:30 - 18:00',
    notes: 'Пилотен жилищен комплекс',
    warehouseCapacitySqm: 620,
  });
  assert.equal(site.buildingPermitNo, 'РС-114/2026');
  assert.equal(site.constructionCategory, 'Трета категория');
  assert.equal(site.undergroundLevels, 2);
  assert.equal(site.aboveGroundLevels, 14);
  assert.equal(site.rampWorkingHours, '07:30 - 18:00');
  assert.equal(warehouse.capacitySqm, 620);

  const extraWh = await engine.createWarehouse(ctx, {
    code: 'WH-SOF-EAST',
    name: 'Логистична база Изток',
    type: 'buffer',
    location: 'София, бул. Цариградско шосе',
    managerName: 'Петър Илиев',
    capacitySqm: 1400,
    phone: '+359 888 555 111',
    workingHours: '07:00 - 19:00',
  });
  assert.equal(extraWh.code, 'WH-SOF-EAST');
  assert.equal(extraWh.capacitySqm, 1400);

  // 5) Static Security & Architecture Checks
  const rootDir = path.resolve(process.cwd());
  assert.equal(fs.existsSync(path.join(rootDir, 'src/app/api')), false, 'Static export: src/app/api must not exist');

  const scanDirs = [path.join(rootDir, 'src/lib/erp'), path.join(rootDir, 'src/components/erp')];
  const keyPattern = /['"`](?:AQ\.[A-Za-z0-9_-]{12,}|AIza[A-Za-z0-9_-]{20,})['"`]/;
  for (const dir of scanDirs) {
    for (const file of fs.readdirSync(dir)) {
      if (!file.endsWith('.ts') && !file.endsWith('.tsx')) continue;
      const content = fs.readFileSync(path.join(dir, file), 'utf8');
      assert.equal(
        keyPattern.test(content),
        false,
        `SECURITY VIOLATION: hardcoded API key detected in ${file}`
      );
    }
  }

  // Verify old bare site modal is completely gone and SiteWarehouseWorkspace is wired
  const nomSrc = fs.readFileSync(path.join(rootDir, 'src/components/erp/ErpNomenclatureAndReports.tsx'), 'utf8');
  const admSrc = fs.readFileSync(path.join(rootDir, 'src/components/erp/ErpGpsAndProjectsModules.tsx'), 'utf8');
  assert.equal(nomSrc.includes('Откриване на нов строителен обект</h3>'), false, 'Old site modal must be removed from Nomenclature');
  assert.equal(admSrc.includes('Откриване на нов строителен обект</h3>'), false, 'Old site modal must be removed from Admin');
  assert.ok(nomSrc.includes('SiteWarehouseWorkspace'), 'SiteWarehouseWorkspace must be wired into Nomenclature');
  assert.ok(admSrc.includes('SiteWarehouseWorkspace'), 'SiteWarehouseWorkspace must be wired into Admin');
  assert.ok(admSrc.includes('GeminiAiSettingsPanel'), 'GeminiAiSettingsPanel must be wired into System Settings');

  console.log('✓ Phase 7 Test 4: Error handling, local fallback, rich Site/Warehouse & security guards verified');
});

test('Phase 7 Test 5: gemini-flash-latest automatic 404 fallback for AQ. keys, RBAC drawer price/storno guards & dead-modal removal', async () => {
  // 1) AQ. key configured with gemini-2.5-flash automatically falls back to gemini-flash-latest on HTTP 404
  const aqCfg: GeminiAiConfig = {
    apiKey: 'AQ.MOCK_FALLBACK_KEY_99999',
    model: 'gemini-2.5-flash',
    enabled: true,
  };
  const endpoints = resolveGeminiEndpoints(aqCfg);
  assert.equal(endpoints.length, 4, 'AQ. key with gemini-2.5-flash must expose 4-step fallback chain');
  assert.ok(endpoints[2].url.includes('generativelanguage.googleapis.com/v1beta/models/gemini-flash-latest:generateContent'));

  const triedUrls: string[] = [];
  const mock404ThenSuccessFetch = (async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    triedUrls.push(url);
    if (!url.includes('gemini-flash-latest')) {
      return new Response('{"error":{"code":404,"message":"Model not found"}}', {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response(
      JSON.stringify({
        candidates: [
          {
            content: {
              parts: [{ text: JSON.stringify({ status: 'ok', message: 'Успешен автоматичен резервен модел gemini-flash-latest.' }) }],
            },
          },
        ],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }) as typeof fetch;

  const connRes = await testGeminiConnection(aqCfg, mock404ThenSuccessFetch);
  assert.equal(connRes.ok, true, 'AQ. key must succeed automatically via gemini-flash-latest fallback on 404');
  assert.equal(connRes.model, 'gemini-flash-latest');
  assert.equal(triedUrls.length, 3, 'Should succeed on the 3rd attempt (generativelanguage gemini-flash-latest)');

  // 2) Static audit of RBAC price/storno guards in ErpShellChrome.tsx & removal of 3 dead modals + 4 technical strings
  const rootDir = path.resolve(process.cwd());
  const chromeSrc = fs.readFileSync(path.join(rootDir, 'src/components/erp/ErpShellChrome.tsx'), 'utf8');
  assert.ok(
    chromeSrc.includes("can('storno_movement', 1)"),
    'Material ledger drawer must gate Storno button behind can(storno_movement, 1)'
  );
  assert.ok(
    chromeSrc.includes('{canSeePrices && <th>Стойност (€)</th>}'),
    'Material stock drawer must hide EUR value column when !canSeePrices'
  );
  assert.ok(
    chromeSrc.includes('{canSeePrices && <th>Ед. цена</th>}'),
    'Material movements drawer must hide unit cost column when !canSeePrices'
  );
  assert.ok(
    chromeSrc.includes("canSeePrices ? 'Покупна стойност на актива' : 'Отработени моточасове'"),
    'DMA service drawer must hide purchase price when !canSeePrices'
  );

  const coreSrc = fs.readFileSync(path.join(rootDir, 'src/components/erp/ErpCoreOperationsViews.tsx'), 'utf8');
  assert.equal(coreSrc.includes('issueModalOpen'), false, 'Dead issueModalOpen must be removed');
  assert.equal(coreSrc.includes('orderModalOpen'), false, 'Dead orderModalOpen must be removed');
  assert.equal(coreSrc.includes('reqModalOpen'), false, 'Dead reqModalOpen must be removed');
  assert.equal(coreSrc.includes('Отключване на фактура при разминаване (mismatch_hold)'), false);
  assert.equal(coreSrc.includes('UNAPPROVED_PAYMENT_DETECTED: Неодобрено плащане'), false);
  assert.ok(coreSrc.includes('Критична аларма: Неодобрено плащане'));

  const homeSrc = fs.readFileSync(path.join(rootDir, 'src/components/erp/ErpHomeDashboards.tsx'), 'utf8');
  assert.equal(homeSrc.includes('Заприхождаване Фаза 2'), false);
  assert.equal(homeSrc.includes('Приети на рампа (Фаза 1), чакат Фаза 2'), false);
  assert.ok(homeSrc.includes('Заприхождаване от рампа'));
  assert.ok(homeSrc.includes('Приети на рампа, чакат офис обработка'));

  const gpsSrc = fs.readFileSync(path.join(rootDir, 'src/components/erp/ErpGpsAndProjectsModules.tsx'), 'utf8');
  assert.equal(gpsSrc.includes('5-ти импортер: Линеен график (MS Project'), false);
  assert.ok(gpsSrc.includes('Импорт на линеен график (.mpp / .xml / Excel / CSV)'));

  console.log('✓ Phase 7 Test 5: gemini-flash-latest 404 fallback, RBAC drawer price/storno guards & dead-modal cleanup verified');
});
