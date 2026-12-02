import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  computeRootMenuBadge,
  computeSubItemBadge,
  defaultSiteIdForScope,
  ERP_NFR_ITEMS,
  ERP_ROLES,
  ERP_SPEC_ITEMS,
  EXTERNAL_INTEGRATION_CODES,
  matchesErpScope,
  MENU_BY_ROLE,
} from '../catalog';
import {
  computeKssSiteCosting,
  computePilotHomeMetrics,
  computeRoiBreakdown,
  computeSiteAnalytics,
  DOC_PREFIX_CATALOG,
  ErpEngine,
  filterProcurementRequests,
} from '../engine';
import {
  canPerformAction,
  canSeePrices,
  canViewModule,
  getLockedSiteIdForRole,
  isReadOnlyRole,
  resolveEffectiveRole,
} from '../rbac';
import { InMemoryErpRepository } from '../repository';
import { buildDemoSeedState } from '../seed';
import {
  type ActorContext,
  DuplicateOperationError,
  InsufficientStockError,
  PermissionError,
  ValidationError,
} from '../types';

function makeActor(
  realRole: ActorContext['realRole'],
  overrides: Partial<ActorContext> = {}
): ActorContext {
  const names: Record<ActorContext['realRole'], string> = {
    okd: 'Евгени Георгиев',
    ceo: 'арх. Весела Мирянова',
    operator: 'Мария Тодорова',
    buyer: 'Николай Василев',
    tpo: 'инж. Калоян Петров',
    cs: 'Стефан Колев',
    storekeeper: 'Радослав Николов',
    site_manager: 'инж. Иван Георгиев',
    inspector: 'инж. Петър Маринов',
    accounting: 'Елена Стоянова (Счетоводство)',
  };
  return {
    actorId: `USR-${realRole.toUpperCase()}`,
    actorName: names[realRole],
    actorEmail: `${realRole}@arteks.bg`,
    realRole,
    simulatedRole: overrides.simulatedRole ?? realRole,
    systemMode: overrides.systemMode ?? 'demo',
    idempotencyKey: overrides.idempotencyKey,
  };
}

test('Test 1: Create new Site propagates to Warehouses, Brigades, KSS, Schedule, Analytics & Audit Log', async () => {
  const repo = new InMemoryErpRepository();
  const engine = new ErpEngine(repo);
  const okd = makeActor('okd', { idempotencyKey: 'SITE-NEW-01' });

  const { site, warehouse } = await engine.createSite(okd, {
    name: 'Изумруден Парк',
    code: 'AV-04',
    location: 'София · Кръстова вада',
    address: 'бул. Черни връх №188',
    lat: 42.642,
    lng: 23.314,
    client: 'Артекс Инженеринг АД',
    technicalManager: 'Инж. Г. Стоянов',
    responsiblePersons: 'Инж. Г. Стоянов',
    startDate: '2026-12-01',
    endDate: '2028-12-30',
    budgetEur: 24500000,
    limitMode: 'soft',
    initialKssCategory: 'Арматура B500B за нов обект',
    initialKssMaterialId: 'MAT-01',
    initialKssLimitQty: 250,
  });

  const snap = await repo.getSnapshot();
  assert.ok(snap.sites.some((s) => s.id === site.id && s.code === 'AV-04'));
  assert.ok(snap.warehouses.some((w) => w.id === warehouse.id && w.siteId === site.id));
  assert.ok(snap.brigades.some((b) => b.siteId === site.id));
  assert.ok(snap.kssLimits.some((k) => k.siteId === site.id && k.limitQty === 250));
  assert.ok(snap.scheduleStages.some((st) => st.siteId === site.id));
  assert.ok(snap.notifications.some((n) => n.siteId === site.id && n.entityId === site.id));
  assert.ok(
    snap.auditLogs.some((a) => a.action === 'CREATE_SITE' && a.entityId === site.id)
  );

  // Verify analytics & site isolation on new site
  const analytics = computeSiteAnalytics(snap, site.id);
  assert.equal(analytics.site?.id, site.id);
  assert.equal(analytics.kssPlannedEur, 250 * 890);

  // Verify GPS unit can also be bound to DMA at the new site
  assert.ok(site.mapX >= 14 && site.mapX <= 88);
  assert.ok(site.mapY >= 18 && site.mapY <= 82);
});

test('Test 2: Create DMA Asset, Move between Central Warehouse and Site, Record Service & Inventory', async () => {
  const repo = new InMemoryErpRepository();
  const engine = new ErpEngine(repo);
  const buyer = makeActor('buyer', { idempotencyKey: 'DMA-CREATE-01' });
  const cs = makeActor('cs', { idempotencyKey: 'DMA-MOVE-01' });
  const okd = makeActor('okd', { idempotencyKey: 'INSP-DMA-01' });

  const asset = await engine.createDmaAsset(buyer, {
    inventoryNo: 'DMA-900',
    name: 'Кран-кула Liebherr 150 EC-B',
    category: 'machine',
    manufacturer: 'Liebherr',
    model: '150 EC-B',
    serialNumber: 'SN-LBH-9001',
    acquiredAt: '2026-11-13',
    supplierId: 'SUP-01',
    priceEur: 145000,
    warrantyUntil: '2026-11-28', // within 30 days -> creates expiry notification
    locationType: 'warehouse',
    warehouseId: 'WH-CS',
    responsiblePerson: 'Стефан Колев',
    status: 'free',
    hasGpsTracker: true,
  });

  await engine.moveDmaAsset(cs, {
    dmaId: asset.id,
    targetLocationType: 'site',
    targetSiteId: 'SITE-AV01',
    targetBrigadeId: 'BRG-01',
    responsiblePerson: 'Инж. П. Димитров',
    note: 'Монтаж на обект Златен Век',
  });

  await engine.addDmaService(okd, {
    dmaId: asset.id,
    description: 'Годишен ГТП и смяна хидравлично масло',
    costEur: 620,
    hoursWorked: 120,
    nextServiceDate: '2027-05-01',
    performedBy: 'Сервиз Либхер БГ',
  });

  const insp = await engine.createInspection(okd, {
    kind: 'okd_inspection',
    siteId: 'SITE-AV01',
    warehouseId: 'WH-AV01',
    items: [
      { label: `QR/NFC проверка ДМА ${asset.inventoryNo}`, passed: true, note: 'Налично на терен' },
    ],
  });

  const snap = await repo.getSnapshot();
  const stored = snap.dmaAssets.find((d) => d.id === asset.id);
  assert.ok(stored);
  assert.equal(stored.siteId, 'SITE-AV01');
  assert.equal(stored.status, 'in_use');
  assert.equal(stored.hoursWorked, 120);
  assert.equal(stored.serviceHistory.length, 1);
  assert.equal(stored.movementHistory.length, 2);
  assert.ok(snap.gpsUnits.some((g) => g.linkedDmaId === asset.id));
  assert.ok(snap.notifications.some((n) => n.entityId === asset.id));
  assert.ok(snap.inspections.some((i) => i.id === insp.id));

  const analytics = computeSiteAnalytics(snap, 'SITE-AV01');
  assert.ok(analytics.dmaServiceCostEur >= 620);
});

test('Test 3 & Test 4: Request -> Consolidation Order -> Ramp Delivery (Inventory + Order + Request + Claim + Idempotency)', async () => {
  const repo = new InMemoryErpRepository();
  const engine = new ErpEngine(repo);
  const cs = makeActor('cs', { idempotencyKey: 'REQ-T3-01' });
  const buyer = makeActor('buyer', { idempotencyKey: 'ORD-T3-01' });

  // Create request from site
  const req = await engine.createRequest(cs, {
    siteId: 'SITE-AV01',
    brigadeId: 'BRG-01',
    materialId: 'MAT-01',
    quantity: 15,
    neededDate: '2026-11-20',
    comment: 'Допълнителна арматура B500B Ф12 за плоча к.+12.00',
  });
  assert.equal(req.status, 'new');

  // Buyer creates PO from Request (covered by active CON-SUP-01 & OFR-2026-0142)
  const order = await engine.createOrder(buyer, {
    requestIds: [req.id],
    supplierId: 'SUP-01',
    siteId: 'SITE-AV01',
  });
  assert.equal(order.status, 'sent');
  assert.equal(order.items[0]?.qtyOrdered, 15);

  // Verify P1.4: PO over threshold WITHOUT active offer or framework contract is BLOCKED
  await assert.rejects(
    engine.createOrder(
      makeActor('buyer', { idempotencyKey: 'ORD-CONSOLIDATE-BLOCKED' }),
      {
        requestIds: ['REQ-01', 'REQ-02', 'REQ-06', 'REQ-04'],
        supplierId: 'SUP-02',
        siteId: 'SITE-AV01',
      }
    ),
    /Блокирана поръчка/
  );

  // Once a framework contract with contracted prices exists for SUP-02, consolidation succeeds
  await engine.createContract(makeActor('okd', { idempotencyKey: 'CON-SUP-02-T3' }), {
    code: 'РД-2026-099',
    kind: 'supplier_framework',
    title: 'Рамков договор консолидирани материали · Бетон Груп',
    partnerId: 'SUP-02',
    partnerName: 'Бетон Груп ООД',
    siteId: 'SITE-AV01',
    totalValueEur: 500000,
    advancePaidEur: 0,
    retentionPct: 0,
    retroBonusPct: 2,
    items: [
      { materialId: 'MAT-01', unitPriceEur: 880 },
      { materialId: 'MAT-07', unitPriceEur: 180 },
      { materialId: 'MAT-03', unitPriceEur: 1.8 },
    ],
    startDate: '2026-01-01',
    endDate: '2027-12-31',
  });

  // Verify multi-request consolidation across identical and distinct materials (Requirement 4)
  const consolidatedOrder = await engine.createOrder(
    makeActor('buyer', { idempotencyKey: 'ORD-CONSOLIDATE-MULTI' }),
    {
      requestIds: ['REQ-01', 'REQ-02', 'REQ-06', 'REQ-04'],
      supplierId: 'SUP-02',
      siteId: 'SITE-AV01',
    }
  );
  assert.equal(consolidatedOrder.items.length, 3);
  const mat01Line = consolidatedOrder.items.find((it) => it.materialId === 'MAT-01');
  const mat07Line = consolidatedOrder.items.find((it) => it.materialId === 'MAT-07');
  const mat03Line = consolidatedOrder.items.find((it) => it.materialId === 'MAT-03');
  assert.equal(mat01Line?.qtyOrdered, 12.5);
  assert.equal(mat07Line?.qtyOrdered, 120);
  assert.equal(mat03Line?.qtyOrdered, 1500); // 500 + 1000 summed for MAT-03!

  const beforeSnap = await repo.getSnapshot();
  const stockBefore =
    beforeSnap.inventory.find((i) => i.id === 'WH-CS__MAT-01')?.qty || 0;

  // Confirm clean delivery for 10 t
  const deliv1 = await engine.confirmDelivery(
    makeActor('cs', { idempotencyKey: 'DEL-T4-01' }),
    {
      orderId: order.id,
      toWarehouseId: 'WH-CS',
      siteId: 'SITE-AV01',
      materialId: 'MAT-01',
      qtyExpected: 15,
      qtyReceived: 15,
      certificateAttached: true,
      hasDamage: false,
      anprPlate: 'CB 4821 KP',
    }
  );

  assert.equal(deliv1.inventoryAfter, stockBefore + 15);
  assert.equal(deliv1.claim, undefined);

  // Confirm duplicate submission with same idempotencyKey MUST reject
  await assert.rejects(
    engine.confirmDelivery(
      makeActor('cs', { idempotencyKey: 'DEL-T4-01' }),
      {
        orderId: order.id,
        toWarehouseId: 'WH-CS',
        siteId: 'SITE-AV01',
        materialId: 'MAT-01',
        qtyExpected: 15,
        qtyReceived: 15,
        certificateAttached: true,
        hasDamage: false,
      }
    ),
    DuplicateOperationError
  );

  // Damaged delivery triggers automatic claim with payment hold
  const delivDamaged = await engine.confirmDelivery(
    makeActor('cs', { idempotencyKey: 'DEL-T4-DMG' }),
    {
      toWarehouseId: 'WH-CS',
      siteId: 'SITE-AV02',
      supplierId: 'SUP-02',
      materialId: 'MAT-03',
      qtyExpected: 200,
      qtyReceived: 180,
      certificateAttached: false,
      hasDamage: true,
      damageNotes: 'Скъсана изолация на 20 м кабел при транспорт',
    }
  );
  assert.ok(delivDamaged.claim);
  assert.equal(delivDamaged.claim.holdPayment, true);

  const afterSnap = await repo.getSnapshot();
  const updatedReq = afterSnap.requests.find((r) => r.id === req.id);
  const updatedOrder = afterSnap.orders.find((o) => o.id === order.id);
  assert.equal(updatedOrder?.status, 'delivered');
  assert.equal(updatedReq?.status, 'delivered');
});

