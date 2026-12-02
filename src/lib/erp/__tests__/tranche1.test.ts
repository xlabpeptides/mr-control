import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  ERP_SCHEMA_VERSION,
  nextDmaCode,
  nextMaterialCode,
  nextSiteAndWarehouseCode,
  nextSubcontractorCode,
  nextSupplierCode,
} from '../codeGenerator';
import { ErpEngine } from '../engine';
import { InMemoryErpRepository, migrateErpSnapshot } from '../repository';
import { buildDemoSeedState } from '../seed';
import { ValidationError, type ActorContext, type RoleId } from '../types';
import {
  buildDemoBankStatementRows,
  computeInvoiceVatBreakdown,
  generateBankImportCsvTemplate,
  generateZddsAccountingCsv,
  getInvoiceGrossAmount,
  getInvoiceNetAmount,
  getInvoiceVatAmount,
  parseBankStatementFile,
} from '../vatAndBank';

function makeActor(role: RoleId, extra?: Partial<ActorContext>): ActorContext {
  return {
    actorId: `USR-T1-${role.toUpperCase()}`,
    actorName: `Тест ${role}`,
    actorEmail: `${role}@arteks.bg`,
    realRole: role,
    simulatedRole: role,
    systemMode: 'demo',
    ...extra,
  };
}

