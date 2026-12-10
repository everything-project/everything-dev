import { Context, DateTime, Effect } from "effect";

export interface CompositionMapStatus {
  status: "ok";
  timestamp: string;
}

export class CompositionMapService {
  ping(): Effect.Effect<CompositionMapStatus> {
    return Effect.map(DateTime.now, (now) => ({
      status: "ok" as const,
      timestamp: DateTime.formatIso(now),
    }));
  }
}

export class CompositionMapClient extends Context.Service<
  CompositionMapClient,
  CompositionMapService
>()("composition-map/Client") {}
