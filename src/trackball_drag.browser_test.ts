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

// Runs the drag handlers of the perspective and slice panels in a real viewer, with the default
// input bindings and the four-panel layout, by dispatching the events a mouse or a finger
// produces.  `src/util/trackball.spec.ts` covers the mapping and `src/navigation_state.spec.ts`
// covers the pose; the handlers that join them are reached only from here.
//
// Each single-move expectation is written out as an axis and an angle rather than taken from the
// trackball module, so these tests pin the sense and the sensitivity of a drag independently of
// the code that produces it.
//
// This runs in Chromium under Playwright, because a panel needs a WebGL context.

import { afterEach, describe, expect, it, vi } from "vitest";
import { PerspectivePanel } from "#src/perspective_view/panel.js";
import { SliceViewPanel } from "#src/sliceview/panel.js";
import { setDefaultInputEventBindings } from "#src/ui/default_input_event_bindings.js";
import { makeMinimalViewer } from "#src/ui/minimal_viewer.js";
import { kAxes, mat4, quat, vec3 } from "#src/util/geom.js";

const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
});

/**
 * Every angle asserted below measures under 1.2e-7 rad, and a closed path leaves at most 6.7e-8,
 * so 1e-5 is a floor with room in it rather than a measured bound.  The orientation is rebuilt
 * from the anchor on every move, so nothing accumulates along a path.
 */
const tolerance = 1e-5;

/** A quarter degree per pixel: the angle a single-axis move of `delta` pixels turns. */
function panelAngle(delta: number) {
  return ((delta / 4.0) * Math.PI) / 180.0;
}

function angleBetween(a: quat, b: quat) {
  const d = quat.multiply(quat.create(), quat.invert(quat.create(), a), b);
  return 2 * Math.atan2(Math.hypot(d[0], d[1], d[2]), Math.abs(d[3]));
}

/** Cumulative cursor displacements around a circle, starting and ending at the press point. */
function circle(steps: number, radius: number): [number, number][] {
  const path: [number, number][] = [];
  for (let i = 0; i <= steps; ++i) {
    const t = (2 * Math.PI * i) / steps;
    path.push([
      Math.round(radius * Math.cos(t) - radius),
      Math.round(radius * Math.sin(t)),
    ]);
  }
  return path;
}

/** Out along two legs of an L and back by a third route, which is the closed path a hand makes. */
const lShapedLoop: [number, number][] = [
  [40, 0],
  [120, 0],
  [240, 0],
  [240, 60],
  [240, 130],
  [240, 200],
  [100, 200],
  [0, 200],
  [0, 90],
  [0, 0],
];

async function nextFrames(count: number) {
  for (let i = 0; i < count; ++i) {
    await new Promise((resolve) =>
      requestAnimationFrame(() => resolve(undefined)),
    );
  }
}

/**
 * Builds a viewer with the four-panel layout, anisotropic voxels, and a position inside a volume.
 * One layer is needed for the coordinate space to become valid, without which the slice panels
 * cannot pick the point a drag keeps fixed.
 */
async function makeViewer() {
  const target = document.createElement("div");
  target.style.width = "400px";
  target.style.height = "400px";
  document.body.appendChild(target);
  const viewer = makeMinimalViewer({ target });
  setDefaultInputEventBindings(viewer.inputEventBindings);
  cleanups.push(() => {
    viewer.dispose();
    viewer.display.dispose();
    target.remove();
  });
  const orientation = quat.normalize(
    quat.create(),
    quat.fromValues(0.3, -0.5, 0.2, 0.8),
  );
  viewer.state.restoreState({
    dimensions: { x: [4e-9, "m"], y: [4e-9, "m"], z: [4e-8, "m"] },
    position: [120000.5, 80000.5, 31000.5],
    crossSectionScale: 1,
    projectionScale: 1024,
    projectionOrientation: Array.from(orientation),
    crossSectionOrientation: Array.from(orientation),
    layout: "4panel",
    layers: [{ type: "annotation", source: "local://annotations", name: "a" }],
  });
  await vi.waitFor(() => expect(viewer.navigationState.valid).toBe(true), {
    timeout: 5000,
  });
  await vi.waitFor(() => {
    const panels = [...viewer.display.panels];
    expect(panels.filter((p) => p instanceof PerspectivePanel).length).toBe(1);
    expect(panels.filter((p) => p instanceof SliceViewPanel).length).toBe(3);
  });
  const panels = [...viewer.display.panels];
  return {
    viewer,
    perspective: panels.find(
      (p) => p instanceof PerspectivePanel,
    ) as PerspectivePanel,
    slices: panels.filter(
      (p) => p instanceof SliceViewPanel,
    ) as SliceViewPanel[],
  };
}

