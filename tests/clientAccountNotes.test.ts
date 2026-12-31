import { readFileSync } from "fs";
import { resolve } from "path";
import { describe, expect, it } from "bun:test";
import type { AxiosRequestConfig } from "axios";
import type { IMindbodyClient } from "../src/api/client.js";
import { MindbodyAuthError } from "../src/api/authError.js";
import { UnknownWriteOutcomeError } from "../src/api/unknownWriteOutcomeError.js";
import { updateClientTool } from "../src/tools/clientManagement.js";
import { SpecValidatingClient } from "./spec-validating-client.js";

const spec = JSON.parse(readFileSync(resolve(__dirname, "../docs/openapi.json"), "utf-8"));
const OLD_NOTE = "Old private text";

type Read = { Notes?: unknown } | "missing" | Error;

class NotesClient implements IMindbodyClient {
  readonly calls: Array<{ method: string; config: AxiosRequestConfig }> = [];

  constructor(
    private readonly reads: Read[],
    private readonly answer: unknown = { Client: { Id: "c-9", FirstName: "Grace", LastName: "Hopper" } }
  ) {}

  async request<T>(config: AxiosRequestConfig): Promise<T> {
    this.calls.push({ method: "GET", config });
    const read = this.reads.shift();
    if (read === undefined) throw new Error("unexpected read");
    if (read instanceof Error) throw read;
    const rows = read === "missing" ? [] : [{ Id: "c-9", FirstName: "Grace", LastName: "Hopper", ...read }];
    return new SpecValidatingClient(spec, {
      Clients: rows,
      PaginationResponse: { TotalResults: rows.length },
    }).request<T>(config);
  }

  async get<T>(url: string, config: AxiosRequestConfig = {}): Promise<T> {
    return this.request<T>({ ...config, url, method: "GET" });
  }

  async post<T>(url: string, data?: unknown): Promise<T> {
    this.calls.push({ method: "POST", config: { url, data } });
    if (this.answer instanceof Error) throw this.answer;
    return this.answer as T;
  }

  get methods() {
    return this.calls.map(({ method }) => method);
  }

  get sentClient() {
    return this.calls.find(({ method }) => method === "POST")?.config.data.Client;
  }
}

