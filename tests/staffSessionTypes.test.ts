import { afterAll, afterEach, beforeAll, describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { mindbodyAuth, MindbodyAuthError } from '../src/api/auth.js';
import { MindbodyApiClient, type IMindbodyClient } from '../src/api/client.js';
import { SimpleCache } from '../src/cache/index.js';
import { getStaffSessionTypesTool } from '../src/tools/staffSessionTypes.js';
import { SpecValidatingClient } from './spec-validating-client.js';

const spec = JSON.parse(readFileSync(resolve(__dirname, '../docs/openapi.json'), 'utf-8'));

const HAIRCUT = {
  StaffId: 4,
  Type: 'All',
  Id: 9,
  Name: 'Haircut',
  NumDeducted: 1,
  ProgramId: 3,
  Category: 'Hair',
  CategoryId: 11,
  Subcategory: 'Cuts',
  SubcategoryId: 12,
  TimeLength: 45,
  PrepTime: 5,
  FinishTime: 10,
  PayRateType: 'Flat',
  PayRateAmount: 987.65,
};

const page = (rows: unknown[]) => ({
  StaffSessionTypes: rows,
  PaginationResponse: { RequestedLimit: 200, RequestedOffset: 0, PageSize: rows.length, TotalResults: rows.length },
});

const programs = (rows: unknown[]) => ({
  Programs: rows,
  PaginationResponse: { RequestedLimit: 200, RequestedOffset: 0, PageSize: rows.length, TotalResults: rows.length },
});
const HAIR_PROGRAM = { Id: 3, Name: 'Hair', ScheduleType: 'Appointment' };

function clientWith(staffRows: unknown[], programRows: unknown[] = [HAIR_PROGRAM]) {
  const staffClient = new SpecValidatingClient(spec, page(staffRows));
  const programClient = new SpecValidatingClient(spec, programs(programRows));
  const requested: string[] = [];
  const client = Object.create(staffClient) as IMindbodyClient;
  client.get = ((url: string, config?: object) => {
    requested.push(url);
    return (url === '/site/programs' ? programClient : staffClient).get(url, config);
  }) as IMindbodyClient['get'];
  return { client, requested };
}

const readTypes = (client: IMindbodyClient, cache = new SimpleCache()) =>
  getStaffSessionTypesTool(4, undefined, undefined, client, cache);

describe('getStaffSessionTypesTool', () => {
  it("returns the staff member's own lengths and never the pay rate", async () => {
    const result = await readTypes(clientWith([HAIRCUT]).client);

    expect(result).toEqual({
      staffId: 4,
      sessionTypes: [
        {
          id: 9,
          name: 'Haircut',
          type: 'Appointment',
          timeLength: 45,
          prepTime: 5,
          finishTime: 10,
          numDeducted: 1,
          programId: 3,
          category: 'Hair',
          categoryId: 11,
          subcategory: 'Cuts',
          subcategoryId: 12,
        },
      ],
      totalSessionTypes: 1,
    });
    expect(JSON.stringify(result)).not.toMatch(/pay|987\.65/i);
  });

  it('keeps a null prep or finish time as null, not zero', async () => {
    const row = { ...HAIRCUT, PrepTime: null, FinishTime: null };
    const result = await readTypes(clientWith([row]).client);
    expect(result.sessionTypes[0]).toMatchObject({ prepTime: null, finishTime: null });
  });

  it('reads every page', async () => {
    const rows = Array.from({ length: 450 }, (_, index) => ({ ...HAIRCUT, Id: index + 1 }));
    const result = await readTypes(clientWith(rows).client);
    expect(result.sessionTypes.map((row) => row.id)).toEqual(rows.map((row) => row.Id));
    expect(result.totalSessionTypes).toBe(450);
  });

  it("replaces Mindbody's All with the schedule type of each row's own program", async () => {
    const { client } = clientWith(
      [HAIRCUT, { ...HAIRCUT, Id: 10, ProgramId: 5 }],
      [HAIR_PROGRAM, { Id: 5, Name: 'Yoga', ScheduleType: 'Class' }]
    );
    expect((await readTypes(client)).sessionTypes.map((row) => row.type)).toEqual(['Appointment', 'Class']);
  });

  it('keeps a specific type from Mindbody and does not read the programs', async () => {
    const { client, requested } = clientWith([{ ...HAIRCUT, Type: 'Resource' }]);
    expect((await readTypes(client)).sessionTypes[0].type).toBe('Resource');
    expect(requested).not.toContain('/site/programs');
  });

  it('leaves the type out, not All, when the program is not listed', async () => {
    const result = await readTypes(clientWith([HAIRCUT], []).client);
    expect(result.sessionTypes[0]).toMatchObject({ id: 9, type: undefined });
  });

  it('still returns the session types when the programs cannot be read, and tries them again next time', async () => {
    const { client } = clientWith([HAIRCUT]);
    const cache = new SimpleCache();
    const read = client.get;
    client.get = (async (url: string, config?: object) => {
      if (url === '/site/programs') throw new Error('programs are down');
      return read(url as never, config as never);
    }) as IMindbodyClient['get'];
    expect((await readTypes(client, cache)).sessionTypes[0]).toMatchObject({ id: 9, timeLength: 45, type: undefined });

    client.get = read;
    expect((await readTypes(client, cache)).sessionTypes[0].type).toBe('Appointment');
  });

  it('reads the programs once for calls that share a cache', async () => {
    const { client, requested } = clientWith([HAIRCUT]);
    const cache = new SimpleCache();
    await readTypes(client, cache);
    await readTypes(client, cache);
    expect(requested.filter((url) => url === '/site/programs')).toHaveLength(1);
  });

  it('returns an empty list when Mindbody has no rows', async () => {
    const result = await getStaffSessionTypesTool(4, undefined, undefined, new SpecValidatingClient(spec, page([])));
    expect(result).toEqual({ staffId: 4, sessionTypes: [], totalSessionTypes: 0 });
  });

  it('refuses a missing or invalid staffId before any request', async () => {
    const client = new SpecValidatingClient(spec, page([HAIRCUT]));
    for (const staffId of [undefined, 0, -4, 1.5, Number.NaN, '4']) {
      await expect(getStaffSessionTypesTool(staffId as number, undefined, undefined, client)).rejects.toThrow('staffId is required');
    }
  });
});

describe('getStaffSessionTypesTool over a real MindbodyApiClient', () => {
  const savedGetAuthHeaders = mindbodyAuth.getAuthHeaders;
  const servers: Array<{ stop(): void }> = [];

  beforeAll(() => {
    mindbodyAuth.getAuthHeaders = async () => ({ 'Api-Key': 'stub' });
  });
  afterEach(() => {
    mindbodyAuth.getAuthHeaders = async () => ({ 'Api-Key': 'stub' });
    for (const server of servers.splice(0)) server.stop();
  });
  afterAll(() => {
    mindbodyAuth.getAuthHeaders = savedGetAuthHeaders;
  });

  function clientAnswering(answer: () => Response) {
    const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: answer });
    servers.push(server);
    return new MindbodyApiClient({ apiUrl: `http://127.0.0.1:${server.port}`, retryDelayMs: 1 });
  }

  const messageOf = (client: MindbodyApiClient): Promise<string> =>
    getStaffSessionTypesTool(4, undefined, undefined, client).then(
      () => { throw new Error('expected the tool to fail'); },
      (error: Error) => error.message
    );

  it("passes on Mindbody's refusal of a user without ManageStaffPayRates, sent as a 400", async () => {
    const refusal = {
      Error: { Message: 'User needs to have ManageStaffPayRates permission.', Code: 'DeniedAccess', ReasonCode: null },
    };
    expect(await messageOf(clientAnswering(() => Response.json(refusal, { status: 400 })))).toBe(
      'Mindbody API Error: User needs to have ManageStaffPayRates permission. (Code: DeniedAccess)'
    );
  });

  it('a sign-in failure keeps its own message', async () => {
    mindbodyAuth.getAuthHeaders = async () => {
      throw new MindbodyAuthError('sign in first');
    };
    expect(await messageOf(clientAnswering(() => Response.json(page([]))))).toBe('sign in first');
  });
});
