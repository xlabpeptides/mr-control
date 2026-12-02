import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as XLSX from 'xlsx';
import * as CFB from 'cfb';
import { buildDemoSeedState } from '../seed';
import {
  ACCEPT_ALL_BUSINESS_DOCS,
  decodeTextBytes,
  parseUniversalDocumentBytes,
  readUniversalBusinessDocument,
  selectSheetFromParsedDoc,
} from '../universalDocReader';

function buildRealDocxBytes(documentXml: string): Uint8Array {
  const cfb = CFB.utils.cfb_new();
  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`;
  CFB.utils.cfb_add(
    cfb,
    '[Content_Types].xml',
    Buffer.from(contentTypesXml, 'utf8')
  );
  CFB.utils.cfb_add(
    cfb,
    'word/document.xml',
    Buffer.from(documentXml, 'utf8')
  );
  const out = CFB.write(cfb, { type: 'buffer', fileType: 'zip' });
  return new Uint8Array(out);
}

test('UDR Test 1: Реално парсване на многотабов Excel (.xlsx) с кирилица, формули без кеширано .v и автоматичен мапинг към каталога на Артекс', async () => {
  const seed = buildDemoSeedState(1);

  const wb = XLSX.utils.book_new();
  const wsOffer = XLSX.utils.aoa_to_sheet([
    ['Оферта № OFR-2026-8891 | Дата: 24.11.2026 | Валидна до: 31.12.2026'],
    [`Доставчик: ${seed.suppliers[0].name} | ЕИК: ${seed.suppliers[0].eik} | Обект: OBJ-003 Сграда Авигея`],
    ['Срок на доставка: 3 работни дни | Отложено плащане: 30 дни | DDP Обект Авигея'],
    ['Код', 'Наименование на артикула', 'Мярка', 'Количество', 'Ед. цена без ДДС', 'Стойност EUR'],
    ['ARM-0001', 'Арматурна стомана B500B Ф12', 'т', 12.5, 845, ''],
    ['BET-0004', 'Бетон водоплътен C30/37', 'м³', 120, 104, ''],
    ['', 'Данъчна основа', '', '', '', ''],
  ]);
  // Set real Excel formulas WITHOUT cached .v values to verify formula evaluation!
  wsOffer['F5'] = { t: 'n', f: 'D5*E5' };
  wsOffer['F6'] = { t: 'n', f: 'D6*E6' };
  wsOffer['F7'] = { t: 'n', f: 'SUM(F5:F6)' };

  const wsSecond = XLSX.utils.aoa_to_sheet([
    ['Код', 'Наименование', 'Мярка', 'Количество', 'Ед. цена'],
    ['ELK-0001', 'Силов кабел N2XH-J 3x2.5', 'л.м.', 500, 1.79],
  ]);

  XLSX.utils.book_append_sheet(wb, wsOffer, 'Оферта Авигея OBJ-003');
  XLSX.utils.book_append_sheet(wb, wsSecond, 'Електро пакет');

  const xlsxBuf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  const blob = new Blob([xlsxBuf], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });

  const parsed = await readUniversalBusinessDocument(blob, {
    fileName: 'Oferta_Avigea_MultiSheet.xlsx',
    catalogContext: {
      materials: seed.materials,
      kssMappingRules: seed.kssMappingRules,
      suppliers: seed.suppliers,
      sites: seed.sites,
    },
  });

  assert.equal(parsed.format, 'excel');
  assert.equal(parsed.sheets.length, 2, 'Всички шийтове от .xlsx трябва да се четат');
  assert.equal(parsed.extractedMeta.matchedSupplierId, seed.suppliers[0].id);
  assert.equal(parsed.extractedMeta.matchedSiteId, 'SITE-AVIGEA');
  assert.equal(parsed.extractedMeta.docDate, '2026-11-24');
  assert.equal(parsed.extractedMeta.validUntil, '2026-12-31');
  assert.equal(parsed.extractedMeta.deliveryDays, 3);
  assert.equal(parsed.extractedMeta.paymentTermsDays, 30);

  assert.equal(parsed.extractedLines.length, 2);
  assert.equal(parsed.extractedLines[0].matchedMaterialCode, 'ARM-0001');
  assert.equal(parsed.extractedLines[0].quantity, 12.5);
  assert.equal(parsed.extractedLines[0].unitPriceEur, 845);
  assert.equal(parsed.extractedLines[0].lineTotalEur, 10562.5, 'Формулата D5*E5 трябва да се изчисли точно');

  assert.equal(parsed.extractedLines[1].matchedMaterialCode, 'BET-0004');
  assert.equal(parsed.extractedLines[1].lineTotalEur, 12480, 'Формулата D6*E6 трябва да се изчисли точно');
  assert.equal(parsed.extractedMeta.netAmount, 23042.5, 'Формулата SUM(F5:F6) трябва да изчисли ДО');

  // Switch to Sheet 2 ("Електро пакет")
  const switched = selectSheetFromParsedDoc(parsed, 1, {
    materials: seed.materials,
    kssMappingRules: seed.kssMappingRules,
  });
  assert.equal(switched.activeSheetIndex, 1);
  assert.equal(switched.extractedLines.length, 1);
  assert.equal(switched.extractedLines[0].matchedMaterialCode, 'ELK-0001');
  assert.equal(switched.extractedLines[0].quantity, 500);
  assert.equal(switched.extractedLines[0].unitPriceEur, 1.79);
});

test('UDR Test 2: Реално парсване на CSV с разделители ";" и ",", десетична запетая, ЗДДС рекапитулация и Windows-1251 кирилица', () => {
  const seed = buildDemoSeedState(1);

  // 2A) Semicolon CSV with European comma decimals, invoice metadata, plate & VAT footer
  const csvSemicolon = [
    `Фактура № 0000456789;Дата: 22.11.2026;ЕИК: ${seed.suppliers[0].eik};Обект: OBJ-001;МПС: CB 4821 KP`,
    'Код;Наименование;Мярка;Количество;Ед. цена без ДДС;Сума',
    'ARM-0001;Арматура B500B Ф12;т;10,50;860,00;9030,00',
    'IZO-0001;Каменна вата 100мм;м²;200,00;11,40;2280,00',
    ';Данъчна основа;;;;11310,00',
    ';ДДС 20%;;;;2262,00',
    ';Сума за плащане с ДДС;;;;13572,00',
  ].join('\r\n');

  const parsedSemi = parseUniversalDocumentBytes({
    bytes: new TextEncoder().encode(csvSemicolon),
    fileName: 'Faktura_Semicolon.csv',
    catalogContext: {
      materials: seed.materials,
      suppliers: seed.suppliers,
      sites: seed.sites,
    },
  });

  assert.equal(parsedSemi.format, 'csv');
  assert.equal(parsedSemi.extractedMeta.docNumber, '0000456789');
  assert.equal(parsedSemi.extractedMeta.docDate, '2026-11-22');
  assert.equal(parsedSemi.extractedMeta.matchedSupplierId, seed.suppliers[0].id);
  assert.equal(parsedSemi.extractedMeta.plateNumber, 'CB 4821 KP');
  assert.equal(parsedSemi.extractedLines.length, 2);
  assert.equal(parsedSemi.extractedLines[0].quantity, 10.5);
  assert.equal(parsedSemi.extractedLines[0].lineTotalEur, 9030);
  assert.equal(parsedSemi.extractedMeta.netAmount, 11310);
  assert.equal(parsedSemi.extractedMeta.vatAmount, 2262);
  assert.equal(parsedSemi.extractedMeta.grossAmount, 13572);

  // 2B) Comma-delimited CSV with quoted decimal commas
  const csvComma = [
    'SKU,Description,Unit,Qty,Unit Price,Total',
    'ELK-0001,"Силов кабел N2XH-J 3x2.5",л.м.,"250,5","1,80","450,90"',
  ].join('\n');

  const parsedComma = parseUniversalDocumentBytes({
    bytes: new TextEncoder().encode(csvComma),
    fileName: 'Offer_Comma.csv',
    catalogContext: { materials: seed.materials },
  });
  assert.equal(parsedComma.extractedLines.length, 1);
  assert.equal(parsedComma.extractedLines[0].matchedMaterialCode, 'ELK-0001');
  assert.equal(parsedComma.extractedLines[0].quantity, 250.5);
  assert.equal(parsedComma.extractedLines[0].unitPriceEur, 1.8);

  // 2C) Windows-1251 encoded Cyrillic bytes ("Код;Артикул\n" -> 0xCA 0xEE 0xE4 ; 0xC0 0xF0 0xF2 0xE8 0xEA 0xF3 0xEB)
  const win1251Bytes = new Uint8Array([
    0xca, 0xee, 0xe4, 0x3b, 0xc0, 0xf0, 0xf2, 0xe8, 0xea, 0xf3, 0xeb, 0x3b,
    0xca, 0xee, 0xeb, 0xe8, 0xf7, 0xe5, 0xf1, 0xf2, 0xe2, 0xee, 0x3b, 0xd6, 0xe5, 0xed, 0xe0, 0x0a,
    // "ARM-0001;Арматура;5;850"
    0x41, 0x52, 0x4d, 0x2d, 0x30, 0x30, 0x30, 0x31, 0x3b,
    0xc0, 0xf0, 0xec, 0xe0, 0xf2, 0xf3, 0xf0, 0xe0, 0x3b,
    0x35, 0x3b, 0x38, 0x35, 0x30,
  ]);
  const decoded1251 = decodeTextBytes(win1251Bytes);
  assert.ok(decoded1251.includes('Код;Артикул;Количество;Цена'), 'Windows-1251 трябва да се декодира без маймуница');
  const parsed1251 = parseUniversalDocumentBytes({
    bytes: win1251Bytes,
    fileName: 'Win1251_Export.csv',
    catalogContext: { materials: seed.materials },
  });
  assert.equal(parsed1251.extractedLines.length, 1);
  assert.equal(parsed1251.extractedLines[0].matchedMaterialCode, 'ARM-0001');
  assert.equal(parsed1251.extractedLines[0].quantity, 5);
  assert.equal(parsed1251.extractedLines[0].unitPriceEur, 850);
});

test('UDR Test 3: Реално парсване на Word (.docx) с кирилски параграфи и вградени <w:tbl> таблици с артикули, цени и ЗДДС', () => {
  const seed = buildDemoSeedState(1);

  const wordXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:r><w:t>ТЪРГОВСКА ОФЕРТА И СПЕЦИФИКАЦИЯ № OFR-DOCX-2026</w:t></w:r></w:p>
    <w:p><w:r><w:t>Доставчик: ${seed.suppliers[0].name} · ЕИК: ${seed.suppliers[0].eik}</w:t></w:r></w:p>
    <w:p><w:r><w:t>Обект: OBJ-003 Сграда Авигея · Дата: 24.11.2026 · Гаранционна удръжка: 5%</w:t></w:r></w:p>
    <w:tbl>
      <w:tr>
        <w:tc><w:p><w:r><w:t>Код</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>Наименование на материала</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>Мярка</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>Количество</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>Ед. цена EUR</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>Сума EUR</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:p><w:r><w:t>ARM-0001</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>Арматурна стомана B500B Ф12</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>т</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>20</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>840,00</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>16800,00</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:p><w:r><w:t>STR-0011</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>Каменна вата фасадна 100мм</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>м²</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>300</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>11,20</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>3360,00</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:p><w:r><w:t></w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>Данъчна основа</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t></w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t></w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t></w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>20160,00</w:t></w:r></w:p></w:tc>
      </w:tr>
    </w:tbl>
  </w:body>
</w:document>`;

  const docxBytes = buildRealDocxBytes(wordXml);
  const parsed = parseUniversalDocumentBytes({
    bytes: docxBytes,
    fileName: 'Specifikacia_Avigea.docx',
    catalogContext: {
      materials: seed.materials,
      suppliers: seed.suppliers,
      sites: seed.sites,
    },
  });

  assert.equal(parsed.format, 'docx');
  assert.equal(parsed.paragraphs.length, 3);
  assert.equal(parsed.tables.length, 1, 'Вградената <w:tbl> таблица от Word трябва да се извлече');
  assert.ok(parsed.previewTable && parsed.previewTable.headers.includes('Код'));
  assert.equal(parsed.extractedMeta.matchedSupplierId, seed.suppliers[0].id);
  assert.equal(parsed.extractedMeta.matchedSiteId, 'SITE-AVIGEA');
  assert.equal(parsed.extractedMeta.retentionPct, 5);
  assert.equal(parsed.extractedMeta.netAmount, 20160);

  assert.equal(parsed.extractedLines.length, 2);
  assert.equal(parsed.extractedLines[0].matchedMaterialCode, 'ARM-0001');
  assert.equal(parsed.extractedLines[0].quantity, 20);
  assert.equal(parsed.extractedLines[0].unitPriceEur, 840);
  assert.equal(parsed.extractedLines[1].matchedMaterialCode, 'STR-0011');
  assert.equal(parsed.extractedLines[1].quantity, 300);
  assert.equal(parsed.extractedLines[1].unitPriceEur, 11.2);
});

