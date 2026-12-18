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

// Shared widgets for property query UIs used by both the segment list and
// annotation list panels.  These are extracted from segment_list.ts so that
// annotation_list can reuse the CDF histogram panel and include/exclude chip
// grid without depending on the segment-specific query engine.

import "#src/ui/segment_list.css";

import svgUndo from "ikonate/icons/undo.svg?raw";
import type { DebouncedFunc } from "lodash-es";
import { debounce, throttle } from "lodash-es";
import type {
  NumericalPropertyConstraint,
  SortBy,
} from "#src/segmentation_display_state/property_map.js";
import type { WatchableValueInterface } from "#src/trackable_value.js";
import { WatchableValue } from "#src/trackable_value.js";
import { createPropertyListSummaryGroup } from "#src/ui/property_list.js";
import { animationFrameDebounce } from "#src/util/animation_frame_debounce.js";
import { DataType } from "#src/util/data_type.js";
import { RefCounted } from "#src/util/disposable.js";
import { updateInputFieldWidth } from "#src/util/dom.js";
import type { DataTypeInterval } from "#src/util/lerp.js";
import {
  clampToInterval,
  computeInvlerp,
  dataTypeCompare,
  dataTypeIntervalEqual,
  getClampedInterval,
  getIntervalBoundsEffectiveFraction,
  parseDataTypeValue,
} from "#src/util/lerp.js";
import {
  type DisplayUnit,
  formatValueWithUnit,
  parseValueWithUnit,
  pickDisplayUnit,
  roundValueToDisplayUnit,
} from "#src/util/si_units.js";
import { neverSignal } from "#src/util/signal.js";
import { CheckboxIcon } from "#src/widget/checkbox_icon.js";
import { makeIcon } from "#src/widget/icon.js";
import type { RangeAndWindowIntervals } from "#src/widget/invlerp.js";
import {
  CdfController,
  getUpdatedRangeAndWindowParameters,
} from "#src/widget/invlerp.js";

// --- Interfaces ---------------------------------------------------------------

export interface NumericalSummaryProperty {
  id: string;
  dataType: DataType;
  bounds: DataTypeInterval;
  description?: string;
  columnToggleable?: boolean;
  baseUnit?: string;
  applicableAnnotationTypes?: readonly number[];
}

/** Implemented by segment and annotation callers to provide histogram data. */
export interface NumericalSummaryDataSource {
  properties: NumericalSummaryProperty[];
  isPropertyApplicable?: (
    property: NumericalSummaryProperty,
    queryResult: NumericalSummaryQueryResult | undefined,
  ) => boolean;
  updateHistograms(
    queryResult:
      | {
          intermediateIndices?: ArrayLike<number>;
          intermediateIndicesMask?:
            | Uint32Array
            | Uint16Array
            | Uint8Array
            | undefined;
          indices?: ArrayLike<number>;
        }
      | undefined,
    histograms: NumericalPropertyHistogram[],
    windowBounds: DataTypeInterval[],
  ): void;
}

/** Minimal query shape used by the numerical summary panel. */
export interface NumericalSummaryQuery {
  sortBy: SortBy[];
  includeColumns: string[];
  numericalConstraints: NumericalPropertyConstraint[];
}

/** Minimal query-result shape used by the numerical summary panel. */
export interface NumericalSummaryQueryResult {
  query: NumericalSummaryQuery;
  indices?: ArrayLike<number>;
  intermediateIndices?: ArrayLike<number>;
  intermediateIndicesMask?: Uint32Array | Uint16Array | Uint8Array;
}

export interface NumericalPropertiesSummaryOptions {
  propertyLabelPosition?: "inline" | "above";
  getColumnControls?: (
    property: NumericalSummaryProperty,
  ) => PropertyColumnControl[];
  showSortControl?: boolean;
  showPropertyTypes?: boolean;
  expandableProperties?: boolean;
  retainUnavailableProperties?: boolean;
  isPropertyExpanded?: (id: string) => boolean;
  onPropertyToggle?: (id: string, open: boolean) => void;
}

export function setPropertySummaryExpanded(
  expanded: WatchableValueInterface<string[]>,
  id: string,
  open: boolean,
) {
  if (expanded.value.includes(id) === open) return;
  expanded.value = open
    ? [...expanded.value, id]
    : expanded.value.filter((propertyId) => propertyId !== id);
}

export function registerPropertySummaryDisclosure(
  context: RefCounted,
  container: HTMLElement,
  expanded: WatchableValueInterface<string[]>,
) {
  const selector = "details.neuroglancer-property-summary-property";
  const groups = () => container.querySelectorAll<HTMLDetailsElement>(selector);
  context.registerDisposer(
    expanded.changed.add(() => {
      const ids = new Set(expanded.value);
      for (const details of groups()) {
        details.open = ids.has(details.dataset.propertyId!);
      }
    }),
  );
  context.registerEventListener(container, "click", (event) => {
    if (
      !(event instanceof MouseEvent) ||
      !event.shiftKey ||
      !(event.target instanceof Element)
    ) {
      return;
    }
    const property = event.target.closest("summary")?.parentElement;
    if (
      !(property instanceof HTMLDetailsElement) ||
      !property.matches(selector)
    ) {
      return;
    }
    event.preventDefault();
    const open = !property.open;
    const ids = new Set(expanded.value);
    for (const details of groups()) {
      details.open = open;
      const id = details.dataset.propertyId!;
      if (open) ids.add(id);
      else ids.delete(id);
    }
    expanded.value = [...ids];
  });
}

