import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { computeSiteAnalytics, ErpEngine } from '../engine';
import {
  countOfflineQueue,
  enqueueOfflineOperation,
  executeOfflineOperation,
  MemoryOfflineQueueStore,
  migrateLegacyLocalStorageQueue,
  syncOfflineQueue,
} from '../offlineQueue';
import { isEmploymentAccessActive, resolveAuthenticatedRole } from '../rbac';
import { InMemoryErpRepository, type ErpAccessRecord } from '../repository';
import { buildDemoSeedState } from '../seed';
import type { ActorContext, RoleId } from '../types';

function makeActor(role: RoleId, extra?: Partial<ActorContext>): ActorContext {
  return {
    actorId: `USR-P3-${role.toUpperCase()}`,
    actorName: `Пакет 3 ${role}`,
    actorEmail: `${role}@arteks.bg`,
    realRole: role,
    simulatedRole: role,
    systemMode: 'demo',
    ...extra,
  };
}

test('Пакет 3 · Тест 1: Пилотен достъп — единна проверка на EmploymentStatus (active vs leave / left / inactive) в RBAC, erp_access и storage.rules', async () => {
  const repo = new InMemoryErpRepository(buildDemoSeedState(1));
  const engine = new ErpEngine(repo);
  const okd = makeActor('okd');

  // Създаваме пилотен служител (активен)
  const created = await engine.createUser(okd, {
    name: 'инж. Мартин Колев',
    email: 'Martin.Kolev@Arteks-Pilot.bg',
    phone: '+359 888 551 122',
    role: 'site_manager',
    jobTitle: 'Технически ръководител',
    department: 'Строителство',
    assignedSiteIds: ['SITE-AV01'],
    chipId: 'NFC-P3-01',
    chipFreq: '13.56 MHz',
    deviceType: 'Таблет',
  });

  let snap = await repo.getSnapshot();
  assert.equal(
    resolveAuthenticatedRole('martin.kolev@arteks-pilot.bg', undefined, snap.users),
    'site_manager'
  );
  let accessList = await repo.listAll<ErpAccessRecord>('erp_access');
  let accessRec = accessList.find((a) => a.email === 'martin.kolev@arteks-pilot.bg');
  assert.ok(accessRec);
  assert.equal(accessRec.active, true);

  // Преминаване в 'leave' (В отпуск) -> блокира и RBAC, и erp_access.active = false
  await engine.updateUserAccess(okd, {
    userId: created.id,
    employmentStatus: 'leave',
  });
  snap = await repo.getSnapshot();
  assert.equal(
    resolveAuthenticatedRole('martin.kolev@arteks-pilot.bg', undefined, snap.users),
    'none'
  );
  accessList = await repo.listAll<ErpAccessRecord>('erp_access');
  accessRec = accessList.find((a) => a.email === 'martin.kolev@arteks-pilot.bg');
  assert.equal(accessRec?.active, false);

  // Преминаване в 'left' (Напуснал) -> също блокиран
  await engine.updateUserAccess(okd, {
    userId: created.id,
    employmentStatus: 'left',
  });
  snap = await repo.getSnapshot();
  assert.equal(
    resolveAuthenticatedRole('martin.kolev@arteks-pilot.bg', undefined, snap.users),
    'none'
  );
  accessList = await repo.listAll<ErpAccessRecord>('erp_access');
  accessRec = accessList.find((a) => a.email === 'martin.kolev@arteks-pilot.bg');
  assert.equal(accessRec?.active, false);

  // Връщане в 'active' -> възстановява достъпа
  await engine.updateUserAccess(okd, {
    userId: created.id,
    employmentStatus: 'active',
    active: true,
  });
  snap = await repo.getSnapshot();
  assert.equal(
    resolveAuthenticatedRole('martin.kolev@arteks-pilot.bg', undefined, snap.users),
    'site_manager'
  );
  accessList = await repo.listAll<ErpAccessRecord>('erp_access');
  accessRec = accessList.find((a) => a.email === 'martin.kolev@arteks-pilot.bg');
  assert.equal(accessRec?.active, true);
  assert.equal(isEmploymentAccessActive(snap.users.find((u) => u.id === created.id)!), true);

  // Проверка на storage.rules и firestore.rules за пилотни служители
  const storageRules = fs.readFileSync(path.join(process.cwd(), 'storage.rules'), 'utf8');
  assert.ok(storageRules.includes('function isPilotMember(uid)'));
  assert.ok(storageRules.includes('isOwner(uid) || isPilotMember(uid)'));
  const firestoreRules = fs.readFileSync(path.join(process.cwd(), 'firestore.rules'), 'utf8');
  assert.ok(firestoreRules.includes('match /users/{uid}/sites/{siteId}'));
  assert.ok(firestoreRules.includes("in ['tpo', 'okd']"));
});

