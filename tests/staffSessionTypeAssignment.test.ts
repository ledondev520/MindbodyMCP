import { afterAll, afterEach, beforeAll, describe, expect, it, spyOn } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { AxiosRequestConfig } from 'axios';
import { mindbodyAuth, MindbodyAuthError } from '../src/api/auth.js';
import { MindbodyApiClient, type IMindbodyClient } from '../src/api/client.js';
import { SimpleCache } from '../src/cache/index.js';
import { assignStaffSessionTypeTool } from '../src/tools/staffSessionTypeAssignment.js';
import type { AssignStaffSessionTypeInput } from '../src/tools/staffSessionTypeAssignmentInput.js';
import { SpecValidatingClient } from './spec-validating-client.js';

const spec = JSON.parse(readFileSync(resolve(__dirname, '../docs/openapi.json'), 'utf-8'));

const STAFF = 4;
const CUT = 9;
const PAY = { PayRateType: 'Flat', PayRateAmount: 987.65 };
const PAY_LEAK = /987|Flat|PayRate(Type|Amount)/;
const PERMISSION_REFUSAL = { Error: { Message: 'User needs to have ManageStaffPayRates permission.', Code: 'DeniedAccess' } };

type Times = { TimeLength: number | null; PrepTime: number | null; FinishTime: number | null };
type Row = Times & typeof PAY & { StaffId: number; Id: number };

const row = (times: Partial<Times> = {}): Row => ({ StaffId: STAFF, Id: CUT, TimeLength: 45, PrepTime: 5, FinishTime: 10, ...PAY, ...times });
const BEFORE = { timeLength: 45, prepTime: 5, finishTime: 10 };

const listOf = (key: string, rows: unknown[]) => ({
  [key]: rows,
  PaginationResponse: { RequestedLimit: 200, RequestedOffset: 0, PageSize: rows.length, TotalResults: rows.length },
});

class FakeSite {
  assignments: Row[] = [row()];
  services: unknown[] = [
    { Id: CUT, Name: 'Haircut', Type: 'Appointment', ProgramId: 3 },
    { Id: 20, Name: 'Yoga', Type: 'Class', ProgramId: 5 },
    { Id: 21, Name: 'Colour', Type: 'All', ProgramId: 3 },
    { Id: 22, Name: 'Pilates', Type: 'All', ProgramId: 5 },
  ];
  programs: unknown[] = [
    { Id: 3, ScheduleType: 'Appointment' },
    { Id: 5, ScheduleType: 'Class' },
  ];
  posts: any[] = [];
  failures: Record<string, () => Response | undefined> = {};
  save = (body: any): void => {
    const others = this.assignments.filter((item) => item.Id !== body.SessionTypeId);
    const current = this.assignments.find((item) => item.Id === body.SessionTypeId);
    const { StaffId, SessionTypeId, Active, ...times } = body;
    this.assignments = Active ? [...others, { ...row(), ...current, StaffId, Id: SessionTypeId, ...times }] : others;
  };
  answer = (body: any): unknown => ({ ...body, ...PAY });

  handle = async (request: Request): Promise<Response> => {
    const path = new URL(request.url).pathname;
    const body = request.method === 'POST' ? await request.json() : undefined;
    if (body) this.posts.push(body);
    const failure = this.failures[path]?.();
    if (failure) return failure;
    if (path === '/site/sessiontypes') return Response.json(listOf('SessionTypes', this.services));
    if (path === '/site/programs') return Response.json(listOf('Programs', this.programs));
    if (path === '/staff/sessiontypes') return Response.json(listOf('StaffSessionTypes', this.assignments));
    if (path === '/staff/assignsessiontype') {
      this.save(body);
      return Response.json(this.answer(body));
    }
    throw new Error(`unexpected ${path}`);
  };
}

class SpecCheckedClient extends MindbodyApiClient {
  private readonly validator = new SpecValidatingClient(spec, {});

  override async get<T>(url: string, config?: AxiosRequestConfig): Promise<T> {
    await this.validator.get(url, config);
    return (super.get as (url: string, config?: AxiosRequestConfig) => Promise<T>).call(this, url, config);
  }

  override async post<T>(url: any, data?: unknown): Promise<T> {
    await this.validator.post(url, data);
    return super.post(url, data);
  }
}

