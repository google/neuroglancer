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
const HEARTBEAT_INTERVAL_MS = 1000;
const PING_TIMEOUT_MS = 5000;
interface WorkerHeartbeat {
  sequence: number;
  lastEvent: string;
  rpcPingId: number;
  probeId?: number;
  checkpoint?: boolean;
}
interface PageWorkerStatus {
  port: MessagePort;
  heartbeat?: WorkerHeartbeat;
  receivedAt?: number;
  probeId?: number;
}
const workerStatus = new WeakMap<
  RPC,
  { lastEvent: string; rpcPingId: number; checkpoint: () => void }
>();
const pageStatus = new WeakMap<RPC, PageWorkerStatus>();
let nextPingId = 0;
const pendingPings = new WeakMap<
  RPC,
  { timer: ReturnType<typeof setTimeout>; trace: (event: string) => void }
>();

registerRPC(ENABLE, function (this: RPC, { port }: { port: MessagePort }) {
  const status = {
    lastEvent: "tracing enabled",
    rpcPingId: 0,
    checkpoint: () => heartbeat(undefined, true),
  };
  workerStatus.set(this, status);
  let sequence = 0;
  const heartbeat = (probeId?: number, checkpoint?: boolean) => {
    const message: WorkerHeartbeat = {
      sequence: checkpoint ? sequence : ++sequence,
      lastEvent: status.lastEvent,
      rpcPingId: status.rpcPingId,
      probeId,
      checkpoint,
    };
    port.postMessage(message);
  };
  port.onmessage = ({ data }: MessageEvent<number>) => heartbeat(data);
  heartbeat();
  setInterval(heartbeat, HEARTBEAT_INTERVAL_MS);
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

registerRPC(PING, function (this: RPC, { id }: { id: number }) {
  const status = workerStatus.get(this);
  if (status !== undefined) status.rpcPingId = id;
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
  const id = ++nextPingId;
  const status = pageStatus.get(rpc);
  const initialSequence = status?.heartbeat?.sequence ?? 0;
  const timer = setTimeout(() => {
    const heartbeat = status?.heartbeat;
    trace(
      `main chunk worker ping still unanswered after 5s heartbeatAdvanced=${(heartbeat?.sequence ?? 0) > initialSequence} heartbeatAgeMs=${status?.receivedAt === undefined ? "unknown" : Math.round(performance.now() - status.receivedAt)} independentProbeReplied=${status?.probeId === id} rpcPingHandled=${heartbeat?.rpcPingId === id} lastWorkerEvent=${JSON.stringify(heartbeat?.lastEvent ?? "unknown")}`,
    );
  }, PING_TIMEOUT_MS);
  pendingPings.set(rpc, { timer, trace });
  trace("main chunk worker ping requested");
  status?.port.postMessage(id);
  rpc.invoke(PING, { id });
}

export function enableChunkWorkerTracing(rpc: RPC, worker: Worker) {
  const onError = (event: ErrorEvent) => {
    console.info(
      `[volume-trace] main chunk worker error message=${JSON.stringify(event.message)} file=${JSON.stringify(event.filename)} line=${event.lineno}:${event.colno}`,
    );
  };
  const onMessageError = () => {
    console.info("[volume-trace] main chunk worker messageerror");
  };
  worker.addEventListener("error", onError);
  worker.addEventListener("messageerror", onMessageError);
  const { port1, port2 } = new MessageChannel();
  const status: PageWorkerStatus = { port: port1 };
  pageStatus.set(rpc, status);
  port1.onmessage = ({ data }: MessageEvent<WorkerHeartbeat>) => {
    if (status.heartbeat === undefined) {
      console.info(
        "[volume-trace] main chunk worker independent heartbeat received",
      );
    }
    status.heartbeat = data;
    if (data.checkpoint) {
      console.info(
        `[volume-trace] main chunk worker independent checkpoint ${data.lastEvent}`,
      );
    } else {
      status.receivedAt = performance.now();
    }
    if (data.probeId !== undefined) status.probeId = data.probeId;
  };
  port1.onmessageerror = () => {
    console.info("[volume-trace] main chunk worker heartbeat messageerror");
  };
  console.info("[volume-trace] main chunk worker tracing requested");
  rpc.invoke(ENABLE, { port: port2 }, [port2]);
  return () => {
    worker.removeEventListener("error", onError);
    worker.removeEventListener("messageerror", onMessageError);
    port1.close();
    pageStatus.delete(rpc);
    const ping = pendingPings.get(rpc);
    if (ping !== undefined) clearTimeout(ping.timer);
    pendingPings.delete(rpc);
  };
}

export function getChunkWorkerTrace(
  rpc: RPC,
  source: number,
  position: Float32Array,
) {
  const status = workerStatus.get(rpc);
  if (status === undefined) return undefined;
  const key = position.join(",");
  // Relay through the page so WebDriver captures worker milestones.
  return (event: string, checkpoint = false) => {
    status.lastEvent = `${event} source=${source} position=${key}`;
    if (checkpoint) status.checkpoint();
    rpc.invoke(LOG, { source, position: key, event });
  };
}
