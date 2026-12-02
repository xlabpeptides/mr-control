import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { computeSiteAnalytics, ErpEngine } from '../engine';
import { InMemoryErpRepository } from '../repository';
import { buildDemoSeedState } from '../seed';
import {
  DuplicateOperationError,
  ValidationError,
  type ActorContext,
  type ErpMaterial,
  type RoleId,
} from '../types';

function makeActor(role: RoleId, extra?: Partial<ActorContext>): ActorContext {
  return {
    actorId: `USR-P1-${role.toUpperCase()}`,
    actorName: `Пакет 1 ${role}`,
    actorEmail: `${role}@arteks.bg`,
    realRole: role,
    simulatedRole: role,
    systemMode: 'demo',
    ...extra,
  };
}

const TEST_MATERIAL: ErpMaterial = {
  id: 'MAT-P1',
  code: 'ТСТ-0001',
  name: 'Тестов елемент П1',
  category: 'materials',
  unit: 'бр.',
  unitPriceEur: 15,
  buyerRoleOwner: 'buyer',
  minStockAlert: 0,
  supplierMappings: [],
};

async function setup() {
  const repo = new InMemoryErpRepository(buildDemoSeedState(1));
  const engine = new ErpEngine(repo);
  const okd = makeActor('okd');
  await repo.runTransaction(async (tx) => {
    tx.set('erp_materials', TEST_MATERIAL.id, TEST_MATERIAL);
  });
  const created = await engine.createSite(okd, {
    name: 'Сграда Пакет 1',
    location: 'гр. София, кв. Лозенец',
    address: 'гр. София, ул. Тестова 1',
    lat: 42.67,
    lng: 23.33,
    client: 'Артекс Инженеринг АД',
    technicalManager: 'инж. Петър Василев',
    responsiblePersons: 'инж. Петър Василев',
    startDate: '2026-11-01',
    endDate: '2028-06-30',
    budgetEur: 500000,
    limitMode: 'soft',
  });
  return { repo, engine, okd, siteId: created.site.id, whId: created.warehouse.id };
}

async function orderAndDeliver(
  ctxEngine: Awaited<ReturnType<typeof setup>>,
  opts: { orderQty: number; receivedQty: number; unitPriceEur: number; status?: 'draft' | 'sent' }
) {
  const { engine, okd, siteId, whId } = ctxEngine;
  const order = await engine.createOrder(okd, {
    requestIds: [],
    supplierId: 'SUP-01',
    siteId,
    status: opts.status,
    items: [{ materialId: TEST_MATERIAL.id, quantity: opts.orderQty, unitPriceEur: opts.unitPriceEur, siteId }],
  });
  const deliv = await engine.confirmDelivery(okd, {
    orderId: order.id,
    supplierId: 'SUP-01',
    toWarehouseId: whId,
    siteId,
    hasDamage: false,
    autoCreateClaims: false,
    items: [
      {
        materialId: TEST_MATERIAL.id,
        qtyExpected: opts.receivedQty,
        qtyReceived: opts.receivedQty,
        unitPriceEur: opts.unitPriceEur,
      },
    ],
  });
  return { order, deliv };
}

