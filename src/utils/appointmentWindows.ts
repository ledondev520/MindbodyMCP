import { DEFAULT_PAGE_SIZE, LONG_READ_PAGES_AHEAD, fetchAllPages, type IMindbodyClient } from '../api/client.js';
import { MAX_READ_AHEAD_REQUESTS } from '../api/pageReadAhead.js';
import { addDays } from './dates.js';

export const APPOINTMENT_WINDOW_DAYS = 7;
export const MOST_WINDOWS_READ_AS_ONE_RANGE = 2;

export interface StaffAppointmentQuery {
  StartDate: string;
  EndDate: string;
  StaffIds?: number[];
  LocationIds?: number[];
  AppointmentIds?: number[];
  ClientId?: string;
}

interface DateWindow {
  StartDate: string;
  EndDate: string;
}

const PLAIN_DAY = /^\d{4}-\d{2}-\d{2}$/;

function isRealDay(day: string): boolean {
  if (!PLAIN_DAY.test(day)) return false;
  const parsed = new Date(`${day}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === day;
}

function coversEveryClientAndStaffMember(query: StaffAppointmentQuery): boolean {
  return !query.ClientId && !query.StaffIds?.length && !query.AppointmentIds?.length;
}

export function appointmentWindows({ StartDate, EndDate }: DateWindow): DateWindow[] {
  if (!isRealDay(StartDate) || !isRealDay(EndDate) || EndDate < StartDate) return [{ StartDate, EndDate }];
  const windows: DateWindow[] = [];
  for (let start = StartDate; start <= EndDate; start = addDays(start, APPOINTMENT_WINDOW_DAYS)) {
    const lastDay = addDays(start, APPOINTMENT_WINDOW_DAYS - 1);
    windows.push({ StartDate: start, EndDate: lastDay < EndDate ? lastDay : EndDate });
  }
  return windows;
}

async function readWindows(client: IMindbodyClient, query: StaffAppointmentQuery, windows: DateWindow[]): Promise<any[][]> {
  const pages: any[][] = [];
  let next = 0;
  let failed = false;
  const readRemaining = async () => {
    while (!failed && next < windows.length) {
      const index = next++;
      try {
        const { items } = await fetchAllPages<any>(
          client,
          '/appointment/staffappointments',
          { ...query, ...windows[index] },
          'Appointments',
          DEFAULT_PAGE_SIZE,
          { withinRequestCap: true }
        );
        pages[index] = items;
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(MAX_READ_AHEAD_REQUESTS, windows.length) }, readRemaining));
  return pages;
}

function uniqueById(rows: any[]): any[] {
  return [...new Map(rows.map((row) => [row?.Id ?? row, row])).values()];
}

export async function fetchStaffAppointments(
  client: IMindbodyClient,
  query: StaffAppointmentQuery
): Promise<{ items: any[]; totalResults: number }> {
  const windows = coversEveryClientAndStaffMember(query) ? appointmentWindows(query) : [];
  if (windows.length <= MOST_WINDOWS_READ_AS_ONE_RANGE) {
    return fetchAllPages<any>(client, '/appointment/staffappointments', { ...query }, 'Appointments', DEFAULT_PAGE_SIZE, {
      pagesAhead: LONG_READ_PAGES_AHEAD,
    });
  }
  const items = uniqueById((await readWindows(client, query, windows)).flat());
  return { items, totalResults: items.length };
}
