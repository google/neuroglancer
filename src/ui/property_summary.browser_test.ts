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
import { AnnotationLayerState } from "#src/annotation/annotation_layer_state.js";
import { AnnotationSource, AnnotationType } from "#src/annotation/index.js";
import { AnnotationLayer } from "#src/annotation/renderlayer.js";
import { DisplayContext } from "#src/display_context.js";
import { AnnotationUserLayer } from "#src/layer/annotation/index.js";
import { makeLayer } from "#src/layer/index.js";
import { SegmentationUserLayer } from "#src/layer/segmentation/index.js";
import {
  PreprocessedSegmentPropertyMap,
  SegmentPropertyMap,
} from "#src/segmentation_display_state/property_map.js";
import { WatchableValue } from "#src/trackable_value.js";
import { AnnotationTab } from "#src/ui/annotations.js";
import {
  NumericalPropertiesSummary,
  type NumericalSummaryQueryResult,
  renderCategoricalPropertiesSummary,
} from "#src/ui/property_summary.js";
import { SegmentDisplayTab } from "#src/ui/segment_list.js";
import { DataType } from "#src/util/data_type.js";
import { Viewer } from "#src/viewer.js";

test("annotation enum options omit the hash prefix used by segment tags", () => {
  const chips = [
    {
      key: "active",
      label: "active",
      count: 1,
      totalCount: 1,
      included: true,
      excluded: false,
      onToggle: () => {},
    },
  ];
  const enums = renderCategoricalPropertiesSummary({
    propertyCount: 1,
    groups: [{ key: "status", label: "Status", chips, open: true }],
  })!;
  const tags = renderCategoricalPropertiesSummary({
    propertyCount: 1,
    chips,
    open: true,
  })!;
  document.body.append(enums, tags);
  try {
    const labelSelector = ".neuroglancer-segment-query-result-tag-name";
    expect(
      getComputedStyle(enums.querySelector(labelSelector)!, "::before").content,
    ).toBe("none");
    expect(
      getComputedStyle(tags.querySelector(labelSelector)!, "::before").content,
    ).toBe('"#"');
  } finally {
    enums.remove();
    tags.remove();
  }
});

test("the segment filter collapses without hiding the segment tables and reopens on focus", async () => {
  const viewer = new Viewer(new DisplayContext(document.createElement("div")));
  const managedLayer = makeLayer(viewer.layerSpecification, "segments", {
    type: "segmentation",
  });
  const layer = managedLayer.layer;
  if (!(layer instanceof SegmentationUserLayer)) {
    throw new Error("Expected a segmentation layer");
  }
  const tab = new SegmentDisplayTab(layer);
  document.body.append(tab.element);
  try {
    const filter = tab.sections[0];
    const query = filter.body.querySelector("input")!;
    const statistics = filter.body.querySelector(
      ".neuroglancer-property-list-statistics",
    );
    const tables = tab.element.querySelectorAll(".neuroglancer-segment-list");
    expect(statistics).not.toBeNull();
    expect(tables).toHaveLength(2);
    expect([...tables].some((table) => filter.container.contains(table))).toBe(
      false,
    );
    expect(query.checkVisibility()).toBe(true);
    filter.header.click();
    expect(query.checkVisibility()).toBe(false);
    expect(layer.accordions.toJSON()).toMatchObject({
      segments: { filterExpanded: false },
    });
    layer.segmentQueryFocusTime.value = Date.now();
    await expect.poll(() => document.activeElement).toBe(query);
    expect(query.checkVisibility()).toBe(true);
  } finally {
    tab.dispose();
    managedLayer.dispose();
    viewer.dispose();
  }
});

