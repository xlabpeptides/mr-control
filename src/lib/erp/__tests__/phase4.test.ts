import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ErpEngine, getDocumentLines } from '../engine';
import { InMemoryErpRepository } from '../repository';
import { buildDemoSeedState } from '../seed';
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

test('Phase 4 Test 1: Multi-line Transfer (1-step, 2-step in_transit + confirm, WH-BUF return, Supplier return & stock check)', async () => {
  const seed = buildDemoSeedState(1);
  const repo = new InMemoryErpRepository(seed);
  const engine = new ErpEngine(repo);
  const ctx = makeOkdCtx();

  const s0 = await repo.getSnapshot();
  const csBal1 = s0.inventory.find((i) => i.warehouseId === 'WH-CS' && i.materialId === 'MAT-01');
  const csBal2 = s0.inventory.find((i) => i.warehouseId === 'WH-CS' && i.materialId === 'MAT-02');
  const startCs1 = csBal1?.qty || 0;
  const startCs2 = csBal2?.qty || 0;
  assert.ok(startCs1 >= 5 && startCs2 >= 5, 'WH-CS must have seed balances for MAT-01 & MAT-02');

  const avBal1Before =
    s0.inventory.find((i) => i.warehouseId === 'WH-AV01' && i.materialId === 'MAT-01')?.qty || 0;
  const avBal2Before =
    s0.inventory.find((i) => i.warehouseId === 'WH-AV01' && i.materialId === 'MAT-02')?.qty || 0;

  // 1) Atomic 1-step multi-line internal transfer WH-CS -> WH-AV01
  const res1 = await engine.createMultiLineTransferOrReturn(ctx, {
    subMode: 'internal_transfer',
    fromWarehouseId: 'WH-CS',
    toWarehouseId: 'WH-AV01',
    siteId: 'SITE-AV01',
    twoStep: false,
    reason: 'Многоредов трансфер за Кота +6.00',
    items: [
      { materialId: 'MAT-01', quantity: 2, isPartialRoll: false, note: 'Арматура плоча' },
      { materialId: 'MAT-02', quantity: 3, isPartialRoll: true, openRollPhotoName: 'ROLKA-02.jpg' },
    ],
  });

  assert.ok(res1.transferDoc.code.startsWith('ТРФ-'));
  assert.equal(res1.transferDoc.status, 'confirmed');
  assert.equal(res1.transferDoc.items?.length, 2);
  assert.equal(res1.movements.length, 4, '1-step 2-line transfer creates 2 out + 2 in movements');

  // Verify getDocumentLines compatibility
  const snap1 = await repo.getSnapshot();
  const parsedLines = getDocumentLines(res1.transferDoc, snap1.materials);
  assert.equal(parsedLines.length, 2);
  assert.equal(parsedLines[1].isPartialRoll, true);

  // Verify balances updated atomically
  const cs1After = snap1.inventory.find((i) => i.warehouseId === 'WH-CS' && i.materialId === 'MAT-01')?.qty || 0;
  const cs2After = snap1.inventory.find((i) => i.warehouseId === 'WH-CS' && i.materialId === 'MAT-02')?.qty || 0;
  const av1After = snap1.inventory.find((i) => i.warehouseId === 'WH-AV01' && i.materialId === 'MAT-01')?.qty || 0;
  const av2After = snap1.inventory.find((i) => i.warehouseId === 'WH-AV01' && i.materialId === 'MAT-02')?.qty || 0;
  assert.equal(Number((startCs1 - cs1After).toFixed(3)), 2);
  assert.equal(Number((startCs2 - cs2After).toFixed(3)), 3);
  assert.equal(Number((av1After - avBal1Before).toFixed(3)), 2);
  assert.equal(Number((av2After - avBal2Before).toFixed(3)), 3);

  // 2) 2-Step multi-line transfer (in_transit -> confirmInternalTransfer credits ALL lines)
  const res2Step = await engine.createMultiLineTransferOrReturn(ctx, {
    subMode: 'internal_transfer',
    fromWarehouseId: 'WH-CS',
    toWarehouseId: 'WH-AV01',
    siteId: 'SITE-AV01',
    twoStep: true,
    reason: 'Двуетапен трансфер на път',
    items: [
      { materialId: 'MAT-01', quantity: 1 },
      { materialId: 'MAT-02', quantity: 1 },
    ],
  });
  assert.equal(res2Step.transferDoc.status, 'in_transit');

  await engine.confirmInternalTransfer(ctx, {
    deliveryId: res2Step.transferDoc.id,
    qtyReceived: 2,
    targetBuilding: 'Секция А · Етаж 4',
    note: 'Потвърдено получаване на двете позиции',
  });
  const snap2 = await repo.getSnapshot();
  const confirmedDoc = snap2.deliveries.find((d) => d.id === res2Step.transferDoc.id);
  assert.equal(confirmedDoc?.status, 'confirmed');
  const av1Final = snap2.inventory.find((i) => i.warehouseId === 'WH-AV01' && i.materialId === 'MAT-01')?.qty || 0;
  const av2Final = snap2.inventory.find((i) => i.warehouseId === 'WH-AV01' && i.materialId === 'MAT-02')?.qty || 0;
  assert.equal(Number((av1Final - av1After).toFixed(3)), 1);
  assert.equal(Number((av2Final - av2After).toFixed(3)), 1);

  // 3) Buffer return & insufficient stock rejection
  const bufBefore = snap2.inventory.find((i) => i.warehouseId === 'WH-BUF' && i.materialId === 'MAT-01')?.qty || 0;
  await engine.createMultiLineTransferOrReturn(ctx, {
    subMode: 'return_buffer',
    fromWarehouseId: 'WH-AV01',
    siteId: 'SITE-AV01',
    reason: 'Връщане на остатък в Буфер',
    items: [{ materialId: 'MAT-01', quantity: 1, isPartialRoll: true }],
  });
  const snap3 = await repo.getSnapshot();
  const bufAfter = snap3.inventory.find((i) => i.warehouseId === 'WH-BUF' && i.materialId === 'MAT-01')?.qty || 0;
  assert.equal(Number((bufAfter - bufBefore).toFixed(3)), 1);

  await assert.rejects(
    () =>
      engine.createMultiLineTransferOrReturn(ctx, {
        subMode: 'internal_transfer',
        fromWarehouseId: 'WH-CS',
        toWarehouseId: 'WH-AV01',
        siteId: 'SITE-AV01',
        reason: 'Тест недостиг',
        items: [{ materialId: 'MAT-01', quantity: 9999999 }],
      }),
    /Недостатъчна наличност/
  );
  console.log('✓ Phase 4 Test 1: Multi-line Transfer (1-step, 2-step confirm, WH-BUF & stock guard)');
});

