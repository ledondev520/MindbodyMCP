import http from 'node:http';
import type { AddressInfo } from 'node:net';

type Row = Record<string, any>;

export interface FakeBookingSite {
  url: string;
  appointments: Row[];
  writes: Array<{ path: string; body: Row }>;
  failNextRealWrite: (status: number, applyFirst: boolean) => void;
  refuseDryRuns: (message: string) => void;
  stop: () => Promise<void>;
}

export const SITE_CLIENT = 'C-1';

export function appointmentRow(overrides: Row = {}): Row {
  return {
    Id: 501, ClientId: SITE_CLIENT, StaffId: 7, SessionTypeId: 30, LocationId: 1, Status: 'Booked', Notes: 'fringe only',
    Resources: [{ Id: 20, Name: 'Chair 8' }],
    StartDateTime: '2099-03-10T10:00:00', EndDateTime: '2099-03-10T11:00:00', ...overrides,
  };
}

const CATALOGUES: Record<string, { key: string; rows: Row[] }> = {
  '/site/sites': { key: 'Sites', rows: [{ Id: -99, Name: 'Fake', TimeZone: 'Asia/Hong_Kong' }] },
  '/site/locations': { key: 'Locations', rows: [{ Id: 1, Name: 'Main' }] },
  '/site/sessiontypes': { key: 'SessionTypes', rows: [
    { Id: 30, Name: 'Cut', DefaultTimeLength: 60, ResourceRequired: true },
    { Id: 31, Name: 'Colour', DefaultTimeLength: 90, ResourceRequired: true },
    { Id: 32, Name: 'Quick finish', DefaultTimeLength: 30, ResourceRequired: false },
  ] },
  '/site/resources': { key: 'Resources', rows: [{ Id: 20, Name: 'Chair 8' }, { Id: 21, Name: 'Chair 9 ( Bea Stylist/Cy) ' }] },
  '/staff/staff': { key: 'StaffMembers', rows: [{ Id: 7, Name: 'Ada Stylist' }, { Id: 8, Name: 'Bea Stylist' }] },
  '/client/clients': { key: 'Clients', rows: [{ Id: SITE_CLIENT, FirstName: 'Test', LastName: 'Client' }] },
};

const STATUS_AFTER: Record<string, string> = { confirm: 'Confirmed', unconfirm: 'Booked', cancel: 'Cancelled' };

const resourceRows = (ids: number[] = []): Row[] => CATALOGUES['/site/resources'].rows.filter(({ Id }) => ids.includes(Id));

const needsResource = (id: number): boolean => CATALOGUES['/site/sessiontypes'].rows.some((row) => row.Id === id && row.ResourceRequired);

async function readBody(req: http.IncomingMessage): Promise<Row> {
  let text = '';
  for await (const chunk of req) text += chunk;
  return text ? JSON.parse(text) : {};
}

function applyWrite(rows: Row[], path: string, body: Row): Row {
  if (path === '/appointment/addappointment') {
    const row = appointmentRow({ ...body, Id: 900 + rows.length, Notes: body.Notes ?? '', Resources: resourceRows(body.ResourceIds), EndDateTime: body.StartDateTime.replace(/T\d\d/, 'T23') });
    rows.push(row);
    return row;
  }
  const row = rows.find(({ Id }) => Id === body.AppointmentId)!;
  for (const key of ['StaffId', 'SessionTypeId', 'StartDateTime', 'EndDateTime', 'Notes']) {
    if (body[key] !== undefined) row[key] = body[key];
  }
  if (body.ResourceIds) row.Resources = resourceRows(body.ResourceIds);
  if (body.Execute) row.Status = STATUS_AFTER[body.Execute];
  return row;
}

export async function startFakeBookingSite(initial: Row[] = [appointmentRow()]): Promise<FakeBookingSite> {
  const appointments = initial;
  const writes: FakeBookingSite['writes'] = [];
  let failure: { status: number; applyFirst: boolean } | undefined;
  let dryRunRefusal: string | undefined;

  const matchingAppointments = (query: URLSearchParams): Row[] => {
    const ids = [...query.entries()].filter(([key]) => key.startsWith('AppointmentIds')).map(([, value]) => Number(value));
    return appointments.filter(
      (row) =>
        row.Status !== 'Cancelled' &&
        (query.get('ClientId') === null || row.ClientId === query.get('ClientId')) &&
        (ids.length === 0 || ids.includes(row.Id)) &&
        row.StartDateTime.slice(0, 10) >= query.get('StartDate')! &&
        (ids.length > 0 || row.StartDateTime.slice(0, 10) <= query.get('EndDate')!)
    );
  };

  const answerWrite = (path: string, body: Row): [number, unknown] => {
    writes.push({ path, body });
    if (path === '/appointment/addappointment' && needsResource(body.SessionTypeId) && !body.ResourceIds?.length) {
      return [400, { Error: { Code: 'InvalidResource', Message: 'Resource is required' } }];
    }
    if (body.Test === true && path === '/appointment/updateappointment' && body.Execute !== 'cancel') {
      return [200, { Appointment: applyWrite(appointments, path, body) }];
    }
    if (body.Test === true) {
      return dryRunRefusal ? [400, { Error: { Code: 'InvalidParameter', Message: dryRunRefusal } }] : [200, { Appointment: {} }];
    }
    if (failure) {
      const { status, applyFirst } = failure;
      failure = undefined;
      if (applyFirst) applyWrite(appointments, path, body);
      return [status, {}];
    }
    return [200, { Appointment: applyWrite(appointments, path, body) }];
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://fake');
    const list = (key: string, rows: Row[]): [number, unknown] => [
      200,
      { [key]: rows, PaginationResponse: { RequestedLimit: 200, RequestedOffset: 0, PageSize: rows.length, TotalResults: rows.length } },
    ];
    let answer: [number, unknown];
    if (req.method === 'POST') answer = answerWrite(url.pathname, await readBody(req));
    else if (url.pathname === '/appointment/staffappointments') answer = list('Appointments', matchingAppointments(url.searchParams));
    else answer = list(CATALOGUES[url.pathname].key, CATALOGUES[url.pathname].rows);
    res.writeHead(answer[0], { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(answer[1]));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    appointments,
    writes,
    failNextRealWrite: (status, applyFirst) => { failure = { status, applyFirst }; },
    refuseDryRuns: (message) => { dryRunRefusal = message; },
    stop: () => new Promise((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }),
  };
}
