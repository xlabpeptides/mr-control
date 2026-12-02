import assert from 'node:assert/strict';
import test from 'node:test';
import { parseMsProjectXml } from '../../mppParser';
import { ErpEngine } from '../engine';
import {
  AVIGEA_NIVO_RAZBIVKA_DEMO_ROWS,
  AVIGEA_ORIGINAL_KSS_18_ROWS,
  AVIGEA_RAW_KSS_31_ROWS,
  AVIGEA_SITE_LEVELS,
  autoDistributeBySiteLevels,
  compute14DayScheduleRadar,
  convertParsedMppToScheduleInputs,
  evaluateRawKssRows,
  evaluateScheduleUnlockPhase,
  extractElevationsFromText,
  formatDualUnitConversion,
  normalizeScheduleTaskName,
  parseSmartKssSheet,
  summarizeLevelBreakdownByUnit,
} from '../kssMapping';
import { InMemoryErpRepository } from '../repository';
import { type ActorContext, type RoleId, ValidationError } from '../types';

function makeActor(role: RoleId): ActorContext {
  return {
    actorId: `TEST-${role}`,
    actorName: `Тест ${role.toUpperCase()}`,
    actorEmail: role === 'okd' ? 'evgeni.gelov@gmail.com' : `${role}@arteks.bg`,
    realRole: 'okd',
    simulatedRole: role,
    systemMode: 'demo',
  };
}

