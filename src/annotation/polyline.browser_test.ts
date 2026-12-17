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

import { describe, expect, it } from "vitest";
import type { AnnotationLayerState } from "#src/annotation/annotation_layer_state.js";
import type { PolyLine } from "#src/annotation/index.js";
import { AnnotationSource, AnnotationType } from "#src/annotation/index.js";
import {
  insertPolylinePointAtMouse,
  removeHoveredPolylinePoint,
} from "#src/annotation/polyline.js";
import type { MouseSelectionState } from "#src/layer/index.js";

function makeSource(points: number[][]): AnnotationSource {
  const source = new AnnotationSource(2);
  source.add(<PolyLine>{
    type: AnnotationType.POLYLINE,
    id: "polyline",
    description: "",
    relatedSegments: [],
    properties: [],
    points: points.map((point) => Float32Array.from(point)),
  });
  return source;
}

function makeMouseState(options: {
  source: AnnotationSource;
  partIndex: number;
  mousePosition: number[];
}): MouseSelectionState {
  const annotationLayer = {
    source: options.source,
    chunkTransform: {
      value: {
        error: undefined,
        layerRank: 2,
        modelTransform: { unpaddedRank: 2 },
        combinedGlobalLocalToChunkTransform: Float32Array.of(1, 0, 0, 1, 0, 0),
      },
    },
    localPosition: { value: new Float32Array(0) },
  } as unknown as AnnotationLayerState;
  return {
    updateUnconditionally: () => true,
    pickedAnnotationLayer: annotationLayer,
    pickedAnnotationId: "polyline",
    pickedOffset: options.partIndex,
    unsnappedPosition: Float32Array.from(options.mousePosition),
  } as unknown as MouseSelectionState;
}

function pointsOf(source: AnnotationSource) {
  const reference = source.getReference("polyline");
  try {
    return (reference.value as PolyLine).points.map((point) =>
      Array.from(point),
    );
  } finally {
    reference.dispose();
  }
}

function statusText() {
  return document.getElementById("neuroglancer-status-container")?.textContent;
}

// Part 3 * segmentIndex is the segment, and the next two are its end points.
describe("removing the hovered polyline point", () => {
  it("removes the hovered point and joins its two neighbours", () => {
    const source = makeSource([
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
    ]);
    const startOfSecondSegment = 3 * 1 + 1;
    removeHoveredPolylinePoint(
      makeMouseState({
        source,
        partIndex: startOfSecondSegment,
        mousePosition: [10, 0],
      }),
    );
    expect(pointsOf(source)).toEqual([
      [0, 0],
      [10, 10],
      [0, 10],
    ]);
  });

  it("removes the last point of a polyline", () => {
    const source = makeSource([
      [0, 0],
      [10, 0],
      [10, 10],
    ]);
    const endOfLastSegment = 3 * 1 + 2;
    removeHoveredPolylinePoint(
      makeMouseState({
        source,
        partIndex: endOfLastSegment,
        mousePosition: [10, 10],
      }),
    );
    expect(pointsOf(source)).toEqual([
      [0, 0],
      [10, 0],
    ]);
  });

  it("keeps a two-point polyline whole and says why", () => {
    const source = makeSource([
      [0, 0],
      [10, 0],
    ]);
    const endOfFirstSegment = 3 * 0 + 2;
    removeHoveredPolylinePoint(
      makeMouseState({
        source,
        partIndex: endOfFirstSegment,
        mousePosition: [10, 0],
      }),
    );
    expect(pointsOf(source)).toEqual([
      [0, 0],
      [10, 0],
    ]);
    expect(statusText()).toContain("A polyline needs at least two points.");
  });

  it("removes nothing while a segment rather than a point is hovered", () => {
    const source = makeSource([
      [0, 0],
      [10, 0],
      [10, 10],
    ]);
    const secondSegment = 3 * 1;
    removeHoveredPolylinePoint(
      makeMouseState({
        source,
        partIndex: secondSegment,
        mousePosition: [10, 5],
      }),
    );
    expect(pointsOf(source)).toEqual([
      [0, 0],
      [10, 0],
      [10, 10],
    ]);
  });

  it("leaves a polyline in a read-only source unchanged", () => {
    const source = makeSource([
      [0, 0],
      [10, 0],
      [10, 10],
    ]);
    source.readonly = true;
    const startOfSecondSegment = 3 * 1 + 1;
    removeHoveredPolylinePoint(
      makeMouseState({
        source,
        partIndex: startOfSecondSegment,
        mousePosition: [10, 0],
      }),
    );
    expect(pointsOf(source)).toEqual([
      [0, 0],
      [10, 0],
      [10, 10],
    ]);
  });
});

describe("inserting a polyline point at the mouse", () => {
  it("inserts a point on the hovered segment, at the nearest spot to the mouse", () => {
    const source = makeSource([
      [0, 0],
      [10, 0],
      [10, 10],
    ]);
    const secondSegment = 3 * 1;
    insertPolylinePointAtMouse(
      makeMouseState({
        source,
        partIndex: secondSegment,
        mousePosition: [12, 4],
      }),
    );
    expect(pointsOf(source)).toEqual([
      [0, 0],
      [10, 0],
      [10, 4],
      [10, 10],
    ]);
  });

  it("inserts nothing while a point rather than a segment is hovered", () => {
    const source = makeSource([
      [0, 0],
      [10, 0],
    ]);
    const endOfFirstSegment = 3 * 0 + 2;
    insertPolylinePointAtMouse(
      makeMouseState({
        source,
        partIndex: endOfFirstSegment,
        mousePosition: [10, 0],
      }),
    );
    expect(pointsOf(source)).toEqual([
      [0, 0],
      [10, 0],
    ]);
  });
});
