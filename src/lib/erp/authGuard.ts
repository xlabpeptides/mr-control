import { type AuthenticatedRole, resolveAuthenticatedRole } from './rbac';
import { buildDemoSeedState, createEmptyErpStateSnapshot } from './seed';
import type { ErpStateSnapshot, ErpUser } from './types';

export interface ErpSessionBootstrap {
  realRole: AuthenticatedRole;
  allowed: boolean;
  allowDataSync: boolean;
  initialState: ErpStateSnapshot;
  deniedScreenTitle: string;
}

/**
 * Access guard shared by ErpProvider and unit tests.
 * - The owner email always receives 'okd'.
 * - Pilot employees are admitted with their real role when an active, non-archived
 *   registered user (or `erp_access` record) with the same email is supplied in `users`.
 * - Unknown / inactive / archived emails resolve strictly to role 'none' with an empty snapshot
 *   (zero seed or production records loaded into memory).
 */
export function resolveErpSessionBootstrap(
  userEmail: string | null | undefined,
  seedSnapshot?: ErpStateSnapshot,
  users?: ErpUser[]
): ErpSessionBootstrap {
  const realRole = resolveAuthenticatedRole(userEmail, undefined, users);
  if (realRole === 'none') {
    return {
      realRole: 'none',
      allowed: false,
      allowDataSync: false,
      initialState: createEmptyErpStateSnapshot(),
      deniedScreenTitle: 'Нямате достъп',
    };
  }
  return {
    realRole,
    allowed: true,
    allowDataSync: true,
    initialState: seedSnapshot ?? buildDemoSeedState(1),
    deniedScreenTitle: 'Нямате достъп',
  };
}
