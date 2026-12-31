import { DEFAULT_PAGE_SIZE, fetchAllPages, type IMindbodyClient } from '../api/client.js';
import type { PricingOptionRow } from '../types/mindbody.js';
import { errorMessage } from '../utils/errors.js';
import {
  WIRE_FIELD,
  isPositiveWholeNumber,
  requestedFields,
  type ChangeableField,
  type PricingOptionFields,
  type UpdatePricingOptionInput,
} from './pricingOptionInput.js';

export interface FieldChange {
  field: string;
  before: unknown;
  after: unknown;
}

export type Lookup = { found: true; row: PricingOptionRow; productId: number } | { found: false; missing: boolean; reason: string };

function assertListsPricingOptions(page: { Services?: unknown } | null | undefined): void {
  if (!Array.isArray(page?.Services)) throw new Error('the reply holds no Services list');
}

async function readEveryPricingOption(client: IMindbodyClient): Promise<PricingOptionRow[]> {
  const { items } = await fetchAllPages<PricingOptionRow>(
    client,
    '/sale/services',
    { IncludeDiscontinued: true, IncludeSaleInContractOnly: true },
    'Services',
    DEFAULT_PAGE_SIZE,
    { onPage: assertListsPricingOptions }
  );
  return items;
}

const notUsable = (reason: string): Lookup => ({ found: false, missing: false, reason });

const couldNotCheck = (error: unknown): Lookup =>
  notUsable(`The pricing option could not be checked, because the list of pricing options could not be read (${errorMessage(error)})`);

const isListedAs = (id: unknown, pricingOptionId: number): boolean =>
  (typeof id === 'string' || typeof id === 'number') && Number(id) === pricingOptionId;

export async function findByListedId(pricingOptionId: number, client: IMindbodyClient): Promise<Lookup> {
  let rows: PricingOptionRow[];
  try {
    rows = await readEveryPricingOption(client);
  } catch (error: unknown) {
    return couldNotCheck(error);
  }
  const row = rows.find(({ Id }) => isListedAs(Id, pricingOptionId));
  if (!row) return { found: false, missing: true, reason: `Pricing option ${pricingOptionId} was not found` };

  const productId: unknown = row.ProductId;
  if (!isPositiveWholeNumber(productId)) {
    return notUsable(`Mindbody returned no usable ProductId for pricing option ${pricingOptionId}`);
  }
  const anotherOptionMayMatch = rows.some(
    (other) => other !== row && [other.Id, other.ProductId].some((id) => [pricingOptionId, productId].includes(Number(id)))
  );
  return anotherOptionMayMatch
    ? notUsable(`Another pricing option shares an ID with pricing option ${pricingOptionId}, so the wrong one could be changed`)
    : { found: true, row, productId };
}

export async function findByProductId(productId: number, client: IMindbodyClient): Promise<Lookup> {
  try {
    const matches = (await readEveryPricingOption(client)).filter((row) => row.ProductId === productId);
    if (matches.length === 1) return { found: true, row: matches[0], productId };
    return matches.length === 0
      ? { found: false, missing: true, reason: 'The pricing option is no longer in the list' }
      : notUsable('The list now holds the pricing option more than once');
  } catch (error: unknown) {
    return couldNotCheck(error);
  }
}

export function membershipRestrictionRefusal({ RestrictToMembershipIds: ids }: PricingOptionRow): string | undefined {
  if (ids === null || (Array.isArray(ids) && ids.length === 0)) return undefined;
  if (!Array.isArray(ids)) return 'Mindbody did not say whether this pricing option is restricted to certain memberships';
  return (
    `This pricing option is restricted to membership IDs ${ids.join(', ')}, and an update could remove that restriction. ` +
    'Change it in the Mindbody web admin'
  );
}

export function currentPriceMismatch(input: UpdatePricingOptionInput, row: PricingOptionRow): string | undefined {
  const mismatches = [
    { label: 'price', stated: input.currentPrice, actual: row.Price },
    { label: 'online price', stated: input.currentOnlinePrice, actual: row.OnlinePrice },
  ]
    .filter(({ stated, actual }) => stated !== undefined && stated !== actual)
    .map(({ label, stated, actual }) => `the ${label} in Mindbody is ${actual ?? 'not set'}, not ${stated}`);
  return mismatches.length > 0 ? mismatches.join('; ') : undefined;
}

export const fieldsOf = (row: PricingOptionRow, fields: ChangeableField[]): PricingOptionFields =>
  Object.fromEntries(fields.map((field) => [field, row[WIRE_FIELD[field]]]));

export const differingFields = (input: UpdatePricingOptionInput, row: PricingOptionRow): ChangeableField[] =>
  requestedFields(input).filter((field) => row[WIRE_FIELD[field]] !== input[field]);

const NOT_RETURNED = 'not returned by Mindbody';

const returnedValue = (row: PricingOptionRow, field: string): unknown => (row[field] === undefined ? NOT_RETURNED : row[field]);

const comparable = (value: unknown): string =>
  JSON.stringify(Array.isArray(value) ? value.map((entry) => JSON.stringify(entry)).sort() : value) ?? 'absent';

export function changesOutsideTheRequest(
  input: UpdatePricingOptionInput,
  before: PricingOptionRow,
  after: PricingOptionRow
): FieldChange[] {
  const requested = new Set<string>(requestedFields(input).map((field) => WIRE_FIELD[field]));
  return [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter((field) => !requested.has(field) && comparable(before[field]) !== comparable(after[field]))
    .map((field) => ({ field, before: returnedValue(before, field), after: returnedValue(after, field) }));
}

export function newPriceGapWarning(before: PricingOptionRow, after: PricingOptionRow): string | undefined {
  return before.Price === before.OnlinePrice && after.Price !== after.OnlinePrice
    ? `The price and the online price were both ${before.Price}. They now differ: price ${after.Price}, online price ${after.OnlinePrice ?? 'not set'}.`
    : undefined;
}
