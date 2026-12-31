import { fetchAllPages, type IMindbodyClient } from '../api/client.js';
import type { SimpleCache } from '../cache/index.js';
import { locationNames, sessionTypeNames, staffNames } from '../tools/lookups.js';
import { lookupAppointmentsForClient, OWNERSHIP_LOOKBACK_DAYS, ownedAppointmentRow } from '../tools/appointmentManagement.js';
import { getSiteTimeZone, siteLocalToEpochMs } from '../utils/siteTime.js';
import type { AddRequest, BookingRequest, CancelRequest, UpdateRequest } from './requests.js';

export interface BookingSnapshot {
  state: string;
  preview: Record<string, unknown>;
}

export class BookingRefusal extends Error {}

interface Names {
  staff: Map<number, string>;
  services: Map<number, string>;
  locations: Map<number, string>;
}

interface Deps {
  client: IMindbodyClient;
  cache: SimpleCache;
  now: () => number;
}

async function readNames({ client, cache }: Deps): Promise<Names> {
  const [staff, services, locations] = await Promise.all([
    staffNames(client, cache),
    sessionTypeNames(client, cache),
    locationNames(client, cache),
  ]);
  return { staff, services, locations };
}

function requiredName(names: Map<number, string>, id: number, what: string): string {
  const name = names.get(id);
  if (!name) throw new BookingRefusal(`${what} ${id} was not found in Mindbody`);
  return name;
}

async function clientName({ client }: Deps, clientId: string): Promise<string> {
  const { items } = await fetchAllPages<any>(client, '/client/clients', { ClientIds: [clientId] }, 'Clients');
  const matches = items.filter((row) => String(row?.Id) === clientId);
  if (matches.length !== 1) throw new BookingRefusal('The client was not found, or more than one matched');
  return [matches[0].FirstName, matches[0].LastName].filter(Boolean).join(' ') || `client ${clientId}`;
}

async function assertFuture(deps: Deps, startDateTime: string): Promise<void> {
  const startMs = siteLocalToEpochMs(startDateTime, await getSiteTimeZone(deps.client, deps.cache));
  if (!(startMs > deps.now())) throw new BookingRefusal('The start time must be in the future at the site');
}

function describeRow(row: any, names: Names): Record<string, unknown> {
  return {
    appointmentId: row.Id,
    service: names.services.get(row.SessionTypeId) ?? `service ${row.SessionTypeId}`,
    staff: names.staff.get(row.StaffId) ?? `staff ${row.StaffId}`,
    location: names.locations.get(row.LocationId) ?? `location ${row.LocationId}`,
    startDateTime: row.StartDateTime,
    endDateTime: row.EndDateTime,
    status: row.Status,
    notes: row.Notes || undefined,
  };
}

function rowState(row: any): unknown[] {
  return [row.Id, row.StartDateTime, row.EndDateTime, row.StaffId, row.SessionTypeId, row.LocationId, row.Status, row.Notes || ''];
}

function stateOf(rows: any[]): string {
  return JSON.stringify([...rows].sort((a, b) => Number(a.Id) - Number(b.Id)).map(rowState));
}

const INACTIVE = new Set(['Cancelled', 'LateCancelled']);

async function activeRowsOnDay(deps: Deps, clientId: string, startDateTime: string): Promise<any[]> {
  const day = startDateTime.slice(0, 10);
  const { items } = await fetchAllPages<any>(
    deps.client,
    '/appointment/staffappointments',
    { ClientId: clientId, StartDate: day, EndDate: day },
    'Appointments'
  );
  if (items.some((row) => String(row?.ClientId ?? row?.Client?.Id) !== clientId)) {
    throw new BookingRefusal("Mindbody returned another client's appointment; the client's day could not be checked");
  }
  return items.filter((row) => !INACTIVE.has(row.Status));
}

function isDuplicate(row: any, startDateTime: string, sessionTypeId: number): boolean {
  return row.StartDateTime === startDateTime && row.SessionTypeId === sessionTypeId;
}

function startsDuring(row: any, startDateTime: string): boolean {
  return row.StartDateTime <= startDateTime && startDateTime < row.EndDateTime;
}

function dayPreview(rows: any[], names: Names, startDateTime: string): Record<string, unknown> {
  const clashes = rows.filter((row) => startsDuring(row, startDateTime));
  return {
    otherAppointmentsThatDay: rows.map((row) => describeRow(row, names)),
    ...(clashes.length > 0
      ? { warning: `The client already has an appointment at this time (${clashes.map((row) => row.Id).join(', ')})` }
      : {}),
  };
}