/** Per-property histogram produced by the data source. */
export interface NumericalPropertyHistogram {
  window: DataTypeInterval;
  histogram: Uint32Array;
}

// Chip descriptor for the generic include/exclude chip grid.
export interface IncludeExcludeChip {
  /** Unique key (e.g. `${propId}=${value}`) — used as a stable id. */
  key: string;
  /** Text displayed in the chip. */
  label: string;
  /** Optional tooltip. */
  desc?: string;
  /** Number of items that have this value in the current result set. */
  count: number;
  displayCount?: number;
  /**
   * Total count used to derive the "exclude" side count.
   * The exclude-side shows `totalCount - count`.
   */
  totalCount: number;
  included: boolean;
  excluded: boolean;
  disabled?: boolean;
  onToggle: (target: "include" | "exclude", value: boolean) => void;
  headerLabel?: string;
  headerActive?: boolean;
  onHeaderClick?: () => void;
}

export interface IncludeExcludeChipGroup {
  key: string;
  label: string;
  chips: IncludeExcludeChip[];
  description?: string;
  typeLabel?: string;
  optionCount?: number;
  boolean?: boolean;
  filtered?: boolean;
  hidden?: boolean;
  open?: boolean;
  onToggle?: (open: boolean) => void;
  columnControls?: PropertyColumnControl[];
}

export interface PropertyColumnControl {
  label: string;
  isVisible: () => boolean;
  setVisible: (visible: boolean) => void;
}

export function createPropertyColumnCheckbox(control: PropertyColumnControl) {
  const checkbox = document.createElement("input");
  checkbox.type = "checkbox";
  checkbox.classList.add("neuroglancer-property-summary-column");
  checkbox.title = `Show ${control.label} column`;
  checkbox.setAttribute("aria-label", checkbox.title);
  checkbox.checked = control.isVisible();
  checkbox.addEventListener("click", (event) => event.stopPropagation());
  checkbox.addEventListener("change", () =>
    control.setVisible(checkbox.checked),
  );
  return checkbox;
}

function createPropertySummaryHeader(
  id: string,
  typeLabel?: string,
  expandable = true,
  optionCount?: number,
) {
  const header = document.createElement(expandable ? "summary" : "div");
  header.classList.add("neuroglancer-property-summary-header");
  const name = document.createElement("span");
  name.classList.add("neuroglancer-property-summary-name");
  name.textContent = id;
  if (typeLabel !== undefined) {
    const type = document.createElement("span");
    type.classList.add("neuroglancer-property-summary-type");
    type.textContent = typeLabel;
    header.appendChild(type);
  }
  header.appendChild(name);
  if (optionCount !== undefined) {
    const count = document.createElement("span");
    count.classList.add("neuroglancer-property-summary-option-count");
    count.textContent = `(${optionCount})`;
    header.appendChild(count);
  }
  return header;
}

function createPropertySummaryDescription(
  description: string,
  tagName: "div" | "span" = "div",
) {
  const element = document.createElement(tagName);
  element.classList.add("neuroglancer-property-summary-description");
  element.textContent = description;
  return element;
}

// --- Private helpers ----------------------------------------------------------

interface NumericalBoundElements {
  container: HTMLElement;
  inputs: [HTMLInputElement, HTMLInputElement];
  spacers: [HTMLElement, HTMLElement, HTMLElement] | undefined;
}

interface NumericalPropertySummaryWidget {
  element: HTMLElement;
  controller: CdfController<RangeAndWindowIntervals>;
  property: NumericalSummaryProperty;
  boundElements: {
    window: NumericalBoundElements;
    range: NumericalBoundElements;
  };
  plotImg: HTMLImageElement;
  propertyHistogram: NumericalPropertyHistogram | undefined;
  bounds: RangeAndWindowIntervals;
  updateColumnCheckboxes: () => void;
  sortIcon: HTMLElement;
  resetButton: HTMLButtonElement;
  displayUnit: DisplayUnit | undefined;
  applicable: boolean;
}

function updateInputBoundWidth(inputElement: HTMLInputElement) {
  updateInputFieldWidth(
    inputElement,
    Math.max(1, inputElement.value.length + 0.1),
  );
}

function updateInputBoundValue(
  inputElement: HTMLInputElement,
  bound: number,
  displayUnit?: DisplayUnit,
  roundingDirection?: "down" | "up",
) {
  if (displayUnit !== undefined) {
    inputElement.value = formatValueWithUnit(
      bound,
      displayUnit,
      roundingDirection,
    );
    updateInputBoundWidth(inputElement);
    return;
  }
  let boundString: string;
  if (Number.isInteger(bound)) {
    boundString = bound.toString();
  } else {
    const sFull = bound.toString();
    const sPrecision = bound.toPrecision(6);
    boundString = sFull.length < sPrecision.length ? sFull : sPrecision;
  }
  inputElement.value = boundString;
  updateInputBoundWidth(inputElement);
}

function createBoundInput(boundType: "range" | "window", endpointIndex: 0 | 1) {
  const e = document.createElement("input");
  e.addEventListener("focus", () => {
    e.select();
  });
  e.classList.add(
    `neuroglancer-segment-query-result-numerical-plot-${boundType}-bound`,
  );
  e.classList.add("neuroglancer-segment-query-result-numerical-plot-bound");
  e.type = "text";
  e.spellcheck = false;
  e.autocomplete = "off";
  e.title =
    (endpointIndex === 0 ? "Lower" : "Upper") +
    " bound " +
    (boundType === "range" ? "range" : "for distribution");
  e.addEventListener("input", () => {
    updateInputBoundWidth(e);
  });
  return e;
}

