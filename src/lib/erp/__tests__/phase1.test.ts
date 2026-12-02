import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { ErpEngine, isInvoiceApprovedForPayment, verifyUserPinCode } from '../engine';
import { InMemoryErpRepository, SERVER_TIMESTAMP_COLLECTIONS } from '../repository';
import {
  type ActorContext,
  PermissionError,
  type RoleId,
  ValidationError,
} from '../types';

function makeActor(role: RoleId, systemMode: 'demo' | 'live' = 'demo'): ActorContext {
  return {
    actorId: `TEST-${role}`,
    actorName: `Тест ${role.toUpperCase()}`,
    actorEmail: role === 'okd' ? 'evgeni.gelov@gmail.com' : `${role}@arteks.bg`,
    realRole: systemMode === 'live' ? role : 'okd',
    simulatedRole: role,
    systemMode,
  };
}

async function createCleanMatchedInvoice(
  engine: ErpEngine,
  buyer: ActorContext,
  storekeeper: ActorContext,
  operator: ActorContext,
  opts: { number: string; qty: number; unitPriceEur?: number; key: string }
) {
  const unitPrice = opts.unitPriceEur ?? 875;
  const totalEur = Math.round(opts.qty * unitPrice * 100) / 100;
  const ord = await engine.createOrder(
    { ...buyer, idempotencyKey: `${opts.key}-ORD` },
    {
      requestIds: [],
      supplierId: 'SUP-01',
      siteId: 'SITE-AV01',
      contractId: 'CON-SUP-01',
      materialId: 'MAT-01',
      quantity: opts.qty,
      unitPriceEur: unitPrice,
    }
  );
  const delRes = await engine.confirmDelivery(
    { ...storekeeper, idempotencyKey: `${opts.key}-DEL` },
    {
      orderId: ord.id,
      supplierId: 'SUP-01',
      toWarehouseId: 'WH-AV01',
      siteId: 'SITE-AV01',
      materialId: 'MAT-01',
      qtyExpected: opts.qty,
      qtyReceived: opts.qty,
      certificateAttached: true,
      hasDamage: false,
      photoNames: ['ramp_test.jpg'],
    }
  );
  return engine.createInvoiceWith3WayMatch(
    { ...operator, idempotencyKey: `${opts.key}-INV` },
    {
      number: opts.number,
      supplierId: 'SUP-01',
      orderId: ord.id,
      deliveryId: delRes.delivery.id,
      invoiceQty: opts.qty,
      totalAmountEur: totalEur,
      siteAllocations: [{ siteId: 'SITE-AV01', pct: 100 }],
    }
  );
}