async function addSnapshot(deps: Deps, request: AddRequest): Promise<BookingSnapshot> {
  await assertFuture(deps, request.startDateTime);
  const [name, names, sameDay] = await Promise.all([
    clientName(deps, request.clientId),
    readNames(deps),
    activeRowsOnDay(deps, request.clientId, request.startDateTime),
  ]);
  const duplicate = sameDay.find((row) => isDuplicate(row, request.startDateTime, request.sessionTypeId));
  if (duplicate) {
    throw new BookingRefusal(`The client already has this service booked at this time (appointment ${duplicate.Id})`);
  }
  return {
    state: stateOf(sameDay),
    preview: {
      action: 'Book a new appointment',
      client: name,
      service: requiredName(names.services, request.sessionTypeId, 'Service'),
      staff: requiredName(names.staff, request.staffId, 'Staff member'),
      location: requiredName(names.locations, request.locationId, 'Location'),
      startDateTime: request.startDateTime,
      notes: request.notes,
      ...dayPreview(sameDay, names, request.startDateTime),
    },
  };
}

async function ownedRows(deps: Deps, clientId: string, ids: number[]): Promise<any[]> {
  const lookup = await lookupAppointmentsForClient(deps.client, deps.cache, clientId, ids, OWNERSHIP_LOOKBACK_DAYS);
  if (!lookup.ok) throw new BookingRefusal(lookup.reason ?? 'The appointments could not be checked');
  return ids.map((id) => {
    const owned = ownedAppointmentRow(lookup.rows ?? [], id, clientId);
    if ('reason' in owned) throw new BookingRefusal(`Appointment ${id}: ${owned.reason}`);
    return owned.row;
  });
}

function requestedChanges(request: UpdateRequest, names: Names): Record<string, unknown> {
  return {
    service: request.sessionTypeId === undefined ? undefined : requiredName(names.services, request.sessionTypeId, 'Service'),
    staff: request.staffId === undefined ? undefined : requiredName(names.staff, request.staffId, 'Staff member'),
    startDateTime: request.startDateTime,
    endDateTime: request.endDateTime,
    notes: request.notes,
    statusAction: request.execute,
  };
}

function assertEndsAfterStart(row: any, request: UpdateRequest): void {
  if (request.endDateTime !== undefined && request.endDateTime <= (request.startDateTime ?? row.StartDateTime)) {
    throw new BookingRefusal('The end time must be after the start time');
  }
}

async function otherRowsOnNewDay(deps: Deps, request: UpdateRequest): Promise<any[]> {
  if (request.startDateTime === undefined) return [];
  await assertFuture(deps, request.startDateTime);
  const rows = await activeRowsOnDay(deps, request.clientId, request.startDateTime);
  return rows.filter((row) => row.Id !== request.appointmentId);
}

async function updateSnapshot(deps: Deps, request: UpdateRequest): Promise<BookingSnapshot> {
  const [[row], name, names, sameDay] = await Promise.all([
    ownedRows(deps, request.clientId, [request.appointmentId]),
    clientName(deps, request.clientId),
    readNames(deps),
    otherRowsOnNewDay(deps, request),
  ]);
  assertEndsAfterStart(row, request);
  return {
    state: stateOf([row, ...sameDay]),
    preview: {
      action: 'Change an appointment',
      client: name,
      now: describeRow(row, names),
      changes: requestedChanges(request, names),
      ...(request.startDateTime === undefined ? {} : dayPreview(sameDay, names, request.startDateTime)),
    },
  };
}

async function cancelSnapshot(deps: Deps, request: CancelRequest): Promise<BookingSnapshot> {
  const [rows, name, names] = await Promise.all([
    ownedRows(deps, request.clientId, request.appointmentIds),
    clientName(deps, request.clientId),
    readNames(deps),
  ]);
  return {
    state: stateOf(rows),
    preview: {
      action: 'Cancel appointments (recorded as a normal cancellation, not a late one)',
      client: name,
      appointments: rows.map((row) => describeRow(row, names)),
    },
  };
}

export function readBookingSnapshot(deps: Deps, request: BookingRequest): Promise<BookingSnapshot> {
  if (request.tool === 'addAppointment') return addSnapshot(deps, request);
  if (request.tool === 'updateAppointment') return updateSnapshot(deps, request);
  return cancelSnapshot(deps, request);
}