/**
 * Presses the left button at (`x`, `y`) and returns the two calls a drag makes.  The moves and the
 * release go to the document, as a real pointer drag does once the button is down.
 */
function pressAt(
  element: HTMLElement,
  x: number,
  y: number,
  shiftKey: boolean,
) {
  element.dispatchEvent(
    new MouseEvent("mousedown", {
      bubbles: true,
      cancelable: true,
      button: 0,
      buttons: 1,
      clientX: x,
      clientY: y,
      view: window,
      shiftKey,
    }),
  );
  const release = () =>
    document.dispatchEvent(
      new PointerEvent("pointerup", { bubbles: true, button: 0 }),
    );
  // An assertion that throws part way through a drag would otherwise leave the handler's
  // listeners on the document for the rest of the file.  A second release is harmless.
  cleanups.push(release);
  return {
    moveTo(deltaX: number, deltaY: number) {
      document.dispatchEvent(
        new PointerEvent("pointermove", {
          bubbles: true,
          clientX: x + deltaX,
          clientY: y + deltaY,
          buttons: 1,
          shiftKey,
        }),
      );
    },
    release,
  };
}

function elementCenter(element: HTMLElement): [number, number] {
  const rect = element.getBoundingClientRect();
  return [
    Math.round(rect.left + rect.width / 2),
    Math.round(rect.top + rect.height / 2),
  ];
}

describe("perspective view, mouse drag", () => {
  it("rotates about the expected axis by a quarter degree per pixel, for one move", async () => {
    const { perspective } = await makeViewer();
    const { orientation } = perspective.navigationState.pose.orientation;
    const [x, y] = elementCenter(perspective.element);
    for (const [deltaX, deltaY, axis, angle] of [
      [40, 0, kAxes[1], panelAngle(40)],
      [0, 40, kAxes[0], panelAngle(-40)],
    ] as [number, number, vec3, number][]) {
      const start = quat.clone(orientation);
      const drag = pressAt(perspective.element, x, y, false);
      drag.moveTo(deltaX, deltaY);
      const expected = quat.multiply(
        quat.create(),
        start,
        quat.setAxisAngle(quat.create(), axis, angle),
      );
      expect(angleBetween(orientation, expected)).toBeLessThan(tolerance);
      drag.release();
      quat.copy(orientation, start);
    }
  });

  it("returns to the orientation it started from around a closed path", async () => {
    const { perspective } = await makeViewer();
    const { orientation } = perspective.navigationState.pose.orientation;
    const [x, y] = elementCenter(perspective.element);
    for (const path of [lShapedLoop, circle(360, 100)]) {
      const start = quat.clone(orientation);
      const drag = pressAt(perspective.element, x, y, false);
      let farthest = 0;
      for (const [deltaX, deltaY] of path) {
        drag.moveTo(deltaX, deltaY);
        farthest = Math.max(farthest, angleBetween(orientation, start));
      }
      drag.release();
      // The drag has to go somewhere before coming back, or a handler that ignores the mouse
      // would close the path by doing nothing at all.
      expect(farthest).toBeGreaterThan(0.5);
      // Composing per-event increments, instead of deriving each orientation from the
      // cumulative displacement, would leave 48.8 degrees on the first path and 32.8 on the
      // second.
      expect(angleBetween(orientation, start)).toBeLessThan(tolerance);
      quat.copy(orientation, start);
    }
  });

  it("anchors a second drag where the first one ended", async () => {
    // Each press must build its own `TrackballDrag`.  One shared across drags would carry the
    // first drag's anchor and running total into the second, since the orientation at the second
    // press is the one the first drag last wrote and so trips no re-anchor.  The tests above
    // cannot see that: they reset the orientation between drags, which does trip it, and a closed
    // path ends with the total back at zero.
    const { perspective } = await makeViewer();
    const { orientation } = perspective.navigationState.pose.orientation;
    const [x, y] = elementCenter(perspective.element);
    const first = pressAt(perspective.element, x, y, false);
    first.moveTo(70, 110);
    first.release();
    const afterFirst = quat.clone(orientation);
    const second = pressAt(perspective.element, x, y, false);
    second.moveTo(240, 0);
    const expected = quat.multiply(
      quat.create(),
      afterFirst,
      quat.setAxisAngle(quat.create(), kAxes[1], panelAngle(240)),
    );
    expect(angleBetween(orientation, expected)).toBeLessThan(tolerance);
    second.release();
  });
});