test('Phase 1.1: mismatch_hold invoice rejects Buyer/Operator, requires comment, accepts ONLY OKD or CEO; matched allows Buyer', async () => {
  const repo = new InMemoryErpRepository();
  const engine = new ErpEngine(repo);

  const okd = makeActor('okd');
  const ceo = makeActor('ceo');
  const buyer = makeActor('buyer');
  const storekeeper = makeActor('storekeeper');
  const operator = makeActor('operator');

  // A) Matched invoice (Order -> Delivery -> Invoice at exact framework price 875 EUR/t)
  const matchedInv = await createCleanMatchedInvoice(engine, buyer, storekeeper, operator, {
    number: 'Ф-2026-P101',
    qty: 10,
    unitPriceEur: 875,
    key: 'P1-MATCHED',
  });
  assert.equal(matchedInv.threeWayMatch.status, 'matched');
  assert.equal(matchedInv.approvalStatus, 'unapproved');
  assert.equal(isInvoiceApprovedForPayment(matchedInv), false);

  // Buyer approves matched invoice single-handedly as 'approved'
  const buyerApproved = await engine.approveInvoice(buyer, {
    invoiceId: matchedInv.id,
    approvalStatus: 'approved',
  });
  assert.equal(buyerApproved.approvalStatus, 'approved');
  assert.equal(buyerApproved.paymentStatus, 'pending');
  assert.equal(buyerApproved.approvedByRole, 'buyer');
  assert.equal(isInvoiceApprovedForPayment(buyerApproved), true);

  // Buyer can also mark matched invoice as 'urgent_approved'
  const buyerUrgent = await engine.approveInvoice(buyer, {
    invoiceId: matchedInv.id,
    approvalStatus: 'urgent_approved',
  });
  assert.equal(buyerUrgent.approvalStatus, 'urgent_approved');
  assert.equal(buyerUrgent.paymentStatus, 'urgent');
  assert.equal(isInvoiceApprovedForPayment(buyerUrgent), true);

  // B) mismatch_hold invoice (qty & amount mismatch)
  const mismatchInv1 = await engine.createInvoiceWith3WayMatch(
    { ...operator, idempotencyKey: 'P1-MISMATCH-INV-1' },
    {
      number: 'Ф-2026-P102',
      supplierId: 'SUP-01',
      orderId: 'ORD-2026-301',
      deliveryId: 'DEL-2041',
      invoiceQty: 12,
      totalAmountEur: 12000,
      siteAllocations: [{ siteId: 'SITE-AV01', pct: 100 }],
    }
  );
  assert.equal(mismatchInv1.threeWayMatch.status, 'mismatch_hold');
  assert.equal(mismatchInv1.approvalStatus, 'unapproved');
  assert.equal(isInvoiceApprovedForPayment(mismatchInv1), false);

  // Buyer MUST be rejected on mismatch_hold (even with a comment!)
  await assert.rejects(
    engine.approveInvoice(buyer, {
      invoiceId: mismatchInv1.id,
      approvalStatus: 'approved',
      overrideReason: 'Опит на Баер за заобикаляне',
    }),
    PermissionError
  );

  // Operator MUST also be rejected on mismatch_hold
  await assert.rejects(
    engine.approveInvoice(operator, {
      invoiceId: mismatchInv1.id,
      approvalStatus: 'approved',
      overrideReason: 'Опит на Оператор',
    }),
    PermissionError
  );

  // OKD without mandatory comment MUST be rejected with ValidationError
  await assert.rejects(
    engine.approveInvoice(okd, {
      invoiceId: mismatchInv1.id,
      approvalStatus: 'approved',
      overrideReason: '   ',
    }),
    ValidationError
  );

  // CEO without mandatory comment MUST be rejected with ValidationError
  await assert.rejects(
    engine.approveInvoice(ceo, {
      invoiceId: mismatchInv1.id,
      approvalStatus: 'approved',
    }),
    ValidationError
  );

  // CEO WITH mandatory comment SUCCEEDS and writes audit record
  const ceoUnlocked = await engine.approveInvoice(ceo, {
    invoiceId: mismatchInv1.id,
    approvalStatus: 'approved',
    overrideReason: 'Одобрено от Изп. директор по протокол ПР-77',
  });
  assert.equal(ceoUnlocked.threeWayMatch.status, 'matched');
  assert.equal(ceoUnlocked.approvalStatus, 'approved');
  assert.equal(ceoUnlocked.approvedByRole, 'ceo');
  assert.equal(ceoUnlocked.approvalComment, 'Одобрено от Изп. директор по протокол ПР-77');
  assert.equal(isInvoiceApprovedForPayment(ceoUnlocked), true);

  // CEO remains strictly read-only for other mutations (e.g. createRequest)
  await assert.rejects(
    engine.createRequest(ceo, {
      siteId: 'SITE-AV01',
      brigadeId: 'BRG-01',
      materialId: 'MAT-01',
      quantity: 5,
      neededDate: '2026-12-01',
      comment: 'CEO не може да създава заявки',
    }),
    PermissionError
  );

  // OKD WITH mandatory comment ALSO succeeds on a second mismatch_hold invoice
  const mismatchInv2 = await engine.createInvoiceWith3WayMatch(
    { ...operator, idempotencyKey: 'P1-MISMATCH-INV-2' },
    {
      number: 'Ф-2026-P103',
      supplierId: 'SUP-01',
      orderId: 'ORD-2026-301',
      deliveryId: 'DEL-2041',
      invoiceQty: 11,
      totalAmountEur: 11000,
      siteAllocations: [{ siteId: 'SITE-AV01', pct: 100 }],
    }
  );
  const okdUnlocked = await engine.approveInvoice(okd, {
    invoiceId: mismatchInv2.id,
    approvalStatus: 'urgent_approved',
    overrideReason: 'Одобрено от ОКД след насрещна проверка с доставчика',
  });
  assert.equal(okdUnlocked.threeWayMatch.status, 'matched');
  assert.equal(okdUnlocked.approvalStatus, 'urgent_approved');
  assert.equal(okdUnlocked.paymentStatus, 'urgent');

  const snap = await repo.getSnapshot();
  const ceoAudit = snap.auditLogs.find(
    (a) =>
      a.entityId === mismatchInv1.id &&
      a.action === 'OVERRIDE_MISMATCH_AND_APPROVE_INVOICE' &&
      a.effectiveRole === 'ceo'
  );
  assert.ok(ceoAudit, 'CEO mismatch unlock must be recorded in erp_audit');
  assert.equal(ceoAudit?.reason, 'Одобрено от Изп. директор по протокол ПР-77');

  const okdAudit = snap.auditLogs.find(
    (a) =>
      a.entityId === mismatchInv2.id &&
      a.action === 'OVERRIDE_MISMATCH_AND_APPROVE_INVOICE' &&
      a.effectiveRole === 'okd'
  );
  assert.ok(okdAudit, 'OKD mismatch unlock must be recorded in erp_audit');
});

