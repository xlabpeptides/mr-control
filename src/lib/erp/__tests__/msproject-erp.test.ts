import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import * as LegacyMpp from '../../mppParser';
import { computeSubItemBadge, MENU_BY_ROLE } from '../catalog';
import { ErpEngine } from '../engine';
import { compute14DayScheduleRadar } from '../kssMapping';
import {
  buildAvigeaDemoMsProjectSchedule,
  buildScheduleStagesFromMsProject,
  computeScheduleTaskStatusMap,
  computeTodayScrollPosition,
  deleteErpMsProjectSchedule,
  filterScheduleTasks,
  getScheduleGanttPermissions,
  loadErpMsProjectSchedules,
  MS_PER_DAY,
  parseMsProjectXml,
  saveErpMsProjectSchedule,
  scheduleProgressKey,
} from '../msProjectParser';
import { InMemoryErpRepository } from '../repository';
import { buildDemoSeedState } from '../seed';
import { PermissionError, type ActorContext, type MenuRootItem, type RoleId } from '../types';

function makeActor(role: RoleId, extra?: Partial<ActorContext>): ActorContext {
  return {
    actorId: `USR-MS-${role.toUpperCase()}`,
    actorName: `Тест ${role}`,
    actorEmail: `${role}@arteks.bg`,
    realRole: role,
    simulatedRole: role,
    systemMode: 'demo',
    ...extra,
  };
}