test('Tranche 1.1: Zero fictional site "Космос", canonical Arteks sites OBJ-001..OBJ-004, unified auto-codes & unique EIK validation', async () => {
  const seed = buildDemoSeedState(1);
  const serialized = JSON.stringify(seed);
  assert.equal(serialized.includes('Космос'), false, 'Seed must contain ZERO occurrences of "Космос"');

  assert.equal(seed.settings.schemaVersion, ERP_SCHEMA_VERSION);
  assert.deepEqual(
    seed.sites.map((s) => ({ code: s.code, name: s.name })),
    [
      { code: 'OBJ-001', name: 'Златен Век' },
      { code: 'OBJ-002', name: 'Диамант 2' },
      { code: 'OBJ-003', name: 'Сграда Авигея · ж.к. Дружба' },
      { code: 'OBJ-004', name: 'Витания' },
    ]
  );

  assert.deepEqual(
    seed.warehouses.map((w) => w.code),
    ['WH-CS', 'WH-BUF', 'WH-001', 'WH-002', 'WH-003', 'WH-004']
  );

  // Verify unified material, DMA, supplier, subcontractor codes in seed
  assert.ok(seed.materials.every((m) => /^(ARM|BET|ELK|VIK|STR|KRP|KOF|DMA)-\d{4}$/.test(m.code)));
  assert.ok(seed.dmaAssets.every((d) => /^DMA-(MCH|INS|KOF|VEH)-\d{4}$/.test(d.inventoryNo)));
  assert.ok(seed.suppliers.every((s) => /^SUP-\d{4}$/.test(s.code || '')));
  assert.ok(seed.subcontractors.every((s) => /^SUB-\d{4}$/.test(s.code || '')));

  // Pure helper checks
  assert.deepEqual(nextSiteAndWarehouseCode(seed.sites, seed.warehouses), {
    siteCode: 'OBJ-005',
    warehouseCode: 'WH-005',
    seq: 5,
  });
  assert.equal(nextMaterialCode(seed.materials, 'rebar'), 'ARM-0007');
  assert.equal(nextMaterialCode(seed.materials, 'concrete'), 'BET-0007');
  assert.equal(nextMaterialCode(seed.materials, 'cables'), 'ELK-0005');
  assert.equal(nextMaterialCode(seed.materials, 'materials', '09. ВиК и ОВК'), 'VIK-0005');
  assert.equal(nextMaterialCode(seed.materials, 'materials', '03. Зидарии'), 'STR-0020');
  assert.equal(nextMaterialCode(seed.materials, 'fasteners'), 'KRP-0002');
  assert.equal(nextMaterialCode(seed.materials, 'formwork'), 'KOF-0002');
  assert.equal(nextDmaCode(seed.dmaAssets, 'machine'), 'DMA-MCH-0004');
  assert.equal(nextDmaCode(seed.dmaAssets, 'vehicle'), 'DMA-VEH-0001');
  assert.equal(nextSupplierCode(seed.suppliers), 'SUP-0005');
  assert.equal(nextSubcontractorCode(seed.subcontractors), 'SUB-0004');

  // Engine auto-generation + unique EIK enforcement
  const repo = new InMemoryErpRepository(seed);
  const engine = new ErpEngine(repo);
  const okd = makeActor('okd');

  const createdSite = await engine.createSite(okd, {
    name: 'Диамант 3',
    code: 'AUTO',
    location: 'София · Изгрев',
    address: 'ул. Тинтява 90',
    lat: 42.671,
    lng: 23.362,
    client: 'Артекс Инженеринг АД',
    technicalManager: 'инж. Г. Петров',
    responsiblePersons: 'Хр. Ангелов',
    startDate: '2026-12-01',
    endDate: '2028-12-01',
    budgetEur: 12000000,
  });
  assert.equal(createdSite.site.code, 'OBJ-005');
  assert.equal(createdSite.warehouse.code, 'WH-005');

  const createdMat = await engine.createMaterial(okd, {
    code: 'AUTO',
    name: 'Арматура B500C Ф25',
    itemKind: 'material',
    category: 'rebar',
    unit: 'т',
    unitPriceEur: 920,
    buyerUserId: 'USR-04',
    consumptionNormPerM2: 0.08,
  });
  assert.equal(createdMat.code, 'ARM-0007');

  const createdDma = await engine.createDmaAsset(okd, {
    inventoryNo: 'AUTO',
    name: 'Самосвал MAN TGS 35.430',
    category: 'vehicle',
    manufacturer: 'MAN',
    model: 'TGS 35.430',
    serialNumber: 'MAN-2026-001',
    acquiredAt: '2026-11-20',
    supplierId: 'SUP-01',
    priceEur: 148000,
    warrantyUntil: '2029-11-20',
    locationType: 'warehouse',
    responsiblePerson: 'Стефан Колев',
    status: 'free',
    hasGpsTracker: true,
  });
  assert.equal(createdDma.inventoryNo, 'DMA-VEH-0001');

  const createdSup = await engine.createSupplier(okd, {
    name: 'Нов Доставчик ЕООД',
    eik: '209876543',
    category: 'Изолации',
    contactName: 'Иван Петров',
    phone: '+359888111222',
    email: 'office@novdostavchik.bg',
    paymentTermsDays: 30,
  });
  assert.equal(createdSup.code, 'SUP-0005');
  assert.equal(createdSup.vatNumber, 'BG209876543');

  // Duplicate EIK must be rejected
  await assert.rejects(
    engine.createSupplier(okd, {
      name: 'Дублиран Доставчик ООД',
      eik: 'BG209876543',
      category: 'Други',
      contactName: 'Х',
      phone: '0888',
      email: 'x@x.bg',
      paymentTermsDays: 15,
    }),
    ValidationError
  );
});

