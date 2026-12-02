/**
 * @license
 * Copyright 2026 Google Inc.
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import { expect, it, vi } from "vitest";
import {
  Client,
  ClientStateSynchronizer,
} from "#src/python_integration/api.js";
import { TrackableValue } from "#src/trackable_value.js";
import { verifyString } from "#src/util/json.js";

function makeClient() {
  const { href } = location;
  const { state: historyState } = history;
  try {
    history.replaceState(historyState, "", "/v/test");
    return new Client();
  } finally {
    history.replaceState(historyState, "", href);
  }
}

it("traces why a shared-state generation was skipped or deferred", async () => {
  const client = makeClient();
  vi.useFakeTimers();
  const info = vi.spyOn(console, "info").mockImplementation(() => {});
  const firstPost = Promise.withResolvers<Response>();
  const response = () => Response.json({ g: "accepted" });
  const fetch = vi
    .fn(async () => response())
    .mockReturnValueOnce(firstPost.promise);
  vi.stubGlobal("fetch", fetch);
  const state = new TrackableValue("", verifyString);
  const synchronizer = new ClientStateSynchronizer(client, state, 10, true);
  const trace = (decision: string, generation = state.changed.count) =>
    `[screenshot-trace] browser shared state ${decision} generation=${generation}`;
  const advance = () => vi.advanceTimersByTimeAsync(20);
  try {
    synchronizer.setServerState("server", "server-generation");
    await advance();
    expect(info).toHaveBeenCalledWith(trace("already handled"));
    expect(fetch).not.toHaveBeenCalled();

    state.value = "changed";
    state.value = "server";
    await advance();
    expect(info).toHaveBeenCalledWith(trace("unchanged"));
    expect(fetch).not.toHaveBeenCalled();

    state.value = "first";
    await advance();
    expect(info).toHaveBeenCalledWith(trace("POST"));
    state.value = "second";
    await advance();
    expect(info).toHaveBeenCalledWith(trace("deferred"));
    expect(fetch).toHaveBeenCalledTimes(1);

    firstPost.resolve(response());
    await advance();
    expect(info).toHaveBeenCalledWith(trace("POST"));
    expect(fetch).toHaveBeenCalledTimes(2);
  } finally {
    synchronizer.dispose();
    vi.unstubAllGlobals();
    info.mockRestore();
    vi.useRealTimers();
  }
});

it("posts against the latest server generation when an older response body arrives late", async () => {
  const client = makeClient();
  vi.useFakeTimers();
  const responseBody = Promise.withResolvers<{ g: string }>();
  const readResponseBody = vi.fn(() => responseBody.promise);
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(
      Object.assign(new Response(), { json: readResponseBody }),
    )
    .mockImplementation(async () => Response.json({ g: "accepted" }));
  vi.stubGlobal("fetch", fetch);
  const state = new TrackableValue("", verifyString);
  const synchronizer = new ClientStateSynchronizer(client, state, 10);
  const advance = () => vi.advanceTimersByTimeAsync(20);
  try {
    synchronizer.setServerState("initial", "initial-generation");
    state.value = "first";
    await advance();
    expect(readResponseBody).toHaveBeenCalledOnce();

    synchronizer.setServerState("server", "new-server-generation");
    state.value = "second";
    await advance();
    responseBody.resolve({ g: "old-accepted-generation" });
    await advance();

    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch.mock.calls[1][1]?.body).toBe(
      JSON.stringify({
        s: "second",
        g: state.changed.count,
        pg: "new-server-generation",
        c: client.clientId,
      }),
    );
  } finally {
    synchronizer.dispose();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});
