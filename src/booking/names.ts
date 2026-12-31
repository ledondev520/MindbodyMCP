import { locationNames, sessionTypeNames, staffNames } from '../tools/lookups.js';
import { BookingRefusal, type BookingDeps } from './appointmentRows.js';
import { resourceNames } from './resources.js';

export interface Names {
  staff: Map<number, string>;
  services: Map<number, string>;
  locations: Map<number, string>;
  resources: Map<number, string>;
}

export async function readNames(deps: BookingDeps): Promise<Names> {
  const { client, cache } = deps;
  const [staff, services, locations, resources] = await Promise.all([
    staffNames(client, cache),
    sessionTypeNames(client, cache),
    locationNames(client, cache),
    resourceNames(deps),
  ]);
  return { staff, services, locations, resources };
}

export function requiredName(names: Map<number, string>, id: number, what: string): string {
  const name = names.get(id);
  if (!name) throw new BookingRefusal(`${what} ${id} was not found in Mindbody`);
  return name;
}

export function describeRow(row: any, names: Names): Record<string, unknown> {
  return {
    appointmentId: row.Id,
    service: names.services.get(row.SessionTypeId) ?? `service ${row.SessionTypeId}`,
    staff: names.staff.get(row.StaffId) ?? `staff ${row.StaffId}`,
    location: names.locations.get(row.LocationId) ?? `location ${row.LocationId}`,
    resource: (row.Resources ?? []).map(({ Name }: { Name: string }) => Name.trim()).join(', ') || undefined,
    startDateTime: row.StartDateTime,
    endDateTime: row.EndDateTime,
    status: row.Status,
    notes: row.Notes || undefined,
  };
}