test.each(["annotation", "segmentation"])(
  "the %s filter and list share panel height without scrolling the query",
  (type) => {
    const viewer = new Viewer(
      new DisplayContext(document.createElement("div")),
    );
    const managedLayer = makeLayer(viewer.layerSpecification, type, { type });
    const { layer } = managedLayer;
    const tab =
      layer instanceof AnnotationUserLayer
        ? new AnnotationTab(layer)
        : layer instanceof SegmentationUserLayer
          ? new SegmentDisplayTab(layer)
          : undefined;
    if (tab === undefined) throw new Error(`Unexpected layer type: ${type}`);
    tab.element.style.height = "60vh";
    document.body.append(tab.element);
    try {
      const query = tab.element.querySelector(
        ".neuroglancer-property-list-query-container",
      )!;
      const results = query.nextElementSibling!;
      const statistics = results.querySelector<HTMLElement>(
        ".neuroglancer-property-list-statistics",
      )!;
      statistics.style.display = "";
      const content = document.createElement("div");
      content.style.height = "60vh";
      statistics.appendChild(content);
      const list = [
        ...tab.element.querySelectorAll(
          ".neuroglancer-annotation-list, .neuroglancer-segment-list",
        ),
      ].find((element) => element.checkVisibility())!;
      const rows = document.createElement("div");
      rows.style.height = "60vh";
      list.appendChild(rows);
      const filter = query.closest(".neuroglancer-property-list-filter")!;
      const matches = list.closest(".neuroglancer-property-list-matches")!;
      expect(filter.clientHeight).toBe(matches.clientHeight);
      const queryTop = query.getBoundingClientRect().top;
      const listBounds = list.getBoundingClientRect();
      const resultsHeight = results.clientHeight;
      expect(results.scrollHeight).toBeGreaterThan(results.clientHeight);
      expect(listBounds.height).toBeGreaterThan(0);
      expect(listBounds.bottom).toBeLessThanOrEqual(
        tab.element.getBoundingClientRect().bottom,
      );

      results.scrollTop = results.scrollHeight;
      expect(results.scrollTop).toBeGreaterThan(0);
      expect(query.getBoundingClientRect().top).toBe(queryTop);
      expect(list.getBoundingClientRect().top).toBe(listBounds.top);

      tab.element.style.height = "48vh";
      expect(results.clientHeight).toBeLessThan(resultsHeight);
      expect(list.getBoundingClientRect().height).toBeLessThan(
        listBounds.height,
      );
      const sharedListHeight = list.getBoundingClientRect().height;
      const sharedResultsHeight = results.clientHeight;

      rows.style.height = "32px";
      expect(results.clientHeight).toBeGreaterThan(sharedResultsHeight);
      rows.style.height = "60vh";

      content.style.height = "8px";
      expect(results.scrollHeight).toBe(results.clientHeight);
      const shortFilterListHeight = list.getBoundingClientRect().height;
      expect(shortFilterListHeight).toBeGreaterThan(sharedListHeight);

      filter
        .querySelector<HTMLElement>(".neuroglancer-accordion-header")!
        .click();
      expect(query.checkVisibility()).toBe(false);
      expect(list.getBoundingClientRect().height).toBeGreaterThan(
        shortFilterListHeight,
      );
    } finally {
      tab.dispose();
      managedLayer.dispose();
      viewer.dispose();
    }
  },
);

test.each(["annotation", "segmentation"])(
  "the %s filter shows and clears query errors",
  async (type) => {
    const viewer = new Viewer(
      new DisplayContext(document.createElement("div")),
    );
    const managedLayer = makeLayer(viewer.layerSpecification, type, { type });
    const { layer } = managedLayer;
    const tab =
      layer instanceof AnnotationUserLayer
        ? new AnnotationTab(layer)
        : layer instanceof SegmentationUserLayer
          ? new SegmentDisplayTab(layer)
          : undefined;
    if (tab === undefined) throw new Error(`Unexpected layer type: ${type}`);
    document.body.append(tab.element);
    try {
      const query = tab.element.querySelector<HTMLInputElement>(
        ".neuroglancer-property-list-query",
      )!;
      const errors = query.nextElementSibling!;
      const enterQuery = (text: string) => {
        query.value = text;
        query.dispatchEvent(new Event("input", { bubbles: true }));
      };
      enterQuery("/[/");
      await expect
        .poll(() => errors.textContent)
        .toContain(
          type === "annotation"
            ? "Invalid regular expression syntax"
            : "No label property",
        );
      expect(query.getAttribute("aria-invalid")).toBe("true");
      if (type === "annotation") {
        expect(errors.textContent).toContain(
          "without applying this text query",
        );
      }

      enterQuery(type === "annotation" ? "/example/" : "1");
      await expect.poll(() => errors.textContent).toBe("");
      expect(query.getAttribute("aria-invalid")).toBe("false");
    } finally {
      tab.dispose();
      managedLayer.dispose();
      viewer.dispose();
    }
  },
);

