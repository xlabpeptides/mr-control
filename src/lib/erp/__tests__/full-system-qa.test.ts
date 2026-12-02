import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ERP_ROLES,
  MENU_BY_ROLE,
  SCREEN_LABELS,
  computeSubItemBadge,
} from '../catalog';
import {
  ERP_SCHEMA_VERSION,
  buildInitialOkd20PointChecklist,
  resolveSiteResponsibleContacts,
} from '../codeGenerator';
import {
  ErpEngine,
  computeKssSiteCosting,
  computeSiteAnalytics,
} from '../engine';
import {
  canPerformAction,
  canSeePrices,
  canViewModule,
  getLockedSiteIdForRole,
  isReadOnlyRole,
} from '../rbac';
import { InMemoryErpRepository, migrateErpSnapshot } from '../repository';
import {
  CONSOLIDATED_PARENT_TABS,
  resolveNotificationTargetTab,
  resolveRouteForRole,
  resolveViewScreen,
} from '../routing';
import { buildDemoSeedState } from '../seed';
import { compressImageFileToDataUrl } from '../storage';
import {
  InsufficientStockError,
  PermissionError,
  ValidationError,
  type ActorContext,
  type RoleId,
} from '../types';
import {
  computeInvoiceVatBreakdown,
  generateZddsAccountingCsv,
  getInvoiceCostingAmount,
  getInvoiceGrossAmount,
  getInvoiceNetAmount,
  getInvoiceVatAmount,
  parseBankStatementFile,
} from '../vatAndBank';

function makeQaActor(role: RoleId, extra?: Partial<ActorContext>): ActorContext {
  return {
    actorId: `USR-QA-${role.toUpperCase()}`,
    actorName: `QA Одитор (${role})`,
    actorEmail: `${role}@arteks.bg`,
    realRole: role,
    simulatedRole: role,
    systemMode: 'demo',
    ...extra,
  };
}

// ============================================================================
// ВЕРИГА 1: СНАБДЯВАНЕ -> СКЛАД -> ФИНАНСИ (ЗДДС) -> СЕБЕСТОЙНОСТ (End-to-End)
// ============================================================================

test('QA Верига 1.1 – 1.3: Заявка от обект OBJ-003 (Сграда Авигея) с дробно к-во 0.5 -> Оферта и Поръчка към SUP-0001 -> Прием на рампа в WH-003 и запис в rep_ledger', async () => {
  const repo = new InMemoryErpRepository(buildDemoSeedState(1));
  const engine = new ErpEngine(repo);

  const siteManager = makeQaActor('site_manager');
  const buyer = makeQaActor('buyer');
  const storekeeper = makeQaActor('storekeeper');

  const snap0 = await repo.getSnapshot();
  const avigeaSite = snap0.sites.find((s) => s.code === 'OBJ-003' || s.id === 'SITE-AVIGEA')!;
  assert.ok(avigeaSite, 'Обект OBJ-003 (Сграда Авигея) трябва да съществува');
  const wh003 = snap0.warehouses.find((w) => w.code === 'WH-003' || w.id === 'WH-AVIGEA')!;
  assert.ok(wh003, 'Склад WH-003 трябва да съществува');
  const sup0001 = snap0.suppliers.find((s) => s.code === 'SUP-0001' || s.id === 'SUP-01')!;
  assert.ok(sup0001, 'Доставчик SUP-0001 трябва да съществува');

  const beforeReqBadge = computeSubItemBadge('proc_requests', snap0).count;

  // 1.1 Многоредова заявка с 2 артикула (единият с дробно количество 0.5)
  const req = await engine.createRequest(siteManager, {
    siteId: avigeaSite.id,
    brigadeId: 'BRG-01',
    neededDate: '2026-11-28',
    comment: 'QA Верига 1.1 многоредова заявка с дробно количество',
    items: [
      { materialId: 'MAT-01', qtyRequested: 0.5, note: 'Дробно количество 0.5 т арматура' },
      { materialId: 'MAT-02', qtyRequested: 4, note: 'Втора позиция по заявката' },
    ],
  });

  assert.match(req.code, /^ЗП-2026-\d{4}$/, 'Заявката трябва да получи номер ЗП-2026-XXXX');
  assert.equal(req.items?.length, 2, 'Заявката трябва да съдържа 2 реда');
  assert.equal(req.items?.[0].qtyRequested, 0.5, 'Дробното количество 0.5 трябва да се запази без закръгляне до 1');
  assert.ok(req.items?.[0].unit && req.items[0].unit.length > 0, 'Мерната единица на ред 1 трябва да е видима');
  assert.ok(req.items?.[1].unit && req.items[1].unit.length > 0, 'Мерната единица на ред 2 трябва да е видима');

  const snapAfterReq = await repo.getSnapshot();
  const afterReqBadge = computeSubItemBadge('proc_requests', snapAfterReq).count;
  assert.equal(afterReqBadge, beforeReqBadge + 1, 'Баджът на proc_requests в лявото меню трябва да се увеличи с +1');

  // 1.2 Оферта и Поръчка от Баер към SUP-0001
  const offer1 = await engine.createOffer(buyer, {
    supplierId: sup0001.id,
    siteId: avigeaSite.id,
    materialId: 'MAT-01',
    unitPriceEur: 890,
    validUntil: '2027-06-30',
    isFramework: false,
    isClosedOffer: false,
  });
  const offer2 = await engine.createOffer(buyer, {
    supplierId: sup0001.id,
    siteId: avigeaSite.id,
    materialId: 'MAT-02',
    unitPriceEur: 95,
    validUntil: '2027-06-30',
    isFramework: false,
    isClosedOffer: false,
  });
  assert.match(offer1.code, /^ОФ-2026-\d{4}$/);
  assert.match(offer2.code, /^ОФ-2026-\d{4}$/);

  const order = await engine.createOrder(buyer, {
    requestIds: [req.id],
    supplierId: sup0001.id,
    siteId: avigeaSite.id,
    offerId: offer1.id,
    items: [
      { materialId: 'MAT-01', quantity: 0.5, unitPriceEur: 890, siteId: avigeaSite.id },
      { materialId: 'MAT-02', quantity: 4, unitPriceEur: 95, siteId: avigeaSite.id },
    ],
  });

  assert.match(order.code, /^ПОР-2026-\d{4}$/, 'Поръчката трябва да получи номер ПОР-2026-XXXX');
  assert.equal(order.items.length, 2);
  assert.equal(order.items[0].qtyOrdered, 0.5);
  assert.equal(order.items[1].qtyOrdered, 4);
  assert.equal(order.totalAmountEur, 445 + 380);

  const snapAfterOrd = await repo.getSnapshot();
  const updatedReq = snapAfterOrd.requests.find((r) => r.id === req.id)!;
  assert.equal(updatedReq.status, 'ordered', 'Статусът на заявката трябва да стане ordered');

  // 1.3 Прием на рампа от Домакин в склад WH-003 (WH-AVIGEA)
  const stockMat1Before =
    snapAfterOrd.inventory.find((i) => i.warehouseId === wh003.id && i.materialId === 'MAT-01')?.qty || 0;
  const stockMat2Before =
    snapAfterOrd.inventory.find((i) => i.warehouseId === wh003.id && i.materialId === 'MAT-02')?.qty || 0;

  const delivRes = await engine.confirmDelivery(storekeeper, {
    orderId: order.id,
    supplierId: sup0001.id,
    toWarehouseId: wh003.id,
    siteId: avigeaSite.id,
    hasDamage: false,
    items: [
      { materialId: 'MAT-01', qtyExpected: 0.5, qtyReceived: 0.5, unitPriceEur: 890 },
      { materialId: 'MAT-02', qtyExpected: 4, qtyReceived: 4, unitPriceEur: 95 },
    ],
  });

  assert.match(delivRes.delivery.code, /^ДОС-2026-\d{4}$/, 'Приемът трябва да получи номер ДОС-2026-XXXX');
  const snapAfterDeliv = await repo.getSnapshot();
  const stockMat1After =
    snapAfterDeliv.inventory.find((i) => i.warehouseId === wh003.id && i.materialId === 'MAT-01')?.qty || 0;
  const stockMat2After =
    snapAfterDeliv.inventory.find((i) => i.warehouseId === wh003.id && i.materialId === 'MAT-02')?.qty || 0;

  assert.equal(stockMat1After, stockMat1Before + 0.5, 'Наличността на MAT-01 в WH-003 трябва да се увеличи с +0.5');
  assert.equal(stockMat2After, stockMat2Before + 4, 'Наличността на MAT-02 в WH-003 трябва да се увеличи с +4');

  const receiptMovements = snapAfterDeliv.stockMovements.filter(
    (m) => m.deliveryId === delivRes.delivery.id && m.type === 'receipt'
  );
  assert.equal(receiptMovements.length, 2, 'В rep_ledger (erp_stock_movements) трябва да има 2 приходни движения');
});

test('QA Верига 1.2B (Одит на многоредова оферта > 1000 EUR): createOrder трябва да разпознава всички позиции в offer.items[], а не само първата в offer.materialId', async () => {
  const repo = new InMemoryErpRepository(buildDemoSeedState(1));
  const engine = new ErpEngine(repo);
  const buyer = makeQaActor('buyer');

  // Създаваме 1 многоредова оферта с 2 позиции (MAT-01 и MAT-02) за над 1000 EUR
  const multiOffer = await engine.createOffer(buyer, {
    supplierId: 'SUP-01',
    siteId: 'SITE-AVIGEA',
    validUntil: '2027-06-30',
    isFramework: false,
    isClosedOffer: false,
    items: [
      {
        lineId: 'LN-1',
        materialName: 'Арматура B500C',
        materialId: 'MAT-01',
        unit: 'т',
        quantity: 0.5,
        offeredUnitPriceEur: 890,
        activePriceEur: 900,
        activePriceSource: 'Каталог',
        varianceEurPerUnit: -10,
        variancePct: -1.1,
        lineOfferedTotalEur: 445,
        lineActiveTotalEur: 450,
        lineSavingsEur: 5,
      },
      {
        lineId: 'LN-2',
        materialName: 'Арматура B500B Ф16',
        materialId: 'MAT-02',
        unit: 'т',
        quantity: 10,
        offeredUnitPriceEur: 95,
        activePriceEur: 98,
        activePriceSource: 'Каталог',
        varianceEurPerUnit: -3,
        variancePct: -3.1,
        lineOfferedTotalEur: 950,
        lineActiveTotalEur: 980,
        lineSavingsEur: 30,
      },
    ],
  });

  // Поръчка за 1395 EUR (> 1000 EUR праг по т. 3.6), свързана с многоредовата оферта multiOffer.id:
  const ord = await engine.createOrder(buyer, {
    requestIds: [],
    supplierId: 'SUP-01',
    siteId: 'SITE-AVIGEA',
    offerId: multiOffer.id,
    items: [
      { materialId: 'MAT-01', quantity: 0.5, unitPriceEur: 890, siteId: 'SITE-AVIGEA' },
      { materialId: 'MAT-02', quantity: 10, unitPriceEur: 95, siteId: 'SITE-AVIGEA' },
    ],
  });
  assert.equal(ord.items.length, 2);
});

