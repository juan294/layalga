import type { ModelStreamEvent } from "@strands-agents/sdk";

import { ScriptedModel } from "../scripted-model";

/** Fails the run mid-execution, after `before` has changed its ownership. */
export class InterruptedModel extends ScriptedModel {
  constructor(private readonly before: () => Promise<unknown>) {
    super([]);
  }

  // eslint-disable-next-line require-yield
  override async *stream(): AsyncIterable<ModelStreamEvent> {
    await this.before();
    throw new Error("the worker is interrupted");
  }
}
