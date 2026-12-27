import { describe, expect, it } from "bun:test";
import { readFileSync } from "fs";
import { resolve } from "path";
import type { AxiosRequestConfig } from "axios";
import { SimpleCache } from "../src/cache/index.js";
import { getTopClientsByStaffTool, type TopClientsOptions } from "../src/tools/topClients.js";
import { creditServiceLines, type CompletedVisit, type ServiceLine } from "../src/utils/serviceCredit.js";
import { SpecValidatingClient } from "./spec-validating-client.js";

const ANA = 1;
const BEN = 2;
const CUT = 10;
const COLOUR = 11;
const EXTENSIONS = 12;
const NAMES: Record<number, string> = { [CUT]: "Ladies Cut and Finish", [COLOUR]: "Highlights / Lowlights", [EXTENSIONS]: "Extensions - Application" };

const visit = (clientId: string, day: string, staffId: number, sessionTypeId: number): CompletedVisit =>
  ({ clientId, day, staffId, sessionTypeId, sessionTypeName: NAMES[sessionTypeId] ?? "" });
const line = (clientId: string, day: string, description: string, amount = 100): ServiceLine => ({ clientId, day, description, amount });
const creditedTo = (visits: CompletedVisit[], lines: ServiceLine[]) => creditServiceLines(visits, lines).credited.map((c) => [c.description, c.staffId]);

describe("creditServiceLines", () => {
  it("gives the only team member of the day every service line, booked or not", () => {
    expect(creditedTo([visit("c", "d", ANA, CUT)], [line("c", "d", "Ladies Cut & Finish - Director"), line("c", "d", "Toner")]))
      .toEqual([["Ladies Cut & Finish - Director", ANA], ["Toner", ANA]]);
  });

  it("splits a shared day by the booked service name", () => {
    expect(creditedTo([visit("c", "d", ANA, CUT), visit("c", "d", BEN, EXTENSIONS)],
      [line("c", "d", "Ladies Cut & Finish - Director"), line("c", "d", "Extensions - Application")]))
      .toEqual([["Ladies Cut & Finish - Director", ANA], ["Extensions - Application", BEN]]);
  });

  it("trusts the wording of a booking over who has been credited that service before", () => {
    const history = ["1", "2", "3"].flatMap((day) => [visit("other", day, BEN, EXTENSIONS)]);
    const sold = ["1", "2", "3"].flatMap((day) => [line("other", day, "Highlights - Stylist"), line("other", day, "Extensions - Application")]);
    const shared = creditServiceLines([...history, visit("c", "d", ANA, COLOUR), visit("c", "d", BEN, EXTENSIONS)], [...sold, line("c", "d", "Highlights - Stylist")]);
    expect(shared.credited.find((c) => c.clientId === "c")?.staffId).toBe(ANA);
  });

  it("learns after three clear days, not two, that a service is sold under an unrelated name", () => {
    const learnt = (days: number) => {
      const seen = Array.from({ length: days }, (_, i) => String(i));
      return creditServiceLines(
        [...seen.map((day) => visit("other", day, 3, EXTENSIONS)), visit("c", "d", ANA, CUT), visit("c", "d", BEN, EXTENSIONS)],
        [...seen.map((day) => line("other", day, "Tape 40pc")), line("c", "d", "Tape 40pc")]
      );
    };
    expect(learnt(3).credited.at(-1)?.staffId).toBe(BEN);
    expect(learnt(2).sharedDay[0].possibleStaffIds).toEqual([ANA, BEN]);
  });

  it("prefers an exact booking name to one the line merely starts with, whatever was learned", () => {
    const named = (staffId: number, sessionTypeId: number, sessionTypeName: string, clientId = "c", day = "d") => ({ clientId, day, staffId, sessionTypeId, sessionTypeName });
    const days = ["1", "2", "3"];
    const result = creditServiceLines(
      [...days.map((day) => named(3, 20, "Cut", "other", day)), named(ANA, 20, "Cut"), named(BEN, 21, "Cut and Finish")],
      [...days.map((day) => line("other", day, "Cut and Finish")), line("c", "d", "Cut & Finish")]
    );
    expect(result.credited.at(-1)?.staffId).toBe(BEN);
  });

  it("counts repeated lines on one day as one sighting", () => {
    const result = creditServiceLines(
      [visit("other", "1", ANA, CUT), visit("c", "d", ANA, CUT), visit("c", "d", BEN, EXTENSIONS)],
      [line("other", "1", "Toner"), line("other", "1", "Toner"), line("other", "1", "Toner"), line("c", "d", "Toner")]
    );
    expect(result.sharedDay).toHaveLength(1);
  });

  it.each(["60", "60 min", "60min", "1hr", "1 hour"])("does not match services on their length: %s", (length) => {
    const massage = { ...visit("c", "d", ANA, 30), sessionTypeName: `Massage ${length}` };
    const skin = { ...visit("c", "d", BEN, 31), sessionTypeName: "Skin Treatment" };
    expect(creditServiceLines([massage, skin], [line("c", "d", `Facial ${length}`)]).sharedDay[0].possibleStaffIds).toEqual([ANA, BEN]);
  });

  it("does not match a line with no description to an appointment with no service name", () => {
    const unnamed = { ...visit("c", "d", BEN, 32), sessionTypeName: "" };
    expect(creditServiceLines([visit("c", "d", ANA, CUT), unnamed], [line("c", "d", " ")]).sharedDay[0].possibleStaffIds).toEqual([ANA, BEN]);
  });

  it("treats an appointment without a staff id as an unknown second person", () => {
    const unknown = { ...visit("c", "d", ANA, EXTENSIONS), staffId: undefined };
    const result = creditServiceLines([visit("c", "d", ANA, CUT), unknown], [line("c", "d", "Toner"), line("c", "d", "Ladies Cut & Finish"), line("c", "d", "Extensions - Application")]);
    expect(result.credited.map((l) => l.description)).toEqual(["Ladies Cut & Finish"]);
    expect(result.sharedDay.map((l) => l.possibleStaffIds)).toEqual([[ANA], []]);
  });

  it("credits nobody when two people had the same booking, or on a day without a visit", () => {
    const result = creditServiceLines([visit("c", "d", ANA, CUT), visit("c", "d", BEN, CUT)], [line("c", "d", "Ladies Cut & Finish"), line("c", "e", "Toner")]);
    expect(result.credited).toEqual([]);
    expect(result.sharedDay.map((l) => l.possibleStaffIds)).toEqual([[ANA, BEN]]);
    expect(result.noVisitDay.map((l) => l.day)).toEqual(["e"]);
  });
});

