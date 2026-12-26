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

// These tests construct `Touch` objects, which jsdom does not provide, so they run in the
// `browser` project rather than the `node` one.

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  EventActionMap,
  registerActionListener,
} from "#src/util/event_action_map.js";
import type { TouchTranslateInfo } from "#src/util/touch_bindings.js";
import { TouchEventBinder } from "#src/util/touch_bindings.js";

const eventMap = EventActionMap.fromObject({
  "at:touchtranslate1": "test-translate",
  "at:touchtranslate2": "test-translate",
});

let cleanup: (() => void)[] = [];

afterEach(() => {
  for (const f of cleanup) f();
  cleanup = [];
});

function makeHarness() {
  const target = document.createElement("div");
  document.body.appendChild(target);
  const binder = new TouchEventBinder(target, eventMap);
  const received: TouchTranslateInfo[] = [];
  const unregister = registerActionListener<TouchTranslateInfo>(
    target,
    "test-translate",
    (event) => {
      received.push(event.detail);
    },
  );
  cleanup.push(() => {
    unregister();
    binder.dispose();
    target.remove();
  });
  return { target, received };
}

function makeTouch(
  target: Element,
  identifier: number,
  clientX: number,
  clientY: number,
) {
  return new Touch({ identifier, target, clientX, clientY });
}

function makeTouchEvent(
  type: "touchstart" | "touchmove" | "touchend" | "touchcancel",
  targetTouches: Touch[],
  changedTouches: Touch[] = targetTouches,
) {
  return new TouchEvent(type, {
    bubbles: true,
    // A real `touchcancel` is not cancelable, and the binder guards `preventDefault` on that.
    cancelable: type !== "touchcancel",
    touches: targetTouches,
    targetTouches,
    changedTouches,
  });
}

function dispatchTouchEvent(
  target: HTMLElement,
  type: "touchstart" | "touchmove" | "touchend" | "touchcancel",
  targetTouches: Touch[],
  changedTouches: Touch[] = targetTouches,
) {
  const event = makeTouchEvent(type, targetTouches, changedTouches);
  target.dispatchEvent(event);
  return event;
}

/**
 * Presses one finger at (`startX`, `startY`), drags it right in `steps` increments of 20 px, then
 * lifts it.  20 px clears both `moveThreshold` and `translateThreshold`, so each increment
 * dispatches a `touchtranslate1` event.
 */
function dragOneFinger(
  target: HTMLElement,
  identifier: number,
  startX: number,
  startY: number,
  steps: number,
) {
  dispatchTouchEvent(target, "touchstart", [
    makeTouch(target, identifier, startX, startY),
  ]);
  for (let i = 1; i <= steps; ++i) {
    dispatchTouchEvent(target, "touchmove", [
      makeTouch(target, identifier, startX + 20 * i, startY),
    ]);
  }
  dispatchTouchEvent(
    target,
    "touchend",
    [],
    [makeTouch(target, identifier, startX + 20 * steps, startY)],
  );
}

