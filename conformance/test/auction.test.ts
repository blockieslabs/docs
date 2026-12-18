import { describe, expect, it } from "vitest";
import { readJson } from "../src/fixtures.js";
import { behaviors, Runtime, ValueEvaluator } from "../src/runtime-harness.js";
import { authorizeEvent, formatDiagnostic, validateWorld } from "../src/validator.js";

function auctionWorld(): any {
  return readJson("schema/examples/auction-midnight.json");
}

function roles(...names: string[]): Set<string> {
  return new Set(names);
}

function auctionBehaviors() {
  return behaviors({
    steps: {
      "auction.proc.lot": (snapshot: any) => ({
        state: snapshot.state + 1,
        publish: { price: snapshot.state + 1 },
        wait: { reason: "inbox" },
      }),
      "auction.proc.pay": (snapshot: any) => {
        const ports = (snapshot.inbox as any[]).map((item) => item.port);
        const state = snapshot.state + 1;
        if (ports.includes("on_charge")) {
          return {
            state,
            effects: [
              { name: "payment.authorize", request: "100", idempotencyKey: "pay-42" },
            ],
            wait: { reason: "inbox" },
          };
        }
        return { state, publish: { settled: true }, wait: { reason: "inbox" } };
      },
      "auction.proc.captain": (snapshot: any) => ({
        state: snapshot.state + 1,
        dispatch: [
          { to: { composite: "lot42Widget" }, port: "bid", payload: {} },
        ],
        wait: { reason: "inbox" },
      }),
    },
  });
}

describe("Midnight Auction fixture", () => {
  it("is schema/validator valid and enforces role-scoped bidding", () => {
    const doc = auctionWorld();
    expect(validateWorld(doc).map(formatDiagnostic)).toEqual([]);

    const bidderEvent = {
      id: "bid-1",
      endpoint: { composite: "lot42Widget", alias: "bid" },
      payload: {},
      origin: "bidder",
    };
    expect(authorizeEvent(doc, bidderEvent, roles("bidder"))).toEqual([]);
    expect(authorizeEvent(doc, bidderEvent, roles("audience")).length).toBeGreaterThan(0);
    expect(authorizeEvent(doc, bidderEvent, roles()).length).toBeGreaterThan(0);

    const auctioneerTick = {
      id: "tick-1",
      endpoint: { blockie: "auctionBrain", port: "tick" },
      payload: {},
      origin: "auctioneer",
    };
    expect(authorizeEvent(doc, auctioneerTick, roles("auctioneer"))).toEqual([]);
    expect(authorizeEvent(doc, auctioneerTick, roles("bidder")).length).toBeGreaterThan(0);
  });

  it("accepts a bid on the public lot alias and publishes price through nested aliases", () => {
    const rt = new Runtime(auctionWorld(), auctionBehaviors());
    const outcome = rt.submitEvent(
      {
        id: "bid-1",
        endpoint: { composite: "lot42Widget", alias: "bid" },
        payload: {},
        origin: "bidder",
      },
      roles("bidder"),
    );
    expect(outcome.status).toBe("committed");
    expect(outcome.generation).toBe(1);
    const committed = rt.readCommitted();
    expect(committed.runs.R_lot42.state).toBe(1);
    expect(committed.runs.R_lot42.status).toBe("waiting");
    const evaluator = new ValueEvaluator(committed, rt.processOutputs, rt.behaviors);
    expect(
      evaluator.resolveEndpoint({ composite: "lot42Widget", alias: "price" }),
    ).toEqual(["available", 1]);
    expect(
      evaluator.resolveEndpoint({ composite: "auctionDesk", alias: "price" }),
    ).toEqual(["available", 1]);
    expect(evaluator.resolveEndpoint({ composite: "auctionDesk", alias: "price" })).not.toEqual([
      "available",
      2,
    ]);
  });

  it("dispatches the Captain's tick through the lot public alias, never an internal port", () => {
    const rt = new Runtime(auctionWorld(), auctionBehaviors());
    const outcome = rt.submitEvent(
      {
        id: "tick-1",
        endpoint: { blockie: "auctionBrain", port: "tick" },
        payload: {},
        origin: "auctioneer",
      },
      roles("auctioneer"),
    );
    expect(outcome.status).toBe("committed");
    expect(outcome.generation).toBe(1);
    const dispatchTrace = outcome.trace.filter((entry: any) => entry.kind === "dispatch");
    expect(dispatchTrace).toHaveLength(1);
    expect(dispatchTrace[0].endpoint).toEqual({ composite: "lot42Widget", alias: "bid" });
    const committed = rt.readCommitted();
    expect(committed.runs.R_captain.state).toBe(1);
    expect(committed.runs.R_lot42.state).toBe(1);
    expect(committed.runs.R_lot43.state).toBe(0);
  });

  it("rejects a manager grant with a stale designation epoch", () => {
    const stale = auctionWorld();
    stale.runs.R_captain.grant.epoch = 0;
    const diagnostics = validateWorld(stale);
    expect(diagnostics.length).toBeGreaterThan(0);
    expect(diagnostics.some((d) => d.code === "E_INVARIANT")).toBe(true);
  });

  it("runs payment after commit, commits the completion later and ignores a duplicate", () => {
    const rt = new Runtime(auctionWorld(), auctionBehaviors(), ["payment.authorize"]);
    const charge = rt.submitEvent(
      {
        id: "charge-1",
        endpoint: { blockie: "settlement42", port: "on_charge" },
        payload: {},
        origin: "auctioneer",
      },
      roles("auctioneer"),
    );
    expect(charge.status).toBe("committed");
    expect(charge.generation).toBe(1);
    expect(rt.runtime.outbox).toHaveLength(1);
    expect(rt.runtime.outbox[0].name).toBe("payment.authorize");
    expect(rt.runtime.outbox[0].completionPort).toBe("payment_result");
    const request = rt.takeOutbox()[0];

    const completion = rt.deliverEffectCompletion(request, "ok", true);
    expect(completion.status).toBe("committed");
    expect(completion.generation).toBe(2);
    const committed = rt.readCommitted();
    expect(committed.runs.R_pay.state).toBe(2);
    const evaluator = new ValueEvaluator(committed, rt.processOutputs, rt.behaviors);
    expect(
      evaluator.resolveEndpoint({ composite: "lot42Widget", alias: "settled" }),
    ).toEqual(["available", true]);

    const duplicate = rt.deliverEffectCompletion(request, "ok", true);
    expect(duplicate.status).toBe("duplicate_ignored");
    expect(duplicate.generation).toBe(2);
    expect(rt.readCommitted().runs.R_pay.state).toBe(2);
  });
});
