import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildProcurementPlanFromKss,
  ErpEngine,
  evaluateThreeWayMatchSummary,
  filterProcurementRequests,
  getDocumentLines,
  getRequestLinesForBuyer,
} from '../engine';
import { InMemoryErpRepository } from '../repository';
import { canSeePrices } from '../rbac';
import { ERP_ROLES } from '../catalog';
import { buildDemoSeedState } from '../seed';
import { AVIGEA_RAW_KSS_31_ROWS } from '../kssMapping';
import type { ActorContext, ErpContract, ErpKssLimit, ErpRequest } from '../types';
import {
  fmtCountBg,
  fmtMappingKindBg,
  fmtMatOption,
  fmtRevisionLabelBg,
  fmtScopedEur,
  fmtUnitConversionLabel,
} from '../unitFormat';

function makeActor(
  role: ActorContext['simulatedRole'],
  systemMode: 'demo' | 'live' = 'demo',
  overrides?: Partial<ActorContext>
): ActorContext {
  return {
    actorId: `USR-TEST-${role}`,
    actorName: `Test ${role}`,
    actorEmail: 'evgeni.gelov@gmail.com',
    realRole: 'okd',
    simulatedRole: role,
    systemMode,
    ...overrides,
  };
}

test('Phase 3 Test 1: Multi-line request across 2+ Buyers + getDocumentLines legacy single-line compatibility', async () => {
  const repo = new InMemoryErpRepository();
  const engine = new ErpEngine(repo);
  const okd = makeActor('okd');
  const snap0 = await repo.getSnapshot();

  // Pick 2 materials owned by 2 distinct Buyers (e.g., MAT-01 Конструкции & MAT-03 Електро)
  const matRebar = snap0.materials.find((m) => m.id === 'MAT-01')!;
  const matCable = snap0.materials.find((m) => m.id === 'MAT-03')!;
  assert.ok(matRebar && matCable);
  assert.notEqual(matRebar.buyerRoleOwner, matCable.buyerRoleOwner);

  const req = await engine.createRequest(okd, {
    siteId: 'SITE-AVIGEA',
    brigadeId: 'BRG-AVIGEA-01',
    neededDate: '2026-11-30',
    levelCode: 'E1',
    comment: 'Многоредова заявка ниво Е1',
    items: [
      { materialId: matRebar.id, qtyRequested: 2.5, note: 'Ф12 плоча Е1' },
      { materialId: matCable.id, qtyRequested: 150, note: 'Кабели осветление' },
    ],
  });

  // Single document with single code, routed to 2 Buyers
  assert.ok(req.code.startsWith('ЗП-'));
  assert.equal(req.items?.length, 2);
  assert.equal(req.buyerGroups?.length, 2);
  assert.ok((req.totalEstimatedEur || 0) > 0);

  // Verify buyer-specific filtering & per-buyer line visibility
  const snap1 = await repo.getSnapshot();
  const buyer1 = snap1.users.find((u) => u.id === matRebar.buyerUserId) || {
    ...snap1.users[0],
    id: matRebar.buyerUserId || 'BUY-REBAR',
    role: 'buyer' as const,
    name: matRebar.buyerRoleOwner,
    department: matRebar.buyerRoleOwner,
    productGroups: [matRebar.buyerRoleOwner],
  };
  const visibleToBuyer1 = filterProcurementRequests(
    snap1.requests,
    snap1.materials,
    snap1.sites,
    snap1.users,
    { effectiveRole: 'buyer', effectiveUser: buyer1 }
  );
  assert.ok(
    visibleToBuyer1.some((r) => r.id === req.id),
    'Multi-buyer request must be visible to Buyer 1'
  );
  const buyer1Lines = getRequestLinesForBuyer(
    req,
    snap1.materials,
    snap1.users,
    'buyer',
    buyer1
  );
  assert.equal(buyer1Lines.length, 1, 'Buyer 1 must see ONLY their own line(s)');
  assert.equal(buyer1Lines[0].materialId, matRebar.id);

  // Backward compatibility: legacy single-line ErpRequest without `items`
  const legacyReq: ErpRequest = {
    id: 'REQ-LEGACY-01',
    code: 'ЗП-2026-9999',
    siteId: 'SITE-AV01',
    brigadeId: 'BRG-01',
    requestedBy: 'инж. Стара Заявка',
    materialId: 'MAT-01',
    quantity: 4,
    unit: 'т',
    neededDate: '2026-11-28',
    comment: 'Стар едноредов запис',
    buyerGroup: matRebar.buyerRoleOwner,
    status: 'new',
    orderIds: [],
    createdAt: '2026-11-01T10:00:00Z',
  };
  const legacyLines = getDocumentLines(legacyReq, snap1.materials);
  assert.equal(legacyLines.length, 1);
  assert.equal(legacyLines[0].materialId, 'MAT-01');
  assert.equal(legacyLines[0].qtyRequested, 4);
  assert.equal(legacyLines[0].code, matRebar.code);
  console.log('✓ Phase 3 Test 1: Multi-buyer request + legacy single-line getDocumentLines compatibility');
});

