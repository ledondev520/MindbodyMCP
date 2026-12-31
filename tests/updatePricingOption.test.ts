import { describe, expect, it } from "bun:test";
import { readFileSync } from "fs";
import { resolve } from "path";
import type { AxiosRequestConfig } from "axios";
import type { IMindbodyClient } from "../src/api/client.js";
import { UnknownWriteOutcomeError } from "../src/api/unknownWriteOutcomeError.js";
import { runWithBookingWritePermit } from "../src/booking/writePermit.js";
import { SimpleCache } from "../src/cache/index.js";
import { ReadOnlyModeError, assertMethodAllowed } from "../src/readOnly.js";
import { updatePricingOptionTool, type UpdatePricingOptionInput } from "../src/tools/pricingOptionUpdate.js";
import { SpecValidatingClient } from "./spec-validating-client.js";

const spec = JSON.parse(readFileSync(resolve(__dirname, "../docs/openapi.json"), "utf-8"));
const REQUEST_MODEL = spec.definitions["Mindbody.PublicApi.Dto.Models.V6.PricingOptionController.UpdatePricingOptionRequest"];

const UPDATE_PATH = "/pricingoption/updatepricingoption";
const LISTED_ID = 1001;
const PRODUCT_ID = 9001;

type Row = Record<string, any>;

const optionRow = (changes: Row = {}): Row => ({
  Id: String(LISTED_ID),
  ProductId: PRODUCT_ID,
  Name: "Example Option",
  Price: 100,
  OnlinePrice: 100,
  TaxIncluded: 0,
  SellOnline: true,
  Discontinued: false,
  Count: 1,
  SellAtLocationIds: [1, 2],
  RestrictToMembershipIds: [],
  ...changes,
});

const otherRow = (changes: Row = {}): Row => optionRow({ Id: "1002", ProductId: 9002, Name: "Another Option", ...changes });

class StubClient implements IMindbodyClient {
  readonly gets: Row[] = [];
  readonly posts: any[] = [];
  rows: Row[];
  postFailure?: Error;
  failReadNumber?: number;
  unreadableReadNumber?: number;
  afterSave: (client: StubClient) => void = () => {};
  private readonly validator = new SpecValidatingClient(spec, {});

  constructor(row: Row = optionRow()) {
    this.rows = [otherRow(), row];
  }

  async get<T>(url: string, config?: AxiosRequestConfig): Promise<T> {
    await this.validator.get(url, config);
    if (url !== "/sale/services") throw new Error(`unexpected GET ${url}`);
    this.gets.push(config?.params);
    if (this.gets.length === this.failReadNumber) throw new Error("HTTP 503");
    if (this.gets.length === this.unreadableReadNumber) return {} as T;
    return { PaginationResponse: { TotalResults: this.rows.length }, Services: structuredClone(this.rows) } as T;
  }

  async post<T>(url: string, data?: any): Promise<T> {
    await this.validator.post(url, data);
    if (url !== UPDATE_PATH) throw new Error(`unexpected POST ${url}`);
    for (const field of Object.keys(data)) expect(REQUEST_MODEL.properties).toHaveProperty(field);
    this.posts.push(structuredClone(data));
    if (this.postFailure) throw this.postFailure;
    const { ProductId, ...changes } = data;
    Object.assign(this.rows.find((row) => row.ProductId === ProductId)!, changes);
    this.afterSave(this);
    return {} as T;
  }

  async delete<T>(): Promise<T> {
    throw new Error("delete() is not used");
  }

  get target(): Row {
    return this.rows.find((row) => row.ProductId === PRODUCT_ID)!;
  }
}

function update(client: StubClient, input: Record<string, unknown>, cache = new SimpleCache()) {
  return updatePricingOptionTool({ pricingOptionId: LISTED_ID, ...input } as UpdatePricingOptionInput, client, cache);
}

const PRICE_CHANGE = { price: 120, currentPrice: 100 };

