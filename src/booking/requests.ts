import { isCalendarDate, isSiteLocalDateTime, padToSeconds } from '../utils/siteLocalDateTime.js';
import { cancellationIdRejections } from '../utils/cancellationIds.js';
import { MAX_CANCELLATIONS_PER_REQUEST } from '../tools/appointmentManagement.js';

export const BOOKING_TOOL_NAMES = ['addAppointment', 'updateAppointment', 'cancelAppointments'] as const;
export type BookingToolName = (typeof BOOKING_TOOL_NAMES)[number];

export const BOOKING_STATUS_ACTIONS = ['confirm', 'unconfirm'] as const;

export interface AddRequest {
  tool: 'addAppointment';
  clientId: string;
  staffId: number;
  locationId: number;
  sessionTypeId: number;
  startDateTime: string;
  resourceId?: number;
  notes?: string;
}

export interface UpdateRequest {
  tool: 'updateAppointment';
  clientId: string;
  appointmentId: number;
  staffId?: number;
  sessionTypeId?: number;
  startDateTime?: string;
  endDateTime?: string;
  resourceId?: number;
  notes?: string;
  execute?: (typeof BOOKING_STATUS_ACTIONS)[number];
}

export interface CancelRequest {
  tool: 'cancelAppointments';
  clientId: string;
  appointmentIds: number[];
}

export type BookingRequest = AddRequest | UpdateRequest | CancelRequest;

type Args = Record<string, unknown>;
type Check = (value: unknown) => string | undefined;

const text: Check = (value) => (typeof value === 'string' && value.trim() !== '' ? undefined : 'must be a non-empty string');
const anyText: Check = (value) => (typeof value === 'string' ? undefined : 'must be a string');
const positiveId: Check = (value) =>
  Number.isSafeInteger(value) && (value as number) > 0 ? undefined : 'must be a positive integer';
const statusAction: Check = (value) =>
  (BOOKING_STATUS_ACTIONS as readonly unknown[]).includes(value) ? undefined : `must be ${BOOKING_STATUS_ACTIONS.join(' or ')}`;
const siteDateTime: Check = (value) => {
  const valid =
    isSiteLocalDateTime(value) && isCalendarDate(value.slice(0, 10)) && /T([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(value);
  return valid ? undefined : 'must be a site-local date and time such as 2027-01-15T14:30, with no offset';
};

interface Fields {
  required: Record<string, Check>;
  optional: Record<string, Check>;
}

const FIELDS: Record<BookingToolName, Fields> = {
  addAppointment: {
    required: { clientId: text, staffId: positiveId, locationId: positiveId, sessionTypeId: positiveId, startDateTime: siteDateTime },
    optional: { resourceId: positiveId, notes: anyText },
  },
  updateAppointment: {
    required: { clientId: text, appointmentId: positiveId },
    optional: {
      staffId: positiveId,
      sessionTypeId: positiveId,
      startDateTime: siteDateTime,
      endDateTime: siteDateTime,
      resourceId: positiveId,
      notes: anyText,
      execute: statusAction,
    },
  },
  cancelAppointments: { required: { clientId: text, appointmentIds: () => undefined }, optional: {} },
};

function fieldProblems(tool: BookingToolName, args: Args): string[] {
  const { required, optional } = FIELDS[tool];
  const known = { ...required, ...optional };
  const unsupported = Object.keys(args)
    .filter((key) => !Object.hasOwn(known, key))
    .map((key) => `${key} is not available for booking changes on this server`);
  const invalid = Object.entries(known).flatMap(([key, check]) => {
    if (args[key] === undefined) return Object.hasOwn(required, key) ? [`${key} is required`] : [];
    const problem = check(args[key]);
    return problem ? [`${key} ${problem}`] : [];
  });
  return [...unsupported, ...invalid];
}

function shapeProblems(tool: BookingToolName, args: Args): string[] {
  if (tool === 'cancelAppointments') {
    return cancellationIdRejections(args.clientId as string, args.appointmentIds as number[], {
      parameter: 'appointmentIds',
      noun: 'appointment',
      maximum: MAX_CANCELLATIONS_PER_REQUEST,
    }).map(({ reason }) => reason);
  }
  if (tool === 'updateAppointment' && Object.keys(FIELDS[tool].optional).every((key) => args[key] === undefined)) {
    return ['Nothing to change was given'];
  }
  return [];
}

function withSeconds(args: Args): Args {
  const padded = { ...args };
  for (const key of ['startDateTime', 'endDateTime']) {
    if (typeof padded[key] === 'string') padded[key] = padToSeconds(padded[key]);
  }
  return padded;
}

export function parseBookingRequest(tool: BookingToolName, args: Args): BookingRequest | { problems: string[] } {
  const fields = fieldProblems(tool, args);
  const problems = fields.length > 0 ? fields : shapeProblems(tool, args);
  if (problems.length > 0) return { problems };
  return { ...withSeconds(args), tool } as unknown as BookingRequest;
}

export function requestFingerprint(request: BookingRequest): string {
  return JSON.stringify(Object.entries(request).filter(([, value]) => value !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)));
}