// --- Exported sort/column helpers ---------------------------------------------

/** Returns true when `fieldId` is in the query's `includeColumns` list. */
export function queryIncludesColumn(
  query: { includeColumns?: string[] } | undefined,
  fieldId: string,
): boolean {
  return query?.includeColumns?.includes(fieldId) ?? false;
}

/** Toggles inclusion of a column, removing its sort if it was being excluded. */
export function toggleIncludeColumn(
  query: NumericalSummaryQuery | undefined,
  setQuery: (q: NumericalSummaryQuery) => void,
  fieldId: string,
) {
  if (query === undefined) return;
  let { sortBy, includeColumns } = query;
  const included = queryIncludesColumn(query, fieldId);
  if (included) {
    sortBy = sortBy.filter((x) => x.fieldId !== fieldId);
    includeColumns = includeColumns.filter((x) => x !== fieldId);
  } else {
    includeColumns = [...includeColumns, fieldId];
  }
  setQuery({ ...query, sortBy, includeColumns });
}

/** Cycles the sort order for a field; also promotes it to a display column. */
export function toggleSortOrder(
  query: NumericalSummaryQuery | undefined,
  setQuery: (q: NumericalSummaryQuery) => void,
  id: string,
) {
  if (query === undefined) return;
  const { sortBy, includeColumns } = query;
  const prevOrder = sortBy.find((x) => x.fieldId === id)?.order;
  const newOrder = prevOrder === "<" ? ">" : "<";
  const newIncludeColumns = includeColumns.filter((x) => x !== id);
  for (const s of sortBy) {
    if (s.fieldId !== id) {
      newIncludeColumns.push(s.fieldId);
    }
  }
  setQuery({
    ...query,
    sortBy: [{ fieldId: id, order: newOrder }],
    includeColumns: newIncludeColumns,
  });
}

/** Updates a sort icon element to reflect the current sort order for `id`. */
export function updateColumnSortIcon(
  query: { sortBy?: SortBy[] } | undefined,
  sortIcon: HTMLElement,
  id: string,
) {
  const sortBy = query?.sortBy;
  const order = sortBy?.find((s) => s.fieldId === id)?.order;
  sortIcon.textContent = order === ">" ? "▼" : "▲";
  sortIcon.style.visibility = order === undefined ? "" : "visible";
  sortIcon.title = `Sort by ${id} in ${
    order === "<" ? "descending" : "ascending"
  } order`;
}

// --- NumericalPropertiesSummary -----------------------------------------------

/**
 * Renders a collapsible panel with one CDF histogram + range/window bound
 * inputs per numerical property.  Both the segment list and the annotation
 * list use this widget; they supply different `NumericalSummaryDataSource`
 * implementations.
 */
export class NumericalPropertiesSummary extends RefCounted {
  listElement: HTMLElement | undefined;
  summaryElement: HTMLElement | undefined;
  properties: NumericalPropertySummaryWidget[];
  propertyHistograms: NumericalPropertyHistogram[] = [];
  bounds = {
    window: new WatchableValue<DataTypeInterval[]>([]),
    range: new WatchableValue<DataTypeInterval[]>([]),
  };

  throttledUpdate: DebouncedFunc<() => void> = this.registerCancellable(
    throttle(() => this.updateHistograms(), 100),
  );
  debouncedRender: DebouncedFunc<() => void> = this.registerCancellable(
    animationFrameDebounce(() => this.updateHistogramRenderings()),
  );
  debouncedSetQuery: DebouncedFunc<() => void> = this.registerCancellable(
    debounce(() => this.setQueryFromBounds(), 200),
  );

  constructor(
    public dataSource: NumericalSummaryDataSource,
    public queryResult: WatchableValueInterface<
      NumericalSummaryQueryResult | undefined
    >,
    public setQuery: (query: NumericalSummaryQuery) => void,
    public options: NumericalPropertiesSummaryOptions = {},
  ) {
    super();
    const { properties } = dataSource;
    const propertySummaries: NumericalPropertySummaryWidget[] = [];
    let listElement: HTMLElement | undefined;
    let summaryElement: HTMLElement | undefined;
    if (properties.length > 0) {
      listElement = document.createElement(
        options.expandableProperties ? "div" : "details",
      );
      if (!options.expandableProperties) {
        summaryElement = document.createElement("summary");
        summaryElement.textContent = `${properties.length} numerical propert${
          properties.length > 1 ? "ies" : "y"
        }`;
        listElement.appendChild(summaryElement);
      }
      listElement.classList.add(
        "neuroglancer-segment-query-result-numerical-list",
      );
      const windowBounds = this.bounds.window.value;
      for (let i = 0, n = properties.length; i < n; ++i) {
        const property = properties[i];
        const summary = this.makePropertySummary(i, property);
        propertySummaries.push(summary);
        listElement.appendChild(summary.element);
        windowBounds[i] = property.bounds;
      }
    }
    this.listElement = listElement;
    this.summaryElement = summaryElement;
    this.properties = propertySummaries;
    this.registerDisposer(
      this.queryResult.changed.add(() => this.handleNewQueryResult()),
    );
    this.registerDisposer(this.bounds.window.changed.add(this.throttledUpdate));
    this.registerDisposer(this.bounds.window.changed.add(this.debouncedRender));
    this.registerDisposer(this.bounds.range.changed.add(this.debouncedRender));
    this.registerDisposer(
      this.bounds.range.changed.add(this.debouncedSetQuery),
    );
    this.handleNewQueryResult();
  }

