export interface CompletedVisit {
  clientId: string;
  day: string;
  staffId: number | undefined;
  sessionTypeId: number | undefined;
  sessionTypeName: string;
}

export interface ServiceLine {
  clientId: string;
  day: string;
  description: string;
  amount: number;
}

export interface CreditedLine extends ServiceLine {
  staffId: number;
}

export interface UncreditedLine extends ServiceLine {
  possibleStaffIds: number[];
}

export interface ServiceCredit {
  credited: CreditedLine[];
  sharedDay: UncreditedLine[];
  noVisitDay: ServiceLine[];
}

export const MIN_TIMES_SEEN = 3;

const clientDay = ({ clientId, day }: { clientId: string; day: string }) => `${clientId}|${day}`;

export function normalisedServiceName(name: string): string {
  return name
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function groupByClientDay<T extends { clientId: string; day: string }>(rows: T[]): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const key = clientDay(row);
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  return groups;
}

function staffOf(visits: CompletedVisit[]): Array<number | undefined> {
  return [...new Set(visits.map((visit) => visit.staffId))];
}

class Tally {
  private readonly clientDays = new Map<string, Set<string>>();

  add(id: number | undefined, service: string, clientDayKey: string): void {
    if (id === undefined || service === '') return;
    const key = `${id}|${service}`;
    this.clientDays.set(key, (this.clientDays.get(key) ?? new Set<string>()).add(clientDayKey));
  }

  seenOften(id: number | undefined, service: string): boolean {
    return (this.clientDays.get(`${id}|${service}`)?.size ?? 0) >= MIN_TIMES_SEEN;
  }
}

interface Habits {
  staffService: Tally;
  sessionService: Tally;
}

function habitsFromUnambiguousDays(visitDays: Map<string, CompletedVisit[]>, lineDays: Map<string, ServiceLine[]>): Habits {
  const habits: Habits = { staffService: new Tally(), sessionService: new Tally() };
  for (const [key, visits] of visitDays) {
    const lines = lineDays.get(key) ?? [];
    const staff = staffOf(visits);
    if (staff.length !== 1) continue;
    for (const line of lines) habits.staffService.add(staff[0], normalisedServiceName(line.description), key);
    if (visits.length === 1 && lines.length === 1) {
      habits.sessionService.add(visits[0].sessionTypeId, normalisedServiceName(lines[0].description), key);
    }
  }
  return habits;
}

function startsWithBookedName(line: string, visit: CompletedVisit): boolean {
  const booked = normalisedServiceName(visit.sessionTypeName);
  return booked !== '' && line.startsWith(`${booked} `);
}

const FILLER_WORDS = new Set(['a', 'add', 'and', 'for', 'in', 'of', 'on', 'or', 'the', 'to', 'with', 'min', 'mins', 'minute', 'minutes', 'hr', 'hrs', 'hour', 'hours']);
const NUMBER_OR_DURATION = /^\d+(m|mins?|minutes?|h|hrs?|hours?)?$/;

function wordsOf(name: string): Set<string> {
  return new Set(normalisedServiceName(name).split(' ').filter((word) => word !== '' && !FILLER_WORDS.has(word) && !NUMBER_OR_DURATION.test(word)));
}

function sharedWordShare(a: Set<string>, b: Set<string>): number {
  const shared = [...a].filter((word) => b.has(word)).length;
  return shared === 0 ? 0 : shared / (a.size + b.size - shared);
}

function closestWording(line: ServiceLine, visits: CompletedVisit[]): CompletedVisit[] {
  const lineWords = wordsOf(line.description);
  const shares = visits.map((visit) => sharedWordShare(lineWords, wordsOf(visit.sessionTypeName)));
  const best = Math.max(...shares);
  return best === 0 ? [] : visits.filter((_, index) => shares[index] === best);
}

function staffWhoCouldHaveEarned(line: ServiceLine, visits: CompletedVisit[], habits: Habits): Array<number | undefined> {
  const service = normalisedServiceName(line.description);
  if (service === '') return staffOf(visits);
  const clues: Array<(candidates: CompletedVisit[]) => CompletedVisit[]> = [
    (candidates) => candidates.filter((visit) => normalisedServiceName(visit.sessionTypeName) === service),
    (candidates) => candidates.filter((visit) => startsWithBookedName(service, visit)),
    (candidates) => candidates.filter((visit) => habits.sessionService.seenOften(visit.sessionTypeId, service)),
    (candidates) => closestWording(line, candidates),
    (candidates) => candidates.filter((visit) => habits.staffService.seenOften(visit.staffId, service)),
  ];
  let candidates = visits;
  for (const clue of clues) {
    const matching = clue(candidates);
    if (matching.length > 0) candidates = matching;
    if (staffOf(candidates).length === 1) break;
  }
  return staffOf(candidates);
}

export function creditServiceLines(visits: CompletedVisit[], lines: ServiceLine[]): ServiceCredit {
  const visitDays = groupByClientDay(visits);
  const lineDays = groupByClientDay(lines);
  const habits = habitsFromUnambiguousDays(visitDays, lineDays);
  const result: ServiceCredit = { credited: [], sharedDay: [], noVisitDay: [] };
  for (const line of lines) {
    const sameDay = visitDays.get(clientDay(line));
    if (!sameDay) {
      result.noVisitDay.push(line);
      continue;
    }
    const staff = staffOf(sameDay);
    const possible = staff.length === 1 ? staff : staffWhoCouldHaveEarned(line, sameDay, habits);
    const known = possible.filter((staffId) => staffId !== undefined);
    if (possible.length === 1 && known.length === 1) result.credited.push({ ...line, staffId: known[0] });
    else result.sharedDay.push({ ...line, possibleStaffIds: known });
  }
  return result;
}
