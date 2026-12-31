import { MindbodyAuthError } from '../api/auth.js';
import { ReadOnlyModeError } from '../readOnly.js';
import { errorMessage } from '../utils/errors.js';

export const PAY_RATE_PERMISSION = 'ManageStaffPayRates';

const REFUSED_ACCESS = /ManageStaffPayRates|\(Code: DeniedAccess\)/i;
const UNKNOWN_STAFF = /\(Code: StaffMemberNotFound\)/;
const STATUS_WITHOUT_ERROR_BODY = /^(?:API Error: |Mindbody Auth Error \()(\d{3})\b/;
const MAY_HOLD_PAY = /\p{N}|pay|rate|amount|percent|flat|wage|salary|commission/iu;

const needsPermission = `This needs a signed-in Mindbody user with the ${PAY_RATE_PERMISSION} permission`;

export function errorMessageWithoutPay(error: unknown): string {
  if (error instanceof MindbodyAuthError || error instanceof ReadOnlyModeError) return error.message;

  const message = errorMessage(error);
  if (REFUSED_ACCESS.test(message)) return `Mindbody refused access. ${needsPermission}`;

  if (UNKNOWN_STAFF.test(message)) return 'Mindbody says this staff member does not exist';

  const status = STATUS_WITHOUT_ERROR_BODY.exec(message)?.[1];
  if (status === '401' || status === '403') return `Mindbody refused access (HTTP ${status}). ${needsPermission}`;
  if (status) return `Mindbody answered HTTP ${status}`;

  return MAY_HOLD_PAY.test(message) ? 'The error details are withheld because they could contain pay' : message;
}
