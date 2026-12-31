import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { mindbodyAuth } from '../src/api/auth.js';
import { MindbodyApiClient } from '../src/api/client.js';
import { SimpleCache } from '../src/cache/index.js';
import { BookingChanges } from '../src/booking/bookingChanges.js';
import { fileBookingLog, type BookingLogEntry } from '../src/booking/changeLog.js';
import { resourceNamedAfter } from '../src/booking/resources.js';
import { resolveBookingSettings, isBookingEditor } from '../src/booking/settings.js';
import { isPermittedBookingWrite, runWithBookingWritePermit } from '../src/booking/writePermit.js';
import { appointmentRow, SITE_CLIENT, startFakeBookingSite, type FakeBookingSite } from './support/fake-booking-site.js';
import { REMOTE_SERVER_ENV } from './support/auth-setup.js';
import { buildStubEnv } from './support/mindbody-stub.js';

const EDITOR = 'editor@example.com';
const NEW_BOOKING = { clientId: SITE_CLIENT, staffId: 7, locationId: 1, sessionTypeId: 31, startDateTime: '2099-03-10T14:00', resourceId: 21 };

describe('approved people setting', () => {
  const remote = { deployment: 'remote', credential: 'oauth' } as const;
  const env = { MCP_BOOKING_EDITORS: ' Editor@Example.com, second@example.com ', MCP_BOOKING_LOG_FILE: '/data/log' };

  it('is off when unset or empty', () => {
    expect(resolveBookingSettings({}, remote, true)).toBeUndefined();
    expect(resolveBookingSettings({ MCP_BOOKING_EDITORS: ' , ' }, remote, true)).toBeUndefined();
  });

  it('matches whole addresses without regard to case', () => {
    const settings = resolveBookingSettings(env, remote, true)!;
    expect(isBookingEditor(settings, 'EDITOR@example.com')).toBe(true);
    for (const other of ['other@example.com', 'editor@example.com.evil.test', '', undefined]) {
      expect(isBookingEditor(settings, other)).toBe(false);
    }
  });

  it('refuses startup for a malformed list, a local server, writes for everyone, or no log file', () => {
    expect(() => resolveBookingSettings({ ...env, MCP_BOOKING_EDITORS: '*' }, remote, true)).toThrow('email addresses');
    expect(() => resolveBookingSettings(env, { deployment: 'local', credential: 'oauth' }, true)).toThrow('MINDBODY_DEPLOYMENT=remote');
    expect(() => resolveBookingSettings(env, remote, false)).toThrow('read-only mode');
    expect(() => resolveBookingSettings({ ...env, MCP_BOOKING_LOG_FILE: '' }, remote, true)).toThrow('MCP_BOOKING_LOG_FILE');
  });
});

describe('booking write permit', () => {
  const add = '/appointment/addappointment';
  const update = '/appointment/updateappointment';
  const safe = { SendEmail: false, ApplyPayment: false };
  const allowed = (kind: 'preview' | 'confirmed', path: string, body: unknown, verb = 'POST') =>
    runWithBookingWritePermit(kind, async () => isPermittedBookingWrite(verb, path, body));

  it('permits nothing outside a booking change', () => {
    expect(isPermittedBookingWrite('POST', add, safe)).toBe(false);
  });

  it('permits only a dry run during a preview, and only a real write once confirmed', async () => {
    expect(await allowed('preview', add, { ...safe, Test: true })).toBe(true);
    expect(await allowed('preview', add, safe)).toBe(false);
    expect(await allowed('confirmed', add, safe)).toBe(true);
    expect(await allowed('confirmed', add, { ...safe, Test: true })).toBe(false);
  });

  it('D-18: never permits a dry run of an appointment edit, only of a cancellation', async () => {
    for (const edit of [{ StartDateTime: 'x' }, { Notes: 'x' }, { SessionTypeId: 1 }, { Execute: 'confirm' }]) {
      expect(await allowed('preview', update, { ...safe, ...edit, Test: true })).toBe(false);
    }
    expect(await allowed('preview', update, { SendEmail: false, Execute: 'cancel', Test: true })).toBe(true);
  });

  it('refuses emails, payments (including the payment Mindbody applies by default), other actions and other endpoints', async () => {
    expect(await allowed('confirmed', add, { SendEmail: false })).toBe(false);
    expect(await allowed('confirmed', add, { ...safe, SendEmail: true })).toBe(false);
    expect(await allowed('confirmed', update, { ...safe, ApplyPayment: true })).toBe(false);
    expect(await allowed('confirmed', update, { ApplyPayment: false })).toBe(false);
    for (const Execute of ['complete', 'arrive', 'unarrive', 'latecancel']) {
      expect(await allowed('confirmed', update, { ...safe, Execute })).toBe(false);
    }
    for (const path of ['/sale/checkoutshoppingcart', '/client/updateclient', '/x/appointment/addappointment']) {
      expect(await allowed('confirmed', path, safe)).toBe(false);
    }
    expect(await allowed('confirmed', add, safe, 'DELETE')).toBe(false);
    expect(await allowed('confirmed', add, JSON.stringify(safe))).toBe(false);
  });
});

