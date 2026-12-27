import { DEFAULT_PAGE_SIZE, LONG_READ_PAGES_AHEAD, fetchAllPages, mindbodyClient, type IMindbodyClient } from '../api/client.js';
import { classCache, SimpleCache } from '../cache/index.js';
import { Sale } from '../types/mindbody.js';
import { fetchStaffAppointments } from '../utils/appointmentWindows.js';
import { fetchClientsByIds } from '../utils/clientBatch.js';
import { addDays, explicitDateRange } from '../utils/dates.js';
import { errorMessage } from '../utils/errors.js';
import { creditServiceLines, type CompletedVisit, type ServiceCredit, type ServiceLine } from '../utils/serviceCredit.js';
import { resolveReadTimeZone, siteDateString } from '../utils/siteTime.js';
import { sessionTypeNames, staffNames } from './lookups.js';

export interface TopClientsOptions {
  startDate?: string;
  endDate?: string;
  staffLimit?: number;
  clientsPerStaff?: number;
  staffIds?: number[];
  excludeClientIds?: string[];
  excludeDescriptions?: string[];
}

export const DEFAULT_STAFF_LIMIT = 12;
export const DEFAULT_CLIENTS_PER_STAFF = 5;
export const MAX_STAFF_LIMIT = 100;
export const MAX_CLIENTS_PER_STAFF = 50;

const NOT_A_SERVICE = ['tip', 'account balance adjustment'];
const NOT_A_SERVICE_FRAGMENTS = ['gift card', 'account payment', 'late fee', 'shipping fee'];
const DONE = new Set(['Completed', 'Arrived']);

function assertCount(name: string, value: number, max: number): void {
  if (!Number.isInteger(value) || value < 1 || value > max) {
    throw new Error(`${name} must be a whole number from 1 to ${max}, got ${JSON.stringify(value)}`);
  }
}

async function dateRange(options: TopClientsOptions, client: IMindbodyClient, cache: SimpleCache, now: Date) {
  const explicit = explicitDateRange(options.startDate, options.endDate);
  if (explicit) return explicit;
  const today = siteDateString(now, await resolveReadTimeZone(client, cache));
  return { start: addDays(today, -364), end: today };
}

const cents = (amount: number) => Math.round(amount * 100) / 100;

function addTo<K>(totals: Map<K, number>, key: K, amount: number): void {
  totals.set(key, cents((totals.get(key) ?? 0) + amount));
}

function completedVisits(rows: any[], sessionNames: ReadonlyMap<number, string>): CompletedVisit[] {
  return rows.flatMap((row) => {
    if (!DONE.has(row.Status) || !row.ClientId || !row.StartDateTime) return [];
    return [{
      clientId: String(row.ClientId),
      day: String(row.StartDateTime).slice(0, 10),
      staffId: row.StaffId ?? row.Staff?.Id ?? undefined,
      sessionTypeId: row.SessionTypeId ?? undefined,
      sessionTypeName: sessionNames.get(row.SessionTypeId) ?? '',
    }];
  });
}

function countedItems(sale: Sale, excludedFragments: string[]) {
  return (sale.PurchasedItems ?? [])
    .map((item) => ({ item, description: (item.Description ?? '').trim() }))
    .filter(({ item, description }) => {
      const text = description.toLowerCase();
      const charged = !item.Returned && cents(item.TotalAmount ?? 0) !== 0;
      return charged && !NOT_A_SERVICE.includes(text) && !excludedFragments.some((part) => text.includes(part));
    });
}

function splitSales(sales: Sale[], excludeDescriptions: string[] = []) {
  const excluded = [...NOT_A_SERVICE_FRAGMENTS, ...excludeDescriptions.map((text) => text.trim().toLowerCase()).filter(Boolean)];
  const services: ServiceLine[] = [];
  const withoutClient: ServiceLine[] = [];
  const products = new Map<string, number>();
  for (const sale of sales) {
    const clientId = String(sale.ClientId ?? '');
    const day = (sale.SaleDateTime ?? '').slice(0, 10);
    for (const { item, description } of countedItems(sale, excluded)) {
      const amount = cents(item.TotalAmount);
      if (item.IsService) (clientId ? services : withoutClient).push({ clientId, day, description, amount });
      else addTo(products, clientId, amount);
    }
  }
  return { services, withoutClient, products };
}

