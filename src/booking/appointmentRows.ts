import type { IMindbodyClient } from '../api/client.js';
import type { SimpleCache } from '../cache/index.js';

export interface BookingDeps {
  client: IMindbodyClient;
  cache: SimpleCache;
  now: () => number;
}

export class BookingRefusal extends Error {}

const INACTIVE = new Set(['Cancelled', 'LateCancelled']);

export function isActiveRow(row: any): boolean {
  return !INACTIVE.has(row.Status);
}

export function startsDuring(row: any, startDateTime: string): boolean {
  return row.StartDateTime <= startDateTime && startDateTime < row.EndDateTime;
}

export function overlaps(row: any, start: string, end: string): boolean {
  return row.StartDateTime < end && start < row.EndDateTime;
}

export function minutesAfter(siteLocal: string, minutes: number): string {
  return new Date(Date.parse(`${siteLocal}Z`) + minutes * 60_000).toISOString().slice(0, 19);
}

export function rowMinutes(row: any): number {
  return (Date.parse(`${row.EndDateTime}Z`) - Date.parse(`${row.StartDateTime}Z`)) / 60_000;
}

export function rowResourceIds(row: any): number[] {
  return (row.Resources ?? []).map(({ Id }: { Id: number }) => Id);
}