test('Tranche 1.2: Automatic schema v2 migration cleanly upgrades legacy "Космос" / AV-01 / missing-VAT records with zero NaN', () => {
  const legacy = buildDemoSeedState(1);
  legacy.settings.schemaVersion = 1;
  // Simulate old cached v1 state
  const cosmosSite = legacy.sites.find((s) => s.id === 'SITE-AV03')!;
  cosmosSite.code = 'AV-03';
  cosmosSite.name = 'Космос';
  legacy.sites.find((s) => s.id === 'SITE-AV01')!.code = 'AV-01';
  legacy.sites.find((s) => s.id === 'SITE-AVIGEA')!.code = 'AVG-01';
  legacy.warehouses.find((w) => w.id === 'WH-AV03')!.name = 'Приобектов склад · Космос';
  legacy.materials.find((m) => m.id === 'MAT-01')!.code = 'ARM-B500B-12';
  legacy.notifications[0].desc = 'Космос · AV-03 тестова аларма';
  // Strip VAT fields from an invoice to simulate pre-Tranche-1 stored invoice
  const legacyInv = legacy.invoices[0];
  delete legacyInv.netAmount;
  delete legacyInv.vatAmount;
  delete legacyInv.grossAmount;
  delete legacyInv.vatRegime;
  delete legacyInv.docType;

  const migrated = migrateErpSnapshot(legacy);
  assert.equal(migrated.settings.schemaVersion, ERP_SCHEMA_VERSION);
  assert.equal(JSON.stringify(migrated).includes('Космос'), false);
  assert.equal(migrated.sites.find((s) => s.id === 'SITE-AV03')?.name, 'Витания');
  assert.equal(migrated.sites.find((s) => s.id === 'SITE-AV03')?.code, 'OBJ-004');
  assert.equal(migrated.sites.find((s) => s.id === 'SITE-AV01')?.code, 'OBJ-001');
  assert.equal(migrated.sites.find((s) => s.id === 'SITE-AVIGEA')?.code, 'OBJ-003');
  assert.equal(migrated.materials.find((m) => m.id === 'MAT-01')?.code, 'ARM-0001');

  const migInv = migrated.invoices[0];
  assert.equal(migInv.docType, '01_invoice');
  assert.equal(migInv.vatRegime, '20_standard');
  assert.equal(migInv.netAmount, 7476);
  assert.equal(migInv.vatAmount, 1495.2);
  assert.equal(migInv.grossAmount, 8971.2);
  assert.ok(Number.isFinite(migInv.grossAmount!));
});

test('Tranche 1.3: Full Bulgarian VAT (ЗДДС) reverse calculation, 3-Way Match on Net (ДО) vs Bank on Gross, and 17-column UTF-8 BOM CSV', async () => {
  // Math checks
  const excl = computeInvoiceVatBreakdown(1000, 'excl_vat', '20_standard');
  assert.deepEqual(
    { net: excl.netAmount, vat: excl.vatAmount, gross: excl.grossAmount },
    { net: 1000, vat: 200, gross: 1200 }
  );
  const incl = computeInvoiceVatBreakdown(1200, 'incl_vat', '20_standard');
  assert.deepEqual(
    { net: incl.netAmount, vat: incl.vatAmount, gross: incl.grossAmount },
    { net: 1000, vat: 200, gross: 1200 }
  );
  const art163a = computeInvoiceVatBreakdown(1000, 'incl_vat', '0_art163a_reverse');
  assert.deepEqual(
    { net: art163a.netAmount, vat: art163a.vatAmount, gross: art163a.grossAmount, rate: art163a.vatRate },
    { net: 1000, vat: 0, gross: 1000, rate: 0 }
  );

  // 3-Way Match on Net when user enters Gross (incl_vat)
  const repo = new InMemoryErpRepository();
  const engine = new ErpEngine(repo);
  const buyer = makeActor('buyer');
  const storekeeper = makeActor('storekeeper');
  const operator = makeActor('operator');

  const po = await engine.createOrder(buyer, {
    requestIds: [],
    supplierId: 'SUP-01',
    siteId: 'SITE-AV01',
    materialId: 'MAT-01',
    quantity: 8,
    unitPriceEur: 875, // matches active framework contract CON-SUP-01 (Net = 7000 EUR)
  });
  const del = await engine.confirmDelivery(storekeeper, {
    orderId: po.id,
    supplierId: 'SUP-01',
    toWarehouseId: 'WH-AV01',
    siteId: 'SITE-AV01',
    materialId: 'MAT-01',
    qtyExpected: 8,
    qtyReceived: 8,
    batchNo: 'LOT-VAT-01',
    certificateAttached: true,
    hasDamage: false,
  });

  const invIncl = await engine.createInvoiceWith3WayMatch(operator, {
    number: 'Ф-2026-5501',
    supplierId: 'SUP-01',
    orderId: po.id,          // 8 t * 875 = 7000 EUR (Net)
    deliveryId: del.delivery.id, // 8 t received
    invoiceQty: 8,
    totalAmountEur: 8400,    // Entered WITH 20% VAT!
    docType: '01_invoice',
    priceMode: 'incl_vat',
    vatRegime: '20_standard',
    siteAllocations: [{ siteId: 'SITE-AV01', pct: 100 }],
    physicalOriginalReceived: true,
  });

  assert.equal(invIncl.threeWayMatch.status, 'matched', '3-Way Match MUST compare reverse-calculated Net (7000) against PO Net (7000)');
  assert.equal(getInvoiceNetAmount(invIncl), 7000);
  assert.equal(getInvoiceVatAmount(invIncl), 1400);
  assert.equal(getInvoiceGrossAmount(invIncl), 8400);

  // 17-column UTF-8 BOM semicolon-delimited Accounting CSV
  const snap = await repo.getSnapshot();
  const csv = generateZddsAccountingCsv({
    invoices: snap.invoices,
    suppliers: snap.suppliers,
    sites: snap.sites,
    orders: snap.orders,
  });
  assert.ok(csv.startsWith('\uFEFF'), 'Accounting CSV MUST begin with UTF-8 BOM');
  const lines = csv.slice(1).split('\r\n');
  const headerCols = lines[0].split(';');
  assert.equal(headerCols.length, 17, 'Accounting CSV MUST contain all 17 mandatory ЗДДС columns');
  assert.ok(lines.some((l) => l.includes('01;0020265501;') && l.includes('BG131456789') && l.includes('OBJ-001') && l.includes('7000.00;20;1400.00;8400.00')));
});