  private setQueryFromBounds() {
    const queryResult = this.queryResult.value;
    if (queryResult === undefined) return;
    if (queryResult.indices === undefined) return;
    const { query } = queryResult;
    const numericalConstraints: NumericalPropertyConstraint[] = [];
    const constraintBounds = this.bounds.range.value;
    const { properties } = this;
    for (let i = 0, n = properties.length; i < n; ++i) {
      numericalConstraints.push({
        fieldId: properties[i].property.id,
        bounds: constraintBounds[i],
      });
    }
    this.setQuery({ ...query, numericalConstraints });
  }

  private getBounds(propertyIndex: number) {
    const { bounds } = this;
    return {
      range: bounds.range.value[propertyIndex],
      window: bounds.window.value[propertyIndex],
    };
  }

  private setBounds(propertyIndex: number, value: RangeAndWindowIntervals) {
    const { property } = this.properties[propertyIndex];
    let newRange = getClampedInterval(property.bounds, value.range);
    if (dataTypeCompare(newRange[0], newRange[1]) > 0) {
      newRange = [newRange[1], newRange[0]] as DataTypeInterval;
    }
    const newWindow = getClampedInterval(property.bounds, value.window);
    const oldValue = this.getBounds(propertyIndex);
    if (!dataTypeIntervalEqual(newWindow, oldValue.window)) {
      this.bounds.window.value[propertyIndex] = newWindow;
      this.bounds.window.changed.dispatch();
    }
    if (!dataTypeIntervalEqual(newRange, oldValue.range)) {
      this.bounds.range.value[propertyIndex] = newRange;
      this.bounds.range.changed.dispatch();
    }
  }

  private roundBoundsToDisplayUnit(
    propertyIndex: number,
    value: RangeAndWindowIntervals,
  ): RangeAndWindowIntervals {
    const displayUnit = this.properties[propertyIndex].displayUnit;
    if (displayUnit === undefined) return value;
    const round = (bound: number | bigint) =>
      roundValueToDisplayUnit(bound, displayUnit);
    return {
      range: [round(value.range[0]), round(value.range[1])],
      window: [round(value.window[0]), round(value.window[1])],
    };
  }

  private setBound(
    boundType: "range" | "window",
    endpoint: 0 | 1,
    propertyIndex: number,
    value: number,
  ) {
    const property = this.dataSource.properties[propertyIndex];
    const baseBounds = property.bounds;
    value = clampToInterval(baseBounds, value) as number;
    const params = this.getBounds(propertyIndex);
    const newParams = getUpdatedRangeAndWindowParameters(
      params,
      boundType,
      endpoint,
      value,
      /*fitRangeInWindow=*/ true,
    );
    this.setBounds(propertyIndex, newParams);
  }

  private handleNewQueryResult() {
    const queryResult = this.queryResult.value;
    const { listElement } = this;
    if (listElement === undefined) return;
    if (queryResult?.indices !== undefined) {
      const { numericalConstraints } = queryResult.query;
      const numericalProperties = this.dataSource.properties;
      const constraintBounds = this.bounds.range.value;
      const numProperties = numericalProperties.length;
      constraintBounds.length = numProperties;
      for (let i = 0; i < numProperties; ++i) {
        constraintBounds[i] = numericalProperties[i].bounds;
      }
      for (const constraint of numericalConstraints) {
        const propertyIndex = numericalProperties.findIndex(
          (p) => p.id === constraint.fieldId,
        );
        if (propertyIndex !== -1) {
          constraintBounds[propertyIndex] = constraint.bounds;
        }
      }
    }
    this.updateHistograms();
    this.throttledUpdate.cancel();
  }

  private updateHistograms() {
    const queryResult = this.queryResult.value;
    const { listElement } = this;
    if (listElement === undefined) return;
    this.dataSource.updateHistograms(
      queryResult,
      this.propertyHistograms,
      this.bounds.window.value,
    );
    this.updateHistogramRenderings();
  }

  private updateHistogramRenderings() {
    this.debouncedRender.cancel();
    const { listElement } = this;
    if (listElement === undefined) return;
    const { propertyHistograms } = this;
    if (propertyHistograms.length === 0) {
      listElement.style.display = "none";
      return;
    }
    listElement.style.display = "";
    const { properties } = this;
    let applicablePropertyCount = 0;
    for (let i = 0, n = properties.length; i < n; ++i) {
      this.updatePropertySummaryRendering(
        i,
        properties[i],
        propertyHistograms[i],
      );
      if (properties[i].applicable) ++applicablePropertyCount;
    }
    const { summaryElement } = this;
    if (summaryElement !== undefined) {
      const totalPropertyCount = properties.length;
      const countText =
        applicablePropertyCount === totalPropertyCount
          ? `${totalPropertyCount}`
          : `${applicablePropertyCount}/${totalPropertyCount}`;
      summaryElement.textContent = `${countText} numerical propert${
        totalPropertyCount === 1 ? "y" : "ies"
      }`;
    }
  }

