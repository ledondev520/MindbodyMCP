#!/usr/bin/env bun
import { callToolHandler, listToolsHandler } from '../../src/index.js';
import { runWithCaller } from '../../src/api/callerContext.js';
import { InMemoryTokenStore } from '../../src/api/tokenStore.js';

const tokens = new InMemoryTokenStore();
const callers = ['Editor@Example.com', 'reader@example.com'];
for (const caller of callers) {
  tokens.set(caller, {
    accessToken: `stub-${caller}`,
    refreshToken: 'stub',
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    subject: caller,
    siteId: process.env.MINDBODY_SITE_ID!,
    clientId: 'stub',
  });
}

const booking = { clientId: 'C-1', staffId: 7, locationId: 1, sessionTypeId: 31, startDateTime: '2099-03-10T14:00', resourceId: 21 };

async function call(name: string, args: Record<string, unknown>): Promise<string> {
  const result = await callToolHandler({ params: { name, arguments: args } } as never);
  return result.content.map((block) => (block.type === 'text' ? block.text : '')).join('');
}

const report: Record<string, unknown> = {};
for (const caller of callers) {
  report[caller] = await runWithCaller({ caller, tokens }, async () => {
    const preview = await call('addAppointment', booking);
    const confirmationCode = preview.startsWith('{') ? JSON.parse(preview).confirmationCode : 'none';
    return {
      writeTools: (await listToolsHandler()).tools.filter((tool) => tool.annotations?.destructiveHint).map((tool) => tool.name),
      preview,
      confirmed: await call('addAppointment', { ...booking, confirmationCode }),
      otherWrite: await call('addClient', { firstName: 'A', lastName: 'B' }),
    };
  });
}

await new Promise<void>((resolve) => process.stdout.write(`BOOKING_ACCESS_RESULT ${JSON.stringify(report)}\n`, () => resolve()));
process.exit(0);