test('Пакет 1 · Тест 1: Частична доставка 60/100 + фактура за 60 бр. = matched; повторното фактуриране се блокира', async () => {
  const env = await setup();
  const { engine, okd, siteId } = env;
  const { order, deliv } = await orderAndDeliver(env, { orderQty: 100, receivedQty: 60, unitPriceEur: 10 });

  const inv1 = await engine.createInvoiceWith3WayMatch(okd, {
    number: 'Ф-П1-0001',
    supplierId: 'SUP-01',
    orderId: order.id,
    deliveryId: deliv.delivery.id,
    invoiceQty: 60,
    totalAmountEur: 600,
    priceMode: 'excl_vat',
    vatRegime: '20_standard',
    issuedAt: '2026-11-20',
    siteAllocations: [{ siteId, pct: 100 }],
  });
  assert.equal(inv1.threeWayMatch.status, 'matched');
  assert.equal(inv1.threeWayMatch.orderAmountEur, 600, 'Сверката е по стойността на приетото, не на цялата поръчка');

  const inv2 = await engine.createInvoiceWith3WayMatch(okd, {
    number: 'Ф-П1-0002',
    supplierId: 'SUP-01',
    orderId: order.id,
    deliveryId: deliv.delivery.id,
    invoiceQty: 60,
    totalAmountEur: 600,
    priceMode: 'excl_vat',
    vatRegime: '20_standard',
    issuedAt: '2026-11-21',
    siteAllocations: [{ siteId, pct: 100 }],
  });
  assert.equal(inv2.threeWayMatch.status, 'mismatch_hold');
  assert.ok(inv2.threeWayMatch.notes.includes('Повторно фактуриране над приетото количество'));
  await assert.rejects(
    engine.reconcileBankPayments(okd, { invoiceId: inv2.id, bankRef: 'BNK-P1-DUP', paidAmountEur: 720 }),
    ValidationError
  );
});

test('Пакет 1 · Тест 2: Частично плащане 400 € по фактура 1200 € -> partially_paid / остатък 800; второ плащане 800 € -> paid_bank', async () => {
  const env = await setup();
  const { engine, okd, siteId } = env;
  const { order, deliv } = await orderAndDeliver(env, { orderQty: 100, receivedQty: 100, unitPriceEur: 10 });
  const inv = await engine.createInvoiceWith3WayMatch(okd, {
    number: 'Ф-П1-0101',
    supplierId: 'SUP-01',
    orderId: order.id,
    deliveryId: deliv.delivery.id,
    invoiceQty: 100,
    totalAmountEur: 1000,
    priceMode: 'excl_vat',
    vatRegime: '20_standard',
    issuedAt: '2026-11-20',
    siteAllocations: [{ siteId, pct: 100 }],
  });
  assert.equal(inv.threeWayMatch.status, 'matched');
  assert.equal(inv.grossAmount, 1200);
  await engine.approveInvoice(okd, { invoiceId: inv.id, approvalStatus: 'approved' });

  await assert.rejects(
    engine.reconcileBankPayments(okd, { invoiceId: inv.id, bankRef: 'BNK-0', paidAmountEur: 0 }),
    ValidationError
  );
  const p1 = await engine.reconcileBankPayments(okd, { invoiceId: inv.id, bankRef: 'BNK-P1-1', paidAmountEur: 400 });
  assert.equal(p1.paymentStatus, 'partially_paid');
  assert.equal(p1.paidAmountEur, 400);
  assert.equal(p1.remainingAmountEur, 800);
  assert.equal(p1.paymentHistory?.length, 1);

  await assert.rejects(
    engine.reconcileBankPayments(okd, { invoiceId: inv.id, bankRef: 'BNK-OVER', paidAmountEur: 800.5 }),
    ValidationError,
    'Надплащането трябва да се блокира'
  );

  const p2 = await engine.reconcileBankPayments(okd, { invoiceId: inv.id, bankRef: 'BNK-P1-2', paidAmountEur: 800 });
  assert.equal(p2.paymentStatus, 'paid_bank');
  assert.equal(p2.remainingAmountEur, 0);
  assert.equal(p2.paidAmountEur, 1200);
  assert.equal(p2.paymentHistory?.length, 2);
});

