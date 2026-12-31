import { fetchAllPages, mindbodyClient, type IMindbodyClient } from '../api/client.js';
import { RefusedRequestError } from '../api/refusedRequestError.js';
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

const EMPTY_RESULT_NOTE =
  'Mindbody returned no session types for this staff member. Either none match, or the signed-in Mindbody user ' +
  'lacks the ManageStaffPayRates permission this endpoint needs. Check both before concluding that none are assigned.';

function assertStaffId(staffId: number): void {
  if (Number.isSafeInteger(staffId) && staffId > 0) return;
  throw new Error('staffId is required and must be a positive whole number; find it with getStaff');
}

function explainRefusal(error: unknown): unknown {
  if (!(error instanceof RefusedRequestError)) return error;
  return new Error(
    `Mindbody refused to list this staff member's session types (HTTP ${error.status}). The endpoint needs a signed-in ` +
      `Mindbody user with the ManageStaffPayRates permission. Ask a Mindbody administrator to check that ` +
      `permission for that user, then try again. Details: ${error.message}`,
    { cause: error }
  );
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
  note?: string;
}> {
  assertStaffId(staffId);

  const request: GetStaffSessionTypesRequest = { StaffId: staffId, ProgramIds: programIds, OnlineOnly: onlineOnly };
  const { items } = await fetchAllPages<StaffSessionType>(
    client,
    '/staff/sessiontypes',
    { ...request },
    'StaffSessionTypes'
  ).catch((error: unknown) => {
    throw explainRefusal(error);
  });

  const sessionTypes = items.map(summarise);

  return {
    staffId,
    sessionTypes,
    totalSessionTypes: sessionTypes.length,
    ...(sessionTypes.length === 0 ? { note: EMPTY_RESULT_NOTE } : {}),
  };
}
