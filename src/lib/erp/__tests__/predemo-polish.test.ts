import assert from 'node:assert/strict';
import test from 'node:test';
import * as XLSX from 'xlsx';
import { formatAuditEntryBg, fmtAuditActionBg, fmtAuditSummaryBg } from '../catalog';
import { ErpEngine } from '../engine';
import { matchOfferLineToCatalog } from '../offerMatcher';
import { InMemoryErpRepository } from '../repository';
import { buildDemoSeedState } from '../seed';
import type { ActorContext, RoleId } from '../types';
import {
  analyzeBulkImportRows,
  extractAct19SummaryMeta,
  extractCleanDocumentNumber,
  inferBulkTargetFromSheetName,
  parseUniversalDocumentBytes,
  resolveSiteAndWarehouseFromText,
  selectSheetFromParsedDoc,
} from '../universalDocReader';

function makeActor(role: RoleId, extra?: Partial<ActorContext>): ActorContext {
  return {
    actorId: `USR-PD-${role.toUpperCase()}`,
    actorName: `Тест ${role}`,
    actorEmail: `${role}@arteks.bg`,
    realRole: role,
    simulatedRole: role,
    systemMode: 'demo',
    ...extra,
  };
}

test('Pre-demo Polish 1: Strict SKU & technical spec catalog mapping (ARM-0001 Ф12 / ARM-0002 Ф16 never map to ARM-0004) + OBJ-003 / EIK extraction', () => {
  const seed = buildDemoSeedState(1);

  // 1) Explicit SKU code priority — 100% match with zero fuzzy override
  const mArm1Explicit = matchOfferLineToCatalog('Арматура B500B Ф12', seed, 'ARM-0001');
  assert.equal(mArm1Explicit.material?.code, 'ARM-0001');
  assert.equal(mArm1Explicit.material?.id, 'MAT-01');
  assert.equal(mArm1Explicit.confidence, 100);

  const mArm2Explicit = matchOfferLineToCatalog('Арматура B500B Ф16', seed, 'ARM-0002');
  assert.equal(mArm2Explicit.material?.code, 'ARM-0002');
  assert.equal(mArm2Explicit.material?.id, 'MAT-02');
  assert.equal(mArm2Explicit.confidence, 100);

  // 2) Even WITHOUT explicit SKU column, technical spec protection prevents Ф16 or B500B from ever mapping to ARM-0004 (B500C Ф12)
  const mArm1Text = matchOfferLineToCatalog('Арматура B500B Ф12 на пръти 12м', seed);
  assert.equal(mArm1Text.material?.code, 'ARM-0001');
  assert.notEqual(mArm1Text.material?.code, 'ARM-0004');

  const mArm2Text = matchOfferLineToCatalog('Арматура B500B Ф16 на пръти 12м', seed);
  assert.equal(mArm2Text.material?.code, 'ARM-0002');
  assert.notEqual(mArm2Text.material?.code, 'ARM-0004');
  assert.notEqual(mArm2Text.material?.code, 'ARM-0001');

  // Diameter conflict check: an unlisted diameter Ф20 with B500B must NOT map to Ф12 or Ф16!
  const mArm20 = matchOfferLineToCatalog('Арматура B500B Ф20', seed);
  assert.notEqual(mArm20.material?.code, 'ARM-0001');
  assert.notEqual(mArm20.material?.code, 'ARM-0002');
  assert.notEqual(mArm20.material?.code, 'ARM-0004');

  // 3) Auto-recognition of Site (OBJ-003 / Авигея / Avigeya) and Warehouse (WH-003)
  const siteFromBg = resolveSiteAndWarehouseFromText(
    'Доставка за обект Сграда Авигея (OBJ-003), склад WH-003',
    seed.sites,
    seed.warehouses
  );
  assert.equal(siteFromBg.matchedSite?.code, 'OBJ-003');
  assert.equal(siteFromBg.matchedSite?.id, 'SITE-AVIGEA');
  assert.equal(siteFromBg.matchedWarehouse?.code, 'WH-003');
  assert.equal(siteFromBg.matchedWarehouse?.id, 'WH-AVIGEA');

  const siteFromLatinFileName = resolveSiteAndWarehouseFromText(
    '05_Oferta_Skan_MetalInvest_Avigeya.jpg',
    seed.sites,
    seed.warehouses
  );
  assert.equal(siteFromLatinFileName.matchedSite?.code, 'OBJ-003');
  assert.equal(siteFromLatinFileName.matchedSite?.id, 'SITE-AVIGEA');
  assert.equal(siteFromLatinFileName.matchedWarehouse?.code, 'WH-003');

  // 4) EIK (9-digit number next to ЕИК) must NEVER be extracted as offer/invoice number
  const sampleOfferText =
    'ДОСТАВЧИК: Метал Инвест АД, ЕИК: 131445566, ДДС № BG131445566\nТЪРГОВСКА ОФЕРТА № ОФ-2026-088 за обект Сграда Авигея';
  const extractedNo = extractCleanDocumentNumber(sampleOfferText);
  assert.equal(extractedNo, 'ОФ-2026-088');

  const onlyEikText = 'Доставчик: Метал Инвест АД · ЕИК 131445566 · гр. София';
  assert.equal(extractCleanDocumentNumber(onlyEikText), undefined);
});