test('Test 5: Material Issue updates Stock & KSS, Enforces Non-Negative Stock, Hard KSS, VIP Lock & Storno Reversal', async () => {
  const repo = new InMemoryErpRepository();
  const engine = new ErpEngine(repo);
  const cs = makeActor('cs');
  const okd = makeActor('okd');

  // 5a: Valid issue on SITE-AV01 updates WH-CS__MAT-01, KSS-AV01-01, and SITE-AV01 spentEur
  const snap0 = await repo.getSnapshot();
  const balBefore = snap0.inventory.find((i) => i.id === 'WH-CS__MAT-01')?.qty || 0;
  const kssBefore = snap0.kssLimits.find((k) => k.id === 'KSS-AV01-01')!;
  const siteBefore = snap0.sites.find((s) => s.id === 'SITE-AV01')!;

  const issued = await engine.issueMaterial(
    makeActor('cs', { idempotencyKey: 'ISS-01' }),
    {
      siteId: 'SITE-AV01',
      warehouseId: 'WH-CS',
      brigadeId: 'BRG-01',
      materialId: 'MAT-01',
      quantity: 2,
      reason: 'Арматура за стена Секция А',
    }
  );
  assert.equal(issued.movement.qtyDelta, -2);
  assert.equal(issued.movement.balanceAfter, balBefore - 2);

  const snap1 = await repo.getSnapshot();
  const kssAfter = snap1.kssLimits.find((k) => k.id === 'KSS-AV01-01')!;
  const siteAfter = snap1.sites.find((s) => s.id === 'SITE-AV01')!;
  assert.equal(kssAfter.consumedQty, kssBefore.consumedQty + 2);
  assert.ok(siteAfter.spentEur > siteBefore.spentEur);

  // 5b: Negative stock blocked for CS (and rollback guarantees inventory untouched)
  await assert.rejects(
    engine.issueMaterial(
      makeActor('cs', { idempotencyKey: 'ISS-NEG-FAIL' }),
      {
        siteId: 'SITE-AV01',
        warehouseId: 'WH-CS',
        brigadeId: 'BRG-01',
        materialId: 'MAT-01',
        quantity: 9999,
      }
    ),
    InsufficientStockError
  );

  // 5c: Negative stock override requires OKD role AND >= 5 char reason
  await assert.rejects(
    engine.issueMaterial(
      { ...okd, idempotencyKey: 'ISS-SHORT-REASON' },
      {
        siteId: 'SITE-AV01',
        warehouseId: 'WH-CS',
        brigadeId: 'BRG-01',
        materialId: 'MAT-01',
        quantity: 9999,
        allowNegativeOverride: true,
        overrideReason: 'да',
      }
    ),
    InsufficientStockError
  );

  // 5d: HARD KSS blocking on SITE-AV02 / MAT-03 (unlocked=2000, consumed=1480 -> +600 > 2000!)
  await assert.rejects(
    engine.issueMaterial(
      { ...cs, idempotencyKey: 'ISS-HARD-BLOCK' },
      {
        siteId: 'SITE-AV02',
        warehouseId: 'WH-CS',
        brigadeId: 'BRG-03',
        materialId: 'MAT-03',
        quantity: 600,
      }
    ),
    ValidationError
  );

  // 5e: VIP Standard Material Lock (VIP-01 blocks MAT-10 for 'Ап. 14 · Златен Век')
  await assert.rejects(
    engine.issueMaterial(
      { ...cs, idempotencyKey: 'ISS-VIP-LOCK' },
      {
        siteId: 'SITE-AV01',
        warehouseId: 'WH-CS',
        brigadeId: 'BRG-02',
        materialId: 'MAT-10',
        quantity: 10,
        vipPropertyUnit: 'Ап. 14 · Златен Век',
      }
    ),
    ValidationError
  );

  // 5f: Storno Reversal restores exact warehouse qty, KSS consumedQty, and Site spentEur
  const storno = await engine.stornoMovement(
    { ...okd, idempotencyKey: 'STN-01' },
    { movementId: issued.movement.id, reason: 'Грешно изписан партиден номер' }
  );
  assert.equal(storno.type, 'storno');
  const snap2 = await repo.getSnapshot();
  assert.equal(snap2.inventory.find((i) => i.id === 'WH-CS__MAT-01')?.qty, balBefore);
  assert.equal(snap2.kssLimits.find((k) => k.id === 'KSS-AV01-01')?.consumedQty, kssBefore.consumedQty);
  assert.equal(snap2.sites.find((s) => s.id === 'SITE-AV01')?.spentEur, siteBefore.spentEur);
});

test('Test 6: Subcontractor, Contract & Act 19 Net Calculation, Limit Check & Approval Propagation', async () => {
  const repo = new InMemoryErpRepository();
  const engine = new ErpEngine(repo);
  const tpo = makeActor('tpo', { idempotencyKey: 'SUB-06-1' });
  const okd = makeActor('okd');

  const sub = await engine.createSubcontractor(tpo, {
    name: 'ВиК Про Строй ЕООД',
    eik: '205889911',
    specialty: 'ВиК и ОВК инсталации',
    siteIds: ['SITE-AV01'],
    contactPerson: 'Инж. Р. Митев',
    phone: '+359 888 555 222',
  });

  const contract = await engine.createContract(
    makeActor('tpo', { idempotencyKey: 'CON-06-1' }),
    {
      code: 'ДОГ-ПОД-2026-77',
      kind: 'subcontractor_act19',
      title: 'Договор ВиК Златен Век',
      partnerId: sub.id,
      partnerName: sub.name,
      siteId: 'SITE-AV01',
      totalValueEur: 100000,
      advancePaidEur: 10000,
      retentionPct: 5,
      startDate: '2026-11-01',
      endDate: '2027-06-30',
    }
  );

  // Over-limit Act 19 is flagged & cannot be approved
  const overAct = await engine.createAct19(
    makeActor('operator', { idempotencyKey: 'A19-OVER' }),
    {
      subcontractorId: sub.id,
      contractId: contract.id,
      siteId: 'SITE-AV01',
      period: 'Ноември 2026',
      grossAmountEur: 120000,
      materialsDeductedEur: 0,
      advanceRecoveryEur: 0,
      stageCompletedNonBlocking: false,
      zudReady: true,
    }
  );
  assert.equal(overAct.exceedsContractLimit, true);
  await assert.rejects(engine.approveAct19(okd, overAct.id), ValidationError);

  // Within-limit Act 19 calculates Net = Gross - Materials - Advance - Retention(5%)
  const goodSub = await engine.createSubcontractor(
    makeActor('tpo', { idempotencyKey: 'SUB-06-2' }),
    {
      name: 'Електро Гарант АД',
      eik: '201994433',
      specialty: 'Силнотокови уредби',
      siteIds: ['SITE-AV01'],
      contactPerson: 'Б. Янев',
      phone: '+359 887 111 222',
    }
  );
  const goodContract = await engine.createContract(
    makeActor('tpo', { idempotencyKey: 'CON-06-2' }),
    {
      code: 'ДОГ-ПОД-2026-88',
      kind: 'subcontractor_act19',
      title: 'Договор Електро Златен Век',
      partnerId: goodSub.id,
      partnerName: goodSub.name,
      siteId: 'SITE-AV01',
      totalValueEur: 80000,
      advancePaidEur: 8000,
      retentionPct: 5,
      startDate: '2026-11-01',
      endDate: '2027-06-30',
    }
  );
  const act = await engine.createAct19(
    makeActor('operator', { idempotencyKey: 'A19-GOOD' }),
    {
      subcontractorId: goodSub.id,
      contractId: goodContract.id,
      siteId: 'SITE-AV01',
      period: 'Ноември 2026',
      grossAmountEur: 20000,
      materialsDeductedEur: 2000,
      advanceRecoveryEur: 2000,
      stageCompletedNonBlocking: false,
      zudReady: true,
    }
  );
  // Retention = 5% of 20,000 = 1,000 -> Net = 20,000 - 2,000 - 2,000 - 1,000 = 15,000
  assert.equal(act.retentionAmountEur, 1000);
  assert.equal(act.netPayableEur, 15000);
  assert.equal(act.exceedsContractLimit, false);

  const approved = await engine.approveAct19(okd, act.id);
  assert.equal(approved.status, 'approved');

  const snap = await repo.getSnapshot();
  const updatedSub = snap.subcontractors.find((s) => s.id === goodSub.id)!;
  const updatedCon = snap.contracts.find((c) => c.id === goodContract.id)!;
  assert.equal(updatedSub.totalActedEur, 20000);
  assert.equal(updatedSub.retentionHeldEur, 1000);
  assert.equal(updatedCon.advanceRecoveredEur, 2000);
});

