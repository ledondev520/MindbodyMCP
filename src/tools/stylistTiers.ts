import { mindbodyClient, type IMindbodyClient } from '../api/client.js';
import { configuredSiteId } from '../utils/siteTime.js';
import {
  emptyPricingMap,
  loadPricingMap,
  PRICING_MAP_DIR_ENV,
  PricingMapError,
  savePricingMap,
  staffEntry,
  staffTitle,
  STYLIST_TIERS,
  type PricingMap,
  type PricingMapState,
  type StaffEntry,
  type StaffTitle,
  type StylistTier,
} from '../utils/pricingMap.js';
import { getStaffTool } from './siteManagement.js';

async function liveStaffNames(client: IMindbodyClient): Promise<Map<string, string>> {
  const { staff } = await getStaffTool(undefined, undefined, undefined, undefined, undefined, client);
  return new Map(staff.map((s) => [String(s.id), s.name]));
}

export async function getPricingMapTool(client: IMindbodyClient = mindbodyClient) {
  const state = await loadPricingMap();
  if (state.status !== 'ok') {
    return { status: state.status, reason: state.reason, tiers: STYLIST_TIERS };
  }
  const names = await liveStaffNames(client);
  const staff = Object.entries(state.map.staff)
    .map(([id, entry]) => ({
      staffId: Number(id),
      name: names.get(id) ?? null,
      ...staffTitle(entry),
      inLiveStaff: names.has(id),
    }))
    .sort((a, b) => (a.name ?? '').localeCompare(b.name ?? ''));
  const sessionTypeServices = Object.entries(state.map.sessionTypeServices).map(([id, tiers]) => ({
    sessionTypeId: Number(id),
    services: tiers,
  }));
  return { status: 'ok', mapVersion: state.mapVersion, tiers: STYLIST_TIERS, staff, sessionTypeServices };
}

function assertPositiveStaffId(staffId: number): void {
  if (!Number.isInteger(staffId) || staffId <= 0) {
    throw new PricingMapError('staffId must be a positive integer');
  }
}

function assertKnownTier(field: 'tier' | 'chargesAs', tier: StylistTier | null): void {
  if (tier !== null && !(STYLIST_TIERS as readonly string[]).includes(tier)) {
    throw new PricingMapError(`${field} must be one of ${STYLIST_TIERS.join(', ')}, or null to clear`);
  }
}

function requiredSiteId(): string {
  const siteId = configuredSiteId();
  if (siteId === undefined) throw new PricingMapError('MINDBODY_SITE_ID must be set before pricing maps can be written');
  return siteId;
}

function assertWritableState(state: PricingMapState): void {
  if (state.status === 'invalid') throw new PricingMapError(`pricing map is invalid: ${state.reason}`);
  if (state.status === 'absent' && state.file === undefined) {
    throw new PricingMapError(`${PRICING_MAP_DIR_ENV} is not set; cannot save the pricing map`);
  }
}

function nextTitle(
  old: StaffTitle | null,
  tier: StylistTier | null,
  chargesAs: StylistTier | null | undefined
): StaffTitle | null {
  if (tier === null) {
    if (chargesAs) throw new PricingMapError('chargesAs needs a tier; pass tier null alone to clear the staff member');
    return null;
  }
  if (chargesAs !== undefined) return { tier, chargesAs: chargesAs ?? tier };
  const keepsSeparateChargingLevel = old !== null && old.chargesAs !== old.tier;
  return { tier, chargesAs: keepsSeparateChargingLevel ? old.chargesAs : tier };
}

function withStaffTitle(base: PricingMap, key: string, title: StaffTitle | null): PricingMap {
  const next = { ...base, staff: { ...base.staff } };
  if (title === null) delete next.staff[key];
  else next.staff[key] = staffEntry(title);
  return next;
}

function titleOf(entry: StaffEntry | undefined): StaffTitle | null {
  return entry === undefined ? null : staffTitle(entry);
}

function entryOf(title: StaffTitle | null): StaffEntry | null {
  return title === null ? null : staffEntry(title);
}

function titleChange(old: StaffTitle | null, title: StaffTitle | null) {
  return {
    old: old?.tier ?? null,
    new: title?.tier ?? null,
    oldChargesAs: old?.chargesAs ?? null,
    newChargesAs: title?.chargesAs ?? null,
  };
}

export async function setStylistTierTool(
  staffId: number,
  tier: StylistTier | null,
  chargesAs?: StylistTier | null,
  client: IMindbodyClient = mindbodyClient
): Promise<{
  status: 'updated';
  staffId: number;
  name: string | null;
  old: StylistTier | null;
  new: StylistTier | null;
  oldChargesAs: StylistTier | null;
  newChargesAs: StylistTier | null;
  mapVersion: string;
  auditWarning?: string;
}> {
  assertPositiveStaffId(staffId);
  assertKnownTier('tier', tier);
  assertKnownTier('chargesAs', chargesAs ?? null);
  const siteId = requiredSiteId();

  const state = await loadPricingMap(siteId);
  assertWritableState(state);

  const names = await liveStaffNames(client);
  const key = String(staffId);
  if (!names.has(key)) throw new PricingMapError(`staff ${staffId} is not on the live staff list`);

  const base = state.status === 'ok' ? state.map : emptyPricingMap(siteId);
  const expected = state.status === 'ok' ? state.mapVersion : 'absent';
  const old = titleOf(base.staff[key]);
  const title = nextTitle(old, tier, chargesAs);

  const saved = await savePricingMap(siteId, withStaffTitle(base, key, title), expected, [
    { kind: 'staff', key, old: entryOf(old), new: entryOf(title) },
  ]);
  return {
    status: 'updated',
    staffId,
    name: names.get(key) ?? null,
    ...titleChange(old, title),
    ...saved,
  };
}
