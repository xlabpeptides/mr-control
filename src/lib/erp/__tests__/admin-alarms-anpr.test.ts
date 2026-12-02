import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  DEFAULT_COMPANY_PROFILE,
  DEFAULT_NUMBERING_PREFIXES,
  ERP_SCHEMA_VERSION,
  formatBgTimestamp,
  formatDirectionZoneBg,
  normalizeCameraEventStructured,
  sanitizeAlarmTextBg,
} from '../codeGenerator';
import { ErpEngine } from '../engine';
import { InMemoryErpRepository, migrateErpSnapshot } from '../repository';
import { buildDemoSeedState, createEmptyErpStateSnapshot } from '../seed';
import type { ActorContext, ErpStateSnapshot, RoleId } from '../types';
import {
  computeInvoiceVatBreakdown,
  DEFAULT_TAX_REGIMES,
  generateZddsAccountingCsv,
  getActiveTaxRegimes,
  getVatRateForRegime,
  resolveTaxRegimeMeta,
} from '../vatAndBank';

function makeActor(role: RoleId, extra?: Partial<ActorContext>): ActorContext {
  return {
    actorId: `USR-ADM-${role.toUpperCase()}`,
    actorName: `Тест ${role}`,
    actorEmail: `${role}@arteks.bg`,
    realRole: role,
    simulatedRole: role,
    systemMode: 'demo',
    ...extra,
  };
}

