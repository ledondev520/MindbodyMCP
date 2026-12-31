import { fetchAllPages, mindbodyClient, type IMindbodyClient } from '../api/client.js';
import type { PagedGetPath } from '../api/specPaths.js';
import { UnknownWriteOutcomeError } from '../api/unknownWriteOutcomeError.js';
import { classCache, SimpleCache } from '../cache/index.js';
import type { AssignStaffSessionTypeResponse, StaffSessionType } from '../types/mindbody.js';
import { errorMessageWithoutPay } from './payPrivateErrors.js';
import {
  inputRefusal,
  isWholeNumber,
  LARGEST_INT32,
  requestBody,
  requestedTimeFields,
  TIME_FIELDS,
  type AssignmentTimes,
  type AssignStaffSessionTypeInput,
} from './staffSessionTypeAssignmentInput.js';

const NOTHING_CHANGED = 'nothing was changed';
const PAY_WARNING =
  'This service was not on the active list before, and this tool cannot set its pay rate. A new assignment has been seen to start with no pay, ' +
  'and one that was removed earlier to come back with its old pay rate and times. Check and set the pay rate for this service in Mindbody.';
const ANSWERED_FOR_ANOTHER =
  'Mindbody answered for a different staff member or service, so another assignment may have been changed. Check both in Mindbody and do not repeat the call.';
const unknownOutcomeMessage = (staffId: number): string =>
  'The outcome is unknown: Mindbody did not give a usable answer, so the change may or may not have been saved. ' +
  `It was not retried. Check with getStaffSessionTypes for staffId ${staffId} before trying again.`;

export interface AssignStaffSessionTypeResult {
  success: boolean;
  outcome: 'changed' | 'unchanged' | 'refused' | 'unconfirmed' | 'unknown';
  staffId?: number;
  sessionTypeId?: number;
  sessionTypeName?: string;
  wasActiveBefore?: boolean;
  before?: AssignmentTimes;
  after?: AssignmentTimes;
  payWarning?: string;
  message: string;
}

interface SiteSessionTypeRow {
  Id: number;
  Name?: string;
  Type?: string;
  ProgramId?: number;
}

type Known = Pick<
  AssignStaffSessionTypeResult,
  'staffId' | 'sessionTypeId' | 'sessionTypeName' | 'wasActiveBefore' | 'before'
>;

type Written = Known & Pick<AssignStaffSessionTypeResult, 'payWarning'>;

type ServiceCheck = { usable: true; name?: string } | { usable: false; reason: string };

const hasUsableId = (row: { Id?: unknown } | null): boolean =>
  (typeof row?.Id === 'number' || (typeof row?.Id === 'string' && row.Id.trim() !== '')) && Number.isSafeInteger(Number(row.Id));

async function readRows<T>(client: IMindbodyClient, url: PagedGetPath, params: Record<string, unknown>, listKey: string): Promise<T[]> {
  const onPage = (page: Record<string, unknown> | undefined): void => {
    const rows = page?.[listKey];
    if (!Array.isArray(rows)) throw new Error(`Mindbody's answer held no ${listKey} list`);
    if (!rows.every(hasUsableId)) throw new Error(`Mindbody's ${listKey} list held a row without a usable ID`);
  };
  return (await fetchAllPages<T>(client, url, params, listKey, undefined, { onPage })).items;
}

async function scheduleTypeOf(row: SiteSessionTypeRow, client: IMindbodyClient): Promise<string | undefined> {
  if (row.Type && row.Type !== 'All') return row.Type;
  const programs = await readRows<{ Id: number; ScheduleType?: string }>(client, '/site/programs', {}, 'Programs');
  return programs.find((program) => Number(program.Id) === Number(row.ProgramId))?.ScheduleType;
}

async function checkService(sessionTypeId: number, client: IMindbodyClient): Promise<ServiceCheck> {
  const unusable = (reason: string): ServiceCheck => ({ usable: false, reason: `Session type ${sessionTypeId} ${reason}` });
  try {
    const services = await readRows<SiteSessionTypeRow>(client, '/site/sessiontypes', {}, 'SessionTypes');
    const row = services.find((item) => Number(item.Id) === sessionTypeId);
    if (!row) return unusable('does not exist on this site');
    const type = await scheduleTypeOf(row, client);
    if (type === 'Appointment') return { usable: true, name: row.Name };
    if (type && type !== 'All') return unusable(`is not an appointment (it is ${type}), so staff cannot be assigned to it`);
    return unusable('could not be checked: Mindbody did not say whether it is an appointment');
  } catch (error: unknown) {
    return unusable(`could not be checked. ${errorMessageWithoutPay(error)}`);
  }
}

async function readActiveTimes(
  { staffId, sessionTypeId }: AssignStaffSessionTypeInput,
  client: IMindbodyClient
): Promise<AssignmentTimes | undefined> {
  const rows = await readRows<StaffSessionType>(
    client,
    '/staff/sessiontypes',
    { StaffId: staffId, OnlineOnly: false },
    'StaffSessionTypes'
  );
  if (rows.some((item) => Number(item.StaffId ?? staffId) !== staffId)) {
    throw new Error("Mindbody's answer held rows for another staff member");
  }
  if (!rows.every((item) => isWholeNumber(Number(item.Id), 1, LARGEST_INT32))) {
    throw new Error("Mindbody's answer held a session type ID that is out of range");
  }
  const row = rows.find((item) => Number(item.Id) === sessionTypeId);
  return row && { timeLength: row.TimeLength ?? null, prepTime: row.PrepTime ?? null, finishTime: row.FinishTime ?? null };
}

