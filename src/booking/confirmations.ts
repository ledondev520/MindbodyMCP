import { randomBytes } from 'node:crypto';

export const CONFIRMATION_MINUTES = 5;
const MAX_PENDING = 200;

interface Pending {
  caller: string;
  request: string;
  seenState: string;
  expiresAt: number;
}

export type Redemption = { ok: true; seenState: string } | { ok: false; reason: string };

export class BookingConfirmations {
  private readonly pending = new Map<string, Pending>();

  constructor(private readonly now: () => number = Date.now) {}

  issue(caller: string, request: string, seenState: string): string {
    this.dropExpired();
    if (this.pending.size >= MAX_PENDING) {
      throw new Error('Too many booking changes are waiting for confirmation; try again in a few minutes');
    }
    const code = randomBytes(12).toString('hex');
    this.pending.set(code, { caller, request, seenState, expiresAt: this.now() + CONFIRMATION_MINUTES * 60_000 });
    return code;
  }

  redeem(code: string, caller: string, request: string): Redemption {
    this.dropExpired();
    const found = this.pending.get(code);
    if (!found || found.caller !== caller) {
      return { ok: false, reason: 'The confirmation code is unknown, expired or already used' };
    }
    if (found.request !== request) {
      return { ok: false, reason: 'The details differ from the ones that were previewed' };
    }
    this.pending.delete(code);
    return { ok: true, seenState: found.seenState };
  }

  private dropExpired(): void {
    for (const [code, entry] of this.pending) {
      if (entry.expiresAt <= this.now()) this.pending.delete(code);
    }
  }
}
