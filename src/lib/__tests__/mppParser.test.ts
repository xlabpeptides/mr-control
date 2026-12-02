import test from 'node:test';
import assert from 'node:assert/strict';
import * as CFB from 'cfb';
import {
  decodeMppTimestamp,
  encodeMppTimestamp,
  MppParseError,
  parseIsoDurationToWorkDays,
  parseMppBuffer,
  parseMsProjectXml,
} from '../mppParser';

function utf16leWithNull(text: string): Uint8Array {
  const buf = new Uint8Array((text.length + 1) * 2);
  const view = new DataView(buf.buffer);
  for (let i = 0; i < text.length; i++) {
    view.setUint16(i * 2, text.charCodeAt(i), true);
  }
  view.setUint16(text.length * 2, 0, true);
  return buf;
}

function buildSyntheticMpp14Buffer(): ArrayBuffer {
  interface SpecTask {
    orderId: number;
    uniqueId: number;
    name?: string;
    durationDays: number;
    startIso: string;
    finishIso: string;
    earlyFinishIso?: string;
    lateFinishIso?: string;
    isSummary: boolean;
    parentUid: number; // 0xFFFF for root
    shortRecord?: boolean;
  }

  // Нарочно оставяме празнини между orderId и uniqueId, за да докажем че varMap, parentUid и TBkndCons ползват uniqueId (+4)!
  const specTasks: SpecTask[] = [
    {
      orderId: 0,
      uniqueId: 0,
      name: 'Жилищен комплекс Диамант 2',
      durationDays: 15,
      startIso: '2026-03-02T08:00:00Z',
      finishIso: '2026-03-20T17:00:00Z',
      earlyFinishIso: '2026-03-20T17:00:00Z',
      lateFinishIso: '2026-03-20T17:00:00Z',
      isSummary: true,
      parentUid: 0xffff,
    },
    // Системен placeholder (>= 0xFFFF0000) — трябва да бъде пропуснат
    {
      orderId: 0xffff0001,
      uniqueId: 999,
      name: 'SystemPlaceholder',
      durationDays: 1,
      startIso: '2026-03-02T08:00:00Z',
      finishIso: '2026-03-02T17:00:00Z',
      isSummary: false,
      parentUid: 0,
    },
    // Запис под 160 байта — трябва да бъде пропуснат
    {
      orderId: 99,
      uniqueId: 998,
      name: 'ShortDeletedRecord',
      durationDays: 1,
      startIso: '2026-03-02T08:00:00Z',
      finishIso: '2026-03-02T17:00:00Z',
      isSummary: false,
      parentUid: 0,
      shortRecord: true,
    },
    {
      orderId: 1,
      uniqueId: 10,
      name: 'Груб строеж',
      durationDays: 15,
      startIso: '2026-03-02T08:00:00Z',
      finishIso: '2026-03-20T17:00:00Z',
      earlyFinishIso: '2026-03-20T17:00:00Z',
      lateFinishIso: '2026-03-20T17:00:00Z',
      isSummary: true,
      parentUid: 0,
    },
    {
      orderId: 3, // orderId != uniqueId (25)
      uniqueId: 25,
      name: 'Изкопни работи',
      durationDays: 5,
      startIso: '2026-03-02T08:00:00Z',
      finishIso: '2026-03-06T17:00:00Z',
      earlyFinishIso: '2026-03-06T17:00:00Z',
      lateFinishIso: '2026-03-06T17:00:00Z', // критична!
      isSummary: false,
      parentUid: 10,
    },
    {
      orderId: 4,
      uniqueId: 31,
      name: 'Кофраж и арматура плоча +0.00',
      durationDays: 10,
      startIso: '2026-03-09T08:00:00Z',
      finishIso: '2026-03-20T17:00:00Z',
      earlyFinishIso: '2026-03-20T17:00:00Z',
      lateFinishIso: '2026-03-25T17:00:00Z', // НЕ е критична (има резерв)
      isSummary: false,
      parentUid: 10,
    },
    {
      orderId: 7,
      uniqueId: 42,
      name: 'Акт 14 — Груб строеж',
      durationDays: 0, // Milestone
      startIso: '2026-03-20T17:00:00Z',
      finishIso: '2026-03-20T17:00:00Z',
      earlyFinishIso: '2026-03-20T17:00:00Z',
      lateFinishIso: '2026-03-20T17:00:00Z', // критичен milestone
      isSummary: false,
      parentUid: 10,
    },
  ];

  // 1) Изграждаме FixedData + FixedMeta (47 байта на запис след 16-байтов хедър)
  const recBuffers: Uint8Array[] = [];
  const recOffsets: number[] = [];
  let cursor = 0;

  for (const t of specTasks) {
    recOffsets.push(cursor);
    const len = t.shortRecord ? 64 : 200;
    const rec = new Uint8Array(len);
    const view = new DataView(rec.buffer);
    view.setUint32(0, t.orderId, true);
    view.setUint32(4, t.uniqueId, true);
    if (!t.shortRecord) {
      view.setUint32(84, Math.round(t.durationDays * 4800), true);
      const startTs = encodeMppTimestamp(t.startIso);
      const finishTs = encodeMppTimestamp(t.finishIso);
      const earlyFinishTs = encodeMppTimestamp(t.earlyFinishIso ?? t.finishIso);
      const lateFinishTs = encodeMppTimestamp(t.lateFinishIso ?? t.finishIso);
      view.setUint32(96, startTs, true);
      view.setUint32(100, finishTs, true);
      view.setUint32(104, startTs, true);
      view.setUint32(108, earlyFinishTs, true);
      view.setUint32(112, startTs, true);
      view.setUint32(116, lateFinishTs, true);
      view.setUint16(140, t.isSummary ? 1 : 0, true);
      view.setUint16(142, t.parentUid, true);
    }
    recBuffers.push(rec);
    cursor += len;
  }

  const fixedData = new Uint8Array(cursor);
  let fdPos = 0;
  for (const b of recBuffers) {
    fixedData.set(b, fdPos);
    fdPos += b.length;
  }

  const fmRecSize = 47;
  const fixedMeta = new Uint8Array(16 + specTasks.length * fmRecSize);
  const fmView = new DataView(fixedMeta.buffer);
  fmView.setUint32(8, specTasks.length, true);
  for (let i = 0; i < specTasks.length; i++) {
    fmView.setUint32(16 + i * fmRecSize + 4, recOffsets[i], true);
  }

  // 2) Изграждаме VarMeta (24B header + 12B records) + Var2Data
  const namedTasks = specTasks.filter((t) => t.name);
  const v2Parts: Uint8Array[] = [];
  const vmEntries: Array<{ uid: number; offset: number; fieldType: number }> = [];
  let v2Cursor = 0;

  for (const t of namedTasks) {
    const encoded = utf16leWithNull(t.name!);
    const chunk = new Uint8Array(4 + encoded.length);
    new DataView(chunk.buffer).setUint32(0, encoded.length, true);
    chunk.set(encoded, 4);
    vmEntries.push({ uid: t.uniqueId, offset: v2Cursor, fieldType: 0x0b40000e });
    v2Parts.push(chunk);
    v2Cursor += chunk.length;
  }

  const var2Data = new Uint8Array(v2Cursor);
  let v2Pos = 0;
  for (const p of v2Parts) {
    var2Data.set(p, v2Pos);
    v2Pos += p.length;
  }

  const varMeta = new Uint8Array(24 + vmEntries.length * 12);
  const vmView = new DataView(varMeta.buffer);
  vmView.setUint32(8, vmEntries.length, true);
  for (let i = 0; i < vmEntries.length; i++) {
    const off = 24 + i * 12;
    vmView.setUint32(off, vmEntries[i].uid, true);
    vmView.setUint32(off + 4, vmEntries[i].offset, true);
    vmView.setUint32(off + 8, vmEntries[i].fieldType, true);
  }

  // 3) Изграждаме TBkndCons/FixedData (20B x 2 зависимости: 25->31 FS, 31->42 SS)
  const consData = new Uint8Array(40);
  const cdView = new DataView(consData.buffer);
  // dep 1: 25 -> 31 (type 1 = FS)
  cdView.setUint32(0, 1, true);
  cdView.setUint32(4, 25, true);
  cdView.setUint32(8, 31, true);
  cdView.setUint32(12, 1, true); // FS
  cdView.setUint32(16, 0, true);
  // dep 2: 31 -> 42 (type 3 = SS)
  cdView.setUint32(20, 2, true);
  cdView.setUint32(24, 31, true);
  cdView.setUint32(28, 42, true);
  cdView.setUint32(32, 3, true); // SS
  cdView.setUint32(36, 0, true);

  const consMeta = new Uint8Array(16 + 2 * 16);
  const cmView = new DataView(consMeta.buffer);
  cmView.setUint32(8, 2, true);
  cmView.setUint32(16 + 4, 0, true);
  cmView.setUint32(16 + 16 + 4, 20, true);

  // 4) Опаковаме в реален CFB контейнер под „   114/...“
  const cfb = CFB.utils.cfb_new();
  CFB.utils.cfb_add(cfb, '   114/TBkndTask/FixedMeta', fixedMeta);
  CFB.utils.cfb_add(cfb, '   114/TBkndTask/FixedData', fixedData);
  CFB.utils.cfb_add(cfb, '   114/TBkndTask/VarMeta', varMeta);
  CFB.utils.cfb_add(cfb, '   114/TBkndTask/Var2Data', var2Data);
  CFB.utils.cfb_add(cfb, '   114/TBkndCons/FixedMeta', consMeta);
  CFB.utils.cfb_add(cfb, '   114/TBkndCons/FixedData', consData);

  const outBytes = CFB.write(cfb, { type: 'array' }) as number[];
  return new Uint8Array(outBytes).buffer;
}