function alreadyAsRequested(input: AssignStaffSessionTypeInput, before: AssignmentTimes | undefined): boolean {
  if (!input.active || !before) return !input.active && !before;
  return requestedTimeFields(input).every((field) => before[field] === input[field]);
}

const minutes = (value: number | null): string => (value === null ? 'not set (null)' : String(value));

function differences(
  input: AssignStaffSessionTypeInput,
  before: AssignmentTimes | undefined,
  after: AssignmentTimes | undefined
): string[] {
  if (!input.active) return after ? ['the assignment is still on the active list'] : [];
  if (!after) return ['the assignment is not on the active list'];
  const expected: Partial<AssignmentTimes> = { ...before };
  for (const field of requestedTimeFields(input)) expected[field] = input[field];
  return TIME_FIELDS.filter((field) => expected[field] !== undefined && expected[field] !== after[field]).map(
    (field) => `${field} is ${minutes(after[field])}, not ${minutes(expected[field])}`
  );
}

function answeredForAnotherAssignment(input: AssignStaffSessionTypeInput, response: AssignStaffSessionTypeResponse): boolean {
  return (
    Number(response?.StaffId ?? input.staffId) !== input.staffId ||
    Number(response?.SessionTypeId ?? input.sessionTypeId) !== input.sessionTypeId
  );
}

async function confirm(
  input: AssignStaffSessionTypeInput,
  known: Written,
  client: IMindbodyClient
): Promise<AssignStaffSessionTypeResult> {
  let after: AssignmentTimes | undefined;
  try {
    after = await readActiveTimes(input, client);
  } catch (error: unknown) {
    return {
      success: false,
      outcome: 'unconfirmed',
      ...known,
      message: `Mindbody accepted the change, but reading it back failed, so it is not confirmed. ${errorMessageWithoutPay(error)}. Check with getStaffSessionTypes before trying again.`,
    };
  }
  const found = differences(input, known.before, after);
  if (found.length > 0) {
    return {
      success: false,
      outcome: 'unconfirmed',
      ...known,
      after,
      message: `Mindbody accepted the change, but a fresh read does not match it: ${found.join('; ')}. Check the assignment in Mindbody before trying again.`,
    };
  }
  const done = !input.active ? 'removed' : known.wasActiveBefore ? 'updated' : 'added; it was not on the active list before';
  return { success: true, outcome: 'changed', ...known, after, message: `Assignment ${done}` };
}

const refused = (reason: string, known?: Known): AssignStaffSessionTypeResult => ({
  success: false,
  outcome: 'refused',
  ...known,
  message: `${reason}; ${NOTHING_CHANGED}`,
});

async function write(
  input: AssignStaffSessionTypeInput,
  known: Known,
  client: IMindbodyClient,
  cache: SimpleCache
): Promise<AssignStaffSessionTypeResult> {
  const written: Written = input.active && !known.wasActiveBefore ? { ...known, payWarning: PAY_WARNING } : known;
  let response: AssignStaffSessionTypeResponse;
  try {
    response = await client.post<AssignStaffSessionTypeResponse>('/staff/assignsessiontype', requestBody(input));
  } catch (error: unknown) {
    if (!(error instanceof UnknownWriteOutcomeError)) return refused(errorMessageWithoutPay(error), known);
    return { success: false, outcome: 'unknown', ...written, message: unknownOutcomeMessage(input.staffId) };
  } finally {
    cache.clear();
  }
  const confirmed = await confirm(input, written, client);
  if (!answeredForAnotherAssignment(input, response)) return confirmed;
  const message = `${ANSWERED_FOR_ANOTHER} For the requested assignment: ${confirmed.message}`;
  return { ...confirmed, success: false, outcome: 'unconfirmed', message };
}

export async function assignStaffSessionTypeTool(
  input: AssignStaffSessionTypeInput,
  client: IMindbodyClient = mindbodyClient,
  cache: SimpleCache = classCache
): Promise<AssignStaffSessionTypeResult> {
  const refusal = inputRefusal(input);
  if (refusal) return refused(refusal);

  const service = await checkService(input.sessionTypeId, client);
  if (service.usable === false) return refused(service.reason);

  let before: AssignmentTimes | undefined;
  try {
    before = await readActiveTimes(input, client);
  } catch (error: unknown) {
    return refused(`The current assignment could not be checked. ${errorMessageWithoutPay(error)}`);
  }
  const { staffId, sessionTypeId } = input;
  const known: Known = { staffId, sessionTypeId, sessionTypeName: service.name, wasActiveBefore: before !== undefined, before };
  if (!alreadyAsRequested(input, before)) return write(input, known, client, cache);

  const state = input.active ? 'The assignment is already active with these times' : 'The assignment is not on the active list';
  return { success: true, outcome: 'unchanged', ...known, after: before, message: `${state}; ${NOTHING_CHANGED}` };
}