describe("updatePricingOptionTool: what is sent", () => {
  it("sends the ProductId of the row it read and only the field given", async () => {
    const client = new StubClient();
    const result = await update(client, { name: "Renamed Option" });

    expect(client.posts).toEqual([{ ProductId: PRODUCT_ID, Name: "Renamed Option" }]);
    expect(result).toEqual({
      success: true,
      accepted: true,
      pricingOptionId: LISTED_ID,
      productId: PRODUCT_ID,
      pricingOptionName: "Example Option",
      before: { name: "Example Option" },
      after: { name: "Renamed Option" },
      message: expect.stringContaining("no other change"),
    });
  });

  it("sends a price of 0 and settings of false as given, all in one POST", async () => {
    const client = new StubClient(optionRow({ Discontinued: true }));
    const result = await update(client, {
      price: 0, currentPrice: 100, onlinePrice: 0, currentOnlinePrice: 100, sellOnline: false, discontinued: false,
    });

    expect(client.posts).toEqual([{ ProductId: PRODUCT_ID, Price: 0, OnlinePrice: 0, SellOnline: false, Discontinued: false }]);
    expect(result.success).toBe(true);
    expect(result.warning).toBeUndefined();
  });

  it("asks both reads for discontinued and contract-only options", async () => {
    const client = new StubClient();
    await update(client, PRICE_CHANGE);
    expect(client.gets).toHaveLength(2);
    for (const params of client.gets) {
      expect(params).toMatchObject({ IncludeDiscontinued: true, IncludeSaleInContractOnly: true, Offset: 0 });
    }
  });

  it("sends no write when every value is already set", async () => {
    const client = new StubClient();
    const result = await update(client, { price: 100, currentPrice: 100, sellOnline: true });
    expect(result).toMatchObject({ success: true, unchanged: true });
    expect(result.accepted).toBeUndefined();
    expect(result.message).toContain("no update was sent");
    expect(client.posts).toEqual([]);
  });

  it("accepts two-decimal prices that floating point cannot hold exactly", async () => {
    for (const price of [1.1, 19.99, 1.15, 4.35, 12345.67]) {
      expect((await update(new StubClient(), { price, currentPrice: 100 })).success).toBe(true);
    }
  });
});