function makeSegmentPropertyMap() {
  return new PreprocessedSegmentPropertyMap(
    new SegmentPropertyMap({
      inlineProperties: {
        ids: BigUint64Array.of(1n, 2n),
        properties: ["score", "size"].map((id) => ({
          id,
          type: "number",
          dataType: DataType.UINT8,
          description: undefined,
          values: Uint8Array.of(1, 2),
          bounds: [1, 2],
        })),
      },
    }),
  );
}

test("segment numerical groups restore their expanded state and toggle individually with Shift-click", async () => {
  const viewer = new Viewer(new DisplayContext(document.createElement("div")));
  const managedLayer = makeLayer(viewer.layerSpecification, "segments", {
    type: "segmentation",
    segmentListExpandedProperties: ["score"],
  });
  const { layer } = managedLayer;
  if (!(layer instanceof SegmentationUserLayer)) {
    throw new Error("Expected a segmentation layer");
  }
  layer.displayState.originalSegmentationGroupState.segmentPropertyMap.value =
    makeSegmentPropertyMap();
  const tab = new SegmentDisplayTab(layer);
  document.body.append(tab.element);
  try {
    const groups = Array.from(
      tab.element.querySelectorAll<HTMLDetailsElement>(
        "details.neuroglancer-property-summary-property",
      ),
    );
    const openGroups = () =>
      groups
        .filter((group) => group.open)
        .map((group) => group.dataset.propertyId);
    expect(openGroups()).toEqual(["score"]);

    groups[1].querySelector("summary")!.click();
    await expect
      .poll(() => layer.toJSON()["segmentListExpandedProperties"])
      .toEqual(["score", "size"]);

    const firstHeading = groups[0].querySelector("summary")!;
    const shiftClick = () =>
      firstHeading.dispatchEvent(
        new MouseEvent("click", {
          bubbles: true,
          cancelable: true,
          shiftKey: true,
        }),
      );
    shiftClick();
    expect(openGroups()).toEqual(["size"]);
    await expect
      .poll(() => layer.toJSON()["segmentListExpandedProperties"])
      .toEqual(["size"]);

    shiftClick();
    expect(openGroups()).toEqual(["score", "size"]);
  } finally {
    tab.dispose();
    managedLayer.dispose();
    viewer.dispose();
  }
});

test("an inactive segment property sort arrow appears on keyboard focus", async () => {
  const viewer = new Viewer(new DisplayContext(document.createElement("div")));
  const managedLayer = makeLayer(viewer.layerSpecification, "segments", {
    type: "segmentation",
  });
  const { layer } = managedLayer;
  if (!(layer instanceof SegmentationUserLayer)) {
    throw new Error("Expected a segmentation layer");
  }
  await expect.poll(() => layer.isReady).toBe(true);
  layer.displayState.originalSegmentationGroupState.segmentPropertyMap.value =
    makeSegmentPropertyMap();
  const tab = new SegmentDisplayTab(layer);
  document.body.append(tab.element);
  try {
    layer.displayState.segmentQuery.value = "|score";
    const sortControl = () =>
      [
        ...tab.element.querySelectorAll<HTMLElement>(
          ".neuroglancer-property-list-column-sort",
        ),
      ].find((element) => element.firstElementChild?.textContent === "score");
    await expect
      .poll(() => sortControl()?.getAttribute("aria-pressed"))
      .toBe("false");
    const header = sortControl()!;
    const arrow = header.querySelector(
      ".neuroglancer-property-list-header-sort",
    )!;
    expect(getComputedStyle(arrow).visibility).toBe("hidden");

    const query = tab.element.querySelector<HTMLInputElement>(
      ".neuroglancer-property-list-query",
    )!;
    query.focus();
    header.focus();
    expect(header.matches(":focus-visible")).toBe(true);
    expect(getComputedStyle(arrow).visibility).toBe("visible");

    header.blur();
    expect(getComputedStyle(arrow).visibility).toBe("hidden");
  } finally {
    tab.dispose();
    managedLayer.dispose();
    viewer.dispose();
  }
});