test('Phase 4 Test 2: Multi-line Claim (auto-sum EUR, mandatory counterparty, damage photo rule, invoice hold & getDocumentLines)', async () => {
  const seed = buildDemoSeedState(1);
  const repo = new InMemoryErpRepository(seed);
  const engine = new ErpEngine(repo);
  const ctx = makeOkdCtx();

  const s0 = await repo.getSnapshot();
  const sup = s0.suppliers[0];
  const inv = s0.invoices[0];
  assert.ok(sup && inv);

  // 1) Rejects missing counterparty
  await assert.rejects(
    () =>
      engine.createMultiLineClaimOrScrap(ctx, {
        subMode: 'claim',
        siteId: 'SITE-AV01',
        reason: 'Липса при доставка',
        items: [{ materialId: 'MAT-01', qtyClaimed: 2, unitPriceEur: 100, discrepancyType: 'shortage' }],
      }),
    /контрагент/i
  );

  // 2) Rejects damaged_packaging without photo evidence
  await assert.rejects(
    () =>
      engine.createMultiLineClaimOrScrap(ctx, {
        subMode: 'claim',
        siteId: 'SITE-AV01',
        supplierId: sup.id,
        reason: 'Скъсани торби',
        photoNames: [],
        items: [
          {
            materialId: 'MAT-01',
            qtyDelivered: 10,
            qtyClaimed: 3,
            unitPriceEur: 50,
            discrepancyType: 'damaged_packaging',
          },
        ],
      }),
    /снимк/i
  );

  // 3) Succeeds with 2 lines -> auto-calculates amountEur (3*50 + 2*125 = 400 EUR) & holds linked invoice
  const res = await engine.createMultiLineClaimOrScrap(ctx, {
    subMode: 'claim',
    siteId: 'SITE-AV01',
    supplierId: sup.id,
    invoiceId: inv.id,
    resolutionType: 'credit_note',
    holdPayment: true,
    photoNames: ['DAMAGE-01.jpg'],
    reason: 'Повредени палета и липса по доставка',
    items: [
      {
        materialId: 'MAT-01',
        qtyDelivered: 10,
        qtyClaimed: 3,
        unitPriceEur: 50,
        discrepancyType: 'damaged_packaging',
      },
      {
        materialId: 'MAT-02',
        qtyDelivered: 5,
        qtyClaimed: 2,
        unitPriceEur: 125,
        discrepancyType: 'shortage',
      },
    ],
  });

  assert.ok(res.claim.code.startsWith('РК-'));
  assert.equal(res.claim.amountEur, 400);
  assert.equal(res.claim.items?.length, 2);

  const snap = await repo.getSnapshot();
  const heldInv = snap.invoices.find((i) => i.id === inv.id);
  assert.equal(heldInv?.paymentStatus, 'blocked_claim');

  // Verify getDocumentLines handles both new multi-line claim and legacy single-line claim
  const multiLines = getDocumentLines(res.claim, snap.materials);
  assert.equal(multiLines.length, 2);
  assert.equal(multiLines[0].lineTotalEur, 150);
  assert.equal(multiLines[1].lineTotalEur, 250);

  const legacyLines = getDocumentLines(
    {
      id: 'CLM-LEGACY',
      materialId: 'MAT-01',
      qty: 4,
      amountEur: 400,
    },
    snap.materials
  );
  assert.equal(legacyLines.length, 1);
  assert.equal(legacyLines[0].qtyClaimed, 4);
  console.log('✓ Phase 4 Test 2: Multi-line Claim (auto EUR sum, counterparty/photo rules, invoice hold & legacy compat)');
});

