import { fetchAllPages, mindbodyClient, type IMindbodyClient } from '../api/client.js';
import type { GetStaffSessionTypesRequest, StaffSessionType } from '../types/mindbody.js';

export interface StaffSessionTypeSummary {
  id: number;
  name: string;
  type: string;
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

function summarise(row: StaffSessionType): StaffSessionTypeSummary {
  return {
    id: row.Id,
    name: row.Name,
    type: row.Type,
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
  client: IMindbodyClient = mindbodyClient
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

  const sessionTypes = items.map(summarise);

  return {
    staffId,
    sessionTypes,
    totalSessionTypes: sessionTypes.length,
  };
}
