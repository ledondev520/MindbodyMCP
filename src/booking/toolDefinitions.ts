import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import { MAX_CANCELLATIONS_PER_REQUEST } from '../tools/appointmentManagement.js';
import { CONFIRMATION_MINUTES } from './confirmations.js';
import { BOOKING_STATUS_ACTIONS } from './requests.js';

const TWO_STEPS =
  'Two steps. First call it without confirmationCode: nothing is saved, and the result is a preview with a confirmationCode. ' +
  'Show the preview to the person and wait for them to agree. Then call it again with the same details and the code. ' +
  'Never confirm without their agreement to that preview. No email is sent and no payment is taken. ' +
  'If the result does not say it was saved, do not repeat it: look with getStaffAppointments first.';

const annotations = { readOnlyHint: false, destructiveHint: true };
const confirmationCode = {
  type: 'string',
  description: `The code from the preview, valid once and for ${CONFIRMATION_MINUTES} minutes. Leave out to get a preview`,
};
const clientId = { type: 'string', description: 'Client ID' };
const id = (description: string) => ({ type: 'integer', minimum: 1, description });
const time = (description: string) => ({ type: 'string', description: `${description}, site-local with no offset, such as 2027-01-15T14:30` });

export const BOOKING_TOOLS: Tool[] = [
  {
    name: 'addAppointment',
    description: `Book one appointment for one client. ${TWO_STEPS}`,
    annotations,
    inputSchema: {
      type: 'object',
      properties: {
        clientId,
        staffId: id('Staff ID'),
        locationId: id('Location ID'),
        sessionTypeId: id('Session type (service) ID'),
        startDateTime: time('Start'),
        resourceId: id('Chair, room or equipment ID from getResources. Leave out: services that need one use the one named after the staff member. If the result asks for one, ask the person, do not guess'),
        notes: { type: 'string', description: 'Appointment notes' },
        confirmationCode,
      },
      required: ['clientId', 'staffId', 'locationId', 'sessionTypeId', 'startDateTime'],
    },
  },
  {
    name: 'updateAppointment',
    description:
      'Change one appointment of one client: move it, change the staff member, service, chair or room, or notes, or confirm or unconfirm it. ' +
      `To cancel, use cancelAppointments. ${TWO_STEPS}`,
    annotations,
    inputSchema: {
      type: 'object',
      properties: {
        clientId,
        appointmentId: id('Appointment ID'),
        startDateTime: time('New start'),
        endDateTime: time('New end'),
        staffId: id('New staff ID'),
        sessionTypeId: id('New session type (service) ID'),
        resourceId: id('New chair, room or equipment ID from getResources; replaces the one already there. Left out, a service that needs one moves to the one named after a new staff member'),
        notes: { type: 'string', description: 'New notes; replaces the notes already there' },
        execute: { type: 'string', enum: [...BOOKING_STATUS_ACTIONS], description: 'Confirm or unconfirm the appointment' },
        confirmationCode,
      },
      required: ['clientId', 'appointmentId'],
    },
  },
  {
    name: 'cancelAppointments',
    description:
      `Cancel 1 to ${MAX_CANCELLATIONS_PER_REQUEST} future appointments of one client, always as normal cancellations, never late ones. ${TWO_STEPS}`,
    annotations,
    inputSchema: {
      type: 'object',
      properties: {
        clientId,
        appointmentIds: { type: 'array', items: { type: 'integer', minimum: 1 }, description: 'Appointment IDs, no duplicates' },
        confirmationCode,
      },
      required: ['clientId', 'appointmentIds'],
    },
  },
];