test('Admin Center 5-Tab Suite: Company Profile, 6+ Tax/Import Regimes reflected in Invoicing & CSV, Thresholds, Custom Numbering Prefixes & Rules', async () => {
  const seed = buildDemoSeedState(1);
  assert.equal(seed.settings.schemaVersion, ERP_SCHEMA_VERSION);
  assert.equal(seed.settings.companyProfile?.legalName, DEFAULT_COMPANY_PROFILE.legalName);
  assert.equal(seed.settings.companyProfile?.vatNumber, 'BG121011576');
  assert.equal(seed.settings.taxRegimes?.length, 6);
  assert.deepEqual(seed.settings.numberingPrefixes, DEFAULT_NUMBERING_PREFIXES);

  // Verify safe migration from legacy v3 snapshot without companyProfile / taxRegimes / numberingPrefixes
  const legacySnap: ErpStateSnapshot = {
    ...seed,
    settings: {
      ...seed.settings,
      companyName: 'ARTEKS ENGINEERING',
      companyProfile: undefined,
      taxRegimes: undefined,
      numberingPrefixes: undefined,
      schemaVersion: 3,
    },
  };
  const migrated = migrateErpSnapshot(legacySnap);
  assert.equal(migrated.settings.schemaVersion, ERP_SCHEMA_VERSION);
  assert.equal(migrated.settings.companyProfile?.legalName, 'Артекс Инженеринг АД');
  assert.equal(migrated.settings.companyProfile?.vatNumber, 'BG121011576');
  assert.equal(migrated.settings.taxRegimes?.length, 6);
  assert.equal(migrated.settings.numberingPrefixes?.order, 'ПОР');

  const repo = new InMemoryErpRepository(migrated);
  const engine = new ErpEngine(repo);
  const okd = makeActor('okd');

  // Tab 1: Update Company Profile
  const afterCompany = await engine.updateGlobalSettings(okd, {
    companyProfile: {
      ...DEFAULT_COMPANY_PROFILE,
      legalName: 'Артекс Инженеринг АД — Централа',
      iban: 'BG99UNCR70001599887766',
    },
  });
  assert.equal(afterCompany.companyName, 'Артекс Инженеринг АД — Централа');
  assert.equal(afterCompany.companyProfile?.iban, 'BG99UNCR70001599887766');

  // Tab 2: Edit EU VOP + Third-Country Import (EAD) + Reduced 9% + Add custom regime, and verify reflection in invoicing!
  const updatedTaxRegimes = [
    ...DEFAULT_TAX_REGIMES.map((r) =>
      r.id === '0_third_country_import'
        ? { ...r, customsVatPct: 20, customsDutyPct: 5 }
        : r.id === '9_reduced'
          ? { ...r, vatRatePct: 9 }
          : { ...r }
    ),
    {
      id: 'custom_12_spec',
      label: 'Специална ставка по спогодба (12%)',
      shortLabel: '12% Спогодба',
      accountingCode: 'СП-12',
      vatRatePct: 12,
      active: true,
    },
  ];
  await engine.updateGlobalSettings(okd, {
    taxRegimes: updatedTaxRegimes,
    defaultPaymentTermsDays: 45,
    defaultInvoicePriceMode: 'excl_vat',
    accountingCsvDelimiter: ';',
  });

  const snapAfterTax = await repo.getSnapshot();
  assert.equal(getActiveTaxRegimes(snapAfterTax.settings.taxRegimes).length, 7);

  // Create invoice under Third-Country Import (0% supplier VAT, +5% customs duty, +20% customs EAD VAT)
  const importInv = await engine.createInvoiceWith3WayMatch(okd, {
    number: 'IMP-2026-0091',
    supplierId: 'SUP-01',
    invoiceQty: 10,
    totalAmountEur: 10000,
    vatRegime: '0_third_country_import',
    issuedAt: '2026-11-01',
    siteAllocations: [{ siteId: 'SITE-AVIGEA', pct: 100 }],
  });
  assert.equal(importInv.vatRate, 0);
  assert.equal(importInv.netAmount, 10000);
  assert.equal(importInv.vatAmount, 0);
  assert.equal(importInv.grossAmount, 10000);
  assert.equal(importInv.customsDutyAmountEur, 500);
  assert.equal(importInv.customsVatAmountEur, 2100); // 20% on (10000 + 500)
  assert.equal(importInv.dueDate, '2026-12-01'); // SUP-01 has 30d terms (2026-11-01 + 30d)

  // Verify fallback defaultPaymentTermsDays (45d) when supplier has no custom paymentTermsDays
  const newSup = await engine.createSupplier(okd, {
    name: 'Евро Импорт Груп ООД',
    eik: '205544332',
    vatNumber: 'BG205544332',
    category: 'Вносни материали',
    contactName: 'Георги Колев',
    phone: '+359 888 112 233',
    email: 'office@euroimport.bg',
    iban: 'BG18UNCR70001522114488',
    paymentTermsDays: 0,
  });
  const fallbackTermsInv = await engine.createInvoiceWith3WayMatch(okd, {
    number: 'IMP-2026-0093',
    supplierId: newSup.id,
    invoiceQty: 2,
    totalAmountEur: 2000,
    vatRegime: '20_standard',
    issuedAt: '2026-11-01',
    siteAllocations: [{ siteId: 'SITE-AVIGEA', pct: 100 }],
  });
  assert.equal(fallbackTermsInv.dueDate, '2026-12-16'); // 2026-11-01 + 45d defaultPaymentTermsDays

  // Create invoice under EU VOP (0% invoice VAT + 20% art. 117 self-assessment)
  const vopInv = await engine.createInvoiceWith3WayMatch(okd, {
    number: 'VOP-2026-0092',
    supplierId: 'SUP-01',
    invoiceQty: 5,
    totalAmountEur: 5000,
    vatRegime: '0_eu_vop',
    issuedAt: '2026-11-05',
    siteAllocations: [{ siteId: 'SITE-AVIGEA', pct: 100 }],
  });
  assert.equal(vopInv.vatAmount, 0);
  assert.equal(vopInv.selfAssessedVat117Eur, 1000);

  // Create invoice under custom 12% regime (incl_vat reverse calc)
  const customCalc = computeInvoiceVatBreakdown(1120, 'incl_vat', 'custom_12_spec', updatedTaxRegimes);
  assert.equal(customCalc.netAmount, 1000);
  assert.equal(customCalc.vatAmount, 120);
  assert.equal(customCalc.grossAmount, 1120);

  // Verify accounting CSV reflects configured tax regimes
  const csvOut = generateZddsAccountingCsv({
    invoices: [importInv, vopInv],
    suppliers: snapAfterTax.suppliers,
    sites: snapAfterTax.sites,
    orders: snapAfterTax.orders,
    taxRegimes: snapAfterTax.settings.taxRegimes,
    delimiter: snapAfterTax.settings.accountingCsvDelimiter,
    companyProfile: snapAfterTax.settings.companyProfile,
  });
  assert.ok(csvOut.includes('ЕАД-ВНОС'));
  assert.ok(csvOut.includes('ВОП-ЧЛ117'));

  // Tab 4: Custom numbering prefix reflected immediately on new request
  await engine.updateGlobalSettings(okd, {
    numberingPrefixes: {
      ...DEFAULT_NUMBERING_PREFIXES,
      request: 'ЗАЯ',
    },
  });
  const createdReq = await engine.createRequest(okd, {
    siteId: 'SITE-AVIGEA',
    brigadeId: 'BRG-01',
    materialId: 'MAT-01',
    quantity: 2,
    neededDate: '2026-12-01',
    comment: 'Тест на префикс ЗАЯ',
  });
  assert.ok(
    createdReq.code.startsWith('ЗАЯ-2026-'),
    `Expected request code to start with ЗАЯ-2026-, got ${createdReq.code}`
  );
});