test('Пакет 1 · Тест 3: Акт 19 — без двойно одобрение, себестойност = бруто − удържани материали, освобождаване на гаранция', async () => {
  const repo = new InMemoryErpRepository(buildDemoSeedState(1));
  const engine = new ErpEngine(repo);
  const okd = makeActor('okd');
  const snap0 = await repo.getSnapshot();
  const act = snap0.act19List.find((a) => a.id === 'A19-01')!;
  const site0 = snap0.sites.find((s) => s.id === act.siteId)!;
  const sub0 = snap0.subcontractors.find((s) => s.id === act.subcontractorId)!;

  const approved = await engine.approveAct19(okd, act.id, 'Проверени количества');
  const expectedCost = Math.round((act.grossAmountEur - act.materialsDeductedEur) * 100) / 100;
  assert.equal(approved.costBookedEur, expectedCost);
  await assert.rejects(engine.approveAct19(okd, act.id), ValidationError);

  const snap1 = await repo.getSnapshot();
  const site1 = snap1.sites.find((s) => s.id === act.siteId)!;
  assert.equal(
    Math.round((site1.spentEur - site0.spentEur) * 100) / 100,
    expectedCost,
    'site.spentEur нараства с бруто − удържани материали, а не с нетото за плащане'
  );
  assert.notEqual(expectedCost, act.netPayableEur);
  const sub1 = snap1.subcontractors.find((s) => s.id === act.subcontractorId)!;
  assert.equal(sub1.retentionHeldEur, Math.round((sub0.retentionHeldEur + act.retentionAmountEur) * 100) / 100);

  const releaseAmt = Math.min(100, act.retentionAmountEur);
  const released = await engine.releaseSubcontractorRetention(okd, {
    act19Id: act.id,
    amountEur: releaseAmt,
    referenceDoc: 'ПП-ГАР-001',
    reason: 'Изтекъл гаранционен срок по част от СМР',
  });
  assert.equal(released.retentionReleasedEur, releaseAmt);
  const snap2 = await repo.getSnapshot();
  const sub2 = snap2.subcontractors.find((s) => s.id === act.subcontractorId)!;
  assert.equal(sub2.retentionHeldEur, Math.round((sub1.retentionHeldEur - releaseAmt) * 100) / 100);
  assert.ok(snap2.auditLogs.some((a) => a.action === 'RELEASE_ACT19_RETENTION'));
  await assert.rejects(
    engine.releaseSubcontractorRetention(okd, {
      act19Id: act.id,
      amountEur: act.retentionAmountEur,
      reason: 'Опит за освобождаване над оставащото',
    }),
    ValidationError
  );
});

test('Пакет 1 · Тест 4: Чернова не начислява ангажимент; confirmOrder начислява точно веднъж; доставката намалява остатъка', async () => {
  const env = await setup();
  const { engine, okd, repo, siteId, whId } = env;
  const committed = async () => (await repo.getSnapshot()).sites.find((s) => s.id === siteId)!.committedEur;
  const base = await committed();

  const draft = await engine.createOrder(okd, {
    requestIds: [],
    supplierId: 'SUP-01',
    siteId,
    status: 'draft',
    items: [{ materialId: TEST_MATERIAL.id, quantity: 100, unitPriceEur: 10, siteId }],
  });
  assert.equal(draft.totalAmountEur, 1000);
  assert.equal((await committed()) - base, 0);

  await engine.confirmOrder(okd, draft.id);
  assert.equal((await committed()) - base, 1000);
  await assert.rejects(engine.confirmOrder(okd, draft.id), ValidationError);
  assert.equal((await committed()) - base, 1000, 'Ангажиментът се начислява точно веднъж');

  await engine.confirmDelivery(okd, {
    orderId: draft.id,
    supplierId: 'SUP-01',
    toWarehouseId: whId,
    siteId,
    hasDamage: false,
    autoCreateClaims: false,
    items: [{ materialId: TEST_MATERIAL.id, qtyExpected: 60, qtyReceived: 60, unitPriceEur: 10 }],
  });
  assert.equal((await committed()) - base, 400);
});

