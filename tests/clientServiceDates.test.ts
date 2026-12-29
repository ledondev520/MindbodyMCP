import { describe, expect, it } from "bun:test";
import { readFileSync } from "fs";
import { resolve } from "path";
import type { AxiosRequestConfig } from "axios";
import type { IMindbodyClient } from "../src/api/client.js";
import { UnknownWriteOutcomeError } from "../src/api/unknownWriteOutcomeError.js";
import { SimpleCache } from "../src/cache/index.js";
import { updateClientServiceTool, type UpdateClientServiceInput } from "../src/tools/clientServiceDates.js";
import { SpecValidatingClient } from "./spec-validating-client.js";

const spec = JSON.parse(readFileSync(resolve(__dirname, "../docs/openapi.json"), "utf-8"));

const CLIENT = "c-1001";
const PURCHASE = 7101;
const PRODUCT = 55;
const BEFORE = { activeDate: "2026-02-01T00:00:00", expirationDate: "2026-08-01T00:00:00" };
const TEN_DAYS_LATER = { activeDate: "2026-02-11T00:00:00", expirationDate: "2026-08-11T00:00:00" };

interface Purchase {
  Id: number;
  ProductId: number;
  Name: string;
  ActiveDate?: string;
  ExpirationDate: string;
}

type Apply = (purchase: Purchase, body: any) => void;

const asTheSpecDescribes: Apply = (purchase, body) => {
  if (body.Test) return;
  if (body.ActiveDate) {
    const lifetime = Date.parse(`${purchase.ExpirationDate}Z`) - Date.parse(`${purchase.ActiveDate}Z`);
    purchase.ActiveDate = body.ActiveDate;
    purchase.ExpirationDate = new Date(Date.parse(`${body.ActiveDate}Z`) + lifetime).toISOString().slice(0, 19);
  }
  if (body.ExpirationDate) purchase.ExpirationDate = body.ExpirationDate;
};

class StubClient implements IMindbodyClient {
  readonly gets: Array<Record<string, any>> = [];
  readonly posts: any[] = [];
  readonly purchase: Purchase = {
    Id: PURCHASE,
    ProductId: PRODUCT,
    Name: "10 Class Pack",
    ActiveDate: BEFORE.activeDate,
    ExpirationDate: BEFORE.expirationDate,
  };
  apply: Apply = asTheSpecDescribes;
  answeredId: number | undefined = PURCHASE;
  answeredAction?: string;
  postFailure?: Error;
  failReadNumber?: number;
  private readonly validator = new SpecValidatingClient(spec, {});

  async get<T>(url: string, config?: AxiosRequestConfig): Promise<T> {
    await this.validator.get(url, config);
    if (url !== "/client/clientcompleteinfo") throw new Error(`unexpected GET ${url}`);
    this.gets.push(config?.params);
    if (this.gets.length === this.failReadNumber) throw new Error("read failed");
    return { ClientServices: [{ ...this.purchase }], ClientContracts: null, ClientMemberships: null, ClientArrivals: null } as T;
  }

  async post<T>(url: string, data?: unknown): Promise<T> {
    await this.validator.post(url, data);
    if (url !== "/client/updateclientservice") throw new Error(`unexpected POST ${url}`);
    this.posts.push(structuredClone(data));
    if (this.postFailure) throw this.postFailure;
    this.apply(this.purchase, data);
    return { ClientService: { Id: this.answeredId, Action: this.answeredAction } } as T;
  }

  async delete<T>(): Promise<T> {
    throw new Error("delete() is not used");
  }
}

function update(client: StubClient, input: Record<string, unknown>, cache = new SimpleCache()) {
  return updateClientServiceTool(
    { clientId: CLIENT, serviceId: PURCHASE, ...input } as UpdateClientServiceInput,
    client,
    cache
  );
}

