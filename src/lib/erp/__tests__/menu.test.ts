import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ERP_ROLES,
  ERP_SECTION_ZONE,
  ERP_SIDEBAR_SECTIONS,
  ERP_SPEC_ITEMS,
  MENU_BY_ROLE,
  refsToItems,
  SCREEN_LABELS,
} from '../catalog';
import type { MenuRootItem, RoleId } from '../types';

test('4-Zone / 8-Group MENU_BY_ROLE, 10-Role RBAC Matrix, 73/73 ТЗ Reachability, Clean Labels & Tablet Storekeeper', () => {
  // 1) OKD menu exposes standalone Табло + Одобрения at top (no accordion section wrapper) + 8 functional groups
  const okdFirst = MENU_BY_ROLE.okd[0];
  const okdSecond = MENU_BY_ROLE.okd[1];
  assert.notEqual(typeof okdFirst, 'string', 'Табло must sit directly at top level without a section wrapper');
  assert.equal((okdFirst as MenuRootItem).targetTab, 'home');
  assert.equal((okdFirst as MenuRootItem).label, 'Табло');
  assert.notEqual(typeof okdSecond, 'string', 'Одобрения must sit directly in Начало zone');
  assert.equal((okdSecond as MenuRootItem).targetTab, 'adm_approvals');
  assert.equal((okdSecond as MenuRootItem).label, 'Одобрения');

  const okdSections = MENU_BY_ROLE.okd.filter((e): e is string => typeof e === 'string');
  assert.deepEqual(
    okdSections,
    [...ERP_SIDEBAR_SECTIONS],
    `OKD sidebar must have the exact 8 collapsible groups: ${ERP_SIDEBAR_SECTIONS.join(', ')}`
  );
  for (const sec of ERP_SIDEBAR_SECTIONS) {
    assert.ok(ERP_SECTION_ZONE[sec], `Section ${sec} must map to a sidebar zone`);
  }

  // 2) Verify every role has clean, non-empty menu entries, no duplicate targetTabs, and zero ТЗ numeric codes in labels
  for (const role of Object.keys(ERP_ROLES) as RoleId[]) {
    const entries = MENU_BY_ROLE[role];
    assert.ok(entries.length > 0, `Role ${role} must have menu entries`);

    const roots = entries.filter((e): e is MenuRootItem => typeof e !== 'string');
    const seenTabs = new Set<string>();
    for (const root of roots) {
      assert.ok(root.label.trim().length > 0, `Empty root label for role ${role}`);
      assert.equal(
        /\b\d+\.\d+\b/.test(root.label),
        false,
        `Label "${root.label}" for role ${role} must not contain ТЗ codes`
      );

      if (root.children.length === 0) {
        assert.ok(root.targetTab, `Leaf item "${root.label}" for role ${role} must define targetTab`);
        assert.equal(seenTabs.has(root.targetTab), false, `Duplicate targetTab ${root.targetTab} in role ${role}`);
        seenTabs.add(root.targetTab);
      } else {
        for (const ch of root.children) {
          assert.ok(ch.targetTab, `Child item "${ch.label}" for role ${role} must define targetTab`);
          assert.equal(seenTabs.has(ch.targetTab), false, `Duplicate targetTab ${ch.targetTab} in role ${role}`);
          seenTabs.add(ch.targetTab);
          assert.equal(
            ch.label,
            SCREEN_LABELS[ch.targetTab as keyof typeof SCREEN_LABELS],
            `Child "${ch.label}" for role ${role} must match SCREEN_LABELS['${ch.targetTab}']`
          );
          assert.equal(
            /\b\d+\.\d+\b/.test(ch.label),
            false,
            `Child label "${ch.label}" for role ${role} must not contain ТЗ codes`
          );
        }
      }
    }
  }
  console.log('✓ Menu Test: All 10 roles follow 8-group RBAC structure with unique targetTabs and zero ТЗ codes');

  // 3) Verify ALL 73 spec items (1.1..12.5 including 2.13) are reachable from okd menu
  const okdRoots = MENU_BY_ROLE.okd.filter((e): e is MenuRootItem => typeof e !== 'string');
  const coveredCodes = new Set<string>();
  const okdTabs = new Set<string>();

  for (const root of okdRoots) {
    if (root.targetTab) okdTabs.add(root.targetTab);
    refsToItems(root.refs).forEach((s) => coveredCodes.add(s.code));
    for (const ch of root.children) {
      if (ch.targetTab) okdTabs.add(ch.targetTab);
      refsToItems(ch.refs).forEach((s) => coveredCodes.add(s.code));
    }
  }

  const missingCodes = ERP_SPEC_ITEMS.map((i) => i.code).filter((c) => !coveredCodes.has(c));
  assert.deepEqual(
    missingCodes,
    [],
    `All 73 spec items must be reachable from okd menu, missing: ${missingCodes.join(', ')}`
  );
  assert.equal(coveredCodes.size, 73);
  console.log('✓ Menu Test: All 73 ТЗ items (1.1–12.5 + 2.13) are reachable from the OKD 8-group menu');

  // 4) Verify dedicated targetTabs in OKD menu including the newly separated ramp_scrap & ramp_claims
  for (const requiredTab of [
    'adm_inspections',
    'adm_abc',
    'adm_settings',
    'adm_audit',
    'adm_import',
    'adm_limits',
    'adm_roles',
    'adm_approvals',
    'proc_tenders',
    'rep_threeway',
    'ramp_live',
    'ramp_claims',
    'ramp_scrap',
    'wh_kss',
    'sch_timeline',
    'nom_catalog',
    'nom_partners',
    'nom_staff',
  ]) {
    assert.ok(okdTabs.has(requiredTab), `OKD menu must expose dedicated targetTab "${requiredTab}"`);
  }

  // 5) Tablet Storekeeper role: strictly flat (Табло + 3 primary tablet operations), zero section dividers
  const storekeeperEntries = MENU_BY_ROLE.storekeeper;
  assert.equal(storekeeperEntries.length, 4, 'Storekeeper must have Табло + 3 primary tablet screens');
  for (const entry of storekeeperEntries) {
    assert.notEqual(typeof entry, 'string', 'Tablet storekeeper must stay flat without section dividers');
    const item = entry as MenuRootItem;
    assert.equal(item.children.length, 0, 'Tablet storekeeper item must be flat');
    assert.ok(item.label.length <= 22, `Tablet storekeeper button "${item.label}" exceeds 22 chars`);
  }

  // 6) Verify exact corporate Bulgarian labels from specification
  assert.equal(SCREEN_LABELS.nom_catalog, 'Номенклатури');
  assert.equal(SCREEN_LABELS.adm_limits, 'Аларми и отклонения');
  assert.equal(SCREEN_LABELS.ramp_claims, 'Рекламации към доставчици');
  assert.equal(SCREEN_LABELS.ramp_scrap, 'Брак и скрап');
  assert.equal(SCREEN_LABELS.sub_act19, 'Акт 19 и подизпълнители');
  assert.equal(SCREEN_LABELS.vip_main, 'Клиентски промени');
  assert.equal(SCREEN_LABELS.con_concrete, 'Бетон, арматура и отпадъци');
  assert.equal(SCREEN_LABELS.wh_invoices, 'Фактури и заприхождаване');
  assert.equal(SCREEN_LABELS.proc_bank, 'Банков файл и плащания');
  assert.equal(SCREEN_LABELS.kpi_cost, 'Себестойност по обекти');
  assert.equal(SCREEN_LABELS.kpi_effect, 'Аналитика и KPI');

  for (const label of Object.values(SCREEN_LABELS)) {
    assert.equal(
      /\((?:ПОР|KPI|Таблет|Офис|Фаза \d+)\)/.test(label),
      false,
      `SCREEN_LABELS must not contain parenthesized technical abbreviations: "${label}"`
    );
  }
  console.log('✓ Menu Test: All 8 groups, 10 roles, ramp_scrap split & exact Bulgarian labels verified');
});