test('QA Верига 1.4 – 1.5: Входящи фактури, ЗДДС математика (Случай А/Б/В), автоматичен падеж и Тройна сверка (matched vs mismatch_hold + червена аларма)', async () => {
  const repo = new InMemoryErpRepository(buildDemoSeedState(1));
  const engine = new ErpEngine(repo);
  const buyer = makeQaActor('buyer');
  const storekeeper = makeQaActor('storekeeper');
  const operator = makeQaActor('operator');

  // Подготви поръчка за 875.00 EUR без ДДС (съвпадаща с РД-2026-009 на SUP-01 за MAT-01) и пълна доставка
  const ord = await engine.createOrder(buyer, {
    requestIds: [],
    supplierId: 'SUP-01',
    siteId: 'SITE-AVIGEA',
    status: 'draft',
    items: [{ materialId: 'MAT-01', quantity: 1, unitPriceEur: 875, siteId: 'SITE-AVIGEA' }],
  });
  const deliv = await engine.confirmDelivery(storekeeper, {
    orderId: ord.id,
    supplierId: 'SUP-01',
    toWarehouseId: 'WH-AVIGEA',
    siteId: 'SITE-AVIGEA',
    hasDamage: false,
    items: [{ materialId: 'MAT-01', qtyExpected: 1, qtyReceived: 1, unitPriceEur: 875 }],
  });

  // Случай А: Без ДДС (excl_vat) + 20% Стандартна -> 875.00 EUR -> ДО: 875, ДДС: 175, Общо: 1050 + 3-Way Match = matched
  const invA = await engine.createInvoiceWith3WayMatch(operator, {
    number: 'Ф-2026-9001',
    supplierId: 'SUP-01',
    orderId: ord.id,
    deliveryId: deliv.delivery.id,
    invoiceQty: 1,
    totalAmountEur: 875,
    priceMode: 'excl_vat',
    vatRegime: '20_standard',
    issuedAt: '2026-11-01',
    siteAllocations: [{ siteId: 'SITE-AVIGEA', pct: 100 }],
    physicalOriginalReceived: true,
    receiptPhase: 'phase2_original',
  });
  assert.equal(getInvoiceNetAmount(invA), 875);
  assert.equal(getInvoiceVatAmount(invA), 175);
  assert.equal(getInvoiceGrossAmount(invA), 1050);
  assert.equal(invA.threeWayMatch.status, 'matched', 'Пълно съвпадение по ДО трябва да даде matched');

  // Проверка на автоматичен падеж (SUP-01 е с 30 дни отложено плащане -> 2026-11-01 + 30 дни = 2026-12-01)
  const sup01 = (await repo.getSnapshot()).suppliers.find((s) => s.id === 'SUP-01')!;
  assert.equal(sup01.paymentTermsDays, 30);
  assert.equal(invA.dueDate, '2026-12-01', 'dueDate трябва да е issuedAt + paymentTermsDays');

  // Случай Б: С вкл. ДДС (incl_vat) + 20% Стандартна -> 1050.00 EUR -> обратно изчисление ДО: 875, ДДС: 175, Общо: 1050
  // (отделна поръчка + доставка — същата доставка вече е фактурирана с Ф-2026-9001 и повторното фактуриране се задържа)
  const ordB = await engine.createOrder(buyer, {
    requestIds: [],
    supplierId: 'SUP-01',
    siteId: 'SITE-AVIGEA',
    status: 'draft',
    items: [{ materialId: 'MAT-01', quantity: 1, unitPriceEur: 875, siteId: 'SITE-AVIGEA' }],
  });
  const delivB = await engine.confirmDelivery(storekeeper, {
    orderId: ordB.id,
    supplierId: 'SUP-01',
    toWarehouseId: 'WH-AVIGEA',
    siteId: 'SITE-AVIGEA',
    hasDamage: false,
    items: [{ materialId: 'MAT-01', qtyExpected: 1, qtyReceived: 1, unitPriceEur: 875 }],
  });
  const invB = await engine.createInvoiceWith3WayMatch(operator, {
    number: 'Ф-2026-9002',
    supplierId: 'SUP-01',
    orderId: ordB.id,
    deliveryId: delivB.delivery.id,
    invoiceQty: 1,
    totalAmountEur: 1050,
    priceMode: 'incl_vat',
    vatRegime: '20_standard',
    issuedAt: '2026-11-05',
    siteAllocations: [{ siteId: 'SITE-AVIGEA', pct: 100 }],
  });
  assert.equal(getInvoiceNetAmount(invB), 875);
  assert.equal(getInvoiceVatAmount(invB), 175);
  assert.equal(getInvoiceGrossAmount(invB), 1050);
  assert.equal(invB.threeWayMatch.status, 'matched');

  // Случай Б-2: Тест за точност до цент при 1200.00 EUR с вкл. ДДС -> ДО: 1000.00, ДДС: 200.00, Общо: 1200.00
  const vat1200 = computeInvoiceVatBreakdown(1200, 'incl_vat', '20_standard');
  assert.equal(vat1200.netAmount, 1000);
  assert.equal(vat1200.vatAmount, 200);
  assert.equal(vat1200.grossAmount, 1200);

  // Случай В: 0% чл. 163а Обратно начисляване и Без ДДС (нерег. по ЗДДС)
  const vat163a = computeInvoiceVatBreakdown(850, 'excl_vat', '0_art163a_reverse');
  assert.equal(vat163a.netAmount, 850);
  assert.equal(vat163a.vatAmount, 0);
  assert.equal(vat163a.grossAmount, 850);

  const invExempt = await engine.createInvoiceWith3WayMatch(operator, {
    number: 'Ф-2026-9003',
    supplierId: 'SUP-01',
    invoiceQty: 1,
    totalAmountEur: 500,
    priceMode: 'excl_vat',
    vatRegime: 'exempt_no_vat',
    issuedAt: '2026-11-10',
    siteAllocations: [{ siteId: 'SITE-AVIGEA', pct: 100 }],
  });
  assert.equal(getInvoiceVatAmount(invExempt), 0);
  assert.equal(getInvoiceCostingAmount(invExempt), 500);

  // 1.5 Тройна сверка с разлика в цена/количество -> mismatch_hold + червена аларма
  const alarmsBefore = computeSubItemBadge('adm_limits', await repo.getSnapshot()).count;
  const invMismatch = await engine.createInvoiceWith3WayMatch(operator, {
    number: 'Ф-2026-9004-ERR',
    supplierId: 'SUP-01',
    orderId: ord.id,
    deliveryId: deliv.delivery.id,
    invoiceQty: 2, // поръчано 1, прието 1, фактурирано 2
    totalAmountEur: 1780,
    priceMode: 'excl_vat',
    vatRegime: '20_standard',
    issuedAt: '2026-11-12',
    siteAllocations: [{ siteId: 'SITE-AVIGEA', pct: 100 }],
  });
  assert.equal(invMismatch.threeWayMatch.status, 'mismatch_hold');
  const alarmsAfter = computeSubItemBadge('adm_limits', await repo.getSnapshot()).count;
  assert.equal(alarmsAfter, alarmsBefore + 1, 'При mismatch_hold трябва автоматично да се вдигне аларма в adm_limits');
});