test("collapsed numerical groups show filter state and expose column visibility without changing filters", async () => {
  const numericalConstraints = [
    { fieldId: "score", bounds: [1, 2] as [number, number] },
  ];
  const queryResult = new WatchableValue<
    NumericalSummaryQueryResult | undefined
  >({
    query: {
      numericalConstraints,
      sortBy: [{ fieldId: "id", order: "<" }],
      includeColumns: [],
    },
    indices: [0],
  });
  const summary = new NumericalPropertiesSummary(
    {
      properties: [
        {
          id: "score",
          dataType: DataType.UINT8,
          bounds: [0, 4],
          description: "Confidence rating",
        },
      ],
      updateHistograms(_result, histograms, [window]) {
        histograms[0] = { window, histogram: new Uint32Array(258) };
      },
    },
    queryResult,
    (query) => {
      queryResult.value = { ...queryResult.value!, query };
    },
  );
  const element = summary.listElement!;
  document.body.append(element);
  try {
    const details = element.querySelector("details")!;
    const header = details.querySelector("summary")!;
    const name = header.querySelector(".neuroglancer-property-summary-name")!;
    const checkbox = header.querySelector<HTMLInputElement>(
      'input[type="checkbox"][aria-label="Show score column"]',
    )!;
    const description = details.querySelector(
      ".neuroglancer-property-summary-description",
    )!;
    expect(details.open).toBe(false);
    expect(header.textContent).toBe("score");
    expect(getComputedStyle(details).marginBottom).toBe("0px");
    await expect
      .poll(() => getComputedStyle(name).color)
      .toBe("rgb(255, 255, 0)");
    expect(description.textContent).toBe("Confidence rating");
    expect(description.checkVisibility()).toBe(false);
    checkbox.click();
    expect(queryResult.value?.query.includeColumns).toEqual(["score"]);
    expect(details.open).toBe(false);

    checkbox.click();
    expect(queryResult.value?.query.includeColumns).toEqual([]);
    expect(details.open).toBe(false);
    expect(queryResult.value?.query.numericalConstraints).toEqual(
      numericalConstraints,
    );
    expect(queryResult.value?.query.sortBy).toEqual([
      { fieldId: "id", order: "<" },
    ]);
    header.click();
    expect(description.checkVisibility()).toBe(true);
    expect(details.textContent?.match(/score/g)).toHaveLength(1);
    expect(details.querySelector('[title^="Sort by"]')).toBeNull();
    checkbox.click();
    expect(details.open).toBe(true);
    const result = queryResult.value!;
    queryResult.value = {
      ...result,
      query: { ...result.query, numericalConstraints: [] },
    };
    await expect
      .poll(() => getComputedStyle(name).color)
      .not.toBe("rgb(255, 255, 0)");
  } finally {
    element.remove();
    summary.dispose();
  }
});

test("the viewport applies a restored annotation query without opening the tab", async () => {
  const viewer = new Viewer(new DisplayContext(document.createElement("div")));
  viewer.coordinateSpace.restoreState({
    x: [1, "m"],
    y: [1, "m"],
    z: [1, "m"],
  });
  const managedLayer = makeLayer(viewer.layerSpecification, "annotations", {
    type: "annotation",
    source: "local://annotations",
    annotationProperties: [{ id: "score", type: "float32" }],
    annotations: [
      { id: "low", type: "point", point: [0, 0, 0], props: [2] },
      { id: "high", type: "point", point: [1, 1, 1], props: [8] },
      { id: "highest", type: "point", point: [2, 2, 2], props: [9] },
    ],
    annotationQuery: "score>=5",
  });
  try {
    const { layer } = managedLayer;
    if (!(layer instanceof AnnotationUserLayer)) {
      throw new Error("Expected an annotation layer");
    }
    await expect.poll(() => layer.annotationStates.states.length).toBe(1);
    const [state] = layer.annotationStates.states;
    const { filteredAnnotationIds } = state;
    await expect
      .poll(() => filteredAnnotationIds.value)
      .toEqual(new Set(["high", "highest"]));

    const source = layer.localAnnotations!;
    const reference = source.getReference("high");
    try {
      source.update(reference, { ...reference.value!, properties: [3] });
      await expect
        .poll(() => filteredAnnotationIds.value)
        .toEqual(new Set(["highest"]));
    } finally {
      reference.dispose();
    }

    layer.annotationQuery.value = "/[/";
    await expect.poll(() => filteredAnnotationIds.value).toBeNull();
  } finally {
    managedLayer.dispose();
    viewer.dispose();
  }
});

