import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ErpEngine, evaluateThreeWayMatchSummary } from '../engine';
import { InMemoryErpRepository } from '../repository';
import { buildDemoSeedState } from '../seed';
import { type ActorContext, ValidationError } from '../types';
import { aiAnalyzeInvoiceOrReceipt, type GeminiAiConfig } from '../geminiClient';
import {
  buildSupplierCreateInputFromDraft,
  confirmAiUnknownSupplierCreation,
  formatDateBg,
  parseDateBgToIso,
  reconcileParsedInvoiceWithState,
  validateSupplierDraftForConfirmation,
} from '../invoiceAiMapper';
import { parseUniversalDocumentBytes } from '../universalDocReader';
import { computeInvoiceVatBreakdown } from '../vatAndBank';

function makeOkdCtx(overrides?: Partial<ActorContext>): ActorContext {
  return {
    actorId: 'USR-OKD',
    actorEmail: 'okd@arteks.bg',
    actorName: 'Евгени Георгиев (ОКД)',
    realRole: 'okd',
    simulatedRole: 'okd',
    systemMode: 'demo',
    idempotencyKey: `TEST-TOPLIVO-${Date.now()}-${Math.random()}`,
    ...overrides,
  };
}

function makeMockGeminiFetch(payloadObj: unknown): typeof fetch {
  return (async () => {
    const body = JSON.stringify({
      candidates: [
        {
          content: {
            parts: [{ text: JSON.stringify(payloadObj) }],
          },
        },
      ],
    });
    return new Response(body, {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;
}

// 22 реални позиции от многостранична фактура на „ТОПЛИВО“ АД с точен сбор ДО = 30 196.50 EUR, ДДС 20% = 6 039.30 EUR, Общо = 36 235.80 EUR
const TOPLIVO_22_ITEMS = [
  { skuCode: 'TPL-10012', rawDescription: 'Керамични блокове Porotherm 25 N+F Light', quantity: 2400, unit: 'бр.', unitPrice: 1.85, lineTotal: 4440.0 },
  { skuCode: 'TPL-10018', rawDescription: 'Керамични блокове Porotherm 12 N+F преградни', quantity: 1800, unit: 'бр.', unitPrice: 1.25, lineTotal: 2250.0 },
  { skuCode: 'TPL-20450', rawDescription: 'Зидарски разтвор Baumit Murapor 25 кг', quantity: 220, unit: 'торба', unitPrice: 6.4, lineTotal: 1408.0 },
  { skuCode: 'TPL-20891', rawDescription: 'Лепило за топлоизолация Weber.therm Плюс 25 кг', quantity: 180, unit: 'торба', unitPrice: 9.8, lineTotal: 1764.0 },
  { skuCode: 'TPL-30110', rawDescription: 'Екструдиран полистирен XPS Fibran 5 см ръб L', quantity: 240, unit: 'м²', unitPrice: 8.75, lineTotal: 2100.0 },
  { skuCode: 'TPL-30115', rawDescription: 'Екструдиран полистирен XPS Fibran 10 см ръб L', quantity: 160, unit: 'м²', unitPrice: 16.5, lineTotal: 2640.0 },
  { skuCode: 'TPL-30502', rawDescription: 'Каменна вата фасадни плочи 12 см плътност 135 кг/м3', quantity: 150, unit: 'м²', unitPrice: 18.2, lineTotal: 2730.0 },
  { skuCode: 'TPL-40120', rawDescription: 'Стъклотекстилна армираща мрежа 160 гр/м2 руло 50м2', quantity: 24, unit: 'ролка', unitPrice: 42.5, lineTotal: 1020.0 },
  { skuCode: 'TPL-40219', rawDescription: 'Дюбел за топлоизолация с метален пирон 10х180 мм', quantity: 2000, unit: 'бр.', unitPrice: 0.345, lineTotal: 690.0 },
  { skuCode: 'TPL-40305', rawDescription: 'Водооткапващ PVC профил с мрежа 2.5 м', quantity: 160, unit: 'бр.', unitPrice: 2.15, lineTotal: 344.0 },
  { skuCode: 'TPL-40309', rawDescription: 'Ъглохранителен PVC профил с мрежа 10х15 см 2.5 м', quantity: 200, unit: 'бр.', unitPrice: 1.65, lineTotal: 330.0 },
  { skuCode: 'TPL-50101', rawDescription: 'Битумна хидроизолационна мембрана посипка 4.5 кг/м2', quantity: 320, unit: 'м²', unitPrice: 6.9, lineTotal: 2208.0 },
  { skuCode: 'TPL-50144', rawDescription: 'Битумен грунд Праймер 20 л кофа', quantity: 18, unit: 'бр.', unitPrice: 46.0, lineTotal: 828.0 },
  { skuCode: 'TPL-50280', rawDescription: 'Дренажна мембрана HDPE 400 гр/м2 височина 8 мм', quantity: 400, unit: 'м²', unitPrice: 2.35, lineTotal: 940.0 },
  { skuCode: 'TPL-50295', rawDescription: 'Геотекстил нетъкан полипропилен 200 гр/м2', quantity: 500, unit: 'м²', unitPrice: 1.18, lineTotal: 590.0 },
  { skuCode: 'TPL-60112', rawDescription: 'Гипсова машинна мазилка Knauf MP 75 торба 30 кг', quantity: 210, unit: 'торба', unitPrice: 7.2, lineTotal: 1512.0 },
  { skuCode: 'TPL-60188', rawDescription: 'Вароциментова мазилка Baumit MPI 25 торба 25 кг', quantity: 190, unit: 'торба', unitPrice: 5.8, lineTotal: 1102.0 },
  { skuCode: 'TPL-60310', rawDescription: 'Дълбокопроникващ грунд Ceresit CT 17 туба 10 л', quantity: 25, unit: 'бр.', unitPrice: 24.4, lineTotal: 610.0 },
  { skuCode: 'TPL-70104', rawDescription: 'Саморазливна подова замазка 25 кг', quantity: 95, unit: 'торба', unitPrice: 12.6, lineTotal: 1197.0 },
  { skuCode: 'TPL-80220', rawDescription: 'Сива портланд цимент CEM II/A-LL 42.5N торба 25 кг', quantity: 140, unit: 'торба', unitPrice: 4.85, lineTotal: 679.0 },
  { skuCode: 'TPL-90010', rawDescription: 'Европалет дървен амбалаж 120х80 см', quantity: 31, unit: 'палет', unitPrice: 11.5, lineTotal: 356.5 },
  { skuCode: 'TPL-TR001', rawDescription: 'Транспортна услуга със специализиран автотранспорт и кран', quantity: 2, unit: 'курс', unitPrice: 229.0, lineTotal: 458.0 },
];

test('AI Фактура ТОПЛИВО АД (ЕИК 831924394, 22 реда): изчиства стар доставчик и чужда поръчка, показва предупреждение за непосочен обект, пази 22 реда без сляп мапинг и създава доставчик с 1 клик', async () => {
  const seed = buildDemoSeedState(1);
  const repo = new InMemoryErpRepository(seed);
  const engine = new ErpEngine(repo);

  // Гарантираме, че ТОПЛИВО АД (831924394) НЕ съществува в началния справочник
  assert.equal(
    seed.suppliers.some((s) => s.eik.replace(/\D/g, '') === '831924394'),
    false,
    'ТОПЛИВО АД не трябва да е в началния seed справочник'
  );

  // Създаваме отворена поръчка за дефолтния първи доставчик (напр. Метал Инвест АД), за да симулираме закачена стара поръчка
  const oldDefaultSupplier = seed.suppliers[0];
  const foreignOrder = await engine.createOrder(
    makeOkdCtx({ idempotencyKey: 'TEST-FOREIGN-ORD-1' }),
    {
      requestIds: [],
      supplierId: oldDefaultSupplier.id,
      siteId: seed.sites[0].id,
      status: 'sent',
      items: [
        {
          materialId: seed.materials[0].id,
          quantity: 10,
          unitPriceEur: 890,
          siteId: seed.sites[0].id,
        },
      ],
    }
  );

  const stateBefore = await repo.getSnapshot();

  const geminiCfg: GeminiAiConfig = {
    apiKey: 'AIzaSyMOCK_TOPLIVO_TEST_KEY',
    model: 'gemini-2.5-flash',
    enabled: true,
  };

  // Симулираме AI разчитане на 2-странична PDF фактура № 0004829154 от „ТОПЛИВО“ АД
  // Вкл. BG префикс и интервали в ЕИК, дата в DD.MM.YYYY и AI бележка, споменаваща "Златен Век" като пример (не трябва да заблуждава обекта!)
  const parsed = await aiAnalyzeInvoiceOrReceipt({
    config: geminiCfg,
    fileBase64: Buffer.from('mock-toplivo-2page-pdf').toString('base64'),
    mimeType: 'application/pdf',
    fileName: 'Faktura_0004829154_Toplivo.pdf',
    materials: stateBefore.materials,
    suppliers: stateBefore.suppliers,
    fetchImpl: makeMockGeminiFetch({
      supplierName: '„ТОПЛИВО“ АД',
      supplierEik: 'BG 831 924 394',
      supplierVatNumber: 'BG831924394',
      supplierAddress: 'гр. София, ул. Солунска № 2',
      supplierMol: 'инж. Стоян Стоянов',
      supplierPhone: '+359 2 933 36 00',
      supplierEmail: 'sales@toplivo.bg',
      supplierBankName: 'УниКредит Булбанк АД',
      supplierIban: 'BG18UNCR70001512345678',
      supplierBic: 'UNCRBGSF',
      explicitOrderNumber: '',
      documentNumber: '0004829154',
      documentDate: '26.11.2026',
      siteCodeOrName: '',
      warehouseCode: '',
      currency: 'EUR',
      netAmount: 30196.5,
      vatAmount: 6039.3,
      grossAmount: 36235.8,
      confidencePct: 97,
      notes: 'Многостранична фактура (2 стр., 22 позиции). Във фактурата не е посочен конкретен строителен обект (напр. Златен Век).',
      items: TOPLIVO_22_ITEMS,
    }),
  });

  // Проверка на парсираните заглавни данни и дата
  assert.equal(parsed.documentNumber, '0004829154');
  assert.equal(parsed.documentDate, '2026-11-26', 'Датата 26.11.2026 трябва да се нормализира до ISO YYYY-MM-DD');
  assert.equal(formatDateBg(parsed.documentDate), '26.11.2026', 'Форматирането за UI трябва да е ДД.ММ.ГГГГ');
  assert.equal(formatDateBg('2026-03-05T14:22:00.000Z'), '05.03.2026');
  assert.equal(parseDateBgToIso('26/11/2026'), '2026-11-26');
  assert.equal(parsed.items.length, 22, 'Всички 22 реда от многостраничния PDF трябва да са извлечени');

  // Прилагаме съпоставянето спрямо начално състояние със стария дефолтен доставчик Метал Инвест АД и неговата поръчка
  const reconciled = reconcileParsedInvoiceWithState(
    parsed,
    {
      supplierId: oldDefaultSupplier.id,
      orderId: foreignOrder.id,
      siteId: stateBefore.sites[0].id, // OBJ-001 · Златен Век
      warehouseId: stateBefore.warehouses[0].id,
      lockedSiteId: null,
    },
    stateBefore
  );

  // 1. НЕПОЗНАТ ДОСТАВЧИК: supplierId и orderId са изчистени, подготвен е unknownSupplierDraft за 1-клик създаване
  assert.equal(
    reconciled.supplierId,
    '',
    'При непознат доставчик supplierId ЗАДЪЛЖИТЕЛНО се изчиства (не остава Метал Инвест АД)'
  );
  assert.ok(reconciled.unknownSupplierDraft, 'Трябва да се върне unknownSupplierDraft за жълтия банер');
  assert.equal(reconciled.unknownSupplierDraft?.name, '„ТОПЛИВО“ АД');
  assert.equal(reconciled.unknownSupplierDraft?.eik, '831924394');
  assert.equal(reconciled.unknownSupplierDraft?.vatNumber, 'BG831924394');
  assert.equal(reconciled.unknownSupplierDraft?.iban, 'BG18UNCR70001512345678');

  // 2. ПОРЪЧКА И СВЕРКА: старата поръчка на Метал Инвест АД е откачена и няма фалшиво отклонение
  assert.equal(
    reconciled.orderId,
    '',
    'Старата поръчка на чужд доставчик ЗАДЪЛЖИТЕЛНО се откача'
  );
  assert.equal(reconciled.matchedOrder, undefined);
  for (const ln of reconciled.mappedLines) {
    assert.equal(ln.qtyOrdered, 0, 'При откачена поръчка qtyOrdered трябва да е 0');
  }

  const evalWithoutOrder = evaluateThreeWayMatchSummary({
    lines: reconciled.mappedLines.map((l) => ({
      materialId: l.materialId || l.vendorSkuCode || 'UNMAPPED',
      materialName: l.vendorDescription,
      orderedQty: l.qtyOrdered,
      receivedQty: l.qtyReceived,
      invoicedQty: l.qtyReceived,
      unitPriceEur: l.unitPriceEur,
      contractPriceEur: l.unitPriceEur,
    })),
    hasLinkedOrder: false,
    hasLinkedDelivery: true,
    toleranceEur: 1,
  });
  assert.equal(
    evalWithoutOrder.isMismatch,
    false,
    'Без прикачена поръчка НЕ трябва да се генерира фалшиво червено Отклонение сверка спрямо €0 или чужда поръчка'
  );

  // 3. НЕПОСОЧЕН ОБЕКТ ВЪВ ФАКТУРАТА: вдига се жълт индикатор siteUnspecifiedWarning = true
  assert.equal(
    reconciled.siteUnspecifiedWarning,
    true,
    'Когато във фактурата не е посочен строителен обект, siteUnspecifiedWarning трябва да е true (не се приема тихомълком Златен Век)'
  );

  // 4. ЧИСТО РАЗЧИТАНЕ И МАПИНГ НА ВСИЧКИ 22 РЕДА (вкл. транспортна услуга) + ТОЧНИ СУМИ ДО/ДДС/ОБЩО
  assert.equal(reconciled.mappedLines.length, 22);
  const firstMaterialId = stateBefore.materials[0].id; // ARM-0001 Арматурна стомана
  assert.equal(
    reconciled.mappedLines.some((l) => l.materialId === firstMaterialId),
    false,
    'Нито един от 22-та несвързани реда не бива сляпо да се приравнява към първия артикул от каталога (ARM-0001)!'
  );

  // Проверка на ред 9 (3 знака след запетаята в единичната цена: 2000 бр. * 0.345 € = 690.00 €)
  const dowelLine = reconciled.mappedLines[8];
  assert.equal(dowelLine.vendorSkuCode, 'TPL-40219');
  assert.equal(dowelLine.vendorUnit, 'бр.');
  assert.equal(dowelLine.qty, 2000);
  assert.equal(dowelLine.unitPriceEur, 0.345);
  assert.equal(dowelLine.lineTotalEur, 690.0);

  // Проверка на ред 22 (Транспортна услуга)
  const transportLine = reconciled.mappedLines[21];
  assert.equal(transportLine.vendorSkuCode, 'TPL-TR001');
  assert.equal(transportLine.vendorDescription, 'Транспортна услуга със специализиран автотранспорт и кран');
  assert.equal(transportLine.vendorUnit, 'курс');
  assert.equal(transportLine.isServiceLine, true, 'Транспортната услуга трябва да е разпозната като услуга');
  assert.equal(transportLine.materialId, '', 'Транспортната услуга не се приравнява към строителен материал');
  assert.equal(transportLine.lineTotalEur, 458.0);

  // Проверка на точните сборове: ДО = 30 196.50 €, ДДС = 6 039.30 €, Общо = 36 235.80 €
  const linesNetSum = Number(
    reconciled.mappedLines.reduce((acc, l) => acc + l.lineTotalEur, 0).toFixed(2)
  );
  assert.equal(linesNetSum, 30196.5, 'Сборът на 22-та реда без ДДС трябва да е точно 30 196.50 €');
  const vatBreakdown = computeInvoiceVatBreakdown(linesNetSum, 'excl_vat', '20_standard');
  assert.equal(vatBreakdown.netAmount, 30196.5);
  assert.equal(vatBreakdown.vatAmount, 6039.3);
  assert.equal(vatBreakdown.grossAmount, 36235.8);

  // 5. 1-КЛИК СЪЗДАВАНЕ НА ДОСТАВЧИКА ПРЕЗ ENGINE И ЗАПИС НА ФАКТУРАТА
  const createPayload = buildSupplierCreateInputFromDraft(reconciled.unknownSupplierDraft!, 30);
  const createdSupplier = await engine.createSupplier(
    makeOkdCtx({ idempotencyKey: 'TEST-CREATE-TOPLIVO-1' }),
    createPayload
  );
  assert.equal(createdSupplier.name, '„ТОПЛИВО“ АД');
  assert.equal(createdSupplier.eik, '831924394');
  assert.equal(createdSupplier.vatNumber, 'BG831924394');
  assert.equal(createdSupplier.registeredAddress, 'гр. София, ул. Солунска № 2');
  assert.equal(createdSupplier.iban, 'BG18UNCR70001512345678');

  // След създаване на доставчика: повторно съпоставяне вече го намира по ЕИК (дори с BG и интервали),
  // но ПАК откача чуждата поръчка на Метал Инвест АД!
  const stateAfterSup = await repo.getSnapshot();
  const reconciledAfterCreate = reconcileParsedInvoiceWithState(
    parsed,
    {
      supplierId: oldDefaultSupplier.id,
      orderId: foreignOrder.id,
      siteId: stateAfterSup.sites[1].id,
      warehouseId: stateAfterSup.warehouses[1].id,
    },
    stateAfterSup
  );
  assert.equal(reconciledAfterCreate.supplierId, createdSupplier.id);
  assert.equal(reconciledAfterCreate.unknownSupplierDraft, null);
  assert.equal(
    reconciledAfterCreate.orderId,
    '',
    'Дори когато доставчикът вече е в справочника, чуждата поръчка на Метал Инвест АД се откача!'
  );

  // Записваме 22-редовата фактура към новосъздадения доставчик ТОПЛИВО АД и избран обект
  const chosenSiteId = stateAfterSup.sites[1].id;
  const savedInvoice = await engine.createInvoiceWith3WayMatch(
    makeOkdCtx({
      idempotencyKey: 'TEST-SAVE-INV-TOPLIVO-1',
      aiAssisted: true,
      aiModel: parsed.model,
      aiConfidencePct: parsed.confidencePct,
    }),
    {
      number: reconciled.documentNumber!,
      supplierId: createdSupplier.id,
      orderId: undefined,
      invoiceQty: Number(reconciled.mappedLines.reduce((s, l) => s + l.qtyReceived, 0).toFixed(3)),
      totalAmountEur: linesNetSum,
      priceMode: 'excl_vat',
      vatRegime: '20_standard',
      issuedAt: reconciled.docDateIso,
      siteAllocations: [{ siteId: chosenSiteId, pct: 100 }],
      aiExtracted: true,
      lineItems: reconciled.mappedLines.map((l) => ({
        materialId: l.materialId || l.vendorSkuCode || (l.isServiceLine ? 'SERVICE' : 'UNMAPPED'),
        materialName: l.vendorDescription,
        unit: l.vendorUnit,
        orderedQty: l.qtyReceived,
        receivedQty: l.qtyReceived,
        invoicedQty: l.qtyReceived,
        unitPriceEur: l.unitPriceEur,
        totalEur: l.lineTotalEur,
      })),
    }
  );

  assert.equal(savedInvoice.number, '0004829154');
  assert.equal(savedInvoice.supplierId, createdSupplier.id);
  assert.equal(savedInvoice.orderId, undefined);
  assert.equal(savedInvoice.netAmount, 30196.5);
  assert.equal(savedInvoice.vatAmount, 6039.3);
  assert.equal(savedInvoice.grossAmount, 36235.8);
  assert.equal(savedInvoice.lineItems?.length, 22);
  assert.equal(savedInvoice.lineItems?.[21].materialName, 'Транспортна услуга със специализиран автотранспорт и кран');
  assert.equal(savedInvoice.lineItems?.[21].unit, 'курс');
});

test('AI Диалог за нов доставчик („ТОПЛИВО“ АД, ЕИК 831924394): пълни реквизити без смесване с получателя Артекс, 0 записа преди потвърждение, валидация на ЕИК/дубликати, код SUP-XXXX и aiAssisted в erp_audit', async () => {
  const seed = buildDemoSeedState(1);
  const repo = new InMemoryErpRepository(seed);
  const engine = new ErpEngine(repo);

  const snapBefore = await repo.getSnapshot();
  const suppliersCountBefore = snapBefore.suppliers.length;
  const auditCountBefore = snapBefore.auditLogs.length;

  // 1) Локален fallback парсер: двуколонна/последователна фактура, в която ПОЛУЧАТЕЛ „АРТЕКС ИНЖЕНЕРИНГ“ АД е ПЪРВИ,
  // а ДОСТАВЧИК „ТОПЛИВО“ АД е ВТОРИ — проверяваме, че се извличат 100% реквизитите на ДОСТАВЧИКА!
  const sampleInvoiceTextWithBuyerFirst = [
    'ФАКТУРА № 0004829154 / Дата: 26.11.2026',
    'ПОЛУЧАТЕЛ: „АРТЕКС ИНЖЕНЕРИНГ“ АД',
    'ЕИК: 121011576',
    'ИД № по ЗДДС: BG121011576',
    'Адрес по регистрация: гр. София 1700, бул. „Св. Климент Охридски“ № 46',
    'МОЛ: арх. Пламен Мирянов',
    'IBAN: BG18UNCR70001522110099',
    '',
    'ДОСТАВЧИК: „ТОПЛИВО“ АД',
    'ЕИК: 831924394',
    'ИД № по ЗДДС: BG831924394',
    'Адрес по регистрация: гр. София, ул. Солунска № 2',
    'МОЛ: инж. Стоян Стоянов',
    'Тел.: +359 2 933 36 00',
    'Имейл: sales@toplivo.bg',
    'Банка: УниКредит Булбанк АД',
    'IBAN: BG18UNCR70001512345678',
    'BIC: UNCRBGSF',
    '',
    'Код;Наименование;Мярка;Количество;Ед. цена;Стойност',
    'TPL-10012;Керамични блокове Porotherm 25 N+F Light;бр.;2400;1.85;4440.00',
  ].join('\n');

  const localParsed = parseUniversalDocumentBytes({
    bytes: new TextEncoder().encode(sampleInvoiceTextWithBuyerFirst),
    fileName: 'Faktura_0004829154_Toplivo.txt',
    catalogContext: {
      materials: snapBefore.materials,
      suppliers: snapBefore.suppliers,
      sites: snapBefore.sites,
      warehouses: snapBefore.warehouses,
      companyProfile: snapBefore.settings.companyProfile,
    },
  });

  assert.equal(localParsed.extractedMeta.docNumber, '0004829154');
  assert.equal(localParsed.extractedMeta.supplierName, '„ТОПЛИВО“ АД');
  assert.equal(localParsed.extractedMeta.supplierEik, '831924394', 'Локалният парсер НЕ бива да взима ЕИК 121011576 на получателя Артекс');
  assert.equal(localParsed.extractedMeta.supplierVatNumber, 'BG831924394');
  assert.equal(localParsed.extractedMeta.supplierAddress, 'гр. София, ул. Солунска № 2');
  assert.equal(localParsed.extractedMeta.supplierMol, 'инж. Стоян Стоянов');
  assert.equal(localParsed.extractedMeta.supplierPhone, '+359 2 933 36 00');
  assert.equal(localParsed.extractedMeta.supplierEmail, 'sales@toplivo.bg');
  assert.equal(localParsed.extractedMeta.supplierBankName, 'УниКредит Булбанк АД');
  assert.equal(localParsed.extractedMeta.supplierIban, 'BG18UNCR70001512345678');
  assert.equal(localParsed.extractedMeta.supplierBic, 'UNCRBGSF');
  assert.equal(localParsed.extractedMeta.matchedSupplierId, undefined);

  // 2) AI парсер: извлича пълните реквизити на ДОСТАВЧИКА (дори ако в surov JSON бъде подаден получателят Артекс при наличен textHint, или при директен отговор за ТОПЛИВО)
  const geminiCfg: GeminiAiConfig = {
    apiKey: 'AIzaSyMOCK_TOPLIVO_DIALOG_KEY',
    model: 'gemini-2.5-flash',
    enabled: true,
  };

  const aiParsed = await aiAnalyzeInvoiceOrReceipt({
    config: geminiCfg,
    fileBase64: Buffer.from('mock-toplivo-invoice').toString('base64'),
    mimeType: 'application/pdf',
    fileName: 'Faktura_0004829154_Toplivo.pdf',
    textHint: sampleInvoiceTextWithBuyerFirst,
    materials: snapBefore.materials,
    suppliers: snapBefore.suppliers,
    companyProfile: snapBefore.settings.companyProfile,
    fetchImpl: makeMockGeminiFetch({
      supplierName: '„ТОПЛИВО“ АД',
      supplierEik: 'BG 831 924 394',
      supplierVatNumber: 'BG 831924394',
      supplierAddress: 'гр. София, ул. Солунска № 2',
      supplierMol: 'инж. Стоян Стоянов',
      supplierPhone: '+359 2 933 36 00',
      supplierEmail: 'sales@toplivo.bg',
      supplierBankName: 'УниКредит Булбанк АД',
      supplierIban: 'BG18 UNCR 7000 1512 3456 78',
      supplierBic: 'UNCRBGSF',
      documentNumber: '0004829154',
      documentDate: '26.11.2026',
      currency: 'EUR',
      confidencePct: 97,
      items: TOPLIVO_22_ITEMS.slice(0, 2),
    }),
  });

  const rec = reconcileParsedInvoiceWithState(
    aiParsed,
    {
      supplierId: snapBefore.suppliers[0].id,
      orderId: '',
      siteId: snapBefore.sites[0].id,
      warehouseId: snapBefore.warehouses[0].id,
      lockedSiteId: null,
    },
    {
      ...snapBefore,
      companyProfile: snapBefore.settings.companyProfile,
    }
  );

  // Всички полета за диалога са извлечени чисто
  assert.equal(rec.supplierId, '');
  assert.ok(rec.unknownSupplierDraft);
  assert.equal(rec.unknownSupplierDraft.name, '„ТОПЛИВО“ АД');
  assert.equal(rec.unknownSupplierDraft.eik, '831924394');
  assert.equal(rec.unknownSupplierDraft.vatNumber, 'BG831924394');
  assert.equal(rec.unknownSupplierDraft.registeredAddress, 'гр. София, ул. Солунска № 2');
  assert.equal(rec.unknownSupplierDraft.molName, 'инж. Стоян Стоянов');
  assert.equal(rec.unknownSupplierDraft.phone, '+359 2 933 36 00');
  assert.equal(rec.unknownSupplierDraft.email, 'sales@toplivo.bg');
  assert.equal(rec.unknownSupplierDraft.bankName, 'УниКредит Булбанк АД');
  assert.equal(rec.unknownSupplierDraft.iban, 'BG18UNCR70001512345678');
  assert.equal(rec.unknownSupplierDraft.bic, 'UNCRBGSF');

  // Защита срещу объркване с получателя Артекс в reconcileParsedInvoiceWithState
  const accidentalBuyerRec = reconcileParsedInvoiceWithState(
    {
      ...aiParsed,
      supplierName: '„АРТЕКС ИНЖЕНЕРИНГ“ АД',
      supplierEik: '121011576',
      supplierVatNumber: 'BG121011576',
    },
    {
      supplierId: '',
      orderId: '',
      siteId: snapBefore.sites[0].id,
      warehouseId: snapBefore.warehouses[0].id,
    },
    {
      ...snapBefore,
      companyProfile: snapBefore.settings.companyProfile,
    }
  );
  assert.equal(
    accidentalBuyerRec.unknownSupplierDraft,
    null,
    'Получателят „АРТЕКС ИНЖЕНЕРИНГ“ АД никога не трябва да се предлага като нов доставчик'
  );

  // 3) СТРИКТЕН HUMAN-IN-THE-LOOP: преди потвърждение (или при натискане на „Откажи (ще избера ръчно)“)
  // в базата и одитния лог НЯМА никакви записи!
  const snapBeforeConfirm = await repo.getSnapshot();
  assert.equal(
    snapBeforeConfirm.suppliers.length,
    suppliersCountBefore,
    'AI НЕ трябва да записва доставчик автоматично преди потвърждение от оператора'
  );
  assert.equal(
    snapBeforeConfirm.auditLogs.length,
    auditCountBefore,
    'Преди потвърждение от оператора НЕ трябва да има нови записи в erp_audit'
  );

  // 4) Валидация на български ЕИК преди потвърждение (грешна контролна цифра или ЕИК на Артекс се блокират чисто)
  const badCheckDigit = validateSupplierDraftForConfirmation(
    { ...rec.unknownSupplierDraft, eik: '831924395' },
    snapBeforeConfirm.suppliers,
    snapBeforeConfirm.settings.companyProfile
  );
  assert.equal(badCheckDigit.ok, false);
  assert.equal(badCheckDigit.eikChecksumValid, false);

  await assert.rejects(
    confirmAiUnknownSupplierCreation({
      engine,
      ctx: makeOkdCtx({ idempotencyKey: 'TEST-BAD-EIK-TOPLIVO' }),
      draft: { ...rec.unknownSupplierDraft, eik: '831924395' },
      existingSuppliers: snapBeforeConfirm.suppliers,
      companyProfile: snapBeforeConfirm.settings.companyProfile,
    }),
    ValidationError
  );

  // 5) Операторът натиска „Потвърди и създай доставчика“ -> създава се с код SUP-XXXX, записва се aiAssisted: true в erp_audit
  const validCheck = validateSupplierDraftForConfirmation(
    rec.unknownSupplierDraft,
    snapBeforeConfirm.suppliers,
    snapBeforeConfirm.settings.companyProfile
  );
  assert.equal(validCheck.ok, true);
  assert.equal(validCheck.eikChecksumValid, true);

  const createdSupplier = await confirmAiUnknownSupplierCreation({
    engine,
    ctx: makeOkdCtx({ idempotencyKey: 'TEST-CONFIRM-AI-SUP-TOPLIVO' }),
    draft: rec.unknownSupplierDraft,
    existingSuppliers: snapBeforeConfirm.suppliers,
    companyProfile: snapBeforeConfirm.settings.companyProfile,
    defaultPaymentTermsDays: 30,
    aiModel: aiParsed.model,
    aiConfidencePct: aiParsed.confidencePct,
  });

  assert.match(
    createdSupplier.code || '',
    /^SUP-\d{4}$/,
    `Новият доставчик трябва да получи автоматичен код SUP-XXXX (получен: ${createdSupplier.code})`
  );
  assert.equal(createdSupplier.name, '„ТОПЛИВО“ АД');
  assert.equal(createdSupplier.eik, '831924394');
  assert.equal(createdSupplier.vatNumber, 'BG831924394');
  assert.equal(createdSupplier.registeredAddress, 'гр. София, ул. Солунска № 2');
  assert.equal(createdSupplier.molName, 'инж. Стоян Стоянов');
  assert.equal(createdSupplier.phone, '+359 2 933 36 00');
  assert.equal(createdSupplier.email, 'sales@toplivo.bg');
  assert.equal(createdSupplier.bankName, 'УниКредит Булбанк АД');
  assert.equal(createdSupplier.iban, 'BG18UNCR70001512345678');

  const snapAfterConfirm = await repo.getSnapshot();
  assert.equal(snapAfterConfirm.suppliers.length, suppliersCountBefore + 1);

  const supplierAudit = snapAfterConfirm.auditLogs.find(
    (a) => a.entityId === createdSupplier.id && a.action === 'CREATE_SUPPLIER'
  );
  assert.ok(supplierAudit, 'Създаването на доставчика трябва да се запише в erp_audit');
  assert.equal(supplierAudit.aiAssisted, true, 'erp_audit трябва да съдържа aiAssisted: true');
  assert.equal(supplierAudit.aiModel, 'gemini-2.5-flash');
  assert.equal(supplierAudit.aiConfidencePct, 97);

  // Защита от дублиран ЕИК при повторен опит за потвърждаване със същия ЕИК 831924394
  const dupCheck = validateSupplierDraftForConfirmation(
    rec.unknownSupplierDraft,
    snapAfterConfirm.suppliers,
    snapAfterConfirm.settings.companyProfile
  );
  assert.equal(dupCheck.ok, false);
  assert.equal(dupCheck.duplicateSupplier?.id, createdSupplier.id);

  await assert.rejects(
    confirmAiUnknownSupplierCreation({
      engine,
      ctx: makeOkdCtx({ idempotencyKey: 'TEST-DUP-AI-SUP-TOPLIVO' }),
      draft: rec.unknownSupplierDraft,
      existingSuppliers: snapAfterConfirm.suppliers,
      companyProfile: snapAfterConfirm.settings.companyProfile,
    }),
    ValidationError
  );

  // Свързване на новосъздадения доставчик с фактурата
  const linesNetSum = Number(
    rec.mappedLines.reduce((acc, l) => acc + l.lineTotalEur, 0).toFixed(2)
  );
  const linkedInvoice = await engine.createInvoiceWith3WayMatch(
    makeOkdCtx({
      idempotencyKey: 'TEST-LINKED-INV-TOPLIVO',
      aiAssisted: true,
      aiModel: aiParsed.model,
      aiConfidencePct: aiParsed.confidencePct,
    }),
    {
      number: rec.documentNumber!,
      supplierId: createdSupplier.id,
      invoiceQty: Number(rec.mappedLines.reduce((s, l) => s + l.qtyReceived, 0).toFixed(3)),
      totalAmountEur: linesNetSum,
      priceMode: 'excl_vat',
      vatRegime: '20_standard',
      issuedAt: rec.docDateIso,
      siteAllocations: [{ siteId: snapAfterConfirm.sites[0].id, pct: 100 }],
      aiExtracted: true,
      lineItems: rec.mappedLines.map((l) => ({
        materialId: l.materialId || l.vendorSkuCode || 'UNMAPPED',
        materialName: l.vendorDescription,
        unit: l.vendorUnit,
        orderedQty: l.qtyReceived,
        receivedQty: l.qtyReceived,
        invoicedQty: l.qtyReceived,
        unitPriceEur: l.unitPriceEur,
        totalEur: l.lineTotalEur,
      })),
    }
  );
  assert.equal(linkedInvoice.supplierId, createdSupplier.id);

  // 6) Статична проверка на диалога и компактните банери в ErpDocumentWorkspace.tsx
  const wsPath = path.join(process.cwd(), 'src/components/erp/ErpDocumentWorkspace.tsx');
  const wsSrc = fs.readFileSync(wsPath, 'utf8');
  assert.ok(wsSrc.includes('Нов доставчик извън справочника - да го създам ли?'));
  assert.ok(wsSrc.includes('Потвърди и създай доставчика'));
  assert.ok(wsSrc.includes('Откажи (ще избера ръчно)'));
  assert.ok(wsSrc.includes('erp-doc-banners-stack'));
  assert.equal(/<select[\s>]/g.test(wsSrc), false, 'Не са позволени native <select> елементи');
});