test('MSProject ERP 1: XML %Complete + WBS + ре-експорт mppParser.ts + IndexedDB fallback persistence', async () => {
  assert.equal(typeof LegacyMpp.parseMppBuffer, 'function');
  assert.equal(typeof LegacyMpp.parseMsProjectXml, 'function');
  assert.equal(typeof LegacyMpp.parseScheduleFile, 'function');

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
  <Project xmlns="http://schemas.microsoft.com/project">
    <Name>Сграда Авигея · Етап Сутерен</Name>
    <StartDate>2026-10-01T08:00:00</StartDate>
    <FinishDate>2026-10-30T17:00:00</FinishDate>
    <Tasks>
      <Task>
        <UID>0</UID><ID>0</ID><Name>Сграда Авигея · Етап Сутерен</Name><OutlineLevel>0</OutlineLevel>
        <Summary>1</Summary><Duration>PT160H0M0S</Duration>
        <Start>2026-10-01T08:00:00</Start><Finish>2026-10-30T17:00:00</Finish>
      </Task>
      <Task>
        <UID>10</UID><ID>1</ID><Name>Сутерен к. -3.60</Name><OutlineLevel>1</OutlineLevel>
        <Summary>1</Summary><Duration>PT80H0M0S</Duration>
        <Start>2026-10-01T08:00:00</Start><Finish>2026-10-14T17:00:00</Finish>
      </Task>
      <Task>
        <UID>11</UID><ID>2</ID><Name>Изкоп и укрепване</Name><OutlineLevel>2</OutlineLevel>
        <Summary>0</Summary><Critical>1</Critical><Duration>PT40H0M0S</Duration><PercentComplete>100</PercentComplete>
        <Start>2026-10-01T08:00:00</Start><Finish>2026-10-07T17:00:00</Finish>
      </Task>
      <Task>
        <UID>12</UID><ID>3</ID><Name>Фундаментна плоча к. -3.60</Name><OutlineLevel>2</OutlineLevel>
        <Summary>0</Summary><Critical>1</Critical><Duration>PT40H0M0S</Duration><PercentComplete>50</PercentComplete>
        <Start>2026-10-08T08:00:00</Start><Finish>2026-10-14T17:00:00</Finish>
        <PredecessorLink><PredecessorUID>11</PredecessorUID><Type>1</Type></PredecessorLink>
      </Task>
    </Tasks>
  </Project>`;

  const parsed = parseMsProjectXml(xml, 'avigea_suteren.xml');
  assert.equal(parsed.projectName, 'Сграда Авигея · Етап Сутерен');
  assert.equal(parsed.taskCount, 3);
  assert.equal(parsed.tasks[1].percentComplete, 100);
  assert.equal(parsed.tasks[2].percentComplete, 50);
  assert.equal(parsed.tasks[0].percentComplete, 75, 'Summary етапът трябва да изчисли среднопретеглен % от децата');
  assert.deepEqual(parsed.tasks[2].predecessors, [{ predUid: 11, predTaskNumber: 2, type: 'FS' }]);

  // Safe IndexedDB/Node fallback roundtrip
  const demo = buildAvigeaDemoMsProjectSchedule(new Date(2026, 10, 24));
  const customRec = { ...demo, id: 'SCH-TEST-NODE', isDemoSeed: false };
  await saveErpMsProjectSchedule(customRec);
  const loaded = await loadErpMsProjectSchedules();
  assert.ok(loaded.some((r) => r.id === 'SCH-TEST-NODE'));
  await deleteErpMsProjectSchedule('SCH-TEST-NODE');
  const afterDel = await loadErpMsProjectSchedules();
  assert.equal(afterDel.some((r) => r.id === 'SCH-TEST-NODE'), false);
});

test('MSProject ERP 2: Автоматичен фокус на текущата дата (ДНЕС ~27% отляво) + fallback при архивен график', () => {
  const fixedToday = new Date(2026, 10, 24, 12, 0, 0); // 24.11.2026 локална дата
  const avigea = buildAvigeaDemoMsProjectSchedule(fixedToday);

  const minMs = Date.UTC(2026, 9, 1); // 01.10.2026
  const maxMs = Date.UTC(2027, 2, 15);
  const pxPerDay = 15;
  const viewportWidth = 1000;

  const inRangeRes = computeTodayScrollPosition({
    timelineStartMs: minMs,
    timelineEndMs: maxMs,
    pxPerDay,
    viewportWidth,
    tasks: avigea.tasks,
    nowDate: fixedToday,
  });

  assert.equal(inRangeRes.inRange, true);
  assert.equal(inRangeRes.focusedOnToday, true);
  assert.ok(inRangeRes.todayX !== null);
  // Проверяваме че линията ДНЕС застава на ~27% (25-30%) от левия край
  const visualLeftOffset = (inRangeRes.todayX as number) - inRangeRes.scrollLeft;
  const ratio = visualLeftOffset / viewportWidth;
  assert.ok(
    ratio >= 0.24 && ratio <= 0.31,
    `Очаквахме линията ДНЕС да е на ~25-30% отляво, получено: ${(ratio * 100).toFixed(1)}%`
  );

  // Извън обхват (архивен график от 2022 г.) -> fallback към първата активна/критична задача
  const archiveXml = parseMsProjectXml(`<?xml version="1.0" encoding="UTF-8"?>
  <Project xmlns="http://schemas.microsoft.com/project">
    <Name>Архивен проект 2022</Name>
    <Tasks>
      <Task><UID>1</UID><ID>1</ID><Name>Завършена задача</Name><OutlineLevel>1</OutlineLevel><Summary>0</Summary><PercentComplete>100</PercentComplete><Duration>PT40H0M0S</Duration><Start>2022-03-01T08:00:00</Start><Finish>2022-03-07T17:00:00</Finish></Task>
      <Task><UID>2</UID><ID>2</ID><Name>Критична оставаща задача</Name><OutlineLevel>1</OutlineLevel><Summary>0</Summary><Critical>1</Critical><PercentComplete>40</PercentComplete><Duration>PT80H0M0S</Duration><Start>2022-04-01T08:00:00</Start><Finish>2022-04-14T17:00:00</Finish></Task>
    </Tasks>
  </Project>`);

  const outOfRangeRes = computeTodayScrollPosition({
    timelineStartMs: Date.UTC(2022, 1, 20),
    timelineEndMs: Date.UTC(2022, 4, 1),
    pxPerDay: 15,
    viewportWidth: 900,
    tasks: archiveXml.tasks,
    nowDate: fixedToday,
  });

  assert.equal(outOfRangeRes.inRange, false);
  assert.equal(outOfRangeRes.todayX, null);
  assert.equal(outOfRangeRes.focusedOnToday, false);
  assert.equal(outOfRangeRes.fallbackTaskUid, 2, 'Fallback трябва да избере първата активна критична задача');
});

test('MSProject ERP 3: 5-те умни ТР филтъра за График Авигея (OBJ-003) запазват WBS йерархията', () => {
  const fixedToday = new Date(2026, 10, 24, 12, 0, 0);
  const demo = buildAvigeaDemoMsProjectSchedule(fixedToday);
  assert.equal(demo.siteId, 'SITE-AVIGEA');
  assert.equal(demo.siteCode, 'OBJ-003');

  const statusMap = computeScheduleTaskStatusMap(demo.tasks, demo.id, {}, fixedToday);
  assert.ok(statusMap.size === demo.taskCount);

  const allTasks = filterScheduleTasks(demo.tasks, {
    scheduleId: demo.id,
    quickFilter: 'all',
    nowDate: fixedToday,
  });
  assert.equal(allTasks.length, demo.taskCount);

  const activeWeek = filterScheduleTasks(demo.tasks, {
    scheduleId: demo.id,
    quickFilter: 'active_week',
    nowDate: fixedToday,
  });
  assert.ok(activeWeek.some((t) => !t.isSummary && statusMap.get(t.uniqueId)?.isActiveThisWeek));
  assert.ok(activeWeek.some((t) => t.isSummary), 'Родителската WBS група трябва да остане за йерархия');

  const next14 = filterScheduleTasks(demo.tasks, {
    scheduleId: demo.id,
    quickFilter: 'next_14d',
    nowDate: fixedToday,
  });
  assert.ok(next14.some((t) => !t.isSummary && statusMap.get(t.uniqueId)?.isNext14Days));

  const atRisk = filterScheduleTasks(demo.tasks, {
    scheduleId: demo.id,
    quickFilter: 'at_risk',
    nowDate: fixedToday,
  });
  // Хидроизолация к. -3.60 (finish -2d, 70%) и Вертикални шайби к. ±0.00 (start -1d, 0%) са в риск
  assert.ok(atRisk.some((t) => t.uniqueId === 104), 'Просрочена задача < 100% трябва да попадне във В риск');
  assert.ok(atRisk.some((t) => t.uniqueId === 202), 'Нестартирана задача до днес с 0% трябва да попадне във В риск');

  const criticalOnly = filterScheduleTasks(demo.tasks, {
    scheduleId: demo.id,
    quickFilter: 'critical',
    nowDate: fixedToday,
  });
  assert.ok(criticalOnly.filter((t) => !t.isSummary).every((t) => t.isCritical));
});

test('MSProject ERP 4: Синхронизация на График Авигея (OBJ-003) с 14-дневния радар и баджа [N] в менюто', async () => {
  const fixedToday = new Date(2026, 10, 24, 12, 0, 0);
  const demo = buildAvigeaDemoMsProjectSchedule(fixedToday);
  const controlIso = '2026-11-24';

  const seed = buildDemoSeedState(1);
  const repo = new InMemoryErpRepository(seed);
  const engine = new ErpEngine(repo);
  const tpo = makeActor('tpo', { idempotencyKey: 'MSPROJ-SYNC-OBJ003' });

  const stageRows = buildScheduleStagesFromMsProject(demo, {}, fixedToday);
  assert.ok(stageRows.length >= 10);

  const syncRes = await engine.importLinearSchedule(tpo, {
    siteId: 'SITE-AVIGEA',
    stages: stageRows,
    sourceFileName: demo.fileName,
    controlDateIso: controlIso,
    horizonDays: 14,
  });

  assert.equal(syncRes.importedStages.length, stageRows.length);
  const snap = await repo.getSnapshot();

  // Поне 1 просрочен етап от демото увеличава баджа на sch_timeline за SITE-AVIGEA
  const badgeAvigea = computeSubItemBadge('sch_timeline', snap, 'SITE-AVIGEA');
  assert.ok(
    badgeAvigea.count >= 1 && badgeAvigea.alert,
    'Просрочените етапи от MS Project трябва да захранват баджа [N] на Линеен график'
  );

  // 14-дневният радар трябва да разпознае поне 1 предстоящ етап с обвързани КСС позиции за Авигея
  const radar = compute14DayScheduleRadar(snap, 'SITE-AVIGEA', controlIso, 14);
  assert.ok(
    radar.length >= 1,
    `Очакваха се предстоящи етапи в 14-дневния радар за SITE-AVIGEA, намерени: ${radar.length}`
  );
  assert.ok(
    Math.floor((new Date('2026-12-08').getTime() - new Date(controlIso).getTime()) / MS_PER_DAY) <= 14
  );
});

test('MSProject ERP 5: RBAC права (okd/tpo/site_manager vs ceo/buyer) и Полеви отчет с одит UPDATE_SCHEDULE_PROGRESS', async () => {
  const seed = buildDemoSeedState(1);
  const repo = new InMemoryErpRepository(seed);
  const engine = new ErpEngine(repo);

  const okd = makeActor('okd', { simulatedRole: 'okd' });
  const tpo = makeActor('tpo');
  const ceo = makeActor('ceo');
  const buyer = makeActor('buyer');
  // USR-08 в seed.ts е site_manager, заключен към SITE-AV01
  const pmAv01 = makeActor('site_manager', { actorEmail: 'p.vasilev@arteks.bg', actorName: 'инж. Петър Василев' });

  // Матрица на правата в Gantt
  const permOkd = getScheduleGanttPermissions(okd, 'SITE-AVIGEA', null, seed.settings);
  const permTpo = getScheduleGanttPermissions(tpo, 'SITE-AVIGEA', null, seed.settings);
  const permPmOwn = getScheduleGanttPermissions(pmAv01, 'SITE-AV01', 'SITE-AV01', seed.settings);
  const permPmOther = getScheduleGanttPermissions(pmAv01, 'SITE-AVIGEA', 'SITE-AV01', seed.settings);
  const permCeo = getScheduleGanttPermissions(ceo, 'SITE-AVIGEA', null, seed.settings);
  const permBuyer = getScheduleGanttPermissions(buyer, 'SITE-AVIGEA', null, seed.settings);

  assert.equal(permOkd.canUploadOrDelete, true);
  assert.equal(permTpo.canReportProgress, true);
  assert.equal(permPmOwn.canUploadOrDelete, true);
  assert.equal(permPmOwn.canReportProgress, true);
  assert.equal(permPmOther.canUploadOrDelete, false, 'ТР не може да качва/отчита за чужд обект');
  assert.equal(permPmOther.canReportProgress, false);

  assert.equal(permCeo.canView, true);
  assert.equal(permCeo.canUploadOrDelete, false);
  assert.equal(permCeo.canReportProgress, false);
  assert.equal(permCeo.canCreateRequest, false);

  assert.equal(permBuyer.canView, true);
  assert.equal(permBuyer.canUploadOrDelete, false);
  assert.equal(permBuyer.canReportProgress, false);
  assert.equal(permBuyer.canCreateRequest, true, 'Баерът трябва да може да пуска заявка от задача');

  // buyer трябва да има директен достъп в MENU_BY_ROLE
  const buyerTabs = MENU_BY_ROLE.buyer
    .filter((e): e is MenuRootItem => typeof e !== 'string')
    .map((r) => r.targetTab);
  assert.ok(buyerTabs.includes('sch_timeline'), 'MENU_BY_ROLE.buyer трябва да включва sch_timeline');

  // Забрана за ceo и buyer при опит за запис на прогрес през engine
  await assert.rejects(
    engine.recordScheduleTaskProgress(ceo, {
      scheduleId: 'SCH-MPP-AVIGEA-DEMO',
      siteId: 'SITE-AVIGEA',
      taskUid: 201,
      taskWbs: '2.1',
      taskName: 'Кофраж кота ±0.00',
      percentComplete: 80,
    }),
    PermissionError
  );
  await assert.rejects(
    engine.recordScheduleTaskProgress(buyer, {
      scheduleId: 'SCH-MPP-AVIGEA-DEMO',
      siteId: 'SITE-AVIGEA',
      taskUid: 201,
      taskWbs: '2.1',
      taskName: 'Кофраж кота ±0.00',
      percentComplete: 80,
    }),
    PermissionError
  );
  // site_manager за SITE-AV01 е блокиран на SITE-AVIGEA
  await assert.rejects(
    engine.recordScheduleTaskProgress(pmAv01, {
      scheduleId: 'SCH-MPP-AVIGEA-DEMO',
      siteId: 'SITE-AVIGEA',
      taskUid: 201,
      taskWbs: '2.1',
      taskName: 'Кофраж кота ±0.00',
      percentComplete: 80,
    }),
    PermissionError
  );

  // ТПО записва полеви отчет -> запазва се в settings.scheduleTaskProgress и в auditLogs
  const res = await engine.recordScheduleTaskProgress(
    { ...tpo, idempotencyKey: 'MSPROJ-PROG-1' },
    {
      scheduleId: 'SCH-MPP-AVIGEA-DEMO',
      siteId: 'SITE-AVIGEA',
      taskUid: 201,
      taskWbs: '2.1',
      taskName: 'Кофраж, армировка и бетониране плоча кота ±0.00 (AVG-P01)',
      percentComplete: 85,
      note: 'Завършена армировка Секция А, бетониране Секция Б утре.',
    }
  );
  assert.equal(res.override.percentComplete, 85);

  const afterSnap = await repo.getSnapshot();
  const key = scheduleProgressKey('SCH-MPP-AVIGEA-DEMO', 201);
  assert.equal(afterSnap.settings.scheduleTaskProgress?.[key]?.percentComplete, 85);
  assert.ok(
    afterSnap.auditLogs.some(
      (a) =>
        a.action === 'UPDATE_SCHEDULE_PROGRESS' &&
        a.entityId === key &&
        a.siteId === 'SITE-AVIGEA'
    ),
    'Полевият отчет трябва да записва одит запис UPDATE_SCHEDULE_PROGRESS'
  );
});

test('MSProject ERP 6: Статичен UI гард (0 native <select>, ACCEPT_ALL_BUSINESS_DOCS, премахнат badge ⌘K в ErpTopbar)', () => {
  const uiDir = path.resolve(__dirname, '../../../components/erp');
  const ganttSrc = fs.readFileSync(path.join(uiDir, 'ErpMsProjectGantt.tsx'), 'utf8');
  const chromeSrc = fs.readFileSync(path.join(uiDir, 'ErpShellChrome.tsx'), 'utf8');

  assert.equal(/<select[\s>]/.test(ganttSrc), false, 'ErpMsProjectGantt не трябва да съдържа native <select>');
  assert.ok(
    ganttSrc.includes('ACCEPT_ALL_BUSINESS_DOCS'),
    'File input в ErpMsProjectGantt трябва да използва ACCEPT_ALL_BUSINESS_DOCS'
  );
  assert.equal(
    chromeSrc.includes('<span className="kbd-hint">⌘K</span>'),
    false,
    'Видимият badge ⌘K трябва да е премахнат от ErpTopbar'
  );
  assert.ok(
    chromeSrc.includes('⌘K / Ctrl+K'),
    'Клавишната комбинация трябва да присъства като tooltip title в ErpTopbar'
  );
});
