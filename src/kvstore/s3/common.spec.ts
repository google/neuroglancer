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
import type { BaseKvStoreProvider } from "#src/kvstore/context.js";
import type { KvStore } from "#src/kvstore/index.js";
import type { KvStoreProviderRegistry } from "#src/kvstore/register.js";
import {
  getS3ReadEndpoints,
  registerProviders,
  S3KvStoreBase,
} from "#src/kvstore/s3/common.js";

function getS3Provider(): BaseKvStoreProvider {
  const providers: BaseKvStoreProvider[] = [];
  const registry = {
    registerBaseKvStoreProvider: (
      factory: (context: any) => BaseKvStoreProvider,
    ) => providers.push(factory({})),
  } as unknown as KvStoreProviderRegistry<any>;
  registerProviders(registry, S3KvStoreBase);
  return providers.find((p) => p.scheme === "s3")!;
}

function getStore(bucket: string): KvStore {
  return getS3Provider().getKvStore({
    url: `s3://${bucket}/`,
    scheme: "s3",
    suffix: `//${bucket}/`,
  }).store;
}

// Region of each fake bucket whose CORS configuration exposes `x-amz-bucket-region`.  The region
// is looked up once per bucket per module instance, so each test uses its own bucket names.
const exposedRegions = new Map<string, string>([
  ["spread-bucket", "us-west-2"],
  ["one-zarr-bucket", "us-west-2"],
  ["range-bucket", "us-west-2"],
  ["shared-lookup-bucket", "eu-central-1"],
  ["write-bucket", "us-west-2"],
  ["china-bucket", "cn-north-1"],
  ["blocked-endpoint-bucket", "us-west-2"],
  ["missing-object-bucket", "us-west-2"],
]);
const failingRegionLookups = new Set(["failing-lookup-bucket"]);

let requestedUrls: string[] = [];
let regionLookups: string[] = [];
// Requests for which the stubbed fetch fails with a network error, as a browser reports a
// blocked host or a response without CORS headers.
let failsWithNetworkError: (url: string) => boolean = () => false;

async function readUrl(store: KvStore, key: string) {
  requestedUrls = [];
  await store.read(key, {});
  return requestedUrls[0].split("?")[0];
}

const prefix = "mosaic/image";
const tile = (i: number) => `${prefix}/tile_${i}.ome.zarr`;

function countReadBases(counts: Map<string, number>, url: string) {
  const base = url.slice(0, url.indexOf(prefix));
  counts.set(base, (counts.get(base) ?? 0) + 1);
}

