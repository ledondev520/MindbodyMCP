import { mindbodyClient, type IMindbodyClient } from '../api/client.js';
import { classCache, type SimpleCache } from '../cache/index.js';
import { addAppointmentTool, cancelAppointmentsTool, updateAppointmentTool } from '../tools/appointmentManagement.js';
import { errorMessage } from '../utils/errors.js';
import { BookingRefusal } from './appointmentRows.js';
import { loggableChange, type BookingLog, type BookingLogStage } from './changeLog.js';
import { BookingConfirmations, CONFIRMATION_MINUTES } from './confirmations.js';
import { parseBookingRequest, requestFingerprint, type BookingRequest, type BookingToolName } from './requests.js';
import { missingResourceHelp } from './resources.js';
import { readBookingSnapshot } from './snapshot.js';
import { runWithBookingWritePermit, type BookingWriteKind } from './writePermit.js';

const NO_EMAIL = false;
const NO_PAYMENT = false;
const NO_LATE_CANCEL = false;
const UNCHECKED_UPDATE = ' Mindbody has not checked this change and may still refuse it when it is confirmed.';

export interface BookingChangeResult {
  success: boolean;
  saved: boolean | 'unknown';
  message: string;
  preview?: Record<string, unknown>;
  confirmationCode?: string;
  result?: unknown;
}

interface AppointmentToolResult {
  success: boolean;
  message: string;
  appointment?: { id: number };
  cancelled?: Array<{ id: number }>;
  rejected?: Array<{ id: number; reason: string }>;
}

export interface BookingChangesOptions {
  log: BookingLog;
  client?: IMindbodyClient;
  cache?: SimpleCache;
  now?: () => number;
}

function refused(message: string): BookingChangeResult {
  return { success: false, saved: false, message: `${message}. Nothing was changed.` };
}

function failureText(outcome: AppointmentToolResult): string {
  const reasons = (outcome.rejected ?? []).map(({ reason }) => reason);
  return [...new Set([outcome.message, ...reasons])].join(' ');
}

export class BookingChanges {
  private readonly deps: { client: IMindbodyClient; cache: SimpleCache; now: () => number };
  private readonly log: BookingLog;
  private readonly confirmations: BookingConfirmations;
  private lastChange: Promise<unknown> = Promise.resolve();

  constructor(options: BookingChangesOptions) {
    this.deps = {
      client: options.client ?? mindbodyClient,
      cache: options.cache ?? classCache,
      now: options.now ?? Date.now,
    };
    this.log = options.log;
    this.confirmations = new BookingConfirmations(this.deps.now);
  }

  async handle(caller: string, tool: BookingToolName, args: Record<string, unknown>): Promise<BookingChangeResult> {
    const { confirmationCode, ...details } = args;
    const request = parseBookingRequest(tool, details);
    if ('problems' in request) return refused(request.problems.join('; '));
    if (confirmationCode === undefined) return this.refusalAsResult(() => this.preview(caller, request));
    if (typeof confirmationCode !== 'string') return refused('confirmationCode must be a string');
    return this.oneAtATime(() => this.refusalAsResult(() => this.confirm(caller, request, confirmationCode)));
  }