describe("updatePricingOptionTool: refused with no write", () => {
  const refusedBeforeAnyRequest: Array<[string, Record<string, unknown>, string]> = [
    ["no field to change", {}, "at least one of"],
    ["only a current price", { currentPrice: 100 }, "at least one of"],
    ["a negative price", { price: -1, currentPrice: 100 }, "not a number of 0 or more"],
    ["a string price", { price: "120", currentPrice: 100 }, "not a number of 0 or more"],
    ["a null price", { price: null, currentPrice: 100 }, "not a number of 0 or more"],
    ["a NaN price", { price: Number.NaN, currentPrice: 100 }, "not a number of 0 or more"],
    ["a price with three decimals", { price: 1.005, currentPrice: 100 }, "more than two decimals"],
    ["a negative online price", { onlinePrice: -0.01, currentOnlinePrice: 100 }, "onlinePrice"],
    ["an online price with three decimals", { onlinePrice: 9.999, currentOnlinePrice: 100 }, "more than two decimals"],
    ["a price without the current price", { price: 120 }, "needs currentPrice"],
    ["an online price without the current online price", { onlinePrice: 120, currentPrice: 100 }, "needs currentOnlinePrice"],
    ["a string current price", { price: 120, currentPrice: "100" }, "currentPrice"],
    ["a negative current price", { price: 120, currentPrice: -1 }, "currentPrice -1"],
    ["a current online price with three decimals", { onlinePrice: 120, currentOnlinePrice: 9.999 }, "more than two decimals"],
    ["a dry run", { ...PRICE_CHANGE, test: true }, "no dry run"],
    ["a misspelt argument beside a valid change", { ...PRICE_CHANGE, onlineprice: 120 }, "onlineprice is not an argument"],
    ["a blank name", { name: "  " }, "name must not be blank"],
    ["a null name", { name: null }, "name must not be blank"],
    ["a name over 100 characters", { name: "x".repeat(101) }, "at most 100"],
    ["a non-boolean setting", { discontinued: "true" }, "not a boolean"],
    ["an ID of 0", { pricingOptionId: 0, name: "x" }, "positive whole number"],
    ["a fractional ID", { pricingOptionId: 1.5, name: "x" }, "positive whole number"],
    ["a string ID", { pricingOptionId: "1001", name: "x" }, "positive whole number"],
  ];
  for (const [title, input, expected] of refusedBeforeAnyRequest) {
    it(`refuses ${title} before any request`, async () => {
      const client = new StubClient();
      const result = await update(client, input);
      expect(result.success).toBe(false);
      expect(result.message).toContain(expected);
      expect(client.gets).toEqual([]);
      expect(client.posts).toEqual([]);
    });
  }

  const refusedAfterTheRead: Array<[string, StubClient, Record<string, unknown>, string]> = [
    ["a current price that is out of date", new StubClient(), { price: 120, currentPrice: 90 }, "the price in Mindbody is 100, not 90"],
    [
      "a current online price that is out of date",
      new StubClient(optionRow({ OnlinePrice: 95 })),
      { onlinePrice: 120, currentOnlinePrice: 100 },
      "the online price in Mindbody is 95, not 100",
    ],
    ["an out-of-date price even when the new price is already set", new StubClient(), { price: 100, currentPrice: 90 }, "not 90"],
    ["an option restricted to memberships", new StubClient(optionRow({ RestrictToMembershipIds: [77] })), PRICE_CHANGE, "restricted to membership IDs 77"],
    ["an option whose restriction is not reported", new StubClient(optionRow({ RestrictToMembershipIds: undefined })), PRICE_CHANGE, "did not say"],
    ["an option not in the list", new StubClient(), { pricingOptionId: 4040, name: "x" }, "was not found"],
    ["a ProductId that is not the listed ID", new StubClient(), { pricingOptionId: PRODUCT_ID, name: "x" }, "was not found"],
    ["a listed ID of true, which is not the ID 1", new StubClient(optionRow({ Id: true })), { pricingOptionId: 1, name: "x" }, "was not found"],
    ["a listed ID inside an array", new StubClient(optionRow({ Id: [LISTED_ID] })), PRICE_CHANGE, "was not found"],
    ["a ProductId that is not a number", new StubClient(optionRow({ ProductId: true })), PRICE_CHANGE, "no usable ProductId"],
    ["an option with no ProductId", new StubClient(optionRow({ ProductId: undefined })), PRICE_CHANGE, "no usable ProductId"],
  ];
  for (const [title, client, input, expected] of refusedAfterTheRead) {
    it(`refuses ${title}`, async () => {
      const result = await update(client, input);
      expect(result.success).toBe(false);
      expect(result.message).toContain(expected);
      expect(result.message).toContain("nothing was changed");
      expect(client.gets).toHaveLength(1);
      expect(client.posts).toEqual([]);
    });
  }

  for (const [title, clash] of [
    ["listed ID equal to the ProductId", { Id: String(PRODUCT_ID) }],
    ["ProductId equal to the listed ID", { ProductId: LISTED_ID }],
    ["same ProductId", { ProductId: PRODUCT_ID }],
    ["same listed ID", { Id: String(LISTED_ID) }],
  ] as const) {
    it(`refuses when another option has the ${title}`, async () => {
      const client = new StubClient();
      client.rows = [optionRow(), otherRow(clash)];
      const result = await update(client, PRICE_CHANGE);
      expect(result.message).toContain("shares an ID");
      expect(client.posts).toEqual([]);
    });
  }

  it("says the option could not be checked when the first read fails, not that it does not exist", async () => {
    const client = new StubClient();
    client.failReadNumber = 1;
    const result = await update(client, PRICE_CHANGE);
    expect(result.message).toContain("could not be checked");
    expect(result.message).toContain("HTTP 503");
    expect(result.message).not.toContain("not found");
    expect(client.posts).toEqual([]);
  });

  it("says the option could not be checked when the reply holds no list", async () => {
    const client = new StubClient();
    client.unreadableReadNumber = 1;
    const result = await update(client, PRICE_CHANGE);
    expect(result.message).toContain("could not be checked");
    expect(result.message).not.toContain("not found");
    expect(client.posts).toEqual([]);
  });

  it("is blocked by the outbound guard in read-only mode, a booking editor's permit included", async () => {
    const send = () => assertMethodAllowed("POST", UPDATE_PATH, true, { ProductId: PRODUCT_ID, SendEmail: false, ApplyPayment: false });
    expect(send).toThrow(ReadOnlyModeError);
    await runWithBookingWritePermit("confirmed", async () => expect(send).toThrow(ReadOnlyModeError));
  });
});