test('ANPR & Perimeter Consistency Suite: Zero contradiction (table vs drawer), 0 unloading_ramp / ISO timestamps, clean Bulgarian units & 0 native <select>', async () => {
  const repo = new InMemoryErpRepository(buildDemoSeedState(1));
  const engine = new ErpEngine(repo);
  const okd = makeActor('okd');
  const snap = await repo.getSnapshot();

  // 1) Seed CAM-01 (CB 4821 KP) must link consistently to ORD-01 (ПОР-2026-0301) with hasDocument: true
  const cam01 = snap.cameraEvents.find((c) => c.id === 'CAM-01')!;
  const normCam01 = normalizeCameraEventStructured(cam01, snap.orders, snap.deliveries);
  assert.equal(normCam01.hasDocument, true);
  assert.equal(normCam01.orderId, 'ORD-01');
  assert.equal(normCam01.mismatchType, 'none');
  assert.ok(normCam01.expectedSummary?.includes('ПОР-2026-0301'));
  assert.equal(normCam01.recognizedLoad.includes('8,4 т'), true);
  assert.equal(normCam01.eventTitle.includes('ANPR'), false);

  // Even if CAM-01 is escalated to mismatch, it keeps orderId ORD-01 and becomes quantity_mismatch (NEVER contradicting "Няма документ" vs "ПОР-2026-0301")
  const esc = await engine.escalateCameraEventToAlarm(okd, {
    cameraEventId: 'CAM-01',
    note: '+1,4 т над поръчаното количество по кантарна бележка',
  });
  assert.equal(esc.cameraEvent.status, 'mismatch');
  assert.equal(esc.cameraEvent.hasDocument, true);
  assert.equal(esc.cameraEvent.orderId, 'ORD-01');
  assert.equal(esc.cameraEvent.mismatchType, 'quantity_mismatch');
  assert.ok(esc.cameraEvent.expectedSummary?.includes('ПОР-2026-0301'));
  assert.ok(esc.cameraEvent.deviationSummary?.includes('+1,4 т'));
  assert.equal(esc.notification.title.includes('ANPR'), false);

  // 2) CAM-02 uses ДОС-2042 and 7 м³ (zero DEL-2042 / 7 m3)
  const cam02 = snap.cameraEvents.find((c) => c.id === 'CAM-02')!;
  assert.equal(cam02.deliveryId, 'ДОС-2042');
  assert.ok(cam02.recognizedLoad.includes('7 м³'));

  // 3) Formatting helpers guarantee 0 ISO T...Z strings, 0 unloading_ramp, 0 English alarm terms
  assert.equal(formatBgTimestamp('2026-11-13T09:42:00Z'), '13.11.2026 · 09:42 ч.');
  assert.equal(formatDirectionZoneBg('unloading_ramp'), 'Рампа за разтоварване');
  assert.equal(
    sanitizeAlarmTextBg('KSS Baseline v1 · Мапнати: 29 · 3-Way Match · 8.4 t · 7 m3 · DEL-2042'),
    'КСС Базова версия 1 · Свързани позиции: 29 · Тройна сверка · 8,4 т · 7 м³ · ДОС-2042'
  );

  // 4) Static UI verification across ErpGpsAndProjectsModules, ErpCoreOperationsViews, ErpShellChrome
  const erpDir = path.resolve(process.cwd(), 'src/components/erp');
  const shellSrc = fs.readFileSync(path.join(erpDir, 'ErpShellChrome.tsx'), 'utf8');
  const gpsSrc = fs.readFileSync(path.join(erpDir, 'ErpGpsAndProjectsModules.tsx'), 'utf8');
  const coreSrc = fs.readFileSync(path.join(erpDir, 'ErpCoreOperationsViews.tsx'), 'utf8');

  assert.ok(shellSrc.includes('УСТАНОВЕНО ОТКЛОНЕНИЕ'));
  assert.ok(shellSrc.includes('Очаквано по документ'));
  assert.ok(shellSrc.includes('Засечено на портала / кантара'));
  assert.ok(shellSrc.includes('Разлика / Причина'));
  assert.equal(shellSrc.includes('Описание на ANPR детекцията'), false);

  assert.ok(gpsSrc.includes('1. Фирмен профил'));
  assert.ok(gpsSrc.includes('2. Данъци, ДДС и Внос'));
  assert.ok(gpsSrc.includes('3. Контролни прагове и лимити'));
  assert.ok(gpsSrc.includes('4. Номерация и бизнес правила'));
  assert.ok(gpsSrc.includes('5. Интеграции, AI и Модули'));
  assert.ok(gpsSrc.includes('Управление на ролевата матрица за достъп, потребителски профили и NFC оторизация'));
  assert.ok(gpsSrc.includes('+ Нов потребител'));
  assert.equal(gpsSrc.includes('SOFT/HARD'), false);

  // 0 native <select> across all ERP components
  for (const fn of fs.readdirSync(erpDir).filter((f) => f.endsWith('.tsx'))) {
    const content = fs.readFileSync(path.join(erpDir, fn), 'utf8');
    assert.equal(/<select[\s>]/g.test(content), false, `Found forbidden native <select> in ${fn}`);
  }
  assert.ok(coreSrc.includes('Преглед') && coreSrc.includes('Ескалирай'));
});