test('Tranche 1.4: Real Bank File Import (CSV ; / , + ISO 20022 camt.053 XML), 4-transaction demo checks, Booking & OKD Flagging', async () => {
  const repo = new InMemoryErpRepository();
  const engine = new ErpEngine(repo);
  const okd = makeActor('okd');
  const snap = await repo.getSnapshot();

  // 1) Template CSV has UTF-8 BOM & semicolon delimiter and round-trips through parser
  const templateCsv = generateBankImportCsvTemplate(snap.invoices, snap.suppliers);
  assert.ok(templateCsv.startsWith('\uFEFF'));
  assert.ok(templateCsv.includes(';'));
  const parsedTpl = parseBankStatementFile('template.csv', templateCsv);
  assert.equal(parsedTpl.format, 'csv');
  assert.equal(parsedTpl.rows.length, 3);

  // 2) Comma-delimited CSV + European decimal commas
  const commaCsv = 'Date;Ref;Counterparty;IBAN;Reason;Amount\n2026-11-23;REF-1;Метал Инвест АД;BG18UNCR70001522114488;Ф-2026-1184;8 971,20';
  const parsedEuro = parseBankStatementFile('euro.csv', commaCsv);
  assert.equal(parsedEuro.rows.length, 1);
  assert.equal(parsedEuro.rows[0].amountEur, 8971.2);

  // 3) ISO 20022 camt.053 XML parser
  const sampleXml = `<?xml version="1.0" encoding="UTF-8"?>
  <Document><BkToCstmrStmt><Stmt><Ntry>
    <Amt Ccy="EUR">8971.20</Amt>
    <BookgDt><Dt>2026-11-23</Dt></BookgDt>
    <AcctSvcrRef>CAMT-2026-0099</AcctSvcrRef>
    <NtryDtls><TxDtls>
      <RltdPties><Cdtr><Nm>Метал Инвест АД</Nm></Cdtr><CdtrAcct><Id><IBAN>BG18UNCR70001522114488</IBAN></Id></CdtrAcct></RltdPties>
      <RmtInf><Ustrd>Плащане по Ф-2026-1184</Ustrd></RmtInf>
    </TxDtls></NtryDtls>
  </Ntry></Stmt></BkToCstmrStmt></Document>`;
  const parsedXml = parseBankStatementFile('statement.xml', sampleXml);
  assert.equal(parsedXml.format, 'camt053_xml');
  assert.equal(parsedXml.rows.length, 1);
  assert.equal(parsedXml.rows[0].bankRef, 'CAMT-2026-0099');
  assert.equal(parsedXml.rows[0].amountEur, 8971.2);

  // 4) 4-transaction demo runs all 4 compliance checks cleanly
  const demoRows = buildDemoBankStatementRows(snap);
  assert.equal(demoRows.length, 4);
  const demoBatch = await engine.importBankFileBatch(okd, {
    batchDate: '2026-11-23',
    fileName: 'Demo_4tx.xml',
    autoConfirmClean: false,
    checkPhysicalOriginal: true,
    rows: demoRows,
  });

  assert.equal(demoBatch.rows.length, 4);
  assert.equal(demoBatch.rows[0].alarmType, undefined, 'Row 1: clean match ready for booking');
  assert.equal(demoBatch.rows[0].confirmed, false);
  assert.equal(demoBatch.rows[1].alarmType, 'missing_original', 'Row 2: missing physical original alarm');
  assert.equal(demoBatch.rows[2].alarmType, 'amount_mismatch', 'Row 3: amount mismatch vs Gross alarm');
  assert.equal(demoBatch.rows[3].alarmType, 'UNAPPROVED_PAYMENT_DETECTED', 'Row 4: blocked claim critical alarm');

  // Working action 1: "Осчетоводи плащане" on clean row 1 marks invoice paid_bank & saves bankRef
  const booked = await engine.confirmBankBatchRow(okd, {
    batchId: demoBatch.id,
    rowId: demoBatch.rows[0].id,
    matchedInvoiceIds: demoBatch.rows[0].matchedInvoiceIds,
  });
  assert.equal(booked.rows[0].confirmed, true);
  const afterBookSnap = await repo.getSnapshot();
  const paidInv = afterBookSnap.invoices.find((i) => i.id === demoBatch.rows[0].matchedInvoiceIds[0]);
  assert.equal(paidInv?.paymentStatus, 'paid_bank');
  assert.equal(paidInv?.bankBatchRef, demoBatch.rows[0].bankRef);

  // Working action 2: "Задръж / Сигнализирай ОКД" on row 3 creates red OKD alarm
  const flagged = await engine.flagBankBatchRowForOkd(okd, {
    batchId: demoBatch.id,
    rowId: demoBatch.rows[2].id,
    note: 'Отклонение +245.50 EUR спрямо фактура с ДДС',
  });
  assert.equal(flagged.rows[2].heldForOkd, true);
  const afterFlagSnap = await repo.getSnapshot();
  assert.ok(
    afterFlagSnap.notifications.some(
      (n) => n.tone === 'red' && n.title.includes(demoBatch.rows[2].bankRef)
    ),
    'Flagging row for OKD MUST generate a red OKD notification'
  );
});

