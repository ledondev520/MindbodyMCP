import { afterAll, afterEach, beforeAll, describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { mindbodyAuth, MindbodyAuthError } from '../src/api/auth.js';
import { MindbodyApiClient } from '../src/api/client.js';
import { getStaffSessionTypesTool, type StaffSessionTypeKind } from '../src/tools/staffSessionTypes.js';
import { SpecValidatingClient } from './spec-validating-client.js';

const spec = JSON.parse(readFileSync(resolve(__dirname, '../docs/openapi.json'), 'utf-8'));

const HAIRCUT = {
  StaffId: 4,
  Type: 'Appointment',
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
const YOGA = { ...HAIRCUT, Id: 10, Name: 'Yoga', Type: 'Class' };

const page = (rows: unknown[]) => ({
  StaffSessionTypes: rows,
  PaginationResponse: { RequestedLimit: 200, RequestedOffset: 0, PageSize: rows.length, TotalResults: rows.length },
});

describe('getStaffSessionTypesTool', () => {
  it("returns the staff member's own lengths and never the pay rate", async () => {
    const result = await getStaffSessionTypesTool(4, undefined, undefined, undefined, new SpecValidatingClient(spec, page([HAIRCUT])));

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

  it('reads every page', async () => {
    const rows = Array.from({ length: 450 }, (_, index) => ({ ...HAIRCUT, Id: index + 1 }));
    const result = await getStaffSessionTypesTool(4, undefined, undefined, undefined, new SpecValidatingClient(spec, page(rows)));
    expect(result.sessionTypes.map((row) => row.id)).toEqual(rows.map((row) => row.Id));
    expect(result.totalSessionTypes).toBe(450);
  });

  it('filters by type after the read and counts only the matching rows', async () => {
    const client = new SpecValidatingClient(spec, page([HAIRCUT, YOGA]));
    const appointments = await getStaffSessionTypesTool(4, 'Appointment', undefined, undefined, client);
    expect(appointments.sessionTypes.map((row) => row.id)).toEqual([9]);
    expect(appointments.totalSessionTypes).toBe(1);

    const media = await getStaffSessionTypesTool(4, 'Media', undefined, undefined, client);
    expect(media.sessionTypes).toEqual([]);
    expect(media.note, 'rows were returned, so the permission is not in doubt').toBeUndefined();
  });

  it('an empty answer names the permission instead of passing for proof that nothing is assigned', async () => {
    const result = await getStaffSessionTypesTool(4, undefined, undefined, undefined, new SpecValidatingClient(spec, page([])));
    expect(result.totalSessionTypes).toBe(0);
    expect(result.note).toContain('ManageStaffPayRates');
  });

  it('refuses a missing or invalid staffId and an unknown type before any request', async () => {
    const client = new SpecValidatingClient(spec, page([HAIRCUT]));
    for (const staffId of [undefined, 0, -4, 1.5, Number.NaN, '4']) {
      await expect(getStaffSessionTypesTool(staffId as number, undefined, undefined, undefined, client)).rejects.toThrow('staffId is required');
    }
    await expect(
      getStaffSessionTypesTool(4, 'appointment' as StaffSessionTypeKind, undefined, undefined, client)
    ).rejects.toThrow('type must be one of');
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
    getStaffSessionTypesTool(4, undefined, undefined, undefined, client).then(
      () => { throw new Error('expected the tool to fail'); },
      (error: Error) => error.message
    );

  for (const status of [401, 403]) {
    it(`a ${status} names the ManageStaffPayRates permission and keeps Mindbody's answer`, async () => {
      const refusal = { Error: { Message: 'Staff member lacks access', Code: 'DeniedAccess' } };
      const message = await messageOf(clientAnswering(() => Response.json(refusal, { status })));
      expect(message).toContain(`HTTP ${status}`);
      expect(message).toContain('ManageStaffPayRates');
      expect(message).toContain('Staff member lacks access (Code: DeniedAccess)');
    });
  }

  it('a refusal without a Mindbody error body names the permission too', async () => {
    const message = await messageOf(clientAnswering(() => new Response('', { status: 403, statusText: 'Forbidden' })));
    expect(message).toContain('ManageStaffPayRates');
  });

  it('other failures are not blamed on the permission', async () => {
    const invalid = { Error: { Message: 'Bad staff', Code: 'InvalidParameter' } };
    expect(await messageOf(clientAnswering(() => Response.json(invalid, { status: 400 })))).toBe(
      'Mindbody API Error: Bad staff (Code: InvalidParameter)'
    );
  });

  it('a sign-in failure keeps its own message', async () => {
    mindbodyAuth.getAuthHeaders = async () => {
      throw new MindbodyAuthError('sign in first');
    };
    expect(await messageOf(clientAnswering(() => Response.json(page([]))))).toBe('sign in first');
  });
});