test('Пакет 3 · Тест 2: Вътрешен наем на собствен кофраж / ДМА и остойностяване на моточасове с проверка на заключен период', async () => {
  const repo = new InMemoryErpRepository(buildDemoSeedState(1));
  const engine = new ErpEngine(repo);
  const okd = makeActor('okd');

  const snap0 = await repo.getSnapshot();
  const formwork =
    snap0.dmaAssets.find((a) => a.category === 'formwork') || snap0.dmaAssets[0];
  const siteBefore = snap0.sites.find((s) => s.id === 'SITE-AV01')!;

  // Преместването на обект записва siteAssignedSince
  const moved = await engine.moveDmaAsset(okd, {
    dmaId: formwork.id,
    targetLocationType: 'site',
    targetSiteId: 'SITE-AV01',
    responsiblePerson: 'инж. П. Димитров',
    note: 'Зачисляване на кофраж за плоча кота +6.40',
  });
  assert.ok(moved.siteAssignedSince && /^\d{4}-\d{2}-\d{2}$/.test(moved.siteAssignedSince));

  // Вътрешен наем за 10 дни (2026-11-01..2026-11-10 вкл.) по 40 €/ден = 400 €
  const rentalLog = await engine.bookInternalEquipmentRental(okd, {
    dmaId: formwork.id,
    siteId: 'SITE-AV01',
    fromDate: '2026-11-01',
    toDate: '2026-11-10',
    dailyRateEur: 40,
    notes: 'Вътрешен наем на рамков кофраж Doka Framax',
  });
  assert.equal(rentalLog.kind, 'internal_rental');
  assert.equal(rentalLog.reportedHoursOrLiters, 10);
  assert.equal(rentalLog.unitRateEur, 40);
  assert.equal(rentalLog.totalCostEur, 400);

  // Остойностяване на моточасове на наета механизация (8 м.ч. по 55 €/м.ч. = 440 €)
  const machLog = await engine.recordFuelOrMachineryLog(okd, {
    kind: 'rented_machinery',
    siteId: 'SITE-AV01',
    plateOrCode: 'БАГЕР CAT-320',
    date: '2026-11-12',
    reportedHoursOrLiters: 8,
    sensorHoursOrNormLiters: 7.8,
    unitRateEur: 55,
    driverOrOperator: 'И. Стоянов',
    notes: 'Изкопни работи за фундамент',
  });
  assert.equal(machLog.totalCostEur, 440);

  const snapAfter = await repo.getSnapshot();
  const siteAfter = snapAfter.sites.find((s) => s.id === 'SITE-AV01')!;
  assert.equal(Math.round((siteAfter.spentEur - siteBefore.spentEur) * 100) / 100, 840);

  const analytics = computeSiteAnalytics(snapAfter, 'SITE-AV01');
  assert.ok(analytics.costBreakdown.equipmentEur >= 840);
  assert.ok(
    analytics.sourceDocs.some(
      (d) => d.metric === 'invested' && d.docType === 'Вътрешен наем кофраж / ДМА'
    )
  );

  // Заключен период блокира начисляване на вътрешен наем
  await engine.updateGlobalSettings(okd, { closedPeriodUntil: '2026-10-31' });
  await assert.rejects(
    engine.bookInternalEquipmentRental(okd, {
      dmaId: formwork.id,
      siteId: 'SITE-AV01',
      fromDate: '2026-10-01',
      toDate: '2026-10-05',
      dailyRateEur: 40,
    }),
    /Периодът е приключен/
  );
});

