import { AsyncLocalStorage } from 'node:async_hooks';

export type BookingWriteKind = 'preview' | 'confirmed';

const permitStorage = new AsyncLocalStorage<BookingWriteKind>();

const ADD_PATH = '/appointment/addappointment';
const UPDATE_PATH = '/appointment/updateappointment';
const PERMITTED_STATUS_ACTIONS: ReadonlySet<unknown> = new Set([undefined, 'confirm', 'unconfirm', 'cancel']);

export function runWithBookingWritePermit<T>(kind: BookingWriteKind, work: () => Promise<T>): Promise<T> {
  return permitStorage.run(kind, work);
}

function isPermittedAppointmentBody(path: string, body: Record<string, unknown>): boolean {
  if (body.SendEmail !== false) return false;
  if (path === ADD_PATH) return body.ApplyPayment === false && body.Execute === undefined;
  if (path !== UPDATE_PATH) return false;
  return (body.ApplyPayment ?? false) === false && PERMITTED_STATUS_ACTIONS.has(body.Execute);
}

function hasWorkingDryRun(path: string, body: Record<string, unknown>): boolean {
  return path === ADD_PATH || (path === UPDATE_PATH && body.Execute === 'cancel');
}

export function isPermittedBookingWrite(verb: string, path: string, data: unknown): boolean {
  const kind = permitStorage.getStore();
  if (kind === undefined || verb !== 'POST') return false;
  if (typeof data !== 'object' || data === null) return false;
  const body = data as Record<string, unknown>;
  const testMatchesPermit = kind === 'preview' ? body.Test === true : body.Test === undefined;
  if (kind === 'preview' && !hasWorkingDryRun(path, body)) return false;
  return testMatchesPermit && isPermittedAppointmentBody(path, body);
}
