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
  fetchOk,
  HttpError,
  observeFetchesWithSignal,
  setMaxRequestsPerOrigin,
} from "#src/util/http_request.js";

interface PendingFetch {
  url: string;
  resolve: (status?: number) => void;
  fail: () => void;
}

// Each request stays in flight until the test resolves it.
let pending: PendingFetch[] = [];

function fakeFetch(input: RequestInfo, init?: RequestInit) {
  return new Promise<Response>((resolve, reject) => {
    const entry: PendingFetch = {
      url: typeof input === "string" ? input : input.url,
      resolve: (status = 200) => {
        pending = pending.filter((f) => f !== entry);
        resolve(new Response(status === 200 ? "{}" : null, { status }));
      },
      fail: () => {
        pending = pending.filter((f) => f !== entry);
        reject(new TypeError("Failed to fetch"));
      },
    };
    init?.signal?.addEventListener("abort", () => {
      pending = pending.filter((f) => f !== entry);
      reject(init.signal!.reason);
    });
    pending.push(entry);
  });
}

async function settle() {
  for (let i = 0; i < 5; ++i) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

function start(urls: string[], init?: RequestInit) {
  return urls.map((url) => {
    const promise = fetchOk(url, init);
    // Avoid unhandled rejections; tests inspect results explicitly.
    promise.catch(() => {});
    return promise;
  });
}

const s3 = (key: string) => `https://bucket.s3.amazonaws.com/${key}`;
const gcs = (key: string) => `https://storage.googleapis.com/bucket/${key}`;
const keys = (n: number, prefix = "k") =>
  Array.from({ length: n }, (_, i) => `${prefix}${i}`);

describe("fetchOk per-origin request limit", () => {
  beforeEach(() => {
    pending = [];
    vi.stubGlobal("fetch", fakeFetch);
  });
  afterEach(() => {
    setMaxRequestsPerOrigin(undefined);
    vi.unstubAllGlobals();
  });

  test("requests beyond the limit wait, in order, for a free slot", async () => {
    setMaxRequestsPerOrigin(3);
    const results = start(keys(10).map(s3));
    await settle();
    expect(pending.map((f) => f.url)).toEqual(keys(3).map(s3));
    pending[1].resolve();
    await settle();
    expect(pending.map((f) => f.url)).toEqual(
      ["k0", "k2", "k3"].map((k) => s3(k)),
    );
    while (pending.length > 0) {
      for (const f of pending) f.resolve();
      await settle();
      expect(pending.length).toBeLessThanOrEqual(3);
    }
    await Promise.all(results);
  });

  test("each origin has its own limit", async () => {
    setMaxRequestsPerOrigin(2);
    start([...keys(5, "a").map(s3), ...keys(5, "b").map(gcs)]);
    await settle();
    expect(pending.length).toBe(4);
  });

  test("the limit depends on the protocol of the host", async () => {
    start([...keys(100, "a").map(s3), ...keys(100, "b").map(gcs)]);
    await settle();
    expect(pending.filter((f) => f.url.includes("amazonaws")).length).toBe(32);
    expect(pending.filter((f) => f.url.includes("googleapis")).length).toBe(64);
  });

  test("a failed or not-found request frees its slot", async () => {
    setMaxRequestsPerOrigin(1);
    const [a, b, c] = start(["a", "b", "c"].map(s3));
    await settle();
    pending[0].fail();
    await expect(a).rejects.toMatchObject({ status: 0 });
    await settle();
    pending[0].resolve(404);
    await expect(b).rejects.toBeInstanceOf(HttpError);
    await settle();
    pending[0].resolve();
    await expect(c).resolves.toBeInstanceOf(Response);
  });

  test("a request aborted while waiting gives up its place", async () => {
    setMaxRequestsPerOrigin(1);
    const controller = new AbortController();
    const [, waiting] = start([s3("a")]).concat(
      start([s3("b")], { signal: controller.signal }),
    );
    start([s3("c")]);
    await settle();
    controller.abort(new Error("aborted"));
    await expect(waiting).rejects.toThrow("aborted");
    pending[0].resolve();
    await settle();
    expect(pending.map((f) => f.url)).toEqual([s3("c")]);
  });

  test("chunk downloads observed by the chunk queue are not limited", async () => {
    setMaxRequestsPerOrigin(1);
    const controller = new AbortController();
    observeFetchesWithSignal(controller.signal, () => undefined);
    start(keys(5).map(s3), { signal: controller.signal });
    await settle();
    expect(pending.length).toBe(5);
  });

  test("data: URLs are not limited", async () => {
    setMaxRequestsPerOrigin(1);
    start(["data:,a", "data:,b", "data:,c"]);
    await settle();
    expect(pending.length).toBe(3);
  });
});
