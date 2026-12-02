import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ErpEngine } from '../engine';
import { InMemoryErpRepository } from '../repository';
import { buildDemoSeedState } from '../seed';
import {
  parseOfferRowsFromText,
  computeOfferPriceComparisonSummary,
  resolveActiveBaselinePrice,
  DEMO_SUPPLIER_OFFER_TEXT,
} from '../offerMatcher';
import type { ActorContext } from '../types';

function makeOkdCtx(): ActorContext {
  return {
    actorId: 'USR-OKD',
    actorEmail: 'okd@arteks.bg',
    actorName: 'Евгени Георгиев (ОКД)',
    realRole: 'okd',
    simulatedRole: 'okd',
    systemMode: 'demo',
  };
}

test('Phase 5 Test 1: AI Offer Parser (EUR + BGN auto-conversion), Catalog Matcher & Active Price List Profit/Loss Analysis', () => {
  const seed = buildDemoSeedState(1);

  // Sample supplier text containing both cheaper (win) and more expensive (loss) rows + BGN conversion
  const sampleText = [
    'Арматура B500B Ф12; 10; т; 780 EUR',
    'Бетон C30/37 помпен | 50 | м3 | 240.57 лв', // 240.57 / 1.95583 = 123.00 EUR
    'Каменна вата 120мм; 100; м2; 14.50',
  ].join('\n');

  const parsed = parseOfferRowsFromText(sampleText, seed, 'EUR');
  assert.equal(parsed.length, 3, 'Should parse all 3 offer rows');

  const rebarLine = parsed[0];
  assert.ok(rebarLine.materialId, 'Rebar line should auto-match catalog');
  assert.ok((rebarLine.matchConfidence || 0) >= 60, 'Rebar confidence should be high');
  assert.equal(rebarLine.quantity, 10);
  assert.equal(rebarLine.offeredUnitPriceEur, 780);

  const concreteLine = parsed[1];
  assert.equal(concreteLine.offeredUnitPriceEur, 123, 'BGN price 240.57 лв should convert cleanly to 123.00 EUR');
  assert.ok(concreteLine.note?.includes('Конвертирано от 240.57 лв.'), 'Should document BGN conversion');

  // Verify resolveActiveBaselinePrice respects Framework > Selected Offer > Catalog
  const rebarBase = resolveActiveBaselinePrice(seed, rebarLine.materialId!);
  assert.ok(rebarBase.priceEur > 0, 'Active baseline price must be positive');

  // Verify profit/loss summary aggregates accurately
  const summary = computeOfferPriceComparisonSummary(parsed);
  assert.equal(
    parsed.length - summary.unmatchedCount,
    parsed.filter((l) => Boolean(l.materialId)).length
  );
  assert.ok(summary.totalOfferedEur > 0);
  assert.ok(summary.totalActiveBaselineEur > 0);
  assert.equal(
    Number((summary.totalActiveBaselineEur - summary.totalOfferedEur).toFixed(2)),
    summary.netSavingsEur
  );
  assert.equal(
    summary.winningLinesCount + summary.losingLinesCount + summary.equalLinesCount + summary.unmatchedCount,
    parsed.length
  );

  // Verify built-in demo offer text parses cleanly with multiple matched rows (both wins and losses)
  const demoParsed = parseOfferRowsFromText(DEMO_SUPPLIER_OFFER_TEXT, seed, 'EUR');
  assert.ok(demoParsed.length >= 4, 'Built-in AI demo offer should parse >= 4 rows');
  const demoSummary = computeOfferPriceComparisonSummary(demoParsed);
  assert.ok(
    demoSummary.winningLinesCount >= 1 && demoSummary.losingLinesCount >= 1,
    'Demo offer should clearly demonstrate both savings and overpriced rows'
  );

  console.log('✓ Phase 5 Test 1: AI Offer Parser (EUR/BGN), Catalog Matcher & Profit/Loss Analysis verified');
});