test('Test 7 & Test 8: Role Switching, Server-Side PermissionError Enforcement & Site Filtering', async () => {
  const repo = new InMemoryErpRepository();
  const engine = new ErpEngine(repo);

  // Verify every role has distinct menu & matrix permissions
  for (const role of Object.keys(ERP_ROLES) as Array<keyof typeof ERP_ROLES>) {
    assert.ok(Array.isArray(MENU_BY_ROLE[role]));
    assert.ok(MENU_BY_ROLE[role].length > 0);
  }
  assert.equal(canViewModule('cs', 11), false);
  assert.equal(canViewModule('ceo', 11), true);

  // CEO is strict read-only -> every write throws PermissionError
  const ceo = makeActor('ceo');
  await assert.rejects(
    engine.createRequest(ceo, {
      siteId: 'SITE-AV01',
      brigadeId: 'BRG-01',
      materialId: 'MAT-01',
      quantity: 1,
      neededDate: '2026-12-01',
      comment: 'опит за запис от CEO',
    }),
    PermissionError
  );

  // CS cannot create external POs or create new Sites
  const cs = makeActor('cs');
  await assert.rejects(
    engine.createOrder(cs, {
      requestIds: [],
      supplierId: 'SUP-01',
      siteId: 'SITE-AV01',
      materialId: 'MAT-01',
      quantity: 5,
    }),
    PermissionError
  );

  // Non-admin user spoofing simulatedRole:'okd' STILL resolves to realRole and fails!
  const spoofedCs = makeActor('cs', { simulatedRole: 'okd' });
  assert.equal(resolveEffectiveRole(spoofedCs), 'cs');
  assert.equal(canPerformAction(spoofedCs, 'access_dev_mode'), false);
  await assert.rejects(
    engine.updateGlobalSettings(spoofedCs, { defaultLimitMode: 'hard' }),
    PermissionError
  );

  // In LIVE mode even OKD role simulation is locked to realRole:'okd'
  const liveOkdSimulatingCeo = makeActor('okd', {
    simulatedRole: 'ceo',
    systemMode: 'live',
  });
  assert.equal(resolveEffectiveRole(liveOkdSimulatingCeo), 'okd');

  // Test 8: Per-site analytics differ strictly per selected site
  const snap = await repo.getSnapshot();
  const a1 = computeSiteAnalytics(snap, 'SITE-AV01');
  const a2 = computeSiteAnalytics(snap, 'SITE-AV02');
  assert.notEqual(a1.site?.name, a2.site?.name);
  assert.notEqual(a1.kssPlannedEur, a2.kssPlannedEur);
});

test('Test 9, 10, 11 + 3-Way Match, Concrete, Rebar, Archive, Bank Reconcile, Bulk Import & Demo Reset', async () => {
  const repo = new InMemoryErpRepository();
  const engine = new ErpEngine(repo);
  const okd = makeActor('okd');
  const operator = makeActor('operator');

  // Test 11: Verify 73 requirements across Modules 1..12 (42+5+26, 38 Must + 35 Should/Could incl. т. 2.13) & 10 NFRs
  assert.equal(ERP_SPEC_ITEMS.length, 73);
  const uniqueCodes = new Set(ERP_SPEC_ITEMS.map((i) => i.code));
  assert.equal(uniqueCodes.size, 73);
  assert.equal(ERP_SPEC_ITEMS.some((i) => i.code === '2.13'), true);
  assert.equal(ERP_SPEC_ITEMS.filter((i) => i.stage === 'a').length, 42);
  assert.equal(ERP_SPEC_ITEMS.filter((i) => i.stage === 'b').length, 5);
  assert.equal(ERP_SPEC_ITEMS.filter((i) => i.stage === 'c').length, 26);
  assert.equal(ERP_SPEC_ITEMS.filter((i) => i.priority === 'Must').length, 38);
  assert.equal(ERP_SPEC_ITEMS.filter((i) => i.priority !== 'Must').length, 35);
  assert.equal(ERP_NFR_ITEMS.length, 10);
  const snap0 = await repo.getSnapshot();
  assert.equal(Object.keys(snap0.specProgress).length, 73);
  for (const extCode of EXTERNAL_INTEGRATION_CODES) {
    assert.equal(snap0.specProgress[extCode]?.status, 'external_integration');
  }
  await assert.rejects(
    engine.updateSpecStatus(operator, '1.1', 'done'),
    PermissionError
  );
  await engine.updateSpecStatus(okd, '1.1', 'done', 'Проверено с Тест 4');

  // Test 10: GPS unit history & live deviation event
  const updatedGps = await engine.addGpsNoteOrEvent(makeActor('cs'), {
    gpsUnitId: 'CB 4821 KP',
    title: 'Проверка курс към Златен Век',
    detail: 'Преминат бул. Ситняково, очаквано пристигане 10 мин.',
    speedKmh: 48,
    stateType: 'moving',
    deviationAlert: 'Кратко отклонение поради ремонт на платно',
  });
  assert.ok(updatedGps.events.some((e) => e.title === 'Проверка курс към Златен Век'));

  // 3-Way Match hold & bank payment block until OKD approves
  const heldInv = await engine.createInvoiceWith3WayMatch(
    { ...operator, idempotencyKey: 'INV-MISMATCH' },
    {
      number: 'Ф-2026-9991',
      supplierId: 'SUP-01',
      orderId: 'ORD-2026-301',
      deliveryId: 'DEL-2041',
      invoiceQty: 999,
      totalAmountEur: 99999,
      siteAllocations: [{ siteId: 'SITE-AV01', pct: 100 }],
    }
  );
  assert.equal(heldInv.threeWayMatch.status, 'mismatch_hold');
  await assert.rejects(
    engine.reconcileBankPayments(operator, {
      invoiceId: heldInv.id,
      bankRef: 'BNK-001',
      paidAmountEur: 99999,
    }),
    ValidationError
  );
  await engine.approveInvoice(okd, {
    invoiceId: heldInv.id,
    overrideReason: 'Одобрена компенсация с протокол ПР-12',
  });
  const paidInv = await engine.reconcileBankPayments(operator, {
    invoiceId: heldInv.id,
    bankRef: 'BNK-001',
    // Пълно плащане на общата сума с ДДС (частичните плащания водят до partially_paid)
    paidAmountEur: heldInv.grossAmount ?? 99999,
  });
  assert.equal(paidInv.paymentStatus, 'paid_bank');

  // Concrete batch & 7/28d sample + Rebar scrap weighbridge check
  const batch = await engine.createConcreteBatch(okd, {
    siteId: 'SITE-AV01',
    levelLabel: 'Кота +15.40',
    grade: 'C30/37',
    ptoPlannedM3: 48,
    sitePumpM3: 48,
    supplierId: 'SUP-01',
    truckPlate: 'CB 7753 AH',
  });
  const tested = await engine.recordConcreteLabSample(operator, {
    batchId: batch.id,
    day: 28,
    targetMpa: 37,
    actualMpa: 39.4,
  });
  assert.equal(tested.status, 'verified');

  await assert.rejects(
    engine.createRebarScrap(makeActor('cs'), {
      kind: 'scrap_protocol',
      siteId: 'SITE-AV01',
      specLabel: 'Отпадък B500B',
      designTons: 10,
      deliveredTons: 10,
      installedTons: 9,
      scrapTons: 1,
    }),
    ValidationError
  );

  // Camera ANPR verification & Bulk CSV/XLSX import & Soft Archive
  await engine.verifyCameraEvent(okd, {
    cameraEventId: 'CAM-01',
    status: 'matched',
    deliveryId: 'DEL-2041',
  });

  const bulk = await engine.importBulkData(operator, {
    target: 'materials',
    rows: [
      { code: 'BULK-01', name: 'Дюбел анкерен 10x120', category: 'fasteners', unit: 'бр', unitPriceEur: 0.42 },
      { code: '', name: 'Невалиден ред' },
    ],
  });
  assert.equal(bulk.importedCount, 1);
  assert.equal(bulk.skippedCount, 1);

  await engine.archiveEntity(okd, {
    collection: 'erp_suppliers',
    id: 'SUP-04',
    label: 'Архив тест доставчик',
    archived: true,
  });

  // Test 9: Verify Audit Log contains structured entries with actor, timestamps & changes
  const snapBeforeReset = await repo.getSnapshot();
  assert.ok(snapBeforeReset.auditLogs.length >= 10);
  const sampleAudit = snapBeforeReset.auditLogs.find((a) => a.action === 'RECONCILE_BANK_PAYMENT');
  assert.ok(sampleAudit?.timestamp);
  assert.ok(sampleAudit?.actorName);
  assert.ok(sampleAudit?.afterSummary.includes('BNK-001'));

  // Demo Reset increments demoEpoch and restores clean baseline seed (SITE-AV01..03 + SITE-AVIGEA)
  const resetSnap = await engine.resetDemoData(okd);
  assert.equal(resetSnap.settings.demoEpoch, 2);
  assert.equal(resetSnap.sites.length, 4);
});