test('decodeMppTimestamp & encodeMppTimestamp: exact MS Project timestamp formula', () => {
  assert.equal(decodeMppTimestamp(0), null);
  assert.equal(decodeMppTimestamp(0xffffffff), null);

  const tsMorning = encodeMppTimestamp('2026-03-02T08:00:00Z');
  const tsEvening = encodeMppTimestamp('2026-03-06T17:00:00Z');
  assert.equal(tsMorning & 0xffff, 4800); // 08:00 = 480 мин = 4800 десети
  assert.equal(tsEvening & 0xffff, 10200); // 17:00 = 1020 мин = 10200 десети
  assert.equal(decodeMppTimestamp(tsMorning), '2026-03-02T08:00:00.000Z');
  assert.equal(decodeMppTimestamp(tsEvening), '2026-03-06T17:00:00.000Z');
});

test('parseMppBuffer: parses MPP14 CFB streams, UniqueID mapping, Cyrillic UTF-16LE, WBS, critical path, milestones & dependencies', () => {
  const buf = buildSyntheticMpp14Buffer();
  const parsed = parseMppBuffer(buf, 'diamant2.mpp');

  assert.equal(parsed.format, 'mpp');
  assert.equal(parsed.projectName, 'Жилищен комплекс Диамант 2');
  assert.equal(parsed.taskCount, 4); // Пропуснати: root 0 (извлечен за име), placeholder >= 0xFFFF0000, запис < 160B
  assert.equal(parsed.summaryCount, 1);
  assert.equal(parsed.milestoneCount, 1);
  assert.equal(parsed.criticalCount, 2); // Изкопни работи + Акт 14 (summary не е критична)
  assert.equal(parsed.dependencies.length, 2);

  const [t1, t2, t3, t4] = parsed.tasks;
  // Проверка че имената и йерархията са мапнати по uniqueId (+4), въпреки празнините в orderId (+0)
  assert.equal(t1.name, 'Груб строеж');
  assert.equal(t1.wbs, '1');
  assert.equal(t1.outlineLevel, 0);
  assert.equal(t1.isSummary, true);
  assert.equal(t1.isCritical, false);

  assert.equal(t2.name, 'Изкопни работи');
  assert.equal(t2.uniqueId, 25);
  assert.equal(t2.orderId, 3);
  assert.equal(t2.wbs, '1.1');
  assert.equal(t2.outlineLevel, 1);
  assert.equal(t2.durationDays, 5);
  assert.equal(t2.isCritical, true);
  assert.equal(t2.start, '2026-03-02T08:00:00.000Z');
  assert.equal(t2.finish, '2026-03-06T17:00:00.000Z');

  assert.equal(t3.name, 'Кофраж и арматура плоча +0.00');
  assert.equal(t3.wbs, '1.2');
  assert.equal(t3.durationDays, 10);
  assert.equal(t3.isCritical, false);
  assert.deepEqual(t3.predecessors, [{ predUid: 25, predTaskNumber: 2, type: 'FS' }]);

  assert.equal(t4.name, 'Акт 14 — Груб строеж');
  assert.equal(t4.wbs, '1.3');
  assert.equal(t4.isMilestone, true);
  assert.equal(t4.isCritical, true);
  assert.deepEqual(t4.predecessors, [{ predUid: 31, predTaskNumber: 3, type: 'SS' }]);
});