describe("updatePricingOptionTool: prices that were the same", () => {
  it("leaves the online price alone and warns that the two now differ", async () => {
    const client = new StubClient();
    const result = await update(client, PRICE_CHANGE);
    expect(client.posts).toEqual([{ ProductId: PRODUCT_ID, Price: 120 }]);
    expect(result).toMatchObject({ success: true, before: { price: 100 }, after: { price: 120 } });
    expect(result.warning).toContain("price 120, online price 100");
  });

  it("leaves the price alone and warns when only the online price changes", async () => {
    const client = new StubClient();
    const result = await update(client, { onlinePrice: 80, currentOnlinePrice: 100 });
    expect(client.posts).toEqual([{ ProductId: PRODUCT_ID, OnlinePrice: 80 }]);
    expect(result.success).toBe(true);
    expect(result.warning).toContain("price 100, online price 80");
  });

  it("does not warn when the two already differed or still match", async () => {
    const alreadyDiffered = await update(new StubClient(optionRow({ OnlinePrice: 95 })), PRICE_CHANGE);
    const stillMatch = await update(new StubClient(), { ...PRICE_CHANGE, onlinePrice: 120, currentOnlinePrice: 100 });
    for (const result of [alreadyDiffered, stillMatch]) {
      expect(result.success).toBe(true);
      expect(result.warning).toBeUndefined();
    }
  });
});