test('Pre-demo Polish 2: Multi-sheet Bulgarian Excel Bulk Import (7 KSS + 5 Materials -> 0 skipped) + Act 19 Excel deduction & OBJ-003 extraction', async () => {
  const repo = new InMemoryErpRepository(buildDemoSeedState(1));
  const engine = new ErpEngine(repo);
  const okd = makeActor('okd');
  const stateBefore = await repo.getSnapshot();

  // Build 2-sheet workbook simulating 08_KSS_i_Masov_Import_Avigeya.xlsx
  const wb = XLSX.utils.book_new();

  const kssSheetRows = [
    {
      'КСС Код': 'AVG-S01-01',
      Обект: 'OBJ-003',
      'Ниво / Етап': 'AVG-S01 · Сутерен к. -3.60',
      'Код артикул': 'ARM-0001',
      Наименование: 'Арматура B500B Ф12',
      'Основна мярка': 'т',
      'Лимит по КСС': 28.5,
      'Базова цена (€ без ДДС)': 890,
    },
    {
      'КСС Код': 'AVG-S01-02',
      Обект: 'OBJ-003',
      'Ниво / Етап': 'AVG-S01 · Сутерен к. -3.60',
      'Код артикул': 'ARM-0002',
      Наименование: 'Арматура B500B Ф16',
      'Основна мярка': 'т',
      'Лимит по КСС': 34.0,
      'Базова цена (€ без ДДС)': 885,
    },
    {
      'КСС Код': 'AVG-S01-03',
      Обект: 'OBJ-003',
      'Ниво / Етап': 'AVG-S01 · Сутерен к. -3.60',
      'Код артикул': 'BET-0001',
      Наименование: 'Бетон C25/30 за фундамент',
      'Основна мярка': 'м³',
      'Лимит по КСС': 420,
      'Базова цена (€ без ДДС)': 98,
    },
    {
      'КСС Код': 'AVG-P01-04',
      Обект: 'OBJ-003',
      'Ниво / Етап': 'AVG-P01 · Партер к. ±0.00',
      'Код артикул': 'STR-0009',
      Наименование: 'Битумна хидроизолация SBS 4.5 кг/м²',
      'Основна мярка': 'м²',
      'Лимит по КСС': 650,
      'Базова цена (€ без ДДС)': 8.4,
    },
    {
      'КСС Код': 'AVG-E02-05',
      Обект: 'OBJ-003',
      'Ниво / Етап': 'AVG-E02 · Етаж 2 к. +4.20',
      'Код артикул': 'STR-0007',
      Наименование: 'Керамични тухли Porotherm 25 N+F',
      'Основна мярка': 'бр.',
      'Лимит по КСС': 14000,
      'Базова цена (€ без ДДС)': 1.85,
    },
    {
      'КСС Код': 'AVG-E02-06',
      Обект: 'OBJ-003',
      'Ниво / Етап': 'AVG-E02 · Етаж 2 к. +4.20',
      'Код артикул': 'ELK-0001',
      Наименование: 'Кабел СВТ 3x2.5 мм²',
      'Основна мярка': 'м',
      'Лимит по КСС': 3200,
      'Базова цена (€ без ДДС)': 1.45,
    },
    {
      'КСС Код': 'AVG-FAS-07',
      Обект: 'OBJ-003',
      'Ниво / Етап': 'AVG-E03 · Фасада',
      'Код артикул': 'STR-0011',
      Наименование: 'Фасадна каменна вата 120 мм',
      'Основна мярка': 'м²',
      'Лимит по КСС': 1850,
      'Базова цена (€ без ДДС)': 16.9,
    },
  ];

  const materialSheetRows = [
    {
      Код: 'ARM-0091',
      Наименование: 'Арматура B500B Ф14 пръти 12м',
      Категория: 'Арматура',
      'Основна мярка': 'т',
      'Опаковка / Разфасовка': 'Връзка 2.0 т',
      'Базова цена (€ без ДДС)': 892.5,
      'Мин. наличност ЦС': 12,
      'Отговорен Баер': 'инж. П. Николов (Конструкции)',
    },
    {
      Код: 'ELK-0092',
      Наименование: 'Тръба гофрирана негорима Ф25 мм',
      Категория: 'Електро и кабели',
      'Основна мярка': 'м',
      'Опаковка / Разфасовка': 'Бухта 50 м',
      'Базова цена (€ без ДДС)': 0.68,
      'Мин. наличност ЦС': 800,
      'Отговорен Баер': 'инж. М. Стоянова (Електро)',
    },
    {
      Код: 'STR-0093',
      Наименование: 'Хидроизолационна лента за фуги 120 мм',
      Категория: 'Хидроизолации',
      'Основна мярка': 'м',
      'Опаковка / Разфасовка': 'Ролка 50 м',
      'Базова цена (€ без ДДС)': 3.4,
      'Мин. наличност ЦС': 150,
      'Отговорен Баер': 'инж. П. Николов (Конструкции)',
    },
    {
      Код: 'KRP-0094',
      Наименование: 'Сегментен анкерен болт M12x120 поцинкован',
      Категория: 'Крепежи',
      'Основна мярка': 'бр.',
      'Опаковка / Разфасовка': 'Кутия 50 бр.',
      'Базова цена (€ без ДДС)': 1.15,
      'Мин. наличност ЦС': 400,
      'Отговорен Баер': 'инж. М. Стоянова (Електро)',
    },
    {
      Код: 'KOF-0095',
      Наименование: 'Водоустойчив кофражен шперплат 21 мм бреза',
      Категория: 'Кофраж и скеле',
      'Основна мярка': 'лист',
      'Опаковка / Разфасовка': 'Палет 40 листа',
      'Базова цена (€ без ДДС)': 46.0,
      'Мин. наличност ЦС': 60,
      'Отговорен Баер': 'инж. П. Николов (Конструкции)',
    },
  ];

  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(kssSheetRows), 'КСС Авигея OBJ-003');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(materialSheetRows), 'Номенклатури за импорт');
  const xlsxBuf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });

  const parsedDoc = parseUniversalDocumentBytes({
    bytes: new Uint8Array(xlsxBuf),
    fileName: '08_KSS_i_Masov_Import_Avigeya.xlsx',
    catalogContext: {
      materials: stateBefore.materials,
      kssMappingRules: stateBefore.kssMappingRules,
      suppliers: stateBefore.suppliers,
      sites: stateBefore.sites,
    },
  });

  assert.equal(parsedDoc.sheets.length, 2);
  assert.equal(inferBulkTargetFromSheetName(parsedDoc.sheets[0].name, parsedDoc.sheets[0].headers), 'kss');
  assert.equal(inferBulkTargetFromSheetName(parsedDoc.sheets[1].name, parsedDoc.sheets[1].headers), 'materials');

  // Import Sheet 1 (KSS Avigeya OBJ-003) -> 7 imported, 0 skipped, target site auto-resolved to SITE-AVIGEA (OBJ-003)
  const sheet1Raw = parsedDoc.sheets[0].rawObjects as Array<Record<string, string | number>>;
  const kssPreview = analyzeBulkImportRows('kss', sheet1Raw, {
    sites: stateBefore.sites,
    warehouses: stateBefore.warehouses,
    fileName: parsedDoc.fileName,
    sheetTitle: parsedDoc.sheets[0].name,
  });
  assert.equal(kssPreview.resolvedSiteId, 'SITE-AVIGEA');
  assert.equal(kssPreview.validCount, 7);
  assert.equal(kssPreview.skippedCount, 0);

  const kssImportRes = await engine.importBulkData(okd, {
    target: 'kss',
    rows: sheet1Raw,
    sourceFileName: parsedDoc.fileName,
    sheetTitle: parsedDoc.sheets[0].name,
  });
  assert.equal(kssImportRes.importedCount, 7);
  assert.equal(kssImportRes.skippedCount, 0);

  // Switch to Sheet 2 (Номенклатури за импорт) -> 5 imported, 0 skipped
  const docSheet2 = selectSheetFromParsedDoc(parsedDoc, 1, {
    materials: stateBefore.materials,
    kssMappingRules: stateBefore.kssMappingRules,
  });
  const sheet2Raw = docSheet2.previewTable!.rawObjects as Array<Record<string, string | number>>;
  const matImportRes = await engine.importBulkData(okd, {
    target: 'materials',
    rows: sheet2Raw,
    sourceFileName: docSheet2.fileName,
    sheetTitle: docSheet2.previewTable!.title,
  });
  assert.equal(matImportRes.importedCount, 5);
  assert.equal(matImportRes.skippedCount, 0);

  const stateAfter = await repo.getSnapshot();
  const arm91 = stateAfter.materials.find((m) => m.code === 'ARM-0091');
  assert.ok(arm91, 'ARM-0091 must be created in catalog');
  assert.equal(arm91.category, 'rebar');
  assert.equal(arm91.packagingLabel, 'Връзка 2.0 т');
  assert.equal(arm91.unitPriceEur, 892.5);
  assert.equal(arm91.minStockAlert, 12);

  // Verify KSS rows for SITE-AVIGEA (OBJ-003) mapped ARM-0001 and ARM-0002 cleanly without ARM-0004 collision
  const obj3Kss = stateAfter.kssLimits.filter((k) => k.siteId === 'SITE-AVIGEA');
  const kssArm1 = obj3Kss.find((k) => k.wbsCode === 'AVG-S01-01');
  const kssArm2 = obj3Kss.find((k) => k.wbsCode === 'AVG-S01-02');
  assert.equal(kssArm1?.skuCode, 'ARM-0001');
  assert.equal(kssArm2?.skuCode, 'ARM-0002');

  // Bonus: Act 19 Excel extraction (09_Akt19_MonolitStroy_Avigeya.xlsx)
  const actWb = XLSX.utils.book_new();
  const actAoa = [
    ['ПРОТОКОЛ ОБРАЗЕЦ 19 · Обект: Сграда Авигея (OBJ-003) · Изпълнител: Монолит Строй ООД', '', '', '', ''],
    ['Позиция СМР', 'Мярка', 'Количество', 'Ед. цена €', 'Стойност €'],
    ['Кофраж и бетониране вертикали к. -3.60', 'м²', 280, 32.0, 8960],
    ['Монтаж на арматурна стомана B500B', 'т', 18.5, 290.0, 5365],
    ['Удръжка за материали от АРТЕКС', '', '', '', -1840.5],
    ['Възстановяване на аванс', '', '', '', -1200.0],
  ];
  XLSX.utils.book_append_sheet(actWb, XLSX.utils.aoa_to_sheet(actAoa), 'Акт 19');
  const actBuf = XLSX.write(actWb, { type: 'buffer', bookType: 'xlsx' });
  const parsedActDoc = parseUniversalDocumentBytes({
    bytes: new Uint8Array(actBuf),
    fileName: '09_Akt19_MonolitStroy_Avigeya.xlsx',
    catalogContext: { sites: stateAfter.sites, subcontractors: stateAfter.subcontractors },
  });
  const actMeta = extractAct19SummaryMeta(parsedActDoc, stateAfter.sites, '09_Akt19_MonolitStroy_Avigeya.xlsx');
  assert.equal(actMeta.siteId, 'SITE-AVIGEA');
  assert.equal(actMeta.materialsDeductedEur, 1840.5);
  assert.equal(actMeta.advanceRecoveryEur, 1200);
});

