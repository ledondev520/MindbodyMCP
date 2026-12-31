import type { AuthSetup } from '../api/authMode.js';

export const BOOKING_EDITORS_ENV = 'MCP_BOOKING_EDITORS';
export const BOOKING_LOG_ENV = 'MCP_BOOKING_LOG_FILE';

const EMAIL = /^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/;

export interface BookingSettings {
  editors: ReadonlySet<string>;
  logFile: string;
}

const normalizedEmail = (value: string): string => value.trim().toLowerCase();

export function resolveBookingSettings(
  env: NodeJS.ProcessEnv,
  setup: AuthSetup,
  readOnly: boolean
): BookingSettings | undefined {
  const editors = (env[BOOKING_EDITORS_ENV] ?? '').split(',').map(normalizedEmail).filter(Boolean);
  if (editors.length === 0) return undefined;
  if (!editors.every((email) => EMAIL.test(email))) {
    throw new Error(`${BOOKING_EDITORS_ENV} must be a comma-separated list of email addresses`);
  }
  if (setup.deployment !== 'remote') {
    throw new Error(`${BOOKING_EDITORS_ENV} needs MINDBODY_DEPLOYMENT=remote: only a remote server knows who is calling`);
  }
  if (!readOnly) {
    throw new Error(`${BOOKING_EDITORS_ENV} needs read-only mode: with writes on, every caller could change bookings`);
  }
  const logFile = env[BOOKING_LOG_ENV]?.trim();
  if (!logFile) throw new Error(`${BOOKING_LOG_ENV} must be set when ${BOOKING_EDITORS_ENV} is set`);
  return { editors: new Set(editors), logFile };
}

export function isBookingEditor(settings: BookingSettings, caller: string | undefined): boolean {
  return caller !== undefined && settings.editors.has(normalizedEmail(caller));
}
