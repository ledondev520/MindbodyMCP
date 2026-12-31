import { fetchAllPages } from '../api/client.js';
import { lookupAppointmentsForClient, OWNERSHIP_LOOKBACK_DAYS, ownedAppointmentRow } from '../tools/appointmentManagement.js';
import { getSiteTimeZone, siteLocalToEpochMs } from '../utils/siteTime.js';
import {
  BookingRefusal, isActiveRow, minutesAfter, rowMinutes, rowResourceIds, startsDuring, type BookingDeps as Deps,
} from './appointmentRows.js';
import { chooseResource, NO_RESOURCE_CHANGE, readServiceFacts, type ResourceChoice, type ServiceFacts } from './resources.js';
import { describeRow, readNames, requiredName, type Names } from './names.js';
import type { AddRequest, BookingRequest, CancelRequest, UpdateRequest } from './requests.js';

export interface BookingSnapshot {
  request: BookingRequest;
  state: string;
  preview: Record<string, unknown>;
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

function rowState(row: any): unknown[] {
  return [
    row.Id, row.StartDateTime, row.EndDateTime, row.StaffId, row.SessionTypeId, row.LocationId, row.Status, row.Notes || '',
    rowResourceIds(row),
  ];
}

function stateOf(rows: any[], choice: ResourceChoice = NO_RESOURCE_CHANGE): string {
  const sorted = [...rows].sort((a, b) => Number(a.Id) - Number(b.Id));
  return JSON.stringify([choice.resourceId ?? null, sorted.map(rowState)]);
}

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
  return items.filter(isActiveRow);
}

function isDuplicate(row: any, startDateTime: string, sessionTypeId: number): boolean {
  return row.StartDateTime === startDateTime && row.SessionTypeId === sessionTypeId;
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

function requestedResource(request: AddRequest | UpdateRequest, names: Names): string | undefined {
  return request.resourceId === undefined ? undefined : requiredName(names.resources, request.resourceId, 'Resource');
}

async function addSnapshot(deps: Deps, request: AddRequest): Promise<BookingSnapshot> {
  await assertFuture(deps, request.startDateTime);
  const [name, names, sameDay, service] = await Promise.all([
    clientName(deps, request.clientId),
    readNames(deps),
    activeRowsOnDay(deps, request.clientId, request.startDateTime),
    readServiceFacts(deps, request.sessionTypeId),
  ]);
  const duplicate = sameDay.find((row) => isDuplicate(row, request.startDateTime, request.sessionTypeId));
  if (duplicate) {
    throw new BookingRefusal(`The client already has this service booked at this time (appointment ${duplicate.Id})`);
  }
  const staff = requiredName(names.staff, request.staffId, 'Staff member');
  requestedResource(request, names);
  const choice = await chooseResource(deps, names.resources, {
    requestedId: request.resourceId,
    resourceRequired: service.resourceRequired,
    newStaffName: staff,
    currentIds: [],
    start: request.startDateTime,
    end: minutesAfter(request.startDateTime, service.minutes),
  });
  const chosen = { ...request, resourceId: choice.resourceId };
  return {
    request: chosen,
    state: stateOf([...sameDay, ...choice.rows], choice),
    preview: {
      action: 'Book a new appointment',
      client: name,
      service: requiredName(names.services, request.sessionTypeId, 'Service'),
      staff,
      location: requiredName(names.locations, request.locationId, 'Location'),
      resource: requestedResource(chosen, names),
      startDateTime: request.startDateTime,
      notes: request.notes,
      ...dayPreview(sameDay, names, request.startDateTime),
      ...choice.preview,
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
    resource: requestedResource(request, names),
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

function endAfterUpdate(row: any, request: UpdateRequest, start: string, service: ServiceFacts): string {
  if (request.endDateTime !== undefined) return request.endDateTime;
  return minutesAfter(start, request.sessionTypeId === undefined ? rowMinutes(row) : service.minutes);
}

async function resourceAfterUpdate(deps: Deps, row: any, request: UpdateRequest, names: Names): Promise<ResourceChoice> {
  const { staffId, sessionTypeId, startDateTime, endDateTime, resourceId } = request;
  if ([staffId, sessionTypeId, startDateTime, endDateTime, resourceId].every((value) => value === undefined)) return NO_RESOURCE_CHANGE;
  const staffChanges = staffId !== undefined && staffId !== row.StaffId;
  const start = startDateTime ?? row.StartDateTime;
  const service = await readServiceFacts(deps, sessionTypeId ?? row.SessionTypeId);
  return chooseResource(deps, names.resources, {
    requestedId: resourceId,
    resourceRequired: service.resourceRequired,
    newStaffName: staffChanges ? requiredName(names.staff, staffId, 'Staff member') : undefined,
    currentIds: rowResourceIds(row),
    start,
    end: endAfterUpdate(row, request, start, service),
    appointmentId: request.appointmentId,
  });
}

async function updateSnapshot(deps: Deps, request: UpdateRequest): Promise<BookingSnapshot> {
  const [[row], name, names, sameDay] = await Promise.all([
    ownedRows(deps, request.clientId, [request.appointmentId]),
    clientName(deps, request.clientId),
    readNames(deps),
    otherRowsOnNewDay(deps, request),
  ]);
  assertEndsAfterStart(row, request);
  requestedResource(request, names);
  const choice = await resourceAfterUpdate(deps, row, request, names);
  const chosen = { ...request, resourceId: choice.resourceId };
  return {
    request: chosen,
    state: stateOf([row, ...sameDay, ...choice.rows], choice),
    preview: {
      action: 'Change an appointment',
      client: name,
      now: describeRow(row, names),
      changes: requestedChanges(chosen, names),
      ...(request.startDateTime === undefined ? {} : dayPreview(sameDay, names, request.startDateTime)),
      ...choice.preview,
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
    request,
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
