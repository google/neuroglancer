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

import { expect, test } from "vitest";
import {
  CoordinateSpaceCombiner,
  emptyInvalidCoordinateSpace,
  makeCoordinateSpace,
  makeIdentityTransform,
  WatchableCoordinateSpaceTransform,
} from "#src/coordinate_transform.js";
import { WatchableValue } from "#src/trackable_value.js";
import { CoordinateSpaceTransformWidget } from "#src/widget/coordinate_transform.js";

test("saves and restores multiple singleton dimensions added in the transform editor", async () => {
  const defaultTransform = makeIdentityTransform(
    makeCoordinateSpace({
      names: ["x", "y", "singleton3"],
      scales: Float64Array.of(1, 1, 1),
      units: ["", "", ""],
    }),
  );
  const transform = new WatchableCoordinateSpaceTransform(defaultTransform);
  const makeCombiner = () =>
    new CoordinateSpaceCombiner(
      new WatchableValue(emptyInvalidCoordinateSpace),
      () => true,
    );
  const widget = new CoordinateSpaceTransformWidget(
    transform,
    makeCombiner(),
    makeCombiner(),
  );
  document.body.appendChild(widget.element);
  try {
    const title = "Embed in additional output dimension";
    for (const name of ["t", "u"]) {
      widget.element
        .querySelector<HTMLElement>(`:not(input)[title="${title}"]`)!
        .click();
      const input = widget.element.querySelector<HTMLInputElement>(
        `input[title="${title}"]`,
      )!;
      input.value = name;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          code: "Enter",
          bubbles: true,
        }),
      );
      await expect.poll(() => input.value).toBe("");
    }

    expect(transform.value.outputSpace.names).toEqual([
      "x",
      "y",
      "singleton3",
      "t",
      "u",
    ]);
    const restored = new WatchableCoordinateSpaceTransform(defaultTransform);
    restored.restoreState(JSON.parse(JSON.stringify(transform.toJSON())));
    expect(restored.value.sourceRank).toBe(3);
    expect(restored.value.inputSpace.names).toEqual(
      transform.value.inputSpace.names,
    );
    expect(restored.value.outputSpace.names).toEqual(
      transform.value.outputSpace.names,
    );
    expect(restored.value.transform).toEqual(transform.value.transform);
  } finally {
    widget.dispose();
    widget.element.remove();
  }
});