describe("updateClientTool notes (#252)", () => {
  it("adds a note where there is none, or only whitespace, and confirms it with a fresh read", async () => {
    for (const before of [null, "", " \r\n"]) {
      const client = new NotesClient([{ Notes: before }, { Notes: "Line one\r\nLine two " }]);
      const result = await updateClientTool("c-9", { notes: "Line one\nLine two" }, undefined, client);

      expect(result).toMatchObject({ success: true, accepted: true, notesOutcome: "saved", client: { id: "c-9" } });
      expect(client.methods).toEqual(["GET", "POST", "GET"]);
      expect(client.sentClient).toEqual({ Id: "c-9", Notes: "Line one\nLine two" });
    }
  });

  it("reads inactive clients too", async () => {
    const client = new NotesClient([{ Notes: null }, { Notes: "New" }]);
    await updateClientTool("c-9", { notes: "New" }, undefined, client);
    for (const { config } of client.calls.filter(({ method }) => method === "GET")) {
      expect(config.params).toMatchObject({ ClientIds: ["c-9"], IncludeInactive: true });
    }
  });

  it("refuses to replace or clear an existing note, without a POST and without repeating the note", async () => {
    for (const notes of ["New", ""]) {
      for (const replace of [undefined, false]) {
        const client = new NotesClient([{ Notes: OLD_NOTE }]);
        const result = await updateClientTool("c-9", { firstName: "Ada", notes }, replace, client);

        expect(result.success).toBe(false);
        expect(result.message).toContain("replaceExistingNotes: true");
        expect(result.message).toContain("nothing was changed");
        expect(JSON.stringify(result)).not.toContain(OLD_NOTE);
        expect(client.methods).toEqual(["GET"]);
      }
    }
  });

  it("refuses without a POST when the existing note cannot be checked", async () => {
    for (const read of ["missing", {}, { Notes: 42 }, new Error("read refused")] as Read[]) {
      const client = new NotesClient([read]);
      const result = await updateClientTool("c-9", { notes: "New" }, undefined, client);
      expect(result.success).toBe(false);
      expect(result.message).toContain("Could not check");
      expect(client.methods).toEqual(["GET"]);
    }
  });

  it("sends an explicit empty string and reports what the note became", async () => {
    const cases: Array<[Read, boolean, string]> = [
      [{ Notes: null }, true, "cleared"],
      [{ Notes: "" }, true, "cleared"],
      [{ Notes: " \r\n" }, true, "cleared"],
      [{ Notes: OLD_NOTE }, false, "different"],
      [{}, false, "unchecked"],
      [{ Notes: 42 }, false, "unchecked"],
      ["missing", false, "unchecked"],
      [new Error("read refused"), false, "unchecked"],
    ];
    for (const [after, success, notesOutcome] of cases) {
      const client = new NotesClient([after]);
      const result = await updateClientTool("c-9", { notes: "" }, true, client);

      expect(result).toMatchObject({ success, accepted: true, notesOutcome });
      expect(JSON.stringify(result)).not.toContain(OLD_NOTE);
      expect(client.sentClient).toEqual({ Id: "c-9", Notes: "" });
      expect(client.methods).toEqual(["POST", "GET"]);
    }
  });

  it("does not report a replacement as saved when the note is empty or different", async () => {
    for (const [after, notesOutcome] of [[null, "blank"], [" ", "blank"], [OLD_NOTE, "different"]] as const) {
      const result = await updateClientTool("c-9", { notes: "New" }, true, new NotesClient([{ Notes: after }]));
      expect(result).toMatchObject({ success: false, accepted: true, notesOutcome });
    }
  });

  it("still reads the note back when the accepted reply carries no client", async () => {
    const result = await updateClientTool("c-9", { notes: "New" }, true, new NotesClient([{ Notes: "New" }], {}));
    expect(result).toMatchObject({ success: true, notesOutcome: "saved" });
    expect(result.client).toBeUndefined();
  });

  it("does not confirm, or return the profile, when Mindbody answers for a different client", async () => {
    const client = new NotesClient([], { Client: { Id: "c-10", FirstName: "Other", LastName: "Person" } });
    const result = await updateClientTool("c-9", { notes: "New" }, true, client);
    expect(result).toMatchObject({ success: false, accepted: true, notesOutcome: "unchecked" });
    expect(result.message).toContain("different client");
    expect(result.client).toBeUndefined();
    expect(client.methods).toEqual(["POST"]);
  });

  it("refuses a whitespace-only or non-string note before any request", async () => {
    for (const notes of [" ", "\r\n\t", null, 5, ["x"]]) {
      const client = new NotesClient([]);
      const result = await updateClientTool("c-9", { notes: notes as string }, true, client);
      expect(result.success).toBe(false);
      expect(result.message).toContain("empty string");
      expect(client.calls).toHaveLength(0);
    }
  });

  it("sends a failed write once and does not call it accepted", async () => {
    const failures: Array<[Error, string]> = [
      [new Error(`Mindbody API Error: ${OLD_NOTE} (Code: InvalidParameter)`), "(Code: InvalidParameter)"],
      [new Error(`Mindbody Auth Error (403): ${OLD_NOTE}`), "(HTTP 403)"],
      [new Error(`API Error: 409 - ${OLD_NOTE}`), "(HTTP 409)"],
      [new Error(OLD_NOTE), "request to Mindbody failed"],
      [new UnknownWriteOutcomeError(OLD_NOTE), "outcome is unknown"],
      [new MindbodyAuthError("sign in again"), "sign in again"],
    ];
    for (const [failure, expected] of failures) {
      const client = new NotesClient([], failure);
      const result = await updateClientTool("c-9", { notes: "New" }, true, client);
      expect(result).toEqual({ success: false, message: expect.stringContaining(expected) });
      expect(result.message).not.toContain(OLD_NOTE);
      expect(client.methods).toEqual(["POST"]);
    }
  });

  it("does not repeat upstream text when a read fails before or after the write", async () => {
    const failure = () => new Error(`Mindbody API Error: ${OLD_NOTE} (Code: InvalidParameter)`);
    for (const replace of [false, true]) {
      const result = await updateClientTool("c-9", { notes: "New" }, replace, new NotesClient([failure()]));
      expect(result.success).toBe(false);
      expect(result.message).toContain("(Code: InvalidParameter)");
      expect(result.message).not.toContain(OLD_NOTE);
    }
  });

  it("makes no extra read when notes is not given", async () => {
    const client = new NotesClient([]);
    const result = await updateClientTool("c-9", { firstName: "Grace" }, undefined, client);
    expect(result).toEqual({
      success: true,
      client: { id: "c-9", firstName: "Grace", lastName: "Hopper", email: undefined },
      message: "Client successfully updated",
    });
    expect(client.methods).toEqual(["POST"]);
  });
});
