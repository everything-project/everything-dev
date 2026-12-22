import { describe, expect, it } from "vitest";
import { appendLiveEvent, LIVE_STREAM_ROW_CAP, type LiveThingRow } from "./-live-stream-buffer";

interface TestEvent {
  thingId: string;
}

describe("live stream buffer", () => {
  it("keeps replayed payloads as separate rows — uniqueness comes from the receipt id, not the payload", () => {
    let rows: Array<LiveThingRow<TestEvent>> = [];
    rows = appendLiveEvent(rows, 0, { thingId: "thing-1" });
    rows = appendLiveEvent(rows, 1, { thingId: "thing-1" });
    expect(rows).toHaveLength(2);
    expect(rows.map((entry) => entry.receiptId)).toEqual([1, 0]);
  });

  it("keeps the newest rows under the cap — oldest received rows drop first", () => {
    let rows: Array<LiveThingRow<TestEvent>> = [];
    for (let receiptId = 0; receiptId < LIVE_STREAM_ROW_CAP + 50; receiptId += 1) {
      rows = appendLiveEvent(rows, receiptId, { thingId: `thing-${receiptId}` });
    }
    expect(rows).toHaveLength(LIVE_STREAM_ROW_CAP);
    expect(rows[0]?.receiptId).toBe(LIVE_STREAM_ROW_CAP + 49);
    expect(rows.at(-1)?.receiptId).toBe(50);
  });
});
