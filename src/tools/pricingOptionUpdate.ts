import { mindbodyClient, type IMindbodyClient } from '../api/client.js';
import { UnknownWriteOutcomeError } from '../api/unknownWriteOutcomeError.js';
import { classCache, SimpleCache } from '../cache/index.js';
import type { PricingOptionRow } from '../types/mindbody.js';
import { errorMessage } from '../utils/errors.js';
import {
  inputRefusal,
  WIRE_FIELD,
  requestBody,
  requestedFields,
  type PricingOptionFields,
  type UpdatePricingOptionInput,
} from './pricingOptionInput.js';
import {
  changesOutsideTheRequest,
  currentPriceMismatch,
  differingFields,
  fieldsOf,
  findByListedId,
  findByProductId,
  membershipRestrictionRefusal,
  newPriceGapWarning,
  type FieldChange,
} from './pricingOptionRow.js';

export type { UpdatePricingOptionInput } from './pricingOptionInput.js';

export interface UpdatePricingOptionResult {
  success: boolean;
  accepted?: true;
  unchanged?: true;
  pricingOptionId?: number;
  productId?: number;
  pricingOptionName?: string;
  before?: PricingOptionFields;
  after?: PricingOptionFields;
  otherChanges?: FieldChange[];
  warning?: string;
  message: string;
}

type Known = Pick<UpdatePricingOptionResult, 'accepted' | 'pricingOptionId' | 'productId' | 'pricingOptionName' | 'before'>;

const HOW_TO_CHECK =
  'Check the name and prices with getServices before trying again. ' +
  'getServices does not show the sell-online setting and may leave out a discontinued option, so check those in the Mindbody web admin.';

const failed = (message: string, known?: Known): UpdatePricingOptionResult => ({ success: false, ...known, message });

const shown = (value: unknown): string => (value === undefined ? 'not set' : JSON.stringify(value));

function mismatchMessage(input: UpdatePricingOptionInput, after: PricingOptionRow, otherChanges: FieldChange[]): string {
  const wrong = differingFields(input, after).map(
    (field) => `${field} is ${shown(after[WIRE_FIELD[field]])}, not ${shown(input[field])}`
  );
  const others = otherChanges.map(({ field, before, after: now }) => `${field}, which was not requested, went from ${shown(before)} to ${shown(now)}`);
  const taxNote =
    input.price !== undefined && otherChanges.some(({ field }) => field === 'TaxIncluded')
      ? ' TaxIncluded is the tax inside the price, so it may simply have followed the new price.'
      : '';
  return (
    `Mindbody accepted the change, but a fresh read is not as expected: ${[...wrong, ...others].join('; ')}.${taxNote} ` +
    'Check the pricing option in the Mindbody web admin before trying again.'
  );
}

function unconfirmedMessage(input: UpdatePricingOptionInput, reason: string, missing: boolean): string {
  const expected =
    missing && input.discontinued === true
      ? ' This may be expected: Mindbody may leave discontinued options out of the list.'
      : '';
  return `Mindbody accepted the change, but it is not confirmed. ${reason}.${expected} ${HOW_TO_CHECK}`;
}

async function confirmChange(
  input: UpdatePricingOptionInput,
  before: PricingOptionRow,
  productId: number,
  known: Known,
  client: IMindbodyClient
): Promise<UpdatePricingOptionResult> {
  const lookup = await findByProductId(productId, client);
  if (lookup.found === false) return failed(unconfirmedMessage(input, lookup.reason, lookup.missing), known);

  const otherChanges = changesOutsideTheRequest(input, before, lookup.row);
  const warning = newPriceGapWarning(before, lookup.row);
  const observed = {
    ...known,
    after: fieldsOf(lookup.row, requestedFields(input)),
    ...(otherChanges.length > 0 ? { otherChanges } : {}),
    ...(warning ? { warning } : {}),
  };
  if (differingFields(input, lookup.row).length > 0 || otherChanges.length > 0) {
    return { success: false, ...observed, message: mismatchMessage(input, lookup.row, otherChanges) };
  }
  return {
    success: true,
    ...observed,
    message: `Pricing option ${input.pricingOptionId} was changed, and a fresh read shows the new values and no other change.`,
  };
}

export async function updatePricingOptionTool(
  input: UpdatePricingOptionInput,
  client: IMindbodyClient = mindbodyClient,
  cache: SimpleCache = classCache
): Promise<UpdatePricingOptionResult> {
  const refusal = inputRefusal(input);
  if (refusal) return failed(`${refusal}; nothing was changed`);

  const lookup = await findByListedId(input.pricingOptionId, client);
  if (lookup.found === false) return failed(`${lookup.reason}; nothing was changed`);
  const { row, productId } = lookup;
  const known: Known = {
    pricingOptionId: input.pricingOptionId,
    productId,
    pricingOptionName: row.Name,
    before: fieldsOf(row, requestedFields(input)),
  };

  const conflict = membershipRestrictionRefusal(row) ?? currentPriceMismatch(input, row);
  if (conflict) return failed(`${conflict}; nothing was changed`, known);
  if (differingFields(input, row).length === 0) {
    return { success: true, unchanged: true, ...known, message: 'The pricing option already has these values, so no update was sent to Mindbody.' };
  }

  try {
    await client.post<unknown>('/pricingoption/updatepricingoption', requestBody(productId, input));
  } catch (error: unknown) {
    const reason = errorMessage(error, 'Failed to update the pricing option');
    return failed(
      error instanceof UnknownWriteOutcomeError
        ? `The outcome is unknown: the change may or may not have been saved. ${reason} ${HOW_TO_CHECK}`
        : `The change was refused: ${reason}`,
      known
    );
  } finally {
    cache.clear();
  }

  return confirmChange(input, row, productId, { ...known, accepted: true }, client);
}
