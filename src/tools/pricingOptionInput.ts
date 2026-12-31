import type { UpdatePricingOptionRequest } from '../types/mindbody.js';
import { nonBooleanFlagRefusal } from '../utils/booleanFlags.js';

const LONGEST_NAME_THE_REQUEST_CAN_CARRY = 100;

export interface PricingOptionFields {
  name?: string;
  price?: number;
  onlinePrice?: number;
  sellOnline?: boolean;
  discontinued?: boolean;
}

export interface UpdatePricingOptionInput extends PricingOptionFields {
  pricingOptionId: number;
  currentPrice?: number;
  currentOnlinePrice?: number;
}

export type ChangeableField = keyof PricingOptionFields;

export const WIRE_FIELD = {
  name: 'Name',
  price: 'Price',
  onlinePrice: 'OnlinePrice',
  sellOnline: 'SellOnline',
  discontinued: 'Discontinued',
} as const satisfies Record<ChangeableField, keyof UpdatePricingOptionRequest>;

const CHANGEABLE_FIELDS = Object.keys(WIRE_FIELD) as ChangeableField[];

const ACCEPTED_ARGUMENTS: ReadonlySet<string> = new Set(['pricingOptionId', 'currentPrice', 'currentOnlinePrice', ...CHANGEABLE_FIELDS]);

export const requestedFields = (input: UpdatePricingOptionInput): ChangeableField[] =>
  CHANGEABLE_FIELDS.filter((field) => input[field] !== undefined);

export const isPositiveWholeNumber = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) > 0;

function unknownArgumentRefusal(input: object): string | undefined {
  const unknown = Object.keys(input).filter((argument) => !ACCEPTED_ARGUMENTS.has(argument));
  if (unknown.includes('test')) return 'updatePricingOption has no dry run, so test cannot be given';
  return unknown.length > 0 ? `${unknown.join(', ')} is not an argument of updatePricingOption` : undefined;
}

function nameRefusal(name: unknown): string | undefined {
  if (name === undefined) return undefined;
  if (typeof name !== 'string' || name.trim() === '') return 'name must not be blank';
  return name.length > LONGEST_NAME_THE_REQUEST_CAN_CARRY
    ? `name must be at most ${LONGEST_NAME_THE_REQUEST_CAN_CARRY} characters`
    : undefined;
}

function priceRefusal(label: string, price: unknown): string | undefined {
  if (price === undefined) return undefined;
  if (typeof price !== 'number' || !Number.isFinite(price) || price < 0) {
    return `${label} ${JSON.stringify(price)} is not a number of 0 or more`;
  }
  return Number(price.toFixed(2)) === price ? undefined : `${label} ${price} has more than two decimals`;
}

function currentPriceRefusal(label: string, wanted: unknown, currentLabel: string, current: unknown): string | undefined {
  return wanted !== undefined && current === undefined
    ? `changing ${label} needs ${currentLabel}, the price you believe is current`
    : priceRefusal(currentLabel, current);
}

export function inputRefusal(input: UpdatePricingOptionInput): string | undefined {
  const unknownArgument = unknownArgumentRefusal(input);
  if (unknownArgument) return unknownArgument;
  if (!isPositiveWholeNumber(input.pricingOptionId)) return 'pricingOptionId must be a positive whole number';
  if (requestedFields(input).length === 0) return `give at least one of ${CHANGEABLE_FIELDS.join(', ')} to change`;
  return (
    nameRefusal(input.name) ??
    priceRefusal('price', input.price) ??
    priceRefusal('onlinePrice', input.onlinePrice) ??
    nonBooleanFlagRefusal({ sellOnline: input.sellOnline, discontinued: input.discontinued }) ??
    currentPriceRefusal('price', input.price, 'currentPrice', input.currentPrice) ??
    currentPriceRefusal('onlinePrice', input.onlinePrice, 'currentOnlinePrice', input.currentOnlinePrice)
  );
}

export function requestBody(productId: number, input: UpdatePricingOptionInput): UpdatePricingOptionRequest {
  const changes = requestedFields(input).map((field) => [WIRE_FIELD[field], input[field]]);
  return { ProductId: productId, ...Object.fromEntries(changes) };
}
