import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { computeSubItemBadge } from '../catalog';
import {
  ANPR_GATES_BY_SITE,
  buildInitialOkd20PointChecklist,
  ERP_SCHEMA_VERSION,
  OKD_20_POINT_CHECKLIST_SECTIONS,
  resolveKnownVehicleOwner,
  resolveSiteResponsibleContacts,
} from '../codeGenerator';
import { ErpEngine } from '../engine';
import { InMemoryErpRepository, migrateErpSnapshot } from '../repository';
import { buildDemoSeedState } from '../seed';
import { compressImageFileToDataUrl } from '../storage';
import { ValidationError, type ActorContext, type RoleId } from '../types';

function makeActor(role: RoleId, extra?: Partial<ActorContext>): ActorContext {
  return {
    actorId: `USR-T2-${role.toUpperCase()}`,
    actorName: `Тест ${role}`,
    actorEmail: `${role}@arteks.bg`,
    realRole: role,
    simulatedRole: role,
    systemMode: 'demo',
    ...extra,
  };
}

test('Tranche 2.1: Schema v3+ migration & "Библията на Артекс" Master-Data enrichment (Suppliers, Subcontractors, Sites, Staff USR-11..USR-16)', () => {
  assert.ok(ERP_SCHEMA_VERSION >= 3, 'Schema version must be at least 3');

  const seed = buildDemoSeedState(1);
  assert.equal(seed.settings.schemaVersion, ERP_SCHEMA_VERSION);

  // Every supplier has full Master-Data fields
  for (const sup of seed.suppliers) {
    assert.ok(sup.code?.startsWith('SUP-'), `Supplier ${sup.id} must have SUP- code`);
    assert.ok(sup.molName && sup.molName.length > 3, `Supplier ${sup.id} must have molName`);
    assert.ok(sup.registeredAddress && sup.registeredAddress.length > 5);
    assert.ok(sup.warehouseAddress && sup.warehouseAddress.length > 5);
    assert.ok(sup.bankName && sup.bic && sup.iban);
    assert.ok((sup.creditLimitEur || 0) > 0);
    assert.ok(sup.incoterms);
    assert.ok(sup.logisticsContactName && sup.logisticsPhone?.startsWith('+359'));
    assert.ok(sup.accountingContactName && sup.accountingEmail?.includes('@'));
  }

  // Every subcontractor has full Master-Data fields
  for (const sub of seed.subcontractors) {
    assert.ok(sub.code?.startsWith('SUB-'), `Subcontractor ${sub.id} must have SUB- code`);
    assert.ok(sub.molName && sub.molName.length > 3);
    assert.ok(sub.ksbRegistrationNo && sub.ksbValidUntil);
    assert.ok(sub.bankName && sub.bic && sub.iban);
    assert.ok((sub.retentionPct ?? 0) > 0);
    assert.ok((sub.workersCount ?? 0) > 0);
    assert.ok(sub.phone.startsWith('+359'));
    assert.ok(sub.email?.includes('@'));
  }

  // Every staff user has phone (+359...), jobTitle, primarySiteId, employmentStatus
  assert.ok(seed.users.length >= 16, 'Seed must include extra site staff users USR-11..USR-16');
  for (const usr of seed.users) {
    assert.ok(usr.phone && usr.phone.startsWith('+359'), `User ${usr.id} must have valid +359 phone`);
    assert.ok(usr.jobTitle && usr.jobTitle.length > 3, `User ${usr.id} must have jobTitle`);
    assert.ok(usr.employmentStatus, `User ${usr.id} must have employmentStatus`);
  }

  // Every site OBJ-001..OBJ-004 has permit / UPI info, chiefArchitect, and live responsible contacts
  for (const site of seed.sites) {
    assert.ok((site.permitNumber || site.buildingPermitNo || site.upiNumber || '').includes('РС'));
    assert.ok(site.chiefArchitect && site.chiefArchitect.includes('арх.'));
    assert.ok(site.upiNumber && site.upiNumber.includes('УПИ'));
    const contacts = resolveSiteResponsibleContacts(seed, site.id);
    assert.ok(contacts.storekeeperUser, `Site ${site.code} must resolve a real Storekeeper user`);
    assert.ok(contacts.technicalManagerUser, `Site ${site.code} must resolve a real Technical Manager user`);
    assert.ok(contacts.storekeeperPhone.startsWith('+359'));
    assert.ok(contacts.technicalManagerPhone.startsWith('+359'));
  }

  // Migrate legacy v2 snapshot -> v3
  const legacyV2 = buildDemoSeedState(1);
  legacyV2.settings.schemaVersion = 2;
  legacyV2.users = legacyV2.users.slice(0, 10); // strip USR-11..USR-16
  delete legacyV2.suppliers[0].molName;
  delete legacyV2.subcontractors[0].ksbRegistrationNo;
  const migrated = migrateErpSnapshot(legacyV2);
  assert.equal(migrated.settings.schemaVersion, ERP_SCHEMA_VERSION);
  assert.ok(migrated.users.length >= 16);
  assert.ok(migrated.suppliers[0].molName);
  assert.ok(migrated.subcontractors[0].ksbRegistrationNo);
});