test('QA Верига 1.6 – 1.7A: ЗДДС CSV експорт (17 колони, UTF-8 BOM, 10-цифрен номер), Импорт на банков файл с 4 сценария, Сигнал ОКД и Себестойност на фактура по ДО', async () => {
  const repo = new InMemoryErpRepository(buildDemoSeedState(1));
  const engine = new ErpEngine(repo);
  const buyer = makeQaActor('buyer');
  const storekeeper = makeQaActor('storekeeper');
  const operator = makeQaActor('operator');
  const okd = makeQaActor('okd');

  // Създаваме и одобряваме чиста фактура за 875 EUR ДО (1050.00 EUR с ДДС) + блокирана фактура
  const ord = await engine.createOrder(buyer, {
    requestIds: [],
    supplierId: 'SUP-01',
    siteId: 'SITE-AVIGEA',
    status: 'draft',
    items: [{ materialId: 'MAT-01', quantity: 1, unitPriceEur: 875, siteId: 'SITE-AVIGEA' }],
  });
  const deliv = await engine.confirmDelivery(storekeeper, {
    orderId: ord.id,
    supplierId: 'SUP-01',
    toWarehouseId: 'WH-AVIGEA',
    siteId: 'SITE-AVIGEA',
    hasDamage: false,
    items: [{ materialId: 'MAT-01', qtyExpected: 1, qtyReceived: 1, unitPriceEur: 875 }],
  });
  const invClean = await engine.createInvoiceWith3WayMatch(operator, {
    number: 'Ф-2026-7701',
    supplierId: 'SUP-01',
    orderId: ord.id,
    deliveryId: deliv.delivery.id,
    invoiceQty: 1,
    totalAmountEur: 875,
    priceMode: 'excl_vat',
    vatRegime: '20_standard',
    issuedAt: '2026-11-15',
    siteAllocations: [{ siteId: 'SITE-AVIGEA', pct: 100 }],
    physicalOriginalReceived: true,
    receiptPhase: 'phase2_original',
  });
  assert.equal(invClean.threeWayMatch.status, 'matched');
  await engine.approveInvoice(okd, { invoiceId: invClean.id, approvalStatus: 'approved' });

  // Отделна поръчка + доставка за Ф-2026-7702 (повторното фактуриране на същата доставка се задържа)
  const ord2 = await engine.createOrder(buyer, {
    requestIds: [],
    supplierId: 'SUP-01',
    siteId: 'SITE-AVIGEA',
    status: 'draft',
    items: [{ materialId: 'MAT-01', quantity: 1, unitPriceEur: 875, siteId: 'SITE-AVIGEA' }],
  });
  const deliv2 = await engine.confirmDelivery(storekeeper, {
    orderId: ord2.id,
    supplierId: 'SUP-01',
    toWarehouseId: 'WH-AVIGEA',
    siteId: 'SITE-AVIGEA',
    hasDamage: false,
    items: [{ materialId: 'MAT-01', qtyExpected: 1, qtyReceived: 1, unitPriceEur: 875 }],
  });
  const invAmtDiff = await engine.createInvoiceWith3WayMatch(operator, {
    number: 'Ф-2026-7702',
    supplierId: 'SUP-01',
    orderId: ord2.id,
    deliveryId: deliv2.delivery.id,
    invoiceQty: 1,
    totalAmountEur: 875,
    priceMode: 'excl_vat',
    vatRegime: '20_standard',
    issuedAt: '2026-11-15',
    siteAllocations: [{ siteId: 'SITE-AVIGEA', pct: 100 }],
    physicalOriginalReceived: true,
    receiptPhase: 'phase2_original',
  });
  await engine.approveInvoice(okd, { invoiceId: invAmtDiff.id, approvalStatus: 'approved' });

  const invBlocked = await engine.createInvoiceWith3WayMatch(operator, {
    number: 'Ф-2026-7703',
    supplierId: 'SUP-01',
    orderId: ord.id,
    deliveryId: deliv.delivery.id,
    invoiceQty: 3, // mismatch_hold
    totalAmountEur: 2625,
    priceMode: 'excl_vat',
    vatRegime: '20_standard',
    issuedAt: '2026-11-15',
    siteAllocations: [{ siteId: 'SITE-AVIGEA', pct: 100 }],
  });
  assert.equal(invBlocked.threeWayMatch.status, 'mismatch_hold');

  // 1.6A Счетоводен ЗДДС CSV експорт
  const snap1 = await repo.getSnapshot();
  const csv = generateZddsAccountingCsv({
    invoices: snap1.invoices,
    suppliers: snap1.suppliers,
    sites: snap1.sites,
    orders: snap1.orders,
  });
  assert.ok(csv.startsWith('\uFEFF'), 'ЗДДС CSV трябва да започва с UTF-8 BOM (\\uFEFF)');
  const csvLines = csv.replace(/^\uFEFF/, '').split('\r\n');
  const headerCols = csvLines[0].split(';');
  assert.equal(headerCols.length, 17, 'ЗДДС CSV трябва да има точно 17 колони');
  const cleanRow = csvLines.find((l) => l.includes('0020267701'));
  assert.ok(cleanRow, 'Фактура Ф-2026-7701 трябва да е форматирана с 10-цифрен номер 0020267701');
  assert.equal(cleanRow.split(';').length, 17);

  // 1.6B Банков файл с 4 сценария
  const rawBankCsv = [
    'Дата;Банкова референция;Контрагент;IBAN;Основание;Сума EUR',
    '2026-11-23;BNK-QA-01;Метал Инвест АД;BG18UNCR70001522114488;Плащане по фактура Ф-2026-7701;1050.00',
    '2026-11-23;BNK-QA-02;Метал Инвест АД;BG18UNCR70001522114488;Частичен превод по Ф-2026-7702;850.00',
    '2026-11-23;BNK-QA-03;Метал Инвест АД;BG18UNCR70001522114488;Превод по блокирана Ф-2026-7703;3150.00',
    '2026-11-23;BNK-QA-04;Непознат Контрагент ООД;BG00RZBB91550000000000;Аванс без фактура;500.00',
  ].join('\r\n');

  const parsedBank = parseBankStatementFile('qa_bank_20261123.csv', rawBankCsv);
  assert.equal(parsedBank.rows.length, 4, 'Парсърът трябва да разчете всички 4 банкови реда');

  const batch = await engine.importBankFileBatch(operator, {
    batchDate: '2026-11-23',
    fileName: 'qa_bank_20261123.csv',
    autoConfirmClean: false,
    checkPhysicalOriginal: true,
    rows: parsedBank.rows,
  });

  assert.equal(batch.rows.length, 4);
  const row1 = batch.rows.find((r) => r.bankRef === 'BNK-QA-01')!;
  const row2 = batch.rows.find((r) => r.bankRef === 'BNK-QA-02')!;
  const row3 = batch.rows.find((r) => r.bankRef === 'BNK-QA-03')!;
  const row4 = batch.rows.find((r) => r.bankRef === 'BNK-QA-04')!;

  assert.equal(row1.alarmType, undefined, 'Ред 1 (точно съвпадение по Общо с ДДС 1050 EUR за одобрена фактура) трябва да е без аларма');
  assert.equal(row2.alarmType, 'amount_mismatch', 'Ред 2 трябва да вдигне amount_mismatch');
  assert.equal(row3.alarmType, 'UNAPPROVED_PAYMENT_DETECTED', 'Ред 3 трябва да вдигне UNAPPROVED_PAYMENT_DETECTED за mismatch_hold фактура');
  assert.equal(row4.alarmType, 'no_invoice', 'Ред 4 трябва да вдигне no_invoice за непознат контрагент');

  // Потвърждаване на Ред 1 -> фактурата става paid_bank с bankBatchRef
  await engine.confirmBankBatchRow(operator, {
    batchId: batch.id,
    rowId: row1.id,
    matchedInvoiceIds: [invClean.id],
  });
  const snapAfterConfirm = await repo.getSnapshot();
  const paidInv = snapAfterConfirm.invoices.find((i) => i.id === invClean.id)!;
  assert.equal(paidInv.paymentStatus, 'paid_bank');
  assert.equal(paidInv.bankBatchRef, 'BNK-QA-01');

  // Сигнал ОКД за Ред 4 -> създава критична нотификация
  const notifsBeforeFlag = snapAfterConfirm.notifications.length;
  await engine.flagBankBatchRowForOkd(operator, {
    batchId: batch.id,
    rowId: row4.id,
    note: 'QA Сигнал ОКД за непознат превод 500 EUR',
  });
  const snapAfterFlag = await repo.getSnapshot();
  assert.equal(snapAfterFlag.notifications.length, notifsBeforeFlag + 1);
  assert.equal(snapAfterFlag.notifications[0].tone, 'red');

  // 1.7A В себестойността на фактурата (totalAmountEur / siteAllocations) влиза само Данъчната основа (875 EUR)
  assert.equal(
    paidInv.totalAmountEur,
    875,
    'В себестойността на фактурата (totalAmountEur / costingAmount) влиза само Данъчната основа (875 EUR), без ДДС'
  );
  assert.equal(paidInv.siteAllocations[0].amountEur, 875);
});

test('QA Верига 1.7B: Консистентност между разпределението на входящи фактури по обекти (siteAllocations по ДО) и реалния разход на обекта в kpi_cost (computeSiteAnalytics / site.spentEur)', async () => {
  const repo = new InMemoryErpRepository(buildDemoSeedState(1));
  const engine = new ErpEngine(repo);
  const buyer = makeQaActor('buyer');
  const storekeeper = makeQaActor('storekeeper');
  const operator = makeQaActor('operator');
  const okd = makeQaActor('okd');

  const snap0 = await repo.getSnapshot();
  const siteBefore = snap0.sites.find((s) => s.id === 'SITE-AV01')!;
  const analyticsBefore = computeSiteAnalytics(snap0, 'SITE-AV01');

  const ord = await engine.createOrder(buyer, {
    requestIds: [],
    supplierId: 'SUP-01',
    siteId: 'SITE-AV01',
    status: 'draft',
    items: [{ materialId: 'MAT-01', quantity: 1, unitPriceEur: 875, siteId: 'SITE-AV01' }],
  });
  const deliv = await engine.confirmDelivery(storekeeper, {
    orderId: ord.id,
    supplierId: 'SUP-01',
    toWarehouseId: 'WH-AV01',
    siteId: 'SITE-AV01',
    hasDamage: false,
    items: [{ materialId: 'MAT-01', qtyExpected: 1, qtyReceived: 1, unitPriceEur: 875 }],
  });
  const inv = await engine.createInvoiceWith3WayMatch(operator, {
    number: 'Ф-2026-COST-01',
    supplierId: 'SUP-01',
    orderId: ord.id,
    deliveryId: deliv.delivery.id,
    invoiceQty: 1,
    totalAmountEur: 875,
    priceMode: 'excl_vat',
    vatRegime: '20_standard',
    issuedAt: '2026-11-20',
    siteAllocations: [{ siteId: 'SITE-AV01', pct: 100 }],
    physicalOriginalReceived: true,
    receiptPhase: 'phase2_original',
  });
  assert.equal(inv.threeWayMatch.status, 'matched');
  await engine.approveInvoice(okd, { invoiceId: inv.id, approvalStatus: 'approved' });
  await engine.reconcileBankPayments(operator, {
    invoiceId: inv.id,
    bankRef: 'BNK-COST-01',
    paidAmountEur: 1050,
  });

  const snap1 = await repo.getSnapshot();
  const siteAfter = snap1.sites.find((s) => s.id === 'SITE-AV01')!;
  const analyticsAfter = computeSiteAnalytics(snap1, 'SITE-AV01');
  const kssCosting = computeKssSiteCosting(snap1, 'SITE-AV01');
  assert.ok(kssCosting.totalCostedEur > 0);

  // Одит на връзката fin_invoices -> kpi_cost (одитируема себестойност без евристики):
  // Одобрената и платена фактура (ДО 875 EUR) за стоков материал влиза във „Фактурирано“ и „Платено“,
  // а във „Вложено“ — едва при реално изписване към бригада (няма двойно броене).
  const invoicedDelta = Number((analyticsAfter.invoicedEur - analyticsBefore.invoicedEur).toFixed(2));
  const receivedDelta = Number((analyticsAfter.receivedEur - analyticsBefore.receivedEur).toFixed(2));
  const paidDelta = Number((analyticsAfter.paidEur - analyticsBefore.paidEur).toFixed(2));
  const investedDelta = Number((analyticsAfter.investedEur - analyticsBefore.investedEur).toFixed(2));
  assert.equal(invoicedDelta, 875, 'Фактурирано (ДО) трябва да нарасне с 875 EUR');
  assert.equal(receivedDelta, 875, 'Прието трябва да нарасне с 875 EUR');
  assert.equal(paidDelta, 1050, 'Платено (с ДДС) трябва да нарасне с 1050 EUR');
  assert.equal(investedDelta, 0, 'Без изписване към бригада стоковата фактура НЕ е вложена себестойност');
  assert.equal(siteAfter.spentEur, siteBefore.spentEur);
  const docsInvoiced = analyticsAfter.sourceDocs
    .filter((d) => d.metric === 'invoiced')
    .reduce((s, d) => s + d.amountEur, 0);
  assert.equal(Number(docsInvoiced.toFixed(2)), analyticsAfter.invoicedEur);
});