test('Pre-Meeting Audit 6-Point Suite: Custom VAT Regime in Engine & Split-Screen UI, Custom Numbering Prefixes (Site/WH/Supplier/Subcontractor/DMA), Site Costing & Storage Rules', async () => {
  const emptySnap = createEmptyErpStateSnapshot();
  assert.equal(emptySnap.settings.orderOfferRequiredThresholdEur, 1000);

  const repo = new InMemoryErpRepository(buildDemoSeedState(1));
  const engine = new ErpEngine(repo);
  const okd = makeActor('okd');

  // 1) Add custom VAT regime (15%) and verify resolveTaxRegimeMeta, getVatRateForRegime & createInvoiceWith3WayMatch never crash
  const customRegimes = [
    ...DEFAULT_TAX_REGIMES.map((r) => ({ ...r })),
    {
      id: 'custom_15_eu_spec',
      label: 'Специален режим 15% по договор',
      shortLabel: '15% Договор',
      accountingCode: 'ДР-15',
      vatRatePct: 15,
      active: true,
    },
  ];
  await engine.updateGlobalSettings(okd, {
    taxRegimes: customRegimes,
    defaultInvoicePriceMode: 'incl_vat',
    numberingPrefixes: {
      ...DEFAULT_NUMBERING_PREFIXES,
      site: 'ОБ',
      warehouse: 'СКЛ',
      supplier: 'ДОСТ',
      subcontractor: 'ПОД',
      dma: 'МАШ',
    },
  });

  const snapCfg = await repo.getSnapshot();
  assert.equal(getVatRateForRegime('custom_15_eu_spec', snapCfg.settings.taxRegimes), 15);
  assert.equal(
    resolveTaxRegimeMeta('custom_15_eu_spec', snapCfg.settings.taxRegimes).shortLabel,
    '15% Договор'
  );

  const customInv = await engine.createInvoiceWith3WayMatch(okd, {
    number: 'CUST-2026-7701',
    supplierId: 'SUP-01',
    invoiceQty: 1,
    totalAmountEur: 1150,
    priceMode: 'incl_vat',
    vatRegime: 'custom_15_eu_spec',
    issuedAt: '2026-11-20',
    siteAllocations: [{ siteId: 'SITE-AVIGEA', pct: 100 }],
  });
  assert.equal(customInv.vatRate, 15);
  assert.equal(customInv.netAmount, 1000);
  assert.equal(customInv.vatAmount, 150);
  assert.equal(customInv.grossAmount, 1150);

  // 2) Verify custom prefixes for Site/Warehouse, Supplier, Subcontractor, and DMA
  const createdSite = await engine.createSite(okd, {
    name: 'Сграда Изумруд',
    location: 'гр. София, кв. Изток',
    address: 'гр. София, кв. Изток, ул. Самоков 12',
    lat: 42.671,
    lng: 23.355,
    client: 'Артекс Инженеринг АД',
    technicalManager: 'инж. Петър Василев',
    responsiblePersons: 'инж. Петър Василев',
    startDate: '2026-11-20',
    endDate: '2028-06-30',
    budgetEur: 2500000,
    limitMode: 'soft',
  });
  assert.equal(createdSite.site.code, 'ОБ-005');
  assert.equal(createdSite.warehouse.code, 'СКЛ-005');

  const createdSup = await engine.createSupplier(okd, {
    name: 'Балкан Стомана АД',
    eik: '206677889',
    category: 'Арматура',
    contactName: 'Иван Петков',
    phone: '+359 888 555 444',
    email: 'sales@balkansteel.bg',
    paymentTermsDays: 30,
  });
  assert.equal(createdSup.code, 'ДОСТ-0005');

  const createdSub = await engine.createSubcontractor(okd, {
    name: 'Кофраж Експерт ООД',
    eik: '207788991',
    specialty: 'Кофраж и арматура',
    contactPerson: 'Стефан Илиев',
    phone: '+359 889 222 333',
    siteIds: ['SITE-AV01'],
  });
  assert.equal(createdSub.code, 'ПОД-0004');

  const createdDma = await engine.createDmaAsset(okd, {
    name: 'Перфоратор Bosch GBH 8-45 DV',
    category: 'machine',
    manufacturer: 'Bosch',
    model: 'GBH 8-45 DV',
    serialNumber: 'BSH-2026-9981',
    acquiredAt: '2026-11-20',
    supplierId: 'SUP-01',
    priceEur: 1450,
    warrantyUntil: '2029-11-20',
    locationType: 'warehouse',
    warehouseId: 'WH-CS',
    responsiblePerson: 'Стефан Колев',
    status: 'free',
    hasGpsTracker: false,
  });
  assert.ok(
    createdDma.inventoryNo.startsWith('МАШ-MCH-'),
    `Expected DMA code to start with МАШ-MCH-, got ${createdDma.inventoryNo}`
  );

  // 3) Static audit guards for ErpOperationsModules, ErpNomenclatureAndReports, ErpInteractivePresentation, ErpShellChrome & storage.rules
  const rootDir = process.cwd();
  const opsSrc = fs.readFileSync(path.join(rootDir, 'src/components/erp/ErpOperationsModules.tsx'), 'utf8');
  assert.equal(opsSrc.includes('INVOICE_VAT_REGIME_META[vatRegime]'), false);
  assert.ok(opsSrc.includes('resolveTaxRegimeMeta(vatRegime, state.settings.taxRegimes).shortLabel'));
  assert.ok(opsSrc.includes('getActiveTaxRegimes(state.settings.taxRegimes)'));
  assert.ok(opsSrc.includes("state.settings.defaultInvoicePriceMode || 'excl_vat'"));

  const repSrc = fs.readFileSync(path.join(rootDir, 'src/components/erp/ErpNomenclatureAndReports.tsx'), 'utf8');
  assert.equal(repSrc.includes("s.code === 'AV-01'"), false);
  assert.ok(repSrc.includes('a.spentEur / confirmedRzpSqm'));
  assert.equal(repSrc.includes('18500'), false, 'Без хардкоднати резервни площи РЗП');
  assert.ok(repSrc.includes('Липсва РЗП'));
  assert.ok(repSrc.includes('Оставащ бюджет (%)'));
  assert.equal(repSrc.includes('Марж спрямо бюджет'), false);
  assert.ok(repSrc.includes('Вложено_EUR: r.analytics.spentEur'));

  const presSrc = fs.readFileSync(path.join(rootDir, 'src/components/erp/ErpInteractivePresentation.tsx'), 'utf8');
  assert.equal(presSrc.includes('Split-Screen'), false);
  assert.equal(presSrc.includes('3-Way Match'), false);

  const shellSrc = fs.readFileSync(path.join(rootDir, 'src/components/erp/ErpShellChrome.tsx'), 'utf8');
  assert.ok(shellSrc.includes('Покажи обхвата по ТЗ v7.2 за този екран'));

  const storageRules = fs.readFileSync(path.join(rootDir, 'storage.rules'), 'utf8');
  assert.ok(storageRules.includes('application/vnd.openxmlformats-officedocument.*'));
  assert.ok(storageRules.includes('application/vnd.ms-excel|text/csv|text/plain'));
});

