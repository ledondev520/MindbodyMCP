import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import { currentCaller } from '../api/callerContext.js';
import { BookingChanges, type BookingChangeResult } from './bookingChanges.js';
import { fileBookingLog } from './changeLog.js';
import { BOOKING_TOOL_NAMES, type BookingToolName } from './requests.js';
import { isBookingEditor, type BookingSettings } from './settings.js';
import { BOOKING_TOOLS } from './toolDefinitions.js';

export type BookingToolHandler = (args: Record<string, unknown>) => Promise<BookingChangeResult>;

export interface BookingAccess {
  tools(): Tool[];
  handlerFor(name: string): BookingToolHandler | undefined;
}

export const NO_BOOKING_ACCESS: BookingAccess = { tools: () => [], handlerFor: () => undefined };

function isBookingTool(name: string): name is BookingToolName {
  return (BOOKING_TOOL_NAMES as readonly string[]).includes(name);
}

export function createBookingAccess(
  settings: BookingSettings,
  changes: BookingChanges = new BookingChanges({ log: fileBookingLog(settings.logFile) })
): BookingAccess {
  return {
    tools: () => (isBookingEditor(settings, currentCaller()?.caller) ? BOOKING_TOOLS : []),
    handlerFor: (name) => {
      if (!isBookingTool(name)) return undefined;
      const caller = currentCaller()?.caller;
      if (caller === undefined || !isBookingEditor(settings, caller)) {
        throw new Error('Your account can look things up but is not approved to change bookings. Ask the server owner for access.');
      }
      return (args) => changes.handle(caller, name, args);
    },
  };
}