describe("updateClientServiceTool", () => {
  it("changes only the active date and reports the expiration date Mindbody moved", async () => {
    const client = new StubClient();
    const result = await update(client, { activeDate: "2026-02-11" });

    expect(result).toMatchObject({
      success: true,
      accepted: true,
      serviceId: PURCHASE,
      serviceName: "10 Class Pack",
      before: BEFORE,
      after: TEN_DAYS_LATER,
    });
    expect(result.dryRun).toBeUndefined();
    expect(client.posts).toEqual([{ ServiceId: PURCHASE, ActiveDate: "2026-02-11T00:00:00" }]);
    for (const params of client.gets) {
      expect(params).toEqual({ ClientId: CLIENT, RequiredClientData: ["Services"], StartDate: "2000-01-01" });
    }
  });

  it("changes only the expiration date and leaves the active date", async () => {
    const client = new StubClient();
    const result = await update(client, { expirationDate: "2026-09-30" });

    expect(result.success).toBe(true);
    expect(result.after).toEqual({ activeDate: BEFORE.activeDate, expirationDate: "2026-09-30T00:00:00" });
    expect(client.posts).toEqual([{ ServiceId: PURCHASE, ExpirationDate: "2026-09-30T00:00:00" }]);
  });

  it("sets both dates in one POST", async () => {
    const client = new StubClient();
    const result = await update(client, { activeDate: "2026-03-01", expirationDate: "2026-04-01" });

    expect(result.success).toBe(true);
    expect(result.after).toEqual({ activeDate: "2026-03-01T00:00:00", expirationDate: "2026-04-01T00:00:00" });
    expect(client.posts).toHaveLength(1);
  });

  it("fails and explains the two calls when Mindbody honours only one of two dates", async () => {
    const client = new StubClient();
    client.apply = (purchase, body) => asTheSpecDescribes(purchase, { ActiveDate: body.ActiveDate });
    const result = await update(client, { activeDate: "2026-02-11", expirationDate: "2026-04-01" });

    expect(result).toMatchObject({ success: false, accepted: true, before: BEFORE, after: TEN_DAYS_LATER });
    expect(result.message).toContain("expirationDate is 2026-08-11, not 2026-04-01");
    expect(result.message).toContain("activeDate only, then once with expirationDate only");
  });

  it("fails when an expiration change also moved the active date", async () => {
    const client = new StubClient();
    client.apply = (purchase, body) => {
      purchase.ActiveDate = "2026-02-05T00:00:00";
      purchase.ExpirationDate = body.ExpirationDate;
    };
    const result = await update(client, { expirationDate: "2026-09-30" });
    expect(result.success).toBe(false);
    expect(result.message).toContain("activeDate is 2026-02-05, not 2026-02-01");
  });

  it("sends a dry run as Test: true and confirms the dates did not change", async () => {
    const client = new StubClient();
    const result = await update(client, { activeDate: "2026-02-11", test: true });

    expect(result).toMatchObject({ success: true, dryRun: true, before: BEFORE, after: BEFORE });
    expect(client.posts).toEqual([{ ServiceId: PURCHASE, ActiveDate: "2026-02-11T00:00:00", Test: true }]);
  });

  it("fails a dry run that Mindbody saved", async () => {
    const client = new StubClient();
    client.apply = (purchase, body) => asTheSpecDescribes(purchase, { ...body, Test: undefined });
    const result = await update(client, { activeDate: "2026-02-11", test: true });

    expect(result).toMatchObject({ success: false, dryRun: true, after: TEN_DAYS_LATER });
    expect(result.message).toContain("dry run, but the purchase's dates changed");
  });

  it("fails a dry run that saved an active date on a purchase that had none", async () => {
    const client = new StubClient();
    delete client.purchase.ActiveDate;
    client.apply = (purchase, body) => {
      purchase.ActiveDate = body.ActiveDate;
    };
    const result = await update(client, { activeDate: "2026-02-11", test: true });

    expect(result).toMatchObject({ success: false, dryRun: true });
    expect(result.message).toContain("activeDate is 2026-02-11, not none");
  });

  it("fails when an expiration change gave an active date to a purchase that had none", async () => {
    const client = new StubClient();
    delete client.purchase.ActiveDate;
    client.apply = (purchase, body) => {
      purchase.ActiveDate = "2026-02-05T00:00:00";
      purchase.ExpirationDate = body.ExpirationDate;
    };
    const result = await update(client, { expirationDate: "2026-09-30" });

    expect(result.success).toBe(false);
    expect(result.message).toContain("activeDate is 2026-02-05, not none");
  });

  it("changes the expiration date of a purchase that has no active date", async () => {
    const client = new StubClient();
    delete client.purchase.ActiveDate;
    const result = await update(client, { expirationDate: "2026-09-30" });

    expect(result.success).toBe(true);
    expect(result.after).toEqual({ activeDate: undefined, expirationDate: "2026-09-30T00:00:00" });
  });

  it("D-16: reads the expiration date as the site-local midnight that was sent, not as UTC", async () => {
    const client = new StubClient();
    const result = await update(client, { expirationDate: "2026-09-30" });

    expect(client.posts[0].ExpirationDate).toBe("2026-09-30T00:00:00");
    expect(client.purchase.ExpirationDate).toBe("2026-09-30T00:00:00");
    expect(result).toMatchObject({ success: true, after: { expirationDate: "2026-09-30T00:00:00" } });
    expect(result.message).toContain("expires 2026-09-30");
  });

  const refusedBeforeAnyRequest: Array<[string, Record<string, unknown>, string]> = [
    ["neither date", {}, "activeDate, expirationDate or both"],
    ["an impossible active date", { activeDate: "2026-02-30" }, "not a valid"],
    ["an expiration date with a time", { expirationDate: "2026-02-20T10:00:00" }, "not a valid"],
    ["a null date", { activeDate: null, expirationDate: "2026-09-30" }, "not a valid"],
    ["an expiration before the active date", { activeDate: "2026-03-01", expirationDate: "2026-02-28" }, "before the active date"],
    ["a non-boolean test", { activeDate: "2026-03-01", test: "true" }, "not a boolean"],
    ["a blank client", { clientId: " ", activeDate: "2026-03-01" }, "clientId is required"],
    ["a string service id", { serviceId: "7101", activeDate: "2026-03-01" }, "positive integer"],
    ["a service id over int32", { serviceId: 2_147_483_648, activeDate: "2026-03-01" }, "positive integer"],
  ];
  for (const [title, input, expected] of refusedBeforeAnyRequest) {
    it(`refuses ${title} before any request`, async () => {
      const client = new StubClient();
      const result = await update(client, input);
      expect(result.success).toBe(false);
      expect(result.message).toContain(expected);
      expect(client.gets).toHaveLength(0);
      expect(client.posts).toHaveLength(0);
    });
  }

  it("accepts an expiration date equal to the active date", async () => {
    const result = await update(new StubClient(), { activeDate: "2026-03-01", expirationDate: "2026-03-01" });
    expect(result.success).toBe(true);
  });

  it("refuses an expiration before the active date the purchase already has, with no POST", async () => {
    const client = new StubClient();
    const result = await update(client, { expirationDate: "2026-01-31" });
    expect(result.success).toBe(false);
    expect(result.message).toContain("before the active date 2026-02-01");
    expect(client.posts).toHaveLength(0);
  });

  it("refuses a purchase that is not on the client, and a productId, with no POST", async () => {
    for (const serviceId of [9999, PRODUCT]) {
      const client = new StubClient();
      const result = await update(client, { serviceId, activeDate: "2026-02-11" });
      expect(result.success).toBe(false);
      expect(result.message).toContain("not found for this client");
      expect(client.posts).toHaveLength(0);
    }
  });

  it("sends no POST when the ownership read fails", async () => {
    const client = new StubClient();
    client.failReadNumber = 1;
    const result = await update(client, { activeDate: "2026-02-11" });
    expect(result.message).toContain("nothing was changed");
    expect(client.posts).toHaveLength(0);
  });

  it("reports an unknown outcome after one POST, and clears the cache", async () => {
    const client = new StubClient();
    client.postFailure = new UnknownWriteOutcomeError("HTTP 500. The POST was NOT retried: Reconcile before retrying");
    const cache = new SimpleCache();
    cache.set("k", "stale");
    const result = await update(client, { activeDate: "2026-02-11" }, cache);

    expect(result.success).toBe(false);
    expect(result.accepted).toBeUndefined();
    expect(result.message).toContain("outcome is unknown");
    expect(result.message).toContain("NOT retried");
    expect(client.posts).toHaveLength(1);
    expect(cache.get("k")).toBeFalsy();
  });

  it("reports a definite refusal without calling the outcome unknown", async () => {
    const client = new StubClient();
    client.postFailure = new Error("Mindbody API Error: InvalidParameter");
    const result = await update(client, { activeDate: "2026-02-11" });
    expect(result.success).toBe(false);
    expect(result.message).toContain("InvalidParameter");
    expect(result.message).not.toContain("unknown");
  });

  it("warns that another record may have changed when Mindbody answers for a different purchase", async () => {
    const client = new StubClient();
    client.answeredId = 4242;
    const result = await update(client, { activeDate: "2026-02-11" });
    expect(result).toMatchObject({ success: false, accepted: true });
    expect(result.message).toContain("4242");
    expect(result.message).toContain("different record may have been changed");
  });

  for (const test of [true, false]) {
    it(`fails when Mindbody answers Action: Failed, with test ${test}`, async () => {
      const client = new StubClient();
      client.answeredAction = "Failed";
      client.apply = () => {};
      const result = await update(client, { expirationDate: "2026-08-01", test });

      expect(result).toMatchObject({ success: false, serviceId: PURCHASE, before: BEFORE });
      expect(result.accepted).toBeUndefined();
      expect(result.message).toContain("Action: Failed");
      expect(client.posts).toHaveLength(1);
    });
  }

  it("warns about a different purchase without claiming acceptance when that answer is also Action: Failed", async () => {
    const client = new StubClient();
    client.answeredId = 4242;
    client.answeredAction = "Failed";
    const result = await update(client, { activeDate: "2026-02-11" });

    expect(result.success).toBe(false);
    expect(result.accepted).toBeUndefined();
    expect(result.message).toContain("different record may have been changed");
  });

  it("succeeds when Mindbody answers Action: Updated", async () => {
    const client = new StubClient();
    client.answeredAction = "Updated";
    expect((await update(client, { expirationDate: "2026-09-30" })).success).toBe(true);
  });

  it("does not claim success when the read-back fails", async () => {
    const client = new StubClient();
    client.failReadNumber = 2;
    const result = await update(client, { activeDate: "2026-02-11" });
    expect(result).toMatchObject({ success: false, accepted: true });
    expect(result.message).toContain("not confirmed");
  });
});