test('Tranche 1.5: UI layout/CSS guards (single topbar row, compact toolbars, 2-row catalog, portal autocomplete, full-width offers, no duplicate bank import button)', () => {
  const root = path.resolve(process.cwd(), 'src/components/erp');
  const css = fs.readFileSync(path.join(root, 'erp.css'), 'utf8');
  const core = fs.readFileSync(path.join(root, 'ErpCoreOperationsViews.tsx'), 'utf8');
  const offer = fs.readFileSync(path.join(root, 'ErpOfferContractWorkspace.tsx'), 'utf8');
  const doc = fs.readFileSync(path.join(root, 'ErpDocumentWorkspace.tsx'), 'utf8');

  assert.ok(css.includes('.arteks-erp-root .toolbar .erp-combobox-trigger'), 'Toolbar comboboxes must be width-constrained');
  assert.ok(css.includes('.arteks-erp-root .erp-split-catalog-row1'), '2-row catalog card layout must exist');
  assert.ok(css.includes('.arteks-erp-root .erp-combobox-trigger.topbar'), 'Topbar combobox must have fixed compact width');

  // Only ONE "+ Импорт банков файл" button in proc_bank
  const bankImportBtnMatches = core.match(/\+ Импорт банков файл/g) || [];
  assert.equal(bankImportBtnMatches.length, 1, 'Duplicate "+ Импорт банков файл" button must be eliminated');

  // Full-width default in Offer workspace + Portal autocomplete + Collapse Header
  assert.ok(offer.includes('useState<boolean>(false);') && offer.includes('ErpInlineAutocompletePortal'));
  assert.ok(offer.includes('Свий заглавната част'));
  assert.ok(doc.includes('ErpInlineAutocompletePortal') && doc.includes('Свий заглавната част'));
});
