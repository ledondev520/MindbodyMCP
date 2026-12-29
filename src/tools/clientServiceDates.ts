import { mindbodyClient, type IMindbodyClient } from '../api/client.js';
import { UnknownWriteOutcomeError } from '../api/unknownWriteOutcomeError.js';
import { classCache, SimpleCache } from '../cache/index.js';
import type { UpdateClientServiceRequest, UpdateClientServiceResponse } from '../types/mindbody.js';
import { nonBooleanFlagRefusal } from '../utils/booleanFlags.js';
import { getDateOnly } from '../utils/dates.js';
import { errorMessage } from '../utils/errors.js';
import { isCalendarDate } from '../utils/siteLocalDateTime.js';
import { getClientCompleteInfoTool } from './clientCompleteInfo.js';

const START_DATE_THAT_INCLUDES_EXPIRED_PURCHASES = '2000-01-01';
const LARGEST_SERVICE_ID_THE_REQUEST_CAN_CARRY = 2_147_483_647;

export interface ServiceDates {
  activeDate?: string;
  expirationDate?: string;
}

export interface UpdateClientServiceInput extends ServiceDates {
  clientId: string;
  serviceId: number;
  test?: boolean;
}

export interface UpdateClientServiceResult {
  success: boolean;
  dryRun?: true;
  accepted?: true;
  serviceId?: number;
  serviceName?: string;
  before?: ServiceDates;
  after?: ServiceDates;
  message: string;
}

interface PurchasedService extends ServiceDates {
  name?: string;
}

function dateRefusal(name: string, value: unknown): string | undefined {
  if (value === undefined || isCalendarDate(value)) return undefined;
  return `${name} ${JSON.stringify(value)} is not a valid YYYY-MM-DD date`;
}

function expiresBeforeActive(dates: ServiceDates): string | undefined {
  if (!dates.activeDate || !dates.expirationDate) return undefined;
  const activeDay = getDateOnly(dates.activeDate);
  const expirationDay = getDateOnly(dates.expirationDate);
  return expirationDay < activeDay
    ? `expirationDate ${expirationDay} is before the active date ${activeDay}`
    : undefined;
}

function expiresBeforeCurrentActive(input: UpdateClientServiceInput, before: ServiceDates): string | undefined {
  if (input.activeDate !== undefined) return undefined;
  return expiresBeforeActive({ activeDate: before.activeDate, expirationDate: input.expirationDate });
}

function identityRefusal(clientId: unknown, serviceId: unknown): string | undefined {
  if (typeof clientId !== 'string' || clientId.trim() === '') return 'clientId is required';
  const usable = Number.isInteger(serviceId) && Number(serviceId) > 0 && Number(serviceId) <= LARGEST_SERVICE_ID_THE_REQUEST_CAN_CARRY;
  return usable ? undefined : `serviceId must be a positive integer no larger than ${LARGEST_SERVICE_ID_THE_REQUEST_CAN_CARRY}`;
}

function inputRefusal({ clientId, serviceId, activeDate, expirationDate, test }: UpdateClientServiceInput): string | undefined {
  const neitherDate = activeDate === undefined && expirationDate === undefined;
  return (
    identityRefusal(clientId, serviceId) ??
    (neitherDate ? 'give activeDate, expirationDate or both' : undefined) ??
    dateRefusal('activeDate', activeDate) ??
    dateRefusal('expirationDate', expirationDate) ??
    expiresBeforeActive({ activeDate, expirationDate }) ??
    nonBooleanFlagRefusal({ test })
  );
}

async function readPurchase(
  clientId: string,
  serviceId: number,
  client: IMindbodyClient,
  cache: SimpleCache
): Promise<PurchasedService | undefined> {
  const { services } = await getClientCompleteInfoTool(
    clientId,
    { requiredClientData: ['Services'], startDate: START_DATE_THAT_INCLUDES_EXPIRED_PURCHASES },
    client,
    cache
  );
  return services.find((service) => Number(service.id) === serviceId);
}

const datesOf = ({ activeDate, expirationDate }: ServiceDates): ServiceDates => ({ activeDate, expirationDate });

function requestBody(input: UpdateClientServiceInput): UpdateClientServiceRequest {
  return {
    ServiceId: input.serviceId,
    ...(input.activeDate !== undefined ? { ActiveDate: `${input.activeDate}T00:00:00` } : {}),
    ...(input.expirationDate !== undefined ? { ExpirationDate: `${input.expirationDate}T00:00:00` } : {}),
    ...(input.test === true ? { Test: true } : {}),
  };
}

const dayOrNone = (stamp: string | undefined): string => (stamp ? getDateOnly(stamp) : 'none');

function differences(expected: ServiceDates, actual: ServiceDates): string[] {
  return (['activeDate', 'expirationDate'] as const)
    .filter((field) => field in expected && dayOrNone(expected[field]) !== dayOrNone(actual[field]))
    .map((field) => `${field} is ${dayOrNone(actual[field])}, not ${dayOrNone(expected[field])}`);
}

