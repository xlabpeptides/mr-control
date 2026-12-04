import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { InMemoryErpRepository } from '../repository';
import { ErpEngine } from '../engine';
import { ERP_OWNER_EMAIL } from '../rbac';
import { ValidationError } from '../types';
import {
  normalizeMachineSearchText,
  parseVitaniaMachinesRows,
  VITANIA_MACHINES_95,
} from '../vitaniaMachinesImport';

function ownerCtx() {
  return {
    actorId: 'usr-owner',
    actorName: 'Евгени Георгиев',
    actorEmail: ERP_OWNER_EMAIL,
    realRole: 'okd' as const,
    simulatedRole: 'okd' as const,
    systemMode: 'live' as const,
  };
}

test('Витания (95 машини): импорт само за Витания без пипане на Авигея, snapshot, автозапис, доброяване и финализиране', async () => {
  // 1) Защита на парсера: изключва позиции без код / Без код / чембероване
  const rawRows: unknown[][] = [
    ['№', 'Инв. код', 'Категория', 'Пълно име (от системата)', 'Мярка', 'Налично по система'],
    [1, '1164', 'Електроинструменти', '1164, КЪРТАЧ BOSCH', 'бр.', 1],
    [2, 'Без код', 'Опаковъчни', 'Машина за чембероване', 'бр.', 1],
    [3, '', 'Опаковъчни', 'Стойка за чемберлента-опаковачна', 'бр.', 1],
    ['ОБЩО', '', '', '', '', 3],
  ];
  const parsed = parseVitaniaMachinesRows(rawRows);
  assert.equal(parsed.items.length, 1);
  assert.equal(parsed.items[0].code, '1164');
  assert.equal(parsed.excluded.length, 2);

  // Вграденият списък за Витания има точно 95 позиции и 95 бр.
  assert.equal(VITANIA_MACHINES_95.length, 95);
  assert.equal(
    VITANIA_MACHINES_95.reduce((s, x) => s + x.expectedQty, 0),
    95
  );

  // Търсене по код и кирилица/латиница
  assert.ok(normalizeMachineSearchText('ЛАЗЕРЕН НИВЕЛИР BOSCH - 575').includes('bosch'));
  assert.ok(normalizeMachineSearchText('КЮБЕЛ BOSCARO').includes('kyubel'));

  const repo = new InMemoryErpRepository();
  await repo.seedInitial();
  const engine = new ErpEngine(repo);

  const beforeSnap = await repo.getSnapshot();
  const avigeaDmaBefore = beforeSnap.dmaAssets.filter((d) => !d.archived && d.siteId === 'SITE-AVIGEA');
  const avigeaInvBefore = beforeSnap.inventory.filter((b) => b.warehouseId === 'WH-003');

  // 2) Импорт за Витания
  const impRes = await engine.importVitaniaMachinesInventory(ownerCtx());
  assert.equal(impRes.siteId, 'SITE-AV03');
  assert.equal(impRes.siteName, 'Витания');
  assert.equal(impRes.count, 95);
  assert.equal(impRes.totalQty, 95);

  const afterImpSnap = await repo.getSnapshot();
  const vitaniaActive = afterImpSnap.dmaAssets.filter((d) => !d.archived && d.siteId === 'SITE-AV03');
  assert.equal(vitaniaActive.length, 95);
  assert.equal(
    vitaniaActive.reduce((s, d) => s + Number(d.expectedQty ?? 1), 0),
    95
  );

  // Авигея не е пипана
  const avigeaDmaAfter = afterImpSnap.dmaAssets.filter((d) => !d.archived && d.siteId === 'SITE-AVIGEA');
  assert.equal(avigeaDmaAfter.length, avigeaDmaBefore.length);
  for (const prev of avigeaInvBefore) {
    const cur = afterImpSnap.inventory.find((b) => b.id === prev.id);
    assert.equal(cur?.qty, prev.qty);
  }

  // 3) Старт на инвентаризация (snapshot на 95 машини) + тест на 1 преброена машина и „Започни отначало“ (0/95)
  const testDraft = await engine.startMachineInventory(ownerCtx(), { siteId: 'SITE-AV03' });
  assert.equal(testDraft.items.length, 95);

  // Преброяваме тестово само 1 машина (както при тест преди отиване на обекта)
  const oneCounted = testDraft.items.map((it, idx) =>
    idx === 0
      ? { ...it, countedQty: 1, machineCondition: 'ok' as const, note: 'Тестова проба' }
      : it
  );
  await engine.saveMachineInventoryProgress(ownerCtx(), {
    inspectionId: testDraft.id,
    items: oneCounted,
  });

  // Нулиране („Започни отначало 0/95“) за реалната ревизия на обекта
  const resetRes = await engine.resetMachineInventory(ownerCtx(), {
    inspectionId: testDraft.id,
  });
  assert.equal(resetRes.status, 'draft');
  assert.equal(resetRes.recountRound, 1);
  assert.equal(resetRes.items.length, 95);
  assert.equal(
    resetRes.items.filter((x) => x.countedQty !== undefined).length,
    0,
    'След нулиране всички 95 машини трябва да са непроверени (0/95)'
  );
  assert.equal(resetRes.items[0].note, undefined);

  // Отказване на черновата (архивиране) и стартиране на нова реална инвентаризация
  const cancelled = await engine.archiveMachineInventory(ownerCtx(), {
    inspectionId: resetRes.id,
  });
  assert.equal(cancelled.archived, true);

  const started = await engine.startMachineInventory(ownerCtx(), { siteId: 'SITE-AV03' });
  assert.equal(started.kind, 'machine_inventory');
  assert.equal(started.status, 'draft');
  assert.equal(started.items.length, 95);

  // Отбелязваме 93 като налични, 1 като липсваща (1635 А) и 1 като изпратена на ремонт (1164)
  const round1Items = started.items.map((it) => {
    if (it.inventoryCode === '1635 А') {
      return { ...it, countedQty: 0, machineCondition: 'missing' as const, note: 'Не е в контейнера' };
    }
    if (it.inventoryCode === '1164') {
      return {
        ...it,
        countedQty: 0,
        machineCondition: 'in_repair' as const,
        serviceLocation: 'Сервиз Бош София',
        repairVerificationStatus: 'verified' as const,
        repairVerificationNote: 'Обаждане в сервиза, потвърдена по протокол 412',
      };
    }
    return { ...it, countedQty: it.expectedQty ?? 1, machineCondition: 'ok' as const };
  });
  const saved1 = await engine.saveMachineInventoryProgress(ownerCtx(), {
    inspectionId: started.id,
    items: round1Items,
  });
  assert.equal(saved1.findingsCount, 2);

  // 4) Режим „Доброяване“ (Кръг 2)
  const recount = await engine.startMachineInventoryRecount(ownerCtx(), {
    inspectionId: started.id,
  });
  assert.equal(recount.status, 'recount');
  assert.equal(recount.recountRound, 2);
  const item1635A = recount.items.find((x) => x.inventoryCode === '1635 А');
  assert.equal(item1635A?.round1Qty, 0);

  // Намираме я в Кръг 2
  const round2Items = recount.items.map((it) =>
    it.inventoryCode === '1635 А'
      ? {
          ...it,
          countedQty: 1,
          round2Qty: 1,
          machineCondition: 'ok' as const,
          recountRound: 2,
          recountedAt: new Date().toISOString(),
          recountedBy: 'Евгени Георгиев',
        }
      : it
  );
  await engine.saveMachineInventoryProgress(ownerCtx(), {
    inspectionId: recount.id,
    items: round2Items,
  });

  // 5) Финализиране (1164 остава отчетена като "На ремонт" със запазено обяснение)
  const finalized = await engine.finalizeMachineInventory(ownerCtx(), {
    inspectionId: recount.id,
  });
  assert.equal(finalized.status, 'completed');
  assert.equal(finalized.findingsCount, 1);
  const repaired1164 = finalized.items.find((x) => x.inventoryCode === '1164');
  assert.equal(repaired1164?.machineCondition, 'in_repair');
  assert.equal(repaired1164?.repairVerificationStatus, 'verified');
  assert.ok(repaired1164?.repairVerificationNote?.includes('протокол 412'));

  // Заключена ревизия не позволява промяна
  await assert.rejects(
    () =>
      engine.saveMachineInventoryProgress(ownerCtx(), {
        inspectionId: finalized.id,
        items: round2Items,
      }),
    ValidationError
  );

  const finalSnap = await repo.getSnapshot();
  assert.ok(finalSnap.auditLogs.some((a) => a.action === 'MACHINE_INVENTORY_COMPLETED'));

  // 6) Преотваряне на приключен протокол за доброяване (Кръг N+1) запазва всичко и пише в erp_audit
  const reopened = await engine.reopenMachineInventoryForRecount(ownerCtx(), {
    inspectionId: finalized.id,
  });
  assert.equal(reopened.status, 'recount');
  assert.equal(reopened.recountRound, 3);
  assert.equal(reopened.items.length, 95);
  assert.equal(
    reopened.items.find((x) => x.inventoryCode === '1635 А')?.countedQty,
    1
  );
  assert.equal(
    reopened.items.find((x) => x.inventoryCode === '1164')?.repairVerificationStatus,
    'verified'
  );
  const afterReopenSnap = await repo.getSnapshot();
  assert.ok(
    afterReopenSnap.auditLogs.some(
      (a) => a.action === 'MACHINE_INVENTORY_REOPEN_RECOUNT' && a.entityId === finalized.id
    )
  );

  // Статичен UI гард
  const uiSrc = fs.readFileSync(
    path.resolve(__dirname, '../../../components/erp/ErpMachineInventoryView.tsx'),
    'utf8'
  );
  assert.equal(/<select[\s>]/.test(uiSrc), false);
  assert.ok(uiSrc.includes('capture="environment"'));
  assert.ok(uiSrc.includes('ACCEPT_ALL_BUSINESS_DOCS'));
});