  private makePropertySummary(
    propertyIndex: number,
    property: NumericalSummaryProperty,
  ): NumericalPropertySummaryWidget {
    const plotContainer = document.createElement("div");
    plotContainer.classList.add(
      "neuroglancer-segment-query-result-numerical-plot-container",
    );
    const plotImg = document.createElement("img");
    plotImg.classList.add("neuroglancer-segment-query-result-numerical-plot");
    const controller = new CdfController(
      plotImg,
      property.dataType,
      () => this.getBounds(propertyIndex),
      (bounds) =>
        propertySummary.applicable &&
        this.setBounds(
          propertyIndex,
          this.roundBoundsToDisplayUnit(propertyIndex, bounds),
        ),
    );
    const sortIcon = document.createElement("span");
    sortIcon.classList.add(
      "neuroglancer-segment-query-result-numerical-plot-sort",
    );
    const propertyLabel = document.createElement("span");
    propertyLabel.classList.add(
      "neuroglancer-segment-query-result-numerical-plot-label",
    );
    propertyLabel.append(property.id);
    if (this.options.showSortControl !== false) {
      propertyLabel.appendChild(sortIcon);
      propertyLabel.addEventListener("click", () => {
        if (!propertySummary.applicable) return;
        const q = this.queryResult.value?.query;
        if (q === undefined) return;
        toggleSortOrder(q, this.setQuery, property.id);
      });
    }
    if (property.description) propertyLabel.title = property.description;
    const resetButton = document.createElement("button");
    resetButton.type = "button";
    resetButton.classList.add("neuroglancer-property-summary-reset");
    resetButton.title = `Reset ${property.id} filter range`;
    resetButton.setAttribute("aria-label", resetButton.title);
    resetButton.hidden = true;
    resetButton.appendChild(makeIcon({ svg: svgUndo, clickable: false }));
    resetButton.addEventListener("click", () => {
      this.setBounds(propertyIndex, {
        ...this.getBounds(propertyIndex),
        range: property.bounds,
      });
    });
    const columnControls =
      this.options.getColumnControls?.(property) ??
      (property.columnToggleable === false
        ? []
        : [
            {
              label: property.id,
              isVisible: () =>
                queryIncludesColumn(this.queryResult.value?.query, property.id),
              setVisible: (visible: boolean) => {
                const query = this.queryResult.value?.query;
                if (
                  query !== undefined &&
                  queryIncludesColumn(query, property.id) !== visible
                ) {
                  toggleIncludeColumn(query, this.setQuery, property.id);
                }
              },
            },
          ]);
    const columnCheckboxes = columnControls.map(createPropertyColumnCheckbox);
    const makeBoundElements = (
      boundType: "window" | "range",
    ): NumericalBoundElements => {
      const container = document.createElement("div");
      container.classList.add(
        "neuroglancer-segment-query-result-numerical-plot-bounds",
      );
      container.classList.add(
        `neuroglancer-segment-query-result-numerical-plot-bounds-${boundType}`,
      );
      const makeBoundElement = (endpointIndex: 0 | 1) => {
        const e = createBoundInput(boundType, endpointIndex);
        e.addEventListener("change", () => {
          if (!propertySummary.applicable) return;
          const existingBounds = this.bounds[boundType].value[propertyIndex];
          if (existingBounds === undefined) return;
          try {
            const parsedValue =
              property.baseUnit === undefined
                ? Number(e.value)
                : parseValueWithUnit(
                    e.value,
                    property.baseUnit,
                    propertySummary.displayUnit,
                  );
            if (parsedValue === undefined || !Number.isFinite(parsedValue)) {
              throw new Error("Invalid bound");
            }
            const value = parseDataTypeValue(
              property.dataType,
              `${parsedValue}`,
            );
            this.setBound(
              boundType,
              endpointIndex,
              propertyIndex,
              value as number,
            );
            this.bounds[boundType].changed.dispatch();
          } catch {
            // Ignore invalid input.
          }
          updateInputBoundValue(
            e,
            this.bounds[boundType].value[propertyIndex][
              endpointIndex
            ] as number,
            propertySummary.displayUnit,
          );
        });
        return e;
      };
      const inputs: [HTMLInputElement, HTMLInputElement] = [
        makeBoundElement(0),
        makeBoundElement(1),
      ];
      let spacers: [HTMLElement, HTMLElement, HTMLElement] | undefined;
      if (boundType === "range") {
        spacers = [
          document.createElement("div"),
          document.createElement("div"),
          document.createElement("div"),
        ];
        spacers[1].classList.add(
          "neuroglancer-segment-query-result-numerical-plot-bound-constraint-spacer",
        );
        if (!this.options.expandableProperties) {
          spacers[1].append(...columnCheckboxes);
        }
        if (
          !this.options.expandableProperties &&
          this.options.propertyLabelPosition !== "above"
        ) {
          spacers[1].appendChild(propertyLabel);
        }
        if (property.description) {
          spacers[1].title = property.description;
        }
        spacers[1].appendChild(resetButton);
        container.appendChild(spacers[0]);
        container.appendChild(inputs[0]);
        const lessEqual1 = document.createElement("div");
        lessEqual1.textContent = "≤";
        lessEqual1.classList.add(
          "neuroglancer-segment-query-result-numerical-plot-bound-constraint-symbol",
        );
        container.appendChild(lessEqual1);
        container.appendChild(spacers[1]);
        const lessEqual2 = document.createElement("div");
        lessEqual2.textContent = "≤";
        lessEqual2.classList.add(
          "neuroglancer-segment-query-result-numerical-plot-bound-constraint-symbol",
        );
        container.appendChild(lessEqual2);
        container.appendChild(inputs[1]);
        container.appendChild(spacers[2]);
      } else {
        container.appendChild(inputs[0]);
        container.appendChild(inputs[1]);
      }
      return { container, spacers, inputs };
    };
    const boundElements = {
      range: makeBoundElements("range"),
      window: makeBoundElements("window"),
    };
    if (
      (!this.options.expandableProperties &&
        this.options.propertyLabelPosition === "above") ||
      (this.options.expandableProperties &&
        this.options.showSortControl !== false)
    ) {
      propertyLabel.classList.add(
        "neuroglancer-segment-query-result-numerical-plot-label-above",
      );
      plotContainer.appendChild(propertyLabel);
    }
    plotContainer.appendChild(boundElements.range.container);
    plotContainer.appendChild(plotImg);
    plotContainer.appendChild(boundElements.window.container);
    let element: HTMLElement = plotContainer;
    if (this.options.expandableProperties) {
      const details = document.createElement("details");
      details.classList.add("neuroglancer-property-summary-property");
      details.dataset.propertyId = property.id;
      details.open = this.options.isPropertyExpanded?.(property.id) ?? false;
      details.addEventListener("toggle", () =>
        this.options.onPropertyToggle?.(property.id, details.open),
      );
      const header = createPropertySummaryHeader(
        property.id,
        this.options.showPropertyTypes === false
          ? undefined
          : DataType[property.dataType].toLowerCase(),
      );
      header.append(...columnCheckboxes);
      details.append(header);
      if (property.description) {
        details.append(createPropertySummaryDescription(property.description));
      }
      details.append(plotContainer);
      element = details;
    }
    const propertySummary: NumericalPropertySummaryWidget = {
      property,
      controller,
      element,
      plotImg,
      boundElements,
      bounds: {
        window: [NaN, NaN],
        range: [NaN, NaN],
      },
      propertyHistogram: undefined,
      updateColumnCheckboxes: () => {
        columnCheckboxes.forEach((checkbox, index) => {
          checkbox.checked = columnControls[index].isVisible();
        });
      },
      sortIcon,
      resetButton,
      displayUnit: undefined,
      applicable: true,
    };
    return propertySummary;
  }

