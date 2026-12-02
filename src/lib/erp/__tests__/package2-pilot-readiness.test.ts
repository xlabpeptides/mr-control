import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { resolveErpSessionBootstrap } from '../authGuard';
import { computeSiteAnalytics, ErpEngine } from '../engine';
import { resolveAuthenticatedRole } from '../rbac';
import { InMemoryErpRepository, type ErpAccessRecord } from '../repository';
import { buildDemoSeedState } from '../seed';
import {
  ValidationError,
  type ActorContext,
  type ErpAct19,
  type ErpClaim,
  type ErpCompanyProfile,
  type ErpInventoryBalance,
  type ErpInvoice,
  type ErpUser,
  type RoleId,
} from '../types';
import {
  computePayablesAging,
  generateSepaPain001Xml,
  validateBulgarianEik,
  validateVatNumber,
} from '../vatAndBank';

function makeActor(role: RoleId, extra?: Partial<ActorContext>): ActorContext {
  return {
    actorId: `USR-P2-${role.toUpperCase()}`,
    actorName: `Пакет 2 ${role}`,
    actorEmail: `${role}@arteks.bg`,
    realRole: role,
    simulatedRole: role,
    systemMode: 'demo',
    ...extra,
  };
}

const pilotUser = (over: Partial<ErpUser>): ErpUser => ({
  id: 'USR-PILOT',
  name: 'Пилотен Баер',
  email: 'Pilot.Buyer@Arteks.bg',
  role: 'buyer',
  department: 'Доставки',
  chipId: 'NFC-1',
  chipFreq: '13.56 MHz',
  deviceType: 'Уеб',
  active: true,
  ...over,
});