test('Tranche 2.2: Mandatory Requirement #1 (adm_limits badge counts ONLY active red+amber alarms, excluding blue info) & Requirement #4 (Single Source of Truth for staff phone numbers)', async () => {
  const seed = buildDemoSeedState(1);

  // Requirement #1: adm_limits badge must count ONLY active real alarms (!n.resolved && (red || amber))
  const expectedActiveRealAlarms = seed.notifications.filter(
    (n) => !n.resolved && (n.tone === 'red' || n.tone === 'amber')
  ).length;
  const blueUnresolvedCount = seed.notifications.filter(
    (n) => !n.resolved && n.tone === 'blue'
  ).length;
  assert.ok(blueUnresolvedCount >= 1, 'Seed should have at least 1 blue info notification');
  const badgeVal = computeSubItemBadge('adm_limits', seed);
  assert.equal(
    badgeVal?.count,
    expectedActiveRealAlarms,
    'adm_limits sidebar badge MUST match active real alarms (red + amber) 1:1 and exclude blue info events'
  );

  // Requirement #4: Updating a Storekeeper or TR phone in state.users immediately updates resolveSiteResponsibleContacts for ANPR, Inspections, and Sites
  const repo = new InMemoryErpRepository(seed);
  const engine = new ErpEngine(repo);
  const okd = makeActor('okd');

  const beforeContacts = resolveSiteResponsibleContacts(await repo.getSnapshot(), 'SITE-AV01');
  assert.equal(beforeContacts.storekeeperUser?.id, 'USR-11');

  const newPhone = '+359 888 999 777';
  await engine.updateUserAccess(okd, {
    userId: 'USR-11',
    role: 'storekeeper',
    department: 'Обектови складове',
    chipId: 'NFC-SK-11',
    chipFreq: '13.56 MHz',
    phone: newPhone,
    active: true,
  });

  const afterSnap = await repo.getSnapshot();
  const afterContacts = resolveSiteResponsibleContacts(afterSnap, 'SITE-AV01');
  assert.equal(
    afterContacts.storekeeperPhone,
    newPhone,
    'resolveSiteResponsibleContacts MUST immediately reflect updated phone from state.users'
  );
  const siteAv01 = afterSnap.sites.find((s) => s.id === 'SITE-AV01')!;
  assert.equal(siteAv01.storekeeperPhone, newPhone, 'Site cached storekeeperPhone must also sync');
});

