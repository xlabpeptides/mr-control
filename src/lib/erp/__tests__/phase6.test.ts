import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ErpEngine } from '../engine';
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

test('Phase 6 Test 1: Multi-Line Rework / Unforeseen SMR auto-sums items, stores level & Firebase Storage photo URLs', async () => {
  const seed = buildDemoSeedState(1);
  const repo = new InMemoryErpRepository(seed);
  const engine = new ErpEngine(repo);
  const ctx = makeOkdCtx();

  const snap0 = await repo.getSnapshot();
  const sub = snap0.subcontractors[0];
  const brig = snap0.brigades[0];

  const claim = await engine.createReworkOrClaim(ctx, {
    kind: 'brigade_damage',
    siteId: 'SITE-AV01',
    levelLabel: 'Кота +6.00 (Етаж 2)',
    subcontractorId: sub?.id,
    brigadeId: brig?.id,
    amountEur: 1, // should be overridden by items sum: (25 * 28) + (10 * 45) = 1150
    reason: 'Преправка на гипсова мазилка и шпакловка по коридор',
    items: [
      {
        lineId: 'RWL-1',
        materialId: 'SMR-1',
        code: 'ЩТ-СМР',
        materialName: 'Преправка мазилка MP75',
        unit: 'м²',
        qtyClaimed: 25,
        unitPriceEur: 28,
        lineTotalEur: 700,
        lineStatus: 'claim_flagged',
      },
      {
        lineId: 'RWL-2',
        materialId: 'SMR-2',
        code: 'ЩТ-СМР',
        materialName: 'Шпакловка и пребоядисване',
        unit: 'м²',
        qtyClaimed: 10,
        unitPriceEur: 45,
        lineTotalEur: 450,
        lineStatus: 'claim_flagged',
      },
    ],
    photoNames: ['defekt_et2.jpg'],
    photoUrls: ['https://firebasestorage.googleapis.com/v0/b/mr-control/o/defekt_et2.jpg'],
    photoStoragePaths: ['users/USR-OKD/erp-evidence/claims/defekt_et2.jpg'],
    holdPayment: true,
  });

  assert.ok(claim.code.startsWith('ЩТ-'));
  assert.equal(claim.amountEur, 1150, 'Amount must be automatically calculated from line items');
  assert.equal(claim.items?.length, 2);
  assert.equal(claim.levelLabel, 'Кота +6.00 (Етаж 2)');
  assert.equal(claim.createdBy, ctx.actorName);
  assert.equal(claim.photoUrls?.[0], 'https://firebasestorage.googleapis.com/v0/b/mr-control/o/defekt_et2.jpg');
  assert.equal(claim.holdPayment, true);

  console.log('✓ Phase 6 Test 1: Multi-line Rework/Unforeseen SMR & Storage photo URLs verified');
});

