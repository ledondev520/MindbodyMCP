import { describe, expect, it } from "bun:test";
import type { AxiosRequestConfig } from "axios";
import type { IMindbodyClient } from "../src/api/client.js";
import { MAX_READ_AHEAD_REQUESTS } from "../src/api/pageReadAhead.js";
import { appointmentWindows, fetchStaffAppointments } from "../src/utils/appointmentWindows.js";
import { addDays } from "../src/utils/dates.js";

const START = "2026-02-20";
const DAYS = 100;
const END = addDays(START, DAYS - 1);
const ROWS_PER_DAY = 60;
const rows = Array.from({ length: DAYS * ROWS_PER_DAY }, (_, i) => ({
  Id: i + 1,
  StartDateTime: `${addDays(START, Math.floor(i / ROWS_PER_DAY))}T10:00:00`,
}));

function appointmentServer(failOn?: (params: any) => boolean) {
  const requests: any[] = [];
  let inFlight = 0;
  let peak = 0;
  const client = {
    post: async () => { throw new Error("unused"); },
    get: async (_url: string, config?: AxiosRequestConfig) => {
      const params = config!.params;
      requests.push(params);
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      try {
        await Bun.sleep(1);
        if (failOn?.(params)) throw new Error("window down");
        const day = (row: { StartDateTime: string }) => row.StartDateTime.slice(0, 10);
        const matching = rows.filter((row) => day(row) >= params.StartDate && day(row) <= params.EndDate);
        const page = matching.slice(params.Offset, params.Offset + params.Limit);
        return { Appointments: page, PaginationResponse: { TotalResults: matching.length } };
      } finally {
        inFlight -= 1;
      }
    },
  } as unknown as IMindbodyClient;
  return { client, requests, peak: () => peak };
}

const spans = (requests: any[]) => new Set(requests.map((r) => `${r.StartDate}/${r.EndDate}`));

describe("appointmentWindows", () => {
  it("covers every day once, in order, across a month end and a leap day", () => {
    const days = appointmentWindows({ StartDate: "2028-02-20", EndDate: "2028-03-10" }).flatMap((w) => {
      const covered: string[] = [];
      for (let day = w.StartDate; day <= w.EndDate; day = addDays(day, 1)) covered.push(day);
      return covered;
    });
    expect(days).toEqual(Array.from({ length: 20 }, (_, i) => addDays("2028-02-20", i)));
  });

  it("keeps seven days in one window and puts the eighth in a second", () => {
    expect(appointmentWindows({ StartDate: "2026-03-01", EndDate: "2026-03-07" })).toHaveLength(1);
    expect(appointmentWindows({ StartDate: "2026-03-01", EndDate: "2026-03-08" })).toEqual([
      { StartDate: "2026-03-01", EndDate: "2026-03-07" },
      { StartDate: "2026-03-08", EndDate: "2026-03-08" },
    ]);
  });

  it("passes a reversed, timed or impossible range on unchanged for Mindbody to judge", () => {
    for (const range of [
      { StartDate: "2026-03-08", EndDate: "2026-03-01" },
      { StartDate: "2026-03-01T00:00:00", EndDate: "2026-04-01" },
      { StartDate: "2026-02-01", EndDate: "2026-02-31" },
    ]) expect(appointmentWindows(range)).toEqual([range]);
  });
});

describe("fetchStaffAppointments", () => {
  it("returns every appointment of a long range once, in weekly reads within the request cap", async () => {
    const server = appointmentServer();
    const { items, totalResults } = await fetchStaffAppointments(server.client, { StartDate: START, EndDate: END });
    expect(items.map((row) => row.Id)).toEqual(rows.map((row) => row.Id));
    expect(totalResults).toBe(rows.length);
    expect(spans(server.requests).size).toBe(Math.ceil(DAYS / 7));
    expect(server.peak()).toBe(MAX_READ_AHEAD_REQUESTS);
  });

  it("keeps simultaneous long reads within the one request cap", async () => {
    const server = appointmentServer();
    const reads = Array.from({ length: 3 }, () => fetchStaffAppointments(server.client, { StartDate: START, EndDate: END }));
    for (const { items } of await Promise.all(reads)) expect(items).toHaveLength(rows.length);
    expect(server.peak()).toBe(MAX_READ_AHEAD_REQUESTS);
  });

  it("sends the location filter with every weekly read", async () => {
    const server = appointmentServer();
    await fetchStaffAppointments(server.client, { StartDate: START, EndDate: END, LocationIds: [1] });
    expect(server.requests.every((request) => request.LocationIds[0] === 1)).toBe(true);
    expect(spans(server.requests).size).toBeGreaterThan(1);
  });

  it("reads a range narrowed to a client, staff member or appointment without splitting it", async () => {
    for (const filter of [{ ClientId: "7" }, { StaffIds: [7] }, { AppointmentIds: [7] }]) {
      const server = appointmentServer();
      await fetchStaffAppointments(server.client, { StartDate: START, EndDate: END, ...filter });
      expect([...spans(server.requests)]).toEqual([`${START}/${END}`]);
    }
  });

  it("reads up to two weeks as one range and splits from the fifteenth day", async () => {
    for (const [endDate, reads] of [["2026-03-14", 1], ["2026-03-15", 3]] as const) {
      const server = appointmentServer();
      await fetchStaffAppointments(server.client, { StartDate: "2026-03-01", EndDate: endDate });
      expect(spans(server.requests).size).toBe(reads);
    }
  });

  it("keeps one copy of an appointment that two weekly reads both return", async () => {
    const client = {
      get: async () => ({ Appointments: [{ Id: 1 }], PaginationResponse: { TotalResults: 1 } }),
    } as unknown as IMindbodyClient;
    const { items } = await fetchStaffAppointments(client, { StartDate: "2026-03-01", EndDate: "2026-03-21" });
    expect(items).toEqual([{ Id: 1 }]);
  });

  it("fails the whole read when one week fails, and starts no further weeks", async () => {
    const server = appointmentServer((params) => params.StartDate === START);
    await expect(fetchStaffAppointments(server.client, { StartDate: START, EndDate: END })).rejects.toThrow("window down");
    await Bun.sleep(50);
    expect(spans(server.requests).size).toBeLessThan(Math.ceil(DAYS / 7));
  });
});