interface ClientSpend {
  clientId: string;
  spend: number;
  uncredited: number;
}

function spendByStaff({ credited, sharedDay }: ServiceCredit, excludedClients: ReadonlySet<string>): Map<number, ClientSpend[]> {
  const byStaff = new Map<number, Map<string, ClientSpend>>();
  const row = (staffId: number, clientId: string): ClientSpend => {
    const clients = byStaff.get(staffId) ?? new Map<string, ClientSpend>();
    byStaff.set(staffId, clients);
    const spend = clients.get(clientId) ?? { clientId, spend: 0, uncredited: 0 };
    clients.set(clientId, spend);
    return spend;
  };
  for (const line of credited) {
    const spend = row(line.staffId, line.clientId);
    spend.spend = cents(spend.spend + line.amount);
  }
  for (const line of sharedDay) {
    for (const staffId of line.possibleStaffIds) {
      const spend = row(staffId, line.clientId);
      spend.uncredited = cents(spend.uncredited + line.amount);
    }
  }
  return new Map([...byStaff].map(([staffId, clients]) => [
    staffId,
    [...clients.values()]
      .filter((client) => !excludedClients.has(client.clientId))
      .sort((a, b) => b.spend - a.spend || a.clientId.localeCompare(b.clientId)),
  ]));
}

function visitFacts(visits: CompletedVisit[]) {
  const daysWithStaff = new Map<string, Set<string>>();
  const lastVisit = new Map<string, string>();
  for (const { staffId, clientId, day } of visits) {
    const key = `${staffId}|${clientId}`;
    daysWithStaff.set(key, (daysWithStaff.get(key) ?? new Set<string>()).add(day));
    if (day > (lastVisit.get(clientId) ?? '')) lastVisit.set(clientId, day);
  }
  return { visitDays: (staffId: number, clientId: string) => daysWithStaff.get(`${staffId}|${clientId}`)?.size ?? 0, lastVisit };
}

async function clientNames(ids: string[], client: IMindbodyClient): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const { items } = await fetchClientsByIds<{ Id?: unknown; FirstName?: string; LastName?: string }>(client, {}, ids);
  return new Map(items.map((row) => [
    String(row.Id),
    [row.FirstName, row.LastName].map((part) => part?.trim()).filter(Boolean).join(' '),
  ]));
}

async function clientNamesOrWarning(ids: string[], client: IMindbodyClient): Promise<{ names: Map<string, string>; warning?: string }> {
  try {
    return { names: await clientNames(ids, client) };
  } catch (error) {
    return { names: new Map(), warning: `Client names could not be read (${errorMessage(error)}); the ranking itself is complete.` };
  }
}

const sumOf = (lines: ServiceLine[]) => cents(lines.reduce((sum, line) => sum + line.amount, 0));

function limitsOf({ staffLimit = DEFAULT_STAFF_LIMIT, clientsPerStaff = DEFAULT_CLIENTS_PER_STAFF }: TopClientsOptions) {
  assertCount('staffLimit', staffLimit, MAX_STAFF_LIMIT);
  assertCount('clientsPerStaff', clientsPerStaff, MAX_CLIENTS_PER_STAFF);
  return { staffLimit, clientsPerStaff };
}

function rankStaff(credit: ServiceCredit, options: TopClientsOptions) {
  const { staffLimit, clientsPerStaff } = limitsOf(options);
  const totals = new Map<number, number>(credit.sharedDay.flatMap((line) => line.possibleStaffIds.map((staffId): [number, number] => [staffId, 0])));
  for (const line of credit.credited) addTo(totals, line.staffId, line.amount);
  const wantedStaff = options.staffIds?.length ? new Set(options.staffIds) : undefined;
  const spend = spendByStaff(credit, new Set((options.excludeClientIds ?? []).map(String)));
  return [...totals]
    .filter(([staffId]) => !wantedStaff || wantedStaff.has(staffId))
    .sort((a, b) => b[1] - a[1] || a[0] - b[0])
    .slice(0, staffLimit)
    .map(([staffId, serviceTotal]) => {
      const clients = spend.get(staffId)!;
      const paying = clients.filter((row) => row.spend > 0);
      const top = paying.slice(0, clientsPerStaff);
      return { staffId, serviceTotal, payingClients: paying.length, top, couldAlsoQualify: nearMisses(clients, top, clientsPerStaff) };
    });
}

