import { fetchAllPages, mindbodyClient, type IMindbodyClient } from '../api/client.js';
import { classCache, SimpleCache } from '../cache/index.js';
import { programScheduleTypes } from './lookups.js';
import type { GetStaffSessionTypesRequest, StaffSessionType } from '../types/mindbody.js';

export interface StaffSessionTypeSummary {
  id: number;
  name: string;
  type?: string;
  timeLength?: number;
  prepTime?: number;
  finishTime?: number;
  numDeducted?: number;
  programId?: number;
  category?: string;
  categoryId?: number;
  subcategory?: string;
  subcategoryId?: number;
}

function assertStaffId(staffId: number): void {
  if (Number.isSafeInteger(staffId) && staffId > 0) return;
  throw new Error('staffId is required and must be a positive whole number; find it with getStaff');
}

const UNSPECIFIC_TYPE = 'All';

async function programTypesWhenNeeded(
  rows: StaffSessionType[],
  client: IMindbodyClient,
  cache: SimpleCache
): Promise<Map<number, string>> {
  return rows.some((row) => row.Type === UNSPECIFIC_TYPE) ? programScheduleTypes(client, cache) : new Map();
}

function summarise(row: StaffSessionType, programTypes: Map<number, string>): StaffSessionTypeSummary {
  return {
    id: row.Id,
    name: row.Name,
    type: row.Type === UNSPECIFIC_TYPE ? programTypes.get(row.ProgramId) : row.Type,
    timeLength: row.TimeLength,
    prepTime: row.PrepTime,
    finishTime: row.FinishTime,
    numDeducted: row.NumDeducted,
    programId: row.ProgramId,
    category: row.Category,
    categoryId: row.CategoryId,
    subcategory: row.Subcategory,
    subcategoryId: row.SubcategoryId,
  };
}

export async function getStaffSessionTypesTool(
  staffId: number,
  programIds?: number[],
  onlineOnly: boolean = false,
  client: IMindbodyClient = mindbodyClient,
  cache: SimpleCache = classCache
): Promise<{
  staffId: number;
  sessionTypes: StaffSessionTypeSummary[];
  totalSessionTypes: number;
}> {
  assertStaffId(staffId);

  const request: GetStaffSessionTypesRequest = { StaffId: staffId, ProgramIds: programIds, OnlineOnly: onlineOnly };
  const { items } = await fetchAllPages<StaffSessionType>(
    client,
    '/staff/sessiontypes',
    { ...request },
    'StaffSessionTypes'
  );

  const programTypes = await programTypesWhenNeeded(items, client, cache);
  const sessionTypes = items.map((row) => summarise(row, programTypes));

  return {
    staffId,
    sessionTypes,
    totalSessionTypes: sessionTypes.length,
  };
}
