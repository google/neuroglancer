import { describe, expect, it } from "vitest";
import { makeCoordinateSpace } from "#src/coordinate_transform.js";
import {
  LinkedZoomState,
  TrackableCrossSectionZoom,
  TrackableDisplayDimensions,
  TrackableRelativeDisplayScales,
  WatchableDisplayDimensionRenderInfo,
} from "#src/navigation_state.js";
import { WatchableValue } from "#src/trackable_value.js";

function coordinateSpaceAt(scale: number) {
  return makeCoordinateSpace({
    names: ["x", "y", "z"],
    units: Array<string>(3).fill(scale === 1 ? "" : "m"),
    scales: new Float64Array(3).fill(scale),
  });
}

function makeZoom(scale: number) {
  const space = new WatchableValue(coordinateSpaceAt(scale));
  const renderInfo = new WatchableDisplayDimensionRenderInfo(
    new TrackableRelativeDisplayScales(space),
    new TrackableDisplayDimensions(space),
  );
  const zoom = new TrackableCrossSectionZoom(renderInfo);
  return { space, zoom, renderInfo };
}

describe("cross-section zoom", () => {
  it.each([
    [1, 1e-9],
    [1e-9, 1],
  ])("keeps the initialized default through %s → %s", (from, to) => {
    const { space, zoom } = makeZoom(from);
    zoom.reset();
    expect(zoom.value).toBe(1);
    space.value = coordinateSpaceAt(to);
    expect(zoom.value).toBe(1);
  });

  it("preserves physical scale after explicitly setting the default value", () => {
    const { space, zoom } = makeZoom(1);
    expect(zoom.value).toBe(1);
    zoom.value = 1;
    space.value = coordinateSpaceAt(1e-9);
    expect(zoom.value).toBeCloseTo(1e9, 4);
  });

  it("preserves the physical scale of a legacy zoom", () => {
    const { space, zoom } = makeZoom(1e-9);
    zoom.legacyValue = 2;
    expect(zoom.value).toBe(2);
    space.value = coordinateSpaceAt(1);
    expect(zoom.value).toBe(2e-9);
  });

  it("does not make the parent default explicit when initializing a linked zoom", () => {
    const { space, zoom, renderInfo } = makeZoom(1);
    zoom.reset();
    expect(zoom.value).toBe(1);
    const linked = new LinkedZoomState(zoom.addRef(), renderInfo.addRef());
    space.value = coordinateSpaceAt(1e-9);
    expect(zoom.value).toBe(1);
    expect(linked.value.value).toBe(1);
  });

  it("keeps an explicit zoom linked by physical scale", () => {
    const { space, zoom, renderInfo } = makeZoom(1);
    const linked = new LinkedZoomState(zoom.addRef(), renderInfo.addRef());
    linked.value.value = 2;
    space.value = coordinateSpaceAt(1e-9);
    expect(zoom.value).toBeCloseTo(2e9, 4);
    expect(linked.value.value).toBeCloseTo(2e9, 4);
  });
});