// ============================================================================
// ВЕРИГА 2: СКЛАДОВИ ОПЕРАЦИИ, ВЪТРЕШЕН ТРАНСФЕР, БРАК, РЕКЛАМАЦИИ И ИНВЕНТАРИЗАЦИЯ
// ============================================================================

test('QA Верига 2.1: Изписване към бригада от WH-001 (WH-AV01), обновяване на consumedQty по КСС и Закон за неотрицателните наличности', async () => {
  const repo = new InMemoryErpRepository(buildDemoSeedState(1));
  const engine = new ErpEngine(repo);
  const storekeeper = makeQaActor('storekeeper');

  const snap0 = await repo.getSnapshot();
  const invBefore = snap0.inventory.find((i) => i.warehouseId === 'WH-AV01' && i.materialId === 'MAT-01')!;
  assert.ok(invBefore && invBefore.qty >= 2, 'В WH-001 (WH-AV01) трябва да има наличност на MAT-01');
  const kssBefore = snap0.kssLimits.find((k) => k.siteId === 'SITE-AV01' && k.materialId === 'MAT-01')!;

  const issueRes = await engine.issueMaterial(storekeeper, {
    siteId: 'SITE-AV01',
    warehouseId: 'WH-AV01',
    materialId: 'MAT-01',
    brigadeId: 'BRG-01',
    quantity: 1.5,
  });

  assert.equal(issueRes.balanceAfter, Number((invBefore.qty - 1.5).toFixed(2)));
  const snap1 = await repo.getSnapshot();
  const kssAfter = snap1.kssLimits.find((k) => k.id === kssBefore.id)!;
  assert.equal(kssAfter.consumedQty, Number((kssBefore.consumedQty + 1.5).toFixed(2)));

  // Опит за изписване над наличното -> InsufficientStockError
  await assert.rejects(
    engine.issueMaterial(storekeeper, {
      siteId: 'SITE-AV01',
      warehouseId: 'WH-AV01',
      materialId: 'MAT-01',
      brigadeId: 'BRG-01',
      quantity: issueRes.balanceAfter + 500,
    }),
    InsufficientStockError,
    'Системата трябва да блокира изписване над наличното количество (Закон за неотрицателните наличности)'
  );
});

test('QA Верига 2.2A: Вътрешен трансфер от Централен склад (WH-CS) към WH-004 (WH-AV03) със Закон за запазване на количеството и два насрещни записа в rep_ledger', async () => {
  const repo = new InMemoryErpRepository(buildDemoSeedState(1));
  const engine = new ErpEngine(repo);
  const cs = makeQaActor('cs');

  const snap0 = await repo.getSnapshot();
  const totalMat03Before = snap0.inventory
    .filter((i) => i.materialId === 'MAT-03')
    .reduce((sum, i) => sum + i.qty, 0);
  const csBefore = snap0.inventory.find((i) => i.warehouseId === 'WH-CS' && i.materialId === 'MAT-03')!.qty;
  const av03Before =
    snap0.inventory.find((i) => i.warehouseId === 'WH-AV03' && i.materialId === 'MAT-03')?.qty || 0;

  const trf = await engine.transferMaterial(cs, {
    fromWarehouseId: 'WH-CS',
    toWarehouseId: 'WH-AV03',
    materialId: 'MAT-03',
    quantity: 10,
    reason: 'QA Верига 2.2A трансфер ЦС -> WH-004',
    twoStep: false,
  });

  assert.equal(trf.fromAfter, csBefore - 10);
  assert.equal(trf.toAfter, av03Before + 10);

  const snap1 = await repo.getSnapshot();
  const totalMat03After = snap1.inventory
    .filter((i) => i.materialId === 'MAT-03')
    .reduce((sum, i) => sum + i.qty, 0);
  assert.equal(
    totalMat03After,
    totalMat03Before,
    'Закон за запазване на количеството при трансфер WH-CS -> WH-AV03: сумата преди и след трябва да е константа'
  );

  const trfMovs = snap1.stockMovements.filter(
    (m) => m.reason.includes('QA Верига 2.2A') && (m.type === 'transfer_out' || m.type === 'transfer_in')
  );
  assert.equal(trfMovs.length, 2, 'В rep_ledger трябва да има два насрещни записа (-10 и +10)');
});

test('QA Верига 2.2B: Връщане на остатък от обектов склад в Свободен буфер (WH-BUF) — проверка на Закона за запазване на количеството и двата насрещни записа в rep_ledger', async () => {
  const repo = new InMemoryErpRepository(buildDemoSeedState(1));
  const engine = new ErpEngine(repo);
  const storekeeper = makeQaActor('storekeeper');

  const snap0 = await repo.getSnapshot();
  const totalMat01Before = snap0.inventory
    .filter((i) => i.materialId === 'MAT-01')
    .reduce((sum, i) => sum + i.qty, 0);

  const multiRet = await engine.createMultiLineTransferOrReturn(storekeeper, {
    subMode: 'return_buffer',
    fromWarehouseId: 'WH-AV01',
    toWarehouseId: 'WH-BUF',
    siteId: 'SITE-AV01',
    reason: 'QA връщане на остатък в Свободен буфер',
    items: [{ materialId: 'MAT-01', quantity: 2 }],
  });

  const snapAfterMulti = await repo.getSnapshot();
  const totalMat01AfterMulti = Number(
    snapAfterMulti.inventory
      .filter((i) => i.materialId === 'MAT-01')
      .reduce((sum, i) => sum + i.qty, 0)
      .toFixed(2)
  );
  assert.equal(
    totalMat01AfterMulti,
    Number(totalMat01Before.toFixed(2)),
    'При createMultiLineTransferOrReturn(return_buffer) сумарната наличност се запазва'
  );

  // Проверка и на едноредовия метод returnOrScrapMaterial(mode: 'return_buffer'):
  const totalMat01BeforeSingle = totalMat01AfterMulti;

  await engine.returnOrScrapMaterial(storekeeper, {
    mode: 'return_buffer',
    siteId: 'SITE-AV01',
    warehouseId: 'WH-AV01',
    materialId: 'MAT-01',
    quantity: 1,
    reason: 'QA едноредово връщане в буфер',
  });

  const snapAfterSingle = await repo.getSnapshot();
  const totalMat01AfterSingle = Number(
    snapAfterSingle.inventory
      .filter((i) => i.materialId === 'MAT-01')
      .reduce((sum, i) => sum + i.qty, 0)
      .toFixed(2)
  );

  assert.equal(
    multiRet.movements.length,
    2,
    'Закон за двойния запис в rep_ledger: връщането от WH-AV01 към WH-BUF трябва да създаде 2 насрещни движения (-X от източника и +X в WH-BUF)'
  );
  assert.equal(
    totalMat01AfterSingle,
    totalMat01BeforeSingle,
    'Закон за запазване на количеството: returnOrScrapMaterial(return_buffer) трябва да извади -1 от изходния склад и да добави +1 в WH-BUF'
  );
});

test('QA Верига 2.3A: Функционално разделение на Рекламации към доставчик (ramp_claims, РК-2026-XXXX, блокиране на фактура) срещу Брак на склад (ramp_scrap, БРК-2026-XXXX, отписване от наличност)', async () => {
  const repo = new InMemoryErpRepository(buildDemoSeedState(1));
  const engine = new ErpEngine(repo);
  const okd = makeQaActor('okd');

  const snap0 = await repo.getSnapshot();
  const targetInv = snap0.invoices.find((i) => i.paymentStatus === 'pending')!;
  const whBefore = snap0.inventory.find((i) => i.warehouseId === 'WH-CS' && i.materialId === 'MAT-03')!.qty;

  // 1) Рекламация към доставчик -> РК-2026-XXXX + блокиране на фактурата (blocked_claim)
  const claimRes = await engine.createMultiLineClaimOrScrap(okd, {
    subMode: 'claim',
    kind: 'supplier_claim',
    siteId: 'SITE-AV01',
    supplierId: targetInv.supplierId,
    invoiceId: targetInv.id,
    holdPayment: true,
    reason: 'QA Рекламация за повредени палета',
    photoNames: ['damaged_pallet.jpg'],
    items: [
      {
        materialId: 'MAT-03',
        qtyDelivered: 20,
        qtyClaimed: 4,
        discrepancyType: 'damaged_packaging',
        unitPriceEur: 80,
      },
    ],
  });

  assert.match(claimRes.claim.code, /^РК-2026-\d{4}$/);
  assert.equal(claimRes.claim.subMode, 'claim');
  assert.equal(claimRes.claim.kind, 'supplier_claim');

  // 2) Протокол за брак на склад -> БРК-2026-XXXX + намаляване на складовата наличност
  const scrapRes = await engine.createMultiLineClaimOrScrap(okd, {
    subMode: 'scrap',
    siteId: 'SITE-AV01',
    warehouseId: 'WH-CS',
    scrapCause: 'storage_damage',
    reason: 'QA Намокрен гипсокартон в склад',
    items: [{ materialId: 'MAT-03', qtyClaimed: 3, unitPriceEur: 80 }],
  });

  assert.match(scrapRes.claim.code, /^БРК-2026-\d{4}$/);
  assert.equal(scrapRes.claim.subMode, 'scrap');
  assert.equal(scrapRes.movements.length, 1);
  assert.equal(scrapRes.movements[0].qtyDelta, -3);

  const snap1 = await repo.getSnapshot();
  const blockedInv = snap1.invoices.find((i) => i.id === targetInv.id)!;
  assert.equal(blockedInv.paymentStatus, 'blocked_claim', 'Рекламацията с holdPayment трябва да блокира фактурата');

  const whAfter = snap1.inventory.find((i) => i.warehouseId === 'WH-CS' && i.materialId === 'MAT-03')!.qty;
  assert.equal(whAfter, whBefore - 3, 'Протоколът за брак трябва да намали складовата наличност с 3');

  const isScrapRecord = (c: typeof claimRes.claim) => c.subMode === 'scrap' || c.code.startsWith('БРК-');
  const rampClaimsList = snap1.claims.filter((c) => !isScrapRecord(c) && c.kind === 'supplier_claim');
  const rampScrapList = snap1.claims.filter((c) => isScrapRecord(c));

  assert.ok(rampClaimsList.some((c) => c.id === claimRes.claim.id));
  assert.ok(!rampClaimsList.some((c) => c.id === scrapRes.claim.id), 'Бракът НЕ трябва да влиза в ramp_claims');
  assert.ok(rampScrapList.some((c) => c.id === scrapRes.claim.id));
  assert.ok(!rampScrapList.some((c) => c.id === claimRes.claim.id), 'Рекламацията НЕ трябва да влиза в ramp_scrap');
});