  private updatePropertySummaryRendering(
    propertyIndex: number,
    summary: NumericalPropertySummaryWidget,
    propertyHistogram: NumericalPropertyHistogram,
  ) {
    const prevWindowBounds = summary.bounds.window;
    const windowBounds = this.bounds.window.value[propertyIndex]!;
    const prevConstraintBounds = summary.bounds.range;
    const constraintBounds = this.bounds.range.value[propertyIndex]!;
    const { property } = summary;
    summary.resetButton.hidden = dataTypeIntervalEqual(
      property.bounds,
      constraintBounds,
    );
    const nextDisplayUnit =
      property.baseUnit === undefined
        ? undefined
        : pickDisplayUnit(
            property.bounds as [number, number],
            property.baseUnit,
          );
    const displayUnitChanged =
      nextDisplayUnit?.scale !== summary.displayUnit?.scale ||
      nextDisplayUnit?.suffix !== summary.displayUnit?.suffix;
    summary.displayUnit = nextDisplayUnit;
    const applicable =
      this.dataSource.isPropertyApplicable?.(
        property,
        this.queryResult.value,
      ) ?? true;
    const applicabilityChanged = applicable !== summary.applicable;
    summary.applicable = applicable;
    summary.element.style.display =
      applicable || this.options.retainUnavailableProperties ? "" : "none";
    for (const boundType of ["range", "window"] as const) {
      for (const input of summary.boundElements[boundType].inputs) {
        input.disabled = !applicable;
      }
    }
    const query = this.queryResult.value?.query;
    summary.element.dataset.filtered = String(
      query?.numericalConstraints.some(
        (constraint) => constraint.fieldId === property.id,
      ) ?? false,
    );
    summary.updateColumnCheckboxes();
    updateColumnSortIcon(query, summary.sortIcon, property.id);
    if (
      summary.propertyHistogram === propertyHistogram &&
      dataTypeIntervalEqual(prevWindowBounds, windowBounds) &&
      dataTypeIntervalEqual(prevConstraintBounds, constraintBounds) &&
      !displayUnitChanged &&
      !applicabilityChanged
    ) {
      return;
    }
    const { histogram } = propertyHistogram;
    const svgNs = "http://www.w3.org/2000/svg";
    const plotElement = document.createElementNS(svgNs, "svg");
    plotElement.setAttribute("width", "1");
    plotElement.setAttribute("height", "1");
    plotElement.setAttribute("preserveAspectRatio", "none");
    const rect = document.createElementNS(svgNs, "rect");
    const constraintStartX = computeInvlerp(windowBounds, constraintBounds[0]);
    const constraintEndX = computeInvlerp(windowBounds, constraintBounds[1]);
    rect.setAttribute("x", `${constraintStartX}`);
    rect.setAttribute("y", "0");
    rect.setAttribute("width", `${constraintEndX - constraintStartX}`);
    rect.setAttribute("height", "1");
    rect.setAttribute("fill", "#4f4f4f");
    plotElement.appendChild(rect);
    const numBins = histogram.length;
    const makeCdfLine = (
      startBinIndex: number,
      endBinIndex: number,
      endBinIndexForTotal: number,
    ) => {
      const polyLine = document.createElementNS(svgNs, "polyline");
      let points = "";
      let totalCount = 0;
      for (let i = startBinIndex; i < endBinIndexForTotal; ++i) {
        totalCount += histogram[i];
      }
      if (totalCount === 0) return undefined;
      const startBinX = computeInvlerp(
        windowBounds,
        propertyHistogram.window[0],
      );
      const endBinX = computeInvlerp(windowBounds, propertyHistogram.window[1]);
      const addPoint = (i: number, height: number) => {
        const fraction = i / (numBins - 2);
        const x = startBinX * (1 - fraction) + endBinX * fraction;
        points += ` ${x},${1 - height}`;
      };
      if (startBinIndex !== 0) {
        addPoint(startBinIndex, 0);
      }
      let cumSum = 0;
      for (let i = startBinIndex; i < endBinIndex; ++i) {
        const count = histogram[i];
        cumSum += count;
        addPoint(i, cumSum / totalCount);
      }
      polyLine.setAttribute("fill", "none");
      polyLine.setAttribute("stroke-width", "1px");
      polyLine.setAttribute("points", points);
      polyLine.setAttribute("vector-effect", "non-scaling-stroke");
      return polyLine;
    };

    {
      const polyLine = makeCdfLine(0, numBins - 1, numBins);
      if (polyLine !== undefined) {
        polyLine.setAttribute("stroke", "cyan");
        plotElement.appendChild(polyLine);
      }
    }

    if (!dataTypeIntervalEqual(property.bounds, constraintBounds)) {
      const constraintStartBin = Math.floor(
        Math.max(
          0,
          Math.min(
            1,
            computeInvlerp(propertyHistogram.window, constraintBounds[0]),
          ),
        ) *
          (numBins - 2),
      );
      const constraintEndBin = Math.ceil(
        Math.max(
          0,
          Math.min(
            1,
            computeInvlerp(propertyHistogram.window, constraintBounds[1]),
          ),
        ) *
          (numBins - 2),
      );
      const polyLine = makeCdfLine(
        constraintStartBin,
        constraintEndBin,
        constraintEndBin,
      );
      if (polyLine !== undefined) {
        polyLine.setAttribute("stroke", "white");
        plotElement.appendChild(polyLine);
      }
    }

    const xml = new XMLSerializer().serializeToString(plotElement);
    summary.plotImg.src = `data:image/svg+xml;base64,${btoa(xml)}`;
    summary.propertyHistogram = propertyHistogram;
    for (let endpointIndex = 0; endpointIndex < 2; ++endpointIndex) {
      const roundingDirection = endpointIndex === 0 ? "down" : "up";
      prevWindowBounds[endpointIndex] = windowBounds[endpointIndex];
      updateInputBoundValue(
        summary.boundElements.window.inputs[endpointIndex],
        windowBounds[endpointIndex] as number,
        summary.displayUnit,
        dataTypeCompare(
          windowBounds[endpointIndex],
          property.bounds[endpointIndex],
        ) === 0
          ? roundingDirection
          : undefined,
      );
      prevConstraintBounds[endpointIndex] = constraintBounds[endpointIndex];
      updateInputBoundValue(
        summary.boundElements.range.inputs[endpointIndex],
        constraintBounds[endpointIndex] as number,
        summary.displayUnit,
        dataTypeCompare(
          constraintBounds[endpointIndex],
          property.bounds[endpointIndex],
        ) === 0
          ? roundingDirection
          : undefined,
      );
    }

    const spacers = summary.boundElements.range.spacers!;
    const clampedRange = getClampedInterval(windowBounds, constraintBounds);
    const effectiveFraction = getIntervalBoundsEffectiveFraction(
      property.dataType,
      windowBounds,
    );
    const leftOffset =
      computeInvlerp(windowBounds, clampedRange[0]) * effectiveFraction;
    const rightOffset =
      computeInvlerp(windowBounds, clampedRange[1]) * effectiveFraction +
      (1 - effectiveFraction);
    spacers[0].style.width = `${leftOffset * 100}%`;
    spacers[2].style.width = `${(1 - rightOffset) * 100}%`;
  }
}

