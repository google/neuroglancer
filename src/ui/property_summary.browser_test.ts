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
import { DisplayContext } from "#src/display_context.js";
import { makeLayer } from "#src/layer/index.js";
import { WatchableValue } from "#src/trackable_value.js";
import {
  NumericalPropertiesSummary,
  type NumericalSummaryQueryResult,
  renderCategoricalPropertiesSummary,
} from "#src/ui/property_summary.js";
import { DataType } from "#src/util/data_type.js";
import { Viewer } from "#src/viewer.js";
import "#layer/annotation";

test("collapsed numerical groups expose column visibility without changing filters", () => {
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
    {
      expandableProperties: true,
      showSortControl: false,
      showPropertyTypes: false,
    },
  );
  const element = summary.listElement!;
  document.body.append(element);
  try {
    const details = element.querySelector("details")!;
    const header = details.querySelector("summary")!;
    const checkbox = header.querySelector<HTMLInputElement>(
      'input[type="checkbox"][aria-label="Show score column"]',
    )!;
    const description = details.querySelector(
      ".neuroglancer-property-summary-description",
    )!;
    expect(details.open).toBe(false);
    expect(header.textContent).toBe("score");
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
  } finally {
    element.remove();
    summary.dispose();
  }
});

test("annotation state keeps column preferences but drops the legacy description toggle", () => {
  const viewer = new Viewer(new DisplayContext(document.createElement("div")));
  const visibility = {
    annotationListColumns: ["score"],
    annotationListHiddenCoordinates: ["local:x"],
    annotationListTypeColumnVisible: false,
  };
  const layer = makeLayer(viewer.layerSpecification, "annotations", {
    type: "annotation",
    ...visibility,
    annotationListDescriptionsVisible: false,
  });
  try {
    const saved = layer.layer!.toJSON();
    expect(saved).toMatchObject(visibility);
    expect(saved).not.toHaveProperty("annotationListDescriptionsVisible");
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
