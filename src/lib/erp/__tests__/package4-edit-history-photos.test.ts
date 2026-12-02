import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ErpEngine, filterEntityAuditLogs } from '../engine';
import { InMemoryErpRepository } from '../repository';
import { canPerformAction } from '../rbac';
import { type ActorContext, PermissionError, ValidationError } from '../types';

function makeActor(role: ActorContext['simulatedRole']): ActorContext {
  return {
    actorId: `USR-TEST-${role.toUpperCase()}`,
    actorName: `Тестов Потребител (${role})`,
    actorEmail: `${role}@arteks.bg`,
    realRole: role,
    simulatedRole: role,
    systemMode: 'demo',
  };
}

describe('ПАКЕТ 4: Пълна редакция в работен екран, таб История и Снимки', () => {
  it('Тест 1: Пълна редакция на заявка (updateRequestFull) и поръчка (updateOrderFull) с добавяне/промяна на редове, преизчисляване на тотали и запис в erp_audit', async () => {
    const repo = new InMemoryErpRepository();
    const eng = new ErpEngine(repo);
    const buyerCtx = makeActor('buyer');

    const snap0 = await repo.getSnapshot();
    const targetReq = snap0.requests.find((r) => !r.archived)!;
    const matA = snap0.materials[0];
    const matB = snap0.materials[1];

    const updatedReq = await eng.updateRequestFull(buyerCtx, {
      requestId: targetReq.id,
      siteId: targetReq.siteId,
      brigadeId: targetReq.brigadeId,
      neededDate: '2026-12-15',
      comment: 'Обновена многоредова заявка от работен екран',
      items: [
        {
          materialId: matA.id,
          qtyRequested: 12,
          unitPriceEur: 10,
          note: 'Позиция 1',
        },
        {
          materialId: matB.id,
          qtyRequested: 5,
          unitPriceEur: 20,
          note: 'Нова позиция 2',
        },
      ],
    });

    assert.equal(updatedReq.items?.length, 2);
    assert.equal(updatedReq.quantity, 12);
    assert.equal(updatedReq.totalEstimatedEur, 12 * 10 + 5 * 20);
    assert.equal(updatedReq.comment, 'Обновена многоредова заявка от работен екран');

    // Find an editable order (draft or sent) and perform full multi-line edit
    const editableOrd = snap0.orders.find(
      (o) => !o.archived && o.status !== 'delivered' && o.status !== 'matched'
    )!;
    assert.ok(editableOrd);

    const editedOrd = await eng.updateOrderFull(buyerCtx, {
      orderId: editableOrd.id,
      supplierId: snap0.suppliers[1].id,
      siteId: targetReq.siteId,
      note: 'Редактирана поръчка с 2 артикула',
      items: [
        { materialId: matA.id, quantity: 20, unitPriceEur: 14 },
        { materialId: matB.id, quantity: 8, unitPriceEur: 25 },
      ],
    });

    assert.equal(editedOrd.items.length, 2);
    assert.equal(editedOrd.totalAmountEur, 20 * 14 + 8 * 25);
    assert.equal(editedOrd.supplierId, snap0.suppliers[1].id);

    const snapAfter = await repo.getSnapshot();
    const reqLogs = filterEntityAuditLogs(snapAfter.auditLogs, targetReq.id, targetReq.code);
    const ordLogs = filterEntityAuditLogs(snapAfter.auditLogs, editedOrd.id, editedOrd.code);
    assert.equal(reqLogs.some((l) => l.action === 'UPDATE_REQUEST_FULL'), true);
    assert.equal(ordLogs.some((l) => l.action === 'UPDATE_ORDER_FULL'), true);
  });

  it('Тест 2: Финансова защита при редакция на фактура (updateInvoiceFull / updateDocumentRecord) — чернова/неодобрена позволява редакция, одобрена/платена блокира суми с ValidationError', async () => {
    const repo = new InMemoryErpRepository();
    const eng = new ErpEngine(repo);
    const opCtx = makeActor('operator');
    const okdCtx = makeActor('okd');

    const snap0 = await repo.getSnapshot();
    const matA = snap0.materials[0];
    const matB = snap0.materials[1];

    // Find an unapproved/unpaid invoice in seed
    const editableInv = snap0.invoices.find(
      (i) =>
        !i.archived &&
        i.approvalStatus !== 'approved' &&
        i.approvalStatus !== 'urgent_approved' &&
        i.paymentStatus !== 'paid_bank' &&
        i.paymentStatus !== 'partially_paid'
    )!;
    assert.ok(editableInv);

    // Unapproved invoice allows changing lines and totals via updateInvoiceFull
    const updatedInv = await eng.updateInvoiceFull(opCtx, {
      invoiceId: editableInv.id,
      number: 'Ф-2026-9901-КОР',
      vatRegime: '20_standard',
      notes: 'Добавен втори ред преди одобрение',
      lineItems: [
        {
          materialId: matA.id,
          materialName: matA.name,
          unit: matA.unit,
          orderedQty: 10,
          receivedQty: 10,
          invoicedQty: 10,
          unitPriceEur: 40,
          totalEur: 400,
        },
        {
          materialId: matB.id,
          materialName: matB.name,
          unit: matB.unit,
          orderedQty: 2,
          receivedQty: 2,
          invoicedQty: 2,
          unitPriceEur: 50,
          totalEur: 100,
        },
      ],
    });

    assert.equal(updatedInv.netAmount, 500);
    assert.equal(updatedInv.vatAmount, 100);
    assert.equal(updatedInv.grossAmount, 600);
    assert.equal(updatedInv.lineItems?.length, 2);

    // Find a paid or approved invoice and verify financial lock
    const paidInv = snap0.invoices.find(
      (i) => i.paymentStatus === 'paid_bank' || i.approvalStatus === 'approved'
    )!;
    assert.ok(paidInv);

    await assert.rejects(
      async () => {
        await eng.updateDocumentRecord(okdCtx, {
          collection: 'erp_invoices',
          id: paidInv.id,
          label: paidInv.number,
          patch: {
            totalAmountEur: paidInv.totalAmountEur + 500,
          },
        });
      },
      (err: unknown) => err instanceof ValidationError
    );

    await assert.rejects(
      async () => {
        await eng.updateInvoiceFull(okdCtx, {
          invoiceId: paidInv.id,
          lineItems: [
            {
              materialId: matA.id,
              materialName: matA.name,
              unit: matA.unit,
              orderedQty: 99,
              receivedQty: 99,
              invoicedQty: 99,
              unitPriceEur: 100,
              totalEur: 9900,
            },
          ],
        });
      },
      (err: unknown) => err instanceof ValidationError
    );
  });

  it('Тест 3: Пълна редакция на обект, склад, ДМА и бригада с photoUrl и проверка на ролите (operator и buyer)', async () => {
    const repo = new InMemoryErpRepository();
    const eng = new ErpEngine(repo);
    const opCtx = makeActor('operator');
    const buyerCtx = makeActor('buyer');

    // Verify RBAC permissions for operator and buyer
    assert.equal(canPerformAction(opCtx, 'edit_site'), true);
    assert.equal(canPerformAction(buyerCtx, 'edit_supplier'), true);
    assert.equal(canPerformAction(buyerCtx, 'edit_material_price'), true);
    assert.equal(canPerformAction(buyerCtx, 'create_offer'), true);

    const snap0 = await repo.getSnapshot();
    const site = snap0.sites[0];
    const wh = snap0.warehouses[0];
    const dma = snap0.dmaAssets[0];
    const brg = snap0.brigades[0];
    const offer = snap0.offers[0];

    // Operator can edit site passport and photoUrl
    await eng.updateSiteConfig(opCtx, {
      siteId: site.id,
      name: 'АВИГЕЯ · Етап 2',
      address: 'бул. Копенхаген 24',
      budgetEur: site.budgetEur + 50000,
      photoUrl: 'https://storage.googleapis.com/demo/sites/site1.jpg',
      photoStoragePath: 'erp_evidence/demo/sites/site1.jpg',
    });

    // Operator cannot change limitMode (only okd can)
    await assert.rejects(
      async () => {
        await eng.updateSiteConfig(opCtx, {
          siteId: site.id,
          limitMode: site.limitMode === 'hard' ? 'soft' : 'hard',
        });
      },
      (err: unknown) => err instanceof PermissionError || err instanceof ValidationError
    );

    // Warehouse update with photoUrl
    const updatedWh = await eng.updateWarehouse(opCtx, {
      warehouseId: wh.id,
      name: 'Централен склад · Обновен',
      managerName: 'Инж. Ст. Колев',
      photoUrl: 'https://storage.googleapis.com/demo/warehouses/wh1.jpg',
    });
    assert.equal(updatedWh.name, 'Централен склад · Обновен');
    assert.equal(updatedWh.photoUrl, 'https://storage.googleapis.com/demo/warehouses/wh1.jpg');

    // Buyer can edit DMA asset with photoUrl
    const updatedDma = await eng.updateDmaAsset(buyerCtx, {
      dmaId: dma.id,
      name: 'Кулокран Liebherr · Ревизиран',
      dailyInternalRateEur: 95,
      photoUrl: 'https://storage.googleapis.com/demo/dma/dma1.jpg',
    });
    assert.equal(updatedDma.name, 'Кулокран Liebherr · Ревизиран');
    assert.equal(updatedDma.dailyInternalRateEur, 95);
    assert.equal(updatedDma.photoUrl, 'https://storage.googleapis.com/demo/dma/dma1.jpg');

    // Operator can edit brigade with photoUrl
    const updatedBrg = await eng.updateBrigade(opCtx, {
      brigadeId: brg.id,
      leaderName: 'Майстор Георги Илиев',
      hourlyRateEur: 22,
      photoUrl: 'https://storage.googleapis.com/demo/brigades/brg1.jpg',
    });
    assert.equal(updatedBrg.leaderName, 'Майстор Георги Илиев');
    assert.equal(updatedBrg.hourlyRateEur, 22);
    assert.equal(updatedBrg.photoUrl, 'https://storage.googleapis.com/demo/brigades/brg1.jpg');

    // Buyer can edit offer and material photoUrl
    const updatedOffer = await eng.updateOffer(buyerCtx, {
      offerId: offer.id,
      unitPriceEur: offer.unitPriceEur + 3,
      notes: 'Актуализирана оферта от Баер',
    });
    assert.equal(updatedOffer.unitPriceEur, offer.unitPriceEur + 3);

    await eng.updateMaterialDetails(buyerCtx, {
      materialId: snap0.materials[0].id,
      unitPriceEur: snap0.materials[0].unitPriceEur + 1.5,
      photoUrl: 'https://storage.googleapis.com/demo/materials/mat1.jpg',
    });

    const snapAfter = await repo.getSnapshot();
    const updatedMat = snapAfter.materials.find((m) => m.id === snap0.materials[0].id)!;
    assert.equal(updatedMat.photoUrl, 'https://storage.googleapis.com/demo/materials/mat1.jpg');
  });

  it('Тест 4: Филтриране на erp_audit история по entityId за артикул, обект, ДМА и документ връща точните хронологични записи', async () => {
    const repo = new InMemoryErpRepository();
    const eng = new ErpEngine(repo);
    const okdCtx = makeActor('okd');

    const snap0 = await repo.getSnapshot();
    const mat = snap0.materials[0];
    const site = snap0.sites[0];
    const dma = snap0.dmaAssets[0];
    const req = snap0.requests[0];

    await eng.updateMaterialDetails(okdCtx, {
      materialId: mat.id,
      name: `${mat.name} (Обновен)`,
      photoUrl: 'https://storage.googleapis.com/demo/materials/mat-h.jpg',
    });

    await eng.updateSiteConfig(okdCtx, {
      siteId: site.id,
      notes: 'Одитна проверка на обект',
    });

    await eng.updateDmaAsset(okdCtx, {
      dmaId: dma.id,
      responsiblePerson: 'Инж. В. Тодоров',
    });

    await eng.updateRequestFull(okdCtx, {
      requestId: req.id,
      comment: 'Одитна проверка на заявка',
      items: [{ materialId: mat.id, qtyRequested: 9 }],
    });

    const snapAfter = await repo.getSnapshot();

    const matHistory = filterEntityAuditLogs(snapAfter.auditLogs, mat.id, mat.code);
    const siteHistory = filterEntityAuditLogs(snapAfter.auditLogs, site.id, site.code);
    const dmaHistory = filterEntityAuditLogs(snapAfter.auditLogs, dma.id, dma.inventoryNo);
    const reqHistory = filterEntityAuditLogs(snapAfter.auditLogs, req.id, req.code);

    assert.ok(matHistory.length > 0);
    assert.equal(matHistory[0].entityId, mat.id);

    assert.ok(siteHistory.length > 0);
    assert.equal(siteHistory[0].entityId, site.id);

    assert.ok(dmaHistory.length > 0);
    assert.equal(dmaHistory[0].entityId, dma.id);

    assert.ok(reqHistory.length > 0);
    assert.equal(reqHistory[0].entityId, req.id);
  });
});