test('Pre-demo Polish 3: formatAuditEntryBg 100% Bulgarian translation (0 raw English action codes or key=value pairs)', () => {
  const kssUpdate = formatAuditEntryBg({
    action: 'UPDATE_KSS_LIMIT',
    entityType: 'kss',
    beforeSummary: 'limit=42.00, mode=hard',
    afterSummary: 'limit=49.92, mode=soft',
  });
  assert.equal(kssUpdate.actionBg, 'Промяна на КСС лимит');
  assert.equal(kssUpdate.afterBg, 'Лимит: 49.92, Режим: мек контрол');
  assert.equal(/limit=|mode=|UPDATE_/.test(kssUpdate.changeBg + kssUpdate.actionBg), false);

  const kssImport = formatAuditEntryBg({
    action: 'IMPORT_KSS_BASELINE_V1',
    entityType: 'kss',
    beforeSummary: 'none',
    afterSummary: 'version=v1, total=31, mapped=29, serviceSmr=0, unmapped=2',
  });
  assert.equal(kssImport.actionBg, 'Импорт на КСС (Базова версия 1)');
  assert.equal(
    /version=|total=|mapped=|serviceSmr=|unmapped=/i.test(kssImport.afterBg),
    false,
    `Unexpected English key in: ${kssImport.afterBg}`
  );
  assert.ok(kssImport.afterBg.includes('Версия: 1'));
  assert.ok(kssImport.afterBg.includes('Свързани: 29'));
  assert.ok(kssImport.afterBg.includes('Несвързани: 2'));

  assert.equal(fmtAuditActionBg('CREATE_INVOICE'), 'Създаване на фактура');
  assert.equal(fmtAuditActionBg('CONFIRM_DELIVERY'), 'Заприхождаване на доставка');

  // Verify every single audit entry in seed snapshot has 0 raw English keys or UPPER_SNAKE_CASE actions
  const seed = buildDemoSeedState(1);
  for (const log of seed.auditLogs) {
    const f = formatAuditEntryBg(log);
    assert.equal(
      /^[A-Z0-9_]+$/.test(f.actionBg),
      false,
      `Action code not translated: ${log.action} -> ${f.actionBg}`
    );
    assert.equal(
      /\b[a-zA-Z][a-zA-Z0-9_]*=/.test(f.changeBg),
      false,
      `Raw English key= left in summary: ${log.beforeSummary} / ${log.afterSummary} -> ${f.changeBg}`
    );
    assert.equal(fmtAuditSummaryBg(log.afterSummary).includes('='), false);
  }
});