test('Пакет 2 · Тест 1: Многопотребителски достъп по роля — активен служител с роля, неактивен/архивиран/непознат = none', async () => {
  assert.equal(resolveAuthenticatedRole('evgeni.gelov@gmail.com'), 'okd');
  assert.equal(resolveAuthenticatedRole('pilot.buyer@arteks.bg'), 'none', 'Без списък с потребители — обратна съвместимост');

  const users = [pilotUser({})];
  assert.equal(resolveAuthenticatedRole('pilot.buyer@arteks.bg', undefined, users), 'buyer');
  assert.equal(resolveAuthenticatedRole('EVGENI.GELOV@gmail.com', undefined, users), 'okd');
  assert.equal(resolveAuthenticatedRole('unknown@arteks.bg', undefined, users), 'none');
  assert.equal(resolveAuthenticatedRole('pilot.buyer@arteks.bg', undefined, [pilotUser({ active: false })]), 'none');
  assert.equal(resolveAuthenticatedRole('pilot.buyer@arteks.bg', undefined, [pilotUser({ archived: true })]), 'none');

  const boot = resolveErpSessionBootstrap('pilot.buyer@arteks.bg', undefined, users);
  assert.equal(boot.allowed, true);
  assert.equal(boot.realRole, 'buyer');
  assert.equal(boot.allowDataSync, true);
  const denied = resolveErpSessionBootstrap('pilot.buyer@arteks.bg', undefined, [pilotUser({ active: false })]);
  assert.equal(denied.allowed, false);
  assert.equal(denied.realRole, 'none');
  assert.equal(denied.initialState.sites.length, 0);

  // createUser / updateUserAccess синхронизират erp_access/{emailLower}
  const repo = new InMemoryErpRepository(buildDemoSeedState(1));
  const engine = new ErpEngine(repo);
  const okd = makeActor('okd');
  const created = await engine.createUser(okd, {
    name: 'Иван Пилотов',
    email: 'Ivan.Pilot@Arteks.bg',
    phone: '+359 888 000 111',
    role: 'storekeeper',
    jobTitle: 'Домакин',
    department: 'Обект',
    assignedSiteIds: ['SITE-AV01'],
    chipId: 'NFC-PILOT-1',
    chipFreq: '13.56 MHz',
    deviceType: 'Таблет',
  });
  let access = await repo.listAll<ErpAccessRecord>('erp_access');
  const rec = access.find((a) => a.email === 'ivan.pilot@arteks.bg');
  assert.ok(rec, 'erp_access запис по email.toLowerCase()');
  assert.equal(rec.active, true);
  assert.equal(rec.role, 'storekeeper');
  assert.deepEqual(rec.assignedSiteIds, ['SITE-AV01']);

  await engine.updateUserAccess(okd, { userId: created.id, active: false });
  access = await repo.listAll<ErpAccessRecord>('erp_access');
  assert.equal(access.find((a) => a.email === 'ivan.pilot@arteks.bg')?.active, false);

  const rules = fs.readFileSync(path.join(process.cwd(), 'firestore.rules'), 'utf8');
  assert.ok(rules.includes('function isAuthorizedMember(uid)'));
  assert.ok(rules.includes('erp_access'));
  assert.ok(rules.includes("erpCollection != 'erp_access'"));
  assert.match(rules, /match \/users\/\{uid\}\/erp_audit\/\{docId\} \{[\s\S]*?allow update, delete: if false;/);
});

test('Пакет 2 · Тест 2: Складова резервация от ЦС — резервиране, освобождаване, архивиране и трансфер по заявка', async () => {
  const repo = new InMemoryErpRepository(buildDemoSeedState(1));
  const engine = new ErpEngine(repo);
  const okd = makeActor('okd');
  const seed = await repo.getSnapshot();
  const csKey = 'WH-CS__MAT-01';
  await repo.runTransaction(async (tx) => {
    tx.set<ErpInventoryBalance>('erp_inventory', csKey, {
      id: csKey,
      warehouseId: 'WH-CS',
      materialId: 'MAT-01',
      qty: 50,
      reservedQty: 0,
      unit: 'т',
      lastMovementAt: new Date().toISOString(),
    });
  });
  const csBal = async () => (await repo.getSnapshot()).inventory.find((i) => i.id === csKey)!;
  const newRequest = () =>
    engine.createRequest(okd, {
      siteId: 'SITE-AV01',
      brigadeId: seed.brigades[0].id,
      materialId: 'MAT-01',
      quantity: 20,
      neededDate: '2026-12-05',
      comment: 'Арматура за плоча',
    });

  // 1) Резервация и освобождаване
  const req = await newRequest();
  const res = await engine.reserveStockForRequest(makeActor('cs'), { requestId: req.id });
  assert.equal(res.reservedQty, 20);
  let bal = await csBal();
  assert.equal(bal.reservedQty, 20);
  assert.equal(bal.qty - bal.reservedQty, 30, 'Свободният буфер намалява с резервацията');
  await assert.rejects(engine.reserveStockForRequest(okd, { requestId: req.id }), ValidationError);
  const released = await engine.releaseRequestReservation(makeActor('buyer'), req.id, 'Отказ');
  assert.equal(released.reservedQty, 0);
  bal = await csBal();
  assert.equal(bal.reservedQty, 0);

  // 2) Архивиране на заявката освобождава автоматично
  await engine.reserveStockForRequest(okd, { requestId: req.id });
  assert.equal((await csBal()).reservedQty, 20);
  await engine.archiveEntity(okd, { collection: 'erp_requests', id: req.id, label: req.code, archived: true });
  assert.equal((await csBal()).reservedQty, 0);

  // 3) Трансфер по заявка освобождава резервацията точно до 0
  const req2 = await newRequest();
  await engine.reserveStockForRequest(okd, { requestId: req2.id });
  assert.equal((await csBal()).reservedQty, 20);
  await engine.transferMaterial(okd, {
    fromWarehouseId: 'WH-CS',
    toWarehouseId: 'WH-AV01',
    materialId: 'MAT-01',
    quantity: 20,
    reason: 'Изпълнение на заявка',
    requestId: req2.id,
  });
  bal = await csBal();
  assert.equal(bal.reservedQty, 0);
  assert.equal(bal.qty, 30);
  const req2After = (await repo.getSnapshot()).requests.find((r) => r.id === req2.id)!;
  assert.equal(req2After.reservedQty, 0);

  // Ролите без право на резервация се блокират
  await assert.rejects(engine.reserveStockForRequest(makeActor('storekeeper'), { requestId: req2.id }));
});

test('Пакет 2 · Тест 3: ISO 20022 pain.001 XML и възрастов анализ на задълженията (0 / 7 / 14 / 30+ дни)', () => {
  const company: ErpCompanyProfile = {
    legalName: 'АРТЕКС ИНЖЕНЕРИНГ АД',
    eik: '175074752',
    vatRegistered: true,
    vatNumber: 'BG175074752',
    molName: 'Управител',
    registeredAddress: 'София',
    bankName: 'УниКредит Булбанк',
    iban: 'BG18 UNCR 7000 1522 1100 99',
    bic: 'UNCRBGSF',
    baseCurrency: 'EUR',
    email: 'office@arteks.bg',
    phone: '+359 2 000 000',
  };
  const xml = generateSepaPain001Xml({
    company,
    createdAt: '2026-11-25T10:00:00',
    executionDate: '2026-11-26',
    payments: [
      {
        endToEndId: 'Ф-2026-0001',
        creditorName: 'Метал & Инвест <АД> "Ф" \'1\'',
        creditorIban: 'BG18UNCR70001522114488',
        creditorBic: 'UNCRBGSF',
        amountEur: 1000.5,
        remittance: 'Плащане по фактура Ф-2026-0001',
      },
      {
        endToEndId: 'А19-2026-041',
        creditorName: 'Монолит Строй АД',
        creditorIban: 'BG31UNCR70001523991104',
        amountEur: 234.06,
        remittance: 'Плащане по Акт 19 А19-2026-041',
      },
    ],
  });
  assert.ok(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>'));
  assert.ok(xml.includes('<Document xmlns="urn:iso:std:iso:20022:tech:xsd:pain.001.001.03"'));
  assert.ok(xml.includes('<CstmrCdtTrfInitn>'));
  assert.equal((xml.match(/<NbOfTxs>2<\/NbOfTxs>/g) || []).length, 2, 'NbOfTxs в GrpHdr и PmtInf');
  assert.equal((xml.match(/<CtrlSum>1234\.56<\/CtrlSum>/g) || []).length, 2, 'CtrlSum точно до цент');
  assert.equal((xml.match(/<CdtTrfTxInf>/g) || []).length, 2);
  assert.ok(xml.includes('<InstdAmt Ccy="EUR">1000.50</InstdAmt>'));
  assert.ok(xml.includes('<IBAN>BG18UNCR70001522110099</IBAN>'), 'IBAN на наредителя без интервали');
  assert.ok(xml.includes('Метал &amp; Инвест &lt;АД&gt; &quot;Ф&quot; &apos;1&apos;'));
  assert.equal(xml.includes('<АД>'), false);
  assert.throws(
    () =>
      generateSepaPain001Xml({
        company,
        payments: [{ endToEndId: 'X', creditorName: 'Без IBAN', creditorIban: '', amountEur: 10, remittance: 'X' }],
      }),
    /IBAN/
  );
  assert.throws(() => generateSepaPain001Xml({ company: { ...company, iban: '' }, payments: [] }), /IBAN/);

  const inv = (id: string, dueDate: string, gross: number, over: Partial<ErpInvoice> = {}) =>
    ({
      id,
      number: id,
      supplierId: 'SUP-01',
      siteAllocations: [],
      totalAmountEur: gross,
      grossAmount: gross,
      aiExtracted: false,
      aiConfidencePct: 100,
      threeWayMatch: { status: 'matched', orderQty: 0, receiptQty: 0, invoiceQty: 0, orderAmountEur: 0, invoiceAmountEur: 0, varianceEur: 0, notes: '' },
      paymentStatus: 'pending',
      approvalStatus: 'approved',
      issuedAt: '2026-10-01',
      dueDate,
      ...over,
    }) as unknown as ErpInvoice;
  const invoices = [
    inv('INV-OVERDUE', '2026-11-20', 100),
    inv('INV-7', '2026-11-30', 200),
    inv('INV-14', '2026-12-05', 300),
    inv('INV-30', '2026-12-20', 400),
    inv('INV-LATER', '2027-01-30', 500),
    inv('INV-PARTIAL', '2026-11-28', 1200, { paymentStatus: 'partially_paid', paidAmountEur: 900, remainingAmountEur: 300 }),
    inv('INV-PAID', '2026-11-28', 999, { paymentStatus: 'paid_bank' }),
    inv('INV-UNAPPROVED', '2026-11-28', 999, { approvalStatus: 'unapproved' }),
  ];
  const acts = [
    { id: 'A19-X', code: 'А19-X', subcontractorId: 'SUB-01', status: 'approved', netPayableEur: 700, approvedAt: '2026-11-01T10:00:00Z', createdAt: '2026-10-30', period: 'Октомври' },
    { id: 'A19-PAID', code: 'А19-P', subcontractorId: 'SUB-01', status: 'paid', netPayableEur: 900, approvedAt: '2026-11-01', createdAt: '2026-10-30', period: 'Октомври' },
  ] as unknown as ErpAct19[];
  const aging = computePayablesAging({ invoices, act19List: acts, todayIso: '2026-11-25' });
  assert.equal(aging.buckets.overdue.totalEur, 100);
  assert.equal(aging.buckets.due7.totalEur, 200 + 300 + 700, 'до 7 дни: фактура, частичен остатък и Акт 19 (падеж 01.12)');
  assert.equal(aging.buckets.due7.count, 3);
  assert.equal(aging.buckets.due14.totalEur, 300);
  assert.equal(aging.buckets.due30.totalEur, 400);
  assert.equal(aging.buckets.dueLater.totalEur, 500);
  assert.equal(aging.totalEur, 100 + 1200 + 300 + 400 + 500);
  assert.ok(aging.buckets.due7.docs.some((d) => d.kind === 'act19' && d.id === 'A19-X'));
});

test('Пакет 2 · Тест 4: Плащане по Акт 19 — статус paid, затворен период и paidEur в справката', async () => {
  const repo = new InMemoryErpRepository(buildDemoSeedState(1));
  const engine = new ErpEngine(repo);
  const okd = makeActor('okd');
  const act = (await repo.getSnapshot()).act19List.find((a) => a.id === 'A19-01')!;

  await assert.rejects(engine.markAct19Paid(okd, { act19Id: act.id, bankRef: 'BNK-X' }), ValidationError);
  await engine.approveAct19(okd, act.id);
  const before = computeSiteAnalytics(await repo.getSnapshot(), act.siteId);
  await assert.rejects(
    engine.markAct19Paid(okd, { act19Id: act.id, bankRef: 'BNK-OLD', paidAt: '2026-10-15' }),
    /Периодът е приключен/
  );
  const paid = await engine.markAct19Paid(makeActor('operator'), { act19Id: act.id, bankRef: 'BNK-A19-001' });
  assert.equal(paid.status, 'paid');
  assert.equal(paid.bankBatchRef, 'BNK-A19-001');
  assert.ok(paid.paidAt);
  await assert.rejects(engine.markAct19Paid(okd, { act19Id: act.id, bankRef: 'BNK-2' }), ValidationError);

  const snap = await repo.getSnapshot();
  const after = computeSiteAnalytics(snap, act.siteId);
  assert.equal(Math.round((after.paidEur - before.paidEur) * 100) / 100, act.netPayableEur);
  assert.ok(after.sourceDocs.some((d) => d.metric === 'paid' && d.docNo.includes('BNK-A19-001')));
  assert.ok(snap.auditLogs.some((a) => a.action === 'PAY_ACT19'));
});

test('Пакет 2 · Тест 5: Прихващания (backcharges) — удържане в Акт 19, маркиране при одобрение и блокиране на повторно удържане', async () => {
  const repo = new InMemoryErpRepository(buildDemoSeedState(1));
  const engine = new ErpEngine(repo);
  const okd = makeActor('okd');
  const claim: ErpClaim = {
    id: 'CLM-BC-001',
    code: 'РК-БЦ-001',
    kind: 'brigade_damage',
    siteId: 'SITE-AV01',
    subcontractorId: 'SUB-01',
    amountEur: 800,
    reason: 'Повредена хидроизолация при кофраж',
    holdPayment: false,
    status: 'approved',
    createdAt: '2026-11-20T08:00:00Z',
  };
  await repo.runTransaction(async (tx) => {
    tx.set('erp_claims', claim.id, claim);
  });

  const act = await engine.createAct19(okd, {
    subcontractorId: 'SUB-01',
    contractId: 'CON-SUB-01',
    siteId: 'SITE-AV01',
    period: 'Ноември 2026',
    grossAmountEur: 10000,
    materialsDeductedEur: 1000,
    advanceRecoveryEur: 0,
    stageCompletedNonBlocking: true,
    zudReady: true,
    deductedClaimIds: [claim.id],
  });
  assert.equal(act.backchargesDeductedEur, 800);
  assert.equal(act.retentionAmountEur, 500);
  assert.equal(act.netPayableEur, 10000 - 1000 - 500 - 800);

  const approved = await engine.approveAct19(okd, act.id);
  assert.equal(approved.costBookedEur, 9000, 'Прихващането не изменя стойността на СМР');
  const claimAfter = (await repo.getSnapshot()).claims.find((c) => c.id === claim.id)!;
  assert.equal(claimAfter.deductedInAct19Id, act.id);
  assert.equal(claimAfter.status, 'resolved');

  await assert.rejects(
    engine.createAct19(okd, {
      subcontractorId: 'SUB-01',
      contractId: 'CON-SUB-01',
      siteId: 'SITE-AV01',
      period: 'Декември 2026',
      grossAmountEur: 5000,
      materialsDeductedEur: 0,
      advanceRecoveryEur: 0,
      stageCompletedNonBlocking: true,
      zudReady: true,
      deductedClaimIds: [claim.id],
    }),
    /вече е удържана/
  );
});

test('Пакет 2 · Тест 6: Валидация на български ЕИК (9 и 13 цифри) и ДДС номер', () => {
  for (const ok of ['175074752', '831826092', '1750747520004', '8318260920019', 'BG175074752']) {
    assert.equal(validateBulgarianEik(ok).valid, true, `${ok} трябва да е валиден`);
  }
  for (const bad of ['175074753', '831826093', '1750747520005', '12345', '17507475A']) {
    const r = validateBulgarianEik(bad);
    assert.equal(r.valid, false, `${bad} трябва да е невалиден`);
    assert.ok(r.error);
  }
  assert.equal(validateVatNumber('BG175074752').valid, true);
  assert.equal(validateVatNumber('BG 175 074 752', '175074752').valid, true);
  assert.equal(validateVatNumber('BG175074753').valid, false);
  assert.equal(validateVatNumber('BG175074752', '831826092').valid, false);
  assert.equal(validateVatNumber('DE123456789').valid, true);
  assert.equal(validateVatNumber('XX123').valid, false);

  // Seed записите с невалидна контролна цифра не се блокират — вдига се предупреждение
  const src = fs.readFileSync(path.join(process.cwd(), 'src/lib/erp/engine.ts'), 'utf8');
  assert.ok(src.includes('warnInvalidEikInTx'));
});