test('Phase 2.1: SITE-AVIGEA (19 levels, 27,190 m²) + Raw 31-row KSS import -> 29 auto-mapped, 2 in Mapping Queue (ZERO fallback to MAT-01), exact EUR & Versioning', async () => {
  const repo = new InMemoryErpRepository();
  const engine = new ErpEngine(repo);
  const okd = makeActor('okd');
  const tpo = makeActor('tpo');

  const initSnap = await repo.getSnapshot();
  // Verify SITE-AV01..03 and MAT-01..14 remain untouched alongside SITE-AVIGEA and MAT-15..41
  assert.ok(initSnap.sites.some((s) => s.id === 'SITE-AV01'));
  assert.ok(initSnap.sites.some((s) => s.id === 'SITE-AV02'));
  assert.ok(initSnap.sites.some((s) => s.id === 'SITE-AV03'));
  const avigea = initSnap.sites.find((s) => s.id === 'SITE-AVIGEA');
  assert.ok(avigea, 'SITE-AVIGEA must exist in seed');
  assert.equal(avigea.warehouseId, 'WH-AVIGEA');
  assert.equal(avigea.limitMode, 'soft');
  assert.equal(avigea.rzpSqm, 27190);
  assert.equal(avigea.levels?.length, 19, 'SITE-AVIGEA must have exactly 19 structured levels');
  const levelsRzpSum = (avigea.levels || []).reduce((s, l) => s + l.rzpSqm, 0);
  assert.equal(levelsRzpSum, 27190, 'Sum of 19 levels RZP must equal 27,190 m²');
  assert.equal(initSnap.materials.find((m) => m.id === 'MAT-01')?.unit, 'т');
  assert.ok(initSnap.materials.length >= 41, 'Extended nomenclature MAT-15..MAT-41 must be loaded');

  // Test smart header detection on a realistic sheet with 3 title/banner rows + footer row
  const sheetAoa: unknown[][] = [
    ['СУРОВО ПРОЕКТАНТСКО КСС — СГРАДА „АВИГЕЯ“ (БЕЗ SKU КОДОВЕ И БЕЗ ЦЕНИ!)'],
    ['Файл за демонстрация на живо'],
    [''],
    ['№', 'WBS Етап', 'Ниво / Кота', 'Проектна част', 'Описание на СМР / Материал (сурово от проектант)', 'Мярка', 'Количество (КСС)'],
    ...AVIGEA_RAW_KSS_31_ROWS.map((r) => [
      r.rowNo,
      r.wbsCode,
      r.levelLabel,
      r.discipline,
      r.rawDescription,
      r.rawUnit,
      r.rawQty,
    ]),
    ['', '', '', '', 'ОБЩО АВТОМАТИЧНО ОСТОЙНОСТЕНО КСС', '', 999999],
  ];
  const parsedSheet = parseSmartKssSheet(sheetAoa);
  assert.equal(parsedSheet.headerRowIndex, 3, 'Smart parser must detect header at row index 3, not 0');
  assert.equal(parsedSheet.rows.length, 31, 'Must parse all 31 data rows and skip banner & footer');

  // Import Baseline v1 at control date 2026-11-22
  const resV1 = await engine.importRawKssWithMapping(
    { ...tpo, idempotencyKey: 'P2-RAW-KSS-V1' },
    {
      siteId: 'SITE-AVIGEA',
      rows: parsedSheet.rows,
      sourceFileName: 'Avigea_Surowo_KSS_Bez_Ceni_i_SKU.xlsx',
      controlDateIso: '2026-11-22',
    }
  );

  assert.equal(resV1.importedCount, 31);
  assert.equal(resV1.mappedCount, 29, 'Exactly 29 rows must be auto-mapped');
  assert.equal(resV1.unmappedCount, 2, 'Exactly 2 VIP rows (parapet & heat pump) must enter Mapping Queue');
  assert.equal(resV1.revision.version, 1);
  assert.equal(resV1.revision.isBaseline, true);

  // Verify ZERO silent fallback to MAT-01 for the 2 unmapped rows
  const unmappedEval = resV1.report.rows.filter((r) => r.status === 'unmapped');
  assert.equal(unmappedEval.length, 2);
  assert.ok(unmappedEval.every((r) => r.materialId === '' && r.estimatedBudgetEur === 0));
  assert.ok(unmappedEval.some((r) => r.rawDescription.includes('парапет')));
  assert.ok(unmappedEval.some((r) => r.rawDescription.includes('Термопомпа')));

  // Verify exact EUR valuation for representative lines (including waste %)
  // Row 1: 320 m3 BET-0005 @ 88 EUR + 3% waste = 329.6 * 88 = 29,004.80 EUR
  const row1 = resV1.report.rows[0];
  assert.equal(row1.skuCode, 'BET-0005');
  assert.equal(row1.limitQtyWithWaste, 329.6);
  assert.equal(row1.estimatedBudgetEur, 29004.8);

  // Row 22: 3450 m2 plaster -> 3450 * 0.55 = 1897.5 bags MP75 (+6% = 2011.35) * 8.20 = 16,493.07 EUR
  const row22 = resV1.report.rows[21];
  assert.equal(row22.skuCode, 'STR-0014');
  assert.equal(row22.erpBaseQty, 1897.5);
  assert.equal(row22.limitQtyWithWaste, 2011.35);
  assert.equal(row22.estimatedBudgetEur, 16493.07);

  // Total live EUR budget across the 29 mapped rows must match exact formula sum
  const expectedBudget =
    Math.round(resV1.report.rows.reduce((s, r) => s + r.estimatedBudgetEur, 0) * 100) / 100;
  assert.equal(resV1.report.totalBudgetEur, expectedBudget);
  assert.ok(resV1.report.totalBudgetEur > 2_000_000, 'Live Avigea KSS valuation in EUR should exceed €2M');

  // Live resolve an unmapped VIP line (Heat pump) -> saves rule to dictionary & costs immediately!
  const snapAfterV1 = await repo.getSnapshot();
  const heatPumpKss = snapAfterV1.kssLimits.find(
    (k) => k.siteId === 'SITE-AVIGEA' && k.mappingStatus === 'unmapped' && (k.rawDescription || '').includes('Термопомпа')
  );
  assert.ok(heatPumpKss, 'Heat pump must sit in erp_kss with mappingStatus=unmapped');
  assert.equal(heatPumpKss.materialId, '', 'Unmapped line must NOT have MAT-01 fallback');

  const resolved = await engine.resolveUnmappedKssLine(okd, {
    kssId: heatPumpKss.id,
    mappingKind: 'service_smr',
    serviceUnitPriceEur: 6800,
    saveToDictionary: true,
    controlDateIso: '2026-11-22',
  });
  assert.equal(resolved.updatedLine.mappingStatus, 'service_smr');
  assert.equal(resolved.updatedLine.estimatedBudgetEur, 27200); // 4 * 6800 EUR
  assert.ok(resolved.createdRule, 'New rule must be saved into erp_kss_mappings');

  // Re-importing creates Revision v2 and now auto-maps 30 lines (heat pump remembered from dictionary!)
  const resV2 = await engine.importRawKssWithMapping(
    { ...tpo, idempotencyKey: 'P2-RAW-KSS-V2' },
    {
      siteId: 'SITE-AVIGEA',
      rows: parsedSheet.rows,
      sourceFileName: 'Avigea_Surowo_KSS_Rev2.xlsx',
      revisionNotes: 'Ревизия след добавяне на термопомпа в речника',
      controlDateIso: '2026-11-22',
    }
  );
  assert.equal(resV2.revision.version, 2);
  assert.equal(resV2.revision.isBaseline, false);
  assert.equal(resV2.mappedCount, 29);
  assert.equal(resV2.serviceSmrCount, 1);
  assert.equal(resV2.unmappedCount, 1, 'Only 1 unmapped line (parapet) remains once heat pump rule is learned');

  const snapAfterV2 = await repo.getSnapshot();
  assert.ok(snapAfterV2.auditLogs.some((a) => a.action === 'IMPORT_KSS_BASELINE_V1'));
  assert.ok(snapAfterV2.auditLogs.some((a) => a.action === 'CREATE_KSS_REVISION'));
  assert.ok(snapAfterV2.auditLogs.some((a) => a.action === 'RESOLVE_KSS_MAPPING'));
});