test('Phase 1.2: Bank payment matching an UNAPPROVED or mismatch_hold invoice raises UNAPPROVED_PAYMENT_DETECTED instead of silent paid_bank', async () => {
  const repo = new InMemoryErpRepository();
  const engine = new ErpEngine(repo);

  const okd = makeActor('okd');
  const buyer = makeActor('buyer');
  const storekeeper = makeActor('storekeeper');
  const operator = makeActor('operator');

  // 1) Create a 3-way matched invoice that is STILL UNAPPROVED (approvalStatus: 'unapproved')
  const unapprovedInv = await createCleanMatchedInvoice(engine, buyer, storekeeper, operator, {
    number: 'Ф-2026-8801',
    qty: 8,
    unitPriceEur: 875,
    key: 'P1-BANK-UNAPR',
  });
  assert.equal(unapprovedInv.threeWayMatch.status, 'matched');
  assert.equal(unapprovedInv.approvalStatus, 'unapproved');
  assert.equal(unapprovedInv.paymentStatus, 'pending');

  // Import bank batch with EXACT amount & invoice reference for the UNAPPROVED invoice
  const batch1 = await engine.importBankFileBatch(
    { ...okd, idempotencyKey: 'P1-BNK-BATCH-1' },
    {
      batchDate: '2026-11-22',
      fileName: 'bank_unapproved_test.csv',
      rows: [
        {
          bankRef: 'SEPA-UNAPR-01',
          counterparty: 'Метал Инвест АД',
          iban: 'BG18UNCR96601000001111',
          amountEur: 7000,
          reasonText: 'Плащане по Ф-2026-8801',
          matchedInvoiceIds: [unapprovedInv.id],
          allocationType: 'exact',
        },
      ],
    }
  );

  // Must NOT silently mark paid_bank; must raise UNAPPROVED_PAYMENT_DETECTED & require manual review
  assert.equal(batch1.status, 'alarm');
  assert.equal(batch1.rows[0].alarmType, 'UNAPPROVED_PAYMENT_DETECTED');
  assert.equal(batch1.rows[0].requiresManualReview, true);
  assert.equal(batch1.rows[0].confirmed, false);

  const snapAfterBatch1 = await repo.getSnapshot();
  const invAfterBatch1 = snapAfterBatch1.invoices.find((i) => i.id === unapprovedInv.id);
  assert.equal(
    invAfterBatch1?.paymentStatus,
    'pending',
    'Unapproved invoice MUST NOT be silently marked paid_bank'
  );
  assert.ok(
    snapAfterBatch1.notifications.some(
      (n) =>
        n.entityId === unapprovedInv.id &&
        n.severity === 'critical' &&
        n.title.includes('UNAPPROVED_PAYMENT_DETECTED')
    ),
    'Critical UNAPPROVED_PAYMENT_DETECTED notification must be sent to OKD/Finance'
  );
  assert.ok(
    snapAfterBatch1.auditLogs.some(
      (a) =>
        a.entityId === unapprovedInv.id &&
        a.action === 'UNAPPROVED_PAYMENT_DETECTED' &&
        a.flagAnomaly === true
    ),
    'UNAPPROVED_PAYMENT_DETECTED event must be written to erp_audit'
  );

  // Direct reconcileBankPayments on unapproved invoice MUST also fail and log UNAPPROVED_PAYMENT_DETECTED
  await assert.rejects(
    engine.reconcileBankPayments(operator, {
      invoiceId: unapprovedInv.id,
      bankRef: 'SEPA-DIRECT-UNAPR',
      paidAmountEur: 7000,
    }),
    (err: unknown) =>
      err instanceof ValidationError && err.message.includes('UNAPPROVED_PAYMENT_DETECTED')
  );

  // 2) Import bank batch against seeded mismatch_hold invoice INV-2026-1179
  const batchMismatch = await engine.importBankFileBatch(
    { ...okd, idempotencyKey: 'P1-BNK-BATCH-MISMATCH' },
    {
      batchDate: '2026-11-22',
      fileName: 'bank_mismatch_test.csv',
      rows: [
        {
          bankRef: 'SEPA-MISMATCH-01',
          counterparty: 'Изолация БГ',
          iban: 'BG18UNCR96601000002222',
          amountEur: 12636,
          reasonText: 'Плащане по Ф-2026-1179',
          matchedInvoiceIds: ['INV-2026-1179'],
          allocationType: 'exact',
        },
      ],
    }
  );
  assert.equal(batchMismatch.rows[0].alarmType, 'UNAPPROVED_PAYMENT_DETECTED');
  assert.equal(batchMismatch.rows[0].requiresManualReview, true);
  assert.equal(batchMismatch.rows[0].confirmed, false);
  const snapAfterMismatch = await repo.getSnapshot();
  assert.equal(
    snapAfterMismatch.invoices.find((i) => i.id === 'INV-2026-1179')?.paymentStatus,
    'blocked_claim'
  );

  // 3) Once Buyer approves the matched invoice, bank batch cleanly reconciles it to paid_bank
  await engine.approveInvoice(buyer, {
    invoiceId: unapprovedInv.id,
    approvalStatus: 'approved',
  });
  const batchApproved = await engine.importBankFileBatch(
    { ...okd, idempotencyKey: 'P1-BNK-BATCH-APPROVED' },
    {
      batchDate: '2026-11-22',
      fileName: 'bank_approved_test.csv',
      rows: [
        {
          bankRef: 'SEPA-APR-01',
          counterparty: 'Метал Инвест АД',
          iban: 'BG18UNCR96601000001111',
          amountEur: unapprovedInv.grossAmount || 8400,
          reasonText: 'Плащане по Ф-2026-8801',
          matchedInvoiceIds: [unapprovedInv.id],
          allocationType: 'exact',
        },
      ],
    }
  );
  assert.equal(batchApproved.status, 'confirmed');
  assert.equal(batchApproved.rows[0].alarmType, undefined);
  assert.equal(batchApproved.rows[0].confirmed, true);
  const snapFinal = await repo.getSnapshot();
  assert.equal(snapFinal.invoices.find((i) => i.id === unapprovedInv.id)?.paymentStatus, 'paid_bank');
});