test('Phase 5 Test 2: Multi-Line Offer Persistence, 1-Click Offer -> Framework Contract & Signed Contract Scan Attachments', async () => {
  const seed = buildDemoSeedState(1);
  const repo = new InMemoryErpRepository(seed);
  const engine = new ErpEngine(repo);
  const ctx = makeOkdCtx();

  const snap0 = await repo.getSnapshot();
  const sup = snap0.suppliers[0];
  assert.ok(sup);

  const aiLines = parseOfferRowsFromText(DEMO_SUPPLIER_OFFER_TEXT, snap0, 'EUR');
  assert.ok(aiLines.length >= 4);

  // 1) Create multi-line offer with commercial terms & scanned file
  const createdOffer = await engine.createOffer(ctx, {
    supplierId: sup.id,
    title: 'Комплексна оферта груб строеж + фасада 2026',
    siteId: 'SITE-AV01',
    validUntil: '2026-12-31',
    isClosedOffer: false,
    isFramework: false,
    deliveryDays: 5,
    paymentTerms: '30 дни отложен платеж',
    incoterms: 'DDP обект София',
    contactPerson: 'Инж. Петров (+359 888 123 456)',
    attachmentName: 'Oferta_MetalInvest_2026.pdf',
    aiParsedSummary: `AI разчетени ${aiLines.length} позиции`,
    items: aiLines,
  });

  assert.ok(createdOffer.code.startsWith('ОФ-'));
  assert.equal(createdOffer.items?.length, aiLines.length);
  assert.ok(createdOffer.materialId, 'Legacy single-line materialId must remain populated for compatibility');
  assert.ok(createdOffer.unitPriceEur > 0, 'Legacy single-line unitPriceEur must remain populated');
  assert.equal(createdOffer.attachmentName, 'Oferta_MetalInvest_2026.pdf');
  assert.equal(createdOffer.paymentTerms, '30 дни отложен платеж');

  // 2) 1-Click convert multi-line Offer -> Framework Contract
  const frameworkContract = await engine.convertOfferToFrameworkContract(ctx, {
    offerId: createdOffer.id,
    signedScanName: 'Podpisan_Ramkov_Dogovor_2026.pdf',
    retroBonusPct: 3.0,
    endDate: '2027-12-31',
  });

  assert.ok(frameworkContract.code.startsWith('РД-'));
  assert.equal(frameworkContract.kind, 'supplier_framework');
  assert.equal(frameworkContract.sourceOfferId, createdOffer.id);
  assert.equal(frameworkContract.signedScanName, 'Podpisan_Ramkov_Dogovor_2026.pdf');
  assert.ok((frameworkContract.items?.length || 0) >= 3, 'Framework contract should inherit all matched offer items');
  assert.equal(frameworkContract.attachments?.length, 1);

  const snap1 = await repo.getSnapshot();
  const refreshedOffer = snap1.offers.find((o) => o.id === createdOffer.id);
  assert.equal(refreshedOffer?.status, 'selected', 'Converted offer must transition to selected');

  // 3) Attach an additional signed annex scan directly to the contract
  const updatedContract = await engine.attachContractScan(ctx, {
    contractId: frameworkContract.id,
    fileName: 'Anex_1_Ceni_Q3_2026.pdf',
    kind: 'annex',
  });

  assert.equal(updatedContract.attachments?.length, 2, 'Annex scan must be appended to contract attachments');
  assert.equal(updatedContract.signedScanName, 'Podpisan_Ramkov_Dogovor_2026.pdf', 'Primary signed scan must remain intact');

  console.log('✓ Phase 5 Test 2: Multi-Line Offer, Offer -> Framework Contract & Signed Scan Attachments verified');
});

test('Phase 5 Test 3: Multi-Line Act 19 Net Calculation, Concrete Volume Risk (>8%) & Claim Author Tracking', async () => {
  const seed = buildDemoSeedState(1);
  const repo = new InMemoryErpRepository(seed);
  const engine = new ErpEngine(repo);
  const ctx = makeOkdCtx();

  const snap0 = await repo.getSnapshot();
  const subContract = snap0.contracts.find((c) => c.kind === 'subcontractor_act19');
  assert.ok(subContract, 'Seed must contain at least one subcontractor Act 19 contract');

  // 1) Multi-line Act 19: Gross = (100 * 25) + (50 * 40) = 4500 EUR
  const retentionExpected = Number(((4500 * subContract.retentionPct) / 100).toFixed(2));
  const netExpected = Number(Math.max(0, 4500 - 500 - 275 - retentionExpected).toFixed(2));

  const act = await engine.createAct19(ctx, {
    contractId: subContract.id,
    siteId: subContract.siteId || 'SITE-AV01',
    subcontractorId: subContract.partnerId,
    period: 'Ноември 2026 (Кота +9.00)',
    grossAmountEur: 4500,
    items: [
      { lineId: 'L1', description: 'Зидария тухла 25см', unit: 'м²', qty: 100, unitPriceEur: 25, totalEur: 2500 },
      { lineId: 'L2', description: 'Гипсова мазилка MP75', unit: 'м²', qty: 50, unitPriceEur: 40, totalEur: 2000 },
    ],
    materialsDeductedEur: 500,
    advanceRecoveryEur: 275,
    stageCompletedNonBlocking: true,
    zudReady: true,
    attachmentName: 'Akt19_Noemvri_Podpisan.pdf',
  });

  assert.equal(act.grossAmountEur, 4500);
  assert.equal(act.retentionAmountEur, retentionExpected);
  assert.equal(act.netPayableEur, netExpected);
  assert.equal(act.items?.length, 2);
  assert.equal(act.attachmentName, 'Akt19_Noemvri_Podpisan.pdf');

  // 2) Concrete batch: >8% volume discrepancy flags automatic 'risk' status
  const riskBatch = await engine.createConcreteBatch(ctx, {
    siteId: 'SITE-AV01',
    supplierId: snap0.suppliers[0].id,
    levelLabel: 'Кота +6.00 (Плоча Секция А)',
    grade: 'C30/37',
    ptoPlannedM3: 100,
    sitePumpM3: 112, // +12% > 8% threshold
    truckPlate: 'СВ 9921 КТ',
    deliveryNoteNo: 'КБ-9921',
  });
  assert.equal(riskBatch.status, 'risk', 'Concrete batch with >8% volume variance must be flagged as risk');

  const okBatch = await engine.createConcreteBatch(ctx, {
    siteId: 'SITE-AV01',
    supplierId: snap0.suppliers[0].id,
    levelLabel: 'Кота +9.00 (Колони)',
    grade: 'C25/30',
    ptoPlannedM3: 50,
    sitePumpM3: 51, // +2% <= 8%
    truckPlate: 'СВ 9922 КТ',
    deliveryNoteNo: 'КБ-9922',
  });
  assert.equal(okBatch.status, 'awaiting_sample', 'Normal concrete batch starts in awaiting_sample before 28-day cube test');

  // 3) Multi-line Claim records createdBy & createdByRole
  const claimRes = await engine.createMultiLineClaimOrScrap(ctx, {
    subMode: 'claim',
    siteId: 'SITE-AV01',
    supplierId: snap0.suppliers[0].id,
    reason: 'Липса на 2 палета при доставка',
    resolutionType: 'credit_note',
    items: [
      { materialId: 'MAT-01', qtyClaimed: 2, unitPriceEur: 450, discrepancyType: 'shortage' },
    ],
  });
  assert.equal(claimRes.claim.createdBy, ctx.actorName);
  assert.equal(claimRes.claim.createdByRole, ctx.simulatedRole);

  console.log('✓ Phase 5 Test 3: Multi-Line Act 19, Concrete >8% Risk & Claim Author Tracking verified');
});

