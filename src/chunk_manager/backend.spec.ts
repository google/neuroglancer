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

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  Chunk,
  ChunkManager,
  ChunkQueueManager,
  ChunkSource,
  DownloadHostKind,
} from "#src/chunk_manager/backend.js";
import { ChunkPriorityTier, ChunkState } from "#src/chunk_manager/base.js";
import { SharedWatchableValue } from "#src/shared_watchable_value.js";
import { fetchOk } from "#src/util/http_request.js";
import type { RPC } from "#src/worker_rpc.js";

// Minimal stand-in for the worker RPC: holds shared objects, drops messages to the frontend.
class FakeRpc {
  private objects = new Map<number, any>();
  private nextId = 1;
  newId() {
    return this.nextId++;
  }
  set(id: number, value: any) {
    this.objects.set(id, value);
  }
  get(id: number) {
    return this.objects.get(id);
  }
  delete(id: number) {
    this.objects.delete(id);
  }
  invoke() {}
}

interface PendingFetch {
  url: string;
  priority: RequestPriority | undefined;
  resolve: () => void;
  aborted: boolean;
}

// Each request stays in flight until the test resolves it.
let pendingFetches: PendingFetch[] = [];

function inFlight() {
  return pendingFetches.filter((f) => !f.aborted);
}

function fakeFetch(input: RequestInfo, init?: RequestInit) {
  return new Promise<Response>((resolve, reject) => {
    const entry: PendingFetch = {
      url: typeof input === "string" ? input : input.url,
      priority: init?.priority,
      resolve: () => {
        pendingFetches = pendingFetches.filter((f) => f !== entry);
        resolve(new Response(new ArrayBuffer(0)));
      },
      aborted: false,
    };
    init?.signal?.addEventListener("abort", () => {
      entry.aborted = true;
      pendingFetches = pendingFetches.filter((f) => f !== entry);
      reject(init.signal!.reason);
    });
    pendingFetches.push(entry);
  });
}

class TestSource extends ChunkSource {
  baseUrl: string | undefined;
  async download(chunk: Chunk, signal: AbortSignal) {
    if (this.baseUrl === undefined) return;
    const response = await fetchOk(`${this.baseUrl}/${chunk.key}`, { signal });
    await response.arrayBuffer();
  }
}

