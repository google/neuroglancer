/**
 * @license
 * Copyright 2021 Google Inc.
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

import { describe, test, expect } from "vitest";
import {
  executeSegmentQuery,
  mergeSegmentPropertyMaps,
  parseSegmentQuery,
  PreprocessedSegmentPropertyMap,
  SegmentPropertyMap,
} from "#src/segmentation_display_state/property_map.js";
import { DataType } from "#src/util/data_type.js";

describe("PreprocessedSegmentPropertyMap", () => {
  test("handles lookups correctly", () => {
    const map = new PreprocessedSegmentPropertyMap({
      inlineProperties: {
        ids: BigUint64Array.of(5n, 15n, 0x500000014n),
        properties: [],
      },
    });
    expect(map.getSegmentInlineIndex(5n)).toEqual(0);
    expect(map.getSegmentInlineIndex(15n)).toEqual(1);
    expect(map.getSegmentInlineIndex(0x500000014n)).toEqual(2);
    expect(map.getSegmentInlineIndex(0x50000001en)).toEqual(-1);
    expect(map.getSegmentInlineIndex(0n)).toEqual(-1);
  });
});

describe("mergeSegmentPropertyMaps", () => {
  test("works correctly for 2 maps", () => {
    const a = new SegmentPropertyMap({
      inlineProperties: {
        ids: BigUint64Array.of(5n, 6n, 8n),
        properties: [{ type: "string", id: "prop1", values: ["x", "y", "z"] }],
      },
    });
    const b = new SegmentPropertyMap({
      inlineProperties: {
        ids: BigUint64Array.of(5n, 7n),
        properties: [{ type: "string", id: "prop2", values: ["a", "b"] }],
      },
    });
    expect(mergeSegmentPropertyMaps([])).toBe(undefined);
    expect(mergeSegmentPropertyMaps([a])).toBe(a);
    expect(mergeSegmentPropertyMaps([b])).toBe(b);
    const c = mergeSegmentPropertyMaps([a, b]);
    expect(c?.inlineProperties).toEqual({
      ids: BigUint64Array.of(5n, 6n, 7n, 8n),
      properties: [
        { type: "string", id: "prop1", values: ["x", "y", "", "z"] },
        { type: "string", id: "prop2", values: ["a", "", "b", ""] },
      ],
    });
  });

  test("preserves numerical property type and zero-fills missing values", () => {
    const a = new SegmentPropertyMap({
      inlineProperties: {
        ids: BigUint64Array.of(5n, 8n),
        properties: [
          {
            type: "number",
            id: "score",
            description: undefined,
            dataType: DataType.INT32,
            values: Int32Array.of(10, 20),
            bounds: [10, 20],
          },
        ],
      },
    });
    const b = new SegmentPropertyMap({
      inlineProperties: {
        ids: BigUint64Array.of(6n, 7n),
        properties: [],
      },
    });

    const merged = mergeSegmentPropertyMaps([a, b]);

    expect(merged?.inlineProperties).toEqual({
      ids: BigUint64Array.of(5n, 6n, 7n, 8n),
      properties: [
        {
          type: "number",
          id: "score",
          description: undefined,
          dataType: DataType.INT32,
          values: Int32Array.of(10, 0, 0, 20),
          bounds: [0, 20],
        },
      ],
    });

    const preprocessed = new PreprocessedSegmentPropertyMap(merged!);
    const result = executeSegmentQuery(
      preprocessed,
      parseSegmentQuery(preprocessed, "score=0"),
    );
    expect(result.indices).toEqual(Uint8Array.of(1, 2));
  });

  test("NaN-fills missing FLOAT32 property values", () => {
    const a = new SegmentPropertyMap({
      inlineProperties: {
        ids: BigUint64Array.of(5n, 8n),
        properties: [
          {
            type: "number",
            id: "score",
            description: undefined,
            dataType: DataType.FLOAT32,
            values: Float32Array.of(10, 20),
            bounds: [10, 20],
          },
        ],
      },
    });
    const b = new SegmentPropertyMap({
      inlineProperties: {
        ids: BigUint64Array.of(6n, 7n),
        properties: [],
      },
    });

    const merged = mergeSegmentPropertyMaps([a, b]);

    expect(merged?.inlineProperties).toEqual({
      ids: BigUint64Array.of(5n, 6n, 7n, 8n),
      properties: [
        {
          type: "number",
          id: "score",
          description: undefined,
          dataType: DataType.FLOAT32,
          values: Float32Array.of(10, NaN, NaN, 20),
          bounds: [10, 20],
        },
      ],
    });
  });

  test("coalesces duplicate properties with equal overlapping values", () => {
    const a = new SegmentPropertyMap({
      inlineProperties: {
        ids: BigUint64Array.of(1n, 2n),
        properties: [
          {
            type: "number",
            id: "volume",
            description: undefined,
            dataType: DataType.FLOAT32,
            values: Float32Array.of(10, 20),
            bounds: [10, 20],
          },
        ],
      },
    });
    const b = new SegmentPropertyMap({
      inlineProperties: {
        ids: BigUint64Array.of(2n, 3n),
        properties: [
          {
            type: "number",
            id: "volume",
            description: undefined,
            dataType: DataType.FLOAT32,
            values: Float32Array.of(20, 30),
            bounds: [20, 30],
          },
        ],
      },
    });

    expect(mergeSegmentPropertyMaps([a, b])?.inlineProperties).toEqual({
      ids: BigUint64Array.of(1n, 2n, 3n),
      properties: [
        {
          type: "number",
          id: "volume",
          description: undefined,
          dataType: DataType.FLOAT32,
          values: Float32Array.of(10, 20, 30),
          bounds: [10, 30],
        },
      ],
    });
  });

  test("renames every conflicting duplicate property deterministically", () => {
    const a = new SegmentPropertyMap({
      inlineProperties: {
        ids: BigUint64Array.of(1n, 2n),
        properties: [
          { type: "string", id: "volume", values: ["a", "same"] },
          { type: "string", id: "volume1", values: ["reserved", ""] },
        ],
      },
    });
    const b = new SegmentPropertyMap({
      inlineProperties: {
        ids: BigUint64Array.of(2n, 3n),
        properties: [
          { type: "string", id: "volume", values: ["different", "b"] },
        ],
      },
    });
    const c = new SegmentPropertyMap({
      inlineProperties: {
        ids: BigUint64Array.of(3n, 4n),
        properties: [{ type: "string", id: "volume", values: ["b", "c"] }],
      },
    });

    expect(mergeSegmentPropertyMaps([a, b, c])?.inlineProperties).toEqual({
      ids: BigUint64Array.of(1n, 2n, 3n, 4n),
      properties: [
        {
          type: "string",
          id: "volume",
          values: ["a", "same", "", ""],
        },
        {
          type: "string",
          id: "volume1",
          values: ["reserved", "", "", ""],
        },
        {
          type: "string",
          id: "volume2",
          values: ["", "different", "b", ""],
        },
        {
          type: "string",
          id: "volume3",
          values: ["", "", "b", "c"],
        },
      ],
    });
  });

  test("does not coalesce duplicate numerical properties of different types", () => {
    const a = new SegmentPropertyMap({
      inlineProperties: {
        ids: BigUint64Array.of(1n),
        properties: [
          {
            type: "number",
            id: "score",
            description: undefined,
            dataType: DataType.UINT8,
            values: Uint8Array.of(1),
            bounds: [1, 1],
          },
        ],
      },
    });
    const b = new SegmentPropertyMap({
      inlineProperties: {
        ids: BigUint64Array.of(2n),
        properties: [
          {
            type: "number",
            id: "score",
            description: undefined,
            dataType: DataType.UINT32,
            values: Uint32Array.of(2),
            bounds: [2, 2],
          },
        ],
      },
    });

    expect(
      mergeSegmentPropertyMaps([a, b])?.inlineProperties?.properties.map(
        (property) => ({
          id: property.id,
          type: property.type,
          dataType: property.type === "number" ? property.dataType : undefined,
        }),
      ),
    ).toEqual([
      { id: "score", type: "number", dataType: DataType.UINT8 },
      { id: "score1", type: "number", dataType: DataType.UINT32 },
    ]);
  });
});

describe("parseSegmentQuery", () => {
  const map = new PreprocessedSegmentPropertyMap({
    inlineProperties: {
      ids: BigUint64Array.of(),
      properties: [
        { type: "label", id: "label", values: [] },
        {
          type: "number",
          dataType: DataType.INT32,
          description: undefined,
          id: "prop1",
          values: Int32Array.of(),
          bounds: [-10, 100],
        },
        {
          id: "tags",
          type: "tags",
          tags: ["abc", "def"],
          tagDescriptions: ["foo", "bar"],
          values: [],
        },
      ],
    },
  });

  test("handles empty query", () => {
    expect(parseSegmentQuery(undefined, "")).toMatchInlineSnapshot(`
      {
        "excludeTags": [],
        "includeColumns": [],
        "includeTags": [],
        "numericalConstraints": [],
        "prefix": undefined,
        "regexp": undefined,
        "sortBy": [
          {
            "fieldId": "id",
            "order": "<",
          },
        ],
      }
    `);
  });

  test("handles single number", () => {
    expect(parseSegmentQuery(undefined, "123")).toMatchInlineSnapshot(`
      {
        "ids": [
          123n,
        ],
      }
    `);
  });

  test("handles multiple numbers", () => {
    expect(parseSegmentQuery(undefined, "123 456")).toMatchInlineSnapshot(`
      {
        "ids": [
          123n,
          456n,
        ],
      }
    `);
  });

  test("handles regular expression", () => {
    expect(parseSegmentQuery(map, "/xyz")).toMatchInlineSnapshot(`
      {
        "excludeTags": [],
        "includeColumns": [],
        "includeTags": [],
        "numericalConstraints": [],
        "prefix": undefined,
        "regexp": /xyz/,
        "sortBy": [
          {
            "fieldId": "label",
            "order": "<",
          },
        ],
      }
    `);
  });

  test("handles prefix", () => {
    expect(parseSegmentQuery(map, "xyz")).toMatchInlineSnapshot(`
      {
        "excludeTags": [],
        "includeColumns": [],
        "includeTags": [],
        "numericalConstraints": [],
        "prefix": "xyz",
        "regexp": undefined,
        "sortBy": [
          {
            "fieldId": "label",
            "order": "<",
          },
        ],
      }
    `);
  });

  test("handles prefix", () => {
    expect(parseSegmentQuery(map, "xyz")).toMatchInlineSnapshot(`
      {
        "excludeTags": [],
        "includeColumns": [],
        "includeTags": [],
        "numericalConstraints": [],
        "prefix": "xyz",
        "regexp": undefined,
        "sortBy": [
          {
            "fieldId": "label",
            "order": "<",
          },
        ],
      }
    `);
  });

  test("handles numeric > comparison", () => {
    expect(parseSegmentQuery(map, "prop1>5")).toMatchInlineSnapshot(`
      {
        "excludeTags": [],
        "includeColumns": [],
        "includeTags": [],
        "numericalConstraints": [
          {
            "bounds": [
              6,
              100,
            ],
            "fieldId": "prop1",
          },
        ],
        "prefix": undefined,
        "regexp": undefined,
        "sortBy": [
          {
            "fieldId": "label",
            "order": "<",
          },
        ],
      }
    `);
  });

  test("handles numeric >= comparison", () => {
    expect(parseSegmentQuery(map, "prop1>=5")).toMatchInlineSnapshot(`
      {
        "excludeTags": [],
        "includeColumns": [],
        "includeTags": [],
        "numericalConstraints": [
          {
            "bounds": [
              5,
              100,
            ],
            "fieldId": "prop1",
          },
        ],
        "prefix": undefined,
        "regexp": undefined,
        "sortBy": [
          {
            "fieldId": "label",
            "order": "<",
          },
        ],
      }
    `);
  });

  test("handles numeric = comparison", () => {
    expect(parseSegmentQuery(map, "prop1=5")).toMatchInlineSnapshot(`
      {
        "excludeTags": [],
        "includeColumns": [],
        "includeTags": [],
        "numericalConstraints": [
          {
            "bounds": [
              5,
              5,
            ],
            "fieldId": "prop1",
          },
        ],
        "prefix": undefined,
        "regexp": undefined,
        "sortBy": [
          {
            "fieldId": "label",
            "order": "<",
          },
        ],
      }
    `);
  });

  test("handles numeric >= comparison", () => {
    expect(parseSegmentQuery(map, "prop1>=5")).toMatchInlineSnapshot(`
      {
        "excludeTags": [],
        "includeColumns": [],
        "includeTags": [],
        "numericalConstraints": [
          {
            "bounds": [
              5,
              100,
            ],
            "fieldId": "prop1",
          },
        ],
        "prefix": undefined,
        "regexp": undefined,
        "sortBy": [
          {
            "fieldId": "label",
            "order": "<",
          },
        ],
      }
    `);
  });

  test("handles numeric > comparison", () => {
    expect(parseSegmentQuery(map, "prop1>5")).toMatchInlineSnapshot(`
      {
        "excludeTags": [],
        "includeColumns": [],
        "includeTags": [],
        "numericalConstraints": [
          {
            "bounds": [
              6,
              100,
            ],
            "fieldId": "prop1",
          },
        ],
        "prefix": undefined,
        "regexp": undefined,
        "sortBy": [
          {
            "fieldId": "label",
            "order": "<",
          },
        ],
      }
    `);
  });

  test("handles numeric > comparison negative", () => {
    expect(parseSegmentQuery(map, "prop1>-5")).toMatchInlineSnapshot(`
      {
        "excludeTags": [],
        "includeColumns": [],
        "includeTags": [],
        "numericalConstraints": [
          {
            "bounds": [
              -4,
              100,
            ],
            "fieldId": "prop1",
          },
        ],
        "prefix": undefined,
        "regexp": undefined,
        "sortBy": [
          {
            "fieldId": "label",
            "order": "<",
          },
        ],
      }
    `);
  });

  test("handles sort field", () => {
    expect(parseSegmentQuery(map, ">prop1")).toMatchInlineSnapshot(`
      {
        "excludeTags": [],
        "includeColumns": [],
        "includeTags": [],
        "numericalConstraints": [],
        "prefix": undefined,
        "regexp": undefined,
        "sortBy": [
          {
            "fieldId": "prop1",
            "order": ">",
          },
        ],
      }
    `);
  });

  test("handles column inclusions", () => {
    expect(parseSegmentQuery(map, "|prop1")).toMatchInlineSnapshot(`
      {
        "excludeTags": [],
        "includeColumns": [
          "prop1",
        ],
        "includeTags": [],
        "numericalConstraints": [],
        "prefix": undefined,
        "regexp": undefined,
        "sortBy": [
          {
            "fieldId": "label",
            "order": "<",
          },
        ],
      }
    `);
  });

  test("handles tags", () => {
    expect(parseSegmentQuery(map, "#abc -#def")).toMatchInlineSnapshot(`
      {
        "excludeTags": [
          "def",
        ],
        "includeColumns": [],
        "includeTags": [
          "abc",
        ],
        "numericalConstraints": [],
        "prefix": undefined,
        "regexp": undefined,
        "sortBy": [
          {
            "fieldId": "label",
            "order": "<",
          },
        ],
      }
    `);
  });
});

describe("executeSegmentQuery", () => {
  test("handles regular expression without matches when there are no tags", () => {
    const map = new PreprocessedSegmentPropertyMap({
      inlineProperties: {
        ids: BigUint64Array.of(1n, 2n),
        properties: [{ type: "label", id: "label", values: ["EB", "FB"] }],
      },
    });
    const execute = (query: string) =>
      executeSegmentQuery(map, parseSegmentQuery(map, query));
    expect(execute("/EB")).toMatchObject({ count: 1, total: 2 });
    expect(execute("/eb")).toMatchObject({ count: 0, total: 2 });
  });

  test("falls back to tags when regular expression matches no labels", () => {
    const map = new PreprocessedSegmentPropertyMap({
      inlineProperties: {
        ids: BigUint64Array.of(1n, 2n),
        properties: [
          { type: "label", id: "label", values: ["EB", "FB"] },
          {
            type: "tags",
            id: "tags",
            tags: ["abc", "def"],
            tagDescriptions: ["foo", "bar"],
            values: ["\u0000", "\u0001"],
          },
        ],
      },
    });
    const result = executeSegmentQuery(map, parseSegmentQuery(map, "/foo"));
    expect(result.count).toBe(2);
    expect(result.tags?.map(({ tag }) => tag)).toEqual(["abc"]);
  });
});
