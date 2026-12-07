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

import type { RPC } from "#src/worker_rpc.js";
import { registerRPC } from "#src/worker_rpc.js";

const ENABLE = "ChunkTrace.enable";
const ENABLED = "ChunkTrace.enabled";
const LOG = "ChunkTrace.log";
const PING = "ChunkTrace.ping";
const PONG = "ChunkTrace.pong";
const enabledWorkers = new WeakSet<RPC>();
const pendingPings = new WeakMap<
  RPC,
  { timer: ReturnType<typeof setTimeout>; trace: (event: string) => void }
>();

registerRPC(ENABLE, function (this: RPC) {
  enabledWorkers.add(this);
  this.invoke(ENABLED, {});
});

registerRPC(ENABLED, function () {
  console.info("[volume-trace] main chunk worker tracing acknowledged");
});

registerRPC(
  LOG,
  function (x: { source: number; position: string; event: string }) {
    console.info(
      `[volume-trace] worker ${x.event} source=${x.source} position=${x.position}`,
    );
  },
);

registerRPC(PING, function (this: RPC) {
  this.invoke(PONG, {});
});

registerRPC(PONG, function (this: RPC) {
  const ping = pendingPings.get(this);
  if (ping === undefined) return;
  pendingPings.delete(this);
  clearTimeout(ping.timer);
  ping.trace("main chunk worker ping replied");
});

export function pingChunkWorker(rpc: RPC, trace: (event: string) => void) {
  // A volume read can have many pending chunks on the same worker.
  if (pendingPings.has(rpc)) return;
  const timer = setTimeout(
    () => trace("main chunk worker ping still unanswered after 5s"),
    5000,
  );
  pendingPings.set(rpc, { timer, trace });
  trace("main chunk worker ping requested");
  rpc.invoke(PING, {});
}

export function enableChunkWorkerTracing(rpc: RPC, worker: Worker) {
  worker.addEventListener("error", (event) => {
    console.info(
      `[volume-trace] main chunk worker error message=${JSON.stringify(event.message)} file=${JSON.stringify(event.filename)} line=${event.lineno}:${event.colno}`,
    );
  });
  worker.addEventListener("messageerror", () => {
    console.info("[volume-trace] main chunk worker messageerror");
  });
  console.info("[volume-trace] main chunk worker tracing requested");
  rpc.invoke(ENABLE, {});
}

export function getChunkWorkerTrace(
  rpc: RPC,
  source: number,
  position: Float32Array,
) {
  if (!enabledWorkers.has(rpc)) return undefined;
  const key = position.join(",");
  // Relay through the page so WebDriver captures worker milestones.
  return (event: string) => rpc.invoke(LOG, { source, position: key, event });
}