test('Approvals <-> Alarms 1:1 Single Source of Truth, Pre-Approval Review Drawer, Act 19 / Ф-2026-8412 / РК-2026-093 / РК-2026-320 Sync & Auto-Resolution', async () => {
  const { computeSubItemBadge, getPendingApprovalEntities } = await import('../catalog');

  const seed = buildDemoSeedState(1);
  const pendingSeed = getPendingApprovalEntities(seed, 'all');
  const badgeApprovals = computeSubItemBadge('adm_approvals', seed, 'all');
  assert.equal(badgeApprovals.count, pendingSeed.total);

  // Verify Ф-2026-8412 (€3 312 mismatch_hold), РК-2026-093 (€1 326 pending), А19-2026-041 (€132 625 for_approval)
  assert.ok(
    pendingSeed.pendingMismatchInvoices.some(
      (i) => i.number === 'Ф-2026-8412' && i.threeWayMatch.varianceEur === 3312
    ),
    'Ф-2026-8412 (€3 312) must be in pending mismatch_hold invoices'
  );
  assert.ok(
    pendingSeed.pendingClaims.some(
      (c) => c.code === 'РК-2026-093' && c.amountEur === 1326 && c.siteId === 'SITE-AV03'
    ),
    'РК-2026-093 (€1 326, Витания) must be in pending claims'
  );
  assert.ok(
    pendingSeed.pendingAct19.some(
      (a) => a.code === 'А19-2026-041' && a.netPayableEur === 132625
    ),
    'А19-2026-041 (€132 625) must be in pending Act 19 approvals'
  );

  // Count active approval-linked alarms in notifications and verify 1:1 correspondence with pending approvals!
  const countActiveApprovalAlarms = (snap: ErpStateSnapshot) => {
    const p = getPendingApprovalEntities(snap, 'all');
    const pendingIds = new Set<string>([
      ...p.pendingStornos.map((x) => `movement::${x.id}`),
      ...p.pendingMismatchInvoices.map((x) => `invoice::${x.id}`),
      ...p.pendingClaims.map((x) => `claim::${x.id}`),
      ...p.pendingAct19.map((x) => `act19::${x.id}`),
      ...p.pendingVipChanges.map((x) => `vip::${x.id}`),
    ]);
    return snap.notifications.filter(
      (n) => !n.resolved && n.entityType && n.entityId && pendingIds.has(`${n.entityType}::${n.entityId}`)
    ).length;
  };
  assert.equal(
    countActiveApprovalAlarms(seed),
    pendingSeed.total,
    'Active approval alarms must match pending approvals 1:1'
  );

  // Verify РК-2026-320 conflict healing + KSS Baseline v1 categorization in migrateErpSnapshot
  const conflictedSnap: ErpStateSnapshot = {
    ...seed,
    settings: { ...seed.settings, schemaVersion: 4 },
    deliveries: [
      ...seed.deliveries,
      {
        ...seed.deliveries[0],
        id: 'DEL-2594',
        code: 'ДОС-2594',
        materialId: 'MAT-01',
      },
    ],
    claims: [
      ...seed.claims,
      {
        id: 'CLM-2026-320',
        code: 'РК-2026-320',
        kind: 'supplier_claim',
        siteId: 'SITE-AV03',
        deliveryId: 'DEL-2594',
        materialId: 'MAT-01', // conflicting rebar!
        qty: 10,
        amountEur: 8900,
        reason: 'Мокра вата и нарушена опаковка при разтоварване',
        holdPayment: true,
        status: 'pending',
        createdAt: '2026-11-15T11:00:00Z',
      },
    ],
    notifications: [
      ...seed.notifications,
      {
        id: 'NTF-CLM-320',
        icon: 'alert',
        tone: 'red',
        title: 'Рекламация от рампата РК-2026-320',
        desc: 'ДОС-2594 (Арматура B500B Ф12) — плащането е задържано',
        timeLabel: '11:00',
        module: 1,
        siteId: 'SITE-AV03',
        entityType: 'claim',
        entityId: 'CLM-2026-320',
        read: false,
        resolved: false,
        createdAt: '2026-11-15T11:00:00Z',
      },
      {
        id: 'NTF-KSS-BASE',
        icon: 'doc',
        tone: 'amber',
        title: 'КСС Базова версия 1 (Сграда Авигея · ж.к. Дружба): €842 500',
        desc: 'Свързани: 29, СМР услуги: 4, Чакащи свързване: 0.',
        timeLabel: '09:00',
        module: 2,
        siteId: 'SITE-AVIGEA',
        entityType: 'kss_revision',
        entityId: 'KREV-01',
        read: false,
        resolved: false,
        createdAt: '2026-11-15T09:00:00Z',
      },
    ],
  };

  const healed = migrateErpSnapshot(conflictedSnap);
  const healedClm320 = healed.claims.find((c) => c.code === 'РК-2026-320')!;
  const healedNtf320 = healed.notifications.find((n) => n.id === 'NTF-CLM-320')!;
  assert.equal(healedClm320.materialId, 'MAT-06', 'РК-2026-320 material must be unified to каменна вата (MAT-06)');
  assert.equal(healedClm320.deliveryId, undefined, 'Conflicting rebar delivery ДОС-2594 must be unlinked');
  assert.equal(healedNtf320.desc.includes('ДОС-2594'), false);
  assert.equal(healedNtf320.desc.includes('Арматура'), false);
  assert.ok(healedNtf320.desc.includes('Мокра вата') && healedNtf320.desc.includes('8'));

  const healedKssNtf = healed.notifications.find((n) => n.id === 'NTF-KSS-BASE')!;
  assert.equal(healedKssNtf.entityType, 'kss_revision');
  assert.equal(healedKssNtf.module, 12);
  assert.equal(healedKssNtf.tone, 'blue', 'KSS Baseline v1 with 0 unmapped violations must be info tone (blue)');

  // Verify transactional approval & rejection auto-resolves linked alarms & keeps 1:1 parity!
  const repo = new InMemoryErpRepository(seed);
  const engine = new ErpEngine(repo);
  const okd = makeActor('okd');

  // 1) Approve Act 19 (A19-01 / А19-2026-041) -> alarm NTF-03 auto-resolves!
  await engine.approveAct19(okd, 'A19-01', 'Проверени количества и ЗУТ актове');
  let snapAfter = await repo.getSnapshot();
  assert.equal(snapAfter.notifications.find((n) => n.entityId === 'A19-01')?.resolved, true);
  assert.equal(countActiveApprovalAlarms(snapAfter), getPendingApprovalEntities(snapAfter, 'all').total);

  // 2) Reject Claim РК-2026-093 without reason throws ValidationError; with reason auto-resolves NTF-01!
  await assert.rejects(
    () => engine.rejectClaim(okd, { claimId: 'CLM-2026-093', reason: '   ' }),
    /причина/i
  );
  await engine.rejectClaim(okd, {
    claimId: 'CLM-2026-093',
    reason: 'Доставчикът подмени всички 18 пакета за своя сметка на рампата',
  });
  snapAfter = await repo.getSnapshot();
  assert.equal(snapAfter.notifications.find((n) => n.entityId === 'CLM-2026-093')?.resolved, true);
  assert.equal(countActiveApprovalAlarms(snapAfter), getPendingApprovalEntities(snapAfter, 'all').total);

  // 3) Reject Invoice Ф-2026-8412 with mandatory reason -> alarm auto-resolves!
  await engine.rejectInvoice(okd, {
    invoiceId: 'INV-2026-8412',
    reason: 'Липсва поръчка и стокова разписка — върната на доставчика за анулиране',
  });
  snapAfter = await repo.getSnapshot();
  assert.equal(snapAfter.notifications.find((n) => n.entityId === 'INV-2026-8412')?.resolved, true);
  assert.equal(countActiveApprovalAlarms(snapAfter), getPendingApprovalEntities(snapAfter, 'all').total);
  assert.ok(snapAfter.auditLogs.some((a) => a.action === 'REJECT_INVOICE'));

  // Static UI guard: EVERY modal/drawer in ErpShellChrome (including approval review) must use standard modal-backdrop + modal-card erp-drawer-modal (zero unstyled drawer-backdrop)
  const shellFullSrc = fs.readFileSync(
    path.join(process.cwd(), 'src/components/erp/ErpShellChrome.tsx'),
    'utf8'
  );
  assert.equal(shellFullSrc.includes('drawer-backdrop'), false);
  assert.equal(shellFullSrc.includes('drawer-panel'), false);
  assert.ok(shellFullSrc.includes('modal-card erp-drawer-modal'));
});

