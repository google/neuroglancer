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

import { describe, expect, test } from "vitest";
import { ChunkPriorityTier } from "#src/chunk_manager/base.js";
import {
  getDownloadHostKey,
  getFetchPriorityForTier,
  getHostDownloadLimit,
  guessHostProtocol,
  HostProtocol,
  hostProtocolFromNextHopProtocol,
} from "#src/chunk_manager/download_hosts.js";

describe("download hosts", () => {
  test("host key is the origin of network URLs", () => {
    expect(getDownloadHostKey("https://bucket.s3.amazonaws.com/a/b?x=1")).toBe(
      "https://bucket.s3.amazonaws.com",
    );
    expect(getDownloadHostKey("http://localhost:8080/data")).toBe(
      "http://localhost:8080",
    );
    expect(getDownloadHostKey("data:,abc")).toBeUndefined();
    expect(getDownloadHostKey("blob:https://x/y")).toBeUndefined();
    expect(getDownloadHostKey("not a url")).toBeUndefined();
  });

  test.each([
    ["https://aind-open-data.s3.amazonaws.com", HostProtocol.HTTP1],
    ["https://aind-open-data.s3.us-west-2.amazonaws.com", HostProtocol.HTTP1],
    ["https://s3.amazonaws.com", HostProtocol.HTTP1],
    ["https://s3-us-west-2.amazonaws.com", HostProtocol.HTTP1],
    ["https://storage.googleapis.com", HostProtocol.MULTIPLEXED],
    ["https://bucket.storage.googleapis.com", HostProtocol.MULTIPLEXED],
    ["http://localhost:8080", HostProtocol.HTTP1],
    ["http://storage.googleapis.com", HostProtocol.HTTP1],
    ["https://example.org", HostProtocol.UNKNOWN],
    ["https://ec2.amazonaws.com", HostProtocol.UNKNOWN],
    ["https://notgoogleapis.com", HostProtocol.UNKNOWN],
  ])("guessed protocol of %s", (origin, protocol) => {
    expect(guessHostProtocol(origin)).toBe(protocol);
  });

  test.each([
    ["http/1.1", HostProtocol.HTTP1],
    ["http/1.0", HostProtocol.HTTP1],
    ["h2", HostProtocol.MULTIPLEXED],
    ["h2c", HostProtocol.MULTIPLEXED],
    ["h3", HostProtocol.MULTIPLEXED],
    ["h3-29", HostProtocol.MULTIPLEXED],
    ["", HostProtocol.UNKNOWN],
  ])("nextHopProtocol %j", (value, protocol) => {
    expect(hostProtocolFromNextHopProtocol(value)).toBe(protocol);
  });

  test("host limit is at most the overall limit", () => {
    expect(getHostDownloadLimit(HostProtocol.HTTP1, 100)).toBe(6);
    expect(getHostDownloadLimit(HostProtocol.UNKNOWN, 100)).toBe(6);
    expect(getHostDownloadLimit(HostProtocol.MULTIPLEXED, 100)).toBe(32);
    expect(getHostDownloadLimit(HostProtocol.MULTIPLEXED, 10)).toBe(10);
    expect(getHostDownloadLimit(HostProtocol.HTTP1, 4)).toBe(4);
  });

  test("fetch priority by tier", () => {
    expect(getFetchPriorityForTier(ChunkPriorityTier.VISIBLE)).toBe("high");
    expect(getFetchPriorityForTier(ChunkPriorityTier.PREFETCH)).toBe("low");
    expect(getFetchPriorityForTier(ChunkPriorityTier.RECENT)).toBe("low");
  });
});