test('Пакет 1 · Тест 5: Среднопретеглена цена при доставки, изписване, трансфер и сторно', async () => {
  // 5a) 10 бр. по 10 € + 10 бр. по 20 € (каталожна 15 €) -> средна 15 €
  {
    const { engine, okd, repo, siteId, whId } = await setup();
    for (const price of [10, 20]) {
      await engine.confirmDelivery(okd, {
        supplierId: 'SUP-01',
        toWarehouseId: whId,
        siteId,
        hasDamage: false,
        autoCreateClaims: false,
        items: [{ materialId: TEST_MATERIAL.id, qtyExpected: 10, qtyReceived: 10, unitPriceEur: price }],
      });
    }
    const bal = (await repo.getSnapshot()).inventory.find((i) => i.id === `${whId}__${TEST_MATERIAL.id}`)!;
    assert.equal(bal.qty, 20);
    assert.equal(bal.avgUnitCostEur, 15);
    assert.equal(bal.totalValueEur, 300);
  }

  // 5b) 10 бр. по 10 € (каталожна 15 €) -> изписване на 10 бр. = точно 100 €
  {
    const { engine, okd, siteId, whId } = await setup();
    await engine.confirmDelivery(okd, {
      supplierId: 'SUP-01',
      toWarehouseId: whId,
      siteId,
      hasDamage: false,
      autoCreateClaims: false,
      items: [{ materialId: TEST_MATERIAL.id, qtyExpected: 10, qtyReceived: 10, unitPriceEur: 10 }],
    });
    const issued = await engine.issueMaterial(okd, {
      siteId,
      warehouseId: whId,
      brigadeId: 'BRG-01',
      materialId: TEST_MATERIAL.id,
      quantity: 10,
    });
    assert.equal(issued.movement.unitCostEur, 10);
    assert.equal(issued.movement.totalCostEur, 100);
  }

  // 5c) Трансферът пренася цената на източника; сторното възстановява стойността
  {
    const { engine, okd, repo, siteId, whId } = await setup();
    await engine.confirmDelivery(okd, {
      supplierId: 'SUP-01',
      toWarehouseId: whId,
      siteId,
      hasDamage: false,
      autoCreateClaims: false,
      items: [{ materialId: TEST_MATERIAL.id, qtyExpected: 10, qtyReceived: 10, unitPriceEur: 10 }],
    });
    await engine.transferMaterial(okd, {
      fromWarehouseId: whId,
      toWarehouseId: 'WH-CS',
      materialId: TEST_MATERIAL.id,
      quantity: 4,
      reason: 'Връщане на излишък в ЦС',
    });
    let snap = await repo.getSnapshot();
    const csBal = snap.inventory.find((i) => i.id === `WH-CS__${TEST_MATERIAL.id}`)!;
    assert.equal(csBal.avgUnitCostEur, 10);
    assert.equal(csBal.totalValueEur, 40);
    const trOut = snap.stockMovements.find((m) => m.type === 'transfer_out' && m.materialId === TEST_MATERIAL.id)!;
    assert.equal(trOut.unitCostEur, 10);

    const issued = await engine.issueMaterial(okd, {
      siteId,
      warehouseId: whId,
      brigadeId: 'BRG-01',
      materialId: TEST_MATERIAL.id,
      quantity: 2,
    });
    assert.equal(issued.movement.totalCostEur, 20);
    const storno = await engine.stornoMovement(okd, { movementId: issued.movement.id, reason: 'Грешна бригада' });
    assert.equal(storno.unitCostEur, 10);
    snap = await repo.getSnapshot();
    const siteBal = snap.inventory.find((i) => i.id === `${whId}__${TEST_MATERIAL.id}`)!;
    assert.equal(siteBal.qty, 6);
    assert.equal(siteBal.avgUnitCostEur, 10);
    assert.equal(siteBal.totalValueEur, 60);
  }
});