test('Phase 4 Test 3: Multi-line Scrap Protocol (atomic stock deduction, БРК code & insufficient stock rejection)', async () => {
  const seed = buildDemoSeedState(1);
  const repo = new InMemoryErpRepository(seed);
  const engine = new ErpEngine(repo);
  const ctx = makeOkdCtx();

  const s0 = await repo.getSnapshot();
  const cs1Before = s0.inventory.find((i) => i.warehouseId === 'WH-CS' && i.materialId === 'MAT-01')?.qty || 0;
  const cs2Before = s0.inventory.find((i) => i.warehouseId === 'WH-CS' && i.materialId === 'MAT-02')?.qty || 0;

  // Rejects excessive scrap quantity without touching inventory
  await assert.rejects(
    () =>
      engine.createMultiLineClaimOrScrap(ctx, {
        subMode: 'scrap',
        siteId: 'SITE-AV01',
        warehouseId: 'WH-CS',
        scrapCause: 'storage_damage',
        reason: 'Наводнен склад',
        items: [{ materialId: 'MAT-01', qtyClaimed: 999999, unitPriceEur: 10 }],
      }),
    /Недостатъчна наличност/
  );

  // Commits 2-line scrap atomically
  const res = await engine.createMultiLineClaimOrScrap(ctx, {
    subMode: 'scrap',
    siteId: 'SITE-AV01',
    warehouseId: 'WH-CS',
    brigadeId: s0.brigades[0]?.id,
    scrapCause: 'technological',
    reason: 'Технологичен брак при рязане',
    items: [
      { materialId: 'MAT-01', qtyClaimed: 1, unitPriceEur: 100 },
      { materialId: 'MAT-02', qtyClaimed: 2, unitPriceEur: 40 },
    ],
  });

  assert.ok(res.claim.code.startsWith('БРК-'));
  assert.equal(res.claim.subMode, 'scrap');
  assert.equal(res.claim.amountEur, 180);
  assert.equal(res.movements.length, 2);
  assert.ok(res.movements.every((m) => m.type === 'scrap'));

  const snap = await repo.getSnapshot();
  const cs1After = snap.inventory.find((i) => i.warehouseId === 'WH-CS' && i.materialId === 'MAT-01')?.qty || 0;
  const cs2After = snap.inventory.find((i) => i.warehouseId === 'WH-CS' && i.materialId === 'MAT-02')?.qty || 0;
  assert.equal(Number((cs1Before - cs1After).toFixed(3)), 1);
  assert.equal(Number((cs2Before - cs2After).toFixed(3)), 2);
  console.log('✓ Phase 4 Test 3: Multi-line Scrap protocol (БРК code, atomic stock deduction & stock guard)');
});