test('parseMppBuffer: throws descriptive Bulgarian MppParseError on encrypted or invalid files', () => {
  const cfb = CFB.utils.cfb_new();
  CFB.utils.cfb_add(cfb, 'EncryptionInfo', new Uint8Array([1, 2, 3, 4]));
  const encBytes = CFB.write(cfb, { type: 'array' }) as number[];

  assert.throws(
    () => parseMppBuffer(new Uint8Array(encBytes).buffer, 'protected.mpp'),
    (err: unknown) => err instanceof MppParseError && /парола|XML/i.test(err.message)
  );

  assert.throws(
    () => parseMppBuffer(new Uint8Array(1024).buffer, 'broken.mpp'),
    (err: unknown) => err instanceof MppParseError && /XML/i.test(err.message)
  );
});

test('parseMsProjectXml: parses MS Project XML hierarchy, ISO durations, milestones & PredecessorLinks', () => {
  assert.equal(parseIsoDurationToWorkDays('PT40H0M0S'), 5);
  assert.equal(parseIsoDurationToWorkDays('PT0H0M0S'), 0);

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<Project xmlns="http://schemas.microsoft.com/project">
  <Name>Авигея Юг — Линеен график.xml</Name>
  <StartDate>2026-04-01T08:00:00</StartDate>
  <FinishDate>2026-04-20T17:00:00</FinishDate>
  <Tasks>
    <Task>
      <UID>0</UID><ID>0</ID><Name>Авигея Юг</Name><OutlineLevel>0</OutlineLevel>
      <Summary>1</Summary><Duration>PT112H0M0S</Duration>
      <Start>2026-04-01T08:00:00</Start><Finish>2026-04-20T17:00:00</Finish>
    </Task>
    <Task>
      <UID>1</UID><ID>1</ID><Name>Етап 1: Фундамент</Name><OutlineLevel>1</OutlineLevel>
      <Summary>1</Summary><Duration>PT80H0M0S</Duration>
      <Start>2026-04-01T08:00:00</Start><Finish>2026-04-14T17:00:00</Finish>
    </Task>
    <Task>
      <UID>2</UID><ID>2</ID><Name>Бетониране фундаментна плоча</Name><OutlineLevel>2</OutlineLevel>
      <Summary>0</Summary><Critical>1</Critical><Duration>PT40H0M0S</Duration>
      <Start>2026-04-01T08:00:00</Start><Finish>2026-04-07T17:00:00</Finish>
    </Task>
    <Task>
      <UID>3</UID><ID>3</ID><Name>Приемане Акт 7</Name><OutlineLevel>2</OutlineLevel>
      <Summary>0</Summary><Milestone>1</Milestone><Critical>1</Critical><Duration>PT0H0M0S</Duration>
      <Start>2026-04-07T17:00:00</Start><Finish>2026-04-07T17:00:00</Finish>
      <PredecessorLink><PredecessorUID>2</PredecessorUID><Type>1</Type></PredecessorLink>
    </Task>
  </Tasks>
</Project>`;

  const parsed = parseMsProjectXml(xml, 'avigeya.xml');
  assert.equal(parsed.format, 'xml');
  assert.equal(parsed.projectName, 'Авигея Юг');
  assert.equal(parsed.taskCount, 3);
  assert.equal(parsed.summaryCount, 1);
  assert.equal(parsed.milestoneCount, 1);
  assert.equal(parsed.criticalCount, 2);
  assert.equal(parsed.tasks[0].wbs, '1');
  assert.equal(parsed.tasks[1].wbs, '1.1');
  assert.equal(parsed.tasks[1].durationDays, 5);
  assert.equal(parsed.tasks[2].wbs, '1.2');
  assert.equal(parsed.tasks[2].isMilestone, true);
  assert.deepEqual(parsed.tasks[2].predecessors, [{ predUid: 2, predTaskNumber: 2, type: 'FS' }]);
});