test('Phase 3 Test 2: 1-Click KSS & 14-Day Radar generator (WH-BUF/WH-CS deduction, Buyer Requests, Draft POs & RFQs)', async () => {
  const repo = new InMemoryErpRepository();
  const engine = new ErpEngine(repo);
  const okd = makeActor('okd');

  // Import raw 31-row Avigea KSS (contains mapped stock items, service_smr, and 2 unmapped VIP rows)
  await engine.importRawKssWithMapping(okd, {
    siteId: 'SITE-AVIGEA',
    rows: AVIGEA_RAW_KSS_31_ROWS,
    sourceFileName: 'Avigea_Surowo_KSS_Bez_Ceni_i_SKU.xlsx',
    controlDateIso: '2026-11-22',
  });

  // Add a framework contract covering MAT-17 (BET-C1215) so it generates a draft PO by supplier,
  // while leaving other materials uncontracted so they generate batch RFQs by Buyer!
  await repo.runTransaction(async (tx) => {
    const snap = await repo.getSnapshot();
    const matConcrete = snap.materials.find((m) => m.code === 'BET-C1215') || snap.materials[14];
    const sup = snap.suppliers[0];
    const contract: ErpContract = {
      id: 'CON-P3-FW-01',
      code: 'РД-2026-P3',
      kind: 'supplier_framework',
      title: 'Рамков договор бетон Авигея',
      partnerId: sup.id,
      partnerName: sup.name,
      siteId: 'SITE-AVIGEA',
      totalValueEur: 500000,
      advancePaidEur: 0,
      advanceRecoveredEur: 0,
      retentionPct: 0,
      startDate: '2026-01-01',
      endDate: '2027-12-31',
      zudActs: {},
      status: 'active',
      items: [{ materialId: matConcrete.id, unitPriceEur: 95 }],
    };
    tx.set('erp_contracts', contract.id, contract);

    // Ensure WH-BUF has some stock for one of the KSS materials so transfer deduction triggers
    const rebarMat = snap.materials.find((m) => m.code === 'ARM-B500-F12') || snap.materials[0];
    tx.set('erp_inventory', `WH-BUF__${rebarMat.id}`, {
      id: `WH-BUF__${rebarMat.id}`,
      warehouseId: 'WH-BUF',
      materialId: rebarMat.id,
      qty: 5,
      reservedQty: 0,
      unit: rebarMat.unit,
      lastMovementAt: new Date().toISOString(),
    });
  });

  const snapAfterSetup = await repo.getSnapshot();
  const plan = buildProcurementPlanFromKss(snapAfterSetup, {
    siteId: 'SITE-AVIGEA',
    controlDateIso: '2026-11-22',
  });

  assert.ok(plan.mappedStockLinesCount > 0, 'Must include mapped stock KSS lines');
  assert.ok(plan.unmappedWarningCount >= 2, 'Must warn about unmapped VIP lines without fallback');
  assert.ok(plan.transferSuggestions.length > 0, 'Must propose WH-BUF/WH-CS transfers first');
  assert.ok(plan.totalTransferSavingsEur > 0, 'Transfer suggestions must calculate EUR savings');
  assert.ok(plan.requestsByBuyer.length >= 2, 'Shortages must group by 2+ Buyers');
  assert.ok(plan.draftOrdersBySupplier.length >= 1, 'Contracted lines must group into supplier draft POs');
  assert.ok(plan.rfqsByBuyer.length >= 1, 'Uncontracted lines must group into RFQs by Buyer');

  // Execute all 3 one-click actions!
  const trRes = await engine.createTransfersFromKssPlan(okd, {
    siteId: 'SITE-AVIGEA',
    suggestions: plan.transferSuggestions.slice(0, 1),
  });
  assert.equal(trRes.createdTransfers.length, 1);
  assert.ok(trRes.totalSavingsEur > 0);

  const reqRes = await engine.generateBuyerRequestsFromKss(okd, {
    siteId: 'SITE-AVIGEA',
    plan,
  });
  assert.equal(reqRes.requests.length, plan.requestsByBuyer.length);
  assert.ok(reqRes.requests.every((r) => (r.items?.length || 0) >= 1));

  const ordRes = await engine.generateDraftOrdersAndRfqsFromKss(okd, {
    siteId: 'SITE-AVIGEA',
    plan,
  });
  assert.ok(ordRes.draftOrders.length >= 1);
  assert.ok(ordRes.draftOrders.every((o) => o.status === 'draft'), 'Generated POs must be in draft status');
  assert.ok(ordRes.rfqPackages.length >= 1, 'Uncontracted items must generate RFQ batch packages');
  console.log('✓ Phase 3 Test 2: 1-Click KSS generator (WH-BUF/WH-CS transfers, Buyer requests, Draft POs & RFQs)');
});