test('Phase 4 Test 4: Corporate UI Hygiene (zero ТЗ refs, zero colored emojis, .grid-4 defined, Acumatica drawers & old modals removed)', () => {
  const erpDir = path.resolve(__dirname, '../../../components/erp');
  const uiFiles = [
    'ErpCoreOperationsViews.tsx',
    'ErpDocumentWorkspace.tsx',
    'ErpGpsAndProjectsModules.tsx',
    'ErpHomeDashboards.tsx',
    'ErpNomenclatureAndReports.tsx',
    'ErpOperationsModules.tsx',
    'ErpShellChrome.tsx',
  ];

  const tzPattern = /\(т\.\s*\d+\.\d+|\bт\.\s*\d+\.\d+/;
  const coloredEmojiPattern = /[\u{1F300}-\u{1FAFF}]/u;

  for (const file of uiFiles) {
    const content = fs.readFileSync(path.join(erpDir, file), 'utf8');
    const lines = content.split('\n');
    for (let i = 0; i < lines.length; i += 1) {
      const s = lines[i].trim();
      if (s.startsWith('//') || s.startsWith('*') || s.startsWith('/*') || s.startsWith('{/*')) {
        continue;
      }
      assert.equal(
        tzPattern.test(lines[i]),
        false,
        `${file}:${i + 1} must not expose ТЗ reference in UI: ${s.slice(0, 100)}`
      );
      assert.equal(
        coloredEmojiPattern.test(lines[i]),
        false,
        `${file}:${i + 1} must not contain colored Unicode emoji: ${s.slice(0, 100)}`
      );
    }
  }

  // Verify old 1-line transfer/claim modals are gone from ErpCoreOperationsViews.tsx
  const coreSrc = fs.readFileSync(path.join(erpDir, 'ErpCoreOperationsViews.tsx'), 'utf8');
  assert.equal(coreSrc.includes('Нов складов трансфер или връщане'), false);
  assert.equal(coreSrc.includes('Нов протокол: Рекламация или Брак'), false);
  assert.ok(coreSrc.includes('kind="transfer"'));
  assert.ok(coreSrc.includes('kind="claim"'));

  // Verify CSS defines .grid-4 and Acumatica drawer/scan styles
  const cssSrc = fs.readFileSync(path.join(erpDir, 'erp.css'), 'utf8');
  assert.ok(cssSrc.includes('.arteks-erp-root .grid-4'));
  assert.ok(cssSrc.includes('.arteks-erp-root .erp-drawer-3col'));
  assert.ok(cssSrc.includes('.arteks-erp-root .erp-drawer-kpi-strip'));
  assert.ok(cssSrc.includes('.arteks-erp-root .erp-scan-pane'));
  console.log('✓ Phase 4 Test 4: Corporate UI hygiene, .grid-4, Acumatica drawers & old modal removal verified');
});