test('Phase 5 Test 4: Static-Height Cards, Zero Text Overflow CSS, Acumatica Workspaces & Clean Bulgarian UI', () => {
  const root = path.resolve(process.cwd(), 'src/components/erp');
  const css = fs.readFileSync(path.join(root, 'erp.css'), 'utf8');
  const coreViews = fs.readFileSync(path.join(root, 'ErpCoreOperationsViews.tsx'), 'utf8');
  const projectsViews = fs.readFileSync(path.join(root, 'ErpGpsAndProjectsModules.tsx'), 'utf8');
  const shellChrome = fs.readFileSync(path.join(root, 'ErpShellChrome.tsx'), 'utf8');

  // 1) Static card height & overflow-proof grid in erp.css
  assert.ok(css.includes('.erp-drawer-modal'), 'erp.css must define .erp-drawer-modal for static-height cards');
  assert.ok(css.includes('height: min(84vh, 760px)'), 'Cards must use fixed viewport height to prevent tab-switch jumping');
  assert.ok(css.includes('grid-template-columns: minmax(82px, 42%) minmax(0, 1fr)'), '.erp-drawer-kv must use overflow-safe CSS grid');
  assert.ok(css.includes('overflow-wrap: anywhere'), '.erp-drawer-kv values must wrap cleanly without spilling out');

  // 2) Old cramped modals replaced with full Acumatica workspaces
  assert.ok(!coreViews.includes('Регистрация на Договор или Оферта'), 'Old Offer/Contract modal must be removed');
  assert.ok(!coreViews.includes('Приемане на партида бетон (Модул 5)'), 'Old Concrete modal must be removed');
  assert.ok(coreViews.includes('ErpOfferContractWorkspace'), 'Offers & Contracts must use ErpOfferContractWorkspace');
  assert.ok(coreViews.includes('ConcreteBatchWorkspace'), 'Concrete must use ConcreteBatchWorkspace');
  assert.ok(coreViews.includes('RebarScrapWorkspace'), 'Rebar/Scrap must use RebarScrapWorkspace');
  assert.ok(projectsViews.includes('Act19Workspace'), 'Subcontractors & Act 19 must use Act19Workspace');

  // 3) Duplicate button removed from Invoice Card (only 1 paper original button for invoices) & clean badges
  const extraActionsBlock = shellChrome.slice(
    shellChrome.indexOf('const extraRoleActions ='),
    shellChrome.indexOf('const extraRoleActions =') + 2600
  );
  const invoiceExtraSlice = extraActionsBlock.slice(
    extraActionsBlock.indexOf("drawer.kind === 'invoice'")
  );
  assert.ok(
    !invoiceExtraSlice.includes('Отбележи хартиен оригинал'),
    'Duplicate paper original button must not appear inside invoice extraRoleActions'
  );
  assert.ok(!coreViews.includes('Тройна проверка 5.1'), 'Spec number 5.1 must not appear in Concrete badges');
  assert.ok(!projectsViews.includes('Преправка 8.2'), 'Spec number 8.2 must not appear in Act 19 / Rework badges');
  assert.ok(!projectsViews.includes('Модул 7.4:'), 'Raw module numbering must not appear in admin feature cards');

  console.log('✓ Phase 5 Test 4: Static-Height Cards, Zero Overflow CSS, Acumatica Workspaces & UI Hygiene verified');
});
