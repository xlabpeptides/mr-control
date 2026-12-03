import { ERP_ROLES } from './catalog';
import {
  type AccessLevel,
  type ActionKind,
  type ActorContext,
  type ErpUser,
  type GlobalSettings,
  type ModuleNumber,
  PermissionError,
  type RoleId,
} from './types';

export const ERP_OWNER_EMAIL = 'evgeni.gelov@gmail.com';
export type AuthenticatedRole = RoleId | 'none';

/**
 * Единно правило за активен достъп на служител (ползва се и от resolveAuthenticatedRole,
 * и от синхронизацията на erp_access): само employmentStatus 'active' (или липсващ при стари записи)
 * дава достъп; 'leave', 'left' и 'inactive' блокират входа еднакво.
 */
export function isEmploymentAccessActive(
  user: Pick<ErpUser, 'active' | 'archived' | 'employmentStatus'>
): boolean {
  return (
    user.active !== false &&
    !user.archived &&
    (user.employmentStatus === undefined || user.employmentStatus === 'active')
  );
}

/**
 * Resolves authenticated login role for a Firebase user email.
 * - The owner email always receives 'okd'.
 * - When a registered users list is supplied (pilot multi-user mode), an active,
 *   non-archived ErpUser with the same email (case-insensitive) receives its role.
 * - Every other email (unknown / inactive / archived / empty) receives 'none'.
 */
export function resolveAuthenticatedRole(
  userEmail: string | null | undefined,
  ownerEmail: string = ERP_OWNER_EMAIL,
  users?: ErpUser[]
): AuthenticatedRole {
  const emailNorm = (userEmail || '').trim().toLowerCase();
  const ownerNorm = ownerEmail.trim().toLowerCase();
  if (emailNorm && ownerNorm && emailNorm === ownerNorm) {
    return 'okd';
  }
  if (emailNorm && Array.isArray(users) && users.length > 0) {
    const match = users.find(
      (u) => (u.email || '').trim().toLowerCase() === emailNorm && isEmploymentAccessActive(u)
    );
    if (match && ERP_ROLES[match.role]) {
      return match.role;
    }
  }
  return 'none';
}

/**
 * Собственикът на системата (единствено реалният вход с имейла на собственика и роля ОКД).
 * Използва се за действия, разрешени само на собственика (напр. начално зареждане на наличност).
 */
export function isErpOwnerActor(
  ctx: Pick<ActorContext, 'actorEmail' | 'realRole'>,
  ownerEmail: string = ERP_OWNER_EMAIL
): boolean {
  const emailNorm = (ctx.actorEmail || '').trim().toLowerCase();
  return ctx.realRole === 'okd' && emailNorm !== '' && emailNorm === ownerEmail.trim().toLowerCase();
}

/**
 * Resolves the authoritative effective role for an operation.
 * - In LIVE mode, the authenticated profile's realRole is always authoritative;
 *   any UI role simulation selector is ignored.
 * - In DEMO mode, only a real administrator ('okd') may switch to another
 *   simulated role for testing; non-admin users never gain elevated privileges.
 */
export function resolveEffectiveRole(ctx: ActorContext): RoleId {
  if ((ctx.realRole as string) === 'none') {
    return ctx.realRole;
  }
  if (ctx.systemMode === 'live') {
    return ctx.realRole;
  }
  if (ctx.realRole === 'okd') {
    return ERP_ROLES[ctx.simulatedRole] ? ctx.simulatedRole : ctx.realRole;
  }
  return ctx.realRole;
}

export function getModuleAccess(
  role: RoleId,
  moduleOrDashboard: 0 | ModuleNumber,
  settings?: GlobalSettings
): AccessLevel {
  if ((role as string) === 'none') {
    return '-';
  }
  const overrideMatrix = settings?.roleMatrixOverrides?.[role];
  const matrix = overrideMatrix || ERP_ROLES[role]?.matrix;
  if (!matrix) return '-';
  const ch = matrix[moduleOrDashboard];
  if (ch === 'e' || ch === 'p' || ch === 'v' || ch === '-') return ch;
  return '-';
}

export function canViewModule(
  role: RoleId,
  module: ModuleNumber,
  settings?: GlobalSettings
): boolean {
  return getModuleAccess(role, module, settings) !== '-';
}

export function isReadOnlyRole(role: RoleId): boolean {
  return Boolean(ERP_ROLES[role]?.readOnly);
}

/** True for roles allowed to see purchase prices, invoice EUR, supplier offers & margins */
export function canSeePrices(role: RoleId): boolean {
  return !ERP_ROLES[role]?.hidePrices;
}