test('Phase 3 Test 3: Multi-line office delivery (partial + 1-click claim) & unified 3-Way Match (-€100 variance)', async () => {
  const repo = new InMemoryErpRepository();
  const engine = new ErpEngine(repo);
  const okd = makeActor('okd');
  const snap0 = await repo.getSnapshot();

  // Create a 2-line order
  const order = await engine.createOrder(okd, {
    requestIds: [],
    supplierId: snap0.suppliers[0].id,
    siteId: 'SITE-AV01',
    status: 'draft',
    items: [
      { materialId: 'MAT-01', quantity: 10, unitPriceEur: 890, siteId: 'SITE-AV01' },
      { materialId: 'MAT-08', quantity: 100, unitPriceEur: 1.5, siteId: 'SITE-AV01' },
    ],
  });

  // Partial multi-line office receipt: MAT-01 receives 8 of 10 (shortage 2), MAT-08 receives full 100
  const delRes = await engine.confirmDelivery(okd, {
    orderId: order.id,
    supplierId: order.supplierId,
    toWarehouseId: 'WH-AV01',
    siteId: 'SITE-AV01',
    hasDamage: false,
    autoCreateClaims: false,
    items: [
      { materialId: 'MAT-01', qtyExpected: 10, qtyReceived: 8, unitPriceEur: 890, reason: 'Липсват 2 т от камиона' },
      { materialId: 'MAT-08', qtyExpected: 100, qtyReceived: 100, unitPriceEur: 1.5 },
    ],
  });

  assert.equal(delRes.delivery.items?.length, 2);
  assert.equal(delRes.movements?.length, 2, 'Atomic write must create 1 ErpStockMovement per valid line');

  const snapAfterDel = await repo.getSnapshot();
  const updatedOrder = snapAfterDel.orders.find((o) => o.id === order.id)!;
  assert.equal(updatedOrder.status, 'partially_delivered', 'Unreceived quantity must keep order partially_delivered');
  assert.equal(updatedOrder.items[0].qtyDelivered, 8);
  assert.equal(updatedOrder.items[1].qtyDelivered, 100);

  // 1-click claim generation for the shortage line ONLY
  const claimRes = await engine.generateClaimsForDeliveryDeviations(okd, {
    deliveryId: delRes.delivery.id,
  });
  assert.equal(claimRes.claims.length, 1);
  assert.equal(claimRes.claims[0].materialId, 'MAT-01');
  assert.equal(claimRes.claims[0].holdPayment, true);
  assert.equal(claimRes.delivery.status, 'claim_hold');

  // Unified 3-Way Match test: -€100 negative price deviation MUST flip status to mismatch_hold!
  const evalMinus100 = evaluateThreeWayMatchSummary({
    lines: [
      {
        materialId: 'MAT-01',
        materialName: 'Арматура B500B Ф12',
        orderedQty: 10,
        receivedQty: 10,
        invoicedQty: 10,
        unitPriceEur: 880, // -€10/t × 10 t = -€100 variance!
        contractPriceEur: 890,
      },
    ],
    hasLinkedOrder: true,
    hasLinkedDelivery: true,
    toleranceEur: 1,
  });
  assert.equal(evalMinus100.varianceEur, -100);
  assert.equal(evalMinus100.status, 'mismatch_hold');
  assert.equal(evalMinus100.isMismatch, true);
  assert.equal(evalMinus100.tone, 'red');
  assert.ok(evalMinus100.badgeLabel.includes('НЕСЪОТВЕТСТВИЕ'));
  console.log('✓ Phase 3 Test 3: Partial multi-line office receipt + 1-click claim + unified -€100 3-Way Match');
});