test('Tranche 2.3: 20-Point OKD Mobile Checklist (6 sections / 20 items), auto-scoring, alarm generation, prescription workflow, and <canvas> photo compression helper', async () => {
  // Verify 6 sections and 20 total points
  assert.equal(OKD_20_POINT_CHECKLIST_SECTIONS.length, 6, 'Checklist must have 6 sections');
  const totalPoints = OKD_20_POINT_CHECKLIST_SECTIONS.reduce(
    (sum, sec) => sum + sec.points.length,
    0
  );
  assert.equal(totalPoints, 20, 'Checklist must have exactly 20 points');

  const initialItems = buildInitialOkd20PointChecklist('SITE-AV01', buildDemoSeedState(1));
  assert.equal(initialItems.length, 20);

  // Requirement #3: compressImageFileToDataUrl returns a compressed JPEG data URL
  const fakeFile = { name: 'violation_photo.jpg', size: 204800 } as File;
  const compressedDataUrl = await compressImageFileToDataUrl(fakeFile, 800, 0.65);
  assert.ok(
    compressedDataUrl.startsWith('data:image/jpeg;base64,'),
    'Photo helper must return a compact JPEG data URL'
  );

  // Create a 20-point inspection with 2 violations and 2 N/A items (16 pass / 18 applicable = 89% score, 11% risk)
  const repo = new InMemoryErpRepository();
  const engine = new ErpEngine(repo);
  const inspector = makeActor('inspector');

  initialItems[0].checkState = 'violation';
  initialItems[0].passed = false;
  initialItems[0].severity = 'critical';
  initialItems[0].note = 'Липсва предпазен парапет на кота +11.40';
  initialItems[0].photoDataUrl = compressedDataUrl;

  initialItems[5].checkState = 'violation';
  initialItems[5].passed = false;
  initialItems[5].severity = 'medium';
  initialItems[5].note = 'Отворена ролка кабел без етикет';

  initialItems[18].checkState = 'na';
  initialItems[19].checkState = 'na';

  const beforeNotifCount = (await repo.getSnapshot()).notifications.length;
  const createdIns = await engine.createInspection(inspector, {
    kind: 'okd_inspection',
    siteId: 'SITE-AV01',
    items: initialItems,
  });

  assert.equal(createdIns.findingsCount, 2);
  assert.equal(createdIns.scorePct, 89);
  assert.equal(createdIns.riskPct, 11);
  assert.equal(createdIns.status, 'open');

  const afterNotifSnap = await repo.getSnapshot();
  assert.equal(
    afterNotifSnap.notifications.length,
    beforeNotifCount + 1,
    'Creating an inspection with violations MUST automatically push an alarm to erp_notifications'
  );
  assert.equal(afterNotifSnap.notifications[0].tone, 'red');

  // Resolve both prescriptions -> inspection status becomes 'completed'
  await engine.updateInspectionPrescriptionStatus(inspector, {
    inspectionId: createdIns.id,
    itemIndex: 0,
    prescriptionStatus: 'resolved',
    resolutionNote: 'Монтиран парапет и обезопасена зона',
    resolvedPhotoDataUrl: compressedDataUrl,
  });
  const finalIns = await engine.updateInspectionPrescriptionStatus(inspector, {
    inspectionId: createdIns.id,
    itemIndex: 5,
    prescriptionStatus: 'resolved',
    resolutionNote: 'Поставен QR етикет на ролката',
  });
  assert.equal(finalIns.status, 'completed', 'When all violations are resolved, inspection status must become completed');
});

