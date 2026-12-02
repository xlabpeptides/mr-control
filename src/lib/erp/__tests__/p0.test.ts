import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { resolveErpSessionBootstrap } from '../authGuard';
import { ErpEngine, verifyUserPinCode } from '../engine';
import { computeDistanceMeters, evaluateSiteGeofence } from '../geofence';
import {
  canPerformAction,
  ERP_OWNER_EMAIL,
  getModuleAccess,
  resolveAuthenticatedRole,
} from '../rbac';
import { InMemoryErpRepository } from '../repository';
import { buildDemoSeedState } from '../seed';
import type { ActorContext, RoleId } from '../types';

function makeActor(realRole: RoleId): ActorContext {
  return {
    actorId: `USR-${realRole.toUpperCase()}`,
    actorName: 'Тест потребител',
    actorEmail: `${realRole}@arteks.bg`,
    realRole,
    simulatedRole: realRole,
    systemMode: 'demo',
  };
}

test('P0 & P3: Owner-only RBAC, 50 parallel gapless counters, Haversine geofence, PIN check & dev gating', async () => {

  // P0.1: Only owner email gets 'okd'; every other email gets 'none' and empty state (zero data)
  assert.equal(resolveAuthenticatedRole(ERP_OWNER_EMAIL), 'okd');
  assert.equal(resolveAuthenticatedRole('  EVGENI.GELOV@GMAIL.COM '), 'okd');
  assert.equal(resolveAuthenticatedRole('unknown@arteks.bg'), 'none');
  assert.equal(resolveAuthenticatedRole('cs@arteks.bg'), 'none');
  assert.equal(resolveAuthenticatedRole(''), 'none');
  assert.equal(resolveAuthenticatedRole(null), 'none');
  assert.equal(resolveAuthenticatedRole(undefined), 'none');

  const deniedSession = resolveErpSessionBootstrap('unauthorized@othercompany.bg');
  assert.equal(deniedSession.realRole, 'none');
  assert.equal(deniedSession.allowed, false);
  assert.equal(deniedSession.allowDataSync, false);
  assert.equal(deniedSession.deniedScreenTitle, 'Нямате достъп');
  assert.equal(deniedSession.initialState.sites.length, 0, 'Denied session must have 0 sites');
  assert.equal(deniedSession.initialState.users.length, 0, 'Denied session must have 0 users');
  assert.equal(deniedSession.initialState.materials.length, 0, 'Denied session must have 0 materials');
  assert.equal(deniedSession.initialState.orders.length, 0, 'Denied session must have 0 orders');
  assert.equal(deniedSession.initialState.invoices.length, 0, 'Denied session must have 0 invoices');

  const ownerSession = resolveErpSessionBootstrap(ERP_OWNER_EMAIL);
  assert.equal(ownerSession.realRole, 'okd');
  assert.equal(ownerSession.allowed, true);
  assert.equal(ownerSession.allowDataSync, true);
  assert.ok(ownerSession.initialState.sites.length > 0);

  const forcedNoneCtx = {
    ...makeActor('ceo'),
    realRole: 'none' as unknown as RoleId,
    simulatedRole: 'none' as unknown as RoleId,
  };
  assert.equal(canPerformAction(forcedNoneCtx, 'view_module', 1), false);
  assert.equal(getModuleAccess('none' as unknown as RoleId, 1), '-');

  // Static verification that ArteksErpRoot checks realRole === 'none' and renders 'Нямате достъп'
  const rootSrc = fs.readFileSync(
    path.resolve(__dirname, '../../../components/erp/ArteksErpRoot.tsx'),
    'utf8'
  );
  assert.ok(rootSrc.includes("if (realRole === 'none')"));
  assert.ok(rootSrc.includes('Нямате достъп'));

  // Verify zero Math.random() remains in engine.ts or context.tsx
  const engineSrc = fs.readFileSync(path.resolve(__dirname, '../engine.ts'), 'utf8');
  const contextSrc = fs.readFileSync(path.resolve(__dirname, '../context.tsx'), 'utf8');
  assert.equal(engineSrc.includes('Math.random'), false, 'engine.ts must not contain Math.random');
  assert.equal(contextSrc.includes('Math.random'), false, 'context.tsx must not contain Math.random');
  console.log('✓ P0.1: Unknown email receives role "none", empty state, and "Нямате достъп" guard');

  // P0.3: 50 parallel creations produce 50 unique, gapless sequential document numbers
  const repo = new InMemoryErpRepository(buildDemoSeedState(1));
  const engine = new ErpEngine(repo);
  const year = new Date().getFullYear();

  const buyerCtx = makeActor('buyer');
  const parallelOffers = await Promise.all(
    Array.from({ length: 50 }, (_, idx) =>
      engine.createOffer(
        {
          ...buyerCtx,
          idempotencyKey: `P0-OFFER-${idx}`,
        },
        {
          supplierId: 'SUP-01',
          siteId: 'SITE-AV01',
          materialId: 'MAT-01',
          unitPriceEur: 120 + idx * 0.01,
          validUntil: '2026-12-31',
          isFramework: false,
          isClosedOffer: false,
        }
      )
    )
  );

  assert.equal(parallelOffers.length, 50);
  const codes = parallelOffers.map((o) => o.code);
  const uniqueCodes = new Set(codes);
  assert.equal(uniqueCodes.size, 50, 'All 50 parallel offer numbers must be unique');

  const parsedNums = codes
    .map((c) => {
      const m = new RegExp(`^ОФ-${year}-(\\d{4})$`).exec(c);
      assert.ok(m, `Unexpected sequential code format: ${c}`);
      return Number(m[1]);
    })
    .sort((a, b) => a - b);

  const expectedStart = year === 2026 ? 162 : 1;
  for (let i = 0; i < 50; i++) {
    assert.equal(
      parsedNums[i],
      expectedStart + i,
      `Gapless sequence check failed at index ${i}: expected ${expectedStart + i}, got ${parsedNums[i]}`
    );
  }

  // Verify 50 parallel requests also yield 50 unique gapless ЗП codes
  const smCtx = makeActor('site_manager');
  const parallelRequests = await Promise.all(
    Array.from({ length: 50 }, (_, idx) =>
      engine.createRequest(
        {
          ...smCtx,
          idempotencyKey: `P0-REQ-${idx}`,
        },
        {
          siteId: 'SITE-AV01',
          brigadeId: 'BRG-01',
          materialId: 'MAT-01',
          quantity: 1 + idx,
          neededDate: '2026-11-25',
          comment: `Паралелна заявка #${idx + 1}`,
        }
      )
    )
  );
  const reqCodes = parallelRequests.map((r) => r.code);
  assert.equal(new Set(reqCodes).size, 50);
  const reqNums = reqCodes
    .map((c) => Number(c.split('-').pop()))
    .sort((a, b) => a - b);
  const expectedReqStart = year === 2026 ? 865 : 1;
  for (let i = 0; i < 50; i++) {
    assert.equal(reqNums[i], expectedReqStart + i);
  }

  console.log('✓ P0.3: 50 parallel creations produce 50 unique gapless sequential numbers (ОФ & ЗП)');

  // P1.5 & P3: Real geofence Haversine calculation, PIN verification, no fake captures, dev gating
  const seedState = buildDemoSeedState(1);
  const siteAv01 = seedState.sites.find((s) => s.id === 'SITE-AV01')!;
  const sameSpotDist = computeDistanceMeters(siteAv01.lat, siteAv01.lng, siteAv01.lat, siteAv01.lng);
  assert.equal(sameSpotDist, 0);
  const insideGeo = evaluateSiteGeofence(siteAv01.lat + 0.001, siteAv01.lng, siteAv01, 350);
  assert.equal(insideGeo.inside, true);
  assert.ok(insideGeo.distanceM > 50 && insideGeo.distanceM <= 350);
  const outsideGeo = evaluateSiteGeofence(siteAv01.lat + 0.05, siteAv01.lng, siteAv01, 350);
  assert.equal(outsideGeo.inside, false);
  assert.ok(outsideGeo.distanceM > 350);

  const pinTargetUser = seedState.users.find((u) => u.active !== false && u.pinCode);
  assert.ok(pinTargetUser && pinTargetUser.pinCode, 'Expected at least one seeded active user with PIN');
  const pinFailEmpty = verifyUserPinCode(seedState.users, '', pinTargetUser.id);
  assert.equal(pinFailEmpty.ok, false);
  const pinFailWrong = verifyUserPinCode(seedState.users, '0000', pinTargetUser.id);
  assert.equal(pinFailWrong.ok, false);
  const pinPass = verifyUserPinCode(seedState.users, pinTargetUser.pinCode, pinTargetUser.id);
  assert.equal(pinPass.ok, true);
  if (pinPass.ok) {
    assert.equal(pinPass.user.id, pinTargetUser.id);
  }

  const opsUiSrc = fs.readFileSync(
    path.resolve(__dirname, '../../../components/erp/ErpOperationsModules.tsx'),
    'utf8'
  );
  assert.equal(engineSrc.includes('rampa_live_capture.jpg'), false);
  assert.equal(engineSrc.includes('rebar_weighbridge_photo.jpg'), false);
  assert.equal(opsUiSrc.includes('rampa_live_capture.jpg'), false);
  assert.equal(opsUiSrc.includes('rebar_weighbridge_photo.jpg'), false);

  const appSrc = fs.readFileSync(path.resolve(__dirname, '../../../components/App.tsx'), 'utf8');
  const chromeSrc = fs.readFileSync(
    path.resolve(__dirname, '../../../components/erp/ErpShellChrome.tsx'),
    'utf8'
  );
  assert.ok(rootSrc.includes("process.env.NEXT_PUBLIC_ERP_DEV === '1'"));
  assert.ok(chromeSrc.includes("process.env.NEXT_PUBLIC_ERP_DEV === '1'"));
  assert.ok(appSrc.includes("process.env.NEXT_PUBLIC_ERP_DEV === '1'"));
  assert.ok(!rootSrc.includes("from './ErpInteractivePresentation'"), 'No static import of ErpInteractivePresentation in ArteksErpRoot');
});
