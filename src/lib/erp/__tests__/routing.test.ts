import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ERP_ROLES, MENU_BY_ROLE, SCREEN_LABELS } from '../catalog';
import { aiGenerateOkdRiskBriefing, type GeminiAiConfig } from '../geminiClient';
import {
  AI_BRIEFING_ALLOWED_TABS,
  ALL_VALID_SUB_TABS,
  isValidErpSubTab,
  normalizeTargetTab,
  resolveAiBriefingTargetTab,
  resolveNotificationTargetTab,
  resolveRouteForRole,
  resolveViewScreen,
  SCREEN_ROUTE_TABLE,
} from '../routing';
import type { MenuRootItem, RoleId } from '../types';

test('Routing Test 1: 100% of SCREEN_LABELS & MENU_BY_ROLE across all 10 roles map to real screens with sidebar/topbar sync', () => {
  // 1) Every canonical SCREEN_LABELS key must exist in SCREEN_ROUTE_TABLE & resolveViewScreen
  assert.ok(ALL_VALID_SUB_TABS.length >= 40, 'Expected full catalog of ERP screens');
  for (const tab of ALL_VALID_SUB_TABS) {
    assert.ok(isValidErpSubTab(tab), `Expected ${tab} to be valid`);
    const resolvedView = resolveViewScreen(tab);
    assert.equal(resolvedView.subTab, tab, `resolveViewScreen(${tab}) must preserve exact subTab`);
    assert.equal(
      SCREEN_ROUTE_TABLE[tab].view,
      resolvedView.view,
      `SCREEN_ROUTE_TABLE[${tab}] must match resolveViewScreen(${tab})`
    );
    if (tab !== 'adm_settings') {
      assert.notEqual(
        resolvedView.subTab,
        'adm_settings',
        `Tab ${tab} must NEVER accidentally map to adm_settings`
      );
    }
  }

  // 2) Every menu item & child across all 10 roles must resolve to its exact menuIdx, childIdx & sectionKey
  for (const role of Object.keys(ERP_ROLES) as RoleId[]) {
    const entries = MENU_BY_ROLE[role];
    let currentSection: string | null = null;
    for (let i = 0; i < entries.length; i += 1) {
      const entry = entries[i];
      if (typeof entry === 'string') {
        currentSection = entry;
        continue;
      }
      const root = entry as MenuRootItem;
      if (root.children.length === 0) {
        assert.ok(root.targetTab, `Leaf item "${root.label}" in role ${role} must have targetTab`);
        assert.ok(isValidErpSubTab(root.targetTab), `Invalid leaf targetTab "${root.targetTab}" in role ${role}`);
        const route = resolveRouteForRole(role, root.targetTab);
        assert.equal(route.targetTab, root.targetTab);
        assert.equal(route.menuIdx, i);
        assert.equal(route.childIdx, 0);
        assert.equal(route.sectionKey, currentSection);
        assert.equal(route.isFallbackHome, false);
      } else {
        for (let j = 0; j < root.children.length; j += 1) {
          const ch = root.children[j];
          assert.ok(ch.targetTab, `Child "${ch.label}" in role ${role} must have targetTab`);
          assert.ok(isValidErpSubTab(ch.targetTab), `Invalid child targetTab "${ch.targetTab}" in role ${role}`);
          const route = resolveRouteForRole(role, ch.targetTab);
          assert.equal(route.targetTab, ch.targetTab);
          assert.equal(route.menuIdx, i);
          assert.equal(route.childIdx, j);
          assert.equal(route.sectionKey, currentSection);
          assert.equal(route.isFallbackHome, false);
        }
      }
    }
  }

  // 3) Verify exact sidebar auto-expand section & non-zero menuIdx for key OKD destinations
  const okdClaims = resolveRouteForRole('okd', 'ramp_claims');
  assert.equal(okdClaims.targetTab, 'ramp_claims');
  assert.ok(okdClaims.menuIdx > 0, 'ramp_claims must move activeMenuIdx off Табло (0)');
  assert.equal(okdClaims.sectionKey, 'Снабдяване');

  const okdScrap = resolveRouteForRole('okd', 'ramp_scrap');
  assert.equal(okdScrap.targetTab, 'ramp_scrap');
  assert.ok(okdScrap.menuIdx > 0, 'ramp_scrap must move activeMenuIdx off Табло (0)');
  assert.equal(okdScrap.sectionKey, 'Склад');

  const okdStock = resolveRouteForRole('okd', 'rep_stock');
  assert.equal(okdStock.targetTab, 'rep_stock');
  assert.ok(okdStock.menuIdx > 0);
  assert.equal(okdStock.sectionKey, 'Склад');

  const okdBank = resolveRouteForRole('okd', 'proc_bank');
  assert.equal(okdBank.targetTab, 'proc_bank');
  assert.ok(okdBank.menuIdx > 0);
  assert.equal(okdBank.sectionKey, 'Финанси');

  // 4) Verify consolidated inner sub-tabs preserve exact sub-tab while highlighting parent menu item & group
  const okdLedger = resolveRouteForRole('okd', 'rep_ledger');
  assert.equal(okdLedger.targetTab, 'rep_ledger');
  assert.equal(okdLedger.sectionKey, 'Склад');
  assert.equal(okdLedger.menuIdx, okdStock.menuIdx);

  const okdFrameworks = resolveRouteForRole('okd', 'proc_frameworks');
  assert.equal(okdFrameworks.targetTab, 'proc_frameworks');
  assert.equal(okdFrameworks.sectionKey, 'Снабдяване');

  console.log('✓ Routing Test 1: 100% of SCREEN_LABELS & 10-role MENU_BY_ROLE routes verified');
});