test('UDR Test 4: Статичен UI гард — всички upload <input type="file"> за документи приемат ACCEPT_ALL_BUSINESS_DOCS и има 0 native <select>', () => {
  // Verify ACCEPT_ALL_BUSINESS_DOCS covers every required format
  for (const requiredToken of [
    '.pdf',
    '.jpg',
    '.png',
    '.xlsx',
    '.xls',
    '.ods',
    '.csv',
    '.tsv',
    '.docx',
    '.rtf',
    '.txt',
  ]) {
    assert.ok(
      ACCEPT_ALL_BUSINESS_DOCS.includes(requiredToken),
      `ACCEPT_ALL_BUSINESS_DOCS трябва да съдържа ${requiredToken}`
    );
  }

  const uiDir = path.resolve(__dirname, '../../../components/erp');
  const uiFiles = fs.readdirSync(uiDir).filter((f) => f.endsWith('.tsx'));
  assert.ok(uiFiles.length >= 10);

  let totalDocFileInputs = 0;

  for (const fileName of uiFiles) {
    const fullPath = path.join(uiDir, fileName);
    const src = fs.readFileSync(fullPath, 'utf8');

    // Zero native <select> elements anywhere
    const selectMatches = src.match(/<select[\s>]/g);
    assert.equal(
      selectMatches ? selectMatches.length : 0,
      0,
      `Файлът ${fileName} не трябва да съдържа native <select>`
    );

    // Every <input ... type="file" ...> without camera capture="environment" must use ACCEPT_ALL_BUSINESS_DOCS
    const inputTagRegex = /<input\b[\s\S]*?\/>/g;
    let match: RegExpExecArray | null;
    while ((match = inputTagRegex.exec(src)) !== null) {
      const tag = match[0];
      if (!/type=["']file["']/.test(tag)) continue;
      if (/capture=/.test(tag)) continue; // Mobile camera capture input
      totalDocFileInputs += 1;
      assert.ok(
        tag.includes('ACCEPT_ALL_BUSINESS_DOCS'),
        `Документен <input type="file"> във ${fileName} не използва ACCEPT_ALL_BUSINESS_DOCS:\n${tag}`
      );
    }
  }

  assert.ok(
    totalDocFileInputs >= 12,
    `Очакваха се поне 12 документни <input type="file"> контроли, открити: ${totalDocFileInputs}`
  );
});
