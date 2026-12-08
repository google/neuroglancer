/**
 * @license
 * Copyright 2026 Google Inc.
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *      http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import { afterEach, expect, it, vi } from "vitest";
import { asyncComputation } from "#src/async_computation/index.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

it("checkpoints which earlier workers have not sent a ready message to the pool", async () => {
  const workers: MockWorker[] = [];
  class MockWorker extends EventTarget {
    onmessage?: (event: MessageEvent) => void;

    constructor() {
      super();
      workers.push(this);
    }

    postMessage({ id }: { id: number }) {
      queueMicrotask(() => this.receive({ id, value: id }));
    }

    receive(data: unknown) {
      this.onmessage?.(new MessageEvent("message", { data }));
    }
  }

  vi.stubGlobal("Worker", MockWorker);
  vi.stubGlobal("navigator", { hardwareConcurrency: 3 });
  const { requestTracedAsyncComputation } = await import(
    "#src/async_computation/request.js"
  );
  const operation = asyncComputation<() => number>("decode");
  const trace = vi.fn();

  const first = requestTracedAsyncComputation(
    operation,
    undefined,
    undefined,
    undefined,
  );
  const second = requestTracedAsyncComputation(
    operation,
    undefined,
    undefined,
    trace,
  );
  workers[0].receive(null);
  workers[1].receive(null);
  const third = requestTracedAsyncComputation(
    operation,
    undefined,
    undefined,
    trace,
  );
  workers[2].receive(null);
  await expect(Promise.all([first, second, third])).resolves.toEqual([0, 1, 2]);

  expect(trace).toHaveBeenCalledWith(
    "decode task=1 worker=2 constructor starting awaitingReady=[1]",
    true,
  );
  expect(trace).toHaveBeenCalledWith(
    "decode task=2 worker=3 constructor starting awaitingReady=[]",
    true,
  );
});