/** Resolves the fixed site scope for site-bound roles (storekeeper, site_manager) */
export function getLockedSiteIdForRole(
  role: RoleId,
  users: ErpUser[],
  activeEmail?: string
): string | null {
  if (role !== 'storekeeper' && role !== 'site_manager') return null;
  const byEmail = activeEmail
    ? users.find((u) => u.email.toLowerCase() === activeEmail.toLowerCase() && u.role === role)
    : undefined;
  const roleUser = byEmail || users.find((u) => u.role === role && u.active && !u.archived);
  return roleUser?.assignedSiteIds?.[0] || 'SITE-AV01';
}

const ACTION_ALLOWED_ROLES: Record<ActionKind, RoleId[]> = {
  view_module: [
    'okd',
    'ceo',
    'operator',
    'buyer',
    'tpo',
    'cs',
    'storekeeper',
    'site_manager',
    'inspector',
    'accounting',
  ],
  create_site: ['okd'],
  edit_site: ['okd', 'operator', 'tpo'],
  create_dma: ['okd', 'buyer', 'operator', 'cs', 'inspector'],
  move_dma: ['okd', 'cs', 'operator', 'storekeeper', 'site_manager', 'inspector'],
  service_dma: ['okd', 'buyer', 'cs', 'operator', 'site_manager'],
  create_material: ['okd', 'operator', 'buyer', 'tpo'],
  edit_material_price: ['okd', 'buyer', 'operator'],
  create_supplier: ['okd', 'buyer', 'operator'],
  edit_supplier: ['okd', 'buyer', 'operator'],
  create_offer: ['okd', 'buyer', 'operator'],
  create_contract: ['okd', 'buyer', 'tpo', 'operator'],
  create_request: ['okd', 'buyer', 'operator', 'tpo', 'cs', 'site_manager'],
  consolidate_requests: ['okd', 'buyer', 'operator'],
  create_order: ['okd', 'buyer', 'operator'],
  confirm_delivery: ['okd', 'cs', 'operator', 'storekeeper', 'site_manager'],
  issue_material: ['okd', 'cs', 'operator', 'storekeeper', 'site_manager'],
  transfer_material: ['okd', 'cs', 'operator', 'storekeeper', 'site_manager'],
  reserve_stock: ['okd', 'cs', 'buyer', 'operator'],
  book_equipment_rental: ['okd', 'tpo', 'site_manager', 'inspector', 'cs'],
  record_labor: ['okd', 'site_manager', 'tpo', 'operator'],
  confirm_internal_transfer: ['okd', 'cs', 'operator', 'site_manager'],
  return_material: ['okd', 'cs', 'operator', 'storekeeper', 'site_manager', 'inspector'],
  scrap_material: ['okd', 'cs', 'operator', 'storekeeper', 'site_manager'],
  storno_movement: ['okd', 'operator', 'cs'],
  approve_storno: ['okd', 'operator'],
  create_invoice: ['okd', 'operator'],
  approve_invoice: ['okd', 'ceo', 'buyer', 'operator'],
  create_claim: ['okd', 'cs', 'operator', 'buyer', 'storekeeper', 'site_manager'],
  approve_claim: ['okd', 'buyer'],
  reconcile_bank: ['okd', 'operator'],
  manage_bank_batch: ['okd', 'operator'],
  assign_free_buffer: ['okd', 'inspector', 'cs', 'operator'],
  create_subcontractor: ['okd', 'tpo', 'operator', 'buyer'],
  edit_subcontractor: ['okd', 'tpo', 'operator', 'buyer'],
  edit_user: ['okd', 'cs', 'operator'],
  create_act19: ['okd', 'operator', 'tpo', 'site_manager'],
  approve_act19: ['okd'],
  create_rework_damage: ['okd', 'tpo', 'cs', 'site_manager'],
  create_concrete_batch: ['okd', 'tpo', 'cs', 'operator', 'site_manager'],
  record_concrete_sample: ['okd', 'operator', 'tpo', 'site_manager'],
  create_rebar_scrap: ['okd', 'cs', 'operator', 'tpo', 'storekeeper', 'site_manager'],
  create_vip_change: ['okd', 'tpo', 'operator', 'buyer'],
  update_kss_limit: ['okd', 'tpo', 'operator'],
  update_schedule: ['okd', 'tpo', 'site_manager'],
  add_drawing_revision: ['okd', 'tpo'],
  create_inspection: ['okd', 'operator', 'inspector'],
  import_data: ['okd', 'operator', 'tpo'],
  verify_camera_event: ['okd', 'cs', 'inspector'],
  update_gps: ['okd', 'cs', 'inspector', 'site_manager'],
  log_fuel_machinery: ['okd', 'inspector', 'site_manager', 'cs'],
  resolve_alarm: ['okd'],
  update_settings: ['okd'],
  archive_record: ['okd'],
  reset_demo: ['okd'],
  access_dev_mode: ['okd'],
  update_spec_status: ['okd'],
};