test('Extended Flows: Transfers, Buffer Returns, Scrap, Drawings, Schedule KSS Unlock, ABC Inventory, Catalog, Offers & Claims', async () => {
  const repo = new InMemoryErpRepository();
  const engine = new ErpEngine(repo);
  const okd = makeActor('okd');
  const cs = makeActor('cs');
  const buyer = makeActor('buyer');
  const tpo = makeActor('tpo');

  // Transfer CS -> WH-AV01
  const tr = await engine.transferMaterial(
    { ...cs, idempotencyKey: 'TRF-01' },
    {
      fromWarehouseId: 'WH-CS',
      toWarehouseId: 'WH-AV01',
      materialId: 'MAT-01',
      quantity: 3.5,
      reason: 'Вътрешен трансфер за Златен Век',
    }
  );
  assert.equal(tr.fromAfter, 39);

  // Return to Free Buffer + Scrap + Return Supplier
  const retBuf = await engine.returnOrScrapMaterial(
    { ...cs, idempotencyKey: 'BUF-01' },
    {
      mode: 'return_buffer',
      warehouseId: 'WH-AV01',
      siteId: 'SITE-AV01',
      materialId: 'MAT-03',
      quantity: 40,
      reason: 'Остатък от отворена макара след етаж 6',
    }
  );
  assert.equal(retBuf.balanceAfter, 400);

  const scrapMov = await engine.returnOrScrapMaterial(
    { ...cs, idempotencyKey: 'SCR-01' },
    {
      mode: 'scrap',
      warehouseId: 'WH-CS',
      materialId: 'MAT-09',
      quantity: 100,
      reason: 'Счупени крепежи протоколирани на рампа',
    }
  );
  assert.equal(scrapMov.qtyDelta, -100);

  // Add Drawing Revision & Rework / Damage + Approve Claim
  const drw = await engine.addDrawingRevision(tpo, {
    siteId: 'SITE-AV01',
    code: 'АРХ-КМ-14',
    discipline: 'Конструкции',
    revision: 'Rev. 04',
    title: 'Детайл плоча кота +18.20',
  });
  assert.equal(drw.isCurrent, true);

  const dmgClaim = await engine.createReworkOrClaim(
    { ...tpo, idempotencyKey: 'CLM-DMG-01' },
    {
      kind: 'brigade_damage',
      siteId: 'SITE-AV01',
      brigadeId: 'BRG-01',
      amountEur: 450,
      reason: 'Преправка кофраж кота +9.00',
    }
  );
  const approvedClaim = await engine.approveClaim(okd, dmgClaim.id);
  assert.equal(approvedClaim.status, 'approved');

  // Catalog: Material + Supplier + Offer + Scrap Protocol + VIP Change + ABC Inventory + Schedule Radar
  const mat = await engine.createMaterial(
    { ...buyer, idempotencyKey: 'MAT-EX-01' },
    {
      code: 'MAT-TEST-99',
      name: 'Хидроизолация SikaProof 1200',
      itemKind: 'material',
      category: 'materials',
      unit: 'м2',
      unitPriceEur: 28.5,
      buyerUserId: 'USR-04',
      buyerRoleOwner: 'Румяна Маринова',
      consumptionNormPerM2: 0.45,
      approvedBrands: ['Sika', 'Mapei'],
      secondaryUnit: 'ролка',
      conversionFactor: 20,
    }
  );
  // Assert Т. 3.1 strict validation rules:
  await assert.rejects(
    engine.createMaterial(
      { ...buyer, idempotencyKey: 'MAT-DUP-01' },
      {
        code: 'MAT-TEST-99',
        name: 'Дублиран код тест',
        itemKind: 'material',
        category: 'materials',
        unit: 'м2',
        unitPriceEur: 10,
        buyerUserId: 'USR-04',
        consumptionNormPerM2: 0.5,
      }
    ),
    /Вече съществува/
  );
  await assert.rejects(
    engine.createMaterial(
      { ...buyer, idempotencyKey: 'MAT-NOBUYER-01' },
      {
        code: 'MAT-NOBUYER-99',
        name: 'Без баер тест',
        itemKind: 'material',
        category: 'materials',
        unit: 'бр',
        unitPriceEur: 10,
        buyerUserId: 'USR-07', // storekeeper, NOT buyer!
        consumptionNormPerM2: 0.5,
      }
    ),
    /отговорен баер/
  );
  await assert.rejects(
    engine.createMaterial(
      { ...buyer, idempotencyKey: 'MAT-NONORM-01' },
      {
        code: 'MAT-NONORM-99',
        name: 'Без разходна норма тест',
        itemKind: 'material',
        category: 'materials',
        unit: 'бр',
        unitPriceEur: 10,
        buyerUserId: 'USR-04',
      }
    ),
    /разходна норма/
  );
  await assert.rejects(
    engine.createMaterial(
      { ...buyer, idempotencyKey: 'MAT-4BRANDS-01' },
      {
        code: 'MAT-4BRANDS-99',
        name: 'Над 3 марки тест',
        itemKind: 'material',
        category: 'materials',
        unit: 'бр',
        unitPriceEur: 10,
        buyerUserId: 'USR-04',
        consumptionNormPerM2: 0.5,
        approvedBrands: ['Brand1', 'Brand2', 'Brand3', 'Brand4'],
      }
    ),
    /най-много 3/
  );
  const sup = await engine.createSupplier(
    { ...buyer, idempotencyKey: 'SUP-EX-01' },
    {
      name: 'Сика България ЕООД',
      eik: '130988776',
      category: 'Хидроизолации',
      contactName: 'Д. Христов',
      phone: '+359 2 999 888',
      email: 'sales@sika.bg',
      paymentTermsDays: 45,
    }
  );
  const supSnap = await repo.getSnapshot();
  assert.ok(
    supSnap.auditLogs.some((a) => a.action === 'CREATE_SUPPLIER' && a.entityId === sup.id),
    'Creating a supplier must write a CREATE_SUPPLIER audit log entry'
  );
  const offer = await engine.createOffer(buyer, {
    supplierId: sup.id,
    siteId: 'SITE-AV01',
    materialId: mat.id,
    unitPriceEur: 26.9,
    validUntil: '2027-03-01',
    isFramework: true,
    isClosedOffer: false,
  });
  assert.equal(offer.status, 'active');

  const scrapProto = await engine.createRebarScrap(cs, {
    kind: 'scrap_protocol',
    siteId: 'SITE-AV01',
    specLabel: 'Скрап арматура B500B',
    designTons: 40,
    deliveredTons: 42,
    installedTons: 38.5,
    scrapTons: 3.5,
    weighbridgeTicketNo: 'WB-2026-8841',
    plateNumber: 'CB 4821 KP',
    gpsTracked: true,
  });
  assert.equal(scrapProto.status, 'confirmed');

  const vip = await engine.createVipChange(tpo, {
    siteId: 'SITE-AV01',
    propertyUnit: 'Ап. 22 · Златен Век',
    clientName: 'Клиент 022',
    standardMaterialBlockedId: mat.id,
    requestedChange: 'Смяна хидроизолация на тераса с мембрана клас VIP',
    costDeltaEur: 2400,
  });
  const vipUpdated = await engine.approveVipChange(okd, { vipId: vip.id, status: 'approved' });
  assert.equal(vipUpdated.status, 'approved');

  await engine.updateKssLimit(okd, { kssId: 'KSS-AV01-01', limitQty: 65, limitMode: 'soft' });
  const sch = await engine.updateScheduleStage(tpo, {
    stageId: 'STG-AV01-02',
    forecastEnd: '2026-11-24',
    unlockPct: 90,
  });
  assert.equal(sch.stage.status === 'watch' || sch.stage.status === 'risk' || sch.stage.status === 'on_track', true);
  assert.equal(sch.radarAlertCreated, true);

  const abc = await engine.createInspection(okd, {
    kind: 'abc_inventory',
    siteId: 'SITE-AV01',
    warehouseId: 'WH-CS',
    abcClass: 'A',
    items: [
      { label: 'Арматура Ф12', materialId: 'MAT-01', expectedQty: 39, countedQty: 39, passed: true },
    ],
  });
  assert.equal(abc.scorePct, 100);
});

test('Safe Demo Reset preserves Real Live ERP Records while clearing Demo Test Operations & 10-Role / 72-Spec Integrity', async () => {
  const repo = new InMemoryErpRepository();
  const engine = new ErpEngine(repo);
  const okd = makeActor('okd');

  // 1) Initial baseline entries are tagged 'seed'
  const initSnap = await repo.getSnapshot();
  assert.ok(initSnap.sites.every((s) => s.recordOrigin === 'seed'));
  assert.ok(initSnap.dmaAssets.every((d) => d.recordOrigin === 'seed'));

  // 2) Create a test operation in demo mode -> tagged 'demo_test'
  const demoSiteRes = await engine.createSite(okd, {
    name: 'Демо Тест Обект',
    code: 'DEMO-99',
    location: 'София',
    address: 'бул. Демо №1',
    lat: 42.65,
    lng: 23.33,
    client: 'Тест Клиент',
    technicalManager: 'Инж. Тест',
    responsiblePersons: 'Инж. Тест',
    startDate: '2026-12-01',
    endDate: '2027-12-01',
    budgetEur: 500000,
  });
  assert.equal(demoSiteRes.site.recordOrigin, 'demo_test');

  // 3) Switch to LIVE mode & create real ERP records -> tagged 'live'
  await engine.updateGlobalSettings(okd, { mode: 'live' });
  const okdLive = makeActor('okd', { systemMode: 'live' });
  const liveSiteRes = await engine.createSite(okdLive, {
    name: 'Реален Обект Артекс',
    code: 'LIVE-01',
    location: 'София · Изгрев',
    address: 'ул. Тинтява №10',
    lat: 42.668,
    lng: 23.352,
    client: 'Артекс Инженеринг АД',
    technicalManager: 'Инж. Георгиев',
    responsiblePersons: 'Инж. Георгиев',
    startDate: '2026-12-01',
    endDate: '2029-01-01',
    budgetEur: 25000000,
  });
  assert.equal(liveSiteRes.site.recordOrigin, 'live');
  assert.equal(liveSiteRes.warehouse.recordOrigin, 'live');

  const liveReq = await engine.createRequest(okdLive, {
    siteId: liveSiteRes.site.id,
    brigadeId: `BRG-LIVE01-01`,
    materialId: 'MAT-01',
    quantity: 25,
    neededDate: '2026-12-10',
    comment: 'Реална заявка за арматура',
  });
  assert.equal(liveReq.recordOrigin, 'live');

  // 4) Run Demo Reset -> 'demo_test' site is removed, 'seed' restored, ALL 'live' records preserved!
  const afterReset = await engine.resetDemoData(okdLive);
  assert.equal(afterReset.sites.some((s) => s.id === demoSiteRes.site.id), false);
  assert.equal(afterReset.sites.some((s) => s.id === liveSiteRes.site.id), true);
  assert.equal(afterReset.warehouses.some((w) => w.id === liveSiteRes.warehouse.id), true);
  assert.equal(afterReset.requests.some((r) => r.id === liveReq.id), true);
  assert.equal(afterReset.kssLimits.some((k) => k.siteId === liveSiteRes.site.id), true);
  assert.equal(afterReset.scheduleStages.some((st) => st.siteId === liveSiteRes.site.id), true);
  assert.equal(afterReset.sites.filter((s) => s.recordOrigin === 'seed').length, 4);
  assert.equal(afterReset.settings.mode, 'live');

  // 5) Programmatic verification of 10 roles, 73 spec items (incl. 2.13) & unique targetTabs
  assert.equal(Object.keys(ERP_ROLES).length, 10);
  assert.equal(ERP_SPEC_ITEMS.length, 73);
  const doneCount = Object.values(afterReset.specProgress).filter((p) => p.status === 'done').length;
  const extCount = Object.values(afterReset.specProgress).filter((p) => p.status === 'external_integration').length;
  assert.equal(doneCount, 64);
  assert.equal(extCount, 9);

  for (const role of Object.keys(ERP_ROLES) as Array<keyof typeof ERP_ROLES>) {
    const entries = MENU_BY_ROLE[role];
    assert.ok(entries.length > 0, `Role ${role} has menu entries`);
    const rootItems = entries.filter((e): e is Exclude<typeof e, string> => typeof e !== 'string');
    assert.ok(rootItems.length > 0, `Role ${role} has at least one clickable root menu entry`);
    const seenTabs = new Set<string>();
    for (const root of rootItems) {
      if (root.children.length === 0) {
        assert.ok(root.targetTab, `Leaf ${root.label} for ${role} has targetTab`);
        assert.equal(seenTabs.has(root.targetTab), false, `Duplicate targetTab ${root.targetTab} for role ${role}`);
        seenTabs.add(root.targetTab);
        const leafBadge = computeSubItemBadge(root.targetTab, afterReset);
        const rootBadge = computeRootMenuBadge(root, afterReset);
        assert.equal(rootBadge.count, leafBadge.count);
      } else {
        let childSum = 0;
        for (const ch of root.children) {
          assert.ok(ch.targetTab, `Child ${ch.label} for ${role} has targetTab`);
          assert.equal(seenTabs.has(ch.targetTab), false, `Duplicate targetTab ${ch.targetTab} for role ${role}`);
          seenTabs.add(ch.targetTab);
          childSum += computeSubItemBadge(ch.targetTab, afterReset).count;
        }
        assert.equal(computeRootMenuBadge(root, afterReset).count, childSum);
      }
    }
  }

  // 6) Verify Central Warehouse ('WH-CS') global scope helpers
  assert.equal(matchesErpScope('WH-CS', undefined, 'WH-CS'), true);
  assert.equal(matchesErpScope('WH-CS', 'SITE-AV01', 'WH-AV01'), false);
  assert.equal(matchesErpScope('WH-CS', 'SITE-AV01'), false);
  assert.equal(matchesErpScope('WH-CS', undefined), true);
  assert.notEqual(defaultSiteIdForScope('WH-CS', afterReset.sites), 'WH-CS');
});