test('QA Верига 2.3B: Синхрон на баджа computeSubItemBadge("ramp_claims"), навигация от нотификация за Брак към ramp_scrap и RBAC право за рекламация от Началник ЦС (cs)', async () => {
  const repo = new InMemoryErpRepository(buildDemoSeedState(1));
  const engine = new ErpEngine(repo);
  const siteManager = makeQaActor('site_manager');
  const cs = makeQaActor('cs');

  // 1) Роля cs (Началник ЦС) има ramp_claims в менюто си и е в ACTION_ALLOWED_ROLES.create_claim,
  // така че трябва да може да създава рекламация към доставчик през createMultiLineClaimOrScrap:
  await engine.createMultiLineClaimOrScrap(cs, {
    subMode: 'claim',
    kind: 'supplier_claim',
    siteId: 'SITE-AV01',
    supplierId: 'SUP-01',
    reason: 'QA Рекламация от Началник ЦС',
    items: [{ materialId: 'MAT-03', qtyClaimed: 1, discrepancyType: 'shortage', unitPriceEur: 80 }],
  });

  // 2) Създаваме бригадна преправка (sub_rework / brigade_damage), която НЕ е рекламация към доставчик (ramp_claims)
  await engine.createReworkOrClaim(siteManager, {
    kind: 'brigade_damage',
    siteId: 'SITE-AV01',
    brigadeId: 'BRG-01',
    amountEur: 350,
    reason: 'QA Бригадна преправка на мазилка (за екран sub_rework)',
  });

  const snap = await repo.getSnapshot();
  const pendingSupplierClaimsCount = snap.claims.filter(
    (c) => c.status === 'pending' && c.subMode !== 'scrap' && !c.code.startsWith('БРК-') && c.kind === 'supplier_claim'
  ).length;
  const badgeCount = computeSubItemBadge('ramp_claims', snap).count;

  const scrapNotifTarget = resolveNotificationTargetTab({
    module: 1,
    title: 'Протокол за брак БРК-2026-0001 (1 поз.)',
    desc: 'Повреда при съхранение',
  });

  assert.equal(
    badgeCount,
    pendingSupplierClaimsCount,
    'Баджът на "Рекламации доставчици" (ramp_claims) трябва да брои САМО чакащите рекламации към доставчици (supplier_claim), без бригадните щети от sub_rework'
  );
  assert.equal(
    scrapNotifTarget,
    'ramp_scrap',
    'Клик върху нотификация за Протокол за брак (БРК-...) трябва да навигира към ramp_scrap, а не към ramp_claims'
  );
});

test('QA Верига 2.4: Сляпа ABC инвентаризация (wh_inventory / adm_abc) с разлика спрямо системната наличност -> одитен лог и автоматична аларма', async () => {
  const repo = new InMemoryErpRepository(buildDemoSeedState(1));
  const engine = new ErpEngine(repo);
  const inspector = makeQaActor('inspector');

  const snap0 = await repo.getSnapshot();
  const alarmsBefore = computeSubItemBadge('adm_limits', snap0).count;

  const abcInsp = await engine.createInspection(inspector, {
    kind: 'abc_inventory',
    siteId: 'SITE-AV01',
    warehouseId: 'WH-AV01',
    abcClass: 'A',
    items: [
      {
        label: 'MAT-01 Арматурна стомана — системни 14 т срещу преброени 11.5 т (липса 2.5 т)',
        materialId: 'MAT-01',
        expectedQty: 14,
        countedQty: 11.5,
        passed: false,
        result: 'violation',
        checkState: 'violation',
        severity: 'critical',
        note: 'Установена липса от 2.5 т при сляпа ABC ревизия',
      },
    ],
  });

  assert.match(abcInsp.code, /^ИНВ-ABC-2026-\d{4}$/);
  assert.equal(abcInsp.findingsCount, 1);

  const snap1 = await repo.getSnapshot();
  const hasAudit = snap1.auditLogs.some(
    (a) => a.entityId === abcInsp.id && a.action === 'ABC_INVENTORY_COUNT'
  );
  assert.ok(hasAudit, 'Сляпата ABC инвентаризация трябва да се запише в erp_audit');

  const alarmsAfter = computeSubItemBadge('adm_limits', snap1).count;
  assert.equal(
    alarmsAfter,
    alarmsBefore + 1,
    'ABC инвентаризация с установена липса (violation) трябва автоматично да генерира аларма в adm_limits (erp_notifications)'
  );
});

// ============================================================================
// ВЕРИГА 3: СТРОИТЕЛСТВО, КСС ЛИМИТИ, ГРАФИК, ПОДИЗПЪЛНИТЕЛИ (АКТ 19), БЕТОН, АРМАТУРА И VIP
// ============================================================================

test('QA Верига 3.1 – 3.2: КСС Лимити (SOFT предупреждение + аларма срещу HARD блокировка над 100% КСС лимит) и Линеен график (delayDays > 0 -> бадж sch_timeline)', async () => {
  const repo = new InMemoryErpRepository(buildDemoSeedState(1));
  const engine = new ErpEngine(repo);
  const okd = makeQaActor('okd');
  const siteManager = makeQaActor('site_manager');
  const storekeeper = makeQaActor('storekeeper');

  const snap0 = await repo.getSnapshot();
  const targetKss = snap0.kssLimits.find((k) => k.siteId === 'SITE-AV01' && k.materialId === 'MAT-01')!;

  // 3.1A SOFT режим: надвишаване на КСС лимит при изписване минава, но вдига червена аларма
  await engine.updateSiteConfig(okd, { siteId: 'SITE-AV01', limitMode: 'soft' });
  await engine.updateKssLimit(okd, { kssId: targetKss.id, limitQty: 1, limitMode: 'soft' });

  const alarmsBeforeSoft = computeSubItemBadge('adm_limits', await repo.getSnapshot()).count;
  await engine.issueMaterial(storekeeper, {
    siteId: 'SITE-AV01',
    warehouseId: 'WH-AV01',
    materialId: 'MAT-01',
    brigadeId: 'BRG-01',
    quantity: 1.5, // над лимит 1
  });
  const alarmsAfterSoft = computeSubItemBadge('adm_limits', await repo.getSnapshot()).count;
  assert.ok(alarmsAfterSoft > alarmsBeforeSoft, 'В SOFT режим надвишаването на КСС лимит трябва да генерира аларма');

  // 3.1B HARD режим: надвишаване на 100% КСС лимит се блокира твърдо
  await engine.updateSiteConfig(okd, { siteId: 'SITE-AV01', limitMode: 'hard' });
  await engine.updateKssLimit(okd, { kssId: targetKss.id, limitQty: 1, limitMode: 'hard' });

  await assert.rejects(
    engine.issueMaterial(storekeeper, {
      siteId: 'SITE-AV01',
      warehouseId: 'WH-AV01',
      materialId: 'MAT-01',
      brigadeId: 'BRG-01',
      quantity: 1,
    }),
    ValidationError,
    'В HARD режим изписването над 100% КСС лимит без override причина трябва да се блокира твърдо'
  );

  // Многоредова заявка в HARD режим маркира реда като blocked_hard_pending_okd
  const hardReq = await engine.createRequest(siteManager, {
    siteId: 'SITE-AV01',
    brigadeId: 'BRG-01',
    neededDate: '2026-12-01',
    comment: 'QA HARD лимит заявка',
    items: [{ materialId: 'MAT-01', qtyRequested: 5 }],
  });
  assert.equal(hardReq.items?.[0].lineStatus, 'blocked_hard_pending_okd');

  // 3.2 Линеен график със закъснение -> обновяване на баджа sch_timeline
  const snapBeforeSch = await repo.getSnapshot();
  const onTrackStage = snapBeforeSch.scheduleStages.find((s) => s.delayDays === 0)!;
  const schBadgeBefore = computeSubItemBadge('sch_timeline', snapBeforeSch).count;

  const schRes = await engine.updateScheduleStage(siteManager, {
    stageId: onTrackStage.id,
    forecastEnd: '2027-12-31', // след plannedEnd -> delayDays > 0
  });
  assert.ok(schRes.stage.delayDays > 0);
  assert.equal(schRes.radarAlertCreated, true);

  const schBadgeAfter = computeSubItemBadge('sch_timeline', await repo.getSnapshot()).count;
  assert.equal(schBadgeAfter, schBadgeBefore + 1, 'Баджът на sch_timeline трябва да се увеличи при нов закъсняващ етап');
});