// --- renderIncludeExcludeChips ------------------------------------------------

/**
 * Renders a grid of include/exclude toggle chips (e.g. for enum values or
 * tags).  Each chip shows a +/- CheckboxIcon pair and a label with count.
 *
 * Reuses `neuroglancer-segment-query-result-tag-*` CSS classes so both the
 * segment tag panel and the annotation enum/bool panel look identical.
 */
export function renderIncludeExcludeChips(
  chips: IncludeExcludeChip[],
  options: {
    showZeroCountToggles?: boolean;
    tree?: boolean;
    showLabel?: boolean;
    showCount?: boolean;
  } = {},
): HTMLElement | undefined {
  if (chips.length === 0) return undefined;
  const list = document.createElement("div");
  list.classList.add("neuroglancer-segment-query-result-tag-list");
  if (options.tree) {
    list.classList.add("neuroglancer-property-list-categorical-tree-options");
  }
  for (const chip of chips) {
    const chipElement = document.createElement("div");
    chipElement.classList.add("neuroglancer-segment-query-result-tag");
    if (options.tree) {
      const connector = document.createElement("span");
      connector.classList.add(
        "neuroglancer-property-list-categorical-tree-connector",
      );
      chipElement.appendChild(connector);
    }
    const inQuery = chip.included || chip.excluded;
    chipElement.dataset.count = String(chip.count);
    chipElement.dataset.filtered = String(inQuery);
    chipElement.setAttribute("aria-disabled", String(chip.disabled ?? false));
    const addToggleButton = (include: boolean) => {
      const sideCount = include ? chip.count : chip.totalCount - chip.count;
      const toggleEl = document.createElement("div");
      toggleEl.classList.add("neuroglancer-segment-query-result-tag-toggle");
      toggleEl.classList.add(
        `neuroglancer-segment-query-result-tag-${include ? "include" : "exclude"}`,
      );
      chipElement.appendChild(toggleEl);
      if (!options.showZeroCountToggles && !inQuery && sideCount === 0) return;
      const selected = include ? chip.included : chip.excluded;
      toggleEl.appendChild(
        new CheckboxIcon(
          {
            get value() {
              return selected;
            },
            set value(v: boolean) {
              if (chip.disabled) return;
              chip.onToggle(include ? "include" : "exclude", v);
            },
            changed: neverSignal,
          },
          {
            text: include ? "+" : "-",
            enableTitle: `Add to ${include ? "required" : "exclusion"} set`,
            disableTitle: `Remove from ${include ? "required" : "exclusion"} set`,
            backgroundScheme: "dark",
          },
        ).element,
      );
    };
    addToggleButton(true);
    addToggleButton(false);

    if (options.showLabel !== false && chip.headerLabel !== undefined) {
      const tagArea = document.createElement("span");
      tagArea.style.gridColumn = "tag";
      tagArea.style.whiteSpace = "nowrap";
      const headerBtn = document.createElement("button");
      headerBtn.classList.add(
        "neuroglancer-segment-query-result-tag-header-btn",
      );
      headerBtn.textContent = chip.headerLabel;
      headerBtn.dataset.active = chip.headerActive ? "true" : "false";
      headerBtn.disabled = chip.disabled ?? false;
      if (chip.desc) headerBtn.title = chip.desc;
      headerBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        chip.onHeaderClick?.();
      });
      tagArea.appendChild(headerBtn);
      if (chip.label) {
        const valSpan = document.createElement("span");
        valSpan.textContent = chip.label;
        valSpan.style.color = "rgba(255,255,255,0.6)";
        tagArea.appendChild(valSpan);
      }
      chipElement.appendChild(tagArea);
    } else if (options.showLabel !== false) {
      const labelEl = document.createElement("span");
      labelEl.classList.add("neuroglancer-segment-query-result-tag-name");
      labelEl.textContent = chip.label;
      if (chip.desc) labelEl.title = chip.desc;
      labelEl.addEventListener("click", () => {
        if (chip.disabled) return;
        chip.onToggle("include", !chip.included && !chip.excluded);
      });
      chipElement.appendChild(labelEl);
    }

    if (options.showCount !== false) {
      const countEl = document.createElement("span");
      countEl.classList.add("neuroglancer-segment-query-result-tag-count");
      if (!inQuery) {
        countEl.textContent = String(chip.displayCount ?? chip.count);
      }
      chipElement.appendChild(countEl);
    }
    list.appendChild(chipElement);
  }
  return list;
}