test('v7 Authoritative Compliance: 10-Role Isolation, Damage/Transfer/Storno Locks, 2.10 Drawings, 3.5-3.7 Procurement, 4.3 Warranty, 7.3 GPS Log, 8.1-8.3 Act19, 9.1 VIP KSS, 10.1 Alarms & 11.4 ROI', async () => {
  const repo = new InMemoryErpRepository();
  const engine = new ErpEngine(repo);
  const okd = makeActor('okd');
  const buyer = makeActor('buyer');
  const cs = makeActor('cs');
  const tpo = makeActor('tpo');
  const storekeeper = makeActor('storekeeper');
  const siteManager = makeActor('site_manager');
  const accounting = makeActor('accounting');
  const initial = await repo.getSnapshot();

  // 1) Role Isolation: hidePrices, lockedSiteId, and accounting read-only enforcement
  assert.equal(canSeePrices('storekeeper'), false);
  assert.equal(canSeePrices('site_manager'), false);
  assert.equal(canSeePrices('accounting'), true);
  assert.equal(canSeePrices('ceo'), true);
  assert.equal(isReadOnlyRole('accounting'), true);
  assert.equal(isReadOnlyRole('okd'), false);
  assert.ok(getLockedSiteIdForRole('storekeeper', initial.users), 'storekeeper is locked to an assigned site');
  assert.ok(getLockedSiteIdForRole('site_manager', initial.users), 'site_manager is locked to an assigned site');
  assert.equal(getLockedSiteIdForRole('okd', initial.users), null);
  await assert.rejects(
    engine.createSite(accounting, {
      name: 'Забранен обект Счетоводство',
      code: 'AV-RO',
      location: 'София',
      address: 'бул. България 1',
      lat: 42.65,
      lng: 23.3,
      client: 'Тест',
      technicalManager: 'Тест',
      responsiblePersons: 'Тест',
      startDate: '2026-12-01',
      endDate: '2027-12-01',
      budgetEur: 100000,
    }),
    PermissionError
  );

  // 2) 1.7 Mandatory damage photo gate when enforceDamagePhoto is enabled
  await assert.rejects(
    engine.confirmDelivery(storekeeper, {
      toWarehouseId: 'WH-AV01',
      siteId: 'SITE-AV01',
      materialId: 'MAT-01',
      qtyExpected: 10,
      qtyReceived: 8,
      hasDamage: true,
      damageNotes: 'Скъсани чували',
      enforceDamagePhoto: true,
      photoNames: [],
    }),
    ValidationError
  );

  // 3) 1.10 Two-step internal transfer (in-transit -> confirmInternalTransfer)
  const stockMat01Av02Before = initial.inventory.find((b) => b.id === 'WH-AV02__MAT-01')?.qty || 0;
  const trfRes = await engine.transferMaterial(cs, {
    fromWarehouseId: 'WH-CS',
    toWarehouseId: 'WH-AV02',
    materialId: 'MAT-01',
    quantity: 5,
    reason: 'Двустепенно прехвърляне 1.10',
    twoStep: true,
    targetBuilding: 'Сграда Б, Кота +6.40',
  });
  assert.ok(trfRes.deliveryId, '2-step transfer produces pending deliveryId');
  const midSnap = await repo.getSnapshot();
  assert.equal(midSnap.inventory.find((b) => b.id === 'WH-AV02__MAT-01')?.qty || 0, stockMat01Av02Before);
  await engine.confirmInternalTransfer(cs, {
    deliveryId: trfRes.deliveryId!,
    qtyReceived: 5,
    targetBuilding: 'Сграда Б, Кота +6.40',
  });
  const postTrfSnap = await repo.getSnapshot();
  assert.equal(postTrfSnap.inventory.find((b) => b.id === 'WH-AV02__MAT-01')?.qty || 0, stockMat01Av02Before + 5);

  // 4) 1.16 Closed accounting period storno lock + 2-person storno approval
  const issued = await engine.issueMaterial(siteManager, {
    siteId: 'SITE-AV01',
    warehouseId: 'WH-AV01',
    brigadeId: 'BRG-01',
    materialId: 'MAT-01',
    quantity: 1,
    reason: 'Тест сторно контрол 1.16',
  });
  await engine.updateGlobalSettings(okd, { closedPeriodUntil: '2099-12-31' });
  await assert.rejects(
    engine.stornoMovement(okd, { movementId: issued.movement.id, reason: 'Опит в затворен период' }),
    ValidationError
  );
  await engine.updateGlobalSettings(okd, { closedPeriodUntil: '2025-12-31' });
  const pendingStorno = await engine.stornoMovement(okd, {
    movementId: issued.movement.id,
    reason: 'Грешна бригада (двустепенно одобрение)',
    requireTwoPersonApproval: true,
  });
  assert.equal(pendingStorno.stornoStatus, 'pending_approval');
  await assert.rejects(
    engine.approveStornoMovement(okd, { stornoMovementId: pendingStorno.id, approve: true }),
    ValidationError
  );
  const approvedStorno = await engine.approveStornoMovement(makeActor('operator'), {
    stornoMovementId: pendingStorno.id,
    approve: true,
    note: 'Потвърдено от 2-ро лице',
  });
  assert.equal(approvedStorno.stornoStatus, 'approved');

  // 5) 2.10 Drawing revision auto-deactivation of previous active sheet
  const drw1 = await engine.addDrawingRevision(tpo, {
    siteId: 'SITE-AV01',
    code: 'DRW-STR-99',
    discipline: 'Конструкции',
    revision: 'Rev.A',
    title: 'Кофражен план кота +3.20',
  });
  const drw2 = await engine.addDrawingRevision(tpo, {
    siteId: 'SITE-AV01',
    code: 'DRW-STR-99',
    discipline: 'Конструкции',
    revision: 'Rev.B',
    title: 'Кофражен план кота +3.20 (актуална)',
  });
  const drwSnap = await repo.getSnapshot();
  assert.equal(drwSnap.drawings.find((d) => d.id === drw1.id)?.isCurrent, false);
  assert.equal(drwSnap.drawings.find((d) => d.id === drw2.id)?.isCurrent, true);

  // 6) 3.5 Free WH-BUF/WH-CS blocker + Anti-split alarm & 3.6 Sealed offer deadline lock
  await assert.rejects(
    engine.createOrder(buyer, {
      requestIds: [],
      supplierId: 'SUP-01',
      siteId: 'SITE-AV01',
      materialId: 'MAT-03',
      quantity: 10,
      unitPriceEur: 12,
      enforceCsBufferBlock: true,
    }),
    ValidationError
  );
  const sealedOffer = await engine.createOffer(buyer, {
    supplierId: 'SUP-01',
    siteId: 'SITE-AV01',
    materialId: 'MAT-01',
    unitPriceEur: 49,
    validUntil: '2027-06-01',
    isFramework: false,
    isClosedOffer: true,
    openingDeadline: '2099-12-31T10:00',
  });
  await assert.rejects(
    engine.createOrder(buyer, {
      requestIds: [],
      supplierId: 'SUP-01',
      siteId: 'SITE-AV01',
      materialId: 'MAT-01',
      quantity: 5,
      unitPriceEur: 49,
      offerId: sealedOffer.id,
    }),
    ValidationError
  );
  // Two small orders below antiSplitMaxOrderEur create anti-split alert in 3.5
  await engine.createOrder(buyer, {
    requestIds: [],
    supplierId: 'SUP-01',
    siteId: 'SITE-AV01',
    materialId: 'MAT-01',
    quantity: 1,
    unitPriceEur: 50,
  });
  const smallOrd2 = await engine.createOrder(buyer, {
    requestIds: [],
    supplierId: 'SUP-01',
    siteId: 'SITE-AV01',
    materialId: 'MAT-01',
    quantity: 1,
    unitPriceEur: 50,
  });
  const splitSnap = await repo.getSnapshot();
  assert.ok(
    splitSnap.notifications.some((n) => n.entityId === smallOrd2.id && /3\.5.*Дробене/i.test(n.title)),
    'Anti-split warning generated for repeated small orders'
  );

  // 7) 3.7 Daily Bank File Batch import & confirmation
  const bankBatch = await engine.importBankFileBatch(okd, {
    batchDate: '2026-11-15',
    fileName: 'mt940_20261115.csv',
    rows: [
      {
        bankRef: 'BNK-9910',
        counterparty: 'Неизвестен доставчик ООД',
        iban: 'BG18UNCR96601012345678',
        amountEur: 3200,
        reasonText: 'Плащане без фактура в системата',
      },
    ],
  });
  assert.equal(bankBatch.rows[0].alarmType, 'no_invoice');
  const confirmedBatch = await engine.confirmBankBatchRow(okd, {
    batchId: bankBatch.id,
    rowId: bankBatch.rows[0].id,
    matchedInvoiceIds: [],
  });
  assert.equal(confirmedBatch.rows[0].confirmed, true);

  // 8) 4.3 Active warranty paid repair block + override
  await assert.rejects(
    engine.addDmaService(cs, {
      dmaId: 'DMA-01',
      description: 'Платен извънгаранционен ремонт',
      costEur: 450,
      hoursWorked: 360,
      nextServiceDate: '2027-06-01',
      performedBy: 'Външен сервиз',
      serviceKind: 'repair',
    }),
    ValidationError
  );
  const srvOverride = await engine.addDmaService(cs, {
    dmaId: 'DMA-01',
    description: 'Механична повреда по вина на оператор',
    costEur: 450,
    hoursWorked: 360,
    nextServiceDate: '2027-06-01',
    performedBy: 'Външен сервиз',
    serviceKind: 'repair',
    warrantyOverrideReason: 'ОКД протокол: удар на терен, непокрит от гаранция',
  });
  assert.ok(srvOverride.serviceHistory[0].description.includes('Гаранция override'));

  // 9) 7.3 / 7.4 Rented machinery vibro vs motohours discrepancy alert
  const mechLog = await engine.recordFuelOrMachineryLog(cs, {
    kind: 'rented_machinery',
    siteId: 'SITE-AV01',
    plateOrCode: 'EX-CAT-320',
    date: '2026-11-15',
    reportedHoursOrLiters: 10,
    sensorHoursOrNormLiters: 4,
    driverOrOperator: 'П. Тодоров',
    notes: 'Изкопни работи блок А',
  });
  assert.equal(mechLog.discrepancyFlag, true);

  // 10) 8.1 Excel/CSV Act 19 import & 8.3 ZUT approval block
  const actNoZut = await engine.importAct19Excel(tpo, {
    subcontractorId: 'SUB-01',
    contractId: 'CON-SUB-01',
    siteId: 'SITE-AV01',
    period: 'Ноември 2026',
    zudReady: false,
    rows: [
      { itemName: 'Зидария 25см', sqmOrQty: 50, unitPriceEur: 22 },
      { itemName: 'Шпакловка', sqmOrQty: 100, unitPriceEur: 8 },
    ],
  });
  assert.equal(actNoZut.grossAmountEur, 1900);
  await assert.rejects(engine.approveAct19(okd, actNoZut.id), ValidationError);
  const actWithZut = await engine.importAct19Excel(tpo, {
    subcontractorId: 'SUB-01',
    contractId: 'CON-SUB-01',
    siteId: 'SITE-AV01',
    period: 'Ноември 2026 (ЗУТ)',
    zudReady: true,
    rows: [{ itemName: 'Зидария 25см', sqmOrQty: 40, unitPriceEur: 20 }],
  });
  const approvedAct = await engine.approveAct19(okd, actWithZut.id);
  assert.equal(approvedAct.status, 'approved');

  // 11) 9.1 VIP approval reduces standard material KSS limit
  const newVip = await engine.createVipChange(tpo, {
    siteId: 'SITE-AV01',
    propertyUnit: 'Ап. 99 Тест',
    clientName: 'Тест Клиент 9.1',
    standardMaterialBlockedId: 'MAT-01',
    requestedChange: 'Смяна на стандартна арматура/дограма',
    costDeltaEur: 4800,
  });
  const preVipSnap = await repo.getSnapshot();
  const kssBefore = preVipSnap.kssLimits.find((k) => k.siteId === 'SITE-AV01' && k.materialId === 'MAT-01')!;
  await engine.approveVipChange(okd, { vipId: newVip.id, status: 'approved', kssReduceQty: 3 });
  const postVipSnap = await repo.getSnapshot();
  const kssAfter = postVipSnap.kssLimits.find((k) => k.id === kssBefore.id)!;
  assert.equal(kssAfter.limitQty, Math.max(kssBefore.consumedQty, kssBefore.limitQty - 3));

  // 12) 10.1 Price jump alarm generation + resolveNotification closure
  const oldPrice = postVipSnap.materials.find((m) => m.id === 'MAT-01')!.unitPriceEur;
  await engine.updateMaterialDetails(buyer, {
    materialId: 'MAT-01',
    unitPriceEur: oldPrice * 2,
  });
  const alarmSnap = await repo.getSnapshot();
  const jumpAlarm = alarmSnap.notifications.find((n) => !n.resolved && /10\.1.*Скок/i.test(n.title));
  assert.ok(jumpAlarm, 'Price jump triggers unresolved 10.1 notification');
  const closedAlarm = await engine.resolveNotification(okd, {
    notificationId: jumpAlarm.id,
    resolutionNote: 'Цената е договорена с нов анекс №4',
  });
  assert.equal(closedAlarm.resolved, true);

  // 13) 11.4 Two-column ROI separation (realSavedEur vs preventedRiskEur)
  const finalSnap = await repo.getSnapshot();
  const roi = computeRoiBreakdown(finalSnap);
  assert.equal(roi.realSavedEur > 0, true);
  assert.equal(roi.preventedRiskEur > 0, true);
  assert.ok(roi.rows.some((r) => r.bucket === 'real_saved'));
  assert.ok(roi.rows.some((r) => r.bucket === 'prevented_risk'));
});