test('QA Верига 3.3 – 3.4: Подизпълнители и Акт 19 (SUB-0001, гаранционна удръжка, материали, netPayableEur) + Бетон, Арматурен скрап, VIP промяна и Чертежи', async () => {
  const repo = new InMemoryErpRepository(buildDemoSeedState(1));
  const engine = new ErpEngine(repo);
  const tpo = makeQaActor('tpo');
  const okd = makeQaActor('okd');
  const siteManager = makeQaActor('site_manager');

  const snap0 = await repo.getSnapshot();
  const sub01 = snap0.subcontractors.find((s) => s.code === 'SUB-0001' || s.id === 'SUB-01')!;
  const subContract = snap0.contracts.find(
    (c) => c.kind === 'subcontractor_act19' && c.partnerId === sub01.id
  )!;
  assert.ok(sub01 && subContract);

  // 3.3 Създаване и одобряване на Акт 19 за SUB-0001
  const gross = 10000;
  const matDeduct = 1200;
  const advRec = 800;
  const expectedRetention = Number(((gross * subContract.retentionPct) / 100).toFixed(2));
  const expectedNet = Number((gross - matDeduct - advRec - expectedRetention).toFixed(2));

  const act19 = await engine.createAct19(tpo, {
    subcontractorId: sub01.id,
    contractId: subContract.id,
    siteId: subContract.siteId,
    period: 'Ноември 2026 (QA)',
    grossAmountEur: gross,
    materialsDeductedEur: matDeduct,
    advanceRecoveryEur: advRec,
    stageCompletedNonBlocking: true,
    zudReady: true,
  });

  assert.match(act19.code, /^А19-2026-\d{4}$/);
  assert.equal(act19.retentionAmountEur, expectedRetention);
  assert.equal(act19.netPayableEur, expectedNet);

  const approvedAct = await engine.approveAct19(okd, act19.id);
  assert.equal(approvedAct.status, 'approved');

  // 3.4 Бетон, Арматурен скрап, VIP промяна и Чертежи
  const concrete = await engine.createConcreteBatch(siteManager, {
    siteId: 'SITE-AV01',
    levelLabel: 'Кота +8.55',
    grade: 'C30/37',
    ptoPlannedM3: 45,
    sitePumpM3: 45,
    supplierId: 'SUP-02',
    truckPlate: 'СА 9145 НХ',
  });
  assert.match(concrete.batchCode, /^BT-2026-\d{4}$/);

  const rebarScrap = await engine.createRebarScrap(siteManager, {
    kind: 'scrap_protocol',
    siteId: 'SITE-AV01',
    specLabel: 'Изрезки B500C ф12-ф20',
    designTons: 40,
    deliveredTons: 40,
    installedTons: 38.8,
    scrapTons: 1.2,
    weighbridgeTicketNo: 'КБ-2026-5511',
    plateNumber: 'СВ 4422 АХ',
    gpsTracked: true,
  });
  assert.match(rebarScrap.code, /^СКР-2026-\d{4}$/);

  const vip = await engine.createVipChange(tpo, {
    siteId: 'SITE-AV01',
    propertyUnit: 'Ап. А-14',
    clientName: 'сем. Маринови',
    requestedChange: 'Подмяна на стандартен гранитогрес с естествен камък травертин',
    costDeltaEur: 2850,
  });
  assert.match(vip.code, /^VIP-2026-\d{4}$/);

  const drawing = await engine.addDrawingRevision(tpo, {
    siteId: 'SITE-AV01',
    code: 'КЖ-QA-101',
    discipline: 'Конструкции',
    revision: 'Rev. 02',
    title: 'Кофражен и армировъчен план кота +11.40',
  });
  assert.equal(drawing.isCurrent, true);

  const snapEnd = await repo.getSnapshot();
  assert.ok(snapEnd.auditLogs.some((a) => a.entityId === concrete.id));
  assert.ok(snapEnd.auditLogs.some((a) => a.entityId === rebarScrap.id));
  assert.ok(snapEnd.auditLogs.some((a) => a.entityId === vip.id));
  assert.ok(snapEnd.auditLogs.some((a) => a.entityId === drawing.id));
});

// ============================================================================
// ВЕРИГА 4: ТЕХНИКА, ДМА, КОФРАЖ И АВТОПАРК / GPS
// ============================================================================

test('QA Верига 4.1 – 4.3: ДМА преместване и нерентабилен ремонт над % праг -> аларма, Кофраж трансфер и Автопарк/GPS/Моточасове с разминаване -> аларма', async () => {
  const repo = new InMemoryErpRepository(buildDemoSeedState(1));
  const engine = new ErpEngine(repo);
  const cs = makeQaActor('cs');
  const inspector = makeQaActor('inspector');

  const snap0 = await repo.getSnapshot();
  const targetDma = snap0.dmaAssets[0];

  // 4.1A Преместване на ДМА между два обекта
  const movedDma = await engine.moveDmaAsset(cs, {
    dmaId: targetDma.id,
    targetLocationType: 'site',
    targetSiteId: 'SITE-AV02',
    responsiblePerson: 'инж. Никола Колев',
    note: 'QA Преместване на обект Авигея II',
  });
  assert.equal(movedDma.siteId, 'SITE-AV02');
  assert.equal(movedDma.status, 'in_use');

  // 4.1B Сервизен ремонт над допустимия % праг (>40% единичен ремонт) -> аларма за нерентабилен ремонт
  const alarmsBeforeDma = computeSubItemBadge('adm_limits', await repo.getSnapshot()).count;
  const highRepairCost = Math.ceil(targetDma.priceEur * 0.55);
  await engine.addDmaService(cs, {
    dmaId: targetDma.id,
    description: 'Основен ремонт на хидравлика и двигател',
    costEur: highRepairCost,
    hoursWorked: targetDma.hoursWorked + 120,
    nextServiceDate: '2027-06-01',
    performedBy: 'Оторизиран сервиз',
    warrantyOverrideReason: 'Извънредна повреда извън гаранционни условия (ОКД)',
  });
  const alarmsAfterDma = computeSubItemBadge('adm_limits', await repo.getSnapshot()).count;
  assert.equal(alarmsAfterDma, alarmsBeforeDma + 1, 'Ремонт над допустимия % от стойността на ДМА трябва да вдигне аларма');

  // 4.2 Кофраж и Скеле: трансфер на кофражен материал и проверка на салдото
  const formworkMat =
    snap0.materials.find((m) => m.category === 'formwork' || m.name.toLowerCase().includes('кофраж')) ||
    snap0.materials[0];
  const csFwBefore =
    snap0.inventory.find((i) => i.warehouseId === 'WH-CS' && i.materialId === formworkMat.id)?.qty || 0;
  if (csFwBefore >= 2) {
    const fwTrf = await engine.transferMaterial(cs, {
      fromWarehouseId: 'WH-CS',
      toWarehouseId: 'WH-AV02',
      materialId: formworkMat.id,
      quantity: 2,
      reason: 'QA Прехвърляне на кофражен комплект',
    });
    assert.equal(fwTrf.fromAfter, csFwBefore - 2);
  }

  // 4.3 Автопарк, GPS и Моточасове с разминаване (>=15% над нормата) -> червена аларма в adm_limits
  const alarmsBeforeFuel = computeSubItemBadge('adm_limits', await repo.getSnapshot()).count;
  const fuelLog = await engine.recordFuelOrMachineryLog(inspector, {
    kind: 'fuel_waybill',
    siteId: 'SITE-AV01',
    plateOrCode: 'CB 8412 KM',
    date: '2026-11-23',
    reportedHoursOrLiters: 95,
    sensorHoursOrNormLiters: 60, // +58% над GPS нормата
    driverOrOperator: 'Димитър Колев',
    notes: 'QA Пътен лист с преразход над GPS нормата',
  });
  assert.equal(fuelLog.discrepancyFlag, true);
  const alarmsAfterFuel = computeSubItemBadge('adm_limits', await repo.getSnapshot()).count;
  assert.equal(alarmsAfterFuel, alarmsBeforeFuel + 1, 'Разминаване в гориво/моточасове трябва да вдигне аларма в adm_limits');
});

// ============================================================================
// ВЕРИГА 5: ОКД КОНТРОЛЕН ЦЕНТЪР (20-ТОЧКОВА РЕВИЗИЯ, ANPR КАМЕРИ И АЛАРМИ — ТРАНШ 2)
// ============================================================================