test("coordinate filters match geometry outside the range of annotation midpoints", async () => {
  const viewer = new Viewer(new DisplayContext(document.createElement("div")));
  viewer.coordinateSpace.restoreState({
    x: [1, "m"],
    y: [1, "m"],
    z: [1, "m"],
  });
  const managedLayer = makeLayer(viewer.layerSpecification, "annotations", {
    type: "annotation",
    source: "local://annotations",
    annotations: [
      { id: "line", type: "line", pointA: [0, 0, 0], pointB: [10, 0, 0] },
      { id: "point", type: "point", point: [8, 0, 0] },
    ],
    annotationQuery: "x>=2 x<=3",
  });
  try {
    const { layer } = managedLayer;
    if (!(layer instanceof AnnotationUserLayer)) {
      throw new Error("Expected an annotation layer");
    }
    await expect
      .poll(() => layer.annotationStates.states[0]?.filteredAnnotationIds.value)
      .toEqual(new Set(["line"]));
  } finally {
    managedLayer.dispose();
    viewer.dispose();
  }
});

test("annotation highlighting, filtering, and measurements scope IDs to their source", async () => {
  const viewer = new Viewer(new DisplayContext(document.createElement("div")));
  viewer.coordinateSpace.restoreState({
    x: [1, "m"],
    y: [1, "m"],
    z: [1, "m"],
  });
  const managedLayer = makeLayer(viewer.layerSpecification, "annotations", {
    type: "annotation",
    source: "local://annotations",
    annotations: [
      {
        id: "shared",
        type: "axis_aligned_bounding_box",
        pointA: [0, 0, 0],
        pointB: [2, 2, 2],
        description: "keep",
      },
    ],
  });
  try {
    const { layer } = managedLayer;
    if (!(layer instanceof AnnotationUserLayer)) {
      throw new Error("Expected an annotation layer");
    }
    await expect.poll(() => layer.annotationStates.states.length).toBe(1);
    const [firstState] = layer.annotationStates.states;
    const otherSource = new AnnotationSource(3);
    otherSource
      .add({
        id: "shared",
        type: AnnotationType.AXIS_ALIGNED_BOUNDING_BOX,
        pointA: Float32Array.of(1, 1, 1),
        pointB: Float32Array.of(5, 3, 3),
        description: "reject",
        properties: [],
      })
      .dispose();
    const otherState = new AnnotationLayerState({
      ...firstState,
      source: otherSource,
      subsourceId: "other",
      subsourceIndex: 1,
    });
    const detach = layer.annotationStates.add(otherState);
    const firstRenderer = new AnnotationLayer(
      layer.manager.chunkManager,
      firstState.addRef(),
    );
    const otherRenderer = new AnnotationLayer(
      layer.manager.chunkManager,
      otherState,
    );
    const renderedBoxes = (renderer: AnnotationLayer) => {
      renderer.updateBuffer();
      return renderer.serializedAnnotations!.typeToIds[
        AnnotationType.AXIS_ALIGNED_BOUNDING_BOX
      ];
    };
    const tab = new AnnotationTab(layer);
    tab.element.style.height = "500px";
    document.body.append(tab.element);
    const hoveredRow = () =>
      tab.element.querySelector(".neuroglancer-annotation-hover")?.textContent;
    const hover = (state: AnnotationLayerState) => {
      layer.annotationDisplayState.hoverState.value = {
        id: "shared",
        annotationLayerState: state,
        partIndex: 0,
      };
    };
    try {
      expect(renderedBoxes(otherRenderer)).toEqual(["shared"]);
      layer.annotationQuery.value = "<description";
      await expect
        .poll(() => layer.annotationListOrder?.[1]?.state)
        .toBe(otherState);
      await expect
        .poll(
          () =>
            tab.element.querySelectorAll(".neuroglancer-annotation-description")
              .length,
        )
        .toBe(2);
      hover(firstState);
      expect(hoveredRow()).toContain("keep");
      hover(otherState);
      expect(hoveredRow()).toContain("reject");

      layer.annotationQuery.value = "keep <description";
      await expect.poll(() => renderedBoxes(otherRenderer)).toEqual([]);
      expect(renderedBoxes(firstRenderer)).toEqual(["shared"]);
      await expect
        .poll(() =>
          Array.from(
            tab.element.querySelectorAll(
              ".neuroglancer-annotation-description",
            ),
            (element) => element.textContent,
          ),
        )
        .toEqual(["keep"]);
      hover(firstState);
      expect(hoveredRow()).toContain("keep");
      hover(otherState);
      expect(hoveredRow()).toBeUndefined();

      layer.annotationQuery.value = "|volume";
      await expect.poll(() => renderedBoxes(otherRenderer)).toEqual(["shared"]);
      const volumes = () =>
        Array.from(
          tab.element.querySelectorAll(
            ".neuroglancer-annotation-list-property-value",
          ),
          (element) => element.textContent,
        );
      await expect.poll(volumes).toEqual(["8.000 m³", "16.00 m³"]);

      layer.annotationQuery.value = "volume>=12 |volume";
      await expect.poll(volumes).toEqual(["16.00 m³"]);
      await expect.poll(() => renderedBoxes(firstRenderer)).toEqual([]);
      expect(renderedBoxes(otherRenderer)).toEqual(["shared"]);
    } finally {
      tab.element.remove();
      tab.dispose();
      detach();
      otherRenderer.dispose();
      firstRenderer.dispose();
    }
  } finally {
    managedLayer.dispose();
    viewer.dispose();
  }
});