test('Point 2.13: Automatic KSS Site Costing (Framework > Offer > Catalog, Cent Precision, Stage Breakdown, 500+ Rows < 5s)', () => {
  const base = buildDemoSeedState(1);
  // Test price source priority & cent precision on SITE-AV01:
  // MAT-01 -> framework contract CON-SUP-01 (875.00 EUR) overrides offer (890) & catalog (890)
  const av01Cost = computeKssSiteCosting(base, 'SITE-AV01');
  const mat01Line = av01LineLookup(av01Cost.lines, 'MAT-01');
  assert.equal(mat01Line.priceSource, 'framework');
  assert.equal(mat01Line.resolvedUnitPriceEur, 875);
  assert.ok(av01Cost.byStage.length > 0, 'Costing must include stage breakdown');

  // Construct synthetic 600-line KSS workload across 6 stages with cent-precision quantities
  const perfSnap = structuredClone(base);
  const extraKss = Array.from({ length: 600 }, (_, i) => ({
    id: `KSS-PERF-${i}`,
    siteId: 'SITE-AV02',
    stageId: `STG-PERF-${i % 6}`,
    materialId: i % 3 === 0 ? 'MAT-03' : i % 3 === 1 ? 'MAT-06' : 'MAT-01',
    kssCode: `KSS-P-${String(i + 1).padStart(4, '0')}`,
    categoryName: `Позиция ${i + 1}`,
    unit: 'бр.',
    limitQty: 12.34,
    unlockedQty: 0,
    consumedQty: 5.55,
    committedQty: 2.15,
    plannedPriceEur: 3.33,
    actualCostEur: 0,
    limitMode: 'soft' as const,
  }));
  perfSnap.kssLimits = extraKss;
  perfSnap.scheduleStages = Array.from({ length: 6 }, (_, idx) => ({
    ...base.scheduleStages[0],
    id: `STG-PERF-${idx}`,
    siteId: 'SITE-AV02',
    name: `Етап ${idx + 1}`,
  }));

  const t0 = performance.now();
  const perfResult = computeKssSiteCosting(perfSnap, 'SITE-AV02');
  const elapsedMs = performance.now() - t0;

  assert.equal(perfResult.linesCount, 600);
  assert.equal(perfResult.byStage.length, 6);
  assert.ok(elapsedMs < 5000, `600 KSS rows took ${elapsedMs}ms (limit < 5000ms)`);

  // Verify exact cent precision: e.g. MAT-03 has selected/active/closed? Wait: MAT-03 has catalog 1.85 on SITE-AV02 (OFR-0161 is closed!)
  const sampleLine = perfResult.lines.find((l) => l.kssId === 'KSS-PERF-0')!;
  assert.equal(sampleLine.resolvedUnitPriceEur, 1.85);
  assert.equal(sampleLine.costedTotalEur, 22.83); // 12.34 * 1.85 = 22.829 -> 22.83 EUR
});

function av01LineLookup(lines: ReturnType<typeof computeKssSiteCosting>['lines'], matId: string) {
  const hit = lines.find((l) => l.materialId === matId);
  assert.ok(hit, `Expected KSS costing line for ${matId}`);
  return hit;
}