test('QA Верига 5.1 – 5.3: 20-точкова Ревизия на OBJ-002 (17 Изрядно, 2 Нарушение, 1 Н/П -> 89% съответствие), ANPR на OBJ-004 с жива връзка към Домакин/ТР и Аларми 1:1', async () => {
  const repo = new InMemoryErpRepository(buildDemoSeedState(1));
  const engine = new ErpEngine(repo);
  const inspector = makeQaActor('inspector');
  const okd = makeQaActor('okd');

  // 5.1 20-точкова Мобилна Ревизия за OBJ-002 (SITE-AV02): 17 Изрядно, 2 Нарушение (1 критично, 1 средно), 1 Н/П
  const snap0 = await repo.getSnapshot();
  const checklist = buildInitialOkd20PointChecklist('SITE-AV02', snap0);
  assert.equal(checklist.length, 20);

  const fakePhoto = { name: 'qa_violation.jpg', size: 150000 } as File;
  const compressedPhoto = await compressImageFileToDataUrl(fakePhoto, 800, 0.65);

  checklist[0].checkState = 'violation';
  checklist[0].result = 'violation';
  checklist[0].passed = false;
  checklist[0].severity = 'critical';
  checklist[0].note = 'Необезопасен контур на плоча кота +14.20';
  checklist[0].responsibleName = 'инж. Никола Колев';
  checklist[0].deadline = '2026-11-26';
  checklist[0].photoDataUrl = compressedPhoto;

  checklist[1].checkState = 'violation';
  checklist[1].result = 'violation';
  checklist[1].passed = false;
  checklist[1].severity = 'medium';
  checklist[1].note = 'Липсващ QR етикет на отворена макара';
  checklist[1].responsibleName = 'Стефан Илиев';
  checklist[1].deadline = '2026-11-27';

  checklist[19].checkState = 'na';
  checklist[19].result = 'na';

  const alarmsBeforeInsp = computeSubItemBadge('adm_limits', snap0).count;
  const insp = await engine.createInspection(inspector, {
    kind: 'okd_inspection',
    siteId: 'SITE-AV02',
    items: checklist,
  });

  assert.equal(insp.scorePct, Math.round((17 / 19) * 100), 'scorePct трябва да е Math.round(17/19*100) = 89%');
  assert.equal(insp.scorePct, 89);
  assert.equal(insp.riskPct, 11);
  assert.equal(insp.findingsCount, 2);
  assert.equal(insp.status, 'open');

  const snapAfterInsp = await repo.getSnapshot();
  assert.equal(
    computeSubItemBadge('adm_limits', snapAfterInsp).count,
    alarmsBeforeInsp + 1,
    'Ревизията с нарушения трябва автоматично да добави аларма в adm_limits'
  );

  // Маркиране на предписанията като Отстранено (resolved)
  await engine.updateInspectionPrescriptionStatus(inspector, {
    inspectionId: insp.id,
    itemIndex: 0,
    prescriptionStatus: 'resolved',
    resolutionNote: 'Монтиран предпазен парапет',
    resolvedPhotoDataUrl: compressedPhoto,
  });
  const completedInsp = await engine.updateInspectionPrescriptionStatus(inspector, {
    inspectionId: insp.id,
    itemIndex: 1,
    prescriptionStatus: 'resolved',
    resolutionNote: 'Поставен етикет на макарата',
  });
  assert.equal(completedInsp.status, 'completed');

  // 5.2 ANPR Камери на OBJ-004 (SITE-AV03): Разтоварване на рампа БЕЗ документ + жива връзка с Домакин и ТР
  const anprEv = await engine.recordCameraEvent(okd, {
    siteId: 'SITE-AV03',
    gate: 'Портал Лозенец · Вход/Рампа',
    directionZone: 'unloading_ramp',
    eventType: 'unloading_no_doc',
    plate: 'СВ 9090 КН',
    orderId: 'NONE',
    recognizedLoad: 'Палета тухли без отворен документ',
  });
  assert.equal(anprEv.status, 'mismatch');
  assert.ok(anprEv.escalatedAlarmId);

  const contactsBefore = resolveSiteResponsibleContacts(await repo.getSnapshot(), 'SITE-AV03');
  assert.ok(contactsBefore.storekeeperUser, 'OBJ-004 (SITE-AV03) трябва да има реален Домакин в state.users');
  assert.ok(contactsBefore.technicalManagerUser, 'OBJ-004 (SITE-AV03) трябва да има реален ТР в state.users');

  // Променяме телефона на Домакина на OBJ-004 в nom_users (state.users) -> веднага се обновява навсякъде
  const skUser = contactsBefore.storekeeperUser!;
  const updatedPhone = '+359 888 111 222';
  await engine.updateUserAccess(okd, {
    userId: skUser.id,
    phone: updatedPhone,
  });

  const snapAfterPhone = await repo.getSnapshot();
  const contactsAfter = resolveSiteResponsibleContacts(snapAfterPhone, 'SITE-AV03');
  assert.equal(contactsAfter.storekeeperPhone, updatedPhone, 'ANPR и Ревизии трябва веднага да виждат новия телефон от state.users');
  const siteAv03 = snapAfterPhone.sites.find((s) => s.id === 'SITE-AV03')!;
  assert.equal(siteAv03.storekeeperPhone, updatedPhone, 'Кешираният телефон в adm_sites също трябва да се синхронизира');

  // Проверка на бутона "Ескалирай в аларма"
  const normalCam = await engine.recordCameraEvent(okd, {
    siteId: 'SITE-AV03',
    eventType: 'regular_delivery',
    plate: 'СА 9145 НХ',
    orderId: 'ORD-2401',
  });
  const escRes = await engine.escalateCameraEventToAlarm(okd, {
    cameraEventId: normalCam.id,
    note: 'QA Ръчна ескалация от ОКД',
  });
  assert.equal(escRes.cameraEvent.status, 'mismatch');
  assert.ok(escRes.notification.id);

  // 5.3 Аларми и Прагове (adm_limits): баджът брои САМО активни red+amber (без blue) и намалява с 1 при резолиране
  const snapBeforeResolve = await repo.getSnapshot();
  const activeRedAmber = snapBeforeResolve.notifications.filter(
    (n) => !n.resolved && (n.tone === 'red' || n.tone === 'amber')
  );
  const badgeBeforeResolve = computeSubItemBadge('adm_limits', snapBeforeResolve).count;
  assert.equal(badgeBeforeResolve, activeRedAmber.length, 'Баджът на adm_limits трябва да съвпада 1:1 с активните red+amber аларми');

  const targetAlarm = activeRedAmber[0];
  await engine.resolveNotification(okd, {
    notificationId: targetAlarm.id,
    resolutionNote: 'QA Проверено и коригирано от Ръководител ОКД',
  });

  const snapAfterResolve = await repo.getSnapshot();
  const badgeAfterResolve = computeSubItemBadge('adm_limits', snapAfterResolve).count;
  assert.equal(badgeAfterResolve, badgeBeforeResolve - 1, 'След резолиране на аларма баджът трябва да намалее с 1');
  assert.ok(
    snapAfterResolve.auditLogs.some((a) => a.entityId === targetAlarm.id && a.action === 'RESOLVE_ALARM_10_1'),
    'Резолирането на аларма трябва да се запише в erp_audit'
  );
});

// ============================================================================
// ВЕРИГА 6: НОМЕНКЛАТУРИ („БИБЛИЯТА НА АРТЕКС“), АВТО-НОМЕРАЦИЯ И МИГРАЦИЯ НА ДАННИ
// ============================================================================

test('QA Верига 6.1 – 6.3: Авто-номерация (OBJ-005 + WH-005, [КАТ]-000X, SUP-000X, SUB-000X, DMA-[ТИП]-000X), защита от дублиран ЕИК, пълна редакция с JSON reload и Schema v3 чистота', async () => {
  const repo = new InMemoryErpRepository(buildDemoSeedState(1));
  const engine = new ErpEngine(repo);
  const okd = makeQaActor('okd');

  // 6.1A Нов обект с AUTO -> OBJ-005 и WH-005
  const createdSiteRes = await engine.createSite(okd, {
    name: 'Сграда Артекс Хоризонт',
    code: 'AUTO',
    location: 'гр. София, кв. Изток',
    address: 'ул. Самоков 28',
    lat: 42.671,
    lng: 23.355,
    client: 'АРТЕКС ИНЖЕНЕРИНГ АД',
    technicalManager: 'инж. Петър Василев',
    technicalManagerUserId: 'USR-03',
    storekeeperUserId: 'USR-11',
    responsiblePersons: 'инж. Петър Василев (ТР)',
    startDate: '2026-11-01',
    endDate: '2028-11-01',
    budgetEur: 6500000,
    permitNumber: 'РС № 305 / 10.11.2026 г.',
    upiNumber: 'УПИ IV-412, кв. 18',
    chiefArchitect: 'арх. Даниела Стойчева',
  });
  assert.equal(createdSiteRes.site.code, 'OBJ-005', 'Новият обект с AUTO трябва да получи код OBJ-005');
  assert.equal(createdSiteRes.warehouse.code, 'WH-005', 'Свързаният склад трябва автоматично да получи код WH-005');

  // 6.1B Нов артикул, доставчик, подизпълнител и ДМА с AUTO
  const mat = await engine.createMaterial(okd, {
    code: 'AUTO',
    name: 'QA Хидроизолационна мембрана SBS 4.5 кг/м²',
    itemKind: 'material',
    category: 'materials',
    productGroup: 'Хидроизолация',
    unit: 'м²',
    unitPriceEur: 9.8,
    consumptionNormPerM2: 1.15,
    buyerUserId: 'USR-04',
    buyerRoleOwner: 'USR-04',
    minStockAlert: 100,
  });
  assert.match(mat.code, /^[А-ЯA-Z]+-\d{4}$/, `Артикулът с AUTO трябва да получи код [КАТ]-000X (получен: ${mat.code})`);

  const sup = await engine.createSupplier(okd, {
    code: 'AUTO',
    name: 'QA Строй Логистик АД',
    eik: '209988776',
    category: 'Изолации',
    contactName: 'Георги Павлов',
    phone: '+359 888 333 222',
    email: 'office@qastroy.bg',
    paymentTermsDays: 45,
    molName: 'Георги Павлов',
    iban: 'BG11UNCR70001599887766',
    bankName: 'УниКредит Булбанк',
    bic: 'UNCRBGSF',
    creditLimitEur: 120000,
  });
  assert.match(sup.code!, /^SUP-\d{4}$/);

  const sub = await engine.createSubcontractor(okd, {
    code: 'AUTO',
    name: 'QA Фасадни Системи ЕООД',
    eik: '209911223',
    specialty: 'Фасади и топлоизолации',
    siteIds: ['SITE-AV01'],
    contactPerson: 'инж. Борис Танев',
    phone: '+359 887 444 555',
    molName: 'инж. Борис Танев',
    ksbRegistrationNo: 'I-005 778899',
    ksbValidUntil: '2027-12-31',
    retentionPct: 6,
  });
  assert.match(sub.code!, /^SUB-\d{4}$/);

  const dma = await engine.createDmaAsset(okd, {
    inventoryNo: 'AUTO',
    name: 'QA Лазерен нивелир Hilti PR 30-HVS',
    category: 'tool',
    manufacturer: 'Hilti',
    model: 'PR 30-HVS',
    serialNumber: 'SN-QA-998877',
    acquiredAt: '2026-11-20',
    supplierId: sup.id,
    priceEur: 2450,
    warrantyUntil: '2028-11-20',
    locationType: 'site',
    siteId: 'SITE-AV01',
    responsiblePerson: 'инж. Петър Василев',
    status: 'in_use',
    hasGpsTracker: false,
  });
  assert.match(dma.inventoryNo, /^DMA-[A-Z]+-\d{4}$/);

  // 6.1C Дублиран ЕИК при създаване на доставчик и подизпълнител -> ValidationError
  await assert.rejects(
    engine.createSupplier(okd, {
      name: 'Дублиран Доставчик',
      eik: '209988776', // вече принадлежи на sup
      category: 'Други',
      contactName: 'Тест',
      phone: '+359 888 000 000',
      email: 'dup@test.bg',
      paymentTermsDays: 30,
    }),
    ValidationError,
    'Създаването на доставчик с дублиран ЕИК трябва да хвърля ValidationError'
  );
  await assert.rejects(
    engine.createSubcontractor(okd, {
      name: 'Дублиран Подизпълнител',
      eik: '209911223', // вече принадлежи на sub
      specialty: 'СМР',
      siteIds: ['SITE-AV01'],
      contactPerson: 'Тест',
      phone: '+359 888 000 000',
    }),
    ValidationError,
    'Създаването на подизпълнител с дублиран ЕИК трябва да хвърля ValidationError'
  );

  // 6.2 Редакция на пълни картони и симулация на localStorage JSON reload
  await engine.updateSupplier(okd, {
    supplierId: sup.id,
    molName: 'Георги Павлов (МОЛ Обновен)',
    iban: 'BG99STSA93000099887766',
    creditLimitEur: 180000,
    logisticsContactName: 'Иван Логистика',
    logisticsPhone: '+359 889 123 456',
  });
  await engine.updateSubcontractor(okd, {
    subcontractorId: sub.id,
    ksbRegistrationNo: 'I-005 111222 (Обновен)',
    retentionPct: 8,
  });
  await engine.updateUserAccess(okd, {
    userId: 'USR-11',
    phone: '+359 887 777 888',
    chipId: 'NFC-QA-7788',
  });
  await engine.updateSiteConfig(okd, {
    siteId: createdSiteRes.site.id,
    permitNumber: 'РС № 305-А / 15.11.2026 г.',
    geofenceRadiusM: 320,
  });

  const rawJson = JSON.stringify(await repo.getSnapshot());
  const reloaded = migrateErpSnapshot(JSON.parse(rawJson));

  const reloadedSup = reloaded.suppliers.find((s) => s.id === sup.id)!;
  assert.equal(reloadedSup.molName, 'Георги Павлов (МОЛ Обновен)');
  assert.equal(reloadedSup.iban, 'BG99STSA93000099887766');
  assert.equal(reloadedSup.creditLimitEur, 180000);
  assert.equal(reloadedSup.logisticsContactName, 'Иван Логистика');

  const reloadedSub = reloaded.subcontractors.find((s) => s.id === sub.id)!;
  assert.equal(reloadedSub.ksbRegistrationNo, 'I-005 111222 (Обновен)');
  assert.equal(reloadedSub.retentionPct, 8);

  const reloadedUsr = reloaded.users.find((u) => u.id === 'USR-11')!;
  assert.equal(reloadedUsr.phone, '+359 887 777 888');
  assert.equal(reloadedUsr.chipId, 'NFC-QA-7788');

  const reloadedSite = reloaded.sites.find((s) => s.id === createdSiteRes.site.id)!;
  assert.equal(reloadedSite.permitNumber, 'РС № 305-А / 15.11.2026 г.');
  assert.equal(reloadedSite.geofenceRadiusM, 320);

  // 6.3 Чистота на базата (Schema v3+): 0 "Космос", 0 "AV-01"/"AVG-01", 0 NaN
  assert.ok(ERP_SCHEMA_VERSION >= 3);
  const cleanSeed = buildDemoSeedState(1);
  const seedJson = JSON.stringify(cleanSeed);
  assert.equal(seedJson.includes('Космос'), false, 'Не трябва да има нито едно срещане на фиктивния обект "Космос"');
  assert.equal(
    cleanSeed.sites.some((s) => s.code === 'AV-01' || s.code === 'AVG-01'),
    false,
    'Не трябва да има стари кодове на обекти AV-01 или AVG-01'
  );
  for (const inv of cleanSeed.invoices) {
    assert.equal(Number.isNaN(getInvoiceNetAmount(inv)), false);
    assert.equal(Number.isNaN(getInvoiceVatAmount(inv)), false);
    assert.equal(Number.isNaN(getInvoiceGrossAmount(inv)), false);
  }
  for (const k of cleanSeed.kssLimits) {
    assert.equal(Number.isNaN(k.limitQty), false);
    assert.equal(Number.isNaN(k.consumedQty), false);
    assert.equal(Number.isNaN(k.actualCostEur), false);
  }
  for (const b of cleanSeed.inventory) {
    assert.equal(Number.isNaN(b.qty), false);
  }
});