test('Tranche 2.4: ANPR Perimeter Simulator, gates by site, vehicle owner lookup, unauthorized unloading alarm & escalation, and Master-Data CRUD', async () => {
  assert.ok(ANPR_GATES_BY_SITE['SITE-AV01'].length >= 2);
  assert.ok(ANPR_GATES_BY_SITE['WH-CS'].length >= 2);
  assert.ok(resolveKnownVehicleOwner('СА 9145 НХ').includes('Хидробетон'));

  const repo = new InMemoryErpRepository();
  const engine = new ErpEngine(repo);
  const okd = makeActor('okd');

  // Record unauthorized unloading without order -> status 'mismatch' + automatic red alarm
  const camEv = await engine.recordCameraEvent(okd, {
    siteId: 'SITE-AV02',
    gate: 'Портал Тинтява (Вход)',
    directionZone: 'Рампа за разтоварване',
    eventType: 'unloading_no_doc',
    plate: 'CB 7744 KK',
    orderId: 'NONE',
    recognizedLoad: 'Палета без заявка',
  });
  assert.equal(camEv.status, 'mismatch');
  assert.ok(camEv.escalatedAlarmId, 'Unauthorized unloading without order must auto-create an alarmId');

  // Escalate another camera event manually
  const normalEv = await engine.recordCameraEvent(okd, {
    siteId: 'SITE-AV01',
    gate: 'Портал А · Бариера Изток (Вход)',
    directionZone: 'Вход',
    eventType: 'anpr_plate',
    plate: 'СА 9145 НХ',
    orderId: 'ORD-2401',
    recognizedLoad: 'Бетоновоз 9 м³',
  });
  assert.equal(normalEv.status, 'matched');
  const escalated = await engine.escalateCameraEventToAlarm(okd, {
    cameraEventId: normalEv.id,
    note: 'Ръчна проверка на товара от ОКД',
  });
  assert.equal(escalated.cameraEvent.status, 'mismatch');
  assert.ok(escalated.cameraEvent.escalatedAlarmId);

  // Master-Data CRUD: updateSupplier, updateSubcontractor, createUser, updateSiteConfig
  const updatedSup = await engine.updateSupplier(okd, {
    supplierId: 'SUP-01',
    molName: 'инж. Красимир Тодоров (Обновен)',
    creditLimitEur: 250000,
    incoterms: 'DDP Обект',
  });
  assert.equal(updatedSup.molName, 'инж. Красимир Тодоров (Обновен)');
  assert.equal(updatedSup.creditLimitEur, 250000);

  // Duplicate EIK on updateSupplier must throw ValidationError
  const sup2Eik = (await repo.getSnapshot()).suppliers.find((s) => s.id === 'SUP-02')!.eik;
  await assert.rejects(
    engine.updateSupplier(okd, {
      supplierId: 'SUP-01',
      eik: sup2Eik, // belongs to SUP-02
    }),
    ValidationError
  );

  const updatedSub = await engine.updateSubcontractor(okd, {
    subcontractorId: 'SUB-01',
    ksbRegistrationNo: 'I-001 999888',
    retentionPct: 7,
  });
  assert.equal(updatedSub.ksbRegistrationNo, 'I-001 999888');
  assert.equal(updatedSub.retentionPct, 7);

  const newUsr = await engine.createUser(okd, {
    name: 'инж. Калоян Стоев',
    email: 'k.stoev@arteks.bg',
    phone: '+359 888 555 444',
    role: 'site_manager',
    jobTitle: 'Технически ръководител обект',
    department: 'Строителство и ПТО',
    primarySiteId: 'SITE-AV03',
    assignedSiteIds: ['SITE-AV03'],
    chipId: 'NFC-SM-99',
    chipFreq: '13.56 MHz',
    pinCode: '9988',
    deviceType: 'Таблет iPad Pro',
    employmentStatus: 'active',
    active: true,
  });
  assert.equal(newUsr.phone, '+359 888 555 444');

  const updatedSite = await engine.updateSiteConfig(okd, {
    siteId: 'SITE-AV03',
    limitMode: 'hard',
    technicalManagerUserId: newUsr.id,
    permitNumber: 'РС № 218 / 14.01.2025 г. (Обновено)',
  });
  assert.equal(updatedSite.limitMode, 'hard');
  assert.equal(updatedSite.technicalManagerUserId, newUsr.id);
  assert.equal(updatedSite.technicalManagerPhone, '+359 888 555 444');
});

test('Tranche 2.5: UI & RBAC source guards (variant-topbar fix, OKD-only Tab 2 in adm_limits, short base unit uom-pill)', () => {
  const root = path.resolve(process.cwd(), 'src/components/erp');
  const comboboxSrc = fs.readFileSync(path.join(root, 'ErpCombobox.tsx'), 'utf8');
  const gpsProjSrc = fs.readFileSync(path.join(root, 'ErpGpsAndProjectsModules.tsx'), 'utf8');
  const nomSrc = fs.readFileSync(path.join(root, 'ErpNomenclatureAndReports.tsx'), 'utf8');

  // 1) ErpCombobox must emit variant-${variant} so variant="topbar" never collides with .arteks-erp-root .topbar
  assert.ok(
    comboboxSrc.includes('variant-${variant}'),
    'ErpCombobox trigger must use variant-${variant} class to avoid .topbar CSS collision'
  );

  // 2) Thresholds configuration (now in adm_settings Tab 3 + shortcut "Настройки на прагове" in adm_limits) is strictly RBAC-gated to effectiveRole === 'okd'
  assert.ok(
    gpsProjSrc.includes("const canSeeThresholdsTab = effectiveRole === 'okd';") &&
      gpsProjSrc.includes('3. Контролни прагове и лимити') &&
      gpsProjSrc.includes('Настройки на прагове'),
    'Thresholds settings & shortcut in adm_limits must be strictly RBAC-gated to effectiveRole === "okd"'
  );

  // 3) No "+ Нов строителен обект" button inside adm_limits
  const admLimitsIdx = gpsProjSrc.indexOf('export function GovernanceModuleView');
  const admLimitsSlice = gpsProjSrc.slice(admLimitsIdx, admLimitsIdx + 12000);
  assert.equal(
    admLimitsSlice.includes('+ Нов строителен обект'),
    false,
    'adm_limits must NOT contain "+ Нов строителен обект" button'
  );

  // 4) nom_catalog uom-pill renders short base unit {u}
  assert.ok(
    nomSrc.includes('<span className="uom-pill">{u}</span>'),
    'nom_catalog must render short base unit {u} inside .uom-pill'
  );
});
