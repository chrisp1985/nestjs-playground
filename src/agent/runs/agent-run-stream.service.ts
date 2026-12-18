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
      let previousState: string | undefined;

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
          } else if (!terminal) {
            // A run released for retry is queued again with an error
            // message: a state of its own, not the initial queue. The
            // message is only sent when set, and cleared by the next claim.
            const errorMessage = run.errorMessage ?? null;
            const state = JSON.stringify([run.status, errorMessage]);

            if (state !== previousState) {
              messages.push({
                id: String(cursor),
                type: "run_status",
                data: {
                  status: run.status,
                  ...(errorMessage === null ? {} : { errorMessage }),
                },
              });

              previousState = state;
            }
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