const spec = JSON.parse(readFileSync(resolve(__dirname, "../docs/openapi.json"), "utf-8"));

class StudioClient extends SpecValidatingClient {
  readonly gets: Array<{ url: string; params: Record<string, any> }> = [];
  async get<T>(url: string, config?: AxiosRequestConfig): Promise<T> {
    this.gets.push({ url, params: config?.params ?? {} });
    return super.get<T>(url, config);
  }
}

const booking = (Id: number, ClientId: string, StaffId: number, day: string, Status = "Completed") =>
  ({ Id, ClientId, StaffId, SessionTypeId: CUT, StartDateTime: `${day}T10:00:00`, Status });
const sale = (Id: number, ClientId: string, day: string, ...items: Array<[string, number, object?]>) => ({
  Id, ClientId, SaleDateTime: `${day}T02:00:00Z`,
  PurchasedItems: items.map(([Description, TotalAmount, extra]) => ({ Description, TotalAmount, IsService: true, Returned: false, ...extra })),
});

function studio(overrides: Record<string, unknown> = {}) {
  return new StudioClient(spec, {
    Sites: [{ Id: -99, Name: "Stub", TimeZone: "Asia/Hong_Kong" }],
    SessionTypes: [{ Id: CUT, Name: NAMES[CUT] }],
    StaffMembers: [{ Id: ANA, Name: "Ana" }, { Id: BEN, Name: "Ben" }],
    Clients: [{ Id: "c1", FirstName: " Mia ", LastName: "Ng" }, { Id: "c2", FirstName: "Leo", LastName: "Park" }],
    Appointments: [
      booking(1, "c1", ANA, "2026-11-03"), booking(2, "c1", ANA, "2026-11-05"), booking(3, "c2", ANA, "2026-11-03"),
      booking(4, "c3", ANA, "2026-11-03", "NoShow"), booking(5, "c2", BEN, "2026-11-04"),
    ],
    Sales: [
      sale(1, "c1", "2026-11-03", ["Cut", 300], ["Serum", 50, { IsService: false }], ["Tip", 40], ["Late Fee - Nails", 99]),
      sale(2, "c1", "2026-11-05", ["Cut", 200.1], ["Colour", 900, { Returned: true }], ["Account Balance Adjustment", 5000]),
      sale(3, "c2", "2026-11-03", ["Cut", 700]),
      sale(4, "c2", "2026-11-04", ["Cut", 100]),
      sale(5, "c3", "2026-11-03", ["Cut", 400]),
    ],
    ...overrides,
  });
}