test("annotation column directives override defaults and stay in sync with checkboxes", async () => {
  const viewer = new Viewer(new DisplayContext(document.createElement("div")));
  viewer.coordinateSpace.restoreState({
    x: [1, "m"],
    y: [1, "m"],
    z: [1, "m"],
  });
  const managedLayer = makeLayer(viewer.layerSpecification, "annotations", {
    type: "annotation",
    source: "local://annotations",
    annotationProperties: [{ id: "score", type: "float32" }],
    annotations: [
      {
        id: "a",
        type: "point",
        point: [0, 0, 0],
        description: "keep",
        props: [2],
      },
      {
        id: "b",
        type: "point",
        point: [1, 1, 1],
        description: "skip",
        props: [3],
      },
    ],
    annotationQuery: "keep |score score>=0 -type -x",
  });
  try {
    const { layer } = managedLayer;
    if (!(layer instanceof AnnotationUserLayer)) {
      throw new Error("Expected an annotation layer");
    }
    await expect.poll(() => layer.annotationStates.states.length).toBe(1);
    const tab = new AnnotationTab(layer);
    tab.element.style.height = "500px";
    document.body.append(tab.element);
    try {
      const header = tab.element.querySelector(
        ".neuroglancer-annotation-list-header",
      )!;
      const property = () =>
        header.querySelector(".neuroglancer-property-list-column-sort-name")
          ?.textContent;
      const geometry = () =>
        header.querySelector(".neuroglancer-annotation-type-header");
      const row = () =>
        tab.element.querySelector(
          '.neuroglancer-annotation-list-entry[data-annotation-id="a"]',
        );
      const coordinates = () =>
        Array.from(
          header.querySelectorAll(
            ".neuroglancer-annotations-view-dimension-name",
          ),
          (element) => element.textContent,
        );
      await expect.poll(property).toBe("score");
      expect(geometry()).toBeNull();
      expect(coordinates()).toEqual(["y", "z"]);
      await expect.poll(row).not.toBeNull();
      expect(row()!.querySelector(".neuroglancer-annotation-icon")).toBeNull();
      const scoreRange = () =>
        Array.from(
          tab.element.querySelectorAll<HTMLInputElement>(
            '[data-property-id="score"] .neuroglancer-segment-query-result-numerical-plot-range-bound',
          ),
          (input) => input.value,
        );
      await expect.poll(scoreRange).toEqual(["2", "3"]);

      const checkbox = (label: string) =>
        tab.element.querySelector<HTMLInputElement>(
          `input[aria-label="Show ${label} column"]`,
        )!;
      expect(checkbox("score").checked).toBe(true);
      expect(checkbox("geometry type").checked).toBe(false);
      checkbox("score").click();
      checkbox("geometry type").click();
      expect(property()).toBeUndefined();
      expect(geometry()).not.toBeNull();
      expect(layer.toJSON()["annotationQuery"]).toMatch(
        /^-global:x keep\s+score>=0$/,
      );
      await expect
        .poll(() => row()?.querySelector(".neuroglancer-annotation-icon"))
        .toBeTruthy();
      await expect
        .poll(
          () => layer.annotationStates.states[0].filteredAnnotationIds.value,
        )
        .toEqual(new Set(["a"]));

      const upperBound = tab.element.querySelector<HTMLInputElement>(
        '[data-property-id="score"] input[title="Upper bound range"]',
      )!;
      upperBound.value = "2";
      upperBound.dispatchEvent(new Event("change"));
      await expect
        .poll(() => layer.annotationQuery.value)
        .toBe("-global:x score>=0 score<=2 keep");

      layer.annotationQuery.value = "keep";
      await expect.poll(coordinates).toEqual(["x", "y", "z"]);
      expect(property()).toBeUndefined();

      const sortedIds = () =>
        layer.annotationListOrder?.map(({ annotation }) => annotation.id);
      layer.annotationQuery.value = ">score";
      await expect.poll(sortedIds).toEqual(["b", "a"]);
      expect(property()).toBe("score");
      const scoreHeader = header.querySelector<HTMLElement>(
        ".neuroglancer-property-list-column-sort",
      )!;
      expect(scoreHeader.title).toBe("Sort by score in ascending order");
      scoreHeader.click();
      expect(layer.toJSON()["annotationQuery"]).toBe("<score");
      expect(sortedIds()).toEqual(["a", "b"]);
      scoreHeader.click();
      expect(layer.toJSON()["annotationQuery"]).toBe(">score");
      expect(sortedIds()).toEqual(["b", "a"]);
      scoreHeader.click();
      expect(layer.toJSON()["annotationQuery"]).toBe("<score");

      header
        .querySelector<HTMLElement>(".neuroglancer-annotations-view-dimension")!
        .click();
      expect(layer.toJSON()["annotationQuery"]).toBe("<x |score");
      expect(property()).toBe("score");

      layer.annotationQuery.value = ">score -score";
      await expect.poll(sortedIds).toEqual(["b", "a"]);
      expect(property()).toBeUndefined();

      layer.annotationQuery.value = "score>=10";
      await expect.poll(sortedIds).toEqual([]);
      expect(
        tab.element
          .querySelector(".neuroglancer-property-list-query")
          ?.getAttribute("aria-invalid"),
      ).toBe("false");
      await expect
        .poll(
          () => layer.annotationStates.states[0].filteredAnnotationIds.value,
        )
        .toEqual(new Set());
      const source = layer.localAnnotations!;
      const reference = source.getReference("a");
      try {
        source.update(reference, { ...reference.value!, properties: [12] });
        await expect.poll(sortedIds).toEqual(["a"]);
        expect(layer.annotationQuery.value).toBe("score>=10");
      } finally {
        reference.dispose();
      }
    } finally {
      tab.element.remove();
      tab.dispose();
    }
  } finally {
    managedLayer.dispose();
    viewer.dispose();
  }
});