function datesExpectedAfter(input: UpdateClientServiceInput, before: ServiceDates): ServiceDates {
  if (input.test === true) return before;
  if (input.activeDate === undefined) return { activeDate: before.activeDate, expirationDate: input.expirationDate };
  if (input.expirationDate === undefined) return { activeDate: input.activeDate };
  return { activeDate: input.activeDate, expirationDate: input.expirationDate };
}

function mismatchMessage(input: UpdateClientServiceInput, found: string[]): string {
  if (input.test === true) {
    return `This was a dry run, but the purchase's dates changed on a fresh read: ${found.join('; ')}. Check the purchase in Mindbody.`;
  }
  const twoCalls =
    input.activeDate !== undefined && input.expirationDate !== undefined
      ? ' To set both dates, call once with activeDate only, then once with expirationDate only.'
      : '';
  return `Mindbody accepted the change, but a fresh read does not show the expected dates: ${found.join('; ')}. Check the purchase in Mindbody before trying again.${twoCalls}`;
}

type Known = Pick<UpdateClientServiceResult, 'serviceId' | 'serviceName' | 'accepted' | 'dryRun'> & { before: ServiceDates };

const failed = (message: string, known?: Known): UpdateClientServiceResult => ({ success: false, ...known, message });

type Lookup = { found: true; purchase: PurchasedService } | { found: false; reason: string };

async function findPurchase(input: UpdateClientServiceInput, client: IMindbodyClient, cache: SimpleCache): Promise<Lookup> {
  try {
    const purchase = await readPurchase(input.clientId, input.serviceId, client, cache);
    if (purchase) return { found: true, purchase };
    return { found: false, reason: `Purchased service ${input.serviceId} was not found for this client` };
  } catch (error: unknown) {
    return { found: false, reason: `Could not read the client's purchased services (${errorMessage(error)})` };
  }
}

function answeredForAnotherPurchase(response: UpdateClientServiceResponse, serviceId: number): string | undefined {
  const answeredId = response?.ClientService?.Id;
  if (answeredId === undefined || answeredId === null || Number(answeredId) === serviceId) return undefined;
  return `Mindbody answered for purchase ${answeredId}, not ${serviceId}, so a different record may have been changed. Check both in Mindbody and do not repeat the call.`;
}

async function resultOfAnswer(
  input: UpdateClientServiceInput,
  response: UpdateClientServiceResponse,
  known: Known,
  client: IMindbodyClient,
  cache: SimpleCache
): Promise<UpdateClientServiceResult> {
  const accepted: Known = { ...known, accepted: true, ...(input.test === true ? { dryRun: true } : {}) };
  const wrongPurchase = answeredForAnotherPurchase(response, input.serviceId);
  const actionFailed = response?.ClientService?.Action === 'Failed';
  if (wrongPurchase) return failed(wrongPurchase, actionFailed ? known : accepted);
  if (actionFailed) {
    return failed('Mindbody answered Action: Failed for this purchase. Check its dates in Mindbody before trying again.', known);
  }
  return confirmDates(input, accepted, client, cache);
}

async function confirmDates(
  input: UpdateClientServiceInput,
  known: Known,
  client: IMindbodyClient,
  cache: SimpleCache
): Promise<UpdateClientServiceResult> {
  const lookup = await findPurchase(input, client, cache);
  if (lookup.found === false) {
    return failed(
      `Mindbody accepted the request, but its dates are not confirmed. ${lookup.reason}. Check the purchase before trying again.`,
      known
    );
  }
  const after = datesOf(lookup.purchase);
  const found = differences(datesExpectedAfter(input, known.before), after);
  if (found.length > 0) return { ...failed(mismatchMessage(input, found), known), after };
  const message =
    input.test === true
      ? 'Dry run: Mindbody accepted the request, and a fresh read shows the dates unchanged. Repeat without test to change them.'
      : `Purchased service ${input.serviceId} is now active from ${dayOrNone(after.activeDate)} and expires ${dayOrNone(after.expirationDate)}`;
  return { success: true, ...known, after, message };
}

export async function updateClientServiceTool(
  input: UpdateClientServiceInput,
  client: IMindbodyClient = mindbodyClient,
  cache: SimpleCache = classCache
): Promise<UpdateClientServiceResult> {
  const refusal = inputRefusal(input);
  if (refusal) return failed(`${refusal}; nothing was changed`);

  const lookup = await findPurchase(input, client, cache);
  if (lookup.found === false) return failed(`${lookup.reason}; nothing was changed`);
  const known: Known = { serviceId: input.serviceId, serviceName: lookup.purchase.name, before: datesOf(lookup.purchase) };

  const conflict = expiresBeforeCurrentActive(input, known.before);
  if (conflict) return failed(`${conflict}; nothing was changed`, known);

  let response: UpdateClientServiceResponse;
  try {
    response = await client.post<UpdateClientServiceResponse>('/client/updateclientservice', requestBody(input));
  } catch (error: unknown) {
    const reason = errorMessage(error, 'Failed to update the purchased service');
    return failed(error instanceof UnknownWriteOutcomeError ? `The outcome is unknown. ${reason}` : reason, known);
  } finally {
    cache.clear();
  }

  return resultOfAnswer(input, response, known, client, cache);
}