test('Phase 3 Test 4: Per-line Hard blocking in multi-line issue (valid lines commit atomically, ONLY failing line blocked_hard_pending_okd)', async () => {
  const repo = new InMemoryErpRepository();
  const engine = new ErpEngine(repo);
  const okd = makeActor('okd');

  // Seed stock in WH-AV01 for MAT-01 and MAT-08, plus set a Hard KSS limit on MAT-08 that will be exceeded
  await repo.runTransaction(async (tx) => {
    tx.set('erp_inventory', 'WH-AV01__MAT-01', {
      id: 'WH-AV01__MAT-01',
      warehouseId: 'WH-AV01',
      materialId: 'MAT-01',
      qty: 50,
      reservedQty: 0,
      unit: 'т',
      lastMovementAt: new Date().toISOString(),
    });
    tx.set('erp_inventory', 'WH-AV01__MAT-08', {
      id: 'WH-AV01__MAT-08',
      warehouseId: 'WH-AV01',
      materialId: 'MAT-08',
      qty: 500,
      reservedQty: 0,
      unit: 'бр.',
      lastMovementAt: new Date().toISOString(),
    });
    const hardKss: ErpKssLimit = {
      id: 'KSS-HARD-P3-TEST',
      siteId: 'SITE-AV01',
      materialId: 'MAT-08',
      kssCode: 'KSS-HARD-08',
      categoryName: 'Анкери Hard тест',
      unit: 'бр.',
      limitQty: 20,
      unlockedQty: 10,
      consumedQty: 5,
      committedQty: 0,
      plannedPriceEur: 1.5,
      actualCostEur: 7.5,
      limitMode: 'hard',
    };
    tx.set('erp_kss', hardKss.id, hardKss);
  });

  const beforeSnap = await repo.getSnapshot();
  const beforeMat01 = beforeSnap.inventory.find((b) => b.id === 'WH-AV01__MAT-01')!.qty;
  const beforeMat08 = beforeSnap.inventory.find((b) => b.id === 'WH-AV01__MAT-08')!.qty;

  // Issue 2 lines: MAT-01 (2 t -> VALID) and MAT-08 (50 pcs -> EXCEEDS Hard KSS unlockedQty 10!)
  const res = await engine.issueMaterialsMultiLine(okd, {
    siteId: 'SITE-AV01',
    warehouseId: 'WH-AV01',
    brigadeId: 'BRG-01',
    reason: 'Тест per-line Hard блокировка',
    items: [
      { materialId: 'MAT-01', quantity: 2 },
      { materialId: 'MAT-08', quantity: 50 },
    ],
  });

  assert.equal(res.validCount, 1, 'The valid line MUST commit');
  assert.equal(res.blockedCount, 1, 'ONLY the failing Hard KSS line must be blocked');
  assert.equal(res.movements.length, 1, 'Exactly 1 ErpStockMovement created for the valid line');
  assert.equal(res.movements[0].materialId, 'MAT-01');
  assert.equal(res.issueDoc.status, 'partially_blocked_okd');

  const line1 = res.issueDoc.items.find((i) => i.materialId === 'MAT-01')!;
  const line2 = res.issueDoc.items.find((i) => i.materialId === 'MAT-08')!;
  assert.notEqual(line1.lineStatus, 'blocked_hard_pending_okd');
  assert.equal(line2.lineStatus, 'blocked_hard_pending_okd');

  const afterSnap = await repo.getSnapshot();
  const afterMat01 = afterSnap.inventory.find((b) => b.id === 'WH-AV01__MAT-01')!.qty;
  const afterMat08 = afterSnap.inventory.find((b) => b.id === 'WH-AV01__MAT-08')!.qty;
  assert.equal(afterMat01, beforeMat01 - 2, 'Valid MAT-01 stock must decrement atomically');
  assert.equal(afterMat08, beforeMat08, 'Blocked MAT-08 stock must remain untouched');
  console.log('✓ Phase 3 Test 4: Per-line Hard blocking commits valid lines atomically and isolates blocked_hard_pending_okd');
});