test('Phase 6 Test 2: VIP Change with Multi-Material KSS Blocking, Replacement Cost Delta & Annex Storage URL', async () => {
  const seed = buildDemoSeedState(1);
  const repo = new InMemoryErpRepository(seed);
  const engine = new ErpEngine(repo);
  const ctx = makeOkdCtx();

  const snap0 = await repo.getSnapshot();
  const kssTarget = snap0.kssLimits.find((k) => k.siteId === 'SITE-AV01' && !k.archived && k.limitQty >= 20);
  assert.ok(kssTarget, 'SITE-AV01 must have a KSS limit row to test VIP KSS reduction');
  const matTarget = snap0.materials.find((m) => m.id === kssTarget.materialId);
  assert.ok(matTarget);

  const beforeLimit = kssTarget.limitQty;
  const reduceQty = 5;
  const blockedTotal = Number((reduceQty * matTarget.unitPriceEur).toFixed(2));
  const replaceTotal = 3800;
  const expectedDelta = Number((replaceTotal - blockedTotal).toFixed(2));

  const vip = await engine.createVipChange(ctx, {
    siteId: 'SITE-AV01',
    propertyUnit: 'Ап. 42',
    levelLabel: 'Етаж 9 (Кота +27.00)',
    clientName: 'Д-р Георгиев',
    owner: 'Арх. Иванова',
    requestedChange: 'Смяна със специален гранитогрес и вградено осветление',
    costDeltaEur: 0,
    blockedMaterials: [
      {
        materialId: matTarget.id,
        materialCode: matTarget.code,
        materialName: matTarget.name,
        unit: matTarget.unit,
        kssReduceQty: reduceQty,
        unitPriceEur: matTarget.unitPriceEur,
      },
    ],
    replacementItems: [
      {
        description: 'Италиански гранитогрес 120x60',
        qty: 40,
        unit: 'м²',
        unitPriceEur: 95,
        totalEur: 3800,
      },
    ],
    annexFileName: 'VIP_Anex_Ap42.pdf',
    annexUrl: 'https://firebasestorage.googleapis.com/v0/b/mr-control/o/VIP_Anex_Ap42.pdf',
    annexStoragePath: 'users/USR-OKD/erp-evidence/vip/VIP_Anex_Ap42.pdf',
  });

  assert.ok(vip.code.startsWith('VIP-'));
  assert.equal(vip.standardMaterialBlockedId, matTarget.id);
  assert.equal(vip.costDeltaEur, expectedDelta, 'Cost delta should equal replacement minus blocked standard materials');
  assert.equal(vip.annexUrl, 'https://firebasestorage.googleapis.com/v0/b/mr-control/o/VIP_Anex_Ap42.pdf');

  await engine.approveVipChange(ctx, { vipId: vip.id, status: 'approved' });
  const snap1 = await repo.getSnapshot();
  const afterKss = snap1.kssLimits.find((k) => k.id === kssTarget.id);
  assert.ok(afterKss);
  assert.equal(
    Number((beforeLimit - afterKss.limitQty).toFixed(2)),
    reduceQty,
    'Approving VIP change must reduce KSS limit for blocked standard material'
  );

  console.log('✓ Phase 6 Test 2: VIP Multi-Material KSS Blocking, Replacement Delta & Annex URL verified');
});

test('Phase 6 Test 3: Persistent Storage URLs on Offers, Contracts, Annexes & Drawing Revisions', async () => {
  const seed = buildDemoSeedState(1);
  const repo = new InMemoryErpRepository(seed);
  const engine = new ErpEngine(repo);
  const ctx = makeOkdCtx();

  const snap0 = await repo.getSnapshot();
  const sup = snap0.suppliers[0];
  const mat = snap0.materials[0];

  // 1) Offer persists attachmentUrl & attachmentStoragePath
  const offer = await engine.createOffer(ctx, {
    supplierId: sup.id,
    siteId: 'SITE-AV01',
    materialId: mat.id,
    unitPriceEur: 850,
    validUntil: '2027-06-30',
    isFramework: true,
    isClosedOffer: false,
    attachmentName: 'Oferta_Signed.pdf',
    attachmentUrl: 'https://firebasestorage.googleapis.com/v0/b/mr-control/o/Oferta_Signed.pdf',
    attachmentStoragePath: 'users/USR-OKD/erp-evidence/offers/Oferta_Signed.pdf',
  });
  assert.equal(offer.attachmentUrl, 'https://firebasestorage.googleapis.com/v0/b/mr-control/o/Oferta_Signed.pdf');

  // 2) Converting offer -> framework contract carries signedScanUrl & storagePath
  const contract = await engine.convertOfferToFrameworkContract(ctx, { offerId: offer.id });
  assert.equal(contract.signedScanUrl, offer.attachmentUrl);
  assert.equal(contract.signedScanStoragePath, offer.attachmentStoragePath);

  // 3) Attaching an annex scan stores its permanent downloadUrl
  const updated = await engine.attachContractScan(ctx, {
    contractId: contract.id,
    fileName: 'Anex_2026_Q4.pdf',
    kind: 'annex',
    url: 'https://firebasestorage.googleapis.com/v0/b/mr-control/o/Anex_2026_Q4.pdf',
    storagePath: 'users/USR-OKD/erp-evidence/contracts/Anex_2026_Q4.pdf',
  });
  const annex = updated.attachments?.find((a) => a.name === 'Anex_2026_Q4.pdf');
  assert.equal(annex?.url, 'https://firebasestorage.googleapis.com/v0/b/mr-control/o/Anex_2026_Q4.pdf');

  // 4) Drawing revision stores fileUrl + levelLabel + changeReason and supersedes older revision
  const drw1 = await engine.addDrawingRevision(ctx, {
    siteId: 'SITE-AV01',
    code: 'K-12-PL',
    discipline: 'Конструкции',
    levelLabel: 'Кота +12.60',
    revision: 'Rev. 01',
    title: 'Кофражен план плоча +12.60',
    fileName: 'K12_Rev01.pdf',
    fileUrl: 'https://firebasestorage.googleapis.com/v0/b/mr-control/o/K12_Rev01.pdf',
  });
  const drw2 = await engine.addDrawingRevision(ctx, {
    siteId: 'SITE-AV01',
    code: 'K-12-PL',
    discipline: 'Конструкции',
    levelLabel: 'Кота +12.60',
    revision: 'Rev. 02',
    title: 'Кофражен план плоча +12.60 (коригирана арматура)',
    changeReason: 'Допълнителна горна армировка при конзола',
    fileName: 'K12_Rev02.pdf',
    fileUrl: 'https://firebasestorage.googleapis.com/v0/b/mr-control/o/K12_Rev02.pdf',
    fileStoragePath: 'users/USR-OKD/erp-evidence/drawings/K12_Rev02.pdf',
  });
  const snap1 = await repo.getSnapshot();
  assert.equal(snap1.drawings.find((d) => d.id === drw1.id)?.isCurrent, false, 'Old revision must be deactivated');
  assert.equal(snap1.drawings.find((d) => d.id === drw2.id)?.isCurrent, true);
  assert.equal(drw2.fileUrl, 'https://firebasestorage.googleapis.com/v0/b/mr-control/o/K12_Rev02.pdf');

  console.log('✓ Phase 6 Test 3: Persistent Storage URLs for Offers, Contracts, Annexes & Drawings verified');
});