test('Пакет 3 · Тест 3: Собствен труд и сменни отчети на бригади (recordBrigadeLaborLog) и забрана в заключен период', async () => {
  const repo = new InMemoryErpRepository(buildDemoSeedState(1));
  const engine = new ErpEngine(repo);
  const siteMgr = makeActor('site_manager');
  const okd = makeActor('okd');

  const snap0 = await repo.getSnapshot();
  const siteBefore = snap0.sites.find((s) => s.id === 'SITE-AV01')!;
  const brigade = snap0.brigades[0];

  // 6 работници * 8 часа * 15 €/ч = 48 ч., 720 €
  const laborLog = await engine.recordBrigadeLaborLog(siteMgr, {
    siteId: 'SITE-AV01',
    brigadeId: brigade.id,
    date: '2026-11-15',
    workersCount: 6,
    hoursPerWorker: 8,
    hourlyRateEur: 15,
    notes: 'Кофриране и армиране на плоча кота +3.20',
  });

  assert.match(laborLog.code, /^ТРУД-/);
  assert.equal(laborLog.totalHours, 48);
  assert.equal(laborLog.totalCostEur, 720);

  const snapAfter = await repo.getSnapshot();
  assert.ok((snapAfter.laborLogs || []).some((l) => l.id === laborLog.id));

  const siteAfter = snapAfter.sites.find((s) => s.id === 'SITE-AV01')!;
  assert.equal(Math.round((siteAfter.spentEur - siteBefore.spentEur) * 100) / 100, 720);

  const analytics = computeSiteAnalytics(snapAfter, 'SITE-AV01');
  assert.equal(analytics.costBreakdown.laborEur, 720);
  assert.ok(
    analytics.sourceDocs.some((d) => d.metric === 'invested' && d.docNo === laborLog.code)
  );

  // Заключен период блокира запис на труд
  await engine.updateGlobalSettings(okd, { closedPeriodUntil: '2026-10-31' });
  await assert.rejects(
    engine.recordBrigadeLaborLog(siteMgr, {
      siteId: 'SITE-AV01',
      brigadeId: brigade.id,
      date: '2026-10-15',
      workersCount: 4,
      hoursPerWorker: 8,
      hourlyRateEur: 15,
    }),
    /Периодът е приключен/
  );
});

test('Пакет 3 · Тест 4: Пълна 5-компонентна разбивка на себестойността (costBreakdown) и исторически срез asOfDate', async () => {
  const repo = new InMemoryErpRepository(buildDemoSeedState(1));
  const engine = new ErpEngine(repo);
  const okd = makeActor('okd');

  const snap0 = await repo.getSnapshot();
  const dma = snap0.dmaAssets[0];
  const brigade = snap0.brigades[0];
  const supplier = snap0.suppliers[0];

  // 1. Вътрешен наем на техника през ноември 2026 (5 дни * 30 € = 150 €)
  await engine.bookInternalEquipmentRental(okd, {
    dmaId: dma.id,
    siteId: 'SITE-AV01',
    fromDate: '2026-11-01',
    toDate: '2026-11-05',
    dailyRateEur: 30,
  });

  // 2. Собствен труд през декември 2026 (5 чов * 8 ч * 12 € = 480 €)
  await engine.recordBrigadeLaborLog(okd, {
    siteId: 'SITE-AV01',
    brigadeId: brigade.id,
    date: '2026-12-10',
    workersCount: 5,
    hoursPerWorker: 8,
    hourlyRateEur: 12,
  });

  // 3. Директна фактура с overheadCategory: 'crane_rental' през ноември 2026 (1000 € нето)
  const createdInv = await engine.createInvoiceWith3WayMatch(okd, {
    number: 'Ф-КРАН-2026-99',
    supplierId: supplier.id,
    invoiceQty: 1,
    totalAmountEur: 1000,
    priceMode: 'excl_vat',
    vatRegime: '20_standard',
    issuedAt: '2026-11-18',
    siteAllocations: [{ siteId: 'SITE-AV01', pct: 100 }],
  });
  // Маркираме overheadCategory и одобряваме фактурата, за да влезе в себестойността и sourceDocs
  await repo.runTransaction(async (tx) => {
    tx.set('erp_invoices', createdInv.id, {
      ...createdInv,
      overheadCategory: 'crane_rental',
      approvalStatus: 'urgent_approved',
    });
  });

  const snapFull = await repo.getSnapshot();
  const fullAnalytics = computeSiteAnalytics(snapFull, 'SITE-AV01');
  const cb = fullAnalytics.costBreakdown;

  const sumOf5 =
    Math.round(
      (cb.materialsEur +
        cb.act19Eur +
        cb.directInvoicesEur +
        cb.equipmentEur +
        cb.laborEur) *
        100
    ) / 100;
  assert.equal(fullAnalytics.investedEur, sumOf5);
  assert.ok(cb.equipmentEur >= 150);
  assert.equal(cb.laborEur, 480);
  assert.ok(
    fullAnalytics.sourceDocs.some((d) => d.item.includes('Наем на кран'))
  );

  // Проверка на историческа дата asOfDate = '2026-11-30' (трудът от 2026-12-10 не влиза)
  const novAnalytics = computeSiteAnalytics(snapFull, 'SITE-AV01', { asOfDate: '2026-11-30' });
  assert.equal(novAnalytics.costBreakdown.laborEur, 0);
  assert.ok(novAnalytics.costBreakdown.equipmentEur >= 150);
});