test('Phase 3 Test 5: hidePrices RBAC (storekeeper & site_manager), Tablet Ramp queue, safe Live Backfill & unit conversion labels', async () => {
  // 1) hidePrices: true enforcement for storekeeper & site_manager
  assert.equal(ERP_ROLES.storekeeper.hidePrices, true);
  assert.equal(ERP_ROLES.site_manager.hidePrices, true);
  assert.equal(canSeePrices('storekeeper'), false);
  assert.equal(canSeePrices('site_manager'), false);
  assert.equal(canSeePrices('okd'), true);
  assert.equal(canSeePrices('buyer'), true);
  assert.equal(fmtScopedEur(1250, canSeePrices('storekeeper')), '•••• €');
  assert.equal(fmtScopedEur(1250, canSeePrices('site_manager')), '•••• €');

  // 2) Fixed conversion labels: rebar must show `1 т = 112 пръти` (NEVER `1 пръти = 112 т`)
  const rebarLabel = fmtUnitConversionLabel({
    unit: 'т',
    secondaryUnit: 'пръти',
    conversionFactor: 112,
  });
  assert.equal(rebarLabel, '1 т = 112 пръти');
  const matOption = fmtMatOption({
    name: 'Арматура B500B Ф12',
    code: 'ARM-B500B-12',
    unit: 'т',
    secondaryUnit: 'пръти',
    conversionFactor: 112,
  });
  assert.ok(matOption.includes('[1 т = 112 пръти]'));
  assert.equal(matOption.includes('1 пръти = 112 т'), false);

  // Packaging unit still displays `1 палет = 48 торби`
  assert.equal(
    fmtUnitConversionLabel({ unit: 'торба', secondaryUnit: 'палет', conversionFactor: 48 }),
    '1 палет = 48 торба'
  );

  // 3) Tablet Ramp -> Office Phase 2 queue
  const seed = buildDemoSeedState(1);
  // Strip SITE-AVIGEA and MAT-15..41 to simulate an older LIVE Firestore database!
  seed.settings.mode = 'live';
  seed.sites = seed.sites.filter((s) => s.id !== 'SITE-AVIGEA');
  seed.materials = seed.materials.filter((m) => Number(m.id.replace('MAT-', '')) <= 14);
  seed.kssMappingRules = [];
  const repo = new InMemoryErpRepository(seed);
  const engine = new ErpEngine(repo);

  // Storekeeper submits simple coarse ramp protocol -> enters Office pending_office queue
  const rampDel = await engine.submitRampDeliveryToOffice(makeActor('storekeeper', 'demo'), {
    siteId: 'SITE-AV01',
    toWarehouseId: 'WH-AV01',
    coarseSummary: '6 палета, 2 ролки',
    coarseQty: 6,
    hasDamage: false,
    photoNames: ['STOKA-01.jpg', 'FAKTURA-01.jpg'],
  });
  assert.equal(rampDel.status, 'pending_office');
  assert.equal(rampDel.coarseSummary, '6 палета, 2 ролки');

  // 4) Safe backfill in LIVE mode: adds SITE-AVIGEA, MAT-15..41 & mappings WITHOUT deleting existing docs or mutating erp_audit
  const auditCountBefore = (await repo.getSnapshot()).auditLogs.length;
  const backfillRes = await engine.backfillAvigeaAndExtendedCatalog(makeActor('okd', 'live'));
  assert.equal(backfillRes.addedSites, 1);
  assert.equal(backfillRes.addedMaterials, 27, 'Must backfill MAT-15..41 (27 materials)');
  assert.ok(backfillRes.addedMappings > 0);

  const afterBackfill = await repo.getSnapshot();
  assert.ok(afterBackfill.sites.some((s) => s.id === 'SITE-AVIGEA'));
  assert.ok(afterBackfill.sites.some((s) => s.id === 'SITE-AV01'), 'Existing live sites preserved');
  assert.ok(afterBackfill.materials.some((m) => m.id === 'MAT-41'));
  assert.equal(
    afterBackfill.auditLogs.length,
    auditCountBefore + 1,
    'erp_audit must be strictly append-only (+1 BACKFILL_AVIGEA_CATALOG entry)'
  );
  console.log('✓ Phase 3 Test 5: hidePrices RBAC, fixed unit labels, Tablet Ramp queue & safe LIVE backfill');
});