test('Phase 1.3: Offline queue preserves clientCapturedAt through JSON serialization and receives syncedAt on sync', async () => {
  const repo = new InMemoryErpRepository();
  const engine = new ErpEngine(repo);
  const storekeeper = makeActor('storekeeper');

  const capturedAtOnSite = '2026-11-20T06:15:30.000Z';
  const offlineQueuePayload = [
    {
      id: 'OFF-1763619330000',
      clientCapturedAt: capturedAtOnSite,
      createdAt: capturedAtOnSite,
      siteId: 'SITE-AV01',
      warehouseId: 'WH-AV01',
      brigadeId: 'BRG-01',
      materialId: 'MAT-01',
      quantity: 1.5,
      reason: 'Офлайн изписване от рампа без обхват',
    },
  ];

  // Must survive strict localStorage JSON roundtrip with zero FieldValue/serverTimestamp corruption
  const roundTripped = JSON.parse(JSON.stringify(offlineQueuePayload)) as typeof offlineQueuePayload;
  assert.equal(roundTripped[0].clientCapturedAt, capturedAtOnSite);
  assert.equal('syncedAt' in roundTripped[0], false, 'Offline queue payload must NOT contain syncedAt before sync');

  // Sync queued item into ERP engine
  const syncRes = await engine.issueMaterial(
    { ...storekeeper, idempotencyKey: 'P1-OFFLINE-SYNC-1' },
    {
      siteId: roundTripped[0].siteId,
      warehouseId: roundTripped[0].warehouseId,
      brigadeId: roundTripped[0].brigadeId,
      materialId: roundTripped[0].materialId,
      quantity: roundTripped[0].quantity,
      reason: `[Офлайн синхронизация] ${roundTripped[0].reason}`,
      clientCapturedAt: roundTripped[0].clientCapturedAt,
    }
  );

  const snap = await repo.getSnapshot();
  const storedMove = snap.stockMovements.find((m) => m.id === syncRes.movement.id);
  assert.ok(storedMove, 'Synced stock movement must exist in repository');
  assert.equal(storedMove?.clientCapturedAt, capturedAtOnSite, 'clientCapturedAt must preserve exact on-site capture time');
  assert.ok(storedMove?.syncedAt, 'syncedAt must be populated at sync/commit time');
  assert.notEqual(storedMove?.syncedAt, capturedAtOnSite, 'syncedAt reflects server sync time, distinct from older clientCapturedAt');

  const auditEntry = snap.auditLogs.find(
    (a) => a.entityId === syncRes.movement.id && a.action === 'ISSUE_MATERIAL'
  );
  assert.ok(auditEntry, 'Audit entry must exist for synced movement');
  assert.equal(auditEntry?.clientCapturedAt, capturedAtOnSite, 'Audit entry must preserve clientCapturedAt');
  assert.ok(auditEntry?.syncedAt, 'Audit entry must receive syncedAt on commit');

  // Verify Firestore repository wiring uses serverTimestamp() for critical collections
  assert.ok(SERVER_TIMESTAMP_COLLECTIONS.has('erp_audit'));
  assert.ok(SERVER_TIMESTAMP_COLLECTIONS.has('erp_stock_movements'));
  const repoSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/lib/erp/repository.ts'),
    'utf8'
  );
  assert.match(repoSrc, /import[\s\S]*serverTimestamp[\s\S]*from 'firebase\/firestore'/);
  assert.match(repoSrc, /syncedAt:\s*serverTimestamp\(\)/);

  // Verify append-only preservation of erp_audit on demo reset
  const countBeforeReset = snap.auditLogs.length;
  const resetSnap = await engine.resetDemoData(makeActor('okd'));
  assert.ok(
    resetSnap.auditLogs.some((a) => a.id === auditEntry?.id),
    'Existing erp_audit entries must NEVER be deleted on demo reset'
  );
  assert.ok(resetSnap.auditLogs.length >= countBeforeReset);
});