describe("updatePricingOptionTool: the second read", () => {
  it("does not claim success when a requested value was not saved", async () => {
    const client = new StubClient();
    client.afterSave = ({ target }) => Object.assign(target, { Price: 100 });
    const result = await update(client, PRICE_CHANGE);
    expect(result).toMatchObject({ success: false, accepted: true, before: { price: 100 }, after: { price: 100 } });
    expect(result.message).toContain("price is 100, not 120");
  });

  it("names every other field that changed, with old and new values", async () => {
    const client = new StubClient();
    client.afterSave = ({ target }) => {
      Object.assign(target, { OnlinePrice: 120, SellAtLocationIds: [1] });
      delete target.Count;
    };
    const result = await update(client, PRICE_CHANGE);
    expect(result.success).toBe(false);
    expect(result.otherChanges).toEqual([
      { field: "OnlinePrice", before: 100, after: 120 },
      { field: "Count", before: 1, after: "not returned by Mindbody" },
      { field: "SellAtLocationIds", before: [1, 2], after: [1] },
    ]);
    expect(result.message).toContain("OnlinePrice, which was not requested, went from 100 to 120");
  });

  it("notices a membership restriction that appeared", async () => {
    const client = new StubClient();
    client.afterSave = ({ target }) => Object.assign(target, { RestrictToMembershipIds: [5] });
    const result = await update(client, { name: "x" });
    expect(result.success).toBe(false);
    expect(result.otherChanges).toEqual([{ field: "RestrictToMembershipIds", before: [], after: [5] }]);
  });

  it("notices a restriction list that was null and is no longer returned", async () => {
    const client = new StubClient(optionRow({ RestrictToMembershipIds: null }));
    client.afterSave = ({ target }) => delete target.RestrictToMembershipIds;
    const result = await update(client, { name: "x" });
    expect(result.success).toBe(false);
    expect(result.otherChanges).toEqual([{ field: "RestrictToMembershipIds", before: null, after: "not returned by Mindbody" }]);
  });

  it("notices a field that disappeared even when its text was the wording used for a missing field", async () => {
    const client = new StubClient(optionRow({ RevenueCategory: "not returned by Mindbody" }));
    client.afterSave = ({ target }) => delete target.RevenueCategory;
    const result = await update(client, { name: "x" });
    expect(result.success).toBe(false);
    expect(result.otherChanges).toHaveLength(1);
  });

  it("does not call an unreadable second read an expected disappearance", async () => {
    const client = new StubClient();
    client.unreadableReadNumber = 2;
    const result = await update(client, { discontinued: true });
    expect(result).toMatchObject({ success: false, accepted: true });
    expect(result.message).toContain("could not be checked");
    expect(result.message).not.toContain("may be expected");
  });

  it("does not treat a list returned in another order as a change", async () => {
    const client = new StubClient();
    client.afterSave = ({ target }) => Object.assign(target, { SellAtLocationIds: [2, 1] });
    expect((await update(client, { name: "x" })).success).toBe(true);
  });

  it("explains that included tax may follow a new price, without claiming success", async () => {
    const client = new StubClient(optionRow({ TaxIncluded: 5 }));
    client.afterSave = ({ target }) => Object.assign(target, { TaxIncluded: 6 });
    const result = await update(client, PRICE_CHANGE);
    expect(result.success).toBe(false);
    expect(result.message).toContain("may simply have followed the new price");
  });

  it("does not claim success when the second read fails", async () => {
    const client = new StubClient();
    client.failReadNumber = 2;
    const result = await update(client, PRICE_CHANGE);
    expect(result).toMatchObject({ success: false, accepted: true, before: { price: 100 } });
    expect(result.after).toBeUndefined();
    expect(result.message).toContain("not confirmed");
  });

  it("explains that a discontinued option may be left out of the list, and only then", async () => {
    for (const [input, explained] of [[{ discontinued: true }, true], [{ name: "x" }, false]] as const) {
      const client = new StubClient();
      client.afterSave = (stub) => {
        stub.rows = [otherRow()];
      };
      const result = await update(client, input);
      expect(result).toMatchObject({ success: false, accepted: true });
      expect(result.message).toContain("no longer in the list");
      expect(result.message.includes("may be expected")).toBe(explained);
    }
  });
});

describe("updatePricingOptionTool: a failed write", () => {
  it("reports an unknown outcome after one POST and says how to check it", async () => {
    const client = new StubClient();
    client.postFailure = new UnknownWriteOutcomeError("HTTP 500. NOT retried");
    const result = await update(client, PRICE_CHANGE);
    expect(result.success).toBe(false);
    expect(result.accepted).toBeUndefined();
    expect(result.message).toContain("outcome is unknown");
    expect(result.message).toContain("getServices");
    expect(client.posts).toHaveLength(1);
  });

  it("passes on Mindbody's reason for a permission refusal", async () => {
    const client = new StubClient();
    client.postFailure = new Error("Mindbody API Error: No permission (Code: DeniedAccess)");
    const result = await update(client, PRICE_CHANGE);
    expect(result).toMatchObject({ success: false, before: { price: 100 } });
    expect(result.accepted).toBeUndefined();
    expect(result.message).toContain("No permission (Code: DeniedAccess)");
    expect(result.message).not.toContain("unknown");
    expect(client.posts).toHaveLength(1);
    expect(client.gets).toHaveLength(1);
  });

  it("clears the cache after a write, and after one whose outcome is unknown", async () => {
    for (const postFailure of [undefined, new UnknownWriteOutcomeError("HTTP 500")]) {
      const client = new StubClient();
      client.postFailure = postFailure;
      const cache = new SimpleCache();
      cache.set("k", "stale");
      await update(client, PRICE_CHANGE, cache);
      expect(cache.get("k")).toBeFalsy();
    }
  });
});
