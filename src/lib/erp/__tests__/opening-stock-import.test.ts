import test from 'node:test';
import assert from 'node:assert/strict';
import { InMemoryErpRepository } from '../repository';
import { ErpEngine } from '../engine';
import { ERP_OWNER_EMAIL } from '../rbac';
import { PermissionError } from '../types';
import { parseOpeningStockRows } from '../openingStockImport';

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

test('Начално зареждане Църна маца: парсване на номера/баркодове, преименуване на WH-CS, зануляване само на WH-CS и защита само за собственика', async () => {
  const sampleRows: unknown[][] = [
    ['Наличност в текущия обект', '', ''],
    ['Склад: ОБЕКТИ:Църна маца', '', ''],
    ['Фирма: АРТЕКС ИНЖЕНЕРИНГ АД', '', ''],
    ['ЕИК:', '', ''],
    ['Име', 'Мярка', 'Количество'],
    ['ГРУНД СИВ БАКА', 'БР', 5],
    ['Кабел NHXH негорим 5х2.5 - 20м', 'm', 20],
    ['Кофражни дъски 220/25/4000 мм.', 'бр.', 0.35],
    ['Жабка единична с кука', 'бр,', 30],
    ['1320, ПОМПА ПОТОПЯЕМА ЗА КЛАДЕНЦИ SPEED MOP 50M 11/4', 'бр', 1],
    ['2303 ВИБРАТОР ИГЛЕН IRFU58/230/5', 'бр', 1],
    ['38, ХEЛИКОПТЕР TREMIX G903B', 'бр', 1],
    ['№ 38 JAGA MINF 023 / 1400 / T16', 'бр', 1],
    ['Всичко', '', 59.35],
  ];

  const parsed = parseOpeningStockRows(sampleRows);
  assert.equal(parsed.sourceWarehouseLabel, 'ОБЕКТИ:Църна маца');
  assert.equal(parsed.items.length, 8);
  assert.equal(parsed.numberedCount, 4);
  assert.equal(parsed.dmaCount, 3);
  assert.deepEqual(parsed.duplicateBarcodes, []);
  assert.equal(parsed.totalQty, 59.35);

  const pump = parsed.items.find((x) => x.barcode === '1320');
  assert.ok(pump);
  assert.equal(pump.name, 'ПОМПА ПОТОПЯЕМА ЗА КЛАДЕНЦИ SPEED MOP 50M 11/4 - 1320');
  assert.equal(pump.itemKind, 'dma');

  const vibrator = parsed.items.find((x) => x.barcode === '2303');
  assert.ok(vibrator);
  assert.equal(vibrator.name, 'ВИБРАТОР ИГЛЕН IRFU58/230/5 - 2303');
  assert.equal(vibrator.itemKind, 'dma');

  const heli38 = parsed.items.find((x) => x.barcode === '38');
  assert.ok(heli38);
  assert.equal(heli38.itemKind, 'dma');

  const jaga38 = parsed.items.find((x) => x.barcode === '№38');
  assert.ok(jaga38);
  assert.equal(jaga38.name, 'JAGA MINF 023 / 1400 / T16 - №38');
  assert.equal(jaga38.itemKind, 'material');

  const unitCable = parsed.items.find((x) => x.name.includes('Кабел NHXH'));
  assert.equal(unitCable?.unit, 'м');
  assert.equal(parsed.items.find((x) => x.name === 'ГРУНД СИВ БАКА')?.unit, 'бр');

  const repo = new InMemoryErpRepository();
  await repo.seedInitial();
  const engine = new ErpEngine(repo);

  // Друг потребител няма право да пуска началното зареждане
  await assert.rejects(
    () =>
      engine.importOpeningStock(
        {
          actorId: 'usr-other',
          actorName: 'Тест Оператор',
          actorEmail: 'operator@arteks.net',
          realRole: 'okd',
          simulatedRole: 'okd',
          systemMode: 'live',
        },
        { items: parsed.items }
      ),
    PermissionError
  );

  const beforeSnap = await repo.getSnapshot();
  const oldMaterialsCount = beforeSnap.materials.length;
  const otherWhBalancesBefore = beforeSnap.inventory.filter((b) => b.warehouseId !== 'WH-CS');

  const res = await engine.importOpeningStock(ownerCtx(), {
    warehouseId: 'WH-CS',
    renameWarehouseTo: 'Централен склад Църна маца',
    items: parsed.items,
    sourceFileName: 'nalichnost.xlsx',
  });

  assert.equal(res.warehouseId, 'WH-CS');
  assert.equal(res.warehouseName, 'Централен склад Църна маца');
  assert.equal(res.stockedItems, 8);
  assert.equal(res.createdMaterials, 8);

  const afterSnap = await repo.getSnapshot();
  const csWh = afterSnap.warehouses.find((w) => w.id === 'WH-CS');
  assert.equal(csWh?.name, 'Централен склад Църна маца');

  // Старата номенклатура не е изтрита
  assert.equal(afterSnap.materials.length, oldMaterialsCount + 8);

  // В WH-CS остават само новите наличности (старите са занулени)
  const csPositive = afterSnap.inventory.filter((b) => b.warehouseId === 'WH-CS' && b.qty > 0);
  assert.equal(csPositive.length, 8);

  // Наличностите в другите складове не са пипани
  for (const prev of otherWhBalancesBefore) {
    const cur = afterSnap.inventory.find((b) => b.id === prev.id);
    assert.equal(cur?.qty, prev.qty);
  }

  // Баркодът на машината е записан в номенклатурата
  const pumpMat = afterSnap.materials.find((m) => m.barcode === '1320');
  assert.ok(pumpMat);
  assert.equal(pumpMat.itemKind, 'dma');

  // Повторно пускане не дублира артикулите и не удвоява количествата
  const res2 = await engine.importOpeningStock(ownerCtx(), {
    warehouseId: 'WH-CS',
    renameWarehouseTo: 'Централен склад Църна маца',
    items: parsed.items,
  });
  assert.equal(res2.createdMaterials, 0);
  assert.equal(res2.matchedMaterials, 8);
  const afterSnap2 = await repo.getSnapshot();
  assert.equal(afterSnap2.materials.length, afterSnap.materials.length);
  const pumpBal2 = afterSnap2.inventory.find(
    (b) => b.warehouseId === 'WH-CS' && b.materialId === pumpMat.id
  );
  assert.equal(pumpBal2?.qty, 1);
});