test('Phase 1.4: firestore.rules syntax, erp_audit exclusion & append-only immutability, static-export & PIN honesty checks', () => {
  const rootDir = process.cwd();
  const rulesPath = path.resolve(rootDir, 'firestore.rules');
  const rulesText = fs.readFileSync(rulesPath, 'utf8');

  // 1) Basic Firestore Rules syntax validation
  assert.match(rulesText, /^rules_version\s*=\s*'2';/m, 'Must declare rules_version = 2');
  assert.match(rulesText, /service\s+cloud\.firestore\s*\{/, 'Must declare service cloud.firestore');
  let braceDepth = 0;
  let parenDepth = 0;
  for (const ch of rulesText) {
    if (ch === '{') braceDepth += 1;
    if (ch === '}') braceDepth -= 1;
    if (ch === '(') parenDepth += 1;
    if (ch === ')') parenDepth -= 1;
    assert.ok(braceDepth >= 0, 'Unbalanced closing brace in firestore.rules');
    assert.ok(parenDepth >= 0, 'Unbalanced closing parenthesis in firestore.rules');
  }
  assert.equal(braceDepth, 0, 'All curly braces in firestore.rules must be balanced');
  assert.equal(parenDepth, 0, 'All parentheses in firestore.rules must be balanced');

  // 2) Broad erp_* rule MUST explicitly exclude erp_audit (Firestore OR semantics!)
  const broadMatch = rulesText.match(
    /match\s+\/users\/\{uid\}\/\{erpCollection\}\/\{docId\}\s*\{([\s\S]*?)\}/
  );
  assert.ok(broadMatch, 'Broad wildcard rule match /users/{uid}/{erpCollection}/{docId} must exist');
  assert.match(
    broadMatch[1],
    /erpCollection\.matches\('\^erp_\.\*'\)/,
    'Broad rule must match ^erp_.*'
  );
  assert.match(
    broadMatch[1],
    /&&\s*erpCollection\s*!=\s*'erp_audit'/,
    'Broad erp_* rule MUST explicitly exclude erp_audit via && erpCollection != \'erp_audit\''
  );

  // 3) Dedicated append-only rule for erp_audit
  const auditMatch = rulesText.match(
    /match\s+\/users\/\{uid\}\/erp_audit\/\{docId\}\s*\{([\s\S]*?)\}/
  );
  assert.ok(auditMatch, 'Dedicated match /users/{uid}/erp_audit/{docId} rule must exist');
  assert.match(
    auditMatch[1],
    /allow\s+read,\s*create:\s*if\s+request\.auth\s*!=\s*null\s*&&\s*request\.auth\.uid\s*==\s*uid/,
    'erp_audit must allow read, create only for authenticated matching uid'
  );
  assert.match(
    auditMatch[1],
    /allow\s+update,\s*delete:\s*if\s+false;/,
    'erp_audit must strictly forbid update and delete with if false'
  );

  // 4) Hard architectural constraints: output: 'export' & NO Next.js API routes
  const nextCfg = fs.readFileSync(path.resolve(rootDir, 'next.config.ts'), 'utf8');
  assert.match(nextCfg, /output:\s*'export'/, 'next.config.ts must keep output: export');
  assert.equal(fs.existsSync(path.resolve(rootDir, 'src/app/api')), false, 'src/app/api MUST NOT exist');
  assert.equal(fs.existsSync(path.resolve(rootDir, 'src/pages/api')), false, 'src/pages/api MUST NOT exist');

  // 5) Honest PIN check (no fake client-side SHA-256 hashing)
  const engineSrc = fs.readFileSync(path.resolve(rootDir, 'src/lib/erp/engine.ts'), 'utf8');
  assert.equal(engineSrc.includes('crypto.subtle'), false, 'No fake client-side SHA-256 PIN hashing');
  const pinOk = verifyUserPinCode(
    [{ id: 'U1', name: 'Иван', email: 'i@a.bg', role: 'storekeeper', department: 'Склад', chipId: 'C1', chipFreq: '13.56 MHz', deviceType: 'Таблет', pinCode: '1234', active: true }],
    '1234'
  );
  assert.equal(pinOk.ok, true);
});
