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
const LOG = "ChunkTrace.log";
const enabledWorkers = new WeakSet<RPC>();

registerRPC(ENABLE, function (this: RPC) {
  enabledWorkers.add(this);
});

registerRPC(
  LOG,
  function (x: { source: number; position: string; event: string }) {
    console.info(
      `[volume-trace] worker ${x.event} source=${x.source} position=${x.position}`,
    );
  },
);

export function enableChunkWorkerTracing(rpc: RPC) {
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