test('P1.3 & P1.4: Buyer Request Filtering, Archived/Period Search, Framework Contracts & Invoice Contracted Price Alarm', async () => {
  const repo = new InMemoryErpRepository();
  const engine = new ErpEngine(repo);
  const okd = makeActor('okd');
  const buyer = makeActor('buyer');
  const cs = makeActor('cs');

  const snap0 = await repo.getSnapshot();
  const buyer1 = snap0.users.find((u) => u.id === 'USR-04')!; // Румяна (rebar, concrete, etc.)
  const buyer2 = snap0.users.find((u) => u.id === 'USR-04B')!; // Десислава (cables, hvac, formwork)

  // P1.3: Verify each buyer sees only their assigned material requests (preserving buyerGroup)
  // Note USR-04 has deputyUserId='USR-04B' until 2026-11-30! Test on explicit post-deputy date '2026-12-05' so both buyers are isolated:
  const filteredB1 = filterProcurementRequests(
    snap0.requests,
    snap0.materials,
    snap0.sites,
    snap0.users,
    { effectiveRole: 'buyer', effectiveUser: buyer1, todayIso: '2026-12-05' }
  );
  const filteredB2 = filterProcurementRequests(
    snap0.requests,
    snap0.materials,
    snap0.sites,
    snap0.users,
    { effectiveRole: 'buyer', effectiveUser: buyer2, todayIso: '2026-12-05' }
  );
  assert.ok(filteredB1.length > 0);
  assert.ok(filteredB2.length > 0);
  assert.ok(
    filteredB1.every((r) => snap0.materials.find((m) => m.id === r.materialId)?.buyerUserId === 'USR-04'),
    'Buyer USR-04 should only see own materials when deputy not covering another'
  );
  assert.ok(
    filteredB2.every((r) => snap0.materials.find((m) => m.id === r.materialId)?.buyerUserId === 'USR-04B'),
    'Buyer USR-04B should only see own materials after deputy period expires'
  );

  // Verify deputy coverage gives USR-04B visibility into USR-04 requests on '2026-11-17'
  const filteredB2WithDeputy = filterProcurementRequests(
    snap0.requests,
    snap0.materials,
    snap0.sites,
    snap0.users,
    { effectiveRole: 'buyer', effectiveUser: buyer2, todayIso: '2026-11-17' }
  );
  assert.ok(filteredB2WithDeputy.length >= filteredB1.length + filteredB2.length);

  // P1.3: Verify search & date/archived filters work for past requests
  await engine.archiveEntity(okd, {
    collection: 'erp_requests',
    id: 'REQ-01',
    label: 'ЗП-2026-0861',
    archived: true,
  });
  const snapArch = await repo.getSnapshot();
  assert.equal(
    filterProcurementRequests(snapArch.requests, snapArch.materials, snapArch.sites, snapArch.users, {
      effectiveRole: 'okd',
      includeArchived: false,
      search: 'ЗП-2026-0861',
    }).length,
    0
  );
  assert.equal(
    filterProcurementRequests(snapArch.requests, snapArch.materials, snapArch.sites, snapArch.users, {
      effectiveRole: 'okd',
      includeArchived: true,
      search: 'ЗП-2026-0861',
    }).length,
    1
  );

  // P1.4: Create framework contract with items & retro-bonus, then test order & invoice price overrun alarm
  const fw = await engine.createContract(
    { ...okd, idempotencyKey: 'FW-P14-01' },
    {
      code: 'РД-2026-501',
      kind: 'supplier_framework',
      title: 'Годишен рамков договор арматура 500B · Тест',
      partnerId: 'SUP-01',
      partnerName: 'Метал Инвест АД',
      siteId: 'SITE-AV03',
      totalValueEur: 200000,
      advancePaidEur: 0,
      retentionPct: 0,
      retroBonusPct: 3.5,
      items: [{ materialId: 'MAT-01', unitPriceEur: 850, minQty: 5 }],
      startDate: '2026-01-01',
      endDate: '2027-12-31',
    }
  );
  assert.equal(fw.retroBonusPct, 3.5);
  assert.equal(fw.items?.[0]?.unitPriceEur, 850);

  // Order for SITE-AV03 covered by fw uses contracted unit price 850 EUR automatically
  const fwOrder = await engine.createOrder(
    { ...buyer, idempotencyKey: 'ORD-FW-P14-01' },
    {
      requestIds: [],
      supplierId: 'SUP-01',
      siteId: 'SITE-AV03',
      materialId: 'MAT-01',
      quantity: 10,
      contractId: fw.id,
    }
  );
  assert.equal(fwOrder.contractId, fw.id);
  assert.equal(fwOrder.items[0]?.unitPriceEur, 850);

  const fwDeliv = await engine.confirmDelivery(
    { ...cs, idempotencyKey: 'DEL-FW-P14-01' },
    {
      orderId: fwOrder.id,
      toWarehouseId: 'WH-CS',
      siteId: 'SITE-AV03',
      materialId: 'MAT-01',
      qtyExpected: 10,
      qtyReceived: 10,
      certificateAttached: true,
      hasDamage: false,
      photoNames: ['test_ramp_photo.jpg'],
    }
  );

  // Invoice with unit price 920 EUR > contracted 850 EUR MUST trigger АЛАРМА 3.6 & mismatch_hold!
  const overrunInv = await engine.createInvoiceWith3WayMatch(
    { ...makeActor('operator'), idempotencyKey: 'INV-FW-OVERRUN-01' },
    {
      number: 'Ф-2026-5501',
      supplierId: 'SUP-01',
      orderId: fwOrder.id,
      deliveryId: fwDeliv.delivery.id,
      invoiceQty: 10,
      totalAmountEur: 9200, // 920 EUR/t vs contracted 850 EUR/t!
      siteAllocations: [{ siteId: 'SITE-AV03', pct: 100 }],
      lineItems: [
        {
          materialId: 'MAT-01',
          materialName: 'Арматура B500B Ф12',
          unit: 'т',
          orderedQty: 10,
          receivedQty: 10,
          invoicedQty: 10,
          unitPriceEur: 920,
          totalEur: 9200,
        },
      ],
    }
  );
  assert.equal(overrunInv.threeWayMatch.status, 'mismatch_hold');
  assert.equal(overrunInv.paymentStatus, 'blocked_claim');
  assert.ok(overrunInv.threeWayMatch.notes.includes('АЛАРМА 3.6'));

  const postInvSnap = await repo.getSnapshot();
  assert.ok(
    postInvSnap.notifications.some(
      (n) => n.entityId === overrunInv.id && /АЛАРМА 3\.6.*над договорната/i.test(n.title)
    ),
    'Invoice exceeding contracted price must raise red notification АЛАРМА 3.6'
  );
});

test('Т. 3.6 (Етап 1А) vs Т. 3.4 (Етап 2): Прагово блокиране, изтекъл РД, минимален регистър и ценова аларма', async () => {
  const item34 = ERP_SPEC_ITEMS.find((i) => i.code === '3.4');
  const item36 = ERP_SPEC_ITEMS.find((i) => i.code === '3.6');
  const item102 = ERP_SPEC_ITEMS.find((i) => i.code === '10.2');
  const item213 = ERP_SPEC_ITEMS.find((i) => i.code === '2.13');
  assert.equal(item34?.stage, 'c');
  assert.equal(item34?.priority, 'Could');
  assert.equal(item36?.stage, 'a');
  assert.equal(item36?.priority, 'Must');
  assert.equal(item102?.stage, 'c');
  assert.equal(item102?.priority, 'Could');
  assert.equal(item213?.stage, 'a');
  assert.equal(item213?.priority, 'Must');

  const seed = buildDemoSeedState(1);
  // Ensure SUP-02 has no offers or framework contracts initially in this isolated repo
  seed.offers = seed.offers.filter((o) => o.supplierId !== 'SUP-02');
  seed.contracts = seed.contracts.filter((c) => c.partnerId !== 'SUP-02');
  const repo = new InMemoryErpRepository(seed);
  const engine = new ErpEngine(repo);
  const buyer = makeActor('buyer');
  const okd = makeActor('okd');

  // 1) Order <= €1000 threshold (MAT-03 @ €1.80 x 100 = €180) WITHOUT offer or framework contract -> ALLOWED
  const underThresholdOrder = await engine.createOrder(
    { ...buyer, idempotencyKey: 'T36-UNDER-THR' },
    {
      requestIds: [],
      supplierId: 'SUP-02',
      siteId: 'SITE-AV01',
      materialId: 'MAT-03',
      quantity: 100,
    }
  );
  assert.ok(underThresholdOrder.totalAmountEur <= 1000);
  assert.equal(underThresholdOrder.status, 'sent');

  // 2) Order > €1000 threshold (MAT-01 @ €890 x 2 = €1780) WITHOUT offer or active framework -> BLOCKED (т. 3.6)
  await assert.rejects(
    engine.createOrder(
      { ...buyer, idempotencyKey: 'T36-OVER-BLOCK' },
      {
        requestIds: [],
        supplierId: 'SUP-02',
        siteId: 'SITE-AV01',
        materialId: 'MAT-01',
        quantity: 2,
      }
    ),
    /Блокирана поръчка \(т\. 3\.6\)/
  );

  // 3) Expired framework contract (endDate: '2025-12-31') does NOT satisfy threshold rule -> STILL BLOCKED
  await engine.createContract(
    { ...okd, idempotencyKey: 'T36-EXPIRED-FW' },
    {
      code: 'РД-2025-OLD',
      kind: 'supplier_framework',
      title: 'Изтекъл рамков договор SUP-02',
      partnerId: 'SUP-02',
      partnerName: 'Бетон Груп ООД',
      siteId: 'SITE-AV01',
      totalValueEur: 100000,
      advancePaidEur: 0,
      retentionPct: 0,
      items: [{ materialId: 'MAT-01', unitPriceEur: 860 }],
      startDate: '2025-01-01',
      endDate: '2025-12-31',
    }
  );
  await assert.rejects(
    engine.createOrder(
      { ...buyer, idempotencyKey: 'T36-OVER-EXPIRED' },
      {
        requestIds: [],
        supplierId: 'SUP-02',
        siteId: 'SITE-AV01',
        materialId: 'MAT-01',
        quantity: 2,
      }
    ),
    /Блокирана поръчка \(т\. 3\.6\)/
  );

  // 4) Active valid framework contract for SUP-02 unblocks order > €1000 using contracted unit price €860
  const activeFw = await engine.createContract(
    { ...okd, idempotencyKey: 'T36-ACTIVE-FW' },
    {
      code: 'AUTO',
      kind: 'supplier_framework',
      title: 'Активен рамков договор 1А SUP-02',
      partnerId: 'SUP-02',
      partnerName: 'Бетон Груп ООД',
      siteId: 'SITE-AV01',
      totalValueEur: 250000,
      advancePaidEur: 0,
      retentionPct: 0,
      items: [{ materialId: 'MAT-01', unitPriceEur: 860 }],
      startDate: '2026-01-01',
      endDate: '2027-12-31',
    }
  );
  assert.match(activeFw.code, /^РД-\d{4}-\d{4}$/);

  const overWithFwOrder = await engine.createOrder(
    { ...buyer, idempotencyKey: 'T36-OVER-PASS' },
    {
      requestIds: [],
      supplierId: 'SUP-02',
      siteId: 'SITE-AV01',
      materialId: 'MAT-01',
      quantity: 2,
      contractId: activeFw.id,
    }
  );
  assert.equal(overWithFwOrder.totalAmountEur, 1720);
  assert.equal(overWithFwOrder.contractId, activeFw.id);
});

