import { Injectable, MessageEvent } from "@nestjs/common";

import {
  Observable,
  timer,
  exhaustMap,
  concatMap,
  takeWhile,
  from,
  defer,
} from "rxjs";

import { AgentRunService } from "./agent-run.service.js";

@Injectable()
export class AgentRunStreamService {
  constructor(private readonly runs: AgentRunService) {}

  stream(runId: string, afterSequence = 0): Observable<MessageEvent> {
    return defer(() => {
      let cursor = afterSequence;
      let previousStatus: string | undefined;

      return timer(0, 1000).pipe(
        exhaustMap(async () => {
          const run = await this.runs.findById(runId);

          if (!run) {
            throw new Error("Agent run not found");
          }

          const events = await this.runs.listEvents(runId, cursor);

          const messages: MessageEvent[] = events.map((event) => ({
            id: String(event.sequence),
            type: "agent_event",
            data: event,
          }));

          if (events.length > 0) {
            cursor = events[events.length - 1].sequence;
          }

          const terminal =
            run.status === "completed" || run.status === "failed";

          const finished = terminal && events.length < 100;

          if (finished) {
            messages.push({
              id: String(cursor),
              type: "run_finished",
              data: {
                status: run.status,
              },
            });
          } else if (!terminal && run.status !== previousStatus) {
            messages.push({
              id: String(cursor),
              type: "run_status",
              data: {
                status: run.status,
              },
            });

            previousStatus = run.status;
          }

          return {
            messages,
            finished,
          };
        }),

        takeWhile((batch) => !batch.finished, true),

        concatMap((batch) => from(batch.messages)),
      );
    });
  }
}