const run = (options: TopClientsOptions = {}, client = studio()) =>
  getTopClientsByStaffTool({ startDate: "2026-11-01", endDate: "2026-11-07", ...options }, client as any, new SimpleCache(5), new Date("2026-12-26T18:00:00Z"));

describe("getTopClientsByStaffTool", () => {
  it("ranks clients by what they spent on services with each team member", async () => {
    const { staff, coverage } = await run();
    expect(staff.map((s) => [s.staffName, s.serviceTotal, s.payingClients])).toEqual([["Ana", 1200.1, 2], ["Ben", 100, 1]]);
    expect(staff[0].clients).toEqual([
      { rank: 1, clientId: "c2", clientName: "Leo Park", serviceSpend: 700, visitDays: 1, siteServiceSpend: 800, siteProductSpend: 0, lastVisit: "2026-11-04" },
      { rank: 2, clientId: "c1", clientName: "Mia Ng", serviceSpend: 500.1, visitDays: 2, siteServiceSpend: 500.1, siteProductSpend: 50, lastVisit: "2026-11-05" },
    ]);
    expect(coverage).toEqual({ scope: "all team members and clients", serviceTotal: 1700.1, creditedTotal: 1300.1, creditedPercent: 76.5, uncreditedSharedDay: 0, uncreditedNoVisitThatDay: 400, uncreditedNoClientOnSale: 0 });
  });

  it("applies the limits and looks up names only for listed clients", async () => {
    const client = studio();
    const { staff } = await run({ staffLimit: 1, clientsPerStaff: 1 }, client);
    expect(staff.map((s) => s.clients.map((c) => c.clientId))).toEqual([["c2"]]);
    expect(new Set(client.gets.filter((get) => get.url === "/client/clients").flatMap((get) => get.params.ClientIds))).toEqual(new Set(["c2"]));
  });

  it("filters staff, leaves out excluded clients and ignores excluded descriptions", async () => {
    expect((await run({ staffIds: [BEN] })).staff.map((s) => s.staffId)).toEqual([BEN]);
    expect((await run({ excludeClientIds: ["c2"] })).staff.map((s) => s.clients.map((c) => c.clientId))).toEqual([["c1"], []]);
    expect((await run({ excludeDescriptions: [" CUT "] })).staff).toEqual([]);
  });

  it("names clients whose tied sales could lift them into the list", async () => {
    const client = studio({
      Appointments: [booking(1, "c1", ANA, "2026-11-03"), booking(2, "c2", ANA, "2026-11-04"), booking(3, "c2", BEN, "2026-11-04")],
      Sales: [sale(1, "c1", "2026-11-03", ["Cut", 300]), sale(2, "c2", "2026-11-04", ["Cut", 301])],
    });
    const { staff, coverage } = await run({ clientsPerStaff: 1 }, client);
    expect(staff[0].couldAlsoQualify).toEqual([{ clientId: "c2", serviceSpend: 0, uncreditedSpend: 301 }]);
    expect(coverage.uncreditedSharedDay).toBe(301);
  });

  it("lists a requested team member whose only sales are tied", async () => {
    const client = studio({ Appointments: [booking(1, "c1", ANA, "2026-11-03"), booking(2, "c1", BEN, "2026-11-03")], Sales: [sale(1, "c1", "2026-11-03", ["Cut", 500])] });
    const { staff } = await run({ staffIds: [BEN] }, client);
    expect(staff).toMatchObject([{ staffId: BEN, serviceTotal: 0, clients: [], couldAlsoQualify: [{ clientId: "c1", uncreditedSpend: 500 }] }]);
  });

  it("keeps coverage within 100% when a negative adjustment cannot be credited, and counts sales with no client", async () => {
    const client = studio({
      Appointments: [booking(1, "c1", ANA, "2026-11-03")],
      Sales: [sale(1, "c1", "2026-11-03", ["Cut", 100]), sale(2, "c1", "2026-11-06", ["Cut", -20]), { ...sale(3, "", "2026-11-03", ["Cut", 80]), ClientId: null }],
    });
    expect((await run({}, client)).coverage).toMatchObject({ serviceTotal: 160, creditedTotal: 100, creditedPercent: 50, uncreditedNoVisitThatDay: -20, uncreditedNoClientOnSale: 80 });
  });

  it("counts each contract instalment on the day it is charged", async () => {
    const client = studio({
      Appointments: [booking(1, "c1", ANA, "2026-11-03")],
      Sales: [sale(1, "c1", "2026-11-03", ["Plan", 100, { ContractId: 9 }]), sale(2, "c1", "2026-11-06", ["Plan", 100, { ContractId: 9 }])],
    });
    const { staff, coverage } = await run({}, client);
    expect([staff[0].serviceTotal, staff[0].clients[0].siteServiceSpend, coverage.uncreditedNoVisitThatDay]).toEqual([100, 200, 100]);
  });

  it("breaks a tie by client id when floating-point sums differ only below a cent", async () => {
    const client = studio({
      Appointments: [booking(1, "c1", ANA, "2026-11-03"), booking(2, "c2", ANA, "2026-11-03")],
      Sales: [sale(1, "c1", "2026-11-03", ["Cut", 0.3]), sale(2, "c2", "2026-11-03", ["Cut", 0.1], ["Cut", 0.2])],
    });
    expect((await run({}, client)).staff[0].clients.map((c) => c.clientId)).toEqual(["c1", "c2"]);
  });

  it("gives the same total in the ranking and the coverage when lines carry fractions of a cent", async () => {
    const client = studio({ Appointments: [booking(1, "c1", ANA, "2026-11-03")], Sales: [sale(1, "c1", "2026-11-03", ["Cut", 10.004], ["Cut", 10.004])] });
    const { staff, coverage } = await run({}, client);
    expect([staff[0].serviceTotal, staff[0].clients[0].serviceSpend, coverage.creditedTotal]).toEqual([20, 20, 20]);
  });

  it("ignores a line worth less than half a cent instead of dividing by zero", async () => {
    const client = studio({ Sales: [sale(1, "c1", "2026-11-03", ["Cut", 0.004])] });
    expect((await run({}, client)).coverage).toMatchObject({ serviceTotal: 0, creditedPercent: 0 });
  });

  const failing = (path: string) => {
    const client = studio();
    const get = client.get.bind(client);
    client.get = (async (url: string, config?: AxiosRequestConfig) => {
      if (url === path) throw new Error("lookup down");
      return get(url, config);
    }) as typeof client.get;
    return client;
  };

  it("fails rather than guess when the service names cannot be read", async () => {
    await expect(run({}, failing("/site/sessiontypes"))).rejects.toThrow("Could not read the service names");
  });

  it("returns the ranking with a warning when only the client names cannot be read", async () => {
    const result = await run({}, failing("/client/clients"));
    expect(result.staff[0].clients[0]).toMatchObject({ clientId: "c2", clientName: undefined, serviceSpend: 700 });
    expect(result.warning).toContain("lookup down");
  });

  it("covers the last 365 days at the site when no date is given", async () => {
    const client = studio();
    const result = await run({ startDate: undefined, endDate: undefined }, client);
    expect([result.startDate, result.endDate]).toEqual(["2025-12-28", "2026-12-27"]);
  });

  it("refuses a limit that is not a whole number in range before any request", async () => {
    for (const bad of [{ staffLimit: 0 }, { staffLimit: 101 }, { clientsPerStaff: 2.5 }, { clientsPerStaff: "5" as any }]) {
      const client = studio();
      await expect(run(bad, client)).rejects.toThrow("must be a whole number");
      expect(client.gets).toEqual([]);
    }
  });
});