describe('booking changes against a fake Mindbody, on a read-only client', () => {
  let site: FakeBookingSite;
  let now: number;
  let entries: BookingLogEntry[];
  let changes: BookingChanges;
  let auth: ReturnType<typeof spyOn>;

  beforeEach(async () => {
    site = await startFakeBookingSite();
    now = Date.now();
    entries = [];
    changes = build((entry) => { entries.push(entry); });
    auth = spyOn(mindbodyAuth, 'getAuthHeaders').mockResolvedValue({ Authorization: 'Bearer stub' } as never);
  });

  afterEach(async () => {
    auth.mockRestore();
    await site.stop();
  });

  function build(log: (entry: BookingLogEntry) => void): BookingChanges {
    const client = new MindbodyApiClient({ apiUrl: site.url, readOnly: true, retryDelayMs: 1 });
    return new BookingChanges({ log, client, cache: new SimpleCache(), now: () => now });
  }

  const realWrites = () => site.writes.filter(({ body }) => body.Test !== true);

  async function preview(tool: Parameters<BookingChanges['handle']>[1], args: Record<string, unknown>) {
    const result = await changes.handle(EDITOR, tool, args);
    expect(result).toMatchObject({ success: true, saved: false });
    return result;
  }

  it('previews a booking by name without saving, then books it once with no email and no payment', async () => {
    const { preview: shown, confirmationCode } = await preview('addAppointment', NEW_BOOKING);
    expect(shown).toMatchObject({
      client: 'Test Client', service: 'Colour', staff: 'Ada Stylist', location: 'Main', resource: 'Chair 9 ( Bea Stylist/Cy)', startDateTime: '2099-03-10T14:00:00',
      otherAppointmentsThatDay: [{ appointmentId: 501, service: 'Cut' }],
    });
    expect(shown).not.toHaveProperty('warning');
    expect(site.appointments).toHaveLength(1);
    expect(entries).toEqual([]);

    expect(await changes.handle(EDITOR, 'addAppointment', { ...NEW_BOOKING, confirmationCode })).toMatchObject({ success: true, saved: true });
    expect(realWrites()).toEqual([
      { path: '/appointment/addappointment', body: expect.objectContaining({ SendEmail: false, ApplyPayment: false, StaffId: 7, ResourceIds: [21] }) },
    ]);
    expect(entries.map(({ stage, caller, appointmentIds }) => [stage, caller, appointmentIds])).toEqual([
      ['started', EDITOR, []],
      ['saved', EDITOR, [901]],
    ]);

    expect(await changes.handle(EDITOR, 'addAppointment', { ...NEW_BOOKING, confirmationCode })).toMatchObject({ success: false, saved: false });
    expect(realWrites()).toHaveLength(1);
  });

  it('refuses a made-up code, another person\'s code, changed details and an expired code', async () => {
    const { confirmationCode } = await preview('addAppointment', NEW_BOOKING);
    const attempts = [
      await changes.handle(EDITOR, 'addAppointment', { ...NEW_BOOKING, confirmationCode: 'made-up' }),
      await changes.handle('second@example.com', 'addAppointment', { ...NEW_BOOKING, confirmationCode }),
      await changes.handle(EDITOR, 'addAppointment', { ...NEW_BOOKING, staffId: 8, confirmationCode }),
    ];
    now += 5 * 60_000;
    attempts.push(await changes.handle(EDITOR, 'addAppointment', { ...NEW_BOOKING, confirmationCode }));
    for (const attempt of attempts) expect(attempt).toMatchObject({ success: false, saved: false });
    expect(realWrites()).toEqual([]);
  });

  it('refuses the same service at the same time, and warns about a different one', async () => {
    const same = { ...NEW_BOOKING, sessionTypeId: 30, startDateTime: '2099-03-10T10:00' };
    expect((await changes.handle(EDITOR, 'addAppointment', same)).message).toContain('already has this service booked');
    const { preview: shown } = await preview('addAppointment', { ...same, sessionTypeId: 31 });
    expect(shown!.warning).toContain('501');
  });

  it('books once when two previews of the same booking are confirmed together', async () => {
    const first = await preview('addAppointment', NEW_BOOKING);
    const second = await preview('addAppointment', NEW_BOOKING);
    const results = await Promise.all(
      [first, second].map(({ confirmationCode }) => changes.handle(EDITOR, 'addAppointment', { ...NEW_BOOKING, confirmationCode }))
    );
    expect(results.map(({ success }) => success)).toEqual([true, false]);
    expect(realWrites()).toHaveLength(1);
  });

  it('moves an appointment after showing the old and new details', async () => {
    const move = { clientId: SITE_CLIENT, appointmentId: 501, startDateTime: '2099-03-11T15:00', staffId: 8, notes: 'private note' };
    const { preview: shown, confirmationCode, message } = await preview('updateAppointment', move);
    expect(site.writes).toEqual([]);
    expect(site.appointments[0]).toMatchObject({ StaffId: 7, StartDateTime: '2099-03-10T10:00:00', Notes: 'fringe only' });
    expect(message).toContain('Mindbody has not checked this change');
    expect(shown).toMatchObject({
      now: { staff: 'Ada Stylist', startDateTime: '2099-03-10T10:00:00', notes: 'fringe only' },
      changes: { staff: 'Bea Stylist', startDateTime: '2099-03-11T15:00:00', notes: 'private note' },
    });
    expect(await changes.handle(EDITOR, 'updateAppointment', { ...move, confirmationCode })).toMatchObject({ saved: true });
    expect(site.appointments[0]).toMatchObject({ StaffId: 8, StartDateTime: '2099-03-11T15:00:00' });
    expect(JSON.stringify(entries)).not.toContain('private note');
    expect(entries[1]).toMatchObject({ stage: 'saved', appointmentIds: [501], change: { notesChanged: true } });
  });

  it('refuses to confirm when the appointment changed after the preview', async () => {
    const cancel = { clientId: SITE_CLIENT, appointmentIds: [501] };
    const { confirmationCode } = await preview('cancelAppointments', cancel);
    site.appointments[0].StartDateTime = '2099-03-10T12:00:00';
    expect((await changes.handle(EDITOR, 'cancelAppointments', { ...cancel, confirmationCode })).message).toContain('changed since the preview');
    expect(realWrites()).toEqual([]);
  });

  it('cancels as a normal cancellation', async () => {
    const cancel = { clientId: SITE_CLIENT, appointmentIds: [501] };
    const { confirmationCode } = await preview('cancelAppointments', cancel);
    expect(await changes.handle(EDITOR, 'cancelAppointments', { ...cancel, confirmationCode })).toMatchObject({ saved: true });
    expect(realWrites()[0].body).toMatchObject({ Execute: 'cancel', SendEmail: false });
    expect(entries.at(-1)).toMatchObject({ stage: 'saved', appointmentIds: [501] });
  });

  it('refuses other clients\' appointments, past times, unknown staff and options outside bookings', async () => {
    site.appointments.push(appointmentRow({ Id: 777, ClientId: 'C-2' }));
    const cases: Array<[Parameters<BookingChanges['handle']>[1], Record<string, unknown>, string]> = [
      ['cancelAppointments', { clientId: SITE_CLIENT, appointmentIds: [777] }, 'not found for this client'],
      ['cancelAppointments', { clientId: SITE_CLIENT, appointmentIds: [501, 502, 503, 504] }, 'at most 3'],
      ['cancelAppointments', { clientId: SITE_CLIENT, appointmentIds: [501], lateCancel: true }, 'lateCancel is not available'],
      ['addAppointment', { ...NEW_BOOKING, startDateTime: '2020-01-01T10:00' }, 'must be in the future'],
      ['addAppointment', { ...NEW_BOOKING, startDateTime: '2099-02-30T10:00' }, 'startDateTime must be'],
      ['addAppointment', { ...NEW_BOOKING, startDateTime: '2099-03-10T10:00+08:00' }, 'startDateTime must be'],
      ['addAppointment', { ...NEW_BOOKING, staffId: 99 }, 'Staff member 99 was not found'],
      ['addAppointment', { ...NEW_BOOKING, resourceId: 99 }, 'Resource 99 was not found'],
      ['addAppointment', { ...NEW_BOOKING, resourceId: '21' }, 'resourceId must be'],
      ['addAppointment', { ...NEW_BOOKING, clientId: 'C-404' }, 'client was not found'],
      ['addAppointment', { ...NEW_BOOKING, applyPayment: true }, 'applyPayment is not available'],
      ['addAppointment', { ...NEW_BOOKING, sendEmail: true }, 'sendEmail is not available'],
      ['updateAppointment', { clientId: SITE_CLIENT, appointmentId: 501, execute: 'complete' }, 'execute must be confirm or unconfirm'],
      ['updateAppointment', { clientId: SITE_CLIENT, appointmentId: 501 }, 'Nothing to change'],
      ['updateAppointment', { clientId: SITE_CLIENT, appointmentId: 501, endDateTime: '2099-03-10T09:00' }, 'end time must be after'],
    ];
    for (const [tool, args, reason] of cases) {
      const result = await changes.handle(EDITOR, tool, args);
      expect(result.success).toBe(false);
      expect(result.message).toContain(reason);
      expect(result).not.toHaveProperty('confirmationCode');
    }
    expect(site.writes).toEqual([]);
  });

  it('lists the chairs and rooms when Mindbody needs one and none was given', async () => {
    const { resourceId: _none, ...withoutResource } = NEW_BOOKING;
    const result = await changes.handle(EDITOR, 'addAppointment', withoutResource);
    expect(result).toMatchObject({ success: false, saved: false });
    expect(result.message).toContain('send it as resourceId. Options: 20 = Chair 8; 21 = Chair 9 ( Bea Stylist/Cy)');
    expect(result).not.toHaveProperty('confirmationCode');
    expect(realWrites()).toEqual([]);
  });

  it('warns when another client has the chair at that time, without naming them', async () => {
    site.appointments.push(appointmentRow({
      Id: 777, ClientId: 'C-2', Resources: [{ Id: 21, Name: 'Chair 9 ( Bea Stylist/Cy) ' }],
      StartDateTime: '2099-03-10T13:30:00', EndDateTime: '2099-03-10T14:30:00',
    }));
    const { preview: shown } = await preview('addAppointment', NEW_BOOKING);
    expect(shown!.resourceWarning).toContain('already booked');
    expect(shown!.resourceAlreadyBookedThatDay).toEqual([{ startDateTime: '2099-03-10T13:30:00', endDateTime: '2099-03-10T14:30:00' }]);
    expect(JSON.stringify(shown)).not.toContain('C-2');
    const { preview: later } = await preview('addAppointment', { ...NEW_BOOKING, startDateTime: '2099-03-10T14:30' });
    expect(later).not.toHaveProperty('resourceWarning');
  });

  it('refuses to confirm when the chair was booked after the preview', async () => {
    const { confirmationCode } = await preview('addAppointment', NEW_BOOKING);
    site.appointments.push(appointmentRow({
      Id: 777, ClientId: 'C-2', Resources: [{ Id: 21, Name: 'Chair 9 ( Bea Stylist/Cy) ' }],
      StartDateTime: '2099-03-10T14:00:00', EndDateTime: '2099-03-10T15:00:00',
    }));
    const result = await changes.handle(EDITOR, 'addAppointment', { ...NEW_BOOKING, confirmationCode });
    expect(result.message).toContain('changed since the preview');
    expect(realWrites()).toEqual([]);
  });

  it('uses the chair named after the stylist when none is given, and logs it', async () => {
    const { resourceId: _none, ...booking } = { ...NEW_BOOKING, staffId: 8 };
    const { preview: shown, confirmationCode } = await preview('addAppointment', booking);
    expect(shown).toMatchObject({ resource: 'Chair 9 ( Bea Stylist/Cy)', resourceNote: expect.stringContaining('Bea Stylist') });
    expect(await changes.handle(EDITOR, 'addAppointment', { ...booking, confirmationCode })).toMatchObject({ saved: true });
    expect(realWrites()[0].body.ResourceIds).toEqual([21]);
    expect(entries[0].change).toMatchObject({ resourceId: 21 });
  });

  it("asks for a chair when the stylist's own one is taken for any part of the service", async () => {
    site.appointments.push(appointmentRow({
      Id: 777, ClientId: 'C-2', Resources: [{ Id: 21, Name: 'Chair 9 ( Bea Stylist/Cy) ' }],
      StartDateTime: '2099-03-10T15:00:00', EndDateTime: '2099-03-10T16:00:00',
    }));
    const { resourceId: _none, ...booking } = { ...NEW_BOOKING, staffId: 8 };
    const refusal = await changes.handle(EDITOR, 'addAppointment', booking);
    expect(refusal).toMatchObject({ success: false, saved: false });
    expect(refusal.message).toContain('already booked at this time. Ask the person which chair');
    expect(site.writes).toEqual([]);
    await preview('addAppointment', { ...booking, startDateTime: '2099-03-10T13:30' });
    await preview('addAppointment', { ...booking, resourceId: 20 });
  });

  it('adds no chair to a service that does not need one, but uses one that is named', async () => {
    const { resourceId: _none, ...booking } = { ...NEW_BOOKING, staffId: 8, sessionTypeId: 32 };
    const { preview: shown } = await preview('addAppointment', booking);
    expect(shown!.resource).toBeUndefined();
    expect(shown).not.toHaveProperty('resourceAlreadyBookedThatDay');
    expect(site.writes.at(-1)!.body).not.toHaveProperty('ResourceIds');
    await preview('addAppointment', { ...booking, resourceId: 21 });
    expect(site.writes.at(-1)!.body.ResourceIds).toEqual([21]);
  });

  it('only warns when a service that needs no chair moves to a time its chair is taken', async () => {
    site.appointments[0].SessionTypeId = 32;
    site.appointments.push(appointmentRow({ Id: 777, ClientId: 'C-2', StartDateTime: '2099-03-11T15:00:00', EndDateTime: '2099-03-11T16:00:00' }));
    const move = { clientId: SITE_CLIENT, appointmentId: 501, startDateTime: '2099-03-11T15:00', staffId: 8 };
    const { preview: shown } = await preview('updateAppointment', move);
    expect(shown).toMatchObject({ resourceWarning: expect.any(String), resourceReminder: expect.any(String) });
    expect(shown!.changes).toMatchObject({ resource: undefined });
  });

  it('matches a chair to a stylist by whole words, and only when exactly one matches', () => {
    const names = new Map([[1, 'Room A (Fei/Elizabeth)'], [2, 'Chair 2 (Fei / Michael)'], [3, 'Chair 13 (Chrissie)'], [4, 'Chair 8 (Rex)']]);
    expect(resourceNamedAfter('Rex', names)).toBe(4);
    expect(resourceNamedAfter('Michael ', names)).toBe(2);
    for (const name of ['Fei', 'Chris', 'Mabel', '']) expect(resourceNamedAfter(name, names)).toBeUndefined();
  });

  it('keeps the chair on a move, and asks for another when it is taken', async () => {
    const move = { clientId: SITE_CLIENT, appointmentId: 501, startDateTime: '2099-03-11T15:00' };
    const { preview: shown } = await preview('updateAppointment', move);
    expect(shown).toMatchObject({ now: { resource: 'Chair 8' }, resourceAlreadyBookedThatDay: [] });
    expect(shown!.changes).toMatchObject({ resource: undefined });
    site.appointments.push(appointmentRow({
      Id: 777, ClientId: 'C-2', StartDateTime: '2099-03-11T15:30:00', EndDateTime: '2099-03-11T16:30:00',
    }));
    expect((await changes.handle(EDITOR, 'updateAppointment', move)).message).toContain('Chair 8 is already booked');
    const named = await preview('updateAppointment', { ...move, resourceId: 21 });
    await changes.handle(EDITOR, 'updateAppointment', { ...move, resourceId: 21, confirmationCode: named.confirmationCode });
    expect(site.writes.map(({ body }) => body.ResourceIds)).toEqual([[21]]);
  });

  it("switches to the new stylist's chair, or says the old one stays when there is none", async () => {
    const { preview: toBea } = await preview('updateAppointment', { clientId: SITE_CLIENT, appointmentId: 501, staffId: 8 });
    expect(toBea).toMatchObject({ changes: { staff: 'Bea Stylist', resource: 'Chair 9 ( Bea Stylist/Cy)' } });
    site.appointments[0].StaffId = 8;
    const { preview: toAda } = await preview('updateAppointment', { clientId: SITE_CLIENT, appointmentId: 501, staffId: 7 });
    expect(toAda!.resourceReminder).toContain('chair or room stays');
  });

  it('gives no code when Mindbody refuses the dry run', async () => {
    site.refuseDryRuns('Staff not available');
    const result = await changes.handle(EDITOR, 'addAppointment', NEW_BOOKING);
    expect(result).toMatchObject({ success: false, saved: false });
    expect(result.message).toContain('Staff not available');
    expect(result).not.toHaveProperty('confirmationCode');
  });

  it('sends a failed booking once, says the outcome is unknown and logs it', async () => {
    const { confirmationCode } = await preview('addAppointment', NEW_BOOKING);
    site.failNextRealWrite(500, true);
    const result = await changes.handle(EDITOR, 'addAppointment', { ...NEW_BOOKING, confirmationCode });
    expect(result).toMatchObject({ success: false, saved: 'unknown' });
    expect(result.message).toContain('Do not repeat the change');
    expect(realWrites()).toHaveLength(1);
    expect(entries.map(({ stage }) => stage)).toEqual(['started', 'not-confirmed']);
  });

  it('sends nothing when the change log cannot be written', async () => {
    changes = build(() => { throw new Error('disk full'); });
    const errors = spyOn(console, 'error').mockImplementation(() => undefined);
    const { confirmationCode } = await preview('addAppointment', NEW_BOOKING);
    expect((await changes.handle(EDITOR, 'addAppointment', { ...NEW_BOOKING, confirmationCode })).message).toContain('change log');
    errors.mockRestore();
    expect(realWrites()).toEqual([]);
  });
});

