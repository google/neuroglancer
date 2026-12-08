/**
 * @license
 * Copyright 2019 Google Inc.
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

import type { AsyncComputationSpec } from "#src/async_computation/index.js";

let numWorkers = 0;
const freeWorkers: Worker[] = [];
const workersAwaitingReady = new Set<number>();
type TaskTrace = (event: string, checkpoint?: boolean) => void;
const workerState = new WeakMap<Worker, { id: number; taskId?: number }>();
const pendingTasks = new Map<
  number,
  { msg: any; transfer: Transferable[] | undefined; cleanup?: () => void }
>();
const tasks = new Map<
  number,
  {
    resolve: (value: any) => void;
    reject: (error: any) => void;
    trace?: TaskTrace;
  }
>();
// On Safari, `navigator.hardwareConcurrency` is not defined.
const maxWorkers =
  typeof navigator.hardwareConcurrency === "undefined"
    ? 4
    : Math.min(12, navigator.hardwareConcurrency);
let nextTaskId = 0;

function sendTask(
  worker: Worker,
  id: number,
  msg: unknown,
  transfer: Transferable[] | undefined,
) {
  const state = workerState.get(worker)!;
  state.taskId = id;
  const trace = tasks.get(id)?.trace;
  trace?.(`worker=${state.id} postMessage starting`);
  worker.postMessage(msg, transfer as Transferable[]);
  trace?.(`worker=${state.id} postMessage returned`);
}

function returnWorker(worker: Worker) {
  for (const [id, task] of pendingTasks) {
    pendingTasks.delete(id);
    task.cleanup?.();
    sendTask(worker, id, task.msg, task.transfer);
    return;
  }
  freeWorkers.push(worker);
}

function launchWorker(trace?: TaskTrace) {
  const state: { id: number; taskId?: number } = { id: ++numWorkers };
  trace?.(
    `worker=${state.id} constructor starting awaitingReady=[${Array.from(workersAwaitingReady).join(",")}]`,
    true,
  );
  // Note: For compatibility with multiple bundlers, a browser-compatible URL
  // must be used with `new URL`, which means a Node.js subpath import like
  // "#src/async_computation.bundle.js" cannot be used.
  const worker = new Worker(
    /* webpackChunkName: "neuroglancer_async_computation" */
    new URL("../async_computation.bundle.js", import.meta.url),
    { type: "module" },
  );
  workersAwaitingReady.add(state.id);
  trace?.(`worker=${state.id} constructor returned`, true);
  workerState.set(worker, state);
  let ready = false;
  const traceWorkerEvent = (event: string) => {
    if (state.taskId !== undefined) {
      tasks.get(state.taskId)?.trace?.(`worker=${state.id} ${event}`);
    } else {
      for (const id of pendingTasks.keys()) {
        tasks.get(id)?.trace?.(`worker=${state.id} ${event}`);
      }
    }
  };
  traceWorkerEvent("starting");
  worker.addEventListener("error", (event) =>
    traceWorkerEvent(`error ready=${ready}: ${event.message}`),
  );
  worker.addEventListener("messageerror", () =>
    traceWorkerEvent(`messageerror ready=${ready}`),
  );
  worker.onmessage = (msg) => {
    // First message indicates worker is ready.
    if (!ready) {
      ready = true;
      workersAwaitingReady.delete(state.id);
      traceWorkerEvent("ready");
      returnWorker(worker);
      return;
    }
    const { id, value, error, progress } = msg.data as {
      id: number;
      value?: any;
      error?: string;
      progress?: string;
    };
    const callbacks = tasks.get(id)!;
    if (progress !== undefined) {
      callbacks?.trace?.(`worker=${state.id} ${progress}`);
      return;
    }
    callbacks?.trace?.(
      `reply received from worker=${state.id}${error === undefined ? "" : ` error=${error}`}`,
    );
    state.taskId = undefined;
    returnWorker(worker);
    tasks.delete(id);
    if (callbacks === undefined) return;
    if (error !== undefined) {
      callbacks.reject(error);
    } else {
      callbacks.resolve(value);
    }
  };
}

export function requestAsyncComputation<
  Signature extends (...args: any) => any,
>(
  request: AsyncComputationSpec<Signature>,
  signal: AbortSignal | undefined,
  transfer: Transferable[] | undefined,
  ...args: Parameters<Signature>
): Promise<ReturnType<Signature>> {
  return requestTracedAsyncComputation(
    request,
    signal,
    transfer,
    undefined,
    ...args,
  );
}

export function requestTracedAsyncComputation<
  Signature extends (...args: any) => any,
>(
  request: AsyncComputationSpec<Signature>,
  signal: AbortSignal | undefined,
  transfer: Transferable[] | undefined,
  traceEvent: TaskTrace | undefined,
  ...args: Parameters<Signature>
): Promise<ReturnType<Signature>> {
  const id = nextTaskId++;
  const trace = traceEvent
    ? (event: string, checkpoint?: boolean) =>
        traceEvent(`decode task=${id} ${event}`, checkpoint)
    : undefined;
  const msg = { t: request.id, id, args, ...(trace ? { trace: true } : {}) };

  signal?.throwIfAborted();

  const promise = new Promise<ReturnType<Signature>>((resolve, reject) => {
    tasks.set(id, { resolve, reject, trace });
  });

  if (freeWorkers.length !== 0) {
    sendTask(freeWorkers.pop()!, id, msg, transfer);
  } else {
    let cleanup: (() => void) | undefined;
    if (signal !== undefined) {
      function abortHandler() {
        pendingTasks.delete(id);
        const task = tasks.get(id)!;
        tasks.delete(id);
        task.reject(signal!.reason);
      }
      signal.addEventListener("abort", abortHandler, { once: true });
      cleanup = () => {
        signal.removeEventListener("abort", abortHandler);
      };
    }
    pendingTasks.set(id, { msg, transfer, cleanup });
    trace?.(
      `queued pending=${pendingTasks.size} workers=${numWorkers}/${maxWorkers}`,
    );
    if (tasks.size > numWorkers && numWorkers < maxWorkers) {
      launchWorker(trace);
    }
  }

  if (trace) {
    const timer = setTimeout(() => {
      trace(`still pending inQueue=${pendingTasks.has(id)}`);
    }, 5000);
    return promise.finally(() => clearTimeout(timer));
  }
  return promise;
}