test('Пакет 1 · Тест 6: Общ запис доставка + фактура с деривирани idempotency ключове = точно 1 доставка и 1 фактура', async () => {
  const env = await setup();
  const { engine, repo, siteId, whId } = env;
  const okd = makeActor('okd');
  const order = await engine.createOrder(okd, {
    requestIds: [],
    supplierId: 'SUP-01',
    siteId,
    items: [{ materialId: TEST_MATERIAL.id, quantity: 50, unitPriceEur: 10, siteId }],
  });
  const ctx = makeActor('okd', { idempotencyKey: 'COMBO-P1-0001' });
  const deliveryInput = {
    orderId: order.id,
    supplierId: 'SUP-01',
    toWarehouseId: whId,
    siteId,
    hasDamage: false,
    autoCreateClaims: false,
    items: [{ materialId: TEST_MATERIAL.id, qtyExpected: 50, qtyReceived: 50, unitPriceEur: 10 }],
  };
  const deliv = await engine.confirmDelivery({ ...ctx, idempotencyKey: `${ctx.idempotencyKey}:DELIVERY` }, deliveryInput);
  const inv = await engine.createInvoiceWith3WayMatch(
    { ...ctx, idempotencyKey: `${ctx.idempotencyKey}:INVOICE` },
    {
      number: 'Ф-П1-0601',
      supplierId: 'SUP-01',
      orderId: order.id,
      deliveryId: deliv.delivery.id,
      invoiceQty: 50,
      totalAmountEur: 500,
      priceMode: 'excl_vat',
      vatRegime: '20_standard',
      issuedAt: '2026-11-22',
      siteAllocations: [{ siteId, pct: 100 }],
    }
  );
  assert.equal(inv.threeWayMatch.status, 'matched');

  // Повторен опит (напр. след грешка във фактурата) не дублира доставката
  await assert.rejects(
    engine.confirmDelivery({ ...ctx, idempotencyKey: `${ctx.idempotencyKey}:DELIVERY` }, deliveryInput),
    DuplicateOperationError
  );
  const snap = await repo.getSnapshot();
  assert.equal(snap.deliveries.filter((d) => d.orderId === order.id).length, 1);
  assert.equal(snap.invoices.filter((i) => i.orderId === order.id).length, 1);

  const workspaceSrc = fs.readFileSync(
    path.join(process.cwd(), 'src/components/erp/ErpDocumentWorkspace.tsx'),
    'utf8'
  );
  assert.ok(workspaceSrc.includes(':DELIVERY'));
  assert.ok(workspaceSrc.includes(':INVOICE'));
  assert.ok(workspaceSrc.includes('createdDeliveryId'));
});

test('Пакет 1 · Тест 7: closedPeriodUntil блокира доставка, фактура, изписване и Акт 19 в приключения период', async () => {
  const env = await setup();
  const { engine, okd, repo, siteId, whId } = env;
  await engine.updateGlobalSettings(okd, { closedPeriodUntil: '2026-10-31' });
  const closedCtx = makeActor('okd', { clientCapturedAt: '2026-10-20T09:00:00.000Z' });

  await assert.rejects(
    engine.confirmDelivery(okd, {
      supplierId: 'SUP-01',
      toWarehouseId: whId,
      siteId,
      hasDamage: false,
      autoCreateClaims: false,
      clockOfflineAt: '2026-10-15T08:00:00.000Z',
      clockServerAt: '2026-10-15T08:00:00.000Z',
      items: [{ materialId: TEST_MATERIAL.id, qtyExpected: 5, qtyReceived: 5, unitPriceEur: 10 }],
    }),
    /Периодът е приключен/
  );
  await assert.rejects(
    engine.createInvoiceWith3WayMatch(okd, {
      number: 'Ф-П1-0701',
      supplierId: 'SUP-01',
      invoiceQty: 1,
      totalAmountEur: 100,
      priceMode: 'excl_vat',
      vatRegime: '20_standard',
      issuedAt: '2026-10-20',
      siteAllocations: [{ siteId, pct: 100 }],
    }),
    /Периодът е приключен/
  );

  // Наличност в текущия (отворен) период
  await engine.confirmDelivery(okd, {
    supplierId: 'SUP-01',
    toWarehouseId: whId,
    siteId,
    hasDamage: false,
    autoCreateClaims: false,
    items: [{ materialId: TEST_MATERIAL.id, qtyExpected: 5, qtyReceived: 5, unitPriceEur: 10 }],
  });
  await assert.rejects(
    engine.issueMaterial(okd, {
      siteId,
      warehouseId: whId,
      brigadeId: 'BRG-01',
      materialId: TEST_MATERIAL.id,
      quantity: 1,
      clientCapturedAt: '2026-10-20T09:00:00.000Z',
    }),
    /Периодът е приключен/
  );
  await assert.rejects(
    engine.createAct19(closedCtx, {
      subcontractorId: 'SUB-01',
      contractId: 'CON-SUB-01',
      siteId: 'SITE-AV01',
      period: 'Октомври 2026',
      grossAmountEur: 1000,
      materialsDeductedEur: 0,
      advanceRecoveryEur: 0,
      stageCompletedNonBlocking: true,
      zudReady: true,
    }),
    /Периодът е приключен/
  );
  const snap = await repo.getSnapshot();
  assert.equal(snap.invoices.some((i) => i.number === 'Ф-П1-0701'), false);
});