function nearMisses(clients: ClientSpend[], top: ClientSpend[], clientsPerStaff: number) {
  const cutOff = top.length === clientsPerStaff ? top[top.length - 1].spend : 0;
  return clients
    .filter((row) => !top.includes(row) && row.uncredited > 0 && cents(row.spend + row.uncredited) >= cutOff)
    .map((row) => ({ clientId: row.clientId, serviceSpend: cents(row.spend), uncreditedSpend: cents(row.uncredited) }));
}

const sizeOf = (lines: ServiceLine[]) => lines.reduce((sum, line) => sum + Math.abs(line.amount), 0);

function coverageOf(services: ServiceLine[], withoutClient: ServiceLine[], credit: ServiceCredit) {
  const all = [...services, ...withoutClient];
  return {
    scope: 'all team members and clients' as const,
    serviceTotal: sumOf(all),
    creditedTotal: sumOf(credit.credited),
    creditedPercent: all.length ? Math.round((sizeOf(credit.credited) / sizeOf(all)) * 1000) / 10 : 0,
    uncreditedSharedDay: sumOf(credit.sharedDay),
    uncreditedNoVisitThatDay: sumOf(credit.noVisitDay),
    uncreditedNoClientOnSale: sumOf(withoutClient),
  };
}

async function readSalesAndVisits(start: string, end: string, client: IMindbodyClient, cache: SimpleCache) {
  const [{ items: sales }, { items: appointments }, sessionNames] = await Promise.all([
    fetchAllPages<Sale>(
      client,
      '/sale/sales',
      { StartSaleDateTime: `${start}T00:00:00`, EndSaleDateTime: `${end}T23:59:59` },
      'Sales',
      DEFAULT_PAGE_SIZE,
      { ignoreTotalResults: true, pagesAhead: LONG_READ_PAGES_AHEAD }
    ),
    fetchStaffAppointments(client, { StartDate: start, EndDate: end }),
    sessionTypeNames(client, cache),
  ]);
  const visits = completedVisits(appointments, sessionNames);
  if (visits.length > 0 && sessionNames.size === 0) {
    throw new Error('Could not read the service names (GET /site/sessiontypes), so sales on shared days cannot be credited reliably. Try again.');
  }
  return { sales, visits };
}

export async function getTopClientsByStaffTool(
  options: TopClientsOptions = {},
  client: IMindbodyClient = mindbodyClient,
  cache: SimpleCache = classCache,
  now: Date = new Date()
) {
  limitsOf(options);
  const { start, end } = await dateRange(options, client, cache, now);
  const [{ sales, visits }, namesOfStaff] = await Promise.all([
    readSalesAndVisits(start, end, client, cache),
    staffNames(client, cache),
  ]);
  const { services, withoutClient, products } = splitSales(sales, options.excludeDescriptions);
  const credit = creditServiceLines(visits, services);
  const { visitDays, lastVisit } = visitFacts(visits);
  const siteSpend = new Map<string, number>();
  for (const line of services) addTo(siteSpend, line.clientId, line.amount);
  const ranked = rankStaff(credit, options);
  const { names, warning } = await clientNamesOrWarning([...new Set(ranked.flatMap(({ top }) => top.map((row) => row.clientId)))], client);

  return {
    startDate: start,
    endDate: end,
    staff: ranked.map(({ staffId, serviceTotal, payingClients, top, couldAlsoQualify }) => ({
      staffId,
      staffName: namesOfStaff.get(staffId),
      serviceTotal: cents(serviceTotal),
      payingClients,
      clients: top.map(({ clientId, spend }, index) => ({
        rank: index + 1,
        clientId,
        clientName: names.get(clientId) || undefined,
        serviceSpend: cents(spend),
        visitDays: visitDays(staffId, clientId),
        siteServiceSpend: cents(siteSpend.get(clientId) ?? 0),
        siteProductSpend: cents(products.get(clientId) ?? 0),
        lastVisit: lastVisit.get(clientId),
      })),
      couldAlsoQualify,
    })),
    coverage: coverageOf(services, withoutClient, credit),
    ...(warning ? { warning } : {}),
  };
}