test('Pre-demo Polish 4: Ramp real photo attachments preserved on submitRampDeliveryToOffice for OBJ-003 (SITE-AVIGEA)', async () => {
  const repo = new InMemoryErpRepository(buildDemoSeedState(1));
  const engine = new ErpEngine(repo);
  const storekeeper = makeActor('storekeeper');

  const sampleDataUrl = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/';
  const rampDel = await engine.submitRampDeliveryToOffice(storekeeper, {
    siteId: 'SITE-AVIGEA',
    toWarehouseId: 'WH-AVIGEA',
    supplierId: 'SUP-01',
    materialId: 'MAT-01',
    coarseSummary: '6 палета арматура Ф12 / Ф16 на рампа Авигея',
    coarseQty: 18.4,
    hasDamage: false,
    photoNames: ['stoka_armatura.jpg', 'faktura_metalinvest.jpg'],
    rampAttachments: [
      { name: 'stoka_armatura.jpg', url: sampleDataUrl, kind: 'goods' },
      { name: 'faktura_metalinvest.jpg', url: sampleDataUrl, kind: 'invoice' },
    ],
  });

  assert.equal(rampDel.siteId, 'SITE-AVIGEA');
  assert.equal(rampDel.status, 'pending_office');
  assert.equal(rampDel.rampAttachments?.length, 2);
  assert.equal(rampDel.rampAttachments?.[1].kind, 'invoice');
  assert.equal(rampDel.rampAttachments?.[1].url, sampleDataUrl);
});