test('Phase 6 Test 4: CSS Tab/Checkbox/Footer Fixes, Full Modal Elimination & UI Hygiene', () => {
  const root = path.resolve(process.cwd(), 'src/components/erp');
  const css = fs.readFileSync(path.join(root, 'erp.css'), 'utf8');
  const offerWs = fs.readFileSync(path.join(root, 'ErpOfferContractWorkspace.tsx'), 'utf8');
  const projects = fs.readFileSync(path.join(root, 'ErpGpsAndProjectsModules.tsx'), 'utf8');
  const core = fs.readFileSync(path.join(root, 'ErpCoreOperationsViews.tsx'), 'utf8');
  const shell = fs.readFileSync(path.join(root, 'ErpShellChrome.tsx'), 'utf8');
  const storageSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/lib/erp/storage.ts'), 'utf8');

  // 1) CSS tab scrollbar fix, checkbox protection & horizontal form action bar
  assert.ok(css.includes('scrollbar-width: none'), '.erp-drawer-tabs must hide scrollbar so tabs are never covered');
  assert.ok(css.includes('.erp-doc-checkbox-row'), 'erp.css must define .erp-doc-checkbox-row');
  assert.ok(css.includes('.erp-form-actions'), 'erp.css must define horizontal .erp-form-actions');
  assert.ok(css.includes('input:not([type="checkbox"])'), '.erp-doc-field must not stretch checkboxes to 100% width');

  // 2) Storage supports contracts & offers under users/{uid}/erp-evidence/
  assert.ok(storageSrc.includes("'contracts'") && storageSrc.includes("'offers'"));
  assert.ok(storageSrc.includes('users/${opts.uid}/erp-evidence/${opts.folder}'));

  // 3) Old modals & hardcoded photo strings completely removed
  assert.ok(!projects.includes('Регистриране на Преправка или Непредвидени СМР'), 'Old Rework modal must be removed');
  assert.ok(!projects.includes('Нова клиентска VIP промяна & Блокиране на стандартен материал'), 'Old VIP modal must be removed');
  assert.ok(!projects.includes('rework_evidence_01.jpg'), 'Hardcoded rework_evidence_01.jpg must be removed');
  assert.ok(!projects.includes('hourmeter_vib_04.jpg'), 'Hardcoded hourmeter_vib_04.jpg must be removed');
  assert.ok(!core.includes('Нова ревизия на проектен чертеж</h3>'), 'Old Drawing modal must be removed');
  assert.ok(!offerWs.includes('Split-Screen'), 'English Split-Screen wording must not appear in ErpOfferContractWorkspace UI');

  // 4) Site card uses concise unnumbered top tabs
  assert.ok(!shell.includes('1. Паспорт, Геозона и Режим'), 'Site card must use concise unnumbered tabs');
  assert.ok(shell.includes('Паспорт и Режим') && shell.includes('КСС и Себестойност'));

  console.log('✓ Phase 6 Test 4: CSS Tab/Checkbox/Footer Fixes, Modal Elimination & UI Hygiene verified');
});