describe("S3 read endpoints", () => {
  beforeEach(() => {
    regionLookups = [];
    requestedUrls = [];
    failsWithNetworkError = () => false;
    vi.stubGlobal("fetch", async (input: RequestInfo, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.url;
      const root = url.match(/^https:\/\/([^/]+)\.s3\.amazonaws\.com\/$/);
      if (root !== null && init?.method === "HEAD") {
        const bucket = root[1];
        regionLookups.push(bucket);
        if (failingRegionLookups.has(bucket)) {
          throw new TypeError("Failed to fetch");
        }
        // S3 always sends the header; a browser hides it unless CORS exposes it.
        const region = exposedRegions.get(bucket);
        return new Response(null, {
          headers:
            region === undefined ? {} : { "x-amz-bucket-region": region },
        });
      }
      requestedUrls.push(url);
      if (failsWithNetworkError(url)) throw new TypeError("Failed to fetch");
      const response = new Response("{}");
      Object.defineProperty(response, "url", { value: url });
      return response;
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test("endpoints derived from the region", () => {
    expect(getS3ReadEndpoints("my-bucket", "us-west-2")).toEqual([
      "https://my-bucket.s3.amazonaws.com/",
      "https://my-bucket.s3.us-west-2.amazonaws.com/",
      "https://s3.us-west-2.amazonaws.com/my-bucket/",
      "https://my-bucket.s3.dualstack.us-west-2.amazonaws.com/",
      "https://s3.dualstack.us-west-2.amazonaws.com/my-bucket/",
    ]);
    expect(getS3ReadEndpoints("my.bucket", "us-gov-west-1")).toEqual([
      "https://my.bucket.s3.amazonaws.com/",
      "https://s3.us-gov-west-1.amazonaws.com/my.bucket/",
      "https://s3.dualstack.us-gov-west-1.amazonaws.com/my.bucket/",
    ]);
    for (const region of [
      undefined,
      "",
      "cn-north-1",
      "evil.com/x",
      "US-WEST-2",
    ]) {
      expect(getS3ReadEndpoints("my-bucket", region)).toEqual([
        "https://my-bucket.s3.amazonaws.com/",
      ]);
    }
  });

  test("objects inside one zarr hierarchy are spread over the 5 endpoints", async () => {
    const store = getStore("one-zarr-bucket");
    const counts = new Map<string, number>();
    for (let i = 0; i < 500; ++i) {
      const url = await readUrl(store, `${tile(7)}/0/0/0/${i}`);
      expect(url).toMatch(new RegExp(`/tile_7\\.ome\\.zarr/0/0/0/${i}$`));
      countReadBases(counts, url);
    }
    expect(counts.size).toBe(5);
    for (const n of counts.values()) {
      expect(n).toBeGreaterThan(500 / 5 / 2);
    }
  });

  test("range reads of one object are spread over the 5 endpoints", async () => {
    const store = getStore("range-bucket");
    const key = `${tile(0)}/0/c/0/0/0`;
    const counts = new Map<string, number>();
    for (let i = 0; i < 500; ++i) {
      requestedUrls = [];
      await store.read(key, { byteRange: { offset: i * 4096, length: 4096 } });
      const url = requestedUrls[0].split("?")[0];
      expect(url.endsWith(`/${key}`)).toBe(true);
      countReadBases(counts, url);
    }
    expect(counts.size).toBe(5);
    for (const n of counts.values()) {
      expect(n).toBeGreaterThan(500 / 5 / 2);
    }
    // The same range always goes to the same endpoint.
    const ranged = async () => {
      requestedUrls = [];
      await store.read(key, { byteRange: { offset: 8192, length: 4096 } });
      return requestedUrls[0].split("?")[0];
    };
    expect(await ranged()).toBe(await ranged());
  });

  test("tiles are spread over the 5 endpoints of the bucket's region", async () => {
    const store = getStore("spread-bucket");
    const counts = new Map<string, number>();
    for (let i = 0; i < 452; ++i) {
      countReadBases(counts, await readUrl(store, `${tile(i)}/.zattrs`));
    }
    expect([...counts.keys()].sort()).toEqual([
      "https://s3.dualstack.us-west-2.amazonaws.com/spread-bucket/",
      "https://s3.us-west-2.amazonaws.com/spread-bucket/",
      "https://spread-bucket.s3.amazonaws.com/",
      "https://spread-bucket.s3.dualstack.us-west-2.amazonaws.com/",
      "https://spread-bucket.s3.us-west-2.amazonaws.com/",
    ]);
    for (const n of counts.values()) {
      expect(n).toBeGreaterThan(452 / 5 / 2);
    }
  });

  test("the region is looked up once per bucket", async () => {
    const counts = new Map<string, number>();
    await Promise.all(
      Array.from({ length: 50 }, (_, i) =>
        getStore("shared-lookup-bucket")
          .read(`${tile(i)}/.zattrs`, {})
          .then(() => {}),
      ),
    );
    for (const url of requestedUrls) countReadBases(counts, url.split("?")[0]);
    expect(regionLookups).toEqual(["shared-lookup-bucket"]);
    expect(counts.size).toBe(5);
  });

  test.each([
    ["header not exposed", "hidden-region-bucket"],
    ["lookup fails", "failing-lookup-bucket"],
    ["region in another partition", "china-bucket"],
  ])("%s: reads use the virtual-hosted endpoint only", async (_, bucket) => {
    const store = getStore(bucket);
    for (let i = 0; i < 20; ++i) {
      expect(await readUrl(store, `${tile(i)}/.zattrs`)).toBe(
        `https://${bucket}.s3.amazonaws.com/${tile(i)}/.zattrs`,
      );
    }
    expect(regionLookups).toEqual([bucket]);
  });

  test("buckets with dots in their name don't look up the region", async () => {
    const store = getStore("dotted.bucket");
    expect(await readUrl(store, `${tile(0)}/.zattrs`)).toBe(
      `https://dotted.bucket.s3.amazonaws.com/${tile(0)}/.zattrs`,
    );
    expect(regionLookups).toEqual([]);
  });

  test("writes go to the virtual-hosted endpoint", async () => {
    const store = getStore("write-bucket");
    for (let i = 0; i < 20; ++i) {
      requestedUrls = [];
      await store.write!(`${tile(i)}/.zattrs`, new ArrayBuffer(0));
      expect(requestedUrls[0]).toBe(
        `https://write-bucket.s3.amazonaws.com/${tile(i)}/.zattrs`,
      );
    }
  });

  test("an endpoint that fails while the global endpoint works is dropped", async () => {
    const bucket = "blocked-endpoint-bucket";
    failsWithNetworkError = (url) => url.includes(".dualstack.");
    const store = getStore(bucket);
    for (let i = 0; i < 100; ++i) {
      requestedUrls = [];
      const response = await store.read(`${tile(i)}/.zattrs`, {});
      expect(response).toBeDefined();
      const last = requestedUrls[requestedUrls.length - 1].split("?")[0];
      expect(last).not.toContain(".dualstack.");
      if (requestedUrls.length > 1) {
        expect(requestedUrls[0]).toContain(".dualstack.");
        expect(last).toBe(
          `https://${bucket}.s3.amazonaws.com/${tile(i)}/.zattrs`,
        );
      }
    }
    // Both dual-stack endpoints have been dropped: no request goes to them any more.
    const counts = new Map<string, number>();
    for (let i = 100; i < 300; ++i) {
      const url = await readUrl(store, `${tile(i)}/.zattrs`);
      expect(url).not.toContain(".dualstack.");
      countReadBases(counts, url);
    }
    expect(counts.size).toBe(3);
  });

  test("an endpoint is kept if the global endpoint fails too", async () => {
    const bucket = "missing-object-bucket";
    failsWithNetworkError = (url) => url.includes("/missing");
    const store = getStore(bucket);
    let retried = 0;
    for (let i = 0; i < 20; ++i) {
      requestedUrls = [];
      expect(await store.read(`${tile(i)}/missing`, {})).toBeUndefined();
      if (requestedUrls.length > 1) {
        ++retried;
        expect(requestedUrls[1].split("?")[0]).toBe(
          `https://${bucket}.s3.amazonaws.com/${tile(i)}/missing`,
        );
      }
    }
    expect(retried).toBeGreaterThan(0);
    const counts = new Map<string, number>();
    for (let i = 0; i < 452; ++i) {
      countReadBases(counts, await readUrl(store, `${tile(i)}/.zattrs`));
    }
    expect(counts.size).toBe(5);
  });

  test("creating a store doesn't look up the region; the first read does", async () => {
    // The data source box creates a store for each partial URL as it is typed.
    for (const partial of ["l", "la", "laz", "lazy", "lazy-", "lazy-bucket"]) {
      getStore(partial);
    }
    const store = getStore("lazy-bucket");
    await store.list!("", {}).catch(() => {});
    expect(regionLookups).toEqual([]);
    await store.read(`${tile(0)}/.zattrs`, {});
    expect(regionLookups).toEqual(["lazy-bucket"]);
  });
});
