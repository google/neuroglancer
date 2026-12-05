/**
 * @license
 * Copyright 2016 Google Inc.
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

import { expect, it, vi } from "vitest";
import { SegmentationRenderLayer } from "#src/sliceview/volume/segmentation_renderlayer.js";

vi.hoisted(() => {
  // jsdom exposes the DOM but has no WebGL constructor or enum constants.
  if (typeof globalThis.WebGL2RenderingContext === "undefined") {
    const values = new Map<PropertyKey, number>();
    vi.stubGlobal(
      "WebGL2RenderingContext",
      new Proxy(class {}, {
        get(target, key) {
          if (Reflect.has(target, key)) return Reflect.get(target, key);
          if (!values.has(key)) values.set(key, values.size + 1);
          return values.get(key);
        },
      }),
    );
  }
});

it("uses the temporary default color opacity independently of normal off-opacity", () => {
  const gl = { uniform1f: vi.fn(), uniform1ui: vi.fn() };
  const displayState = {
    selectedAlpha: { value: 0.5 },
    notSelectedAlpha: { value: 0 },
    ignoreNullVisibleSet: { value: true },
    highlightColor: { value: undefined },
    segmentDefaultColor: { value: undefined },
    segmentStatedColors: { value: new Map() },
    hoverHighlight: { value: true },
    segmentationColorUserShader: { enable: vi.fn() },
    useTempSegmentStatedColors2d: { value: true },
    tempSegmentStatedColors2d: { value: new Map() },
    tempSegmentDefaultColor2d: {
      value: [0, 0, 0, 0.5] as number[] | undefined,
    },
  };
  const layer = {
    gl,
    displayState,
    segmentationGroupState: {
      useTemporaryVisibleSegments: { value: true },
      temporaryVisibleSegments: { hashTable: { size: 2 } },
    },
    hashTableManager: { enable: vi.fn() },
  } as unknown as SegmentationRenderLayer;
  const sliceView = { visibleLayers: new Map() } as Parameters<
    SegmentationRenderLayer["initializeShader"]
  >[0];
  const shader = { uniform: (name: string) => name } as unknown as Parameters<
    SegmentationRenderLayer["initializeShader"]
  >[1];
  const parameters = {
    hasEquivalences: false,
    hasHighlightColor: false,
  } as Parameters<SegmentationRenderLayer["initializeShader"]>[2];
  for (const { temporaryColor, useTemporaryColors, expectedAlpha } of [
    {
      temporaryColor: [0, 0, 0, 0.5],
      useTemporaryColors: true,
      expectedAlpha: 1,
    },
    {
      temporaryColor: [0, 0, 0, 0.5],
      useTemporaryColors: false,
      expectedAlpha: 1,
    },
    { temporaryColor: undefined, useTemporaryColors: true, expectedAlpha: 0.3 },
    {
      temporaryColor: undefined,
      useTemporaryColors: false,
      expectedAlpha: 0.3,
    },
  ]) {
    gl.uniform1f.mockClear();
    displayState.useTempSegmentStatedColors2d.value = useTemporaryColors;
    displayState.tempSegmentDefaultColor2d.value = temporaryColor;
    displayState.notSelectedAlpha.value = 0.3;
    SegmentationRenderLayer.prototype.initializeShader.call(
      layer,
      sliceView,
      shader,
      parameters,
      false,
    );
    expect(gl.uniform1f).toHaveBeenCalledWith(
      "uNotSelectedAlpha",
      expectedAlpha,
    );
  }
});