test('Phase 2.2: kg -> t conversion (421,467 kg -> 421.467 t), BOM breakdown (m² -> bags/bricks) & Original 18-row KSS smart header + service_smr', async () => {
  const repo = new InMemoryErpRepository();
  const snap = await repo.getSnapshot();

  // Simulate exact structure of КСС_Авигея_оригинал_demo.xlsx (title banner rows 0..6, header row 7, VAT footers)
  const originalAoa: unknown[][] = [
    ['', '', '', '', '', ''],
    ['Възложител: ', '', '', '', '', ''],
    ['Изпълнител: ', '', '', '', '', ''],
    ['Обект: Авигея', '', '', '', '', ''],
    ['', '', '', '', '', ''],
    ['', 'Количествено-стойностна сметка', '', '', '', ''],
    ['', '', '', '', '', ''],
    ['№', 'Вид СМР', 'М.Ед.', 'К-во', 'Ед.Цена', 'Обща Цена Без ДДС'],
    ['', '', '', '', '', ''],
    ...AVIGEA_ORIGINAL_KSS_18_ROWS.map((r) => [r.rowNo, r.rawDescription, r.rawUnit, r.rawQty, '', '']),
    ['', '', '', '', '', ''],
    ['Обща сума без ДДС:', '', '', '', '', ''],
    ['20% ДДС', '', '', '', '', ''],
    ['Обща сума с ДДС:', '', '', '', '', ''],
  ];

  const parsed = parseSmartKssSheet(originalAoa);
  assert.equal(parsed.headerRowIndex, 7, 'Must detect header at row index 7 in Original KSS');
  assert.equal(parsed.rows.length, 18, 'Must extract all 18 SMR/material lines and skip VAT footers');

  const report = evaluateRawKssRows(
    parsed.rows,
    snap.materials,
    snap.kssMappingRules || [],
    AVIGEA_SITE_LEVELS
  );

  // 1 excavation + 8 formwork = 9 service_smr; 1 C16/20 + 7 C30/37 + 1 rebar = 9 mapped; 0 unmapped
  assert.equal(report.serviceSmrCount, 9, 'Excavation and 8 formwork lines must classify as service_smr');
  assert.equal(report.mappedCount, 9, 'Concrete C16/20, C30/37 and Rebar B500 must classify as mapped');
  assert.equal(report.unmappedCount, 0);

  // Verify C16/20 concrete maps to BET-0006
  const c1620 = report.rows.find((r) => r.rawDescription.includes('С16/20'));
  assert.equal(c1620?.skuCode, 'BET-0006');

  // Verify Rebar B500: 421,467 kg -> 421.467 t (conversionFactor 0.001) + dual display
  const rebar = report.rows.find((r) => r.rawDescription.includes('Армировка B500'));
  assert.ok(rebar, 'Rebar B500 row must exist');
  assert.equal(rebar.status, 'mapped');
  assert.equal(rebar.isKgToTon, true);
  assert.equal(rebar.conversionFactor, 0.001);
  assert.equal(rebar.erpUnit, 'т');
  assert.equal(rebar.erpBaseQty, 421.467, '421,467 kg MUST convert strictly to 421.467 t');
  assert.equal(
    formatDualUnitConversion(rebar.rawQty, rebar.rawUnit, rebar.erpBaseQty, rebar.erpUnit),
    '421 467 кг → 421.47 т'
  );

  // Verify BOM breakdown: m² plaster -> bags Knauf MP75, m² masonry -> bricks Porotherm 25
  const bomCheck = evaluateRawKssRows(
    [
      { rowNo: 1, rawDescription: 'Машинна гипсова мазилка стени и тавани 15 мм', rawUnit: 'м²', rawQty: 1000 },
      { rowNo: 2, rawDescription: 'Тухлена зидария външни стени 25 см (Поротерм 25)', rawUnit: 'м²', rawQty: 100 },
    ],
    snap.materials,
    snap.kssMappingRules || []
  );
  assert.equal(bomCheck.rows[0].erpUnit, 'торба');
  assert.equal(bomCheck.rows[0].erpBaseQty, 550); // 1000 * 0.55
  assert.equal(bomCheck.rows[0].limitQtyWithWaste, 583); // 550 * 1.06
  assert.equal(bomCheck.rows[1].erpUnit, 'бр.');
  assert.equal(bomCheck.rows[1].erpBaseQty, 1070); // 100 * 10.7
});