describe("TouchEventBinder", () => {
  it("cancels the default action of a touch event, but only when it is cancelable", () => {
    // Without the call, the browser's own scrolling, zooming, and synthesized mouse events come
    // back for every touch that does not go on to dispatch an action.  Without the guard, Chrome
    // logs a warning for each `touchcancel`, which is not cancelable.
    const { target } = makeHarness();
    const touch = makeTouch(target, 0, 100, 100);
    const start = dispatchTouchEvent(target, "touchstart", [touch]);
    expect(start.defaultPrevented).toBe(true);

    // `defaultPrevented` stays false on an event that is not cancelable whether or not
    // `preventDefault` was called, so the guard needs a spy rather than the flag.
    const cancel = makeTouchEvent("touchcancel", [], [touch]);
    const preventDefault = vi.spyOn(cancel, "preventDefault");
    target.dispatchEvent(cancel);
    expect(preventDefault).not.toHaveBeenCalled();
  });

  it("reports one gestureId for the whole of a gesture", () => {
    const { target, received } = makeHarness();
    dragOneFinger(target, 0, 100, 100, 4);
    expect(received.length).toEqual(4);
    expect(new Set(received.map((info) => info.gestureId)).size).toEqual(1);
    expect(received.map((info) => info.deltaX)).toEqual([20, 20, 20, 20]);
  });

  it("reports a different gestureId for a gesture that reuses a touch identifier", () => {
    const { target, received } = makeHarness();
    dragOneFinger(target, 0, 100, 100, 3);
    dragOneFinger(target, 0, 100, 100, 3);
    expect(received.length).toEqual(6);

    // Both gestures use identifier 0 above, which a browser is free to do: the specification
    // requires an identifier to be unique only among the touches active at one time.  A handler
    // that accumulates across events therefore cannot use the identifier to tell one gesture from
    // the next, which is what `gestureId` is for.
    const first = received.slice(0, 3).map((info) => info.gestureId);
    const second = received.slice(3).map((info) => info.gestureId);
    expect(new Set(first).size).toEqual(1);
    expect(new Set(second).size).toEqual(1);
    expect(first[0]).not.toEqual(second[0]);
  });

  it("starts a new gesture after the operating system cancels one", () => {
    const { target, received } = makeHarness();

    // A gesture that ends in `touchcancel` rather than `touchend`, as it does when a system
    // gesture, a palm, or a notification interrupts it.
    dispatchTouchEvent(target, "touchstart", [makeTouch(target, 0, 100, 100)]);
    dispatchTouchEvent(target, "touchmove", [makeTouch(target, 0, 120, 100)]);
    dispatchTouchEvent(
      target,
      "touchcancel",
      [],
      [makeTouch(target, 0, 120, 100)],
    );

    // A new gesture, reusing the identifier and starting where the first one started.
    dispatchTouchEvent(target, "touchstart", [makeTouch(target, 0, 100, 100)]);
    dispatchTouchEvent(target, "touchmove", [makeTouch(target, 0, 120, 100)]);

    expect(received.length).toEqual(2);
    expect(received[0].gestureId).not.toEqual(received[1].gestureId);
    // Both moves are the same 20 px to the right, so an accumulating handler that missed the
    // cancel would also see a spurious -20 between them.
    expect(received.map((info) => info.deltaX)).toEqual([20, 20]);
  });

  it("starts a new gesture when a finger is added or lifted mid-drag", () => {
    const { target, received } = makeHarness();

    dispatchTouchEvent(target, "touchstart", [makeTouch(target, 0, 100, 100)]);
    dispatchTouchEvent(target, "touchmove", [makeTouch(target, 0, 120, 100)]);
    const oneFingerBefore = received.at(-1)!;
    expect(oneFingerBefore.event.targetTouches.length).toEqual(1);

    dispatchTouchEvent(target, "touchstart", [
      makeTouch(target, 0, 120, 100),
      makeTouch(target, 1, 200, 100),
    ]);
    dispatchTouchEvent(target, "touchmove", [
      makeTouch(target, 0, 140, 100),
      makeTouch(target, 1, 220, 100),
    ]);
    const twoFinger = received.at(-1)!;
    expect(twoFinger.event.targetTouches.length).toEqual(2);

    dispatchTouchEvent(
      target,
      "touchend",
      [makeTouch(target, 0, 140, 100)],
      [makeTouch(target, 1, 220, 100)],
    );
    dispatchTouchEvent(target, "touchmove", [makeTouch(target, 0, 160, 100)]);
    const oneFingerAfter = received.at(-1)!;
    expect(oneFingerAfter.event.targetTouches.length).toEqual(1);

    // Adding or lifting a finger moves the center of the touch points, so a handler that
    // accumulates `deltaX` and `deltaY` has to start over at each boundary.  The two one-finger
    // spans straddle the two-finger one and must differ from it and from each other.
    expect(oneFingerBefore.gestureId).not.toEqual(twoFinger.gestureId);
    expect(oneFingerAfter.gestureId).not.toEqual(twoFinger.gestureId);
    expect(oneFingerAfter.gestureId).not.toEqual(oneFingerBefore.gestureId);
  });
});