test('Пакет 3 · Тест 5: Офлайн опашка с IndexedDB / Memory store — issue, delivery със снимка и claim със снимка, идемпотентна синхронизация и миграция от localStorage', async () => {
  const repo = new InMemoryErpRepository(buildDemoSeedState(1));
  const engine = new ErpEngine(repo);
  const okd = makeActor('okd');
  const store = new MemoryOfflineQueueStore();

  const snap0 = await repo.getSnapshot();
  const mat = snap0.materials[0];
  const brig = snap0.brigades[0];

  // Осигуряваме наличност в WH-AV01 за изписването
  await engine.confirmDelivery(okd, {
    supplierId: 'SUP-01',
    toWarehouseId: 'WH-AV01',
    siteId: 'SITE-AV01',
    hasDamage: false,
    autoCreateClaims: false,
    items: [{ materialId: mat.id, qtyExpected: 20, qtyReceived: 20, unitPriceEur: 10 }],
  });

  // 1) Миграция на стар запис от localStorage
  const mockMap = new Map<string, string>();
  mockMap.set(
    'arteks_erp_offline_kiosk_queue_v1',
    JSON.stringify([
      {
        id: 'LEGACY-ISS-1',
        clientCapturedAt: '2026-11-20T08:15:00.000Z',
        createdAt: '2026-11-20T08:15:00.000Z',
        siteId: 'SITE-AV01',
        warehouseId: 'WH-AV01',
        brigadeId: brig.id,
        materialId: mat.id,
        quantity: 2,
        reason: 'Мигрирано изписване от localStorage',
      },
    ])
  );
  const mockStorage = {
    getItem: (k: string) => mockMap.get(k) ?? null,
    setItem: (k: string, v: string) => {
      mockMap.set(k, v);
    },
    removeItem: (k: string) => {
      mockMap.delete(k);
    },
  };
  const migratedCount = await migrateLegacyLocalStorageQueue(store, mockStorage);
  assert.equal(migratedCount, 1);
  assert.equal(mockMap.has('arteks_erp_offline_kiosk_queue_v1'), false);
  // Повторна миграция не дублира
  assert.equal(await migrateLegacyLocalStorageQueue(store, mockStorage), 0);

  // 2) Опашка за доставка със снимка и рекламация със снимка
  const samplePhoto = {
    fileName: 'ramp-evidence.jpg',
    dataUrl: 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/',
  };

  await enqueueOfflineOperation(store, {
    kind: 'delivery',
    payload: {
      siteId: 'SITE-AV01',
      toWarehouseId: 'WH-AV01',
      supplierId: 'SUP-01',
      materialId: mat.id,
      qtyExpected: 6,
      qtyReceived: 6,
      hasDamage: false,
    },
    attachments: [samplePhoto],
  });

  await enqueueOfflineOperation(store, {
    kind: 'claim',
    payload: {
      kind: 'supplier_claim',
      siteId: 'SITE-AV01',
      brigadeId: brig.id,
      amountEur: 45,
      reason: 'Скъсана опаковка при офлайн приемане',
    },
    attachments: [samplePhoto],
  });

  const countsBefore = await countOfflineQueue(store);
  assert.equal(countsBefore.pending, 3);

  const snapBefore = await repo.getSnapshot();
  const movesBefore = snapBefore.stockMovements.length;
  const delivBefore = snapBefore.deliveries.length;
  const claimsBefore = snapBefore.claims.length;

  // Първа синхронизация -> изпълнява всички 3 операции в ErpEngine
  const syncRes1 = await syncOfflineQueue(store, (item) =>
    executeOfflineOperation(engine, okd, item)
  );
  assert.equal(syncRes1.synced, 3);
  assert.equal(syncRes1.failed, 0);

  const snapAfter = await repo.getSnapshot();
  assert.equal(snapAfter.stockMovements.length, movesBefore + 2); // 1 issue + 1 delivery receipt
  assert.equal(snapAfter.deliveries.length, delivBefore + 1);
  assert.equal(snapAfter.claims.length, claimsBefore + 1);
  const createdClaim = snapAfter.claims.find(
    (c) => c.reason === 'Скъсана опаковка при офлайн приемане'
  );
  assert.ok(createdClaim);
  assert.ok(
    createdClaim.photoAttachmentName === 'ramp-evidence.jpg' ||
      (createdClaim.photoNames || []).includes('ramp-evidence.jpg')
  );

  // Повторна синхронизация върху същата опашка -> 0 нови записа (идемпотентност)
  const syncRes2 = await syncOfflineQueue(store, (item) =>
    executeOfflineOperation(engine, okd, item)
  );
  assert.equal(syncRes2.synced, 0);
  const snapAfter2 = await repo.getSnapshot();
  assert.equal(snapAfter2.stockMovements.length, movesBefore + 2);
  assert.equal(snapAfter2.deliveries.length, delivBefore + 1);
  assert.equal(snapAfter2.claims.length, claimsBefore + 1);
});
