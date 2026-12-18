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
      "auction.proc.lot": (snapshot: any) => {
        const state = structuredClone(snapshot.state);
        const bid = (snapshot.inbox as any[]).find((item) => item.port === "bid");
        if (!bid) {
          return { state, publish: { price: state.highBid }, wait: { reason: "inbox" } };
        }
        if (state.status !== "open") {
          state.lastBidStatus = "closed";
          return { state, publish: { price: state.highBid }, wait: { reason: "inbox" } };
        }
        const payload = bid.payload ?? {};
        const minimum = Math.max(
          state.minBid,
          state.highBid === 0
            ? state.minBid
            : state.highBid + (snapshot.config?.minIncrement ?? 10),
        );
        if (typeof payload.amount !== "number" || payload.amount < minimum) {
          state.lastBidStatus = "too_low";
          return { state, publish: { price: state.highBid }, wait: { reason: "inbox" } };
        }
        state.highBid = payload.amount;
        state.bidder = String(payload.bidder ?? "");
        state.bids += 1;
        state.lastBidStatus = "accepted";
        if (typeof payload.atTick === "number" && payload.atTick >= state.closesAt - 30) {
          state.closesAt += 30;
        }
        return { state, publish: { price: state.highBid }, wait: { reason: "inbox" } };
      },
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
        const result = (snapshot.inbox as any[]).find((item) => item.port === "payment_result");
        return {
          state,
          publish: { settled: result?.payload?.status === "ok" },
          wait: { reason: "inbox" },
        };
      },
      "auction.proc.captain": (snapshot: any) => ({
        state: snapshot.state + 1,
        dispatch: [
          {
            to: { composite: "lot42Widget" },
            port: "bid",
            payload: { bidder: "alice", amount: 150, atTick: 95 },
          },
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
        payload: { bidder: "alice", amount: 120, atTick: 80 },
        origin: "bidder",
      },
      roles("bidder"),
    );
    expect(outcome.status).toBe("committed");
    expect(outcome.generation).toBe(1);
    const committed = rt.readCommitted();
    expect(committed.runs.R_lot42.status).toBe("waiting");
    expect(committed.runs.R_lot42.state).toMatchObject({
      highBid: 120,
      bidder: "alice",
      bids: 1,
      lastBidStatus: "accepted",
      closesAt: 130,
    });
    const evaluator = new ValueEvaluator(committed, rt.processOutputs, rt.behaviors);
    expect(
      evaluator.resolveEndpoint({ composite: "lot42Widget", alias: "price" }),
    ).toEqual(["available", 120]);
    expect(
      evaluator.resolveEndpoint({ composite: "auctionDesk", alias: "price" }),
    ).toEqual(["available", 120]);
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
    expect(committed.runs.R_lot42.state).toMatchObject({ highBid: 150, bids: 1 });
    expect(committed.runs.R_lot43.state).toMatchObject({ highBid: 0, bids: 0 });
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

  it("rejects a low bid without changing the high bid", () => {
    const rt = new Runtime(auctionWorld(), auctionBehaviors());
    const outcome = rt.submitEvent(
      {
        id: "bid-low",
        endpoint: { composite: "lot42Widget", alias: "bid" },
        payload: { bidder: "bob", amount: 90, atTick: 10 },
        origin: "bidder",
      },
      roles("bidder"),
    );
    expect(outcome.status).toBe("committed");
    const state = rt.readCommitted().runs.R_lot42.state;
    expect(state).toMatchObject({
      highBid: 0,
      bids: 0,
      lastBidStatus: "too_low",
      closesAt: 100,
    });
  });

  it("extends the closing time on an anti-sniping bid", () => {
    const rt = new Runtime(auctionWorld(), auctionBehaviors());
    rt.submitEvent(
      {
        id: "bid-1",
        endpoint: { composite: "lot42Widget", alias: "bid" },
        payload: { bidder: "alice", amount: 120, atTick: 80 },
        origin: "bidder",
      },
      roles("bidder"),
    );
    expect(rt.readCommitted().runs.R_lot42.state.closesAt).toBe(130);
    rt.submitEvent(
      {
        id: "bid-2",
        endpoint: { composite: "lot42Widget", alias: "bid" },
        payload: { bidder: "bob", amount: 130, atTick: 110 },
        origin: "bidder",
      },
      roles("bidder"),
    );
    const state = rt.readCommitted().runs.R_lot42.state;
    expect(state).toMatchObject({
      highBid: 130,
      bidder: "bob",
      bids: 2,
      lastBidStatus: "accepted",
      closesAt: 160,
    });
  });

  it("rejects a bid on a closed lot", () => {
    const doc = auctionWorld();
    doc.runs.R_lot43.state.status = "sold";
    const rt = new Runtime(doc, auctionBehaviors());
    const outcome = rt.submitEvent(
      {
        id: "bid-closed",
        endpoint: { composite: "lot43Widget", alias: "bid" },
        payload: { bidder: "bob", amount: 500, atTick: 10 },
        origin: "bidder",
      },
      roles("bidder"),
    );
    expect(outcome.status).toBe("committed");
    expect(rt.readCommitted().runs.R_lot43.state).toMatchObject({
      status: "sold",
      highBid: 0,
      bids: 0,
      lastBidStatus: "closed",
    });
  });

  it("publishes an unsuccessful settlement for a declined payment", () => {
    const rt = new Runtime(auctionWorld(), auctionBehaviors(), ["payment.authorize"]);
    rt.submitEvent(
      {
        id: "charge-1",
        endpoint: { blockie: "settlement42", port: "on_charge" },
        payload: {},
        origin: "auctioneer",
      },
      roles("auctioneer"),
    );
    const request = rt.takeOutbox()[0];
    const declined = rt.deliverEffectCompletion(request, "error", null, "declined");
    expect(declined.status).toBe("committed");
    const committed = rt.readCommitted();
    expect(committed.runs.R_pay.state).toBe(2);
    const evaluator = new ValueEvaluator(committed, rt.processOutputs, rt.behaviors);
    expect(
      evaluator.resolveEndpoint({ composite: "lot42Widget", alias: "settled" }),
    ).toEqual(["available", false]);
  });

  it("rejects a manager grant after membership changes", () => {
    const changed = auctionWorld();
    changed.composites.auctionDesk.members = changed.composites.auctionDesk.members.filter(
      (edge: any) => edge.entity.composite !== "lot42Widget",
    );
    const diagnostics = validateWorld(changed);
    expect(diagnostics.length).toBeGreaterThan(0);
    expect(diagnostics.some((d) => d.code === "E_INVARIANT")).toBe(true);
  });

  it("enforces the minimum increment after an existing high bid", () => {
    const rt = new Runtime(auctionWorld(), auctionBehaviors());
    const bid = (id: string, amount: number, atTick = 10) =>
      rt.submitEvent(
        {
          id,
          endpoint: { composite: "lot42Widget", alias: "bid" },
          payload: { bidder: "alice", amount, atTick },
          origin: "bidder",
        },
        roles("bidder"),
      );

    expect(bid("bid-120", 120).status).toBe("committed");
    expect(bid("bid-129", 129).status).toBe("committed");
    expect(rt.readCommitted().runs.R_lot42.state).toMatchObject({
      highBid: 120,
      bids: 1,
      lastBidStatus: "too_low",
    });
    expect(bid("bid-130", 130).status).toBe("committed");
    expect(rt.readCommitted().runs.R_lot42.state).toMatchObject({
      highBid: 130,
      bidder: "alice",
      bids: 2,
      lastBidStatus: "accepted",
    });
  });

  it("extends only bids inside the anti-sniping window", () => {
    const rt = new Runtime(auctionWorld(), auctionBehaviors());
    const bid = (id: string, amount: number, atTick: number) =>
      rt.submitEvent(
        {
          id,
          endpoint: { composite: "lot42Widget", alias: "bid" },
          payload: { bidder: "alice", amount, atTick },
          origin: "bidder",
        },
        roles("bidder"),
      );

    bid("bid-early", 100, 60);
    expect(rt.readCommitted().runs.R_lot42.state.closesAt).toBe(100);
    bid("bid-boundary", 110, 70);
    expect(rt.readCommitted().runs.R_lot42.state.closesAt).toBe(130);
  });

  it("rejects an unauthorised bidder delivery without staging a transaction", () => {
    const rt = new Runtime(auctionWorld(), auctionBehaviors());
    const outcome = rt.submitEvent(
      {
        id: "bid-unauthorized",
        endpoint: { composite: "lot42Widget", alias: "bid" },
        payload: { bidder: "mallory", amount: 500, atTick: 10 },
        origin: "audience",
      },
      roles("audience"),
    );
    expect(outcome.status).toBe("rejected");
    expect(outcome.generation).toBe(0);
    expect(rt.readCommitted().runs.R_lot42.state).toMatchObject({
      highBid: 0,
      bids: 0,
      lastBidStatus: "none",
    });
  });

  it("rejects a bid on an unsold closed lot", () => {
    const doc = auctionWorld();
    doc.runs.R_lot43.state.status = "unsold";
    const rt = new Runtime(doc, auctionBehaviors());
    rt.submitEvent(
      {
        id: "bid-unsold",
        endpoint: { composite: "lot43Widget", alias: "bid" },
        payload: { bidder: "bob", amount: 500, atTick: 10 },
        origin: "bidder",
      },
      roles("bidder"),
    );
    expect(rt.readCommitted().runs.R_lot43.state).toMatchObject({
      status: "unsold",
      highBid: 0,
      bids: 0,
      lastBidStatus: "closed",
    });
  });

  it("aborts a manager dispatch outside the grant member set", () => {
    const doc = auctionWorld();
    doc.runs.R_captain.grant.memberSet = [{ composite: "lot43Widget" }];
    const rt = new Runtime(doc, auctionBehaviors());
    const outcome = rt.submitEvent(
      {
        id: "tick-outside-grant",
        endpoint: { blockie: "auctionBrain", port: "tick" },
        payload: {},
        origin: "auctioneer",
      },
      roles("auctioneer"),
    );
    expect(outcome.status).toBe("aborted");
    expect(outcome.generation).toBe(0);
    expect(outcome.diagnostics[0].message).toMatch(/memberSet/);
    expect(rt.runtime.outbox).toHaveLength(0);
    expect(rt.readCommitted().runs.R_captain.state).toBe(0);
    expect(rt.readCommitted().runs.R_lot42.state).toMatchObject({ highBid: 0, bids: 0 });
  });

  it("aborts an ungranted payment effect without writing outbox entries", () => {
    const rt = new Runtime(auctionWorld(), auctionBehaviors());
    const outcome = rt.submitEvent(
      {
        id: "charge-ungranted",
        endpoint: { blockie: "settlement42", port: "on_charge" },
        payload: {},
        origin: "auctioneer",
      },
      roles("auctioneer"),
    );
    expect(outcome.status).toBe("aborted");
    expect(outcome.generation).toBe(0);
    expect(outcome.diagnostics[0].message).toMatch(/not granted/);
    expect(rt.runtime.outbox).toHaveLength(0);
    expect(rt.readCommitted().runs.R_pay.state).toBe(0);
  });
});
