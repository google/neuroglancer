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

import { page, userEvent } from "@vitest/browser/context";
import type {} from "@vitest/browser/matchers";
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

test("collapsed numerical groups expose column visibility without changing filters", async () => {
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
    const checkbox = page.getByRole("checkbox", { name: "Show score column" });
    const description = page.getByText("Confidence rating", { exact: true });
    expect(details.open).toBe(false);
    expect(header.textContent).toBe("score");
    await expect.element(description).not.toBeVisible();
    await checkbox.click();
    expect(queryResult.value?.query.includeColumns).toEqual(["score"]);
    expect(details.open).toBe(false);

    await userEvent.keyboard(" ");
    expect(queryResult.value?.query.includeColumns).toEqual([]);
    expect(details.open).toBe(false);
    expect(queryResult.value?.query.numericalConstraints).toEqual(
      numericalConstraints,
    );
    expect(queryResult.value?.query.sortBy).toEqual([
      { fieldId: "id", order: "<" },
    ]);
    header.click();
    await expect.element(description).toBeVisible();
    expect(details.textContent?.match(/score/g)).toHaveLength(1);
    expect(details.querySelector('[title^="Sort by"]')).toBeNull();
    await checkbox.click();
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

test("an annotation enum column remains recoverable when no filter options are available", async () => {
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
    const description = page.getByText("The shape of the annotation", {
      exact: true,
    });
    await expect.element(description).not.toBeVisible();
    await page
      .getByRole("checkbox", { name: "Show geometry type column" })
      .click();
    expect(visible).toBe(true);
    expect(details.open).toBe(false);
    details.querySelector("summary")!.click();
    await expect.element(description).toBeVisible();
  } finally {
    element.remove();
  }
});