test('Пакет 1 · Тест 8: Пълен жизнен цикъл на позиция (100 бр. × 10 €) и справка по първични документи до цент', async () => {
  const env = await setup();
  const { engine, okd, repo, siteId, whId } = env;
  const { order, deliv } = await orderAndDeliver(env, { orderQty: 100, receivedQty: 60, unitPriceEur: 10 });
  const inv = await engine.createInvoiceWith3WayMatch(okd, {
    number: 'Ф-П1-0801',
    supplierId: 'SUP-01',
    orderId: order.id,
    deliveryId: deliv.delivery.id,
    invoiceQty: 60,
    totalAmountEur: 600,
    priceMode: 'excl_vat',
    vatRegime: '20_standard',
    issuedAt: '2026-11-20',
    siteAllocations: [{ siteId, pct: 100 }],
  });
  assert.equal(inv.grossAmount, 720);
  await engine.approveInvoice(okd, { invoiceId: inv.id, approvalStatus: 'approved' });
  await engine.issueMaterial(okd, {
    siteId,
    warehouseId: whId,
    brigadeId: 'BRG-01',
    materialId: TEST_MATERIAL.id,
    quantity: 40,
  });
  await engine.reconcileBankPayments(okd, { invoiceId: inv.id, bankRef: 'BNK-P1-801', paidAmountEur: 300 });

  const a = computeSiteAnalytics(await repo.getSnapshot(), siteId);
  assert.equal(a.orderedEur, 1000, 'Договорени');
  assert.equal(a.remainingToDeliverEur, 400, 'Оставащи за доставка');
  assert.equal(a.receivedEur, 600, 'Прието');
  assert.equal(a.stockQty, 20, 'На склад (бр.)');
  assert.equal(a.stockValueEur, 200, 'На склад (EUR)');
  assert.equal(a.investedEur, 400, 'Вложено');
  assert.equal(a.invoicedEur, 600, 'Фактурирано без ДДС');
  assert.equal(a.invoicedGrossEur, 720, 'Фактурирано с ДДС');
  assert.equal(a.paidEur, 300, 'Платено');
  assert.equal(a.remainingToPayEur, 420, 'Оставащо за плащане');
  assert.equal(a.openingBalanceEur, 0);
  assert.equal(a.spentEur, 400);

  for (const metric of ['received', 'invested', 'invoiced', 'paid'] as const) {
    const docsSum = Math.round(
      a.sourceDocs.filter((d) => d.metric === metric).reduce((s, d) => s + d.amountEur, 0) * 100
    ) / 100;
    const shown: number = { received: a.receivedEur, invested: a.investedEur, invoiced: a.invoicedEur, paid: a.paidEur }[metric];
    assert.equal(docsSum, shown, `Сборът на първичните документи (${metric}) трябва да съвпада до цент`);
  }

  // Филтър „към дата“ преди всички операции -> нули
  const past = computeSiteAnalytics(await repo.getSnapshot(), siteId, { asOfDate: '2020-01-01' });
  assert.equal(past.receivedEur, 0);
  assert.equal(past.investedEur, 0);
  assert.equal(past.paidEur, 0);
});
