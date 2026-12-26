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
import type { LayerManager, LayerView } from "#src/layer/index.js";
import { VisibleRenderLayerTracker } from "#src/layer/index.js";
import {
  allRenderLayerRoles,
  VisibilityTrackedRenderLayer,
} from "#src/renderlayer.js";
import { NullarySignal } from "#src/util/signal.js";
import { WatchableVisibilityPriority } from "#src/visibility_priority/frontend.js";

class TestRenderLayer extends VisibilityTrackedRenderLayer {
  constructor(public name: string) {
    super();
  }
}

describe("VisibleRenderLayerTracker", () => {
  it("keeps visible layers in layer order", () => {
    const a = new TestRenderLayer("a");
    const b = new TestRenderLayer("b");
    const c = new TestRenderLayer("c");
    let readyLayers = [a, c];
    const layersChanged = new NullarySignal();
    const tracker = new VisibleRenderLayerTracker(
      {
        layersChanged,
        readyRenderLayers: () => readyLayers,
      } as unknown as LayerManager,
      TestRenderLayer,
      {} as LayerView,
      allRenderLayerRoles(),
      () => {},
      new WatchableVisibilityPriority(),
    );
    const update = (layers: TestRenderLayer[]) => {
      readyLayers = layers;
      layersChanged.dispatch();
      return Array.from(tracker.visibleLayers.keys(), (x) => x.name);
    };

    // `b` becomes ready late.
    expect(update([a, b, c])).toEqual(["a", "b", "c"]);
    // `a` is hidden and shown again.
    expect(update([b, c])).toEqual(["b", "c"]);
    expect(update([a, b, c])).toEqual(["a", "b", "c"]);
    // `a` is moved to the end.
    expect(update([b, c, a])).toEqual(["b", "c", "a"]);

    tracker.dispose();
  });
});