async function settle() {
  for (let i = 0; i < 5; ++i) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

function setup(concurrentDownloads = 100) {
  const rpc = new FakeRpc() as unknown as RPC;
  const value = (v: any) =>
    new SharedWatchableValue(rpc, { id: rpc.newId(), value: v }).rpcId;
  const capacity = (items: number, size: number) => ({
    itemLimit: value(items),
    sizeLimit: value(size),
  });
  const queueManagerId = rpc.newId();
  const queueManager = new ChunkQueueManager(rpc, {
    id: queueManagerId,
    gpuMemoryCapacity: capacity(1e6, 1e12),
    systemMemoryCapacity: capacity(1e6, 1e12),
    downloadCapacity: capacity(concurrentDownloads, Number.POSITIVE_INFINITY),
    computeCapacity: capacity(128, 1e12),
    enablePrefetch: value(true),
  });
  const chunkManagerId = rpc.newId();
  const chunkManager = new ChunkManager(rpc, {
    id: chunkManagerId,
    chunkQueueManager: queueManagerId,
  });
  const requests = new Map<
    TestSource,
    { keys: string[]; tier: ChunkPriorityTier }[]
  >();
  chunkManager.recomputeChunkPriorities.add(() => {
    for (const [source, groups] of requests) {
      for (const { keys, tier } of groups) {
        keys.forEach((key, i) => {
          let chunk = source.chunks.get(key);
          if (chunk === undefined) {
            chunk = source.getNewChunk_(Chunk);
            chunk.initialize(key);
            source.addChunk(chunk);
          }
          chunkManager.requestChunk(
            chunk,
            tier,
            -i,
            ChunkState.SYSTEM_MEMORY_WORKER,
          );
        });
      }
    }
  });
  const makeSource = (baseUrl: string | undefined) => {
    const source = new TestSource(rpc, {
      id: rpc.newId(),
      chunkManager: chunkManagerId,
    });
    source.baseUrl = baseUrl;
    requests.set(source, []);
    return source;
  };
  const request = async (
    source: TestSource,
    prefix: string,
    count: number,
    tier = ChunkPriorityTier.VISIBLE,
  ) => {
    requests.get(source)!.push({
      keys: Array.from({ length: count }, (_, i) => `${prefix}${i}`),
      tier,
    });
    chunkManager.scheduleUpdateChunkPriorities();
    await settle();
  };
  const clearRequests = async (source: TestSource) => {
    requests.set(source, []);
    chunkManager.scheduleUpdateChunkPriorities();
    await settle();
  };
  const downloading = (source: TestSource) =>
    [...source.chunks.values()].filter(
      (c) => c.state === ChunkState.DOWNLOADING,
    ).length;
  return {
    queueManager,
    chunkManager,
    makeSource,
    request,
    clearRequests,
    downloading,
  };
}

describe("per-host download limits", () => {
  beforeEach(() => {
    pendingFetches = [];
    vi.stubGlobal("fetch", fakeFetch);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test("an HTTP/1.1 host gets 6 downloads at a time", async () => {
    const { makeSource, request, downloading } = setup();
    const source = makeSource("https://bucket.s3.amazonaws.com/data");
    await request(source, "c", 20);
    expect(inFlight().length).toBe(6);
    expect(downloading(source)).toBe(6);
    expect(source.downloadHost!.kind).toBe(DownloadHostKind.NETWORK);
    expect(source.downloadHost!.key).toBe("https://bucket.s3.amazonaws.com");
    // Completing a download starts exactly one more.
    inFlight()[0].resolve();
    await settle();
    expect(inFlight().length).toBe(6);
  });

  test("an HTTP/2 host gets up to the overall limit, at most 32", async () => {
    {
      const { makeSource, request } = setup();
      const source = makeSource("https://storage.googleapis.com/bucket");
      await request(source, "c", 50);
      expect(inFlight().length).toBe(32);
    }
    pendingFetches = [];
    {
      const { makeSource, request } = setup(10);
      const source = makeSource("https://storage.googleapis.com/bucket");
      await request(source, "c", 50);
      expect(inFlight().length).toBe(10);
    }
  });

  test("an HTTP/1.1 host gets at most the overall limit", async () => {
    const { makeSource, request } = setup(4);
    const source = makeSource("https://bucket.s3.amazonaws.com/data");
    await request(source, "c", 20);
    expect(inFlight().length).toBe(4);
  });

  test("sources on the same host share its limit; other hosts are separate", async () => {
    const { makeSource, request, downloading } = setup();
    const a = makeSource("https://bucket.s3.amazonaws.com/a");
    const b = makeSource("https://bucket.s3.amazonaws.com/b");
    const c = makeSource("http://localhost:9000/c");
    await request(a, "a", 10);
    await request(b, "b", 10);
    await request(c, "c", 10);
    expect(a.downloadHost).toBe(b.downloadHost);
    // b's first download starts before its host is known.
    expect(downloading(a) + downloading(b)).toBe(7);
    expect(downloading(c)).toBe(6);
    // No more downloads start on the shared host until it is below its limit.
    const s3 = () =>
      inFlight().filter((f) => f.url.includes("s3.amazonaws.com"));
    s3()[0].resolve();
    await settle();
    expect(s3().length).toBe(6);
    s3()[0].resolve();
    await settle();
    expect(s3().length).toBe(6);
  });

  test("visible chunks are fetched with high priority, prefetch with low", async () => {
    const { makeSource, request } = setup();
    const source = makeSource("https://storage.googleapis.com/bucket");
    await request(source, "v", 3, ChunkPriorityTier.VISIBLE);
    await request(source, "p", 3, ChunkPriorityTier.PREFETCH);
    const priorities = Object.fromEntries(
      inFlight().map((f) => [f.url.split("/").pop(), f.priority]),
    );
    expect(priorities).toEqual({
      v0: "high",
      v1: "high",
      v2: "high",
      p0: "low",
      p1: "low",
      p2: "low",
    });
  });

  test("a visible chunk cancels a prefetch download on a full host", async () => {
    const { makeSource, request } = setup();
    const source = makeSource("https://bucket.s3.amazonaws.com/data");
    await request(source, "p", 10, ChunkPriorityTier.PREFETCH);
    expect(inFlight().map((f) => f.url.split("/").pop())).toEqual([
      "p0",
      "p1",
      "p2",
      "p3",
      "p4",
      "p5",
    ]);
    await request(source, "v", 2, ChunkPriorityTier.VISIBLE);
    const urls = inFlight().map((f) => f.url.split("/").pop());
    expect(urls.length).toBe(6);
    expect(urls).toContain("v0");
    expect(urls).toContain("v1");
    // The lowest-priority prefetch downloads were cancelled.
    expect(urls).not.toContain("p5");
    expect(urls).not.toContain("p4");
  });

  test("visible chunks don't cancel each other", async () => {
    const { makeSource, request } = setup();
    const source = makeSource("https://bucket.s3.amazonaws.com/data");
    await request(source, "a", 6);
    await request(source, "b", 6);
    // b0 has the same priority as a0 and higher than a1..a5, but a host never cancels a download
    // for another in the same tier.
    expect(inFlight().map((f) => f.url.split("/").pop())).toEqual([
      "a0",
      "a1",
      "a2",
      "a3",
      "a4",
      "a5",
    ]);
  });

  test("chunks no longer needed don't start", async () => {
    const { makeSource, request, clearRequests } = setup();
    const source = makeSource("https://bucket.s3.amazonaws.com/data");
    await request(source, "c", 20);
    await clearRequests(source);
    // Downloads already started continue; queued ones are dropped.
    expect(source.chunks.size).toBe(6);
    for (const f of inFlight()) f.resolve();
    await settle();
    expect(inFlight().length).toBe(0);
  });

  test("a source whose downloads make no requests has no host limit", async () => {
    const { makeSource, request, downloading } = setup(50);
    const source = makeSource(undefined);
    await request(source, "c", 20);
    expect(source.downloadHost!.kind).toBe(DownloadHostKind.NONE);
    expect(downloading(source)).toBe(0);
    expect(
      [...source.chunks.values()].every(
        (c) => c.state === ChunkState.SYSTEM_MEMORY_WORKER,
      ),
    ).toBe(true);
  });
});
