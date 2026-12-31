import type { IMindbodyClient } from '../api/client.js';
import { MindbodyAuthError } from '../api/authError.js';
import { UnknownWriteOutcomeError } from '../api/unknownWriteOutcomeError.js';
import type { ClientWithSuspensionInfo } from '../types/mindbody.js';
import { fetchClientsByIds } from '../utils/clientBatch.js';
import { errorMessage } from '../utils/errors.js';

export type NotesOutcome = 'saved' | 'cleared' | 'blank' | 'different' | 'unchecked';

type StoredNotes = { read: true; text: string } | { read: false; reason: string };

export function notesValueRefusal(notes: unknown): string | undefined {
  if (notes === undefined) return undefined;
  if (typeof notes !== 'string') return 'notes must be a string; pass an empty string to ask Mindbody to clear the note';
  if (notes !== '' && notes.trim() === '') return 'notes holds only whitespace; pass an empty string to ask Mindbody to clear the note';
  return undefined;
}

function failureCode(error: unknown): string {
  const message = errorMessage(error);
  const code = /\(Code: (\w{1,60})\)$/.exec(message)?.[1];
  if (code) return ` (Code: ${code})`;
  const status = /^(?:Mindbody Auth Error \(|API Error: )(\d{3})\b/.exec(message)?.[1];
  return status ? ` (HTTP ${status})` : '';
}

export function errorWithoutUpstreamText(error: unknown): string {
  if (error instanceof MindbodyAuthError) return error.message;
  if (error instanceof UnknownWriteOutcomeError) {
    return 'The outcome is unknown: Mindbody may already have applied the update, and it was not retried. Check the client in Mindbody before trying again.';
  }
  return `The request to Mindbody failed${failureCode(error)}. Any message from Mindbody is withheld, because it can quote note text`;
}

async function readStoredNotes(clientId: string, client: IMindbodyClient): Promise<StoredNotes> {
  try {
    const { items } = await fetchClientsByIds<ClientWithSuspensionInfo>(client, { IncludeInactive: true }, [clientId]);
    const record = items.find((row) => String(row?.Id) === String(clientId));
    if (!record) return { read: false, reason: 'the client was not found' };
    if (record.Notes === undefined) return { read: false, reason: 'Mindbody returned the client without a Notes field' };
    if (record.Notes !== null && typeof record.Notes !== 'string') {
      return { read: false, reason: 'Mindbody returned a Notes value that is not text' };
    }
    return { read: true, text: record.Notes ?? '' };
  } catch (error: unknown) {
    return { read: false, reason: errorWithoutUpstreamText(error) };
  }
}

const comparable = (text: string): string => text.replace(/\r\n?/g, '\n').trim();

export async function notesOverwriteRefusal(
  clientId: string,
  notes: string,
  client: IMindbodyClient
): Promise<string | undefined> {
  const stored = await readStoredNotes(clientId, client);
  if (stored.read === false) {
    return `Could not check for an existing account note (${stored.reason})`;
  }
  const nothingWouldBeLost = stored.text.trim() === '' || comparable(stored.text) === comparable(notes);
  if (nothingWouldBeLost) return undefined;
  return (
    'This client already has an account note, and notes replaces all of it. Read it with getClients, ' +
    'include any text to keep, then repeat with replaceExistingNotes: true'
  );
}

function outcomeOf(requested: string, stored: string): NotesOutcome {
  if (requested === '' && stored === '') return 'cleared';
  if (stored.trim() === '') return 'blank';
  return comparable(stored) === comparable(requested) ? 'saved' : 'different';
}

const CHECK_FIRST = 'Check the client in Mindbody before trying again.';

const OUTCOME_MESSAGES: Record<Exclude<NotesOutcome, 'unchecked'>, string> = {
  saved: 'Client successfully updated. A fresh read shows the new account note.',
  cleared: 'Client successfully updated. A fresh read shows the account note is empty.',
  blank: `Mindbody accepted the update, but a fresh read shows an account note that is empty or holds only whitespace, which is not what was requested. ${CHECK_FIRST}`,
  different: `Mindbody accepted the update, but a fresh read shows a different account note from the one requested. ${CHECK_FIRST}`,
};

export async function confirmNotes(
  clientId: string,
  requested: string,
  client: IMindbodyClient
): Promise<{ success: boolean; notesOutcome: NotesOutcome; message: string }> {
  const stored = await readStoredNotes(clientId, client);
  if (stored.read === false) {
    return {
      success: false,
      notesOutcome: 'unchecked',
      message: `Mindbody accepted the update, but the account note could not be read back (${stored.reason}). ${CHECK_FIRST}`,
    };
  }
  const notesOutcome = outcomeOf(requested, stored.text);
  return {
    success: notesOutcome === 'saved' || notesOutcome === 'cleared',
    notesOutcome,
    message: OUTCOME_MESSAGES[notesOutcome],
  };
}