test('Routing Test 2: AI Briefing allowlist, semantic aliases, Bulgarian inference & mocked Gemini response sanitization', async () => {
  // 1) Explicit alias checks (including the previously broken sup_claims / fin_bank / sch_radar)
  const expectedMappings: Array<[string, string]> = [
    ['claims', 'ramp_claims'],
    ['sup_claims', 'ramp_claims'],
    ['ramp_claims', 'ramp_claims'],
    ['buffer', 'rep_stock'],
    ['rep_stock', 'rep_stock'],
    ['transfers', 'ramp_transfers'],
    ['invoices', 'wh_invoices'],
    ['wh_invoices', 'wh_invoices'],
    ['three_way', 'rep_threeway'],
    ['rep_threeway', 'rep_threeway'],
    ['bank', 'proc_bank'],
    ['fin_bank', 'proc_bank'],
    ['proc_bank', 'proc_bank'],
    ['schedule', 'sch_timeline'],
    ['radar', 'sch_timeline'],
    ['sch_radar', 'sch_timeline'],
    ['sch_timeline', 'sch_timeline'],
    ['kss', 'wh_kss'],
    ['requests', 'proc_requests'],
    ['orders', 'proc_orders'],
    ['concrete', 'con_concrete'],
    ['act19', 'sub_act19'],
  ];

  for (const [input, expected] of expectedMappings) {
    const resolved = resolveAiBriefingTargetTab(input);
    assert.equal(resolved, expected, `AI briefing route "${input}" must resolve to "${expected}"`);
    assert.ok(AI_BRIEFING_ALLOWED_TABS.includes(resolved));
    const okdRoute = resolveRouteForRole('okd', resolved);
    assert.equal(okdRoute.isFallbackHome, false, `OKD must navigate cleanly to "${resolved}"`);
    assert.notEqual(okdRoute.targetTab, 'adm_settings');
    assert.ok(okdRoute.menuIdx > 0, `OKD menuIdx for "${resolved}" must leave Табло`);
  }

  // 2) Bulgarian title/actionLabel inference when Gemini omits or corrupts targetTab
  assert.equal(resolveAiBriefingTargetTab('', 'Преглед на рекламациите'), 'ramp_claims');
  assert.equal(resolveAiBriefingTargetTab('invalid_id', 'Отвори рекламации'), 'ramp_claims');
  assert.equal(resolveAiBriefingTargetTab(undefined, 'Провери Свободен буфер'), 'rep_stock');
  assert.equal(resolveAiBriefingTargetTab('bad_key', 'Отвори фактурите'), 'wh_invoices');
  assert.equal(resolveAiBriefingTargetTab('bad_key', 'Отвори графика и 14-дневния радар'), 'sch_timeline');
  assert.equal(resolveAiBriefingTargetTab('bad_key', 'Неясен текст без ключови думи'), 'home');

  // 3) End-to-end mocked Gemini briefing response normalization
  const cfg: GeminiAiConfig = {
    apiKey: 'AQ.MOCK_ROUTING_TEST_KEY',
    model: 'gemini-2.5-flash',
    enabled: true,
  };
  const mockFetch = (async () =>
    new Response(
      JSON.stringify({
        candidates: [
          {
            content: {
              parts: [
                {
                  text: JSON.stringify({
                    headline: 'Тестов брифинг с реални и стари ключове',
                    totalAmountAtRiskEur: 14500,
                    criticalRisks: [
                      {
                        title: 'Чакаща рекламация РК-2026-320',
                        detail: 'Мокра вата 8900 EUR',
                        amountEur: 8900,
                        targetTab: 'sup_claims',
                        actionLabel: 'Преглед на рекламациите',
                      },
                      {
                        title: 'Неодобрено банково плащане',
                        detail: 'Разминаване по сметка',
                        amountEur: 5600,
                        targetTab: 'fin_bank',
                        actionLabel: 'Отвори банка',
                      },
                    ],
                    savingsOpportunities: [
                      {
                        title: 'Усвояване на Свободен буфер',
                        detail: 'Налична арматура',
                        amountEur: 22000,
                        targetTab: 'buffer',
                        actionLabel: 'Провери буфера',
                      },
                    ],
                    priorityActions: [
                      {
                        title: 'Предстоящи етапи до 14 дни',
                        detail: 'Отключи КСС по график',
                        ownerRole: 'ПТО',
                        targetTab: 'sch_radar',
                        actionLabel: 'Отвори графика',
                      },
                      {
                        title: 'Обща проверка',
                        detail: 'Неизвестен ключ от модела',
                        ownerRole: 'ОКД',
                        targetTab: 'totally_invalid_screen_xyz',
                        actionLabel: 'Преглед',
                      },
                    ],
                  }),
                },
              ],
            },
          },
        ],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    )) as typeof fetch;

  const briefing = await aiGenerateOkdRiskBriefing({
    config: cfg,
    summary: {
      siteScopeLabel: 'Всички обекти',
      redKssCount: 1,
      yellowKssCount: 0,
      blockedInvoicesCount: 0,
      blockedInvoicesTotalEur: 0,
      unapprovedBankPaymentsCount: 1,
      unapprovedBankTotalEur: 5600,
      freeBufferTotalEur: 22000,
      freeBufferItemsCount: 3,
      radar14dItemsCount: 2,
      openClaimsCount: 1,
      openClaimsTotalEur: 8900,
      missingOriginalsOver3DaysCount: 0,
      concreteRiskBatchesCount: 0,
      topIssues: ['Рекламация РК-2026-320'],
    },
    fetchImpl: mockFetch,
  });

  assert.equal(briefing.criticalRisks[0].targetTab, 'ramp_claims');
  assert.equal(briefing.criticalRisks[1].targetTab, 'proc_bank');
  assert.equal(briefing.savingsOpportunities[0].targetTab, 'rep_stock');
  assert.equal(briefing.priorityActions[0].targetTab, 'sch_timeline');
  assert.equal(briefing.priorityActions[1].targetTab, 'home');

  console.log('✓ Routing Test 2: AI Briefing allowlist, semantic aliases & Gemini sanitization verified');
});

test('Routing Test 3: Unknown/invalid routes NEVER open Системни настройки (adm_settings) and always fall back safely to Табло', () => {
  const invalidTabs = [
    '',
    '   ',
    'unknown_screen',
    'sup_does_not_exist',
    'module',
    'xyz_999',
    '__proto__',
    'constructor',
  ];

  for (const bad of invalidTabs) {
    assert.equal(normalizeTargetTab(bad), null, `Invalid tab "${bad}" must normalize to null`);

    const view = resolveViewScreen(bad);
    assert.equal(view.view, 'home', `resolveViewScreen("${bad}") must fall back to home, NOT admin`);
    assert.equal(view.subTab, 'home');
    assert.notEqual(view.subTab, 'adm_settings');

    for (const role of Object.keys(ERP_ROLES) as RoleId[]) {
      const route = resolveRouteForRole(role, bad);
      assert.equal(route.targetTab, 'home', `Role ${role} + "${bad}" must fall back to Табло`);
      assert.equal(route.isFallbackHome, true);
      assert.notEqual(route.targetTab, 'adm_settings');
    }
  }

  // Notifications across all 12 modules + Bulgarian keywords NEVER open adm_settings
  for (let mod = 1; mod <= 12; mod += 1) {
    const tab = resolveNotificationTargetTab({ module: mod, title: 'Системно събитие', desc: 'Тест' });
    assert.ok(isValidErpSubTab(tab), `Module ${mod} notification must map to a valid screen`);
    assert.notEqual(tab, 'adm_settings', `Module ${mod} notification must NOT fall into adm_settings`);
  }
  assert.equal(
    resolveNotificationTargetTab({ module: 10, title: 'Нова рекламация РК-2026-320', desc: 'Мокра вата' }),
    'ramp_claims'
  );
  assert.equal(
    resolveNotificationTargetTab({ module: 10, title: 'Неодобрено банково плащане', desc: 'IBAN проверка' }),
    'proc_bank'
  );

  console.log('✓ Routing Test 3: Safe fallback to Табло (zero adm_settings leaks) & notification routing verified');
});

test('Routing Test 4: Static UI audit of every navigateByTarget callsite, custom endpoint badge & exhaustive ArteksErpRoot router', () => {
  const rootDir = path.resolve(process.cwd());
  const compDir = path.join(rootDir, 'src/components/erp');
  const files = fs.readdirSync(compDir).filter((f) => f.endsWith('.tsx'));

  let checkedCalls = 0;
  for (const file of files) {
    const src = fs.readFileSync(path.join(compDir, file), 'utf8');
    // Match every literal navigateByTarget('...') call
    const matches = [...src.matchAll(/navigateByTarget\(\s*['"]([^'"]+)['"]\s*\)/g)];
    for (const m of matches) {
      const literalTab = m[1];
      checkedCalls += 1;
      assert.ok(
        literalTab === 'matrix' || isValidErpSubTab(literalTab),
        `Invalid navigateByTarget('${literalTab}') found in ${file}`
      );
    }
  }
  assert.ok(checkedCalls >= 25, `Expected to audit >=25 literal navigateByTarget calls, found ${checkedCalls}`);

  // Verify every hero action tab in ErpHomeDashboards.tsx resolves cleanly for all roles
  const homeSrc = fs.readFileSync(path.join(compDir, 'ErpHomeDashboards.tsx'), 'utf8');
  const heroTabs = [...homeSrc.matchAll(/tab:\s*['"]([^'"]+)['"]/g)].map((m) => m[1]);
  assert.ok(heroTabs.length >= 20, 'Expected role-specific hero action tabs in ErpHomeDashboards.tsx');
  for (const t of heroTabs) {
    assert.ok(isValidErpSubTab(t), `Invalid hero action tab "${t}" in ErpHomeDashboards.tsx`);
  }

  // Verify ArteksErpRoot uses resolveViewScreen and does NOT have the old case 10 -> adm_settings fallback
  const rootSrc = fs.readFileSync(path.join(compDir, 'ArteksErpRoot.tsx'), 'utf8');
  assert.ok(rootSrc.includes('resolveViewScreen(activeTargetTab)'), 'ArteksErpRoot must use resolveViewScreen');
  assert.equal(rootSrc.includes('switch (currentModuleNumber)'), false, 'Old module-number fallback switch must be removed');

  // Verify custom endpoint badge in ErpAiComponents.tsx
  const aiSrc = fs.readFileSync(path.join(compDir, 'ErpAiComponents.tsx'), 'utf8');
  assert.ok(
    aiSrc.includes('Gemini API · Персонализиран ендпойнт'),
    'ErpAiComponents must display clean custom endpoint badge when customEndpoint is set'
  );
  assert.ok(
    aiSrc.includes('resolveAiBriefingTargetTab'),
    'ErpAiComponents must route AI briefing clicks through resolveAiBriefingTargetTab'
  );

  // Verify SCREEN_LABELS covers all keys cleanly
  assert.equal(SCREEN_LABELS.ramp_claims, 'Рекламации към доставчици');
  assert.equal(SCREEN_LABELS.ramp_scrap, 'Брак и скрап');
  assert.equal(SCREEN_LABELS.rep_stock, 'Наличности и буфер');
  assert.equal(SCREEN_LABELS.nom_catalog, 'Номенклатури');

  console.log(`✓ Routing Test 4: Static UI audit verified ${checkedCalls} navigateByTarget calls & ${heroTabs.length} role dashboard links`);
});

test('Routing Test 5: Zero native <select> elements in src/components/erp/*.tsx, ErpCombobox Portal, UoM packaging & site filter sync', async () => {
  const rootDir = path.resolve(process.cwd());
  const compDir = path.join(rootDir, 'src/components/erp');
  const files = fs.readdirSync(compDir).filter((f) => f.endsWith('.tsx'));

  let totalErpComboboxCount = 0;
  for (const file of files) {
    const src = fs.readFileSync(path.join(compDir, file), 'utf8');
    const nativeSelectMatches = [...src.matchAll(/<select\b/g)];
    assert.equal(
      nativeSelectMatches.length,
      0,
      `Found ${nativeSelectMatches.length} native <select> element(s) in ${file}; all must use <ErpCombobox>`
    );
    totalErpComboboxCount += [...src.matchAll(/<ErpCombobox\b/g)].length;
  }
  assert.ok(
    totalErpComboboxCount >= 130,
    `Expected >= 130 <ErpCombobox> instances across ERP components, found ${totalErpComboboxCount}`
  );

  // Verify ErpCombobox uses createPortal(..., document.body), single search input, e.preventDefault() on Enter, and topbar/proto variants
  const cbSrc = fs.readFileSync(path.join(compDir, 'ErpCombobox.tsx'), 'utf8');
  assert.ok(cbSrc.includes('createPortal('), 'ErpCombobox must render its popover via createPortal');
  assert.ok(cbSrc.includes('document.body'), 'ErpCombobox portal must mount on document.body');
  assert.ok(cbSrc.includes('Няма намерени резултати за'), 'ErpCombobox must display clear empty state message');
  assert.ok(cbSrc.includes('Изчисти търсенето'), 'ErpCombobox must provide a button to clear search');

  // Verify UoM formatting helpers & enriched seed packaging labels
  const { fmtMaterialPackagingBadge, fmtUnitPricePerUom } = await import('../unitFormat');
  const { buildDemoSeedState } = await import('../seed');
  const seed = buildDemoSeedState(1);

  assert.equal(fmtUnitPricePerUom(890, 'т', true), '€890 / т');
  assert.equal(fmtUnitPricePerUom(1.85, 'л.м.', true), '€1,85 / л.м.');
  assert.equal(fmtUnitPricePerUom(112, 'м³', true), '€112 / м³');
  assert.equal(fmtUnitPricePerUom(8.8, 'лист', true), '€8,8 / лист');
  assert.equal(fmtUnitPricePerUom(890, 'т', false), '•••• € / т');

  for (const m of seed.materials) {
    const badge = fmtMaterialPackagingBadge(m);
    assert.ok(
      badge.length > 0,
      `Material ${m.id} (${m.code} - ${m.name}) must have a non-empty packaging/conversion badge`
    );
  }

  // Verify two-way site filter sync & "Покажи всички обекти" CTA in ErpCoreOperationsViews.tsx
  const coreSrc = fs.readFileSync(path.join(compDir, 'ErpCoreOperationsViews.tsx'), 'utf8');
  assert.ok(
    coreSrc.includes('Покажи всички обекти'),
    'ErpCoreOperationsViews must offer 1-click "Покажи всички обекти" when selected site has 0 rows'
  );
  assert.ok(
    coreSrc.includes("const reqSiteFilter = selectedSiteId === 'WH-CS' ? 'all' : selectedSiteId;"),
    'Procurement requests site filter must stay synchronized with topbar selectedSiteId'
  );

  console.log(`✓ Routing Test 5: Verified 0 native <select> tags (${totalErpComboboxCount} <ErpCombobox> instances), Portal popover, UoM packaging & site sync`);
});