export function canPerformAction(
  ctx: ActorContext,
  action: ActionKind,
  module?: ModuleNumber,
  settings?: GlobalSettings
): boolean {
  if ((ctx.realRole as string) === 'none') {
    return false;
  }
  const effective = resolveEffectiveRole(ctx);
  // Изпълнителният директор е read-only за оперативни мутации, с единствено изрично изключение:
  // отключване/одобрение на фактури по ТЗ v7.2 (т. 2.12 / т. 10.15).
  if (
    action !== 'view_module' &&
    isReadOnlyRole(effective) &&
    !(effective === 'ceo' && action === 'approve_invoice')
  ) {
    return false;
  }
  if (
    action === 'access_dev_mode' ||
    action === 'update_spec_status' ||
    action === 'reset_demo' ||
    action === 'update_settings'
  ) {
    // Admin-only governance checks realRole too so simulated non-admins are blocked
    return ctx.realRole === 'okd' && effective === 'okd';
  }
  if (module !== undefined && !canViewModule(effective, module, settings)) {
    return false;
  }
  return ACTION_ALLOWED_ROLES[action]?.includes(effective) ?? false;
}

const ACTION_LABELS_BG: Record<ActionKind, string> = {
  view_module: 'преглед на модул',
  create_site: 'създаване на обект',
  edit_site: 'редакция на обект',
  create_dma: 'завеждане на ДМА / машина',
  move_dma: 'преместване на ДМА',
  service_dma: 'сервизиране на ДМА',
  create_material: 'създаване на материал',
  edit_material_price: 'промяна на цена на материал',
  create_supplier: 'създаване на контрагент',
  edit_supplier: 'редакция на доставчик',
  create_offer: 'добавяне на оферта',
  create_contract: 'сключване на договор',
  create_request: 'създаване на заявка',
  consolidate_requests: 'обединяване на заявки',
  create_order: 'създаване на поръчка',
  confirm_delivery: 'потвърждение на доставка',
  issue_material: 'изписване на материал',
  transfer_material: 'вътрешен трансфер',
  reserve_stock: 'складова резервация',
  book_equipment_rental: 'начисляване на вътрешен наем на техника / кофраж',
  record_labor: 'отчет на собствен труд',
  confirm_internal_transfer: 'потвърждение на вътрешен трансфер',
  return_material: 'връщане на материал',
  scrap_material: 'бракуване на материал',
  storno_movement: 'сторно на движение',
  approve_storno: 'одобрение на сторно',
  create_invoice: 'въвеждане на фактура',
  approve_invoice: 'одобрение на фактура',
  create_claim: 'съставяне на рекламация / щета',
  approve_claim: 'одобрение на рекламация',
  reconcile_bank: 'банково разплащане',
  manage_bank_batch: 'управление на платежен пакет',
  assign_free_buffer: 'разпределяне на свободен буфер',
  create_subcontractor: 'добавяне на подизпълнител',
  edit_subcontractor: 'редакция на подизпълнител',
  edit_user: 'редакция на служител',
  create_act19: 'създаване на Акт 19',
  approve_act19: 'одобрение на Акт 19',
  create_rework_damage: 'регистриране на брак / щета от монтаж',
  create_concrete_batch: 'регистрация на бетонова партида',
  record_concrete_sample: 'отчитане на проба на бетон',
  create_rebar_scrap: 'отчитане на арматурен скрап',
  create_vip_change: 'VIP промяна',
  update_kss_limit: 'редакция на КСС лимит',
  update_schedule: 'промяна на график',
  add_drawing_revision: 'нова ревизия на чертеж',
  create_inspection: 'ОКД ревизия / проверка',
  import_data: 'масов импорт на данни',
  verify_camera_event: 'верификация от камера',
  update_gps: 'обновяване на GPS данни',
  log_fuel_machinery: 'отчет на гориво / моточасове',
  resolve_alarm: 'приключване на аларма',
  update_settings: 'промяна на глобални настройки',
  archive_record: 'архивиране на запис',
  reset_demo: 'нулиране на тестови данни',
  access_dev_mode: 'достъп до режим разработчик',
  update_spec_status: 'статус по техническо задание',
};

/**
 * Throws PermissionError (HTTP 403 equivalent) when role lacks privileges.
 * Used directly inside ErpEngine mutations so permissions are enforced on data layer,
 * not only in UI controls.
 */
export function assertAuthorized(
  ctx: ActorContext,
  action: ActionKind,
  module?: ModuleNumber,
  customMessage?: string,
  settings?: GlobalSettings
): RoleId {
  const effective = resolveEffectiveRole(ctx);
  if (!canPerformAction(ctx, action, module, settings)) {
    const roleName = ERP_ROLES[effective]?.name || effective;
    const actionLabel = ACTION_LABELS_BG[action] || action;
    throw new PermissionError(
      customMessage ||
        `Недостатъчни права за „${actionLabel}“ с активна роля: ${roleName}.`
    );
  }
  return effective;
}
