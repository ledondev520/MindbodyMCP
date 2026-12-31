import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { BookingRequest } from './requests.js';

export type BookingLogStage = 'started' | 'saved' | 'not-confirmed';

export interface BookingLogEntry {
  at: string;
  caller: string;
  stage: BookingLogStage;
  change: Record<string, unknown>;
  appointmentIds: number[];
}

export type BookingLog = (entry: BookingLogEntry) => void;

export function loggableChange(request: BookingRequest): Record<string, unknown> {
  if (!('notes' in request) || request.notes === undefined) return { ...request };
  const { notes: _omitted, ...rest } = request;
  return { ...rest, notesChanged: true };
}

export function fileBookingLog(file: string): BookingLog {
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, '', { mode: 0o600 });
  return (entry) => appendFileSync(file, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
}
