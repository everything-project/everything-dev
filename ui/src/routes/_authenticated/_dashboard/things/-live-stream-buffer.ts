export interface LiveThingRow<Event> {
  receiptId: number;
  event: Event;
}

export const LIVE_STREAM_ROW_CAP = 200;

export function appendLiveEvent<Event>(
  rows: Array<LiveThingRow<Event>>,
  receiptId: number,
  event: Event,
): Array<LiveThingRow<Event>> {
  return [{ receiptId, event }, ...rows].slice(0, LIVE_STREAM_ROW_CAP);
}