test('Phase 2.3: Level regex matches BOTH "кота" and "к." without missing tasks + typo normalization ("пдложен", "асасньорна") + MS Project XML/MPP import', async () => {
  const sampleTaskNames = [
    { raw: 'Осигурен фронт за полагане на пдложен бетон', expectedElev: null, expectedNorm: 'Осигурен фронт за полагане на подложен бетон' },
    { raw: 'Полагане на добавка за кристализация в бетон за дъно асасньорна шахта', expectedElev: null, expectedNorm: 'Полагане на добавка за кристализация в бетон за дъно асансьорна шахта' },
    { raw: 'Кота -0,06', expectedElev: -0.06, expectedNorm: 'Кота -0,06' },
    { raw: 'Вертикали к. -0,06', expectedElev: -0.06, expectedNorm: 'Вертикали к. -0,06' },
    { raw: 'Плоча на кота -0,06', expectedElev: -0.06, expectedNorm: 'Плоча на кота -0,06' },
    { raw: 'Монтаж на армировка за вертикали до к. +3,10', expectedElev: 3.1, expectedNorm: 'Монтаж на армировка за вертикали до к. +3,10' },
    { raw: 'Направа на кофраж за бордове на к.+11.68', expectedElev: 11.68, expectedNorm: 'Направа на кофраж за бордове на к.+11.68' },
    { raw: 'Направа на кофраж за плоча на к.+14,54', expectedElev: 14.54, expectedNorm: 'Направа на кофраж за плоча на к.+14,54' },
    { raw: 'Груб строеж кота ±0.00 (Партер - Търговски)', expectedElev: 0, expectedNorm: 'Груб строеж кота ±0.00 (Партер - Търговски)' },
  ];

  for (const tc of sampleTaskNames) {
    assert.equal(normalizeScheduleTaskName(tc.raw), tc.expectedNorm);
    const extracted = extractElevationsFromText(tc.raw);
    if (tc.expectedElev === null) {
      assert.equal(extracted.length, 0);
    } else {
      assert.ok(extracted.length >= 1, `Failed to extract elevation from "${tc.raw}"`);
      assert.equal(extracted[0].elevationM, tc.expectedElev, `Wrong elevation for "${tc.raw}"`);
    }
  }

  // Range with two "к." tokens: "к. +4.20 до к. +46.20"
  const rangeElevs = extractElevationsFromText('к. +4.20 до к. +46.20 (Ет. 2–16)');
  assert.equal(rangeElevs.length, 2);
  assert.equal(rangeElevs[0].elevationM, 4.2);
  assert.equal(rangeElevs[1].elevationM, 46.2);

  // MS Project XML schedule parsing -> importLinearSchedule
  const msProjectXml = `<?xml version="1.0" encoding="UTF-8"?>
  <Project>
    <Name>Авигея_график_demo</Name>
    <StartDate>2026-10-01T08:00:00</StartDate>
    <FinishDate>2027-06-04T17:00:00</FinishDate>
    <Tasks>
      <Task><UID>0</UID><ID>0</ID><Name>Жилищна сграда</Name><OutlineLevel>0</OutlineLevel><Summary>1</Summary><Start>2026-10-01T08:00:00</Start><Finish>2027-06-04T17:00:00</Finish></Task>
      <Task><UID>1</UID><ID>1</ID><Name>Полагане на пдложен бетон</Name><OutlineLevel>1</OutlineLevel><Start>2026-10-01T08:00:00</Start><Finish>2026-10-02T17:00:00</Finish></Task>
      <Task><UID>2</UID><ID>2</ID><Name>Вертикали к. -0,06 и асасньорна шахта</Name><OutlineLevel>1</OutlineLevel><Start>2026-10-21T08:00:00</Start><Finish>2026-11-05T17:00:00</Finish></Task>
      <Task><UID>3</UID><ID>3</ID><Name>Плоча на кота +3,10</Name><OutlineLevel>1</OutlineLevel><Start>2026-11-28T08:00:00</Start><Finish>2026-12-17T17:00:00</Finish></Task>
      <Task><UID>4</UID><ID>4</ID><Name>Бордове на к.+14.54</Name><OutlineLevel>1</OutlineLevel><Start>2027-04-07T08:00:00</Start><Finish>2027-04-12T17:00:00</Finish></Task>
    </Tasks>
  </Project>`;
  const parsedXml = parseMsProjectXml(msProjectXml, 'Авигея_график_demo.xml');
  const stageInputs = convertParsedMppToScheduleInputs(parsedXml, AVIGEA_SITE_LEVELS);
  assert.equal(stageInputs.length, 4);
  assert.ok(stageInputs[0].name.includes('подложен'), 'Typo пдложен must be normalized');
  assert.ok(stageInputs[1].name.includes('асансьорна'), 'Typo асасньорна must be normalized');

  const repo = new InMemoryErpRepository();
  const engine = new ErpEngine(repo);
  const schedRes = await engine.importLinearSchedule(makeActor('tpo'), {
    siteId: 'SITE-AVIGEA',
    stages: stageInputs,
    controlDateIso: '2026-11-22',
    sourceFileName: 'Авигея_график_demo.xml',
  });
  assert.equal(schedRes.importedStages.length, 4);
  assert.equal(schedRes.importedStages[1].elevationM, -0.06);
  assert.equal(schedRes.importedStages[2].elevationM, 3.1);
  assert.equal(schedRes.importedStages[3].elevationM, 14.54);
  assert.equal(schedRes.importedStages[2].unlockPhase, 'upcoming_14d_unlocked');
  assert.equal(schedRes.importedStages[3].unlockPhase, 'future_locked');
});

