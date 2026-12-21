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
import { AnnotationType } from "#src/annotation/index.js";
import type {
  PolylineFold,
  UserLayerWithAnnotations,
} from "#src/ui/annotations.js";
import { makeAnnotationListElement } from "#src/ui/annotations.js";
import * as matrix from "#src/util/matrix.js";

const rank = 3;

const state = {
  chunkTransform: {
    value: {
      layerRank: rank,
      chunkToLayerTransform: matrix.createIdentity(Float32Array, rank + 1),
      modelTransform: {
        globalToRenderLayerDimensions: [0, 1, 2],
        localToRenderLayerDimensions: [],
      },
    },
  },
  source: { readonly: true },
  displayState: { color: "#ffffff" },
} as unknown as AnnotationLayerState;

function makePolyline(numPoints: number): PolyLine {
  return {
    type: AnnotationType.POLYLINE,
    id: "polyline",
    properties: [],
    points: Array.from({ length: numPoints }, (_, i) =>
      Float32Array.of(i, 10 * i, 100 * i),
    ),
  };
}

function listRows(polyline: PolyLine, fold: PolylineFold | undefined) {
  const [element] = makeAnnotationListElement(
    {} as UserLayerWithAnnotations,
    polyline,
    state,
    "",
    [0, 1, 2],
    [],
    fold,
  );
  return Array.from(
    element.querySelectorAll(
      ".neuroglancer-annotation-position, .neuroglancer-annotation-polyline-fold",
    ),
    (row) =>
      row.classList.contains("neuroglancer-annotation-position")
        ? Array.from(row.children, (coord) => coord.textContent).join(",")
        : `fold: ${row.textContent}`,
  );
}

function makeFold(expanded: boolean): PolylineFold {
  return { expanded, toggle() {} };
}

describe("annotation list entry of a polyline", () => {
  it("shows only the first and last points and a count of the hidden points while folded", () => {
    expect(listRows(makePolyline(5), makeFold(false))).toEqual([
      "0,0,0",
      "4,40,400",
      "fold: +3 hidden points",
    ]);
  });

  it("shows every point in order and an option to show fewer once expanded", () => {
    expect(listRows(makePolyline(4), makeFold(true))).toEqual([
      "0,0,0",
      "1,10,100",
      "2,20,200",
      "3,30,300",
      "fold: Show fewer points",
    ]);
  });

  it("shows both points of a two-point polyline with nothing to fold", () => {
    expect(listRows(makePolyline(2), makeFold(false))).toEqual([
      "0,0,0",
      "1,10,100",
    ]);
  });

  it("shows every point with nothing to fold when the caller passes no fold state", () => {
    expect(listRows(makePolyline(3), undefined)).toEqual([
      "0,0,0",
      "1,10,100",
      "2,20,200",
    ]);
  });
});
