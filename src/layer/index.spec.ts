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
import type { LayerView } from "#src/layer/index.js";
import { LayerManager, VisibleRenderLayerTracker } from "#src/layer/index.js";
import {
  allRenderLayerRoles,
  VisibilityTrackedRenderLayer,
} from "#src/renderlayer.js";
import { WatchableVisibilityPriority } from "#src/visibility_priority/frontend.js";

it("keeps visible render layers in layer-manager order after visibility changes and reordering", () => {
  const manager = new LayerManager();
  const bottom = new VisibilityTrackedRenderLayer();
  const top = new VisibilityTrackedRenderLayer();
  const attachTop = vi.spyOn(top, "attach");
  let visible = [bottom, top];
  manager.readyRenderLayers = function* () {
    yield* visible;
  };
  const attach = vi.fn();
  const tracker = new VisibleRenderLayerTracker(
    manager,
    VisibilityTrackedRenderLayer,
    {} as LayerView,
    allRenderLayerRoles(),
    attach,
    new WatchableVisibilityPriority(WatchableVisibilityPriority.VISIBLE),
  );
  const layers = () => Array.from(tracker.visibleLayers.keys());
  expect(layers()).toEqual([bottom, top]);
  const topAttachment = tracker.visibleLayers.get(top);

  visible = [top];
  manager.layersChanged.dispatch();
  expect(layers()).toEqual([top]);

  visible = [bottom, top];
  manager.layersChanged.dispatch();
  expect(layers()).toEqual([bottom, top]);
  expect(tracker.visibleLayers.get(top)).toBe(topAttachment);
  expect(attach).toHaveBeenCalledTimes(3);

  visible = [top, bottom];
  manager.layersChanged.dispatch();
  expect(layers()).toEqual([top, bottom]);
  expect(attach).toHaveBeenCalledTimes(3);
  expect(attachTop).toHaveBeenCalledTimes(1);
  tracker.dispose();
  manager.dispose();
  bottom.dispose();
  top.dispose();
});