test('Phase 2.4: Nivo_Razbivka distinguishes Empty (ready for Auto-RZP) vs Partial mismatch error + NO mixed-unit summing', async () => {
  const summary = summarizeLevelBreakdownByUnit(AVIGEA_NIVO_RAZBIVKA_DEMO_ROWS);

  assert.equal(summary.okCount, 2);
  assert.equal(summary.emptyReadyCount, 1);
  assert.equal(summary.mismatchErrorCount, 1);
  assert.equal(summary.hasBlockingErrors, true);

  // Row 2 (plaster 10350 m²): Empty -> NOT an error, ready for Auto-RZP
  const emptyRow = summary.validatedRows[1];
  assert.equal(emptyRow.status, 'empty_ready');
  assert.equal(emptyRow.isBlockingError, false);
  assert.equal(emptyRow.readyForAutoRzp, true);

  // Auto-distribute Row 2 by RZP across 19 levels -> sums to exactly 10,350 m²
  const autoDist = autoDistributeBySiteLevels(10350, AVIGEA_SITE_LEVELS, 'rzpSqm');
  assert.equal(Object.keys(autoDist).length, 19);
  const autoSum = Math.round(Object.values(autoDist).reduce((s, v) => s + v, 0) * 100) / 100;
  assert.equal(autoSum, 10350);

  // Row 3 (bricks 2859 m², only 953 + 953 = 1906 filled): Blocking error with diff = -953
  const mismatchRow = summary.validatedRows[2];
  assert.equal(mismatchRow.status, 'mismatch_error');
  assert.equal(mismatchRow.isBlockingError, true);
  assert.equal(mismatchRow.diff, -953);

  // Verify strictly unit-grouped summaries (м³, м², кг NEVER summed into one mixed number!)
  assert.deepEqual(Object.keys(summary.byUnit).sort(), ['кг', 'м²', 'м³']);
  assert.equal(summary.byUnit['м³'].totalKssQty, 2275);
  assert.equal(summary.byUnit['м²'].totalKssQty, 13209); // 10350 + 2859
  assert.equal(summary.byUnit['кг'].totalKssQty, 143760);

  // Engine rejects partial mismatch distribution with ValidationError, accepts autoByRzp
  const repo = new InMemoryErpRepository();
  const engine = new ErpEngine(repo);
  const tpo = makeActor('tpo');
  await engine.importRawKssWithMapping(tpo, {
    siteId: 'SITE-AVIGEA',
    rows: AVIGEA_RAW_KSS_31_ROWS.slice(0, 2),
    controlDateIso: '2026-11-22',
  });
  const snap = await repo.getSnapshot();
  const kssLine = snap.kssLimits.find((k) => k.siteId === 'SITE-AVIGEA')!;

  await assert.rejects(
    engine.applyKssLevelDistribution(tpo, {
      kssId: kssLine.id,
      distribution: { 'AVG-S01': 100 }, // partial != 320
    }),
    ValidationError
  );

  const autoApplied = await engine.applyKssLevelDistribution(tpo, {
    kssId: kssLine.id,
    autoByRzp: true,
    basis: 'rzpSqm',
  });
  const distSum =
    Math.round(Object.values(autoApplied.levelDistribution || {}).reduce((s, v) => s + v, 0) * 100) /
    100;
  assert.equal(distSum, 320);
});

