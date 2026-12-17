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

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  FindPathState,
  GraphConnection,
} from "#src/datasource/graphene/frontend.js";
import { StatusMessage } from "#src/status.js";
import { Uint64Set } from "#src/uint64_set.js";

function setup() {
  const state = new FindPathState();
  const source = {
    segmentId: 1n,
    rootId: 3n,
    position: Float32Array.of(1, 2, 3),
  };
  const target = {
    segmentId: 2n,
    rootId: 3n,
    position: Float32Array.of(4, 5, 6),
  };
  state.source.value = source;
  state.target.value = target;
  state.centroids.value = [[2, 3, 4]];
  const oldRoots = new Uint64Set();
  oldRoots.add(3n);
  const newRoots = new Uint64Set();
  newRoots.add([4n, 5n]);
  const split = () => state.replaceSegments(oldRoots, newRoots);
  return { state, source, target, split };
}

function submitFindPath(
  findPathState: FindPathState,
  graph: ThisParameterType<GraphConnection["submitFindPath"]>["graph"],
) {
  return GraphConnection.prototype.submitFindPath.call(
    { graph, state: { findPathState } },
    Float64Array.of(1, 1, 1),
    new AbortController().signal,
  );
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Graphene Find Path after a split", () => {
  it.each([
    { targetRoot: 4n, stillConnected: true },
    { targetRoot: 5n, stillConnected: false },
  ])(
    "keeps the anchors and checks their current roots ($targetRoot)",
    async ({ targetRoot, stillConnected }) => {
      const { state, source, target, split } = setup();
      const centroids = [[3, 4, 5]];
      const graph = {
        getRoot: vi.fn(async (id: bigint) => (id === 1n ? 4n : targetRoot)),
        findPath: vi.fn(async () => centroids),
      };
      const showStatus = vi.spyOn(StatusMessage, "showTemporaryMessage");
      const submit = vi.fn(() => submitFindPath(state, graph));
      state.triggerPathUpdate.add(submit);

      split();

      expect(state.source.value).toBe(source);
      expect(state.target.value).toBe(target);
      expect(state.path).toBeUndefined();
      expect(submit).toHaveBeenCalledTimes(1);
      expect(graph.getRoot.mock.calls).toEqual([
        [1n, expect.any(AbortSignal)],
        [2n, expect.any(AbortSignal)],
      ]);
      await submit.mock.results[0].value;
      expect(showStatus).toHaveBeenCalledWith(
        stillConnected
          ? "Path found!"
          : "No path found: the anchors are in different segments.",
        5000,
      );
      expect(source.rootId).toBe(4n);
      expect(target.rootId).toBe(targetRoot);
      if (stillConnected) {
        expect(graph.findPath).toHaveBeenCalledWith(
          source,
          target,
          true,
          Float64Array.of(1, 1, 1),
          expect.any(AbortSignal),
        );
        expect(state.path?.points).toEqual([
          source.position,
          Float32Array.from(centroids[0]),
          target.position,
        ]);
      } else {
        expect(graph.findPath).not.toHaveBeenCalled();
        expect(state.path).toBeUndefined();
      }
    },
  );

  it("keeps a lone anchor without starting a path request", () => {
    const { state, source, split } = setup();
    state.target.reset();
    const submit = vi.fn();
    state.triggerPathUpdate.add(submit);

    split();

    expect(state.source.value).toBe(source);
    expect(state.target.value).toBeUndefined();
    expect(state.path).toBeUndefined();
    expect(submit).not.toHaveBeenCalled();
  });

  it("reports an empty result instead of reporting success", async () => {
    const { state } = setup();
    const showStatus = vi.spyOn(StatusMessage, "showTemporaryMessage");
    const graph = {
      getRoot: async () => 3n,
      findPath: async () => [],
    };
    await submitFindPath(state, graph);
    expect(showStatus).toHaveBeenCalledWith(
      "No path found between the anchors.",
      5000,
    );
    expect(state.path).toBeUndefined();
  });

  it("ignores a pending result after an anchor is cleared", async () => {
    const { state } = setup();
    const showStatus = vi.spyOn(StatusMessage, "showTemporaryMessage");
    const { promise, resolve } = Promise.withResolvers<number[][]>();
    const started = Promise.withResolvers<void>();
    const graph = {
      getRoot: async () => 3n,
      findPath: () => {
        started.resolve();
        return promise;
      },
    };
    const result = submitFindPath(state, graph);
    await started.promise;
    state.target.reset();
    resolve([[3, 4, 5]]);

    await result;
    expect(showStatus).not.toHaveBeenCalled();
    expect(state.centroids.value).toEqual([]);
  });
});