describe("perspective view, touch drag", () => {
  it("anchors each gesture where it starts and closes a closed path", async () => {
    const { perspective } = await makeViewer();
    const element = perspective.element;
    const { orientation } = perspective.navigationState.pose.orientation;
    const [x0, y0] = elementCenter(element);
    const touch = (identifier: number, deltaX: number, deltaY: number) =>
      new Touch({
        identifier,
        target: element,
        clientX: x0 + deltaX,
        clientY: y0 + deltaY,
      });
    const send = (type: string, touches: Touch[], changed = touches) =>
      element.dispatchEvent(
        new TouchEvent(type, {
          bubbles: true,
          // `touchcancel` is not cancelable.
          cancelable: type !== "touchcancel",
          touches,
          targetTouches: touches,
          changedTouches: changed,
        }),
      );

    // Every gesture below ends away from the point it began at, so that it leaves a displacement
    // and an anchor behind.  A gesture that both begins and ends at its press point leaves the
    // state a fresh gesture would start from, which is why a missed boundary has to be looked for
    // after a gesture that went somewhere.  The loops are `lShapedLoop`, which does not close
    // under per-event composition either.
    const start = quat.clone(orientation);
    send("touchstart", [touch(0, 0, 0)]);
    for (const [deltaX, deltaY] of lShapedLoop) {
      send("touchmove", [touch(0, deltaX, deltaY)]);
    }
    expect(angleBetween(orientation, start)).toBeLessThan(tolerance);
    send("touchmove", [touch(0, 70, 110)]);
    send("touchend", [], [touch(0, 70, 110)]);

    // Touch identifiers are unique only among the touches active at one moment, so a browser may
    // give this gesture the identifier the last one used, and a handler that keys on the
    // identifier would read it as a continuation.  The gesture boundary, not the
    // identifier, is what restarts the accumulation.  This gesture also begins somewhere else,
    // and must inherit none of the previous displacement.
    const afterFirst = quat.clone(orientation);
    expect(angleBetween(afterFirst, start)).toBeGreaterThan(0.1);
    send("touchstart", [touch(0, -200, -100)]);
    lShapedLoop.forEach(([deltaX, deltaY], i) => {
      send("touchmove", [touch(0, -200 + deltaX, -100 + deltaY)]);
      if (i === 2) {
        // 240 px to the right of where this gesture began, so the expectation is a yaw of that
        // many quarter degrees applied to the orientation the gesture started from.  This and the
        // vertical one below are what pin the sense and the sensitivity of a touch drag.
        const expected = quat.multiply(
          quat.create(),
          afterFirst,
          quat.setAxisAngle(quat.create(), kAxes[1], panelAngle(240)),
        );
        expect(angleBetween(orientation, expected)).toBeLessThan(tolerance);
      }
    });
    expect(angleBetween(orientation, afterFirst)).toBeLessThan(tolerance);

    // A cancelled gesture ends as one that ends normally does, and this one is cancelled away
    // from where it began.
    send("touchmove", [touch(0, -260, -30)]);
    send("touchcancel", [], [touch(0, -260, -30)]);
    const afterCancel = quat.clone(orientation);
    expect(angleBetween(afterCancel, afterFirst)).toBeGreaterThan(0.1);
    send("touchstart", [touch(0, 0, 0)]);
    // The same loop reversed, so that this gesture's first leg is vertical and the single-axis
    // check below is about the other axis.
    const reversed: [number, number][] = [
      ...[...lShapedLoop].reverse().slice(1),
      [0, 0],
    ];
    reversed.forEach(([deltaX, deltaY], i) => {
      send("touchmove", [touch(0, deltaX, deltaY)]);
      if (i === 1) {
        // 200 px below where this gesture began.
        const expected = quat.multiply(
          quat.create(),
          afterCancel,
          quat.setAxisAngle(quat.create(), kAxes[0], panelAngle(-200)),
        );
        expect(angleBetween(orientation, expected)).toBeLessThan(tolerance);
      }
    });
    expect(angleBetween(orientation, afterCancel)).toBeLessThan(tolerance);
    send("touchend", [], [touch(0, 0, 0)]);
  });
});