  private async refusalAsResult(work: () => Promise<BookingChangeResult>): Promise<BookingChangeResult> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof BookingRefusal) return refused(error.message);
      throw error;
    }
  }

  private oneAtATime<T>(work: () => Promise<T>): Promise<T> {
    const next = this.lastChange.then(work);
    this.lastChange = next.catch(() => undefined);
    return next;
  }

  private async preview(caller: string, request: BookingRequest): Promise<BookingChangeResult> {
    const { request: chosen, state, preview } = await readBookingSnapshot(this.deps, request);
    const checkedByMindbody = chosen.tool !== 'updateAppointment';
    if (checkedByMindbody) {
      const refusal = await this.dryRunRefusal(chosen);
      if (refusal) return refusal;
    }
    return {
      success: true,
      saved: false,
      preview,
      confirmationCode: this.confirmations.issue(caller, requestFingerprint(request), state),
      message:
        'NOT SAVED YET. Show this preview to the person and ask them to agree. Only after they agree, call the same tool ' +
        `with the same details and this confirmationCode, within ${CONFIRMATION_MINUTES} minutes. No email is sent and no payment is taken.${checkedByMindbody ? '' : UNCHECKED_UPDATE}`,
    };
  }

  private async dryRunRefusal(request: BookingRequest): Promise<BookingChangeResult | undefined> {
    const check = await this.send('preview', request);
    if (check.success) return undefined;
    const help = await missingResourceHelp(this.deps, request, failureText(check));
    return refused(`Mindbody would not accept this change: ${failureText(check)}${help}`);
  }

  private async confirm(caller: string, request: BookingRequest, code: string): Promise<BookingChangeResult> {
    const redeemed = this.confirmations.redeem(code, caller, requestFingerprint(request));
    if ('reason' in redeemed) return refused(`${redeemed.reason}; ask for a new preview without confirmationCode`);
    const { request: chosen, state } = await readBookingSnapshot(this.deps, request);
    if (state !== redeemed.seenState) {
      return refused("The client's appointments changed since the preview; ask for a new preview without confirmationCode");
    }
    try {
      this.record(caller, chosen, 'started', []);
    } catch (error) {
      console.error(`[booking] the change log could not be written: ${errorMessage(error)}`);
      return refused('The change log could not be written, so the change was not sent');
    }
    return this.save(caller, chosen);
  }

  private async save(caller: string, request: BookingRequest): Promise<BookingChangeResult> {
    const outcome = await this.send('confirmed', request);
    const ids = this.changedIds(request, outcome);
    const logged = this.recordOutcome(caller, request, outcome.success ? 'saved' : 'not-confirmed', ids);
    const logWarning = logged ? '' : ' The change log could not record the outcome; tell the server owner.';
    if (outcome.success) return { success: true, saved: true, result: outcome, message: `${outcome.message}${logWarning}` };
    return {
      success: false,
      saved: 'unknown',
      result: outcome,
      message:
        `Not confirmed as saved: ${failureText(outcome)} Do not repeat the change. First look at the client's ` +
        `appointments with getStaffAppointments to see what was applied.${logWarning}`,
    };
  }

  private changedIds(request: BookingRequest, outcome: AppointmentToolResult): number[] {
    if (request.tool === 'cancelAppointments') return (outcome.cancelled ?? []).map(({ id }) => id);
    if (request.tool === 'updateAppointment') return [request.appointmentId];
    return outcome.appointment ? [outcome.appointment.id] : [];
  }

  private record(caller: string, request: BookingRequest, stage: BookingLogStage, appointmentIds: number[]): void {
    const at = new Date(this.deps.now()).toISOString();
    this.log({ at, caller, stage, change: loggableChange(request), appointmentIds });
  }

  private recordOutcome(caller: string, request: BookingRequest, stage: BookingLogStage, ids: number[]): boolean {
    try {
      this.record(caller, request, stage, ids);
      return true;
    } catch (error) {
      console.error(`[booking] the outcome could not be logged: ${errorMessage(error)}`);
      return false;
    }
  }

  private send(kind: BookingWriteKind, request: BookingRequest): Promise<AppointmentToolResult> {
    const test = kind === 'preview' ? true : undefined;
    return runWithBookingWritePermit(kind, () => this.callAppointmentTool(request, test));
  }

  private callAppointmentTool(request: BookingRequest, test: true | undefined): Promise<AppointmentToolResult> {
    const { client, cache } = this.deps;
    const resourceIds = 'resourceId' in request && request.resourceId !== undefined ? [request.resourceId] : undefined;
    if (request.tool === 'addAppointment') {
      const { clientId, staffId, locationId, sessionTypeId, startDateTime, notes } = request;
      return addAppointmentTool(
        clientId, staffId, locationId, sessionTypeId, startDateTime,
        resourceIds, notes, undefined, NO_EMAIL, NO_PAYMENT, test, client
      );
    }
    if (request.tool === 'updateAppointment') {
      const { clientId, appointmentId, staffId, startDateTime, endDateTime, notes, execute, sessionTypeId } = request;
      return updateAppointmentTool(
        clientId, appointmentId, staffId, startDateTime, endDateTime,
        resourceIds, notes, NO_EMAIL, NO_PAYMENT, execute, sessionTypeId, undefined, client, cache
      );
    }
    return cancelAppointmentsTool(request.clientId, request.appointmentIds, NO_LATE_CANCEL, NO_EMAIL, test, client, cache);
  }
}