describe('change log file', () => {
  it('keeps earlier lines when the server starts again', () => {
    const dir = mkdtempSync(join(tmpdir(), 'booking-log-'));
    try {
      const file = join(dir, 'changes.jsonl');
      const entry: BookingLogEntry = { at: 't', caller: EDITOR, stage: 'started', change: {}, appointmentIds: [] };
      fileBookingLog(file)(entry);
      fileBookingLog(file)({ ...entry, stage: 'saved' });
      const lines = readFileSync(file, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
      expect(lines.map(({ stage }) => stage)).toEqual(['started', 'saved']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('the server entry point with one approved person', () => {
  it('lists and runs booking changes for that person only, and no other write for anyone', async () => {
    const site = await startFakeBookingSite();
    const scratchDir = mkdtempSync(join(tmpdir(), 'booking-access-'));
    const logFile = join(scratchDir, 'changes.jsonl');
    try {
      const proc = Bun.spawn([process.execPath, 'run', resolve(__dirname, './support/booking-access-harness.ts')], {
        cwd: scratchDir,
        env: {
          ...buildStubEnv({ apiUrl: site.url, scratchDir }),
          ...REMOTE_SERVER_ENV,
          MCP_READ_ONLY: 'true',
          MCP_BOOKING_EDITORS: EDITOR,
          MCP_BOOKING_LOG_FILE: logFile,
        },
        stdout: 'pipe',
        stderr: 'pipe',
      });
      const [stdout, stderr] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
      const line = stdout.split('\n').find((text) => text.startsWith('BOOKING_ACCESS_RESULT '));
      if (!line) throw new Error(stderr);
      const { 'Editor@Example.com': editor, 'reader@example.com': reader } = JSON.parse(line.slice('BOOKING_ACCESS_RESULT '.length));

      expect(editor.writeTools).toEqual(['addAppointment', 'updateAppointment', 'cancelAppointments']);
      expect(JSON.parse(editor.confirmed)).toMatchObject({ success: true, saved: true });
      expect(reader.writeTools).toEqual([]);
      expect(reader.preview).toContain('not approved to change bookings');
      expect(reader.confirmed).toContain('not approved to change bookings');
      for (const { otherWrite } of [editor, reader]) expect(otherWrite).toContain('MCP_READ_ONLY is active');
      expect(site.writes).toHaveLength(2);
      expect(readFileSync(logFile, 'utf8').trim().split('\n')).toHaveLength(2);
      expect(stderr).not.toContain(EDITOR);
    } finally {
      await site.stop();
      rmSync(scratchDir, { recursive: true, force: true });
    }
  }, 30_000);
});
