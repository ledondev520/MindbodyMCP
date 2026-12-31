import { fetchAllPages } from '../api/client.js';
import { getResourcesTool, getSessionTypesTool } from '../tools/siteManagement.js';
import { BookingRefusal, isActiveRow, overlaps, rowResourceIds, type BookingDeps } from './appointmentRows.js';
import type { BookingRequest } from './requests.js';

export interface ResourceQuestion {
  requestedId?: number;
  resourceRequired: boolean;
  newStaffName?: string;
  currentIds: number[];
  start: string;
  end: string;
  appointmentId?: number;
}

export interface ResourceChoice {
  resourceId?: number;
  rows: any[];
  preview: Record<string, unknown>;
}

export const NO_RESOURCE_CHANGE: ResourceChoice = { rows: [], preview: {} };

export async function resourceNames({ client }: BookingDeps): Promise<Map<number, string>> {
  const { resources } = await getResourcesTool(undefined, undefined, undefined, undefined, undefined, client);
  return new Map(resources.map(({ id, name }) => [id, name.trim()]));
}

export interface ServiceFacts {
  minutes: number;
  resourceRequired: boolean;
}

export async function readServiceFacts({ client }: BookingDeps, sessionTypeId: number): Promise<ServiceFacts> {
  const { sessionTypes } = await getSessionTypesTool(undefined, undefined, client);
  const service = sessionTypes.find(({ id }) => id === sessionTypeId);
  return { minutes: Math.max(service?.defaultDuration ?? 1, 1), resourceRequired: service?.resourceRequired === true };
}

function askForResource(names: Map<number, string>): string {
  const options = [...names].map(([id, name]) => `${id} = ${name}`).join('; ');
  return `Ask the person which chair, room or equipment to use and send it as resourceId. Options: ${options}`;
}

const wordsOf = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

export function resourceNamedAfter(staffName: string, names: Map<number, string>): number | undefined {
  const staffWords = wordsOf(staffName);
  if (staffWords.length === 0) return undefined;
  const matches = [...names].filter(([, name]) => {
    const resourceWords = wordsOf(name);
    return staffWords.every((word) => resourceWords.includes(word));
  });
  return matches.length === 1 ? matches[0][0] : undefined;
}

async function rowsUsing(deps: BookingDeps, ids: number[], question: ResourceQuestion): Promise<any[]> {
  const { items } = await fetchAllPages<any>(
    deps.client,
    '/appointment/staffappointments',
    { StartDate: question.start.slice(0, 10), EndDate: question.end.slice(0, 10) },
    'Appointments'
  );
  return items.filter(
    (row) => row.Id !== question.appointmentId && isActiveRow(row) && rowResourceIds(row).some((id) => ids.includes(id))
  );
}

function bookedTimes(rows: any[], taken: boolean): Record<string, unknown> {
  return {
    resourceAlreadyBookedThatDay: rows.map((row) => ({ startDateTime: row.StartDateTime, endDateTime: row.EndDateTime })),
    ...(taken ? { resourceWarning: 'This chair, room or equipment is already booked at this time' } : {}),
  };
}

function choiceNote({ requestedId, newStaffName, currentIds }: ResourceQuestion, ownId: number | undefined): Record<string, unknown> {
  if (requestedId !== undefined || newStaffName === undefined) return {};
  if (ownId !== undefined) return { resourceNote: `Chosen because it is named after ${newStaffName}` };
  if (currentIds.length === 0) return {};
  return { resourceReminder: 'The staff member changes but the chair or room stays. Ask whether it is still right' };
}

export async function chooseResource(
  deps: BookingDeps,
  names: Map<number, string>,
  question: ResourceQuestion
): Promise<ResourceChoice> {
  const { requestedId, resourceRequired, newStaffName, currentIds, start, end } = question;
  const ownId = resourceRequired && newStaffName !== undefined ? resourceNamedAfter(newStaffName, names) : undefined;
  const resourceId = requestedId ?? ownId;
  const ids = resourceId === undefined ? currentIds : [resourceId];
  if (ids.length === 0) return NO_RESOURCE_CHANGE;
  const rows = await rowsUsing(deps, ids, question);
  const taken = rows.some((row) => overlaps(row, start, end));
  if (taken && resourceRequired && requestedId === undefined) {
    const label = ids.map((id) => names.get(id) ?? `resource ${id}`).join(', ');
    throw new BookingRefusal(`${label} is already booked at this time. ${askForResource(names)}`);
  }
  return { resourceId, rows, preview: { ...bookedTimes(rows, taken), ...choiceNote(question, ownId) } };
}

export async function missingResourceHelp(deps: BookingDeps, request: BookingRequest, reason: string): Promise<string> {
  if (request.tool === 'cancelAppointments' || request.resourceId !== undefined) return '';
  if (!reason.includes('InvalidResource')) return '';
  return ` ${askForResource(await resourceNames(deps))}`;
}