test('OriginBadge UI suppression, Topbar clean ARTEKS ERP indicator & Safe Reset preservation', async () => {
  const rootDir = process.cwd();
  const iconsSrc = fs.readFileSync(path.join(rootDir, 'src/components/erp/ErpIcons.tsx'), 'utf8');
  const badgeStart = iconsSrc.indexOf('export function OriginBadge');
  assert.ok(badgeStart >= 0);
  const badgeBody = iconsSrc.slice(badgeStart, iconsSrc.indexOf('\n}', badgeStart));
  assert.ok(badgeBody.includes('return null'));
  assert.equal(/РЕАЛЕН|ТЕСТ|ДЕМО/.test(badgeBody), false);

  const shellSrc = fs.readFileSync(path.join(rootDir, 'src/components/erp/ErpShellChrome.tsx'), 'utf8');
  assert.ok(shellSrc.includes('АРТЕКС ERP'));
  assert.equal(shellSrc.includes('АРТЕКС ERP ·'), false);
  assert.equal(shellSrc.includes('ДЕМО (ТЕСТ)'), false);
  assert.equal(shellSrc.includes('РЕАЛНИ ДАННИ'), false);
  assert.equal(shellSrc.includes('Демо режим'), false);

  const adminSrc = fs.readFileSync(path.join(rootDir, 'src/components/erp/ErpGpsAndProjectsModules.tsx'), 'utf8');
  assert.ok(
    adminSrc.includes('resetDemoData'),
    'Administrative Safe Reset option in Settings -> Tab 5 must remain intact'
  );

  // Verify newly created records keep internal RecordOrigin type without attaching ТЕСТ/ДЕМО text to codes or comments
  const seed = buildDemoSeedState(1);
  const repo = new InMemoryErpRepository(seed);
  const engine = new ErpEngine(repo);
  const okd = makeActor('okd');

  const req = await engine.createRequest(okd, {
    siteId: 'SITE-AV01',
    brigadeId: seed.brigades[0].id,
    materialId: 'MAT-01',
    quantity: 5,
    neededDate: '2026-11-28',
    comment: 'Доставка за плоча кота +3.20',
  });
  assert.equal(req.recordOrigin, 'demo_test');
  assert.equal(/ДЕМО|ТЕСТ|РЕАЛЕН/i.test(req.code), false);
  assert.equal(/ДЕМО|ТЕСТ|РЕАЛЕН/i.test(req.comment || ''), false);
});