test("annotation state drops removed options", () => {
  const viewer = new Viewer(new DisplayContext(document.createElement("div")));
  const layer = makeLayer(viewer.layerSpecification, "annotations", {
    type: "annotation",
    annotationListDescriptionsVisible: false,
    listLoadedAnnotations: true,
  });
  try {
    const saved = layer.layer!.toJSON();
    expect(saved).not.toHaveProperty("annotationListDescriptionsVisible");
    expect(saved).not.toHaveProperty("listLoadedAnnotations");
  } finally {
    layer.dispose();
    viewer.dispose();
  }
});

test("an annotation enum column remains recoverable when no filter options are available", () => {
  let visible = false;
  const element = renderCategoricalPropertiesSummary({
    propertyCount: 1,
    groups: [
      {
        key: "type",
        label: "Geometry type",
        description: "The shape of the annotation",
        chips: [],
        hidden: true,
        columnControls: [
          {
            label: "geometry type",
            isVisible: () => visible,
            setVisible: (value) => {
              visible = value;
            },
          },
        ],
      },
    ],
  })!;
  document.body.append(element);
  try {
    const details = element.querySelector("details")!;
    const header = details.querySelector("summary")!;
    const description = details.querySelector(
      ".neuroglancer-property-summary-description",
    )!;
    expect(description.textContent).toBe("The shape of the annotation");
    expect(description.checkVisibility()).toBe(false);
    header
      .querySelector<HTMLInputElement>(
        'input[type="checkbox"][aria-label="Show geometry type column"]',
      )!
      .click();
    expect(visible).toBe(true);
    expect(details.open).toBe(false);
    header.click();
    expect(description.checkVisibility()).toBe(true);
  } finally {
    element.remove();
  }
});
