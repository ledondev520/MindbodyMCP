import type { AssignStaffSessionTypeRequest } from '../types/mindbody.js';

export const LARGEST_INT32 = 2_147_483_647;
export const TIME_FIELDS = ['timeLength', 'prepTime', 'finishTime'] as const;
const ACCEPTED_ARGUMENTS: ReadonlySet<string> = new Set(['staffId', 'sessionTypeId', 'active', ...TIME_FIELDS]);

export type TimeField = (typeof TIME_FIELDS)[number];
type RequestedTimes = Partial<Record<TimeField, number>>;
export type AssignmentTimes = Record<TimeField, number | null>;

export interface AssignStaffSessionTypeInput extends RequestedTimes {
  staffId: number;
  sessionTypeId: number;
  active: boolean;
}

export const isWholeNumber = (value: unknown, least: number, most: number): boolean =>
  Number.isSafeInteger(value) && Number(value) >= least && Number(value) <= most;

export const requestedTimeFields = (input: RequestedTimes): TimeField[] =>
  TIME_FIELDS.filter((field) => input[field] !== undefined);

export function inputRefusal(input: AssignStaffSessionTypeInput): string | undefined {
  const unsupported = Object.keys(input).filter((name) => !ACCEPTED_ARGUMENTS.has(name));
  if (unsupported.length > 0) {
    return `${unsupported.join(', ')} not supported: this tool takes only ${[...ACCEPTED_ARGUMENTS].join(', ')}, and pay is not supported`;
  }
  if (!isWholeNumber(input.staffId, 1, Number.MAX_SAFE_INTEGER)) return 'staffId must be a positive whole number; find it with getStaff';
  if (!isWholeNumber(input.sessionTypeId, 1, LARGEST_INT32)) {
    return `sessionTypeId must be a positive whole number no larger than ${LARGEST_INT32}; find it with getSessionTypes`;
  }
  if (typeof input.active !== 'boolean') return 'active must be true (assign or update) or false (remove)';
  const times = requestedTimeFields(input);
  const invalid = times.filter((field) => !isWholeNumber(input[field], 0, LARGEST_INT32));
  if (invalid.length > 0) return `${invalid.join(', ')} must be a whole number of minutes, 0 or more`;
  if (!input.active && times.length > 0) return `${times.join(', ')} cannot be given when removing an assignment (active: false)`;
  return undefined;
}

export function requestBody(input: AssignStaffSessionTypeInput): AssignStaffSessionTypeRequest {
  return {
    StaffId: input.staffId,
    SessionTypeId: input.sessionTypeId,
    Active: input.active,
    ...(input.timeLength !== undefined ? { TimeLength: input.timeLength } : {}),
    ...(input.prepTime !== undefined ? { PrepTime: input.prepTime } : {}),
    ...(input.finishTime !== undefined ? { FinishTime: input.finishTime } : {}),
  };
}