export function renderCategoricalPropertiesSummary(options: {
  chips?: IncludeExcludeChip[];
  groups?: IncludeExcludeChipGroup[];
  propertyCount: number;
  open?: boolean;
  onToggle?: (open: boolean) => void;
}): HTMLElement | undefined {
  let chipsElement: HTMLElement | undefined;
  if (options.groups !== undefined) {
    const groupsElement = document.createElement("div");
    groupsElement.classList.add(
      "neuroglancer-property-list-categorical-property-groups",
    );
    for (const group of options.groups) {
      const groupChips = renderIncludeExcludeChips(group.chips, {
        showZeroCountToggles: true,
        tree: !group.boolean,
        showLabel: !group.boolean,
        showCount: !group.boolean,
      });
      const checkboxes =
        group.columnControls?.map(createPropertyColumnCheckbox) ?? [];
      if (groupChips === undefined && checkboxes.length === 0) continue;
      if (group.boolean) {
        const row = document.createElement("div");
        row.classList.add(
          "neuroglancer-property-summary-property",
          "neuroglancer-property-summary-boolean",
        );
        row.dataset.propertyId = group.key;
        row.dataset.filtered = String(group.filtered ?? false);
        row.dataset.hidden = String(group.hidden ?? false);
        const header = createPropertySummaryHeader(
          group.label,
          group.typeLabel,
          false,
        );
        if (groupChips !== undefined) {
          header
            .querySelector(".neuroglancer-property-summary-name")!
            .after(groupChips);
        }
        if (group.description) {
          header.append(
            createPropertySummaryDescription(group.description, "span"),
          );
        }
        header.append(...checkboxes);
        const count = document.createElement("span");
        count.classList.add("neuroglancer-property-summary-boolean-count");
        const chip = group.chips[0];
        count.textContent = `(${chip.count}/${chip.totalCount})`;
        row.append(header, count);
        groupsElement.appendChild(row);
        continue;
      }
      groupChips?.classList.add(
        "neuroglancer-property-list-categorical-property-options",
      );
      const groupElement = document.createElement("details");
      groupElement.classList.add(
        "neuroglancer-property-list-categorical-property",
        "neuroglancer-property-summary-property",
      );
      groupElement.dataset.propertyId = group.key;
      groupElement.dataset.filtered = String(group.filtered ?? false);
      groupElement.dataset.hidden = String(group.hidden ?? false);
      groupElement.open = group.open ?? false;
      groupElement.addEventListener("toggle", () =>
        group.onToggle?.(groupElement.open),
      );
      const header = createPropertySummaryHeader(
        group.label,
        group.typeLabel,
        true,
        group.optionCount,
      );
      header.append(...checkboxes);
      groupElement.append(header);
      if (group.description) {
        groupElement.append(
          createPropertySummaryDescription(group.description),
        );
      }
      if (groupChips !== undefined) groupElement.append(groupChips);
      groupsElement.appendChild(groupElement);
    }
    if (groupsElement.childElementCount === 0) return undefined;
    return groupsElement;
  } else {
    chipsElement = renderIncludeExcludeChips(options.chips ?? []);
  }
  if (chipsElement === undefined) return undefined;
  return createPropertyListSummaryGroup({
    content: chipsElement,
    propertyCount: options.propertyCount,
    propertyKind: "categorical",
    open: options.open,
    onToggle: options.onToggle,
  });
}