// ============================================================================
// ВЕРИГА 7: СТРИКТЕН RBAC ОДИТ НА ВСИЧКИ 10 РОЛИ И СЛЕТИТЕ ВЪТРЕШНИ ТАБОВЕ
// ============================================================================

test('QA Верига 7.1: RBAC матрица за 10-те роли, Таблетен режим и скрити цени за storekeeper, Read-Only за ceo/accounting, Любими и 11-те обединени вътрешни таба', async () => {
  const allRoles: RoleId[] = [
    'storekeeper',
    'cs',
    'site_manager',
    'buyer',
    'operator',
    'inspector',
    'tpo',
    'accounting',
    'ceo',
    'okd',
  ];
  assert.equal(Object.keys(ERP_ROLES).length, 10, 'Системата трябва да поддържа точно 10 роли');

  // 1) Проверка на менютата и маршрутите за всички 10 роли
  for (const role of allRoles) {
    const entries = MENU_BY_ROLE[role];
    assert.ok(entries && entries.length > 0, `Роля ${role} трябва да има дефинирано меню`);
    for (const entry of entries) {
      if (typeof entry === 'string') continue;
      if (entry.targetTab) {
        const resolved = resolveRouteForRole(role, entry.targetTab);
        assert.equal(
          resolved.isFallbackHome && entry.targetTab !== 'home',
          false,
          `Екран ${entry.targetTab} от менюто на роля ${role} трябва да се резолва без fallback към home`
        );
      }
    }
  }

  // 2) Роля storekeeper (Домакин): таблетен режим, скрити цени в EUR, заключен обект, без достъп до Сторно/Финанси/КСС
  assert.equal(canSeePrices('storekeeper'), false, 'Домакинът (storekeeper) НЕ трябва да вижда цени в EUR');
  const seed = buildDemoSeedState(1);
  assert.ok(getLockedSiteIdForRole('storekeeper', seed.users), 'Домакинът трябва да е заключен към зачисления си обект');
  const skActor = makeQaActor('storekeeper');
  assert.equal(canPerformAction(skActor, 'storno_movement', 1), false, 'Домакинът няма право на Сторно');
  assert.equal(canPerformAction(skActor, 'create_invoice', 2), false, 'Домакинът няма право да въвежда фактури');
  assert.equal(canPerformAction(skActor, 'update_kss_limit', 2), false, 'Домакинът няма право да променя КСС бюджети');
  assert.equal(canViewModule('storekeeper', 11), false, 'Домакинът няма достъп до Финанси/KPI (Модул 11)');

  // 3) Роли ceo и accounting са 100% Read-Only за оперативни мутации през ErpEngine
  assert.equal(isReadOnlyRole('ceo'), true);
  assert.equal(isReadOnlyRole('accounting'), true);
  const repo = new InMemoryErpRepository(seed);
  const engine = new ErpEngine(repo);
  const ceo = makeQaActor('ceo');
  const accounting = makeQaActor('accounting');

  await assert.rejects(
    engine.createRequest(ceo, {
      siteId: 'SITE-AV01',
      brigadeId: 'BRG-01',
      materialId: 'MAT-01',
      quantity: 1,
      neededDate: '2026-12-01',
      comment: 'Опит за заявка от CEO',
    }),
    PermissionError,
    'CEO не трябва да може да създава заявки (Read-Only)'
  );
  await assert.rejects(
    engine.updateGlobalSettings(ceo, { kssWarnThresholdPct: 80 }),
    PermissionError,
    'CEO не трябва да може да редактира контролните прагове и лимити в Таб 2 на adm_limits'
  );
  await assert.rejects(
    engine.updateGlobalSettings(makeQaActor('inspector'), { kssWarnThresholdPct: 80 }),
    PermissionError,
    'Inspector не трябва да може да редактира контролните прагове и лимити в Таб 2 на adm_limits'
  );
  await assert.rejects(
    engine.createInvoiceWith3WayMatch(accounting, {
      number: 'Ф-ACC-01',
      supplierId: 'SUP-01',
      invoiceQty: 1,
      totalAmountEur: 100,
      siteAllocations: [{ siteId: 'SITE-AV01', pct: 100 }],
    }),
    PermissionError,
    'Счетоводство (accounting) е Read-Only роля и не може да създава фактури'
  );

  // 4) Любими (Favorites): при смяна от okd към accounting/storekeeper забранените екрани се филтрират
  const okdFavorites = ['adm_settings', 'adm_roles', 'wh_invoices', 'ramp_live'] as const;
  for (const fav of okdFavorites) {
    const resolvedForSk = resolveRouteForRole('storekeeper', fav);
    if (fav === 'adm_settings' || fav === 'adm_roles' || fav === 'wh_invoices') {
      assert.equal(
        resolvedForSk.isFallbackHome,
        true,
        `Забраненият екран ${fav} не трябва да е достъпен в Любими за роля storekeeper`
      );
    }
  }

  // 5) Всички 11 обединени вътрешни под-таба се резолват правилно за okd и в SCREEN_ROUTE_TABLE
  const mergedInnerTabs = [
    'sub_contracts',
    'sub_rework',
    'con_rebar',
    'proc_frameworks',
    'rep_ledger',
    'ramp_open_rolls',
    'gps_mech',
    'wh_receipts',
    'kpi_profit',
    'kpi_okd',
    'rep_subcontractors',
  ] as const;

  assert.equal(mergedInnerTabs.length, 11);
  for (const innerTab of mergedInnerTabs) {
    assert.ok(SCREEN_LABELS[innerTab], `Под-таб ${innerTab} трябва да има етикет в SCREEN_LABELS`);
    assert.ok(CONSOLIDATED_PARENT_TABS[innerTab]?.length, `Под-таб ${innerTab} трябва да е мапнат към родителски екран`);
    const route = resolveRouteForRole('okd', innerTab);
    assert.equal(route.targetTab, innerTab, `resolveRouteForRole('okd', '${innerTab}') трябва да запазва вътрешния под-таб`);
    assert.equal(route.isFallbackHome, false);
    const viewDesc = resolveViewScreen(innerTab);
    assert.equal(viewDesc.subTab, innerTab);
  }
});

test('QA Верига 7.2: Синхрон между RBAC правата в UI (can("edit_site") за tpo, can("edit_user") за cs/operator) и мутациите в ErpEngine (updateSiteConfig, updateUserAccess)', async () => {
  const repo = new InMemoryErpRepository(buildDemoSeedState(1));
  const engine = new ErpEngine(repo);
  const tpo = makeQaActor('tpo');
  const cs = makeQaActor('cs');
  const operator = makeQaActor('operator');

  // В UI (ErpShellChrome.tsx / ErpNomenclatureAndReports.tsx) бутоните "Редактирай" проверяват can('edit_site') и can('edit_user') без module параметър:
  assert.equal(canPerformAction(tpo, 'edit_site'), true, 'UI показва бутон Редактирай обект за роля tpo');
  assert.equal(canPerformAction(cs, 'edit_user'), true, 'UI показва бутон Редактирай служител за роля cs');
  assert.equal(canPerformAction(operator, 'edit_user'), true, 'UI показва бутон Редактирай служител за роля operator');

  // Когато потребител с роля tpo натисне "Запази промените" в картона на обект, UI извиква engine.updateSiteConfig:
  const updatedSite = await engine.updateSiteConfig(tpo, {
    siteId: 'SITE-AV01',
    constructionStage: 'Довършителни работи (обновено от ПТО)',
  });
  assert.equal(updatedSite.constructionStage, 'Довършителни работи (обновено от ПТО)');

  // Когато потребител с роля cs или operator натисне "Запази промените" в картона на служител, UI извиква engine.updateUserAccess:
  const updatedUser = await engine.updateUserAccess(cs, {
    userId: 'USR-11',
    phone: '+359 888 456 789',
  });
  assert.equal(updatedUser.phone, '+359 888 456 789');
});