describe("slice view, mouse drag", () => {
  it("rotates in the slice view's own sense and closes a closed path", async () => {
    const { viewer, slices } = await makeViewer();
    const viewerOrientation =
      viewer.navigationState.pose.orientation.orientation;
    for (const [index, panel] of slices.entries()) {
      // The three panels run the same assertions, so every failure names its own.
      const where = `slice panel ${index}`;
      const panelPose = panel.navigationState.pose;
      const panelOrientation = panelPose.orientation.orientation;
      // `Position.value` is not a stable reference.  A slice panel's position is linked to the
      // viewer's, and the round trip through `Position.assign` allocates a new array, so a
      // reference held across a move becomes a detached copy that nothing writes to.  Read it
      // afresh at every use, and write through the setter.
      const viewerStart = quat.clone(viewerOrientation);
      const startPosition = Float32Array.from(panelPose.position.value);
      const rect = panel.element.getBoundingClientRect();
      const x = Math.round(rect.left + rect.width * 0.3);
      const y = Math.round(rect.top + rect.height * 0.35);

      const reset = async () => {
        quat.copy(viewerOrientation, viewerStart);
        viewer.navigationState.pose.orientation.changed.dispatch();
        panelPose.position.value = Float32Array.from(startPosition);
        panel.element.dispatchEvent(
          new MouseEvent("mouseleave", { bubbles: false, view: window }),
        );
        await nextFrames(4);
      };
      // A slice-view drag keeps the point under the cursor fixed, so the panel has to have
      // picked one.
      const hover = async () => {
        panel.element.dispatchEvent(
          new MouseEvent("mousemove", {
            bubbles: true,
            clientX: x,
            clientY: y,
            view: window,
          }),
        );
        await vi.waitFor(
          () => expect(viewer.mouseState.updateUnconditionally()).toBe(true),
          { timeout: 5000 },
        );
      };

      // A slice-view drag turns the viewer's pose about the panel's own axes, a quarter degree
      // per pixel in both directions.
      for (const [deltaX, deltaY, axis, angle] of [
        [40, 0, kAxes[1], panelAngle(-40)],
        [0, 40, kAxes[0], panelAngle(-40)],
      ] as [number, number, vec3, number][]) {
        await hover();
        const globalAxis = vec3.transformQuat(
          vec3.create(),
          axis,
          panelOrientation,
        );
        const expected = quat.multiply(
          quat.create(),
          quat.setAxisAngle(quat.create(), globalAxis, angle),
          viewerStart,
        );
        const drag = pressAt(panel.element, x, y, true);
        drag.moveTo(deltaX, deltaY);
        expect(
          angleBetween(viewerOrientation, expected),
          `${where}, single move of (${deltaX}, ${deltaY})`,
        ).toBeLessThan(tolerance);
        drag.release();
        await reset();
      }

      // As in the perspective view: a second press must anchor where the first drag left off,
      // which one `TrackballDrag` shared across drags would not do.
      await hover();
      const first = pressAt(panel.element, x, y, true);
      first.moveTo(70, 110);
      first.release();
      await nextFrames(2);
      await hover();
      const afterFirst = quat.clone(viewerOrientation);
      const secondAxis = vec3.transformQuat(
        vec3.create(),
        kAxes[1],
        panelOrientation,
      );
      const afterSecond = quat.multiply(
        quat.create(),
        quat.setAxisAngle(quat.create(), secondAxis, panelAngle(-40)),
        afterFirst,
      );
      const second = pressAt(panel.element, x, y, true);
      second.moveTo(40, 0);
      expect(
        angleBetween(viewerOrientation, afterSecond),
        `${where}, second drag`,
      ).toBeLessThan(tolerance);
      second.release();
      await reset();

      // A closed path, checking the picked point as well as the orientation: the position is
      // rewritten on every move to keep that point fixed, so it is the position that can drift.
      await hover();
      const fixedPoint = Float32Array.from(viewer.mouseState.position);
      const localCoordinates = () => {
        const transform = mat4.create();
        panelPose.toMat4(transform, 1);
        mat4.invert(transform, transform);
        return vec3.transformMat4(
          vec3.create(),
          vec3.fromValues(fixedPoint[0], fixedPoint[1], fixedPoint[2]),
          transform,
        );
      };
      const panelStart = quat.clone(panelOrientation);
      const expectedLocal = localCoordinates();
      let worstLocalMove = 0;
      const drag = pressAt(panel.element, x, y, true);
      for (const [deltaX, deltaY] of circle(360, 100)) {
        drag.moveTo(deltaX, deltaY);
        worstLocalMove = Math.max(
          worstLocalMove,
          vec3.distance(localCoordinates(), expectedLocal),
        );
      }
      drag.release();
      expect(
        angleBetween(panelOrientation, panelStart),
        `${where}, own orientation after a closed path`,
      ).toBeLessThan(tolerance);
      expect(
        angleBetween(viewerOrientation, viewerStart),
        `${where}, viewer orientation after a closed path`,
      ).toBeLessThan(tolerance);
      // Two measures, of which the second is the demanding one: composing per-event increments
      // keeps the picked point about as well as this does, but leaves the position some 18
      // voxels out where this leaves 0.14.  Both vary from run to run, so the thresholds are well
      // above those values, and what they guard against moves the point by tens of voxels.
      expect(
        worstLocalMove,
        `${where}, farthest the picked point moved, in canonical voxels`,
      ).toBeLessThan(2);
      const endPosition = panelPose.position.value;
      for (let dim = 0; dim < 3; ++dim) {
        expect(
          Math.abs(endPosition[dim] - startPosition[dim]),
          `${where}, position drift in dimension ${dim}`,
        ).toBeLessThan(2);
      }
      await reset();
    }
  });
});
