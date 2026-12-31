/**
 * @license
 * Copyright 2024 Google Inc.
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
import type {
  AnnotationQueryItem,
  AnnotationQuerySchema,
} from "#src/annotation/annotation_query.js";
import {
  buildAnnotationQueryItems,
  buildAnnotationQuerySchema,
  executeAnnotationQuery,
  makeAnnotationNumericalDataSource,
  parseAnnotationQuery,
  unparseAnnotationQuery,
} from "#src/annotation/annotation_query.js";
import { AnnotationType } from "#src/annotation/index.js";
import { DataType } from "#src/util/data_type.js";

// ---------------------------------------------------------------------------
// Test fixtures
// ---------------------------------------------------------------------------

const FLOAT_SPEC = {
  type: "float32" as const,
  identifier: "score",
  description: "Score value",
  default: 0,
  min: 0,
  max: 1,
};
const INT_SPEC = {
  type: "int32" as const,
  identifier: "count",
  description: undefined,
  default: 0,
};
const ENUM_SPEC = {
  type: "uint8" as const,
  identifier: "status",
  description: "Status code",
  default: 0,
  enumValues: [0, 1, 2],
  enumLabels: ["pending", "active", "done"],
};
const BOOL_SPEC = {
  type: "bool" as const,
  identifier: "verified",
  description: undefined,
  default: 0,
};

const ALL_SPECS = [FLOAT_SPEC, INT_SPEC, ENUM_SPEC, BOOL_SPEC];

function makeSchema(): AnnotationQuerySchema {
  return buildAnnotationQuerySchema(ALL_SPECS as any);
}

// Build items directly (without a real AnnotationLayerState)
function makeItems(
  rows: Array<{
    description?: string;
    score?: number;
    count?: number;
    status?: number;
    verified?: boolean;
  }>,
): AnnotationQueryItem[] {
  return rows.map((r) => {
    const values = new Map<string, number | boolean>();
    if (r.score !== undefined) values.set("score", r.score);
    if (r.count !== undefined) values.set("count", r.count);
    if (r.status !== undefined) values.set("status", r.status);
    if (r.verified !== undefined) values.set("verified", r.verified);
    return { description: r.description ?? "", values };
  });
}

// ---------------------------------------------------------------------------
// buildAnnotationQuerySchema
// ---------------------------------------------------------------------------

describe("buildAnnotationQuerySchema", () => {
  it("partitions specs correctly", () => {
    const schema = makeSchema();
    expect(schema.numericProps.map((p) => p.identifier)).toEqual([
      "score",
      "count",
    ]);
    expect(schema.enumProps.map((p) => p.identifier)).toEqual(["status"]);
    expect(schema.boolProps.map((p) => p.identifier)).toEqual(["verified"]);
  });

  it("sets bounds from spec min/max", () => {
    const schema = makeSchema();
    const scoreProp = schema.numericProps.find(
      (p) => p.identifier === "score",
    )!;
    expect(scoreProp.bounds).toEqual([0, 1]);
    expect(scoreProp.dataType).toBe(DataType.FLOAT32);
  });

  it("sets enum labels", () => {
    const schema = makeSchema();
    const statusProp = schema.enumProps[0];
    expect(statusProp.dataType).toBe(DataType.UINT8);
    expect(statusProp.enumLabels).toEqual(["pending", "active", "done"]);
    expect(statusProp.enumValues).toEqual([0, 1, 2]);
  });

  it("marks coordinate dimensions as non-toggleable columns", () => {
    const schema = buildAnnotationQuerySchema(ALL_SPECS as any, [
      { id: "x", description: "x coordinate" },
    ]);
    expect(
      schema.numericProps.find((property) => property.identifier === "x")
        ?.columnToggleable,
    ).toBe(false);
    expect(
      schema.numericProps.find((property) => property.identifier === "score")
        ?.columnToggleable,
    ).toBeUndefined();
  });

  it("skips rgb/rgba specs", () => {
    const schema = buildAnnotationQuerySchema([
      {
        type: "rgb",
        identifier: "color",
        description: undefined,
        default: 0,
      } as any,
      FLOAT_SPEC as any,
    ]);
    expect(schema.numericProps.map((p) => p.identifier)).toEqual(["score"]);
  });
});

// ---------------------------------------------------------------------------
// buildAnnotationQueryItems
// ---------------------------------------------------------------------------

describe("buildAnnotationQueryItems", () => {
  it("extracts property values by identifier", () => {
    const items = buildAnnotationQueryItems([
      {
        annotation: {
          description: "hello",
          properties: [0.5, 3, 1, 1],
        },
        propSpecs: ALL_SPECS as any,
      },
    ]);
    expect(items[0].description).toBe("hello");
    expect(items[0].values.get("score")).toBeCloseTo(0.5);
    expect(items[0].values.get("count")).toBe(3);
    expect(items[0].values.get("status")).toBe(1);
    expect(items[0].values.get("verified")).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// parseAnnotationQuery
// ---------------------------------------------------------------------------

describe("parseAnnotationQuery", () => {
  const schema = makeSchema();

  it("returns empty query for empty string", () => {
    const result = parseAnnotationQuery(schema, "");
    expect("errors" in result).toBe(false);
    const q = result as any;
    expect(q.prefix).toBeUndefined();
    expect(q.regexp).toBeUndefined();
    expect(q.sortBy).toEqual([{ fieldId: "index", order: "<" }]);
  });

  it("parses description prefix", () => {
    const q = parseAnnotationQuery(schema, "hello world") as any;
    expect(q.prefix).toBe("hello world");
  });

  it("parses regexp", () => {
    const q = parseAnnotationQuery(schema, "/foo.*/") as any;
    expect(q.regexp?.source).toBe("foo.*");
  });

  it("parses sort ascending", () => {
    const q = parseAnnotationQuery(schema, "<score") as any;
    expect(q.sortBy).toContainEqual({ fieldId: "score", order: "<" });
  });

  it("parses sort descending", () => {
    const q = parseAnnotationQuery(schema, ">count") as any;
    expect(q.sortBy[0]).toEqual({ fieldId: "count", order: ">" });
  });

  it("parses sort by description", () => {
    const q = parseAnnotationQuery(schema, "<description") as any;
    expect(q.sortBy[0]).toEqual({ fieldId: "description", order: "<" });
  });

  it("parses column include", () => {
    const q = parseAnnotationQuery(schema, "|score") as any;
    expect(q.includeColumns).toContain("score");
  });

  it("round-trips signed column overrides independently of sorting", () => {
    const coordinates = ["global:x", "local:x"];
    const coordinateSchema = buildAnnotationQuerySchema(
      [FLOAT_SPEC],
      [{ id: "x" }],
    );
    const q = parseAnnotationQuery(
      coordinateSchema,
      "<score |score -type -x |local:x",
      coordinates,
    );
    expect(q).toMatchObject({
      sortBy: [{ fieldId: "score", order: "<" }],
      includeColumns: ["score", "local:x"],
      excludeColumns: ["type", "global:x"],
    });
    if ("errors" in q) throw new Error("Expected a valid annotation query");
    expect(
      parseAnnotationQuery(
        coordinateSchema,
        unparseAnnotationQuery(q),
        coordinates,
      ),
    ).toEqual(q);
    expect(parseAnnotationQuery(coordinateSchema, "-missing")).toEqual({
      errors: [{ begin: 1, end: 8, message: "Unknown column field: missing" }],
    });
  });

  it("parses numeric less-than constraint", () => {
    const q = parseAnnotationQuery(schema, "score<0.8") as any;
    expect(q.numericalConstraints[0].fieldId).toBe("score");
    expect(q.numericalConstraints[0].bounds[1] as number).toBeLessThan(0.8);
  });

  it("parses numeric equal constraint", () => {
    const q = parseAnnotationQuery(schema, "count=5") as any;
    expect(q.numericalConstraints[0].bounds).toEqual([5, 5]);
  });

  it("keeps one-sided filters unbounded and serializes endpoints at display bounds", () => {
    const q = parseAnnotationQuery(schema, "score>=0");
    if ("errors" in q) throw new Error("Expected a valid annotation query");
    expect(q.numericalConstraints).toEqual([
      { fieldId: "score", bounds: [0, Infinity] },
    ]);
    expect(unparseAnnotationQuery(q, new Map([["score", [0, 2]]]))).toBe(
      "score>=0",
    );
    expect(
      Array.from(
        executeAnnotationQuery(makeItems([{ score: -1 }, { score: 3 }]), q)
          .indices!,
      ),
    ).toEqual([1]);
  });

  it.each(["score>=10", "score>=10 score<=0"])(
    "returns zero matches for %s",
    (text) => {
      const q = parseAnnotationQuery(schema, text);
      if ("errors" in q) throw new Error("Expected a valid annotation query");
      expect(executeAnnotationQuery(makeItems([{ score: 1 }]), q).count).toBe(
        0,
      );
    },
  );

  it("parses numeric range: two constraints on same field", () => {
    const q = parseAnnotationQuery(schema, "score>=0.2 score<=0.9") as any;
    expect(q.numericalConstraints[0].fieldId).toBe("score");
    expect(q.numericalConstraints[0].bounds[0]).toBeCloseTo(0.2);
    expect(q.numericalConstraints[0].bounds[1]).toBeCloseTo(0.9);
  });

  it.each(["status=active", "status=1"])("parses enum include %s", (text) => {
    const q = parseAnnotationQuery(schema, text) as any;
    expect(q.enumConstraints[0].fieldId).toBe("status");
    expect(q.enumConstraints[0].include).toEqual([1]);
  });

  it.each(["", "-"])("parses grouped enum values with prefix %s", (prefix) => {
    const query = parseAnnotationQuery(
      schema,
      `${prefix}status=pending|active`,
    ) as any;
    expect(
      query.enumConstraints[0][prefix === "" ? "include" : "exclude"],
    ).toEqual([0, 1]);
  });

  it.each(["status=active|", "status=|active"])(
    "rejects an empty enum alternative in %s",
    (text) => {
      expect(parseAnnotationQuery(schema, text)).toHaveProperty("errors");
    },
  );

  it.each(["-status=DONE", "-status=2"])("parses enum exclude %s", (text) => {
    const q = parseAnnotationQuery(schema, text) as any;
    expect(q.enumConstraints[0].exclude).toEqual([2]);
  });

  it("parses bool require-true", () => {
    const q = parseAnnotationQuery(schema, "verified=true") as any;
    expect(q.boolConstraints[0]).toEqual({ fieldId: "verified", value: true });
  });

  it("rejects an enum filter with no option", () => {
    const result = parseAnnotationQuery(schema, "status=");
    expect("errors" in result).toBe(true);
  });

  it("parses bool require-false", () => {
    const q = parseAnnotationQuery(schema, "verified=false") as any;
    expect(q.boolConstraints[0]).toEqual({ fieldId: "verified", value: false });
  });

  it.each([
    "verified=1",
    "verified=yes",
    "verified=true|false",
    "-verified=true",
  ])("rejects invalid boolean assignment %s", (text) => {
    expect(parseAnnotationQuery(schema, text)).toHaveProperty("errors");
  });

  it("returns error for unknown field in sort", () => {
    const result = parseAnnotationQuery(schema, "<nonexistent");
    expect("errors" in result).toBe(true);
  });

  it("returns error for unknown numeric field", () => {
    const result = parseAnnotationQuery(schema, "nonexistent>=5");
    expect("errors" in result).toBe(true);
  });

  it("returns error for unknown enum property", () => {
    const result = parseAnnotationQuery(schema, "nonexistent=val");
    expect("errors" in result).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// executeAnnotationQuery
// ---------------------------------------------------------------------------

describe("executeAnnotationQuery", () => {
  const schema = makeSchema();
  const items = makeItems([
    { description: "apple", score: 0.9, count: 1, status: 0, verified: true },
    { description: "banana", score: 0.5, count: 2, status: 1, verified: false },
    { description: "cherry", score: 0.3, count: 3, status: 2, verified: true },
    {
      description: "apricot",
      score: 0.7,
      count: 4,
      status: 0,
      verified: false,
    },
  ]);

  it("returns all indices when query has no constraints", () => {
    const q = parseAnnotationQuery(schema, "") as any;
    const result = executeAnnotationQuery(items, q);
    expect(result.count).toBe(4);
    expect(result.total).toBe(4);
  });

  it("filters by description prefix", () => {
    const q = parseAnnotationQuery(schema, "ap") as any;
    const result = executeAnnotationQuery(items, q);
    // apple and apricot
    expect(result.count).toBe(2);
    expect(Array.from(result.indices!)).toEqual(expect.arrayContaining([0, 3]));
  });

  it("filters by description regexp", () => {
    const q = parseAnnotationQuery(schema, "/^a/") as any;
    const result = executeAnnotationQuery(items, q);
    expect(result.count).toBe(2);
  });

  it("filters by numeric constraint", () => {
    const q = parseAnnotationQuery(schema, "score>=0.6") as any;
    const result = executeAnnotationQuery(items, q);
    // apple(0.9), banana(0.5 — NO), apricot(0.7) → 2 items
    expect(result.count).toBe(2);
  });

  it.each([9, 17, 32])(
    "matches small lists with %i numeric filters",
    (count) => {
      const fields = Array.from({ length: count }, (_, i) => `field${i}`);
      const schema = buildAnnotationQuerySchema(
        fields.map((identifier) => ({ ...INT_SPEC, identifier })),
      );
      const query = parseAnnotationQuery(
        schema,
        fields.map((id) => `${id}=1`).join(" "),
      );
      if ("errors" in query) throw new Error("Expected a valid query");
      const matchingValues = new Map(fields.map((id) => [id, 1]));
      const nonmatchingValues = new Map(matchingValues);
      nonmatchingValues.set(fields[count - 1], 0);
      const { indices } = executeAnnotationQuery(
        [
          { description: "", values: matchingValues },
          { description: "", values: nonmatchingValues },
        ],
        query,
      );
      expect(Array.from(indices!)).toEqual([0]);
    },
  );

  it("reports an error for numeric filters on more than 32 fields", () => {
    const fields = Array.from({ length: 33 }, (_, i) => `field${i}`);
    const schema = buildAnnotationQuerySchema(
      fields.map((identifier) => ({ ...INT_SPEC, identifier })),
    );
    const text = fields.map((id) => `${id}=1`).join(" ");
    expect(parseAnnotationQuery(schema, text)).toEqual({
      errors: [
        {
          begin: 0,
          end: text.length,
          message:
            "Annotation queries support numeric filters on at most 32 fields",
        },
      ],
    });
  });

  it("filters by enum include", () => {
    const q = parseAnnotationQuery(schema, "status=pending") as any;
    const result = executeAnnotationQuery(items, q);
    // apple(status=0=pending) and apricot(status=0=pending) → 2
    expect(result.count).toBe(2);
  });

  it("filters by enum exclude", () => {
    const q = parseAnnotationQuery(schema, "-status=pending") as any;
    const result = executeAnnotationQuery(items, q);
    // banana(1) and cherry(2) → 2
    expect(result.count).toBe(2);
  });

  it("matches multiple included values of one enum with OR", () => {
    const query = parseAnnotationQuery(
      schema,
      "status=pending status=active",
    ) as any;
    const result = executeAnnotationQuery(items, query);
    expect(Array.from(result.indices!)).toEqual([0, 1, 3]);
  });

  it("combines enum OR selections with other filters", () => {
    const query = parseAnnotationQuery(
      schema,
      "status=pending status=active verified=true score>=0.6",
    ) as any;
    const result = executeAnnotationQuery(items, query);
    expect(Array.from(result.indices!)).toEqual([0]);
  });

  it("filters by bool true", () => {
    const q = parseAnnotationQuery(schema, "verified=true") as any;
    const result = executeAnnotationQuery(items, q);
    // apple and cherry → 2
    expect(result.count).toBe(2);
  });

  it("filters by bool false", () => {
    const q = parseAnnotationQuery(schema, "verified=false") as any;
    const result = executeAnnotationQuery(items, q);
    // banana and apricot → 2
    expect(result.count).toBe(2);
  });

  it("sorts by property ascending", () => {
    const q = parseAnnotationQuery(schema, "<count") as any;
    const result = executeAnnotationQuery(items, q);
    const counts = Array.from(result.indices!).map(
      (i) => items[i].values.get("count") as number,
    );
    expect(counts).toEqual([1, 2, 3, 4]);
  });

  it("sorts by property descending", () => {
    const q = parseAnnotationQuery(schema, ">score") as any;
    const result = executeAnnotationQuery(items, q);
    const scores = Array.from(result.indices!).map(
      (i) => items[i].values.get("score") as number,
    );
    // descending: 0.9, 0.7, 0.5, 0.3
    expect(scores[0]).toBeGreaterThan(scores[1]);
    expect(scores[1]).toBeGreaterThan(scores[2]);
  });

  it("sorts by description", () => {
    const q = parseAnnotationQuery(schema, "<description") as any;
    const result = executeAnnotationQuery(items, q);
    const descs = Array.from(result.indices!).map((i) => items[i].description);
    expect(descs).toEqual(["apple", "apricot", "banana", "cherry"]);
  });

  it("combines prefix and numeric constraint", () => {
    const q = parseAnnotationQuery(schema, "a score>=0.8") as any;
    const result = executeAnnotationQuery(items, q);
    // prefix "a": apple(0.9), apricot(0.7); score>=0.8: only apple
    expect(result.count).toBe(1);
    expect(result.indices![0]).toBe(0);
  });

  it("populates intermediateIndices for marginal CDFs", () => {
    const q = parseAnnotationQuery(schema, "score>=0.6") as any;
    const result = executeAnnotationQuery(items, q);
    // intermediateIndices = all indices (no desc/bool/enum filter), mask says which pass score>=0.6
    expect(result.intermediateIndices).toBeDefined();
    expect(result.intermediateIndicesMask).toBeDefined();
    expect((result.intermediateIndices as any).length).toBe(4);
  });

  it("missing property values sort to end", () => {
    const sparseItems = makeItems([
      { description: "a", score: 0.5 },
      { description: "b" }, // no score
      { description: "c", score: 0.3 },
    ]);
    const q = parseAnnotationQuery(schema, "<score") as any;
    const result = executeAnnotationQuery(sparseItems, q);
    const scores = Array.from(result.indices!).map(
      (i) => sparseItems[i].values.get("score") as number | undefined,
    );
    // b (missing) should be last
    expect(scores[scores.length - 1]).toBeUndefined();
  });

  it("computes enumStats", () => {
    const q = parseAnnotationQuery(schema, "status=pending") as any;
    const result = executeAnnotationQuery(items, q);
    expect(result.enumStats.get("status")?.get(0)).toBe(2); // 2 pending items
  });

  it("computes boolStats", () => {
    const q = parseAnnotationQuery(schema, "verified=true") as any;
    const result = executeAnnotationQuery(items, q);
    expect(result.boolStats.get("verified")?.trueCount).toBe(2);
    expect(result.boolStats.get("verified")?.falseCount).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// unparseAnnotationQuery
// ---------------------------------------------------------------------------

describe("unparseAnnotationQuery", () => {
  const schema = makeSchema();

  it("round-trips sort order", () => {
    const q = parseAnnotationQuery(schema, ">score") as any;
    const reparsed = parseAnnotationQuery(
      schema,
      unparseAnnotationQuery(q),
    ) as any;
    expect(reparsed.sortBy[0]).toEqual({ fieldId: "score", order: ">" });
  });

  it("round-trips enum constraint", () => {
    const q = parseAnnotationQuery(schema, "status=active") as any;
    const reparsed = parseAnnotationQuery(
      schema,
      unparseAnnotationQuery(q),
    ) as any;
    expect(reparsed.enumConstraints[0].include).toEqual([1]);
  });

  it("compacts repeated enum clauses and round-trips grouped OR selections", () => {
    const query = parseAnnotationQuery(
      schema,
      "status=pending status=active -status=done",
    ) as any;
    const text = unparseAnnotationQuery(
      query,
      undefined,
      undefined,
      new Map([
        [
          "status",
          new Map([
            [0, "pending"],
            [1, "active"],
            [2, "done"],
          ]),
        ],
      ]),
    );
    expect(text).toBe("status=pending|active -status=done");
    const reparsed = parseAnnotationQuery(schema, text) as any;
    expect(reparsed.enumConstraints).toEqual(query.enumConstraints);
    const items = makeItems([
      { status: 0 },
      { status: 1 },
      { status: 2 },
      { status: 0 },
    ]);
    expect(
      Array.from(executeAnnotationQuery(items, reparsed).indices!),
    ).toEqual([0, 1, 3]);
  });

  it("serializes enum constraints with schema labels", () => {
    const q = parseAnnotationQuery(schema, "status=active") as any;
    expect(
      unparseAnnotationQuery(
        q,
        undefined,
        undefined,
        new Map([["status", new Map<number, string>([[1, "active"]])]]),
      ),
    ).toBe("status=active");
  });

  it("round-trips bool constraint", () => {
    const q = parseAnnotationQuery(schema, "verified=false") as any;
    const reparsed = parseAnnotationQuery(
      schema,
      unparseAnnotationQuery(q),
    ) as any;
    expect(reparsed.boolConstraints[0].value).toBe(false);
  });

  it("serializes mixed clauses in canonical syntax", () => {
    const q = parseAnnotationQuery(
      schema,
      "<score |count score>=0.5 status=active verified=false /foo/",
    ) as any;
    expect(unparseAnnotationQuery(q, new Map([["score", [0, 1]]]))).toBe(
      "<score |count score>=0.5 status=1 verified=false /foo/",
    );
  });

  it("uses a property's display unit for generated constraints", () => {
    const unitSchema = {
      numericProps: [
        {
          identifier: "length",
          dataType: DataType.FLOAT32,
          bounds: [0, 30e-9] as [number, number],
          baseUnit: "m",
        },
      ],
      enumProps: [],
      boolProps: [],
    };
    const q = parseAnnotationQuery(unitSchema, "length>=5nm") as any;
    expect(q.numericalConstraints[0].bounds[0]).toBeCloseTo(5e-9);
    expect(
      unparseAnnotationQuery(
        q,
        new Map([["length", [0, 30e-9]]]),
        new Map([["length", "m"]]),
      ),
    ).toBe("length>=5.00nm");

    const precise = parseAnnotationQuery(
      unitSchema,
      "length>=26.1234nm",
    ) as any;
    expect(
      unparseAnnotationQuery(
        precise,
        new Map([["length", [0, 30e-9]]]),
        new Map([["length", "m"]]),
      ),
    ).toBe("length>=26.1234nm");
  });
});

// ---------------------------------------------------------------------------
// makeAnnotationNumericalDataSource
// ---------------------------------------------------------------------------

describe("makeAnnotationNumericalDataSource", () => {
  const schema = makeSchema();
  const items = makeItems([{ score: 0.2 }, { score: 0.5 }, { score: 0.8 }]);

  it("exposes numericProps as properties", () => {
    const ds = makeAnnotationNumericalDataSource(schema, () => items);
    expect(ds.properties.map((p) => p.id)).toEqual(["score", "count"]);
  });

  it("preserves coordinate column toggleability", () => {
    const coordinateSchema = buildAnnotationQuerySchema(ALL_SPECS as any, [
      { id: "x" },
    ]);
    const ds = makeAnnotationNumericalDataSource(coordinateSchema, () => items);
    expect(ds.properties.find((property) => property.id === "x")).toMatchObject(
      { columnToggleable: false },
    );
  });

  it("exposes derived property units", () => {
    const unitSchema = {
      ...schema,
      numericProps: [{ ...schema.numericProps[0], baseUnit: "m" }],
    };
    const ds = makeAnnotationNumericalDataSource(unitSchema, () => items);
    expect(ds.properties[0].baseUnit).toBe("m");
  });

  it("evaluates derived property applicability against type constraints", () => {
    const applicabilitySchema = {
      ...schema,
      numericProps: [
        {
          ...schema.numericProps[0],
          applicableAnnotationTypes: [
            AnnotationType.LINE,
            AnnotationType.POLYLINE,
          ],
        },
        schema.numericProps[1],
      ],
    };
    const ds = makeAnnotationNumericalDataSource(
      applicabilitySchema,
      () => items,
    );
    const length = ds.properties[0];
    const count = ds.properties[1];
    const isApplicable = (include: number[], exclude: number[] = []) =>
      ds.isPropertyApplicable!(length, {
        query: {
          sortBy: [],
          includeColumns: [],
          numericalConstraints: [],
          enumConstraints: [{ fieldId: "type", include, exclude }],
        },
      } as any);

    expect(ds.isPropertyApplicable!(length, undefined)).toBe(true);
    expect(isApplicable([AnnotationType.POINT])).toBe(false);
    expect(isApplicable([AnnotationType.LINE])).toBe(true);
    expect(isApplicable([AnnotationType.POINT, AnnotationType.POLYLINE])).toBe(
      true,
    );
    expect(
      isApplicable([], [AnnotationType.LINE, AnnotationType.POLYLINE]),
    ).toBe(false);
    expect(ds.isPropertyApplicable!(count, undefined)).toBe(true);
  });

  it("fills histograms when query has indices", () => {
    const ds = makeAnnotationNumericalDataSource(schema, () => items);
    const q = parseAnnotationQuery(schema, "") as any;
    const result = executeAnnotationQuery(items, q);
    const windowBounds: [number, number][] = [
      [0, 1],
      [-2147483648, 2147483647],
    ];
    const histograms: any[] = [];
    ds.updateHistograms(result, histograms, windowBounds as any);
    expect(histograms.length).toBe(2);
    // sum of histogram bins should equal number of items that have the property
    const scoreSum = Array.from(histograms[0].histogram as Uint32Array).reduce(
      (a: number, b: number) => a + b,
      0,
    );
    expect(scoreSum).toBe(3);
  });

  it("clears histograms when queryResult is undefined", () => {
    const ds = makeAnnotationNumericalDataSource(schema, () => items);
    const histograms: any[] = [
      { window: [0, 1], histogram: new Uint32Array(258) },
    ];
    const windowBounds = [[0, 1]];
    ds.updateHistograms(undefined as any, histograms, windowBounds as any);
    expect(histograms.length).toBe(0);
  });
});