test('Phase 3 Test 6: Bulgarian formatters, Avigea floor sections (E02..E16 = А+Б, E17..E18 = А) & backfill section sync', async () => {
  assert.equal(fmtMappingKindBg('direct_sku'), 'Директен артикул');
  assert.equal(fmtMappingKindBg('unit_conversion'), 'Преобразуване на мярка');
  assert.equal(fmtMappingKindBg('bom_recipe'), 'Разходна рецепта');
  assert.equal(fmtMappingKindBg('service_smr'), 'СМР услуга (без склад)');
  assert.equal(fmtRevisionLabelBg('Baseline v1', 1), 'Базова версия 1');
  assert.equal(fmtCountBg(1, 'грешка', 'грешки'), '1 грешка');
  assert.equal(fmtCountBg(2, 'грешка', 'грешки'), '2 грешки');
  assert.equal(fmtCountBg(1, 'баер', 'баери'), '1 баер');
  assert.equal(fmtCountBg(6, 'баер', 'баери'), '6 баери');

  const seed = buildDemoSeedState(1);
  const avigea = seed.sites.find((s) => s.id === 'SITE-AVIGEA');
  const avigeaLevels = avigea?.levels || [];
  assert.equal(avigeaLevels.length, 19, 'SITE-AVIGEA must define 19 levels');
  for (let fl = 2; fl <= 16; fl += 1) {
    const code = `AVG-E${String(fl).padStart(2, '0')}`;
    const foundLvl = avigeaLevels.find((l) => l.code === code);
    assert.equal(foundLvl?.section, 'Секция А + Б', `${code} must be Секция А + Б`);
  }
  assert.equal(avigeaLevels.find((l) => l.code === 'AVG-E17')?.section, 'Секция А');
  assert.equal(avigeaLevels.find((l) => l.code === 'AVG-E18')?.section, 'Секция А');

  // Simulate outdated live Firestore SITE-AVIGEA with old alternating sections
  const staleSeed = buildDemoSeedState(1);
  const staleAvigea = staleSeed.sites.find((s) => s.id === 'SITE-AVIGEA')!;
  staleAvigea.levels = (staleAvigea.levels || []).map((lv) =>
    lv.code === 'AVG-E02' ? { ...lv, section: 'Секция А' } : lv.code === 'AVG-E17' ? { ...lv, section: 'Секция А + Б' } : lv
  );
  const repo = new InMemoryErpRepository(staleSeed);
  const engine = new ErpEngine(repo);
  const syncRes = await engine.backfillAvigeaAndExtendedCatalog(makeActor('okd', 'live'));
  assert.equal(syncRes.addedSites, 1, 'Backfill must sync stale SITE-AVIGEA level sections');
  const synced = (await repo.getSnapshot()).sites.find((s) => s.id === 'SITE-AVIGEA')!;
  assert.equal(synced.levels?.find((l) => l.code === 'AVG-E02')?.section, 'Секция А + Б');
  assert.equal(synced.levels?.find((l) => l.code === 'AVG-E17')?.section, 'Секция А');
  // Calling backfill a second time is idempotent (0 changes)
  const secondRes = await engine.backfillAvigeaAndExtendedCatalog(makeActor('okd', 'live'));
  assert.equal(secondRes.totalAdded, 0, 'Second backfill must be a no-op');
  console.log('✓ Phase 3 Test 6: Bulgarian formatters & Avigea level sections verified');
});
