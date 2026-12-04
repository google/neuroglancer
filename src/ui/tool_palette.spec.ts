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
import { WatchableValue } from "#src/trackable_value.js";
import { PaletteControlLink } from "#src/ui/tool_palette.js";

function makeControl(matchKey: string, value: number) {
  return { matchKey, watchableValue: new WatchableValue<unknown>(value) };
}

function makeLink(...controls: ReturnType<typeof makeControl>[]) {
  const link = new PaletteControlLink();
  const removers = controls.map((control) => link.add(control));
  return { link, removers };
}

function valuesOf(...controls: ReturnType<typeof makeControl>[]) {
  return controls.map((control) => control.watchableValue.value);
}

describe("PaletteControlLink", () => {
  it("sets every matching control to the edited value while the palette is linked", () => {
    const a = makeControl("gain", 0);
    const b = makeControl("gain", 1);
    const c = makeControl("gain", 2);
    const { link } = makeLink(a, b, c);
    link.enabled.value = true;
    b.watchableValue.value = 5;
    expect(valuesOf(a, b, c)).toStrictEqual([5, 5, 5]);
  });

  it("changes only the edited control while the palette is not linked", () => {
    const a = makeControl("gain", 0);
    const b = makeControl("gain", 1);
    makeLink(a, b);
    a.watchableValue.value = 5;
    expect(valuesOf(a, b)).toStrictEqual([5, 1]);
  });

  it("leaves controls of another kind unchanged", () => {
    const gain = makeControl("gain", 0);
    const opacity = makeControl("opacity", 0.5);
    const { link } = makeLink(gain, opacity);
    link.enabled.value = true;
    gain.watchableValue.value = 5;
    expect(valuesOf(gain, opacity)).toStrictEqual([5, 0.5]);
  });

  it("an unlinked control neither sends nor receives changes", () => {
    const a = makeControl("tint", 0);
    const b = makeControl("tint", 1);
    const c = makeControl("tint", 2);
    const { link } = makeLink(a, b, c);
    link.enabled.value = true;
    link.getIncluded(b).value = false;
    a.watchableValue.value = 7;
    expect(valuesOf(a, b, c)).toStrictEqual([7, 1, 7]);
    b.watchableValue.value = 9;
    expect(valuesOf(a, b, c)).toStrictEqual([7, 9, 7]);
  });

  it("unlinks every matching control at once and leaves other kinds linked", () => {
    const tintA = makeControl("tint", 0);
    const tintB = makeControl("tint", 1);
    const gainA = makeControl("gain", 0);
    const gainB = makeControl("gain", 1);
    const { link } = makeLink(tintA, tintB, gainA, gainB);
    link.enabled.value = true;
    link.setIncludedForMatching(tintA, false);
    tintA.watchableValue.value = 7;
    gainA.watchableValue.value = 5;
    expect(valuesOf(tintA, tintB, gainA, gainB)).toStrictEqual([7, 1, 5, 5]);
  });

  it("gives each linked control its own copy of a value that edits change in place", () => {
    const copyValue = (value: unknown) => [...(value as number[])];
    const a = { ...makeControl("tf", 0), copyValue };
    const b = { ...makeControl("tf", 0), copyValue };
    const { link } = makeLink(a, b);
    link.enabled.value = true;
    const points = [1, 2];
    a.watchableValue.value = points;
    points.push(3);
    expect(valuesOf(a, b)).toStrictEqual([
      [1, 2, 3],
      [1, 2],
    ]);
  });

  it("stops changing a control once it leaves the palette", () => {
    const a = makeControl("gain", 0);
    const b = makeControl("gain", 1);
    const { link, removers } = makeLink(a, b);
    link.enabled.value = true;
    removers[1]();
    a.watchableValue.value = 5;
    expect(valuesOf(a, b)).toStrictEqual([5, 1]);
  });
});