describe('assignStaffSessionTypeTool', () => {
  const savedGetAuthHeaders = mindbodyAuth.getAuthHeaders;
  const servers: Array<{ stop(force?: boolean): void }> = [];

  beforeAll(() => {
    mindbodyAuth.getAuthHeaders = async () => ({ 'Api-Key': 'stub' });
  });
  afterEach(() => {
    mindbodyAuth.getAuthHeaders = async () => ({ 'Api-Key': 'stub' });
    for (const server of servers.splice(0)) server.stop(true);
  });
  afterAll(() => {
    mindbodyAuth.getAuthHeaders = savedGetAuthHeaders;
  });

  function clientFor(site: FakeSite, readOnly = false): IMindbodyClient {
    const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: site.handle });
    servers.push(server);
    return new SpecCheckedClient({ apiUrl: `http://127.0.0.1:${server.port}`, retryDelayMs: 1, readOnly });
  }

  async function assign(site: FakeSite, input: Record<string, unknown>, cache = new SimpleCache(), client = clientFor(site)) {
    const logged: unknown[] = [];
    const spies = (['log', 'warn', 'error'] as const).map((method) =>
      spyOn(console, method).mockImplementation((...parts: unknown[]) => { logged.push(...parts.map(String)); })
    );
    try {
      const result = await assignStaffSessionTypeTool(
        { staffId: STAFF, sessionTypeId: CUT, ...input } as unknown as AssignStaffSessionTypeInput,
        client,
        cache
      );
      expect(JSON.stringify([result, logged])).not.toMatch(PAY_LEAK);
      return result;
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  }

  it('sends only the times the caller gave, zero included, and returns the times before and after', async () => {
    const site = new FakeSite();
    const result = await assign(site, { active: true, timeLength: 60, prepTime: 0 });
    expect(site.posts).toEqual([{ StaffId: STAFF, SessionTypeId: CUT, Active: true, TimeLength: 60, PrepTime: 0 }]);
    expect(result).toMatchObject({
      success: true,
      outcome: 'changed',
      sessionTypeName: 'Haircut',
      wasActiveBefore: true,
      before: BEFORE,
      after: { timeLength: 60, prepTime: 0, finishTime: 10 },
    });
    expect(result.payWarning).toBeUndefined();
  });

  it('warns about pay when the service was not on the active list', async () => {
    const site = new FakeSite();
    site.assignments = [];
    const result = await assign(site, { active: true });
    expect(site.posts).toEqual([{ StaffId: STAFF, SessionTypeId: CUT, Active: true }]);
    expect(result).toMatchObject({ success: true, wasActiveBefore: false, after: BEFORE });
    expect(result.before).toBeUndefined();
    expect(result.payWarning).toContain('start with no pay');
    expect(result.payWarning).toContain('old pay rate and times');
  });

  it('does not infer anything from rows it cannot identify or that belong to another staff member', async () => {
    const unusable = [{}, null, { ...row(), Id: null }, { ...row(), Id: '' }, { ...row(), Id: 0 }, { ...row(), Id: -9 }, { ...row(), Id: 2_147_483_648 }, { ...row(), StaffId: 5 }];
    for (const bad of unusable) {
      const answer = () => Response.json(listOf('StaffSessionTypes', [bad]));
      const before = new FakeSite();
      before.failures['/staff/sessiontypes'] = answer;
      const refused = await assign(before, { active: false });
      expect(refused).toMatchObject({ success: false, outcome: 'refused' });
      expect(refused.message).toContain('could not be checked');
      expect(before.posts).toEqual([]);

      const after = new FakeSite();
      after.failures['/staff/sessiontypes'] = () => (after.posts.length > 0 ? answer() : undefined);
      expect(await assign(after, { active: false })).toMatchObject({ success: false, outcome: 'unconfirmed' });
    }
  });

  it('removes an assignment with Active: false alone', async () => {
    const site = new FakeSite();
    const result = await assign(site, { active: false });
    expect(site.posts).toEqual([{ StaffId: STAFF, SessionTypeId: CUT, Active: false }]);
    expect(result).toMatchObject({ success: true, outcome: 'changed', before: BEFORE });
    expect(result.after).toBeUndefined();
  });

  it('sends no write when the assignment is already as requested', async () => {
    const site = new FakeSite();
    for (const input of [{ active: true }, { active: true, timeLength: 45, finishTime: 10 }]) {
      const result = await assign(site, input);
      expect(result).toMatchObject({ success: true, outcome: 'unchanged', after: BEFORE });
      expect(result.message).toContain('nothing was changed');
    }
    site.assignments = [];
    expect(await assign(site, { active: false })).toMatchObject({ success: true, outcome: 'unchanged' });
    expect(site.posts).toEqual([]);
  });

  it('treats null and 0 as different, before the write and after it', async () => {
    const site = new FakeSite();
    site.assignments = [row({ PrepTime: null })];
    site.save = () => {};
    const result = await assign(site, { active: true, prepTime: 0 });
    expect(site.posts).toHaveLength(1);
    expect(result).toMatchObject({ success: false, outcome: 'unconfirmed' });
    expect(result.message).toContain('prepTime is not set (null), not 0');
  });

  it('does not claim success when a time the caller left out moved', async () => {
    const site = new FakeSite();
    site.save = () => { site.assignments = [row({ TimeLength: 60, PrepTime: 0 })]; };
    const result = await assign(site, { active: true, timeLength: 60 });
    expect(result.success).toBe(false);
    expect(result.message).toContain('prepTime is 0, not 5');
  });

  it('does not claim success when the read-back shows no change', async () => {
    const site = new FakeSite();
    site.save = () => {};
    expect((await assign(site, { active: false })).message).toContain('still on the active list');
    site.assignments = [];
    const added = await assign(site, { active: true });
    expect(added).toMatchObject({ success: false, outcome: 'unconfirmed' });
    expect(added.payWarning).toBeDefined();
  });

  it('says so when the write was accepted but the read-back fails', async () => {
    const site = new FakeSite();
    site.failures['/staff/sessiontypes'] = () =>
      site.posts.length > 0 ? Response.json({ Error: { Message: 'PayRateAmount 987.65 is broken', Code: 'X' } }, { status: 400 }) : undefined;
    const result = await assign(site, { active: true, timeLength: 60 });
    expect(result).toMatchObject({ success: false, outcome: 'unconfirmed', before: BEFORE });
    expect(result.message).toContain('reading it back failed');
  });

  it('does not claim success when Mindbody answers for another service', async () => {
    const site = new FakeSite();
    site.answer = (body) => ({ ...body, SessionTypeId: 77, ...PAY });
    const result = await assign(site, { active: true, timeLength: 60 });
    expect(result).toMatchObject({ success: false, outcome: 'unconfirmed', after: { ...BEFORE, timeLength: 60 } });
    expect(result.message).toContain('different staff member or service');
  });

  it('does not take an answer without a list for an empty list', async () => {
    const emptyObject = () => Response.json({});
    const site = new FakeSite();
    site.save = () => {};
    site.failures['/staff/sessiontypes'] = () => (site.posts.length > 0 ? emptyObject() : undefined);
    expect(await assign(site, { active: false })).toMatchObject({ success: false, outcome: 'unconfirmed' });

    for (const [path, sessionTypeId] of [['/site/sessiontypes', CUT], ['/site/programs', 21], ['/staff/sessiontypes', CUT]] as const) {
      const unread = new FakeSite();
      unread.failures[path] = emptyObject;
      const result = await assign(unread, { active: false, sessionTypeId });
      expect(result, path).toMatchObject({ success: false, outcome: 'refused' });
      expect(result.message, path).toContain('could not be checked');
      expect(unread.posts, path).toEqual([]);
    }
  });

  it('refuses invalid arguments, times with a removal and pay fields before any request', async () => {
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ active: true, staffId: 1.5 }, 'staffId'],
      [{ active: true, staffId: '4' }, 'staffId'],
      [{ active: true, sessionTypeId: 0 }, 'sessionTypeId'],
      [{ active: true, sessionTypeId: 2_147_483_648 }, 'sessionTypeId'],
      [{}, 'active'],
      [{ active: 'false' }, 'active'],
      [{ active: true, timeLength: -1 }, 'timeLength'],
      [{ active: true, prepTime: 2.5 }, 'prepTime'],
      [{ active: true, finishTime: null }, 'finishTime'],
      [{ active: false, prepTime: 0 }, 'prepTime cannot be given when removing'],
      [{ active: true, payRate: 987.65 }, 'pay is not supported'],
    ];
    const untouched = new Proxy({} as IMindbodyClient, { get: () => { throw new Error('a request was made'); } });
    for (const [input, expected] of cases) {
      const result = await assign(new FakeSite(), input, new SimpleCache(), untouched);
      expect(result).toMatchObject({ success: false, outcome: 'refused' });
      expect(result.message).toContain(expected);
    }
  });

  it('refuses a missing service and one that is not an appointment, using the program when the type is All', async () => {
    const site = new FakeSite();
    expect((await assign(site, { active: true, sessionTypeId: 999 })).message).toContain('does not exist');
    expect((await assign(site, { active: true, sessionTypeId: 20 })).message).toContain('not an appointment (it is Class)');
    expect((await assign(site, { active: true, sessionTypeId: 22 })).message).toContain('not an appointment (it is Class)');
    expect(site.posts).toEqual([]);
    expect(await assign(site, { active: true, sessionTypeId: 21 })).toMatchObject({ success: true });
  });

  it('says a failed lookup could not be checked, not that the item does not exist', async () => {
    const down = () => Response.json({ Error: { Message: 'PayRateAmount 987.65 Flat', Code: 'X' } }, { status: 400 });
    for (const [path, sessionTypeId] of [['/site/sessiontypes', CUT], ['/site/programs', 21], ['/staff/sessiontypes', CUT]] as const) {
      const site = new FakeSite();
      site.failures[path] = down;
      const result = await assign(site, { active: true, sessionTypeId, timeLength: 60 });
      expect(result, path).toMatchObject({ success: false, outcome: 'refused' });
      expect(result.message, path).toContain('could not be checked');
      expect(result.message, path).not.toContain('does not exist');
      expect(site.posts, path).toEqual([]);
    }
  });

  it('names ManageStaffPayRates when the user lacks it, on the read and on the write', async () => {
    for (const path of ['/staff/sessiontypes', '/staff/assignsessiontype']) {
      const site = new FakeSite();
      site.failures[path] = () => Response.json(PERMISSION_REFUSAL, { status: 400 });
      const result = await assign(site, { active: true, timeLength: 60 });
      expect(result, path).toMatchObject({ success: false, outcome: 'refused' });
      expect(result.message, path).toContain('ManageStaffPayRates');
      expect(result.message, path).toContain('nothing was changed');
    }
  });

  it('withholds a refusal that holds pay and passes on one that does not', async () => {
    const site = new FakeSite();
    const refuseWith = (Message: string) => {
      site.failures['/staff/assignsessiontype'] = () => Response.json({ Error: { Message, Code: 'InvalidParameter' } }, { status: 400 });
    };
    refuseWith('987.65 is above the limit');
    expect((await assign(site, { active: true, timeLength: 60 })).message).toContain('withheld');
    refuseWith('A Flat arrangement is not allowed');
    expect((await assign(site, { active: true, timeLength: 60 })).message).toContain('withheld');
    refuseWith('Staff member cannot take appointments');
    expect((await assign(site, { active: true, timeLength: 60 })).message).toContain('Staff member cannot take appointments');
  });

  it('does not retry a 5xx or a lost response, and says how to check', async () => {
    const lost = () => new Response('not json', { status: 200 });
    const serverError = () => Response.json({ Error: { Message: 'PayRateAmount 987.65', Code: 'Flat' } }, { status: 502 });
    for (const failure of [lost, serverError]) {
      const site = new FakeSite();
      site.assignments = [];
      site.failures['/staff/assignsessiontype'] = failure;
      const result = await assign(site, { active: true });
      expect(site.posts).toHaveLength(1);
      expect(result).toMatchObject({ success: false, outcome: 'unknown' });
      expect(result.message).toContain('outcome is unknown');
      expect(result.message).toContain('getStaffSessionTypes');
      expect(result.payWarning).toBeDefined();
    }
  });

  it('says that a staff member does not exist, although the details from Mindbody hold a number', async () => {
    const site = new FakeSite();
    site.failures['/staff/sessiontypes'] = () =>
      Response.json({ Error: { Message: `Staff ${STAFF} does not exist.`, Code: 'StaffMemberNotFound' } }, { status: 400 });
    const result = await assign(site, { active: true });
    expect(result).toMatchObject({ success: false, outcome: 'refused' });
    expect(result.message).toContain('staff member does not exist');
    expect(site.posts).toEqual([]);
  });

  it('a sign-in failure keeps its own message', async () => {
    mindbodyAuth.getAuthHeaders = async () => { throw new MindbodyAuthError('sign in first'); };
    expect((await assign(new FakeSite(), { active: true })).message).toContain('sign in first');
  });

  it('is stopped by the outbound guard in read-only mode', async () => {
    const site = new FakeSite();
    const result = await assign(site, { active: true, timeLength: 60 }, new SimpleCache(), clientFor(site, true));
    expect(result).toMatchObject({ success: false, outcome: 'refused' });
    expect(result.message).toContain('MCP_READ_ONLY is active');
    expect(site.posts).toEqual([]);
  });

  it('clears cached reads after a write and keeps them when nothing was written', async () => {
    const site = new FakeSite();
    const cache = new SimpleCache();
    cache.set('bookable', 'old');
    await assign(site, { active: true }, cache);
    expect(cache.get<string>('bookable')).toBe('old');
    await assign(site, { active: true, timeLength: 60 }, cache);
    expect(cache.get<string>('bookable')).toBeNull();
  });
});