test('Phase 2.5: Phased KSS locking (>14d future stages locked, NOT 100% unlocked on import), 14-day radar with Free Buffer check, Soft/Hard enforcement', async () => {
  const repo = new InMemoryErpRepository();
  const engine = new ErpEngine(repo);
  const tpo = makeActor('tpo');
  const storekeeper = makeActor('storekeeper');

  // Verify pure phase evaluator across all 4 states for control date 2026-11-22
  assert.equal(
    evaluateScheduleUnlockPhase('2026-10-01', '2026-11-10', '2026-11-22').unlockPhase,
    'completed_unlocked'
  );
  assert.equal(
    evaluateScheduleUnlockPhase('2026-11-11', '2026-11-28', '2026-11-22').unlockPhase,
    'active_unlocked'
  );
  const up14 = evaluateScheduleUnlockPhase('2026-11-29', '2026-12-23', '2026-11-22');
  assert.equal(up14.unlockPhase, 'upcoming_14d_unlocked');
  assert.equal(up14.unlockPct, 100);
  assert.equal(up14.triggerRadar, true);
  assert.equal(up14.daysUntilStart, 7);

  const future = evaluateScheduleUnlockPhase('2027-01-05', '2027-06-04', '2026-11-22');
  assert.equal(future.unlockPhase, 'future_locked');
  assert.equal(future.unlockPct, 0);
  assert.equal(future.triggerRadar, false);

  // Import raw 31-row KSS at control date 2026-11-22
  const kssRes = await engine.importRawKssWithMapping(
    { ...tpo, idempotencyKey: 'P2-PHASE-LOCK-KSS' },
    {
      siteId: 'SITE-AVIGEA',
      rows: AVIGEA_RAW_KSS_31_ROWS,
      controlDateIso: '2026-11-22',
    }
  );
  assert.ok(kssRes.unlockedCount > 0, 'Completed/active/<=14d rows must be unlocked');
  assert.ok(kssRes.lockedCount > 0, 'Future >14d rows must remain LOCKED (not 100% unlocked!)');

  const snap = await repo.getSnapshot();
  // Row 1 (AVG-S01-GRB, completed 2026-11-10) -> unlocked
  const kssS01 = snap.kssLimits.find((k) => k.siteId === 'SITE-AVIGEA' && k.wbsCode === 'AVG-S01-GRB');
  assert.equal(kssS01?.unlockPhase, 'completed_unlocked');
  assert.equal(kssS01?.unlockedQty, kssS01?.limitQty);

  // Row 8 (AVG-P01-GRB, starts 2026-11-29 = +7 days) -> upcoming_14d_unlocked + triggers 14-day radar
  const kssP01Rebar = snap.kssLimits.find(
    (k) => k.siteId === 'SITE-AVIGEA' && k.wbsCode === 'AVG-P01-GRB' && k.skuCode === 'ARM-0004'
  );
  assert.equal(kssP01Rebar?.unlockPhase, 'upcoming_14d_unlocked');
  assert.equal(kssP01Rebar?.unlockedQty, kssP01Rebar?.limitQty);

  // Row 14 (AVG-E02-ZID, starts 2027-02-15 = +85 days > 14) -> future_locked with unlockedQty === 0!
  const kssFutureSoft = snap.kssLimits.find(
    (k) => k.siteId === 'SITE-AVIGEA' && k.wbsCode === 'AVG-E02-ZID' && k.skuCode === 'STR-0006'
  );
  assert.equal(kssFutureSoft?.unlockPhase, 'future_locked');
  assert.equal(kssFutureSoft?.unlockedQty, 0, 'Future stage >14d MUST be locked (unlockedQty = 0)');
  assert.equal(kssFutureSoft?.limitMode, 'soft');

  // 14-day radar at control date 2026-11-22 picks up AVG-P01-GRB and detects Free Buffer (WH-BUF has 12.5 t MAT-20!)
  const radar = compute14DayScheduleRadar(snap, 'SITE-AVIGEA', '2026-11-22', 14);
  assert.equal(radar.length, 1);
  assert.equal(radar[0].wbsCode, 'AVG-P01-GRB');
  assert.equal(radar[0].daysUntilStart, 7);
  const rebarAlert = radar[0].materials.find((m) => m.materialId === 'MAT-20');
  assert.ok(rebarAlert, 'Radar must include linked KSS material MAT-20 (ARM-B500-F12)');
  assert.equal(rebarAlert?.freeBufferAvailableQty, 12.5);
  assert.equal(rebarAlert?.useFreeBufferFirst, true);

  // Soft mode issue on locked future stage (MAT-23 ZID-WBG-25, WH-AVIGEA has 2400 pcs):
  // warns AND records ISSUE_MATERIAL_LOCKED_STAGE_SOFT in erp_audit!
  const softIssue = await engine.issueMaterial(
    { ...storekeeper, idempotencyKey: 'P2-SOFT-LOCKED-ISSUE' },
    {
      siteId: 'SITE-AVIGEA',
      warehouseId: 'WH-AVIGEA',
      brigadeId: 'BRG-AVIGEA-01',
      materialId: 'MAT-23',
      quantity: 100,
      reason: 'Ранно изписване по бъдещ етап в Soft режим',
    }
  );
  assert.ok(softIssue.kssWarning?.includes('ЗАКЛЮЧЕН'), 'Soft mode must warn on locked future stage');
  const snapAfterSoft = await repo.getSnapshot();
  assert.ok(
    snapAfterSoft.auditLogs.some(
      (a) => a.entityId === softIssue.movement.id && a.action === 'ISSUE_MATERIAL_LOCKED_STAGE_SOFT'
    ),
    'Soft override on locked stage must be logged in erp_audit'
  );

  // Hard mode issue on locked future stage -> BLOCKED with ValidationError until OKD approves!
  // Switch MAT-23 KSS line to hard mode to verify hard lock enforcement
  await engine.updateKssLimit(makeActor('okd'), {
    kssId: kssFutureSoft!.id,
    limitQty: kssFutureSoft!.limitQty,
    limitMode: 'hard',
  });
  await assert.rejects(
    engine.issueMaterial(
      { ...storekeeper, idempotencyKey: 'P2-HARD-LOCKED-ISSUE' },
      {
        siteId: 'SITE-AVIGEA',
        warehouseId: 'WH-AVIGEA',
        brigadeId: 'BRG-AVIGEA-01',
        materialId: 'MAT-23',
        quantity: 50,
        reason: 'Опит за изписване по заключен Hard етап',
      }
    ),
    ValidationError
  );
});