test('Пилотна начална страница (1А) без Т. 10.2 брифинг и карта: computePilotHomeMetrics (2.13, 2.9, 2.8, 10.1)', async () => {
  const state = buildDemoSeedState(1);
  const metrics = computePilotHomeMetrics(state, 'all');
  const expectedKssTotal = state.sites
    .filter((s) => !s.archived)
    .reduce((sum, s) => Math.round((sum + computeKssSiteCosting(state, s.id).totalCostedEur) * 100) / 100, 0);

  assert.equal(metrics.kssBudgetEur, expectedKssTotal);
  assert.ok(metrics.kssBudgetEur > 0);
  assert.ok(metrics.freeBufferEur >= 0);
  assert.ok(metrics.kssAlarmsCount >= 0);
  assert.ok(metrics.systemAlarmsCount >= metrics.redAlarmsCount);

  const homeSrc = fs.readFileSync(
    path.resolve(__dirname, '../../../components/erp/ErpHomeDashboards.tsx'),
    'utf8'
  );
  assert.equal(homeSrc.includes('Сутрешен оперативен брифинг'), false, 'Pilot home must not render Stage 2 morning briefing (10.2)');
  assert.equal(homeSrc.includes('GPS Live Strip'), false, 'Pilot home must not render map strip');
  assert.equal(homeSrc.includes('BudgetBarsChart'), false, 'Pilot home must stay clean without chart widgets');
  assert.ok(homeSrc.includes('Бюджет по КСС'));
  assert.ok(homeSrc.includes('Свободен буфер'));
  assert.ok(homeSrc.includes('КСС аларми'));
  assert.ok(homeSrc.includes('Системни аларми'));
  assert.equal(homeSrc.includes('Бюджет по КСС (2.13)'), false, 'Phase 4: UI labels must not expose ТЗ numbers');
});

test('Номерация: Годишно нулиране (ПРЕФИКС-ГГГГ-0001) за вътрешни, НЕПРЕКЪСНАТ брояч за фактури/каса, атомичност при откат и пълен списък префикси', async () => {
  // Verify every nextDocCode(tx, '...') call in engine.ts is documented in DOC_PREFIX_CATALOG (including 'ЗП')
  const engineSrc = fs.readFileSync(path.resolve(__dirname, '../engine.ts'), 'utf8');
  const literalPrefixMatches = [...engineSrc.matchAll(/nextDocCode\(\s*tx\s*,\s*'([^']+)'/g)].map((m) => m[1]);
  const catalogPrefixes = new Set(DOC_PREFIX_CATALOG.map((p) => p.prefix));
  assert.ok(catalogPrefixes.has('ЗП'), 'Prefix ЗП must be explicitly present in DOC_PREFIX_CATALOG');
  assert.ok(catalogPrefixes.has('СФ') && catalogPrefixes.has('Ф') && catalogPrefixes.has('РКО') && catalogPrefixes.has('ПЛ'));
  for (const p of literalPrefixMatches) {
    assert.ok(catalogPrefixes.has(p as (typeof DOC_PREFIX_CATALOG)[number]['prefix']), `Missing prefix in DOC_PREFIX_CATALOG: ${p}`);
  }

  const seed = buildDemoSeedState(1);
  const repo = new InMemoryErpRepository(seed);
  const engine = new ErpEngine(repo);

  // 1) Annual reset test: 2026 continues from floor (865), 2027 resets to 0001
  const req2026 = await engine.createRequest(
    { ...makeActor('site_manager'), idempotencyKey: 'NUM-ZP-2026', docYearOverride: 2026 },
    { siteId: 'SITE-AV01', brigadeId: 'BRG-01', materialId: 'MAT-01', quantity: 2, neededDate: '2026-12-01', comment: '2026' }
  );
  const req2027a = await engine.createRequest(
    { ...makeActor('site_manager'), idempotencyKey: 'NUM-ZP-2027-1', docYearOverride: 2027 },
    { siteId: 'SITE-AV01', brigadeId: 'BRG-01', materialId: 'MAT-01', quantity: 2, neededDate: '2027-01-02', comment: '2027 #1' }
  );
  const req2027b = await engine.createRequest(
    { ...makeActor('site_manager'), idempotencyKey: 'NUM-ZP-2027-2', docYearOverride: 2027 },
    { siteId: 'SITE-AV01', brigadeId: 'BRG-01', materialId: 'MAT-01', quantity: 2, neededDate: '2027-01-03', comment: '2027 #2' }
  );
  assert.equal(req2026.code, 'ЗП-2026-0865');
  assert.equal(req2027a.code, 'ЗП-2027-0001');
  assert.equal(req2027b.code, 'ЗП-2027-0002');

  // 2) Continuous counters across year boundary (2026 -> 2027) for Invoices (СФ / Ф) & Cash/Payment docs (РКО / ПЛ)
  const inv2026 = await engine.createInvoiceWith3WayMatch(
    { ...makeActor('operator'), idempotencyKey: 'CONT-INV-2026', docYearOverride: 2026 },
    {
      number: 'AUTO',
      supplierId: 'SUP-01',
      invoiceQty: 1,
      totalAmountEur: 100,
      siteAllocations: [{ siteId: 'SITE-AV01', pct: 100 }],
    }
  );
  const inv2027 = await engine.createInvoiceWith3WayMatch(
    { ...makeActor('operator'), idempotencyKey: 'CONT-INV-2027', docYearOverride: 2027 },
    {
      number: 'AUTO',
      supplierId: 'SUP-01',
      invoiceQty: 1,
      totalAmountEur: 200,
      siteAllocations: [{ siteId: 'SITE-AV01', pct: 100 }],
    }
  );
  assert.equal(inv2026.accountingSeqNo, 'СФ-000001');
  assert.equal(inv2027.accountingSeqNo, 'СФ-000002', 'Accounting invoice voucher counter must NOT reset across years');
  assert.equal(inv2026.number, 'Ф-0000000001');
  assert.equal(inv2027.number, 'Ф-0000000002', 'Continuous auto invoice number must NOT reset across years');

  // Cash purchase orders get continuous РКО-000001, РКО-000002 across years inside the same order tx
  const cash2026 = await engine.createOrder(
    { ...makeActor('buyer'), idempotencyKey: 'CONT-RKO-2026', docYearOverride: 2026 },
    {
      requestIds: [],
      supplierId: 'SUP-01',
      siteId: 'SITE-AV01',
      materialId: 'MAT-03',
      quantity: 50,
      cashPurchase: true,
    }
  );
  const cash2027 = await engine.createOrder(
    { ...makeActor('buyer'), idempotencyKey: 'CONT-RKO-2027', docYearOverride: 2027 },
    {
      requestIds: [],
      supplierId: 'SUP-01',
      siteId: 'SITE-AV01',
      materialId: 'MAT-03',
      quantity: 50,
      cashPurchase: true,
    }
  );
  assert.equal(cash2026.code, 'ПОР-2026-0304');
  assert.equal(cash2027.code, 'ПОР-2027-0001');
  assert.equal(cash2026.cashDocCode, 'РКО-000001');
  assert.equal(cash2027.cashDocCode, 'РКО-000002', 'Cash doc counter РКО must be continuous across years');

  // Continuous payment order counters (ПЛ-000001, ПЛ-000002) when reconciling payments with AUTO
  const okdInv = await engine.approveInvoice(
    { ...makeActor('okd'), idempotencyKey: 'CONT-APR-1' },
    { invoiceId: inv2026.id, overrideReason: 'Одобрена тестова фактура' }
  );
  const okdInv2 = await engine.approveInvoice(
    { ...makeActor('okd'), idempotencyKey: 'CONT-APR-2' },
    { invoiceId: inv2027.id, overrideReason: 'Одобрена тестова фактура 2' }
  );
  const paid2026 = await engine.reconcileBankPayments(
    { ...makeActor('operator'), idempotencyKey: 'CONT-PAY-2026', docYearOverride: 2026 },
    { invoiceId: okdInv.id, bankRef: 'AUTO', paidAmountEur: 100 }
  );
  const paid2027 = await engine.reconcileBankPayments(
    { ...makeActor('operator'), idempotencyKey: 'CONT-PAY-2027', docYearOverride: 2027 },
    { invoiceId: okdInv2.id, bankRef: 'AUTO', paidAmountEur: 200 }
  );
  assert.equal(paid2026.bankBatchRef, 'ПЛ-000001');
  assert.equal(paid2027.bankBatchRef, 'ПЛ-000002');

  // 3) Atomic rollback: failed transaction leaves BOTH year counter and continuous counter unchanged (zero gaps!)
  await assert.rejects(
    engine.createOrder(
      { ...makeActor('buyer'), idempotencyKey: 'FAIL-ORDER-2027', docYearOverride: 2027 },
      {
        requestIds: [],
        supplierId: 'SUP-01',
        siteId: 'SITE-AV01',
        materialId: 'MAT-04', // no offer/contract for MAT-04 above threshold €1000
        quantity: 100,
      }
    ),
    /Блокирана поръчка|ValidationError|без активна оферта/
  );
  await assert.rejects(
    engine.createInvoiceWith3WayMatch(
      { ...makeActor('operator'), idempotencyKey: 'FAIL-INV-ALLOC' },
      {
        number: 'AUTO',
        supplierId: 'SUP-01',
        invoiceQty: 1,
        totalAmountEur: 50,
        siteAllocations: [{ siteId: 'SITE-AV01', pct: 50 }], // invalid sum != 100
      }
    ),
    /100%/
  );

  // Next successful creations in 2027 & continuous MUST get exact next sequential numbers without any gap
  const nextOrd2027 = await engine.createOrder(
    { ...makeActor('buyer'), idempotencyKey: 'AFTER-FAIL-2027', docYearOverride: 2027 },
    {
      requestIds: [],
      supplierId: 'SUP-01',
      siteId: 'SITE-AV01',
      materialId: 'MAT-03',
      quantity: 20,
    }
  );
  const nextInv = await engine.createInvoiceWith3WayMatch(
    { ...makeActor('operator'), idempotencyKey: 'AFTER-FAIL-INV', docYearOverride: 2027 },
    {
      number: 'AUTO',
      supplierId: 'SUP-01',
      invoiceQty: 1,
      totalAmountEur: 75,
      siteAllocations: [{ siteId: 'SITE-AV01', pct: 100 }],
    }
  );
  assert.equal(nextOrd2027.code, 'ПОР-2027-0002', 'Failed order must NOT leave gap in 2027 ПОР counter');
  assert.equal(nextInv.accountingSeqNo, 'СФ-000003', 'Failed invoice must NOT leave gap in continuous СФ counter');
  assert.equal(nextInv.number, 'Ф-0000000003', 'Failed invoice must NOT leave gap in continuous Ф counter');
});

