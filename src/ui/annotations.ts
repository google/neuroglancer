/**
 * @license
 * Copyright 2018 Google Inc.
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

/**
 * @file User interface for display and editing annotations.
 */

import svg_help from "ikonate/icons/help.svg?raw";
import "#src/ui/annotations.css";
import { debounce, throttle } from "lodash-es";
import type { DerivedAnalysisResult } from "#src/annotation/annotation_derived_properties.js";
import {
  analyzeDerivedProperties,
  prettyUnit,
} from "#src/annotation/annotation_derived_properties.js";
import {
  AnnotationDisplayState,
  AnnotationLayerState,
} from "#src/annotation/annotation_layer_state.js";
import type {
  AnnotationBoolConstraint,
  AnnotationEnumConstraint,
  AnnotationFilterQuery,
  AnnotationQueryItem,
  AnnotationQueryResult,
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
import { MultiscaleAnnotationSource } from "#src/annotation/frontend_source.js";
import type {
  Annotation,
  AnnotationId,
  AnnotationNumericPropertySpec,
  AnnotationPropertySpec,
  AnnotationReference,
  AxisAlignedBoundingBox,
  Ellipsoid,
  Line,
  PolyLine,
} from "#src/annotation/index.js";
import {
  AnnotationPropertySerializer,
  AnnotationSource,
  annotationToJson,
  AnnotationType,
  annotationTypeHandlers,
  formatNumericProperty,
  propertyTypeDataType,
} from "#src/annotation/index.js";
import {
  AnnotationLayer,
  PerspectiveViewAnnotationLayer,
  SliceViewAnnotationLayer,
  SpatiallyIndexedPerspectiveViewAnnotationLayer,
  SpatiallyIndexedSliceViewAnnotationLayer,
} from "#src/annotation/renderlayer.js";
import type { CoordinateSpace } from "#src/coordinate_transform.js";
import {
  SELECT_NEXT_ANNOTATION_TOOL_ID,
  SELECT_PREVIOUS_ANNOTATION_TOOL_ID,
} from "#src/layer/annotation/tool_state.js";
import type { MouseSelectionState, UserLayer } from "#src/layer/index.js";
import type { LoadedDataSubsource } from "#src/layer/layer_data_source.js";
import type { ChunkTransformParameters } from "#src/render_coordinate_transform.js";
import { getChunkPositionFromCombinedGlobalLocalPositions } from "#src/render_coordinate_transform.js";
import {
  RenderScaleHistogram,
  trackableRenderScaleTarget,
} from "#src/render_scale_statistics.js";
import { RenderLayerRole } from "#src/renderlayer.js";
import type { SegmentationDisplayState } from "#src/segmentation_display_state/frontend.js";
import {
  bindSegmentListWidth,
  registerCallbackWhenSegmentationDisplayStateChanged,
  SegmentWidgetFactory,
} from "#src/segmentation_display_state/frontend.js";
import type { NumericalPropertyConstraint } from "#src/segmentation_display_state/property_map.js";
import {
  ElementVisibilityFromTrackableBoolean,
  TrackableBoolean,
  TrackableBooleanCheckbox,
} from "#src/trackable_boolean.js";
import type { WatchableValueInterface } from "#src/trackable_value.js";
import {
  AggregateWatchableValue,
  ConditionalWatchableValue,
  makeCachedLazyDerivedWatchableValue,
  registerNested,
  WatchableValue,
} from "#src/trackable_value.js";
import type { AnnotationColorKey } from "#src/ui/annotation_properties.js";
import {
  makeReadonlyColorProperty,
  makeEditableColorProperty,
  makeDescriptionIcon,
  isEnumType,
  makeBoolCheckbox,
} from "#src/ui/annotation_properties.js";
import { createBoundedNumberInputElement } from "#src/ui/bounded_number_input.js";
import { getDefaultAnnotationListBindings } from "#src/ui/default_input_event_bindings.js";
import {
  bindPropertyListSortControl,
  createPropertyListQueryContainer,
  createPropertyListQueryInput,
  createPropertyListStatisticsShell,
  type PropertyListSortDirection,
} from "#src/ui/property_list.js";
import type {
  IncludeExcludeChip,
  IncludeExcludeChipGroup,
  NumericalSummaryDataSource,
  NumericalSummaryQuery,
  NumericalSummaryQueryResult,
} from "#src/ui/property_summary.js";
import {
  NumericalPropertiesSummary,
  renderCategoricalPropertiesSummary,
} from "#src/ui/property_summary.js";
import {
  LegacyTool,
  makeToolButton,
  registerLegacyTool,
} from "#src/ui/tool.js";
import { animationFrameDebounce } from "#src/util/animation_frame_debounce.js";
import { arraysEqual, type ArraySpliceOp } from "#src/util/array.js";
import { setClipboard } from "#src/util/clipboard.js";
import { packColor } from "#src/util/color.js";
import type { Borrowed } from "#src/util/disposable.js";
import { disposableOnce, RefCounted } from "#src/util/disposable.js";
import { removeChildren } from "#src/util/dom.js";
import { Endianness, ENDIANNESS } from "#src/util/endian.js";
import type { ValueOrError } from "#src/util/error.js";
import { vec3, vec4 } from "#src/util/geom.js";
import { parseUint64 } from "#src/util/json.js";
import type { ActionEvent } from "#src/util/keyboard_bindings.js";
import {
  EventActionMap,
  KeyboardEventBinder,
  registerActionListener,
} from "#src/util/keyboard_bindings.js";
import type { DataTypeInterval } from "#src/util/lerp.js";
import * as matrix from "#src/util/matrix.js";
import { MouseEventBinder } from "#src/util/mouse_bindings.js";
import { nearlyEqual } from "#src/util/number.js";
import { numberToStringFixed } from "#src/util/number_to_string.js";
import { formatScaleWithUnitAsString } from "#src/util/si_units.js";
import { NullarySignal, Signal } from "#src/util/signal.js";
import * as vector from "#src/util/vector.js";
import type { AccordionState } from "#src/widget/accordion.js";
import { AccordionTab } from "#src/widget/accordion.js";
import { makeAddButton } from "#src/widget/add_button.js";
import { ColorWidget } from "#src/widget/color.js";
import { makeCopyButton } from "#src/widget/copy_button.js";
import { makeDeleteButton } from "#src/widget/delete_button.js";
import type { DependentViewContext } from "#src/widget/dependent_view_widget.js";
import { DependentViewWidget } from "#src/widget/dependent_view_widget.js";
import { makeEyeButton } from "#src/widget/eye_button.js";
import { makeIcon } from "#src/widget/icon.js";
import { makeMoveToButton } from "#src/widget/move_to_button.js";
import { Tab } from "#src/widget/tab_view.js";
import type { VirtualListSource } from "#src/widget/virtual_list.js";
import { VirtualList } from "#src/widget/virtual_list.js";

export class MergedAnnotationStates
  extends RefCounted
  implements WatchableValueInterface<readonly AnnotationLayerState[]>
{
  changed = new NullarySignal();
  isLoadingChanged = new NullarySignal();
  states: Borrowed<AnnotationLayerState>[] = [];
  relationships: string[] = [];
  private loadingCount = 0;

  get value() {
    return this.states;
  }

  get isLoading() {
    return this.loadingCount !== 0;
  }

  markLoading() {
    this.loadingCount++;
    return () => {
      if (--this.loadingCount === 0) {
        this.isLoadingChanged.dispatch();
      }
    };
  }

  private sort() {
    this.states.sort((a, b) => {
      const d = a.sourceIndex - b.sourceIndex;
      if (d !== 0) return d;
      return a.subsourceIndex - b.subsourceIndex;
    });
  }

  private updateRelationships() {
    const newRelationships = new Set<string>();
    for (const state of this.states) {
      for (const relationship of state.source.relationships) {
        newRelationships.add(relationship);
      }
    }
    this.relationships = Array.from(newRelationships);
  }

  add(state: Borrowed<AnnotationLayerState>) {
    this.states.push(state);
    this.sort();
    this.updateRelationships();
    this.changed.dispatch();
    return () => {
      const index = this.states.indexOf(state);
      this.states.splice(index, 1);
      this.updateRelationships();
      this.changed.dispatch();
    };
  }
}

function getCenterPosition(center: Float32Array, annotation: Annotation) {
  switch (annotation.type) {
    case AnnotationType.AXIS_ALIGNED_BOUNDING_BOX:
    case AnnotationType.LINE:
      vector.add(center, annotation.pointA, annotation.pointB);
      vector.scale(center, center, 0.5);
      break;
    case AnnotationType.POLYLINE:
      // Return the first line of the polyline
      vector.add(center, annotation.points[0], annotation.points[1]);
      vector.scale(center, center, 0.5);
      break;
    case AnnotationType.POINT:
      center.set(annotation.point);
      break;
    case AnnotationType.ELLIPSOID:
      center.set(annotation.center);
      break;
  }
}

function setLayerPosition(
  layer: UserLayer,
  chunkTransform: ValueOrError<ChunkTransformParameters>,
  layerPosition: Float32Array,
) {
  if (chunkTransform.error !== undefined) return;
  layer.setLayerPosition(chunkTransform.modelTransform, layerPosition);
}

const moveToAnnotation = (
  layer: UserLayer,
  annotation: Annotation,
  state: AnnotationLayerState,
) => {
  const chunkTransform = state.chunkTransform.value as ChunkTransformParameters;
  const { layerRank } = chunkTransform;
  const chunkPosition = new Float32Array(layerRank);
  const layerPosition = new Float32Array(layerRank);
  getCenterPosition(chunkPosition, annotation);
  matrix.transformPoint(
    layerPosition,
    chunkTransform.chunkToLayerTransform,
    layerRank + 1,
    chunkPosition,
    layerRank,
  );
  setLayerPosition(layer, chunkTransform, layerPosition);
};

function visitTransformedAnnotationGeometry(
  annotation: Annotation,
  chunkTransform: ChunkTransformParameters,
  callback: (layerPosition: Float32Array, isVector: boolean) => void,
) {
  const { layerRank } = chunkTransform;
  const paddedChunkPosition = new Float32Array(layerRank);
  annotationTypeHandlers[annotation.type].visitGeometry(
    annotation,
    (chunkPosition, isVector) => {
      // Rank of "chunk" coordinate space may be less than rank of layer space if the annotations are
      // embedded in a higher-dimensional space.  The extra embedding dimensions always are last and
      // have a coordinate of 0.
      paddedChunkPosition.set(chunkPosition);
      const layerPosition = new Float32Array(layerRank);
      (isVector ? matrix.transformVector : matrix.transformPoint)(
        layerPosition,
        chunkTransform.chunkToLayerTransform,
        layerRank + 1,
        paddedChunkPosition,
        layerRank,
      );
      callback(layerPosition, isVector);
    },
  );
}

interface AnnotationLayerViewAttachedState {
  refCounted: RefCounted;
  annotations: Annotation[];
  idToIndex: Map<AnnotationId, number>;
  listOffset: number;
}

export class AnnotationLayerView extends AccordionTab {
  private previousSelectedState:
    | {
        annotationId: string;
        annotationLayerState: AnnotationLayerState;
        pin: boolean;
      }
    | undefined = undefined;
  private previousHoverId: string | undefined = undefined;
  private previousHoverAnnotationLayerState: AnnotationLayerState | undefined =
    undefined;

  private virtualListSource: VirtualListSource = {
    length: 0,
    render: (index: number) => this.render(index),
    changed: new Signal<(splices: ArraySpliceOp[]) => void>(),
  };
  private virtualList = new VirtualList({
    source: this.virtualListSource,
    horizontalScroll: true,
  });
  private listElements: {
    state: AnnotationLayerState;
    annotation: Annotation;
  }[] = [];
  private updated = false;
  private mutableControls = document.createElement("div");
  private navRow = document.createElement("div");
  private headerControls = document.createElement("div");
  private headerRow = document.createElement("div");
  private listHeader = document.createElement("div");
  private listContainer = document.createElement("div");

  get annotationStates() {
    return this.layer.annotationStates;
  }

  private attachedAnnotationStates = new Map<
    AnnotationLayerState,
    AnnotationLayerViewAttachedState
  >();

  private updateAttachedAnnotationLayerStates() {
    const states = this.annotationStates.states;
    const { attachedAnnotationStates } = this;
    const newAttachedAnnotationStates = new Map<
      AnnotationLayerState,
      AnnotationLayerViewAttachedState
    >();
    for (const [state, info] of attachedAnnotationStates) {
      if (!states.includes(state)) {
        attachedAnnotationStates.delete(state);
        info.refCounted.dispose();
      }
    }
    for (const state of states) {
      const info = attachedAnnotationStates.get(state);
      if (info !== undefined) {
        newAttachedAnnotationStates.set(state, info);
        continue;
      }
      const source = state.source;
      const refCounted = new RefCounted();
      if (source instanceof AnnotationSource) {
        refCounted.registerDisposer(
          source.childAdded.add((annotation) =>
            this.addAnnotationElement(annotation, state),
          ),
        );
        refCounted.registerDisposer(
          source.childUpdated.add((annotation) =>
            this.updateAnnotationElement(annotation, state),
          ),
        );
        refCounted.registerDisposer(
          source.childDeleted.add((annotationId) =>
            this.deleteAnnotationElement(annotationId, state),
          ),
        );
        refCounted.registerDisposer(
          source.childrenReordered.add(this.forceUpdateView),
        );
      } else if (source instanceof MultiscaleAnnotationSource) {
        // Non-local source: the list can show the currently-loaded (rendered)
        // annotations when the user opts in.  Rebuild (debounced) as the set of
        // loaded chunks changes, but only while the toggle is on and visible.
        const debouncedRefresh = animationFrameDebounce(() => {
          if (this.visible && this.layer.listLoadedAnnotations.value) {
            this.forceUpdateView();
          }
        });
        refCounted.registerDisposer(
          source.chunkManager.chunkQueueManager.visibleChunksChanged.add(
            debouncedRefresh,
          ),
        );
        refCounted.registerDisposer(debouncedRefresh.cancel);
      }
      refCounted.registerDisposer(
        state.transform.changed.add(this.forceUpdateView),
      );
      refCounted.registerDisposer(
        source.properties.changed.add(() => {
          ++this.curColumnConfigGeneration;
          this.forceUpdateView();
        }),
      );
      newAttachedAnnotationStates.set(state, {
        refCounted,
        annotations: [],
        idToIndex: new Map(),
        listOffset: 0,
      });
    }
    this.attachedAnnotationStates = newAttachedAnnotationStates;
    attachedAnnotationStates.clear();
    this.updateListLoadedAnnotationsToggleVisibility();
    this.updateCoordinateSpace();
    this.forceUpdateView();
  }

  private forceUpdateView = () => {
    this.updated = false;
    this.updateView();
  };

  private globalDimensionIndices: number[] = [];
  private localDimensionIndices: number[] = [];
  private shownGlobalDimensionIndices: number[] = [];
  private shownLocalDimensionIndices: number[] = [];
  private curCoordinateSpaceGeneration = -1;
  private prevCoordinateSpaceGeneration = -1;
  private columnWidths: number[] = [];
  private gridTemplate = "";
  // Property column state
  private shownPropertyIds = new Set<string>();
  private sortState: { propertyId: string; order: "asc" | "desc" } | undefined =
    undefined;
  private curColumnConfigGeneration = 0;
  private prevColumnConfigGeneration = -1;
  private numDimColumns = 0;
  private shownColumns: readonly AnnotationListColumn[] = [];
  private idToFlatIndex = new Map<string, number>();
  private annotationQueryText = new WatchableValue<string>("");
  private queryInput!: HTMLInputElement;
  private annotationNumericalConstraints: NumericalPropertyConstraint[] = [];
  private annotationEnumConstraints: AnnotationEnumConstraint[] = [];
  private annotationBoolConstraints: AnnotationBoolConstraint[] = [];
  private annotationQueryResult = new WatchableValue<
    AnnotationQueryResult | undefined
  >(undefined);
  private annotationQueryItems: AnnotationQueryItem[] = [];
  private annotationQuerySchema: AnnotationQuerySchema =
    buildAnnotationQuerySchema([]);
  private annotationQuerySchemaKey = "";
  private coordDimNames: string[] = [];
  private derivedAnalysis: DerivedAnalysisResult | undefined;
  private queryStatistics = createPropertyListStatisticsShell();
  private queryStatisticsElement = this.queryStatistics.count;
  private categoricalSummaryContainer = document.createElement("div");
  private typeSummaryContainer = document.createElement("div");
  private numericalSummaryContainer = document.createElement("div");
  private derivedSummaryContainer = document.createElement("div");
  private derivedWarningElement = document.createElement("div");
  private loadedNoticeElement = document.createElement("div");
  private listLoadedAnnotationsLabel = document.createElement("label");
  private loadedAnnotationCounts = {
    shown: 0,
    total: 0,
    totalIsLowerBound: false,
  };
  private numericalPropertiesSummary: NumericalPropertiesSummary | undefined;
  private numericalDataSource: NumericalSummaryDataSource | undefined;
  private numericalBoundsInitialized = false;
  private columnDropdown: HTMLElement | undefined;
  private columnDropdownAnchor: HTMLElement | undefined;

  private setPropertyExpanded(id: string, open: boolean) {
    const expanded = this.layer.annotationListExpandedProperties;
    if (expanded.value.includes(id) === open) return;
    expanded.value = open
      ? [...expanded.value, id]
      : expanded.value.filter((propertyId) => propertyId !== id);
  }

  private closeColumnDropdown = () => {
    this.columnDropdown?.remove();
    this.columnDropdown = undefined;
    this.columnDropdownAnchor = undefined;
    document.removeEventListener("pointerdown", this.handleColumnDropdownBlur);
  };

  private handleColumnDropdownBlur = (event: PointerEvent) => {
    const target = event.target;
    if (target instanceof Node && this.columnDropdown?.contains(target)) return;
    if (target instanceof Node && this.columnDropdownAnchor?.contains(target)) {
      return;
    }
    this.closeColumnDropdown();
  };

  private updateListLoadedAnnotationsToggleVisibility() {
    const hasNonLocalSource = this.annotationStates.states.some(
      (state) => !(state.source instanceof AnnotationSource),
    );
    this.listLoadedAnnotationsLabel.style.display = hasNonLocalSource
      ? ""
      : "none";
  }

  private updateListOverflow = () => {
    const { element, scrollContent } = this.virtualList;
    scrollContent.style.minWidth = `${Math.max(
      element.clientWidth,
      this.headerRow.scrollWidth,
    )}px`;
    this.headerRow.style.transform = `translateX(${-element.scrollLeft}px)`;
  };

  private updateCoordinateSpace() {
    const localCoordinateSpace = this.layer.localCoordinateSpace.value;
    const globalCoordinateSpace = this.layer.manager.root.coordinateSpace.value;
    const globalDimensionIndices: number[] = [];
    const localDimensionIndices: number[] = [];
    for (
      let globalDim = 0, globalRank = globalCoordinateSpace.rank;
      globalDim < globalRank;
      ++globalDim
    ) {
      if (
        this.annotationStates.states.some((state) => {
          const transform = state.transform.value;
          if (transform.error !== undefined) return false;
          return transform.globalToRenderLayerDimensions[globalDim] !== -1;
        })
      ) {
        globalDimensionIndices.push(globalDim);
      }
    }
    for (
      let localDim = 0, localRank = localCoordinateSpace.rank;
      localDim < localRank;
      ++localDim
    ) {
      if (
        this.annotationStates.states.some((state) => {
          const transform = state.transform.value;
          if (transform.error !== undefined) return false;
          return transform.localToRenderLayerDimensions[localDim] !== -1;
        })
      ) {
        localDimensionIndices.push(localDim);
      }
    }
    this.localDimensionIndices = localDimensionIndices;
    this.globalDimensionIndices = globalDimensionIndices;
    ++this.curCoordinateSpaceGeneration;
  }

  constructor(
    public layer: Borrowed<UserLayerWithAnnotations>,
    public displayState: AnnotationDisplayState,
    annotationAccordionState: AccordionState,
  ) {
    super(annotationAccordionState);
    this.element.classList.add("neuroglancer-annotation-layer-view");
    this.selectedAnnotationState = makeCachedLazyDerivedWatchableValue(
      (selectionState, pin) => {
        if (selectionState === undefined) return undefined;
        const { layer } = this;
        const layerSelectionState = selectionState.layers.find(
          (s) => s.layer === layer,
        )?.state;
        if (layerSelectionState === undefined) return undefined;
        const { annotationId } = layerSelectionState;
        if (annotationId === undefined) return undefined;
        const annotationLayerState = this.annotationStates.states.find(
          (x) =>
            x.sourceIndex === layerSelectionState.annotationSourceIndex &&
            (layerSelectionState.annotationSubsource === undefined ||
              x.subsourceId === layerSelectionState.annotationSubsource) &&
            (layerSelectionState.annotationSubsubsourceId === undefined ||
              x.subsubsourceId ===
                layerSelectionState.annotationSubsubsourceId),
        );
        if (annotationLayerState === undefined) return undefined;
        return { annotationId, annotationLayerState, pin };
      },
      layer.manager.root.selectionState,
      layer.manager.root.selectionState.pin,
    );

    this.registerDisposer(this.visibility.changed.add(() => this.updateView()));
    this.registerDisposer(
      this.annotationStates.changed.add(() =>
        this.updateAttachedAnnotationLayerStates(),
      ),
    );
    this.headerRow.classList.add("neuroglancer-annotation-list-header");

    const toolbox = document.createElement("div");
    toolbox.className = "neuroglancer-annotation-toolbox";

    layer.initializeAnnotationLayerViewTab(this);

    const annotationColorPickerEnabled = (
      layer.constructor as unknown as UserLayerWithAnnotationsClass
    ).supportColorPickerInAnnotationTab;
    if (annotationColorPickerEnabled) {
      const colorPicker = this.registerDisposer(
        new ColorWidget(this.displayState.color),
      );
      colorPicker.element.title = "Change annotation display color";
      this.registerDisposer(
        new ElementVisibilityFromTrackableBoolean(
          makeCachedLazyDerivedWatchableValue(
            (shader) => shader.match(/\bdefaultColor\b/) !== null,
            displayState.shaderControls.processedFragmentMain,
          ),
          colorPicker.element,
        ),
      );
      toolbox.appendChild(colorPicker.element);
    }

    const { mutableControls } = this;
    const pointButton = makeIcon({
      text: annotationTypeHandlers[AnnotationType.POINT].icon,
      title: "Annotate point",
      onClick: () => {
        this.layer.tool.value = new PlacePointTool(this.layer, {});
      },
    });
    mutableControls.appendChild(pointButton);

    const boundingBoxButton = makeIcon({
      text: annotationTypeHandlers[AnnotationType.AXIS_ALIGNED_BOUNDING_BOX]
        .icon,
      title: "Annotate bounding box",
      onClick: () => {
        this.layer.tool.value = new PlaceBoundingBoxTool(this.layer, {});
      },
    });
    mutableControls.appendChild(boundingBoxButton);

    const lineButton = makeIcon({
      text: annotationTypeHandlers[AnnotationType.LINE].icon,
      title: "Annotate line",
      onClick: () => {
        this.layer.tool.value = new PlaceLineTool(this.layer, {});
      },
    });
    mutableControls.appendChild(lineButton);

    const ellipsoidButton = makeIcon({
      text: annotationTypeHandlers[AnnotationType.ELLIPSOID].icon,
      title: "Annotate ellipsoid",
      onClick: () => {
        this.layer.tool.value = new PlaceEllipsoidTool(this.layer, {});
      },
    });
    mutableControls.appendChild(ellipsoidButton);

    const polylineButton = makeIcon({
      text: annotationTypeHandlers[AnnotationType.POLYLINE].icon,
      title: "Annotate polyline",
      onClick: () => {
        this.layer.tool.value = new PlacePolylineTool(this.layer, {});
      },
    });
    mutableControls.appendChild(polylineButton);

    const helpIcon = makeIcon({
      title:
        "The left icons allow you to select the type of the annotation. Color and other display settings are available in the 'Rendering' tab. Click for documentation.",
      svg: svg_help,
      href: "https://neuroglancer-docs.web.app/user-guide/annotations.html",
    });
    helpIcon.style.marginLeft = "auto";
    mutableControls.appendChild(helpIcon);

    toolbox.appendChild(mutableControls);

    const { navRow } = this;
    navRow.className = "neuroglancer-annotation-nav-toolbar";
    navRow.appendChild(
      makeToolButton(this, layer.toolBinder, {
        toolJson: SELECT_PREVIOUS_ANNOTATION_TOOL_ID,
        label: "\u25c0 Prev",
        title: "Select previous annotation (click to bind key)",
      }),
    );
    navRow.appendChild(
      makeToolButton(this, layer.toolBinder, {
        toolJson: SELECT_NEXT_ANNOTATION_TOOL_ID,
        label: "Next \u25b6",
        title: "Select next annotation (click to bind key)",
      }),
    );
    const listToolbar = document.createElement("div");
    listToolbar.classList.add("neuroglancer-annotation-list-toolbar");
    listToolbar.append(navRow, this.headerControls);
    toolbox.appendChild(listToolbar);
    this.appendChild(toolbox, ANNOTATION_SECTION_JSON_KEY);
    {
      const checkbox = this.registerDisposer(
        new TrackableBooleanCheckbox(this.layer.listLoadedAnnotations),
      );
      const label = this.listLoadedAnnotationsLabel;
      label.appendChild(document.createTextNode("List rendered annotations"));
      label.title =
        "Shows currently-rendered annotations from non-local sources by decoding loaded chunk data.";
      label.appendChild(checkbox.element);
      label.style.display = "none";
      this.appendChild(label, ANNOTATION_SECTION_JSON_KEY);
    }
    // Query input
    const queryInput = (this.queryInput = createPropertyListQueryInput({
      placeholder:
        "Filter: text, /regexp/, #bool, prop=#option, prop<N, <sort, |col",
    }));
    const queryInputContainer = createPropertyListQueryContainer(queryInput);
    this.appendChild(queryInputContainer, FILTER_SECTION_JSON_KEY);

    this.queryStatisticsElement.classList.add(
      "neuroglancer-property-list-status",
    );
    const annotationHeader = this.sections
      .find((section) => section.jsonKey === ANNOTATION_SECTION_JSON_KEY)!
      .header.querySelector(".neuroglancer-accordion-header-text")!;
    annotationHeader.append(" ", this.queryStatisticsElement);
    this.queryStatistics.content.classList.add(
      "neuroglancer-annotation-filter-results",
    );
    this.registerDisposer(
      this.layer.annotationListExpandedProperties.changed.add(() => {
        const expanded = new Set(
          this.layer.annotationListExpandedProperties.value,
        );
        for (const details of this.queryStatistics.content.querySelectorAll<HTMLDetailsElement>(
          "details.neuroglancer-property-summary-property",
        )) {
          details.open = expanded.has(details.dataset.propertyId!);
        }
      }),
    );
    this.registerEventListener(
      this.queryStatistics.content,
      "click",
      (event) => {
        if (!(event instanceof MouseEvent) || !event.shiftKey) return;
        if (!(event.target instanceof Element)) return;
        const property = event.target.closest("summary")?.parentElement;
        if (
          !(property instanceof HTMLDetailsElement) ||
          !property.classList.contains("neuroglancer-property-summary-property")
        ) {
          return;
        }
        event.preventDefault();
        const open = !property.open;
        const expanded = new Set(
          this.layer.annotationListExpandedProperties.value,
        );
        for (const details of this.queryStatistics.content.querySelectorAll<HTMLDetailsElement>(
          "details.neuroglancer-property-summary-property",
        )) {
          details.open = open;
          const propertyId = details.dataset.propertyId;
          if (propertyId !== undefined) {
            if (open) expanded.add(propertyId);
            else expanded.delete(propertyId);
          }
        }
        this.layer.annotationListExpandedProperties.value = [...expanded];
      },
    );
    this.categoricalSummaryContainer.style.display = "none";
    this.numericalSummaryContainer.style.display = "none";
    this.derivedSummaryContainer.style.display = "none";
    this.derivedWarningElement.classList.add(
      "neuroglancer-annotation-derived-warning",
    );
    this.derivedWarningElement.textContent = "⚠ measurements unavailable";
    this.derivedWarningElement.style.display = "none";
    this.loadedNoticeElement.classList.add(
      "neuroglancer-annotation-loaded-notice",
    );
    this.loadedNoticeElement.style.display = "none";
    const propertiesHeader = document.createElement("div");
    propertiesHeader.classList.add("neuroglancer-annotation-properties-header");
    propertiesHeader.textContent = "Properties";
    const hideDerivedLabel = document.createElement("label");
    hideDerivedLabel.classList.add(
      "neuroglancer-annotation-hide-derived-properties",
    );
    const hideDerivedCheckbox = this.registerDisposer(
      new TrackableBooleanCheckbox(
        this.layer.annotationListHideDerivedProperties,
      ),
    ).element;
    hideDerivedLabel.append(hideDerivedCheckbox, "Hide derived properties");
    this.derivedSummaryContainer.hidden =
      this.layer.annotationListHideDerivedProperties.value;
    this.registerDisposer(
      this.layer.annotationListHideDerivedProperties.changed.add(() => {
        this.derivedSummaryContainer.hidden =
          this.layer.annotationListHideDerivedProperties.value;
      }),
    );
    const showUnavailableLabel = document.createElement("label");
    showUnavailableLabel.classList.add(
      "neuroglancer-annotation-show-unavailable-options",
    );
    const showUnavailableCheckbox = this.registerDisposer(
      new TrackableBooleanCheckbox(
        this.layer.annotationListShowUnavailableOptions,
      ),
    ).element;
    showUnavailableLabel.append(
      showUnavailableCheckbox,
      "Show unavailable options",
    );
    this.registerDisposer(
      this.layer.annotationListShowUnavailableOptions.changed.add(() => {
        const result = this.annotationQueryResult.value;
        if (result !== undefined) this.updateQueryStatistics(result);
      }),
    );
    propertiesHeader.append(hideDerivedLabel, showUnavailableLabel);
    this.queryStatistics.content.append(
      propertiesHeader,
      this.typeSummaryContainer,
      this.numericalSummaryContainer,
      this.categoricalSummaryContainer,
      this.derivedSummaryContainer,
      this.derivedWarningElement,
      this.loadedNoticeElement,
    );
    this.appendChild(this.queryStatistics.root, FILTER_SECTION_JSON_KEY);

    const debouncedQuery = this.registerCancellable(
      debounce(() => {
        this.forceUpdateView();
      }, 200),
    );
    queryInput.addEventListener("input", () => {
      this.annotationQueryText.value = queryInput.value;
      debouncedQuery();
    });

    // Ensure NumericalPropertiesSummary is disposed on cleanup.
    this.registerDisposer(() => {
      this.numericalPropertiesSummary?.dispose();
      this.numericalPropertiesSummary = undefined;
    });

    const { virtualList } = this;
    virtualList.element.classList.add("neuroglancer-annotation-list");
    virtualList.scrollContent.style.width = "100%";
    virtualList.header.style.display = "none";
    this.listHeader.classList.add(
      "neuroglancer-annotation-list-header-container",
      "neuroglancer-property-list-header",
    );
    this.headerControls.classList.add(
      "neuroglancer-annotation-column-controls-container",
    );
    this.listHeader.append(this.headerRow);
    const { listContainer } = this;
    listContainer.classList.add("neuroglancer-annotation-list-container");
    listContainer.append(this.listHeader, virtualList.element);
    this.appendChild(listContainer, ANNOTATION_SECTION_JSON_KEY);
    this.registerEventListener(
      virtualList.element,
      "scroll",
      this.updateListOverflow,
    );
    this.registerEventListener(
      this.listHeader,
      "wheel",
      (event) => {
        if (!(event instanceof WheelEvent)) return;
        const delta = event.deltaX || (event.shiftKey ? event.deltaY : 0);
        if (delta === 0) return;
        const scroller = virtualList.element;
        const multiplier =
          event.deltaMode === WheelEvent.DOM_DELTA_LINE
            ? 16
            : event.deltaMode === WheelEvent.DOM_DELTA_PAGE
              ? scroller.clientWidth
              : 1;
        const previousScrollLeft = scroller.scrollLeft;
        scroller.scrollLeft += delta * multiplier;
        if (scroller.scrollLeft === previousScrollLeft) return;
        event.preventDefault();
        event.stopPropagation();
      },
      { passive: false },
    );
    const overflowObserver = new ResizeObserver(this.updateListOverflow);
    overflowObserver.observe(virtualList.element);
    overflowObserver.observe(virtualList.scrollContent);
    overflowObserver.observe(this.headerRow);
    this.registerDisposer(() => overflowObserver.disconnect());
    this.virtualList.element.addEventListener("mouseleave", () => {
      this.displayState.hoverState.value = undefined;
    });

    const bindings = getDefaultAnnotationListBindings();
    this.registerDisposer(
      new MouseEventBinder(this.virtualList.element, bindings),
    );
    this.virtualList.element.title = bindings.describe();
    this.registerDisposer(
      this.displayState.hoverState.changed.add(() => this.updateHoverView()),
    );
    this.registerDisposer(
      this.selectedAnnotationState.changed.add(() =>
        this.updateSelectionView(),
      ),
    );
    this.registerDisposer(
      this.layer.localCoordinateSpace.changed.add(() => {
        this.updateCoordinateSpace();
        this.updateView();
      }),
    );
    this.registerDisposer(
      this.layer.manager.root.coordinateSpace.changed.add(() => {
        this.updateCoordinateSpace();
        this.updateView();
      }),
    );
    // Initialize column/sort/query state from persisted layer values.
    for (const id of this.layer.annotationListShownColumns.value) {
      this.shownPropertyIds.add(id);
    }
    const persistedSort = this.layer.annotationListSortState.value;
    if (persistedSort !== null) {
      this.sortState = persistedSort;
    }
    const persistedQuery = this.layer.annotationListQuery.value;
    if (persistedQuery !== "") {
      this.annotationQueryText.value = persistedQuery;
      this.queryInput.value = persistedQuery;
    }
    // Keep layer.annotationListQuery in sync whenever the text box changes.
    this.registerDisposer(
      this.annotationQueryText.changed.add(() => {
        this.layer.annotationListQuery.value = this.annotationQueryText.value;
      }),
    );
    this.registerDisposer(
      this.layer.listLoadedAnnotations.changed.add(this.forceUpdateView),
    );
    this.updateCoordinateSpace();
    this.updateAttachedAnnotationLayerStates();
    this.updateListLoadedAnnotationsToggleVisibility();
    this.updateSelectionView();
    this.setupListReorder();
    this.registerDisposer(() => {
      this.layer.annotationListOrder = undefined;
    });
    this.registerDisposer(this.closeColumnDropdown);
  }

  private findStateForAnnotationId(
    annotationId: AnnotationId,
  ): AnnotationLayerState | undefined {
    for (const [state, info] of this.attachedAnnotationStates) {
      if (info.idToIndex.has(annotationId)) return state;
    }
    return undefined;
  }

  // Wires alt+left-click-drag on annotation list rows to reorder annotations
  // within a single local annotation source.
  private setupListReorder() {
    const listElement = this.virtualList.element;
    let dragState:
      | {
          sourceId: AnnotationId;
          state: AnnotationLayerState;
          sourceRow: HTMLElement;
          dropRow: HTMLElement | undefined;
          dropPlacement: "before" | "after" | undefined;
        }
      | undefined;

    const clearDropTarget = () => {
      if (dragState?.dropRow !== undefined) {
        dragState.dropRow.classList.remove(
          "neuroglancer-annotation-drop-before",
          "neuroglancer-annotation-drop-after",
        );
        dragState.dropRow = undefined;
        dragState.dropPlacement = undefined;
      }
    };

    const finish = (commit: boolean) => {
      if (dragState === undefined) return;
      const { sourceId, state, sourceRow, dropRow, dropPlacement } = dragState;
      sourceRow.classList.remove("neuroglancer-annotation-dragging");
      listElement.classList.remove("neuroglancer-annotation-list-dragging");
      clearDropTarget();
      document.removeEventListener("mousemove", onMouseMove, true);
      document.removeEventListener("mouseup", onMouseUp, true);
      document.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("blur", onBlur, true);
      dragState = undefined;
      if (!commit || dropRow === undefined || dropPlacement === undefined) {
        return;
      }
      const targetId = dropRow.dataset.annotationId;
      if (targetId === undefined || targetId === sourceId) return;
      const { source } = state;
      if (!(source instanceof AnnotationSource)) return;
      source.reorder(sourceId, targetId, dropPlacement);
    };

    const onMouseMove = (event: MouseEvent) => {
      if (dragState === undefined) return;
      const eventTarget = event.target;
      const target =
        eventTarget instanceof Element
          ? (eventTarget.closest(
              ".neuroglancer-annotation-list-entry",
            ) as HTMLElement | null)
          : null;
      if (
        target === null ||
        target === dragState.sourceRow ||
        target.dataset.annotationId === undefined
      ) {
        clearDropTarget();
        return;
      }
      // Only allow drops within the same annotation source.
      const targetState = this.findStateForAnnotationId(
        target.dataset.annotationId,
      );
      if (targetState !== dragState.state) {
        clearDropTarget();
        return;
      }
      const rect = target.getBoundingClientRect();
      const placement: "before" | "after" =
        event.clientY < rect.top + rect.height / 2 ? "before" : "after";
      if (
        dragState.dropRow === target &&
        dragState.dropPlacement === placement
      ) {
        return;
      }
      clearDropTarget();
      target.classList.add(
        placement === "before"
          ? "neuroglancer-annotation-drop-before"
          : "neuroglancer-annotation-drop-after",
      );
      dragState.dropRow = target;
      dragState.dropPlacement = placement;
    };

    const onMouseUp = (event: MouseEvent) => {
      if (event.button !== 0) return;
      finish(true);
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        finish(false);
      }
    };

    const onBlur = () => {
      finish(false);
    };

    const onReorderStart = (event: ActionEvent<MouseEvent>) => {
      const row = (event.detail.target as HTMLElement | null)?.closest(
        ".neuroglancer-annotation-list-entry",
      ) as HTMLElement | null;
      if (row === null) return;
      const sourceId = row.dataset.annotationId;
      if (sourceId === undefined) return;
      const state = this.findStateForAnnotationId(sourceId);
      if (state === undefined) return;
      if (
        !(state.source instanceof AnnotationSource) ||
        state.source.readonly
      ) {
        return;
      }
      row.classList.add("neuroglancer-annotation-dragging");
      listElement.classList.add("neuroglancer-annotation-list-dragging");
      dragState = {
        sourceId,
        state,
        sourceRow: row,
        dropRow: undefined,
        dropPlacement: undefined,
      };
      document.addEventListener("mousemove", onMouseMove, true);
      document.addEventListener("mouseup", onMouseUp, true);
      document.addEventListener("keydown", onKeyDown, true);
      window.addEventListener("blur", onBlur, true);
    };

    const unregister = registerActionListener<MouseEvent>(
      listElement,
      "reorder-annotation",
      onReorderStart,
    );
    this.registerDisposer(() => {
      finish(false);
      unregister();
    });
  }

  private getRenderedAnnotationListElement(
    state: AnnotationLayerState,
    id: AnnotationId,
    scrollIntoView = false,
  ): HTMLElement | undefined {
    if (this.idToFlatIndex.size > 0) {
      const listIndex = this.idToFlatIndex.get(id);
      if (listIndex === undefined) return undefined;
      if (scrollIntoView) this.virtualList.scrollItemIntoView(listIndex);
      return this.virtualList.getItemElement(listIndex);
    }
    const attached = this.attachedAnnotationStates.get(state);
    if (attached === undefined) return undefined;
    const index = attached.idToIndex.get(id);
    if (index === undefined) return undefined;
    const listIndex = attached.listOffset + index;
    if (scrollIntoView) {
      this.virtualList.scrollItemIntoView(listIndex);
    }
    return this.virtualList.getItemElement(listIndex);
  }

  private clearSelectionClass() {
    const { previousSelectedState: state } = this;
    if (state === undefined) return;
    this.previousSelectedState = undefined;
    const element = this.getRenderedAnnotationListElement(
      state.annotationLayerState,
      state.annotationId,
    );
    if (element !== undefined) {
      element.classList.remove("neuroglancer-annotation-selected");
    }
  }

  private clearHoverClass() {
    const { previousHoverId, previousHoverAnnotationLayerState } = this;
    if (previousHoverAnnotationLayerState !== undefined) {
      this.previousHoverAnnotationLayerState = undefined;
      this.previousHoverId = undefined;
      const element = this.getRenderedAnnotationListElement(
        previousHoverAnnotationLayerState,
        previousHoverId!,
      );
      if (element !== undefined) {
        element.classList.remove("neuroglancer-annotation-hover");
      }
    }
  }

  private selectedAnnotationState;

  private updateSelectionView() {
    const selectionState = this.selectedAnnotationState.value;
    const { previousSelectedState } = this;
    if (
      previousSelectedState === selectionState ||
      (previousSelectedState !== undefined &&
        selectionState !== undefined &&
        previousSelectedState.annotationId === selectionState.annotationId &&
        previousSelectedState.annotationLayerState ===
          selectionState.annotationLayerState &&
        previousSelectedState.pin === selectionState.pin)
    ) {
      return;
    }
    this.clearSelectionClass();
    this.previousSelectedState = selectionState;
    if (selectionState === undefined) return;
    const element = this.getRenderedAnnotationListElement(
      selectionState.annotationLayerState,
      selectionState.annotationId,
      /*scrollIntoView=*/ selectionState.pin,
    );
    if (element !== undefined) {
      element.classList.add("neuroglancer-annotation-selected");
    }
  }

  private updateHoverView() {
    const selectedValue = this.displayState.hoverState.value;
    let newHoverId: string | undefined;
    let newAnnotationLayerState: AnnotationLayerState | undefined;
    if (selectedValue !== undefined) {
      newHoverId = selectedValue.id;
      newAnnotationLayerState = selectedValue.annotationLayerState;
    }
    const { previousHoverId, previousHoverAnnotationLayerState } = this;
    if (
      newHoverId === previousHoverId &&
      newAnnotationLayerState === previousHoverAnnotationLayerState
    ) {
      return;
    }
    this.clearHoverClass();
    this.previousHoverId = newHoverId;
    this.previousHoverAnnotationLayerState = newAnnotationLayerState;
    if (newHoverId === undefined) return;
    const element = this.getRenderedAnnotationListElement(
      newAnnotationLayerState!,
      newHoverId,
    );
    if (element === undefined) return;
    element.classList.add("neuroglancer-annotation-hover");
  }

  private render(index: number) {
    const { annotation, state } = this.listElements[index];
    const {
      layer,
      gridTemplate,
      shownGlobalDimensionIndices,
      shownLocalDimensionIndices,
      shownColumns,
      numDimColumns,
    } = this;
    // Fill per-annotation derived values into the (shared) column descriptors.
    const derivedValues = this.derivedAnalysis?.valuesByAnnotationId.get(
      annotation.id,
    );
    const columns = shownColumns.map((c) =>
      c.baseUnit !== undefined
        ? { ...c, derivedValue: derivedValues?.get(c.identifier) }
        : c,
    );
    const [element, elementColumnWidths] = makeAnnotationListElement(
      layer,
      annotation,
      state,
      gridTemplate,
      shownGlobalDimensionIndices,
      shownLocalDimensionIndices,
      columns.length > 0
        ? { columns, dimColumnCount: numDimColumns }
        : undefined,
      this.layer.annotationListTypeColumnVisible.value,
    );
    for (const [column, width] of elementColumnWidths.entries()) {
      this.setColumnWidth(column, width);
    }
    const selectionState = this.selectedAnnotationState.value;
    if (
      selectionState !== undefined &&
      selectionState.annotationLayerState === state &&
      selectionState.annotationId === annotation.id
    ) {
      element.classList.add("neuroglancer-annotation-selected");
    }
    return element;
  }

  private setColumnWidth(column: number, width: number) {
    // Padding
    width += 2;
    const { columnWidths } = this;
    if (columnWidths[column] > width) {
      // False if `columnWidths[column] === undefined`.
      return;
    }
    columnWidths[column] = width;
    this.element.style.setProperty(
      `--neuroglancer-column-${column}-width`,
      `${width}ch`,
    );
  }

  private getAllPropertySpecs(): AnnotationPropertySpec[] {
    const seen = new Set<string>();
    const result: AnnotationPropertySpec[] = [];
    for (const [state] of this.attachedAnnotationStates) {
      for (const prop of state.source.properties.value) {
        if (
          !seen.has(prop.identifier) &&
          prop.type !== "rgb" &&
          prop.type !== "rgba"
        ) {
          seen.add(prop.identifier);
          result.push(prop);
        }
      }
    }
    return result;
  }

  private togglePropertyColumn(fieldId: string) {
    const { shownPropertyIds } = this;
    if (shownPropertyIds.has(fieldId)) {
      shownPropertyIds.delete(fieldId);
      if (this.sortState?.propertyId === fieldId) {
        this.sortState = undefined;
        this.layer.annotationListSortState.value = null;
      }
    } else {
      shownPropertyIds.add(fieldId);
    }
    this.layer.annotationListShownColumns.value = [...shownPropertyIds];
    ++this.curColumnConfigGeneration;
    this.forceUpdateView();
  }

  private toggleTypeColumn() {
    const visible = !this.layer.annotationListTypeColumnVisible.value;
    this.layer.annotationListTypeColumnVisible.value = visible;
    if (!visible && this.sortState?.propertyId === "type") {
      this.sortState = undefined;
      this.layer.annotationListSortState.value = null;
    }
    ++this.curColumnConfigGeneration;
    this.forceUpdateView();
  }

  private getCoordinateColumnId(kind: "global" | "local", name: string) {
    return `${kind}:${name}`;
  }

  private setCoordinateColumnVisible(
    kind: "global" | "local",
    name: string,
    visible: boolean,
  ) {
    const id = this.getCoordinateColumnId(kind, name);
    const hidden = new Set(this.layer.annotationListHiddenCoordinates.value);
    if (visible) {
      hidden.delete(id);
    } else {
      hidden.add(id);
      if (this.sortState?.propertyId === name) {
        this.sortState = undefined;
        this.layer.annotationListSortState.value = null;
      }
    }
    this.layer.annotationListHiddenCoordinates.value = [...hidden];
    ++this.curColumnConfigGeneration;
    this.forceUpdateView();
  }

  private getColumnVisibilityOptions() {
    const result: {
      group: string;
      label: string;
      visible: () => boolean;
      toggle: () => void;
    }[] = [
      {
        group: "Annotation",
        label: "Descriptions",
        visible: () => this.layer.annotationListDescriptionsVisible.value,
        toggle: () => {
          this.layer.annotationListDescriptionsVisible.value =
            !this.layer.annotationListDescriptionsVisible.value;
          this.forceUpdateView();
        },
      },
      {
        group: "Annotation",
        label: "Type",
        visible: () => this.layer.annotationListTypeColumnVisible.value,
        toggle: () => this.toggleTypeColumn(),
      },
    ];
    const addCoordinates = (
      kind: "global" | "local",
      coordinateSpace: CoordinateSpace,
      indices: readonly number[],
    ) => {
      for (const index of indices) {
        const name = coordinateSpace.names[index];
        result.push({
          group: "Coordinates",
          label: kind === "global" ? name : `${name} (local)`,
          visible: () =>
            !this.layer.annotationListHiddenCoordinates.value.includes(
              this.getCoordinateColumnId(kind, name),
            ),
          toggle: () =>
            this.setCoordinateColumnVisible(
              kind,
              name,
              this.layer.annotationListHiddenCoordinates.value.includes(
                this.getCoordinateColumnId(kind, name),
              ),
            ),
        });
      }
    };
    addCoordinates(
      "global",
      this.layer.manager.root.coordinateSpace.value,
      this.globalDimensionIndices,
    );
    addCoordinates(
      "local",
      this.layer.localCoordinateSpace.value,
      this.localDimensionIndices,
    );
    const availableProperties = new Map<string, string>();
    for (const property of this.getAllPropertySpecs()) {
      availableProperties.set(property.identifier, property.identifier);
    }
    for (const property of this.derivedAnalysis?.schemas ?? []) {
      availableProperties.set(
        property.identifier,
        `${property.identifier} (${prettyUnit(property.baseUnit ?? "")})`,
      );
    }
    for (const [identifier, label] of availableProperties) {
      result.push({
        group: "Properties",
        label,
        visible: () => this.shownPropertyIds.has(identifier),
        toggle: () => this.togglePropertyColumn(identifier),
      });
    }
    return result;
  }

  private toggleColumnDropdown(anchor: HTMLElement) {
    if (this.columnDropdown !== undefined) {
      this.closeColumnDropdown();
      return;
    }
    const dropdown = document.createElement("div");
    dropdown.classList.add("neuroglancer-annotation-column-dropdown");
    dropdown.setAttribute("role", "menu");
    let previousGroup: string | undefined;
    for (const option of this.getColumnVisibilityOptions()) {
      if (option.group !== previousGroup) {
        const group = document.createElement("div");
        group.classList.add("neuroglancer-annotation-column-dropdown-header");
        group.textContent = option.group;
        dropdown.appendChild(group);
        previousGroup = option.group;
      }
      const element = document.createElement("div");
      element.classList.add("neuroglancer-annotation-column-dropdown-option");
      element.setAttribute("role", "menuitemcheckbox");
      element.tabIndex = 0;
      const label = document.createElement("span");
      label.textContent = option.label;
      const eyeButton = makeEyeButton();
      eyeButton.classList.add("neuroglancer-annotation-column-visibility");
      element.append(label, eyeButton);
      const updateVisibility = () => {
        const visible = option.visible();
        eyeButton.classList.toggle("neuroglancer-visible", visible);
        eyeButton.title = visible
          ? `Hide ${option.label}`
          : `Show ${option.label}`;
        element.setAttribute("aria-checked", String(visible));
      };
      const toggle = () => {
        option.toggle();
        updateVisibility();
      };
      element.addEventListener("click", toggle);
      element.addEventListener("keydown", (event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        toggle();
      });
      updateVisibility();
      dropdown.appendChild(element);
    }
    document.body.appendChild(dropdown);
    const anchorRect = anchor.getBoundingClientRect();
    const { clientHeight, clientWidth } = document.documentElement;
    dropdown.style.top = `${anchorRect.bottom}px`;
    dropdown.style.right = `${clientWidth - anchorRect.right}px`;
    dropdown.style.width = "";
    dropdown.style.maxHeight = `${Math.max(
      0,
      Math.min(300, clientHeight - anchorRect.bottom - 6),
    )}px`;
    dropdown.style.maxWidth = "min(320px, calc(100vw - 12px))";
    this.columnDropdown = dropdown;
    this.columnDropdownAnchor = anchor;
    document.addEventListener("pointerdown", this.handleColumnDropdownBlur);
  }

  private makeColumnControls() {
    const controls = document.createElement("div");
    controls.classList.add("neuroglancer-annotation-column-controls");
    const visibilityButton = makeEyeButton({
      title: "Choose annotation list columns",
      onClick: () => this.toggleColumnDropdown(visibilityButton),
    });
    visibilityButton.classList.add("neuroglancer-visible");
    if (this.columnDropdown !== undefined) {
      this.columnDropdownAnchor = visibilityButton;
    }
    controls.appendChild(visibilityButton);
    return controls;
  }

  private getSortDirection(
    fieldId: string,
  ): PropertyListSortDirection | undefined {
    if (this.sortState?.propertyId !== fieldId) return undefined;
    return this.sortState.order === "asc" ? "ascending" : "descending";
  }

  private setSortDirection(
    fieldId: string,
    direction: PropertyListSortDirection | undefined,
  ) {
    this.sortState =
      direction === undefined
        ? undefined
        : {
            propertyId: fieldId,
            order: direction === "ascending" ? "asc" : "desc",
          };
    this.layer.annotationListSortState.value = this.sortState ?? null;
    this.writeCurrentStateToQueryText({
      sortBy:
        direction === undefined
          ? []
          : [
              {
                fieldId,
                order: direction === "ascending" ? "<" : ">",
              },
            ],
    });
    ++this.curColumnConfigGeneration;
    this.forceUpdateView();
  }

  private bindSortControl(label: HTMLElement, fieldId: string) {
    return bindPropertyListSortControl({
      label,
      fieldId,
      allowClear: true,
      getDirection: () => this.getSortDirection(fieldId),
      onChange: (direction) => this.setSortDirection(fieldId, direction),
    });
  }

  private createPropertyColumnHeader(
    identifier: string,
    label: string = identifier,
    description?: string,
  ): HTMLDivElement {
    const header = document.createElement("div");
    header.classList.add("neuroglancer-annotation-property-header");
    const name = document.createElement("span");
    name.classList.add("neuroglancer-annotation-property-header-name");
    name.textContent = label;
    if (description) name.title = description;
    header.appendChild(name);
    this.bindSortControl(header, identifier);
    return header;
  }

  private rebuildNumericalSummary(declaredPropertyIds: ReadonlySet<string>) {
    this.numericalPropertiesSummary?.dispose();
    this.numericalPropertiesSummary = undefined;
    removeChildren(this.numericalSummaryContainer);
    removeChildren(this.derivedSummaryContainer);
    this.derivedSummaryContainer.style.display = "none";
    if (this.annotationQuerySchema.numericProps.length === 0) {
      this.numericalSummaryContainer.style.display = "none";
      this.updateStatisticsVisibility();
      return;
    }
    const dataSource = makeAnnotationNumericalDataSource(
      this.annotationQuerySchema,
      () => this.annotationQueryItems,
    );
    this.numericalDataSource = dataSource;
    this.numericalBoundsInitialized = false;
    const summary = new NumericalPropertiesSummary(
      dataSource,
      this.annotationQueryResult as unknown as WatchableValueInterface<
        NumericalSummaryQueryResult | undefined
      >,
      this.setNumericalSummaryQuery,
      {
        showColumnToggle: false,
        showSortControl: false,
        showPropertyTypes: false,
        expandableProperties: true,
        retainUnavailableProperties: true,
        isPropertyExpanded: (id) =>
          this.layer.annotationListExpandedProperties.value.includes(id),
        onPropertyToggle: (id, open) => {
          this.setPropertyExpanded(id, open);
        },
      },
    );
    this.numericalPropertiesSummary = summary;
    if (summary.listElement !== undefined) {
      this.numericalSummaryContainer.appendChild(summary.listElement);
      for (const property of summary.properties) {
        if (!declaredPropertyIds.has(property.property.id)) {
          this.derivedSummaryContainer.appendChild(property.element);
        }
      }
      this.numericalSummaryContainer.style.display =
        summary.listElement.childElementCount === 0 ? "none" : "";
      this.derivedSummaryContainer.style.display =
        this.derivedSummaryContainer.childElementCount === 0 ? "none" : "";
    }
    this.updateStatisticsVisibility();
  }

  private updateDerivedWarning(warning: string | undefined) {
    const el = this.derivedWarningElement;
    if (warning === undefined) {
      el.style.display = "none";
      el.title = "";
    } else {
      el.style.display = "";
      el.title = warning;
    }
    this.updateStatisticsVisibility();
  }

  private updateStatisticsVisibility() {
    const visible = [
      this.typeSummaryContainer,
      this.categoricalSummaryContainer,
      this.numericalSummaryContainer,
      this.derivedSummaryContainer,
      this.derivedWarningElement,
      this.loadedNoticeElement,
    ].some((element) => element.style.display !== "none");
    this.queryStatistics.setVisible(visible);
  }

  private syncNumericalBounds() {
    const { numericalDataSource, numericalPropertiesSummary } = this;
    if (!numericalDataSource || !numericalPropertiesSummary) return;
    const items = this.annotationQueryItems;
    const { properties } = numericalDataSource;
    const windowWatchable = numericalPropertiesSummary.bounds.window;
    let windowUpdated = false;
    for (let i = 0; i < properties.length; i++) {
      const prop = properties[i];
      let min = Infinity;
      let max = -Infinity;
      for (const item of items) {
        const v = item.values.get(prop.id);
        if (typeof v === "number" && !Number.isNaN(v)) {
          if (v < min) min = v;
          if (v > max) max = v;
        }
      }
      if (!isFinite(min) || !isFinite(max)) continue;
      const newBounds = [min, max] as [number, number];
      prop.bounds = newBounds;
      // Keep schema bounds in sync so parseAnnotationQuery accepts constraint
      // values within the actual data range (not the initial [0,1] default).
      const schemaProp = this.annotationQuerySchema.numericProps[i];
      if (schemaProp !== undefined) {
        schemaProp.bounds = newBounds as DataTypeInterval;
      }
      if (!this.numericalBoundsInitialized) {
        windowWatchable.value[i] = newBounds;
        windowUpdated = true;
      }
    }
    if (!this.numericalBoundsInitialized && windowUpdated) {
      this.numericalBoundsInitialized = true;
      windowWatchable.changed.dispatch();
    }
  }

  /**
   * Write the effective filter/sort state back to the text query box so GUI
   * interactions are visible to the user (mirrors segment-properties behaviour).
   * `overrides` replaces specific fields; all others come from the last result's
   * query (preserving prefix/regexp and any already-written constraints).
   */
  private writeCurrentStateToQueryText(
    overrides: Partial<AnnotationFilterQuery>,
  ) {
    const lastQuery = this.annotationQueryResult.value?.query as
      | AnnotationFilterQuery
      | undefined;
    const q: AnnotationFilterQuery = {
      prefix: lastQuery?.prefix,
      regexp: lastQuery?.regexp,
      numericalConstraints: lastQuery?.numericalConstraints ?? [],
      enumConstraints: lastQuery?.enumConstraints ?? [],
      boolConstraints: lastQuery?.boolConstraints ?? [],
      sortBy: lastQuery?.sortBy ?? [],
      includeColumns: [],
      ...overrides,
    };
    const schemaBoundsMap = new Map(
      this.annotationQuerySchema.numericProps.map((p) => [
        p.identifier,
        p.bounds as [number, number],
      ]),
    );
    const schemaBaseUnitMap = new Map(
      this.annotationQuerySchema.numericProps
        .filter((p) => p.baseUnit !== undefined)
        .map((p) => [p.identifier, p.baseUnit!]),
    );
    const schemaEnumLabelMap = new Map(
      this.annotationQuerySchema.enumProps.map((property) => [
        property.identifier,
        new Map(
          property.enumValues.map((value, index) => [
            value,
            property.enumLabels[index],
          ]),
        ),
      ]),
    );
    const text = unparseAnnotationQuery(
      q,
      schemaBoundsMap,
      schemaBaseUnitMap,
      schemaEnumLabelMap,
    );
    this.queryInput.value = text;
    this.annotationQueryText.value = text;
    // After writing all state into text, the separate GUI constraint arrays are
    // no longer needed — the text parse will reconstruct them in updateView().
    this.annotationNumericalConstraints = [];
    this.annotationEnumConstraints = [];
    this.annotationBoolConstraints = [];
  }

  private setNumericalSummaryQuery = (query: NumericalSummaryQuery) => {
    this.writeCurrentStateToQueryText({
      numericalConstraints: query.numericalConstraints,
      sortBy: query.sortBy,
    });
    // Merge includeColumns: keep non-numeric shown columns, update numeric ones.
    const numericIds = new Set(
      this.annotationQuerySchema.numericProps.map((p) => p.identifier),
    );
    const newShown = new Set<string>();
    for (const id of this.shownPropertyIds) {
      if (!numericIds.has(id)) newShown.add(id);
    }
    for (const id of query.includeColumns) {
      newShown.add(id);
    }
    this.shownPropertyIds = newShown;
    this.layer.annotationListShownColumns.value = [...newShown];
    // Sync sortBy → sortState (first non-index/description sort).
    const firstSort = query.sortBy.find(
      (s) => s.fieldId !== "index" && s.fieldId !== "description",
    );
    this.sortState =
      firstSort !== undefined
        ? {
            propertyId: firstSort.fieldId,
            order: firstSort.order === "<" ? "asc" : "desc",
          }
        : undefined;
    this.layer.annotationListSortState.value = this.sortState ?? null;
    ++this.curColumnConfigGeneration;
    this.forceUpdateView();
  };

  private updateQueryStatistics(result: AnnotationQueryResult) {
    const { queryStatisticsElement } = this;
    removeChildren(queryStatisticsElement);
    const schema = this.annotationQuerySchema;
    queryStatisticsElement.textContent = `(${result.count}/${result.total})`;
    const items = this.annotationQueryItems;
    const indices = result.indices!;
    const availablePropertyIds = new Set<string>();
    for (let resultIndex = 0; resultIndex < indices.length; ++resultIndex) {
      for (const [id, value] of items[indices[resultIndex]].values) {
        if (typeof value === "boolean" || !Number.isNaN(value)) {
          availablePropertyIds.add(id);
        }
      }
    }
    removeChildren(this.typeSummaryContainer);
    const numericalList = this.numericalPropertiesSummary?.listElement;
    if (numericalList !== undefined) {
      for (const summary of this.numericalPropertiesSummary!.properties) {
        const available =
          summary.applicable && availablePropertyIds.has(summary.property.id);
        summary.element.dataset.hidden = String(!available);
      }
    }
    const groups: IncludeExcludeChipGroup[] = [];
    const lastQuery = this.annotationQueryResult.value?.query as
      | AnnotationFilterQuery
      | undefined;
    for (const prop of schema.enumProps) {
      const chips: IncludeExcludeChip[] = [];
      const constraint = lastQuery?.enumConstraints.find(
        (c) => c.fieldId === prop.identifier,
      );
      const optionResult =
        constraint === undefined
          ? result
          : executeAnnotationQuery(
              items,
              {
                ...result.query,
                enumConstraints: result.query.enumConstraints.filter(
                  (entry) => entry.fieldId !== prop.identifier,
                ),
                sortBy: [],
              },
              new Set(this.coordDimNames),
            );
      const availableCounts = new Map<number, number>();
      const optionIndices = optionResult.indices!;
      for (let index = 0; index < optionIndices.length; ++index) {
        const v = items[optionIndices[index]].values.get(prop.identifier);
        if (typeof v === "number") {
          availableCounts.set(v, (availableCounts.get(v) ?? 0) + 1);
        }
      }
      const counts = new Map<number, number>();
      for (let index = 0; index < indices.length; ++index) {
        const value = items[indices[index]].values.get(prop.identifier);
        if (typeof value === "number") {
          counts.set(value, (counts.get(value) ?? 0) + 1);
        }
      }
      for (let vi = 0; vi < prop.enumValues.length; ++vi) {
        const val = prop.enumValues[vi];
        const label = prop.enumLabels[vi];
        const count = counts.get(val) ?? 0;
        const fieldId = prop.identifier;
        const included = constraint?.include.includes(val) ?? false;
        const excluded = constraint?.exclude.includes(val) ?? false;
        if (
          !this.layer.annotationListShowUnavailableOptions.value &&
          (availableCounts.get(val) ?? 0) === 0 &&
          !included &&
          !excluded
        ) {
          continue;
        }
        chips.push({
          key: `${fieldId}=${val}`,
          label,
          count,
          displayCount: availableCounts.get(val) ?? 0,
          totalCount: result.count,
          included,
          excluded,
          onToggle: (target, value) => {
            const curEnumConstraints =
              (
                this.annotationQueryResult.value?.query as
                  | AnnotationFilterQuery
                  | undefined
              )?.enumConstraints ?? [];
            const existing = curEnumConstraints.find(
              (c) => c.fieldId === fieldId,
            );
            let newInc = existing?.include ?? [];
            let newExc = existing?.exclude ?? [];
            if (target === "include") {
              newInc = value
                ? [...newInc, val]
                : newInc.filter((v) => v !== val);
              if (value) newExc = newExc.filter((v) => v !== val);
            } else {
              newExc = value
                ? [...newExc, val]
                : newExc.filter((v) => v !== val);
              if (value) newInc = newInc.filter((v) => v !== val);
            }
            let newEnumConstraints: AnnotationEnumConstraint[];
            if (newInc.length === 0 && newExc.length === 0) {
              newEnumConstraints = curEnumConstraints.filter(
                (c) => c.fieldId !== fieldId,
              );
            } else {
              newEnumConstraints = [
                ...curEnumConstraints.filter((c) => c.fieldId !== fieldId),
                { fieldId, include: newInc, exclude: newExc },
              ];
            }
            this.writeCurrentStateToQueryText({
              enumConstraints: newEnumConstraints,
            });
            this.forceUpdateView();
          },
        });
      }
      groups.push({
        key: prop.identifier,
        label: prop.identifier,
        description: prop.description,
        optionCount: new Set(prop.enumValues).size,
        filtered:
          constraint !== undefined &&
          (constraint.include.length !== 0 || constraint.exclude.length !== 0),
        hidden: availableCounts.size === 0,
        open: this.layer.annotationListExpandedProperties.value.includes(
          prop.identifier,
        ),
        onToggle: (open) => {
          this.setPropertyExpanded(prop.identifier, open);
        },
        chips,
      });
    }
    for (const prop of schema.boolProps) {
      const constraint = lastQuery?.boolConstraints.find(
        (c) => c.fieldId === prop.identifier,
      );
      let trueCount = 0;
      for (let j = 0; j < indices.length; ++j) {
        const v = items[indices[j]].values.get(prop.identifier);
        if (v === true) ++trueCount;
      }
      const fieldId = prop.identifier;
      const chips: IncludeExcludeChip[] = [
        {
          key: `${fieldId}`,
          label: "true",
          count: trueCount,
          totalCount: result.count,
          included: constraint?.value === true,
          excluded: constraint?.value === false,
          onToggle: (target, value) => {
            const curBoolConstraints =
              (
                this.annotationQueryResult.value?.query as
                  | AnnotationFilterQuery
                  | undefined
              )?.boolConstraints ?? [];
            let newBoolConstraints: AnnotationBoolConstraint[];
            if (value) {
              const boolValue = target === "include";
              newBoolConstraints = [
                ...curBoolConstraints.filter((c) => c.fieldId !== fieldId),
                { fieldId, value: boolValue },
              ];
            } else {
              newBoolConstraints = curBoolConstraints.filter(
                (c) => c.fieldId !== fieldId,
              );
            }
            this.writeCurrentStateToQueryText({
              boolConstraints: newBoolConstraints,
            });
            this.forceUpdateView();
          },
        },
      ];
      groups.push({
        key: fieldId,
        label: fieldId,
        description: prop.description,
        boolean: true,
        filtered: constraint?.value !== undefined,
        hidden: !availablePropertyIds.has(fieldId),
        chips,
      });
    }
    const { categoricalSummaryContainer } = this;
    removeChildren(categoricalSummaryContainer);
    const numCategorical = schema.enumProps.length + schema.boolProps.length;
    const details = renderCategoricalPropertiesSummary({
      groups,
      propertyCount: numCategorical,
    });
    if (details !== undefined) {
      for (const property of Array.from(details.children)) {
        const element = property as HTMLElement;
        const container =
          element.dataset.propertyId === "type"
            ? this.typeSummaryContainer
            : categoricalSummaryContainer;
        container.appendChild(element);
      }
      categoricalSummaryContainer.style.display = "";
    } else {
      categoricalSummaryContainer.style.display = "none";
    }
    this.typeSummaryContainer.style.display =
      this.typeSummaryContainer.childElementCount === 0 ? "none" : "";
    this.updateStatisticsVisibility();
  }

  private updateView() {
    if (!this.visible) {
      return;
    }
    if (
      this.curCoordinateSpaceGeneration !==
        this.prevCoordinateSpaceGeneration ||
      this.curColumnConfigGeneration !== this.prevColumnConfigGeneration
    ) {
      this.updated = false;
      const { columnWidths } = this;
      columnWidths.length = 0;
      const { headerControls, headerRow } = this;

      removeChildren(headerControls);
      removeChildren(headerRow);

      const TYPE_FIELD = "type";
      const showTypeColumn = this.layer.annotationListTypeColumnVisible.value;
      headerControls.appendChild(this.makeColumnControls());
      if (showTypeColumn) {
        const symbolHeader = document.createElement("div");
        symbolHeader.classList.add("neuroglancer-annotation-type-header");
        symbolHeader.style.gridColumn = "symbol";
        symbolHeader.style.display = "flex";
        symbolHeader.style.alignItems = "center";
        symbolHeader.style.justifyContent = "center";
        this.bindSortControl(symbolHeader, TYPE_FIELD);
        headerRow.appendChild(symbolHeader);
      }
      let i = 0;
      let gridTemplate = showTypeColumn ? "[symbol] 2ch" : "";
      const hiddenCoordinates = new Set(
        this.layer.annotationListHiddenCoordinates.value,
      );
      const addDimension = (
        coordinateSpace: CoordinateSpace,
        dimIndex: number,
      ) => {
        const dimName = coordinateSpace.names[dimIndex];
        const dimWidget = document.createElement("div");
        dimWidget.classList.add("neuroglancer-annotations-view-dimension");
        const name = document.createElement("span");
        name.classList.add("neuroglancer-annotations-view-dimension-name");
        name.textContent = dimName;
        const scale = document.createElement("scale");
        scale.classList.add("neuroglancer-annotations-view-dimension-scale");
        scale.textContent = formatScaleWithUnitAsString(
          coordinateSpace.scales[dimIndex],
          coordinateSpace.units[dimIndex],
          { precision: 2 },
        );
        dimWidget.appendChild(name);
        dimWidget.appendChild(scale);
        this.bindSortControl(dimWidget, dimName);
        dimWidget.style.gridColumn = `dim ${i + 1}`;
        this.setColumnWidth(
          i,
          scale.textContent.length + name.textContent.length + 5,
        );
        gridTemplate += ` [${i === 0 ? "content " : ""}dim] var(--neuroglancer-column-${i}-width)`;
        ++i;
        headerRow.appendChild(dimWidget);
      };
      const globalCoordinateSpace =
        this.layer.manager.root.coordinateSpace.value;
      this.shownGlobalDimensionIndices = this.globalDimensionIndices.filter(
        (index) =>
          !hiddenCoordinates.has(
            this.getCoordinateColumnId(
              "global",
              globalCoordinateSpace.names[index],
            ),
          ),
      );
      for (const globalDim of this.shownGlobalDimensionIndices) {
        addDimension(globalCoordinateSpace, globalDim);
      }
      const localCoordinateSpace = this.layer.localCoordinateSpace.value;
      this.shownLocalDimensionIndices = this.localDimensionIndices.filter(
        (index) =>
          !hiddenCoordinates.has(
            this.getCoordinateColumnId(
              "local",
              localCoordinateSpace.names[index],
            ),
          ),
      );
      for (const localDim of this.shownLocalDimensionIndices) {
        addDimension(localCoordinateSpace, localDim);
      }
      this.numDimColumns = i;

      // Property column headers for each toggled-on property (stored or derived).
      const shownColumns: AnnotationListColumn[] = [];
      for (const propId of this.shownPropertyIds) {
        let spec: AnnotationPropertySpec | undefined;
        for (const [state] of this.attachedAnnotationStates) {
          const found = state.source.properties.value.find(
            (p) => p.identifier === propId,
          );
          if (found !== undefined) {
            spec = found;
            break;
          }
        }
        let column: AnnotationListColumn | undefined;
        let label = propId;
        let description: string | undefined;
        if (spec !== undefined) {
          if (spec.type === "rgb" || spec.type === "rgba") continue;
          column = { identifier: propId, spec };
          description = spec.description ?? undefined;
        } else {
          // Derived (computed) geometric property.
          const derived = this.derivedAnalysis?.schemas.find(
            (s) => s.identifier === propId,
          );
          if (derived === undefined) continue;
          column = { identifier: propId, baseUnit: derived.baseUnit ?? "" };
          label = `${propId} (${prettyUnit(derived.baseUnit ?? "")})`;
          description = derived.description;
        }
        const propColIdx = shownColumns.length;
        shownColumns.push(column);
        const propHeader = this.createPropertyColumnHeader(
          propId,
          label,
          description,
        );
        propHeader.style.gridColumn = `prop ${propColIdx + 1}`;
        headerRow.appendChild(propHeader);
        const colIdx = this.numDimColumns + propColIdx;
        this.setColumnWidth(colIdx, label.length + 2);
        gridTemplate += ` [${colIdx === 0 ? "content " : ""}prop] var(--neuroglancer-column-${colIdx}-width)`;
      }
      this.shownColumns = shownColumns;

      if (this.numDimColumns + shownColumns.length === 0) {
        gridTemplate += " [content] 0";
      }
      gridTemplate += " [delete] minmax(max-content, 2ch)";
      this.gridTemplate = gridTemplate;
      headerRow.style.gridTemplateColumns = gridTemplate;
      this.prevCoordinateSpaceGeneration = this.curCoordinateSpaceGeneration;
      this.prevColumnConfigGeneration = this.curColumnConfigGeneration;
    }
    if (this.updated) {
      return;
    }

    let isMutable = false;
    this.loadedAnnotationCounts.shown = 0;
    this.loadedAnnotationCounts.total = 0;
    this.loadedAnnotationCounts.totalIsLowerBound = false;
    const { listElements } = this;
    listElements.length = 0;
    for (const [state, info] of this.attachedAnnotationStates) {
      if (state.chunkTransform.value.error !== undefined) continue;
      const { source } = state;
      let annotations: Annotation[];
      if (source instanceof AnnotationSource) {
        annotations = Array.from(source);
        if (!source.readonly) isMutable = true;
      } else if (
        source instanceof MultiscaleAnnotationSource &&
        this.layer.listLoadedAnnotations.value
      ) {
        const loaded = source.getLoadedAnnotations(Infinity);
        annotations = loaded.annotations;
        this.loadedAnnotationCounts.shown += loaded.annotations.length;
        this.loadedAnnotationCounts.total += loaded.totalLoaded;
        this.loadedAnnotationCounts.totalIsLowerBound ||=
          loaded.totalLoadedIsLowerBound;
      } else {
        annotations = [];
      }
      info.annotations = annotations;
      const { idToIndex } = info;
      idToIndex.clear();
      for (let i = 0, length = annotations.length; i < length; ++i) {
        idToIndex.set(annotations[i].id, i);
      }
      for (const annotation of annotations) {
        listElements.push({ state, annotation });
      }
    }
    // Build annotation query schema (rebuild when property specs or coordinate dims change).
    const allSpecs = this.getAllPropertySpecs();
    const globalCoordSpace = this.layer.manager.root.coordinateSpace.value;
    const localCoordSpace = this.layer.localCoordinateSpace.value;
    const globalCoordNames = this.globalDimensionIndices.map(
      (i) => globalCoordSpace.names[i],
    );
    const localCoordNames = this.localDimensionIndices.map(
      (i) => localCoordSpace.names[i],
    );
    // Compute derived geometric properties (length, volume, ...) live from the
    // loaded annotations' geometry, taking the coordinate transform into account.
    this.derivedAnalysis = analyzeDerivedProperties({
      annotations: listElements.flatMap(({ state, annotation }) => {
        const chunkTransform = state.chunkTransform.value;
        if (chunkTransform.error !== undefined) return [];
        return [{ id: annotation.id, annotation, chunkTransform }];
      }),
      globalCoordinateSpace: globalCoordSpace,
      localCoordinateSpace: localCoordSpace,
      globalDimensionIndices: this.globalDimensionIndices,
      localDimensionIndices: this.localDimensionIndices,
    });
    const derivedSchemas = this.derivedAnalysis.schemas;
    this.updateDerivedWarning(this.derivedAnalysis.warning);
    // Publish to the shared display state so the selection-details panel (rendered
    // by the layer, not this view) can show the same derived metrics.
    this.displayState.derivedProperties = this.derivedAnalysis;
    const schemaKey = [
      ...allSpecs.map((s) => `${s.identifier}:${s.type}`),
      ...globalCoordNames.map((n) => `g:${n}`),
      ...localCoordNames.map((n) => `l:${n}`),
      ...derivedSchemas.map(
        (s) =>
          `d:${s.identifier}:${s.baseUnit}:${s.applicableAnnotationTypes?.join(",")}`,
      ),
    ].join(",");
    if (schemaKey !== this.annotationQuerySchemaKey) {
      this.annotationQuerySchemaKey = schemaKey;
      this.coordDimNames = [...globalCoordNames, ...localCoordNames];
      const coordDims = this.coordDimNames.map((name) => ({
        id: name,
        description: `${name} coordinate`,
      }));
      this.annotationQuerySchema = buildAnnotationQuerySchema(
        allSpecs,
        coordDims,
        {
          identifier: "type",
          enumValues: [0, 1, 2, 3, 4],
          enumLabels: ["point", "line", "bbox", "ellipsoid", "polyline"],
        },
        derivedSchemas,
      );
      this.rebuildNumericalSummary(
        new Set(allSpecs.map((spec) => spec.identifier)),
      );
      // Derived schema set changed (relevance / units): refresh column headers
      // on the next pass so shown derived columns get correct unit labels.
      ++this.curColumnConfigGeneration;
    }
    this.annotationQueryItems = buildAnnotationQueryItems(
      listElements.map(({ annotation, state }) => {
        const chunkTransform = state.chunkTransform
          .value as ChunkTransformParameters;
        const { globalToRenderLayerDimensions, localToRenderLayerDimensions } =
          chunkTransform.modelTransform;
        // Collect all non-vector geometry positions for this annotation.
        const positions: Float32Array[] = [];
        let ellipsoidRadii: Float32Array | undefined;
        visitTransformedAnnotationGeometry(
          annotation,
          chunkTransform,
          (pos, isVector) => {
            if (!isVector) {
              positions.push(new Float32Array(pos));
            } else if (positions.length === 1) {
              // Only the ELLIPSOID emits a vector (its radii), right after its center.
              ellipsoidRadii = new Float32Array(pos);
            }
          },
        );
        const coordValues = new Map<string, number>();
        const coordBounds = new Map<string, [number, number]>();
        if (positions.length > 0) {
          const addCoordDim = (
            viewDims: number[],
            layerDimsMap: readonly number[],
            names: string[],
          ) => {
            for (let vi = 0; vi < viewDims.length; vi++) {
              const ld = layerDimsMap[viewDims[vi]];
              if (ld === -1) continue;
              const name = names[vi];
              let minVal = Infinity;
              let maxVal = -Infinity;
              for (const pos of positions) {
                const v = pos[ld];
                if (v < minVal) minVal = v;
                if (v > maxVal) maxVal = v;
              }
              // Extend ELLIPSOID bounds by its (transformed) radii.
              if (ellipsoidRadii !== undefined) {
                const r = Math.abs(ellipsoidRadii[ld]);
                minVal -= r;
                maxVal += r;
              }
              coordValues.set(name, (minVal + maxVal) / 2);
              coordBounds.set(name, [minVal, maxVal]);
            }
          };
          addCoordDim(
            this.globalDimensionIndices,
            globalToRenderLayerDimensions,
            globalCoordNames,
          );
          addCoordDim(
            this.localDimensionIndices,
            localToRenderLayerDimensions,
            localCoordNames,
          );
        }
        return {
          annotation: {
            description: annotation.description ?? undefined,
            properties: annotation.properties,
          },
          propSpecs: state.source.properties.value as AnnotationPropertySpec[],
          coordValues,
          coordBounds,
          annotationType: annotation.type,
          derivedValues: this.derivedAnalysis?.valuesByAnnotationId.get(
            annotation.id,
          ),
        };
      }),
    );
    this.syncNumericalBounds();
    // Parse text query for filter/sort tokens.
    const queryText = this.annotationQueryText.value;
    let parsedTextQuery: AnnotationFilterQuery | undefined;
    if (queryText.trim() !== "") {
      const parsed = parseAnnotationQuery(
        this.annotationQuerySchema,
        queryText,
      );
      if (!("errors" in parsed)) parsedTextQuery = parsed;
    }
    // Build effective query: merge text constraints + GUI constraints + sort + columns.
    const sortBy =
      parsedTextQuery?.sortBy ??
      (this.sortState !== undefined
        ? [
            {
              fieldId: this.sortState.propertyId,
              order:
                this.sortState.order === "asc"
                  ? ("<" as const)
                  : (">" as const),
            },
          ]
        : [{ fieldId: "index", order: "<" as const }]);
    const effectiveQuery: AnnotationFilterQuery = {
      prefix: parsedTextQuery?.prefix,
      regexp: parsedTextQuery?.regexp,
      numericalConstraints: mergeAnnotationConstraints(
        parsedTextQuery?.numericalConstraints ?? [],
        this.annotationNumericalConstraints,
      ),
      enumConstraints: mergeAnnotationConstraints(
        parsedTextQuery?.enumConstraints ?? [],
        this.annotationEnumConstraints,
      ),
      boolConstraints: mergeAnnotationConstraints(
        parsedTextQuery?.boolConstraints ?? [],
        this.annotationBoolConstraints,
      ),
      sortBy,
      includeColumns: [...this.shownPropertyIds],
    };
    const coordFieldIds = new Set(this.coordDimNames);
    const queryResult = executeAnnotationQuery(
      this.annotationQueryItems,
      effectiveQuery,
      coordFieldIds,
    );
    this.annotationQueryResult.value = queryResult;
    // Reorder listElements according to query result.
    const { indices } = queryResult;
    const savedElements = listElements.slice();
    listElements.length = 0;
    for (let k = 0; k < indices!.length; ++k) {
      listElements.push(savedElements[indices![k]]);
    }
    // Update viewport rendering filter: only show query-matching annotations in 3D/2D views.
    {
      let filteredIds: Set<AnnotationId> | null = null;
      if (queryResult.count < queryResult.total) {
        filteredIds = new Set<AnnotationId>();
        for (const element of listElements) {
          filteredIds.add(element.annotation.id);
        }
      }
      for (const [state] of this.attachedAnnotationStates) {
        state.displayState.filteredAnnotationIds.value = filteredIds;
        state.displayState.filterMatchFraction.value =
          queryResult.total > 0 && queryResult.count < queryResult.total
            ? queryResult.count / queryResult.total
            : 1;
      }
    }
    // Build idToFlatIndex only when sorting or filtering is active.
    this.idToFlatIndex.clear();
    const isQueryOrSortActive =
      queryResult.count < queryResult.total ||
      sortBy.some((s) => s.fieldId !== "index") ||
      queryText.trim() !== "";
    if (isQueryOrSortActive) {
      for (let k = 0; k < listElements.length; k++) {
        this.idToFlatIndex.set(listElements[k].annotation.id, k);
      }
    }
    const oldLength = this.virtualListSource.length;
    if (queryResult.count < queryResult.total) {
      this.virtualListSource.length = listElements.length;
    } else {
      this.updateListLength();
    }
    this.virtualListSource.changed!.dispatch([
      {
        retainCount: 0,
        deleteCount: oldLength,
        insertCount: listElements.length,
      },
    ]);
    {
      const { shown, total, totalIsLowerBound } = this.loadedAnnotationCounts;
      const showNotice =
        this.layer.listLoadedAnnotations.value &&
        (total > shown || (totalIsLowerBound && total > 0));
      if (showNotice) {
        const totalText = totalIsLowerBound ? `>=${total}` : `${total}`;
        this.loadedNoticeElement.textContent = `Showing first ${shown} of ${totalText} loaded annotations - narrow the view or filter to see specific ones.`;
        this.loadedNoticeElement.style.display = "";
      } else {
        this.loadedNoticeElement.style.display = "none";
      }
    }
    this.updateQueryStatistics(queryResult);
    this.mutableControls.style.display = isMutable ? "contents" : "none";
    // The prev/next navigation only applies to editable (local) annotation
    // lists, so hide it for readonly sources such as precomputed annotations.
    this.navRow.style.display = isMutable ? "" : "none";
    this.layer.annotationListOrder = this.listElements;
    this.resetOnUpdate();
  }

  private updateListLength() {
    let length = 0;
    for (const info of this.attachedAnnotationStates.values()) {
      info.listOffset = length;
      length += info.annotations.length;
    }
    this.virtualListSource.length = length;
  }

  private addAnnotationElement(
    _annotation: Annotation,
    _state: AnnotationLayerState,
  ) {
    if (!this.visible) {
      this.updated = false;
      return;
    }
    this.forceUpdateView();
  }

  private updateAnnotationElement(
    _annotation: Annotation,
    _state: AnnotationLayerState,
  ) {
    if (!this.visible) {
      this.updated = false;
      return;
    }
    this.forceUpdateView();
  }

  private deleteAnnotationElement(
    _annotationId: string,
    _state: AnnotationLayerState,
  ) {
    if (!this.visible) {
      this.updated = false;
      return;
    }
    this.forceUpdateView();
  }

  private resetOnUpdate() {
    this.clearHoverClass();
    this.clearSelectionClass();
    this.updated = true;
    this.updateHoverView();
    this.updateSelectionView();
  }
}

export class AnnotationTab extends Tab {
  private layerView: AnnotationLayerView;
  constructor(public layer: Borrowed<UserLayerWithAnnotations>) {
    super();
    this.layerView = this.registerDisposer(
      new AnnotationLayerView(
        layer,
        layer.annotationDisplayState,
        layer.annotationAccordionState,
      ),
    );

    const { element } = this;
    element.classList.add("neuroglancer-annotations-tab");
    element.appendChild(this.layerView.element);
  }
}

function getSelectedAssociatedSegments(
  annotationLayer: AnnotationLayerState,
  getBase = false,
): BigUint64Array[] {
  const segments: bigint[][] = [];
  const { relationships } = annotationLayer.source;
  const { relationshipStates } = annotationLayer.displayState;
  for (let i = 0, count = relationships.length; i < count; ++i) {
    const segmentationState = relationshipStates.get(relationships[i])
      .segmentationState.value;
    if (segmentationState != null) {
      if (segmentationState.segmentSelectionState.hasSelectedSegment) {
        segments[i] = [segmentationState.segmentSelectionState.selectedSegment];
        if (getBase) {
          segments[i] = [
            ...segments[i],
            segmentationState.segmentSelectionState.baseSelectedSegment,
          ];
        }
        continue;
      }
    }
    segments[i] = [];
  }
  return segments.map((x) => BigUint64Array.from(x));
}

abstract class PlaceAnnotationTool extends LegacyTool {
  declare layer: UserLayerWithAnnotations;
  constructor(layer: UserLayerWithAnnotations, options: any) {
    super(layer);
    options;
  }

  get annotationLayer(): AnnotationLayerState | undefined {
    for (const state of this.layer.annotationStates.states) {
      if (!state.source.readonly) return state;
    }
    return undefined;
  }
}

const ANNOTATE_POINT_TOOL_ID = "annotatePoint";
const ANNOTATE_LINE_TOOL_ID = "annotateLine";
const ANNOTATE_BOUNDING_BOX_TOOL_ID = "annotateBoundingBox";
const ANNOTATE_ELLIPSOID_TOOL_ID = "annotateSphere";
const ANNOTATE_POLYLINE_TOOL_ID = "annotatePolyline";

export class PlacePointTool extends PlaceAnnotationTool {
  trigger(mouseState: MouseSelectionState) {
    const { annotationLayer } = this;
    if (annotationLayer === undefined) {
      // Not yet ready.
      return;
    }
    if (mouseState.updateUnconditionally()) {
      const point = getMousePositionInAnnotationCoordinates(
        mouseState,
        annotationLayer,
      );
      if (point === undefined) return;
      const annotation: Annotation = {
        id: "",
        description: "",
        relatedSegments: getSelectedAssociatedSegments(annotationLayer),
        point,
        type: AnnotationType.POINT,
        properties: annotationLayer.source.properties.value.map(
          (x) => x.default,
        ),
      };
      const reference = annotationLayer.source.add(
        annotation,
        /*commit=*/ true,
      );
      this.layer.selectAnnotation(annotationLayer, reference.id, true);
      reference.dispose();
    }
  }

  get description() {
    return "annotate point";
  }

  toJSON() {
    return ANNOTATE_POINT_TOOL_ID;
  }
}

function getMousePositionInAnnotationCoordinates(
  mouseState: MouseSelectionState,
  annotationLayer: AnnotationLayerState,
): Float32Array | undefined {
  const chunkTransform = annotationLayer.chunkTransform.value;
  if (chunkTransform.error !== undefined) return undefined;
  const chunkPosition = new Float32Array(
    chunkTransform.modelTransform.unpaddedRank,
  );
  if (
    !getChunkPositionFromCombinedGlobalLocalPositions(
      chunkPosition,
      mouseState.unsnappedPosition,
      annotationLayer.localPosition.value,
      chunkTransform.layerRank,
      chunkTransform.combinedGlobalLocalToChunkTransform,
    )
  ) {
    return undefined;
  }
  return chunkPosition;
}

abstract class MultiStepAnnotationTool extends PlaceAnnotationTool {
  inProgressAnnotation: WatchableValue<
    | {
        annotationLayer: AnnotationLayerState;
        reference: AnnotationReference;
        disposer: () => void;
      }
    | undefined
  > = new WatchableValue(undefined);

  abstract getInitialAnnotation(
    mouseState: MouseSelectionState,
    annotationLayer: AnnotationLayerState,
  ): Annotation;
  abstract getUpdatedAnnotation(
    oldAnnotation: Annotation,
    mouseState: MouseSelectionState,
    annotationLayer: AnnotationLayerState,
    triggered: boolean,
  ): { newAnnotation: Annotation; finished: boolean };

  trigger(mouseState: MouseSelectionState) {
    const { annotationLayer, inProgressAnnotation } = this;
    if (annotationLayer === undefined) {
      // Not yet ready.
      return;
    }

    if (mouseState.updateUnconditionally()) {
      const updateNextPoint = (triggered: boolean = false) => {
        const state = inProgressAnnotation.value!;
        const reference = state.reference;
        const annotationState = this.getUpdatedAnnotation(
          reference.value!,
          mouseState,
          annotationLayer,
          triggered,
        );
        const { newAnnotation, finished } = annotationState;
        if (
          JSON.stringify(
            annotationToJson(newAnnotation, annotationLayer.source),
          ) ===
          JSON.stringify(
            annotationToJson(reference.value!, annotationLayer.source),
          )
        ) {
          return finished;
        }
        state.annotationLayer.source.update(reference, newAnnotation);
        this.layer.selectAnnotation(annotationLayer, reference.id, true);
        return finished;
      };

      if (inProgressAnnotation.value === undefined) {
        const reference = annotationLayer.source.add(
          this.getInitialAnnotation(mouseState, annotationLayer),
          /*commit=*/ false,
        );
        this.layer.selectAnnotation(annotationLayer, reference.id, true);
        const mouseDisposer = mouseState.changed.add(updateNextPoint);
        const disposer = () => {
          mouseDisposer();
          reference.dispose();
        };
        inProgressAnnotation.value = {
          annotationLayer,
          reference,
          disposer,
        };
      } else {
        const finished = updateNextPoint(true);
        if (finished) this.complete();
      }
    }
  }

  disposed() {
    this.deactivate();
    super.disposed();
  }

  deactivate() {
    const state = this.inProgressAnnotation.value;
    if (state !== undefined) {
      state.annotationLayer.source.delete(state.reference);
      state.disposer();
      this.inProgressAnnotation.value = undefined;
    }
  }

  complete() {
    const state = this.inProgressAnnotation.value;
    if (state === undefined) return;
    state.annotationLayer.source.commit(state.reference);
    state.disposer();
    this.inProgressAnnotation.value = undefined;
  }

  abstract undo(): void;
}

abstract class TwoStepAnnotationTool extends PlaceAnnotationTool {
  inProgressAnnotation: WatchableValue<
    | {
        annotationLayer: AnnotationLayerState;
        reference: AnnotationReference;
        disposer: () => void;
      }
    | undefined
  > = new WatchableValue(undefined);

  abstract getInitialAnnotation(
    mouseState: MouseSelectionState,
    annotationLayer: AnnotationLayerState,
  ): Annotation;
  abstract getUpdatedAnnotation(
    oldAnnotation: Annotation,
    mouseState: MouseSelectionState,
    annotationLayer: AnnotationLayerState,
  ): Annotation;

  trigger(mouseState: MouseSelectionState) {
    const { annotationLayer, inProgressAnnotation } = this;
    if (annotationLayer === undefined) {
      // Not yet ready.
      return;
    }
    if (mouseState.updateUnconditionally()) {
      const updatePointB = () => {
        const state = inProgressAnnotation.value!;
        const reference = state.reference;
        const newAnnotation = this.getUpdatedAnnotation(
          reference.value!,
          mouseState,
          annotationLayer,
        );
        if (
          JSON.stringify(
            annotationToJson(newAnnotation, annotationLayer.source),
          ) ===
          JSON.stringify(
            annotationToJson(reference.value!, annotationLayer.source),
          )
        ) {
          return;
        }
        state.annotationLayer.source.update(reference, newAnnotation);
        this.layer.selectAnnotation(annotationLayer, reference.id, true);
      };

      if (inProgressAnnotation.value === undefined) {
        const reference = annotationLayer.source.add(
          this.getInitialAnnotation(mouseState, annotationLayer),
          /*commit=*/ false,
        );
        this.layer.selectAnnotation(annotationLayer, reference.id, true);
        const mouseDisposer = mouseState.changed.add(updatePointB);
        const disposer = () => {
          mouseDisposer();
          reference.dispose();
        };
        inProgressAnnotation.value = {
          annotationLayer,
          reference,
          disposer,
        };
      } else {
        updatePointB();
        const state = inProgressAnnotation.value;
        state.annotationLayer.source.commit(state.reference);
        state.disposer();
        inProgressAnnotation.value = undefined;
      }
    }
  }

  disposed() {
    this.deactivate();
    super.disposed();
  }

  deactivate() {
    const state = this.inProgressAnnotation.value;
    if (state !== undefined) {
      state.annotationLayer.source.delete(state.reference);
      state.disposer();
      this.inProgressAnnotation.value = undefined;
    }
  }
}

abstract class PlaceTwoCornerAnnotationTool extends TwoStepAnnotationTool {
  declare annotationType:
    | AnnotationType.LINE
    | AnnotationType.AXIS_ALIGNED_BOUNDING_BOX;

  getInitialAnnotation(
    mouseState: MouseSelectionState,
    annotationLayer: AnnotationLayerState,
  ): Annotation {
    const point = getMousePositionInAnnotationCoordinates(
      mouseState,
      annotationLayer,
    );
    return <AxisAlignedBoundingBox | Line>{
      id: "",
      type: this.annotationType,
      description: "",
      pointA: point,
      pointB: point,
      properties: annotationLayer.source.properties.value.map((x) => x.default),
    };
  }

  getUpdatedAnnotation(
    oldAnnotation: AxisAlignedBoundingBox | Line,
    mouseState: MouseSelectionState,
    annotationLayer: AnnotationLayerState,
  ): Annotation {
    const point = getMousePositionInAnnotationCoordinates(
      mouseState,
      annotationLayer,
    );
    if (point === undefined) return oldAnnotation;
    return { ...oldAnnotation, pointB: point };
  }
}

export class PlaceBoundingBoxTool extends PlaceTwoCornerAnnotationTool {
  get description() {
    return "annotate bounding box";
  }

  getUpdatedAnnotation(
    oldAnnotation: AxisAlignedBoundingBox,
    mouseState: MouseSelectionState,
    annotationLayer: AnnotationLayerState,
  ) {
    const result = super.getUpdatedAnnotation(
      oldAnnotation,
      mouseState,
      annotationLayer,
    ) as AxisAlignedBoundingBox;
    const { pointA, pointB } = result;
    const rank = pointA.length;
    for (let i = 0; i < rank; ++i) {
      if (pointA[i] === pointB[i]) {
        pointB[i] += 1;
      }
    }
    return result;
  }

  toJSON() {
    return ANNOTATE_BOUNDING_BOX_TOOL_ID;
  }
}
PlaceBoundingBoxTool.prototype.annotationType =
  AnnotationType.AXIS_ALIGNED_BOUNDING_BOX;

export class PlaceLineTool extends PlaceTwoCornerAnnotationTool {
  getBaseSegment = false;

  get description() {
    return "annotate line";
  }

  private initialRelationships: BigUint64Array[] | undefined;

  getInitialAnnotation(
    mouseState: MouseSelectionState,
    annotationLayer: AnnotationLayerState,
  ): Annotation {
    const result = super.getInitialAnnotation(mouseState, annotationLayer);
    this.initialRelationships = result.relatedSegments =
      getSelectedAssociatedSegments(annotationLayer, this.getBaseSegment);
    return result;
  }

  getUpdatedAnnotation(
    oldAnnotation: Line | AxisAlignedBoundingBox,
    mouseState: MouseSelectionState,
    annotationLayer: AnnotationLayerState,
  ) {
    const result = super.getUpdatedAnnotation(
      oldAnnotation,
      mouseState,
      annotationLayer,
    );
    const initialRelationships = this.initialRelationships;
    const newRelationships = getSelectedAssociatedSegments(
      annotationLayer,
      this.getBaseSegment,
    );
    if (initialRelationships === undefined) {
      result.relatedSegments = newRelationships;
    } else {
      result.relatedSegments = Array.from(
        newRelationships,
        (newSegments, i) => {
          const initialSegments = initialRelationships[i];
          newSegments = newSegments.filter((x) => !initialSegments.includes(x));
          return BigUint64Array.from([...initialSegments, ...newSegments]);
        },
      );
    }
    return result;
  }

  toJSON() {
    return ANNOTATE_LINE_TOOL_ID;
  }
}
PlaceLineTool.prototype.annotationType = AnnotationType.LINE;

class PlacePolylineTool extends MultiStepAnnotationTool {
  getBaseSegment = false;

  private storedRelationships: BigUint64Array[] | undefined;

  get description() {
    return "annotate polyline";
  }

  getInitialAnnotation(
    mouseState: MouseSelectionState,
    annotationLayer: AnnotationLayerState,
  ): Annotation {
    const point = getMousePositionInAnnotationCoordinates(
      mouseState,
      annotationLayer,
    );
    this.storedRelationships = getSelectedAssociatedSegments(
      annotationLayer,
      this.getBaseSegment,
    );
    return <PolyLine>{
      type: AnnotationType.POLYLINE,
      id: "",
      description: "",
      relatedSegments: this.storedRelationships,
      points: [point, point],
      properties: annotationLayer.source.properties.value.map((x) => x.default),
    };
  }

  getUpdatedAnnotation(
    oldAnnotation: PolyLine,
    mouseState: MouseSelectionState,
    annotationLayer: AnnotationLayerState,
    triggered: boolean,
  ) {
    function annotationWithUpdatedLastPoint(
      annotation: PolyLine,
      point: Float32Array,
    ) {
      return <PolyLine>{
        ...annotation,
        points: [...annotation.points.slice(0, -1), point],
      };
    }
    function annotationWithNewPoint(annotation: PolyLine, point: Float32Array) {
      return <PolyLine>{
        ...annotation,
        points: [...annotation.points, point],
      };
    }

    const point = getMousePositionInAnnotationCoordinates(
      mouseState,
      annotationLayer,
    );
    if (point === undefined)
      return { newAnnotation: oldAnnotation, finished: false };

    let newAnnotation;
    let finished = false;
    if (!triggered) {
      // Show a preview of the point being added until a click is triggered.
      newAnnotation = annotationWithUpdatedLastPoint(oldAnnotation, point);
    } else {
      // Check if the point is the same as the last point, if so, done
      const lastPoint = oldAnnotation.points[oldAnnotation.points.length - 1];
      const secondLastPoint =
        oldAnnotation.points[oldAnnotation.points.length - 2];
      finished = arraysEqual(lastPoint, secondLastPoint);
      // Add the point to the annotation if not finished.
      newAnnotation =
        finished && oldAnnotation.points.length > 2
          ? oldAnnotation
          : annotationWithNewPoint(oldAnnotation, point);
    }

    const initialRelationships = this.storedRelationships;
    const newRelationships = getSelectedAssociatedSegments(
      annotationLayer,
      this.getBaseSegment,
    );
    if (initialRelationships === undefined) {
      newAnnotation.relatedSegments = newRelationships;
    } else {
      newAnnotation.relatedSegments = Array.from(
        newRelationships,
        (newSegments, i) => {
          const initialSegments = initialRelationships[i];
          newSegments = newSegments.filter((x) => !initialSegments.includes(x));
          return BigUint64Array.from([...initialSegments, ...newSegments]);
        },
      );
    }
    if (triggered) {
      // Store the initial relationships for the next time the tool is triggered.
      // Otherwise just show a preview
      this.storedRelationships = newAnnotation.relatedSegments;
    }
    return { newAnnotation, finished };
  }

  toJSON() {
    return ANNOTATE_POLYLINE_TOOL_ID;
  }

  private removeLastPointFromAnnotation() {
    function annotationWithoutLastPoint(annotation: PolyLine) {
      return <PolyLine>{
        ...annotation,
        points: annotation.points.slice(0, -1),
      };
    }
    const state = this.inProgressAnnotation.value;
    if (state === undefined) return;
    const annotation = state.reference.value;
    if (annotation === null || annotation === undefined) return;
    if ((annotation as PolyLine).points.length > 2) {
      state.annotationLayer.source.update(
        state.reference,
        annotationWithoutLastPoint(annotation as PolyLine),
      );
    }
    // If preferred, could use this to prevent polylines that are a single point.
    // state.annotationLayer.source.delete(state.reference);
  }

  complete() {
    this.removeLastPointFromAnnotation();
    super.complete();
  }

  undo() {
    this.removeLastPointFromAnnotation();
  }
}

class PlaceEllipsoidTool extends TwoStepAnnotationTool {
  getInitialAnnotation(
    mouseState: MouseSelectionState,
    annotationLayer: AnnotationLayerState,
  ): Annotation {
    const point = getMousePositionInAnnotationCoordinates(
      mouseState,
      annotationLayer,
    );

    return <Ellipsoid>{
      type: AnnotationType.ELLIPSOID,
      id: "",
      description: "",
      segments: getSelectedAssociatedSegments(annotationLayer),
      center: point,
      radii: vec3.fromValues(0, 0, 0),
      properties: annotationLayer.source.properties.value.map((x) => x.default),
    };
  }

  getUpdatedAnnotation(
    oldAnnotation: Ellipsoid,
    mouseState: MouseSelectionState,
    annotationLayer: AnnotationLayerState,
  ) {
    const radii = getMousePositionInAnnotationCoordinates(
      mouseState,
      annotationLayer,
    );
    if (radii === undefined) return oldAnnotation;
    const center = oldAnnotation.center;
    const rank = center.length;
    for (let i = 0; i < rank; ++i) {
      radii[i] = Math.abs(center[i] - radii[i]);
    }
    return <Ellipsoid>{
      ...oldAnnotation,
      radii,
    };
  }
  get description() {
    return "annotate ellipsoid";
  }

  toJSON() {
    return ANNOTATE_ELLIPSOID_TOOL_ID;
  }
}

registerLegacyTool(
  ANNOTATE_POINT_TOOL_ID,
  (layer, options) =>
    new PlacePointTool(<UserLayerWithAnnotations>layer, options),
);
registerLegacyTool(
  ANNOTATE_BOUNDING_BOX_TOOL_ID,
  (layer, options) =>
    new PlaceBoundingBoxTool(<UserLayerWithAnnotations>layer, options),
);
registerLegacyTool(
  ANNOTATE_LINE_TOOL_ID,
  (layer, options) =>
    new PlaceLineTool(<UserLayerWithAnnotations>layer, options),
);
registerLegacyTool(
  ANNOTATE_ELLIPSOID_TOOL_ID,
  (layer, options) =>
    new PlaceEllipsoidTool(<UserLayerWithAnnotations>layer, options),
);
registerLegacyTool(
  ANNOTATE_POLYLINE_TOOL_ID,
  (layer, options) =>
    new PlacePolylineTool(<UserLayerWithAnnotations>layer, options),
);

const newRelatedSegmentKeyMap = EventActionMap.fromObject({
  enter: { action: "commit" },
  escape: { action: "cancel" },
});

function makeRelatedSegmentList(
  listName: string,
  segments: BigUint64Array,
  segmentationDisplayState: WatchableValueInterface<
    SegmentationDisplayState | null | undefined
  >,
  mutate?: ((newSegments: BigUint64Array) => void) | undefined,
) {
  return new DependentViewWidget(
    segmentationDisplayState,
    (segmentationDisplayState, parent, context) => {
      const listElement = document.createElement("div");
      listElement.classList.add("neuroglancer-related-segment-list");
      if (segmentationDisplayState != null) {
        context.registerDisposer(
          bindSegmentListWidth(segmentationDisplayState, listElement),
        );
      }
      const headerRow = document.createElement("div");
      headerRow.classList.add("neuroglancer-related-segment-list-header");
      const copyButton = makeCopyButton({
        title: "Copy segment IDs",
        onClick: () => {
          setClipboard(Array.from(segments, (x) => x.toString()).join(", "));
        },
      });
      headerRow.appendChild(copyButton);
      let headerCheckbox: HTMLInputElement | undefined;
      if (segmentationDisplayState != null) {
        headerCheckbox = document.createElement("input");
        headerCheckbox.type = "checkbox";
        headerCheckbox.classList.add(
          "neuroglancer-related-segment-list-header-checkbox",
        );
        headerCheckbox.name =
          "neuroglancer-related-segment-list-header-checkbox";
        headerCheckbox.addEventListener("change", () => {
          const { visibleSegments } =
            segmentationDisplayState.segmentationGroupState.value;
          const add = segments.some((id) => !visibleSegments.has(id));
          for (const id of segments) {
            visibleSegments.set(id, add);
          }
        });
        headerRow.appendChild(headerCheckbox);
      }
      if (mutate !== undefined) {
        const deleteButton = makeDeleteButton({
          title: "Remove all IDs",
          onClick: () => {
            mutate(new BigUint64Array(0));
          },
        });
        headerRow.appendChild(deleteButton);
      }
      const titleElement = document.createElement("span");
      titleElement.classList.add("neuroglancer-related-segment-list-title");
      titleElement.textContent = listName;
      headerRow.appendChild(titleElement);
      if (mutate !== undefined) {
        const addButton = makeAddButton({
          title: "Add related segment ID",
          onClick: () => {
            const addContext = new RefCounted();
            const addContextDisposer = context.registerDisposer(
              disposableOnce(addContext),
            );
            const newRow = document.createElement("div");
            newRow.classList.add("neuroglancer-segment-list-entry");
            newRow.classList.add("neuroglancer-segment-list-entry-new");
            const copyButton = makeCopyButton({});
            copyButton.classList.add("neuroglancer-segment-list-entry-copy");
            newRow.appendChild(copyButton);
            if (segmentationDisplayState != null) {
              const checkbox = document.createElement("input");
              checkbox.classList.add(
                "neuroglancer-segment-list-entry-visible-checkbox",
              );
              checkbox.type = "checkbox";
              newRow.appendChild(checkbox);
            }
            const deleteButton = makeDeleteButton({
              title: "Cancel adding new segment ID",
              onClick: () => {
                addContextDisposer();
              },
            });
            deleteButton.classList.add(
              "neuroglancer-segment-list-entry-delete",
            );
            newRow.appendChild(deleteButton);
            const idElement = document.createElement("input");
            idElement.autocomplete = "off";
            idElement.spellcheck = false;
            idElement.classList.add("neuroglancer-segment-list-entry-id");
            const keyboardEventBinder = addContext.registerDisposer(
              new KeyboardEventBinder(idElement, newRelatedSegmentKeyMap),
            );
            keyboardEventBinder.allShortcutsAreGlobal = true;
            const validateInput = () => {
              try {
                const id = parseUint64(idElement.value);
                idElement.dataset.valid = "true";
                return id;
              } catch {
                idElement.dataset.valid = "false";
                return undefined;
              }
            };
            validateInput();
            idElement.addEventListener("input", () => {
              validateInput();
            });
            idElement.addEventListener("blur", () => {
              const id = validateInput();
              if (id !== undefined) {
                mutate(BigUint64Array.from([...segments, id]));
              }
              addContextDisposer();
            });
            registerActionListener(idElement, "cancel", addContextDisposer);
            registerActionListener(idElement, "commit", () => {
              const id = validateInput();
              if (id !== undefined) {
                mutate(BigUint64Array.from([...segments, id]));
              }
              addContextDisposer();
            });
            newRow.appendChild(idElement);
            listElement.appendChild(newRow);
            idElement.focus();
            addContext.registerDisposer(() => {
              idElement.value = "";
              newRow.remove();
            });
          },
        });
        headerRow.appendChild(addButton);
      }

      listElement.appendChild(headerRow);

      const rows: HTMLElement[] = [];
      const segmentWidgetFactory = SegmentWidgetFactory.make(
        segmentationDisplayState ?? undefined,
        /*includeMapped=*/ false,
      );
      for (const id of segments) {
        const row = segmentWidgetFactory.get(id);
        rows.push(row);
        if (mutate !== undefined) {
          const deleteButton = makeDeleteButton({
            title: "Remove ID",
            onClick: (event) => {
              mutate(segments.filter((x) => x !== id));
              event.stopPropagation();
            },
          });
          deleteButton.classList.add("neuroglancer-segment-list-entry-delete");
          row.children[0].appendChild(deleteButton);
        }
        listElement.appendChild(row);
      }
      if (segmentationDisplayState != null) {
        const updateSegments = context.registerCancellable(
          animationFrameDebounce(() => {
            const { visibleSegments } =
              segmentationDisplayState.segmentationGroupState.value;
            let numVisible = 0;
            for (const id of segments) {
              if (visibleSegments.has(id)) {
                ++numVisible;
              }
            }
            for (const row of rows) {
              segmentWidgetFactory.update(row);
            }
            headerCheckbox!.checked =
              numVisible === segments.length && numVisible > 0;
            headerCheckbox!.indeterminate =
              numVisible > 0 && numVisible < segments.length;
          }),
        );
        updateSegments();
        updateSegments.flush();
        registerCallbackWhenSegmentationDisplayStateChanged(
          segmentationDisplayState,
          context,
          updateSegments,
        );
        context.registerDisposer(
          segmentationDisplayState.segmentationGroupState.changed.add(
            updateSegments,
          ),
        );
      }
      parent.appendChild(listElement);
    },
  );
}

const ANNOTATION_COLOR_JSON_KEY = "annotationColor";
export const ANNOTATION_SECTION_JSON_KEY = "annotationsExpanded";
export const RELATED_SEGMENT_SECTION_JSON_KEY = "relatedSegmentsExpanded";
export const SPACING_SECTION_JSON_KEY = "spacingExpanded";
export const FILTER_SECTION_JSON_KEY = "filterExpanded";
export function UserLayerWithAnnotationsMixin<
  TBase extends { new (...args: any[]): UserLayer },
>(Base: TBase) {
  abstract class C extends Base implements UserLayerWithAnnotations {
    annotationStates = this.registerDisposer(new MergedAnnotationStates());
    annotationDisplayState = new AnnotationDisplayState();
    annotationAccordionState = this.accordions.add("annotations", {
      sections: [
        {
          jsonKey: SPACING_SECTION_JSON_KEY,
          displayName: "Spacing",
        },
        {
          jsonKey: RELATED_SEGMENT_SECTION_JSON_KEY,
          displayName: "Related segments",
        },
        {
          jsonKey: FILTER_SECTION_JSON_KEY,
          displayName: "Filter",
          defaultExpanded: true,
        },
        {
          jsonKey: ANNOTATION_SECTION_JSON_KEY,
          displayName: "Annotations",
          defaultExpanded: true,
          isDefaultKey: true,
        },
      ],
    });
    annotationCrossSectionRenderScaleHistogram = new RenderScaleHistogram();
    annotationCrossSectionRenderScaleTarget = trackableRenderScaleTarget(8);
    annotationProjectionRenderScaleHistogram = new RenderScaleHistogram();
    annotationProjectionRenderScaleTarget = trackableRenderScaleTarget(8);
    allowDependentAnnotationViewUpdate = new TrackableBoolean(true);
    static supportColorPickerInAnnotationTab = true;
    // Set by AnnotationLayerView after each list rebuild; used by changeSelectedIndex
    // to step through annotations in the sorted display order rather than source order.
    annotationListOrder:
      | ReadonlyArray<{ state: AnnotationLayerState; annotation: Annotation }>
      | undefined = undefined;
    // Persisted column-selector and sort state for the annotation list view.
    // Written by AnnotationLayerView on every user interaction; serialized by
    // AnnotationUserLayer.toJSON / restoreState.
    annotationListShownColumns = new WatchableValue<string[]>([]);
    annotationListHiddenCoordinates = new WatchableValue<string[]>([]);
    annotationListTypeColumnVisible = new TrackableBoolean(true);
    annotationListDescriptionsVisible = new TrackableBoolean(true);
    annotationListSortState = new WatchableValue<{
      propertyId: string;
      order: "asc" | "desc";
    } | null>(null);
    annotationListQuery = new WatchableValue<string>("");
    annotationListExpandedProperties = new WatchableValue<string[]>([]);
    annotationListHideDerivedProperties = new TrackableBoolean(false);
    annotationListShowUnavailableOptions = new TrackableBoolean(false);
    // When enabled, the annotation list also shows the currently-rendered
    // annotations decoded from non-local (e.g. precomputed) sources.  Off by
    // default so rendering performance is unaffected unless the user opts in.
    listLoadedAnnotations = new TrackableBoolean(false);

    constructor(...args: any[]) {
      super(...args);
      this.annotationDisplayState.color.changed.add(
        this.specificationChanged.dispatch,
      );
      this.annotationDisplayState.shader.changed.add(
        this.specificationChanged.dispatch,
      );
      this.annotationDisplayState.shaderControls.changed.add(
        this.specificationChanged.dispatch,
      );
      this.annotationListShownColumns.changed.add(
        this.specificationChanged.dispatch,
      );
      this.annotationListHiddenCoordinates.changed.add(
        this.specificationChanged.dispatch,
      );
      this.annotationListTypeColumnVisible.changed.add(
        this.specificationChanged.dispatch,
      );
      this.annotationListDescriptionsVisible.changed.add(
        this.specificationChanged.dispatch,
      );
      this.annotationListSortState.changed.add(
        this.specificationChanged.dispatch,
      );
      this.annotationListQuery.changed.add(this.specificationChanged.dispatch);
      this.annotationListExpandedProperties.changed.add(
        this.specificationChanged.dispatch,
      );
      this.annotationListHideDerivedProperties.changed.add(
        this.specificationChanged.dispatch,
      );
      this.annotationListShowUnavailableOptions.changed.add(
        this.specificationChanged.dispatch,
      );
      this.listLoadedAnnotations.changed.add(
        this.specificationChanged.dispatch,
      );
      this.tabs.add("annotations", {
        label: "Annotations",
        order: 10,
        getter: () => new AnnotationTab(this),
      });

      let annotationStateReadyBinding: (() => void) | undefined;

      const updateReadyBinding = () => {
        const isReady = this.isReady;
        if (isReady && annotationStateReadyBinding !== undefined) {
          annotationStateReadyBinding();
          annotationStateReadyBinding = undefined;
        } else if (!isReady && annotationStateReadyBinding === undefined) {
          annotationStateReadyBinding = this.annotationStates.markLoading();
        }
      };
      this.readyStateChanged.add(updateReadyBinding);
      updateReadyBinding();

      const { mouseState } = this.manager.layerSelectedValues;
      this.registerDisposer(
        mouseState.changed.add(() => {
          if (mouseState.active) {
            const { pickedAnnotationLayer } = mouseState;
            if (
              pickedAnnotationLayer !== undefined &&
              this.annotationStates.states.includes(pickedAnnotationLayer)
            ) {
              const existingValue =
                this.annotationDisplayState.hoverState.value;
              if (
                existingValue === undefined ||
                existingValue.id !== mouseState.pickedAnnotationId! ||
                existingValue.partIndex !== mouseState.pickedOffset ||
                existingValue.annotationLayerState !== pickedAnnotationLayer
              ) {
                this.annotationDisplayState.hoverState.value = {
                  id: mouseState.pickedAnnotationId!,
                  partIndex: mouseState.pickedOffset,
                  annotationLayerState: pickedAnnotationLayer,
                };
              }
              return;
            }
          }
          this.annotationDisplayState.hoverState.value = undefined;
        }),
      );
    }

    initializeAnnotationLayerViewTab(tab: AnnotationLayerView) {
      tab;
    }

    // Returns the currently pinned/iterated selected annotation for this layer
    // (the one navigated to via select-next/select-previous), or undefined.
    getSelectedAnnotationContext():
      | { annotationLayerState: AnnotationLayerState; annotationId: string }
      | undefined {
      const selectionState = this.manager.root.selectionState.value;
      if (selectionState === undefined) return undefined;
      const layerSelectionState = selectionState.layers.find(
        (s) => s.layer === this,
      )?.state;
      if (layerSelectionState === undefined) return undefined;
      const { annotationId } = layerSelectionState;
      if (annotationId === undefined) return undefined;
      const annotationLayerState = this.annotationStates.states.find(
        (state) =>
          state.sourceIndex === layerSelectionState.annotationSourceIndex &&
          (layerSelectionState.annotationSubsource === undefined ||
            state.subsourceId === layerSelectionState.annotationSubsource) &&
          (layerSelectionState.annotationSubsubsourceId === undefined ||
            state.subsubsourceId ===
              layerSelectionState.annotationSubsubsourceId),
      );
      if (annotationLayerState === undefined) return undefined;
      return { annotationLayerState, annotationId };
    }

    // Selects the annotation `offset` positions away from the currently
    // selected one, treating every attached annotation source as a single flat
    // list so navigation crosses source boundaries. The target index is clamped
    // into range, so any integer offset is handled and navigation stops at the
    // ends of the list.
    shiftSelectedIndexBy(offset: number) {
      const context = this.getSelectedAnnotationContext();
      if (context === undefined) return;
      const { annotationLayerState, annotationId } = context;
      const entries =
        this.annotationListOrder ??
        this.annotationStates.states.flatMap((state) =>
          Array.from(state.source, (annotation) => ({ annotation, state })),
        );
      const selectedIndex = entries.findIndex(
        (entry) =>
          entry.state === annotationLayerState &&
          entry.annotation.id === annotationId,
      );
      if (selectedIndex === -1) return;
      const targetIndex = Math.max(
        0,
        Math.min(entries.length - 1, selectedIndex + offset),
      );
      if (targetIndex === selectedIndex) return;
      const { annotation, state } = entries[targetIndex];
      this.selectAnnotation(state, annotation.id, true);
      moveToAnnotation(this, annotation, state);
    }

    restoreState(specification: any) {
      super.restoreState(specification);
      this.annotationDisplayState.color.restoreState(
        specification[ANNOTATION_COLOR_JSON_KEY],
      );
    }

    captureSelectionState(
      state: this["selectionState"],
      mouseState: MouseSelectionState,
    ) {
      super.captureSelectionState(state, mouseState);
      const annotationLayer = mouseState.pickedAnnotationLayer;
      if (
        annotationLayer === undefined ||
        !this.annotationStates.states.includes(annotationLayer)
      ) {
        return;
      }

      state.annotationId = mouseState.pickedAnnotationId;
      state.annotationType = mouseState.pickedAnnotationType;
      state.annotationBuffer = new Uint8Array(
        mouseState.pickedAnnotationBuffer!,
        mouseState.pickedAnnotationBufferBaseOffset!,
      );
      state.annotationIndex = mouseState.pickedAnnotationIndex!;
      state.annotationCount = mouseState.pickedAnnotationCount!;
      state.annotationInstanceIndex = mouseState.pickedAnnotationInstanceIndex!;
      state.annotationInstanceCount = mouseState.pickedAnnotationInstanceCount!;
      state.annotationPartIndex = mouseState.pickedOffset;
      state.annotationSourceIndex = annotationLayer.sourceIndex;
      state.annotationSubsource = annotationLayer.subsourceId;
      state.annotationSubsubsourceId = annotationLayer.subsubsourceId;
    }

    displayAnnotationState(
      state: this["selectionState"],
      parent: HTMLElement,
      context: RefCounted,
    ): boolean {
      if (state.annotationId === undefined) return false;
      const annotationLayer = this.annotationStates.states.find(
        (x) =>
          x.sourceIndex === state.annotationSourceIndex &&
          x.subsubsourceId === state.annotationSubsubsourceId &&
          (state.annotationSubsource === undefined ||
            x.subsourceId === state.annotationSubsource),
      );
      if (annotationLayer === undefined) return false;
      const reference = context.registerDisposer(
        annotationLayer.source.getReference(state.annotationId),
      );
      let newAnnotation = reference.value;
      // Throttle updates to avoid excessive annotation source changes
      // (e.g. rapid color picker or number button use).
      const throttledUpdate = context.registerCancellable(
        throttle(() => {
          if (!newAnnotation) return;
          // While committing, suppress selection details updates.
          // This is as the user input has already applied the updates
          // so rebuilding the selection details is unnecessary and causes
          // side effects. E.g. the color picker closes immediately
          // and scroll jumps to the top.
          this.allowDependentAnnotationViewUpdate.value = false;
          try {
            annotationLayer.source.update(reference, newAnnotation);
            annotationLayer.source.commit(reference);
          } finally {
            // Flag to block the view updates resets after commit
            this.allowDependentAnnotationViewUpdate.value = true;
          }
        }, 500),
      );

      const watchableVisibility = context.registerDisposer(
        new AggregateWatchableValue(() => ({
          annotation: reference,
          chunkTransform: annotationLayer.chunkTransform,
        })),
      );

      const watchableShouldUpdate = context.registerDisposer(
        new ConditionalWatchableValue(
          watchableVisibility,
          this.allowDependentAnnotationViewUpdate,
        ),
      );

      parent.appendChild(
        context.registerDisposer(
          new DependentViewWidget(
            watchableShouldUpdate,
            ({ annotation, chunkTransform }, parent, context) => {
              let statusText: string | undefined;
              if (annotation == null) {
                if (
                  state.annotationType !== undefined &&
                  state.annotationBuffer !== undefined
                ) {
                  const handler = annotationTypeHandlers[state.annotationType];
                  const rank = annotationLayer.source.rank;
                  const numGeometryBytes = handler.serializedBytes(rank);
                  const baseOffset = state.annotationBuffer.byteOffset;
                  const dataView = new DataView(state.annotationBuffer.buffer);
                  const isLittleEndian = Endianness.LITTLE === ENDIANNESS;
                  const { properties } = annotationLayer.source;
                  const annotationPropertySerializer =
                    new AnnotationPropertySerializer(
                      rank,
                      numGeometryBytes,
                      properties.value,
                    );
                  const annotationIndex = state.annotationInstanceIndex!;
                  const annotationCount = state.annotationInstanceCount!;
                  annotation = handler.deserialize(
                    dataView,
                    baseOffset +
                      annotationPropertySerializer.propertyGroupBytes[0] *
                        annotationIndex,
                    isLittleEndian,
                    rank,
                    state.annotationId!,
                    annotationPropertySerializer.propertyGroupBytes[0],
                  );
                  annotationPropertySerializer.deserialize(
                    dataView,
                    baseOffset,
                    annotationIndex,
                    annotationCount,
                    isLittleEndian,
                    (annotation.properties = new Array(
                      properties.value.length,
                    )),
                  );
                  if (annotationLayer.source.hasNonSerializedProperties()) {
                    statusText = "Loading...";
                  }
                } else {
                  statusText =
                    annotation === null ? "Annotation not found" : "Loading...";
                }
              }

              if (annotation != null) {
                const layerRank =
                  chunkTransform.error === undefined
                    ? chunkTransform.layerRank
                    : 0;
                const positionGrid = document.createElement("div");
                positionGrid.classList.add(
                  "neuroglancer-selected-annotation-details-position-grid",
                );
                positionGrid.style.gridTemplateColumns = `[icon] 0fr [copy] 0fr repeat(${layerRank}, [dim] 0fr [coord] 0fr) [move] 0fr [delete] 0fr`;
                parent.appendChild(positionGrid);

                const handler = annotationTypeHandlers[annotation.type];
                const icon = document.createElement("div");
                icon.className =
                  "neuroglancer-selected-annotation-details-icon";
                icon.textContent = handler.icon;
                positionGrid.appendChild(icon);

                if (layerRank !== 0) {
                  const { layerDimensionNames } = (
                    chunkTransform as ChunkTransformParameters
                  ).modelTransform;
                  for (let i = 0; i < layerRank; ++i) {
                    const dimElement = document.createElement("div");
                    dimElement.classList.add(
                      "neuroglancer-selected-annotation-details-position-dim",
                    );
                    dimElement.textContent = layerDimensionNames[i];
                    dimElement.style.gridColumn = `dim ${i + 1}`;
                    positionGrid.appendChild(dimElement);
                  }
                  visitTransformedAnnotationGeometry(
                    annotation,
                    chunkTransform as ChunkTransformParameters,
                    (layerPosition, isVector) => {
                      const copyButton = makeCopyButton({
                        title: "Copy position",
                        onClick: () => {
                          setClipboard(
                            layerPosition.map((x) => Math.floor(x)).join(", "),
                          );
                        },
                      });
                      copyButton.style.gridColumn = "copy";
                      positionGrid.appendChild(copyButton);
                      for (let layerDim = 0; layerDim < layerRank; ++layerDim) {
                        const coordElement = document.createElement("div");
                        coordElement.classList.add(
                          "neuroglancer-selected-annotation-details-position-coord",
                        );
                        coordElement.style.gridColumn = `coord ${layerDim + 1}`;
                        coordElement.textContent = Math.floor(
                          layerPosition[layerDim],
                        ).toString();
                        positionGrid.appendChild(coordElement);
                      }
                      if (!isVector) {
                        const moveButton = makeMoveToButton({
                          title: "Move to position",
                          onClick: () => {
                            setLayerPosition(
                              this,
                              chunkTransform,
                              layerPosition,
                            );
                          },
                        });
                        moveButton.style.gridColumn = "move";
                        positionGrid.appendChild(moveButton);
                      }
                    },
                  );
                }

                if (!annotationLayer.source.readonly) {
                  const buttonWrapper = document.createElement("div");
                  const button = makeDeleteButton({
                    title: "Delete annotation",
                    onClick: () => {
                      annotationLayer.source.delete(reference);
                    },
                  });
                  buttonWrapper.classList.add(
                    "neuroglancer-selected-annotation-details-delete",
                  );
                  buttonWrapper.appendChild(button);
                  positionGrid.appendChild(buttonWrapper);
                }

                const {
                  relationships,
                  properties: { value: properties },
                } = annotationLayer.source;
                const sourceReadonly = annotationLayer.source.readonly;
                const defaultProperties =
                  annotationTypeHandlers[annotation.type].defaultProperties(
                    annotation,
                  );
                const allProperties = [
                  ...defaultProperties.properties,
                  ...properties,
                ];
                const allValues = [
                  ...defaultProperties.values,
                  ...annotation.properties,
                ];

                // Add the ID to the annotation details.
                const label = document.createElement("div");
                label.classList.add(
                  "neuroglancer-annotation-property",
                  "neuroglancer-annotation-property-id",
                );
                const idElement = document.createElement("span");
                idElement.classList.add(
                  "neuroglancer-annotation-property-label",
                );
                idElement.textContent = "ID";
                label.appendChild(idElement);
                const idValueElement = document.createElement("span");
                idValueElement.classList.add(
                  "neuroglancer-annotation-property-value",
                );
                idValueElement.textContent = reference.id;
                label.appendChild(idValueElement);
                parent.appendChild(label);

                for (let i = 0, count = allProperties.length; i < count; ++i) {
                  const property = allProperties[i];
                  const value = allValues[i];
                  // Readonly if regular property and source is readonly
                  // or if we have a default property
                  const annotationPropertyIndex =
                    i - defaultProperties.properties.length;
                  const isDefaultProperty = annotationPropertyIndex < 0;
                  const readonlyProperty = sourceReadonly || isDefaultProperty;

                  const label = document.createElement("label");
                  label.classList.add("neuroglancer-annotation-property");

                  const nameWrapper = document.createElement("span");
                  nameWrapper.classList.add(
                    "neuroglancer-annotation-property-name-wrapper",
                  );
                  label.appendChild(nameWrapper);

                  const { description } = property;
                  if (description) {
                    const iconWrapper = makeDescriptionIcon(description);
                    nameWrapper.appendChild(iconWrapper);
                  }

                  const idElement = document.createElement("span");
                  idElement.classList.add(
                    "neuroglancer-annotation-property-label",
                  );
                  idElement.textContent = property.identifier;
                  nameWrapper.appendChild(idElement);

                  const valueElementWrapper = document.createElement("div");
                  let valueElement: HTMLElement | undefined;
                  // Just in case the frontend does not properly prevent
                  // the user from editing read-only properties.
                  const changeFunction = readonlyProperty
                    ? (inputValue: any) => {
                        inputValue;
                      }
                    : (inputValue: any) => {
                        if (newAnnotation == null)
                          newAnnotation = reference.value;
                        if (newAnnotation == null) return;
                        newAnnotation.properties[annotationPropertyIndex] =
                          inputValue;
                        throttledUpdate();
                      };

                  valueElementWrapper.classList.add(
                    "neuroglancer-annotation-property-value-wrapper",
                  );
                  if (property.type.startsWith("rgb")) {
                    // Colors
                    if (readonlyProperty) {
                      valueElementWrapper.appendChild(
                        makeReadonlyColorProperty(
                          value,
                          property.type as AnnotationColorKey,
                        ),
                      );
                    } else {
                      const colorProperty = makeEditableColorProperty(
                        value,
                        property.type as AnnotationColorKey,
                      );
                      valueElementWrapper.appendChild(colorProperty.element);
                      if (property.type === "rgb") {
                        context.registerDisposer(
                          colorProperty.model.changed.add(() => {
                            changeFunction(
                              packColor(colorProperty.color.getRGB()),
                            );
                          }),
                        );
                      } else {
                        const rgbaChangeFunction = () => {
                          const rgb = colorProperty.color.getRGB();
                          const alpha = colorProperty.alpha!.valueAsNumber;
                          const colorVec = vec4.fromValues(
                            rgb[0],
                            rgb[1],
                            rgb[2],
                            alpha,
                          );
                          changeFunction(packColor(colorVec));
                        };
                        context.registerDisposer(
                          colorProperty.model.changed.add(rgbaChangeFunction),
                        );
                        colorProperty.alpha!.addEventListener(
                          "change",
                          rgbaChangeFunction,
                        );
                      }
                    }
                  } else if (property.type === "bool") {
                    if (readonlyProperty) {
                      valueElement = document.createElement("span");
                      valueElement.textContent = value ? "True" : "False";
                    } else {
                      valueElement = makeBoolCheckbox(value, (event) => {
                        if (!event.target) return;
                        changeFunction(
                          (event.target as HTMLInputElement).checked ? 1 : 0,
                        );
                      });
                      valueElementWrapper.style.justifyContent = "center";
                    }
                  } else {
                    // Numeric or enums
                    if (readonlyProperty) {
                      valueElement = document.createElement("span");
                      const valueToSet = formatNumericProperty(
                        property as AnnotationNumericPropertySpec,
                        value,
                      );
                      valueElement.textContent = valueToSet;
                    } else {
                      // Editable properties require knowing the type
                      const propertyAsNum =
                        property as AnnotationNumericPropertySpec;
                      const isEnum = isEnumType(propertyAsNum.enumLabels);
                      if (isEnum) {
                        // Make a dropdown which combines the enum labels and values.
                        const options = [];
                        let optionsHasDefault = false;
                        for (
                          let j = 0;
                          j < propertyAsNum.enumLabels!.length;
                          ++j
                        ) {
                          const optionValue = propertyAsNum.enumValues![j];
                          if (nearlyEqual(optionValue, value, 1e-3)) {
                            optionsHasDefault = true;
                          }
                          options.push({
                            label: propertyAsNum.enumLabels![j],
                            value: optionValue,
                          });
                        }
                        // We need to check if the current value is in the enum values.
                        // Otherwise we need to add it as an option.
                        if (!optionsHasDefault) {
                          options.unshift({
                            label: `Non-schema value`,
                            value: value,
                          });
                        }

                        const select = document.createElement("select");
                        select.name = `neuroglancer-annotation-property-select-${i}`;
                        select.classList.add(
                          "neuroglancer-annotation-property-select",
                        );
                        for (const option of options) {
                          const optionElement =
                            document.createElement("option");
                          optionElement.value = String(option.value);
                          optionElement.textContent = `${option.label} (${numberToStringFixed(option.value, 2)})`;
                          select.appendChild(optionElement);
                        }
                        select.value = String(value);
                        select.addEventListener("change", () => {
                          changeFunction(Number(select.value));
                        });
                        valueElement = select;
                      } else {
                        const input = createBoundedNumberInputElement(value, {
                          dataType: propertyTypeDataType[propertyAsNum.type],
                        });
                        input.classList.add(
                          "neuroglancer-annotation-property-value-input",
                        );
                        input.name = `neuroglancer-annotation-property-value-input-${i}`;
                        valueElement = input;
                        valueElement.addEventListener("change", () => {
                          const inputValue = input.valueAsNumber;
                          if (propertyAsNum.type !== "float32") {
                            changeFunction(Math.floor(inputValue));
                          } else {
                            changeFunction(inputValue);
                          }
                        });
                      }
                    }
                  }
                  if (valueElement) {
                    valueElement.classList.add(
                      "neuroglancer-annotation-property-value",
                    );
                    valueElement.dataset.readonly = readonlyProperty.toString();
                    valueElementWrapper.appendChild(valueElement);
                  }
                  label.appendChild(valueElementWrapper);
                  parent.appendChild(label);
                }

                // Derived (computed) geometric properties: show only those that
                // apply to this annotation (finite value); skip NaN/non-applicable.
                const derivedAnalysis =
                  annotationLayer.displayState.derivedProperties;
                if (
                  derivedAnalysis !== undefined &&
                  derivedAnalysis.schemas.length > 0 &&
                  chunkTransform.error === undefined
                ) {
                  const derivedValues = derivedAnalysis.computeForAnnotation(
                    annotation,
                    chunkTransform,
                  );
                  for (const schema of derivedAnalysis.schemas) {
                    const value = derivedValues.get(schema.identifier);
                    if (value === undefined || !Number.isFinite(value))
                      continue;
                    const baseUnit = schema.baseUnit ?? "";
                    const row = document.createElement("div");
                    row.classList.add("neuroglancer-annotation-property");
                    const nameEl = document.createElement("span");
                    nameEl.classList.add(
                      "neuroglancer-annotation-property-label",
                    );
                    nameEl.textContent = `${schema.identifier} (${prettyUnit(baseUnit)})`;
                    if (schema.description) nameEl.title = schema.description;
                    row.appendChild(nameEl);
                    const valueEl = document.createElement("span");
                    valueEl.classList.add(
                      "neuroglancer-annotation-property-value",
                    );
                    valueEl.textContent = formatDerivedValue(value, baseUnit);
                    row.appendChild(valueEl);
                    parent.appendChild(row);
                  }
                }

                const { relatedSegments } = annotation;
                for (let i = 0, count = relationships.length; i < count; ++i) {
                  const related =
                    relatedSegments === undefined
                      ? new BigUint64Array(0)
                      : relatedSegments[i];
                  if (related.length === 0 && sourceReadonly) continue;
                  const relationshipIndex = i;
                  const relationship = relationships[i];
                  parent.appendChild(
                    context.registerDisposer(
                      makeRelatedSegmentList(
                        relationship,
                        related,
                        annotationLayer.displayState.relationshipStates.get(
                          relationship,
                        ).segmentationState,
                        sourceReadonly
                          ? undefined
                          : (newIds) => {
                              const annotation = reference.value;
                              if (annotation == null) {
                                return;
                              }
                              let { relatedSegments } = annotation;
                              if (relatedSegments === undefined) {
                                relatedSegments =
                                  annotationLayer.source.relationships.map(
                                    () => new BigUint64Array(0),
                                  );
                              } else {
                                relatedSegments = relatedSegments.slice();
                              }
                              relatedSegments[relationshipIndex] = newIds;
                              const newAnnotation = {
                                ...annotation,
                                relatedSegments,
                              };
                              annotationLayer.source.update(
                                reference,
                                newAnnotation,
                              );
                              annotationLayer.source.commit(reference);
                            },
                      ),
                    ).element,
                  );
                }

                if (
                  !annotationLayer.source.readonly ||
                  annotation.description
                ) {
                  if (annotationLayer.source.readonly) {
                    const description = document.createElement("div");
                    description.className =
                      "neuroglancer-annotation-details-description";
                    description.textContent = annotation.description || "";
                    parent.appendChild(description);
                  } else {
                    const description = document.createElement("textarea");
                    description.value = annotation.description || "";
                    description.rows = 3;
                    description.className =
                      "neuroglancer-annotation-details-description";
                    description.placeholder = "Description";
                    description.addEventListener("change", () => {
                      const x = description.value;
                      annotationLayer.source.update(reference, {
                        ...annotation!,
                        description: x ? x : undefined,
                      });
                      annotationLayer.source.commit(reference);
                    });
                    parent.appendChild(description);
                  }
                }
              }
              if (statusText !== undefined) {
                const statusMessage = document.createElement("div");
                statusMessage.classList.add(
                  "neuroglancer-selection-annotation-status",
                );
                statusMessage.textContent = statusText;
                parent.appendChild(statusMessage);
              }
            },
          ),
        ).element,
      );
      return true;
    }

    displaySelectionState(
      state: this["selectionState"],
      parent: HTMLElement,
      context: DependentViewContext,
    ): boolean {
      let displayed = this.displayAnnotationState(state, parent, context);
      if (super.displaySelectionState(state, parent, context)) displayed = true;
      return displayed;
    }

    addLocalAnnotations(
      loadedSubsource: LoadedDataSubsource,
      source: AnnotationSource,
      role: RenderLayerRole,
    ) {
      const { subsourceEntry } = loadedSubsource;
      const state = new AnnotationLayerState({
        localPosition: this.localPosition,
        transform: loadedSubsource.getRenderLayerTransform(),
        source,
        displayState: this.annotationDisplayState,
        dataSource: loadedSubsource.loadedDataSource.layerDataSource,
        subsourceIndex: loadedSubsource.subsourceIndex,
        subsourceId: subsourceEntry.id,
        role,
      });
      this.annotationDisplayState.annotationProperties.value = [];
      this.addAnnotationLayerState(state, loadedSubsource);
    }

    addStaticAnnotations(loadedSubsource: LoadedDataSubsource) {
      const { subsourceEntry } = loadedSubsource;
      const { staticAnnotations } = subsourceEntry.subsource;
      if (staticAnnotations === undefined) return false;
      loadedSubsource.activate(() => {
        this.addLocalAnnotations(
          loadedSubsource,
          staticAnnotations,
          RenderLayerRole.DEFAULT_ANNOTATION,
        );
      });
      return true;
    }

    addAnnotationLayerState(
      state: AnnotationLayerState,
      loadedSubsource: LoadedDataSubsource,
    ) {
      const refCounted = loadedSubsource.activated!;
      refCounted.registerDisposer(this.annotationStates.add(state));
      const annotationLayer = new AnnotationLayer(
        this.manager.chunkManager,
        state.addRef(),
      );
      if (annotationLayer.source instanceof MultiscaleAnnotationSource) {
        const crossSectionRenderLayer =
          new SpatiallyIndexedSliceViewAnnotationLayer({
            annotationLayer: annotationLayer.addRef(),
            renderScaleTarget: this.annotationCrossSectionRenderScaleTarget,
            renderScaleHistogram:
              this.annotationCrossSectionRenderScaleHistogram,
          });
        refCounted.registerDisposer(
          loadedSubsource.messages.addChild(crossSectionRenderLayer.messages),
        );

        const projectionRenderLayer =
          new SpatiallyIndexedPerspectiveViewAnnotationLayer({
            annotationLayer: annotationLayer.addRef(),
            renderScaleTarget: this.annotationProjectionRenderScaleTarget,
            renderScaleHistogram: this.annotationProjectionRenderScaleHistogram,
          });
        refCounted.registerDisposer(
          loadedSubsource.messages.addChild(projectionRenderLayer.messages),
        );

        refCounted.registerDisposer(
          registerNested((context, value) => {
            if (value) {
              context.registerDisposer(
                this.addRenderLayer(crossSectionRenderLayer.addRef()),
              );
              context.registerDisposer(
                this.addRenderLayer(projectionRenderLayer.addRef()),
              );
            }
          }, this.annotationDisplayState.displayUnfiltered),
        );
      }
      {
        const renderLayer = new SliceViewAnnotationLayer(
          annotationLayer,
          this.annotationCrossSectionRenderScaleHistogram,
        );
        refCounted.registerDisposer(this.addRenderLayer(renderLayer));
        refCounted.registerDisposer(
          loadedSubsource.messages.addChild(renderLayer.messages),
        );
      }
      {
        const renderLayer = new PerspectiveViewAnnotationLayer(
          annotationLayer.addRef(),
          this.annotationProjectionRenderScaleHistogram,
        );
        refCounted.registerDisposer(this.addRenderLayer(renderLayer));
        refCounted.registerDisposer(
          loadedSubsource.messages.addChild(renderLayer.messages),
        );
      }
    }

    selectAnnotation(
      annotationLayer: Borrowed<AnnotationLayerState>,
      id: string,
      pin: boolean | "toggle" | "force-unpin",
    ) {
      this.manager.root.selectionState.captureSingleLayerState(
        this,
        (state) => {
          state.annotationId = id;
          state.annotationSourceIndex = annotationLayer.sourceIndex;
          state.annotationSubsource = annotationLayer.subsourceId;
          state.annotationSubsubsourceId = annotationLayer.subsubsourceId;
          return true;
        },
        pin,
      );
    }

    toJSON() {
      const x = super.toJSON();
      x[ANNOTATION_COLOR_JSON_KEY] = this.annotationDisplayState.color.toJSON();
      return x;
    }
  }
  return C;
}

type UserLayerWithAnnotationsClass = ReturnType<
  typeof UserLayerWithAnnotationsMixin
>;

export type UserLayerWithAnnotations =
  InstanceType<UserLayerWithAnnotationsClass>;

function mergeAnnotationConstraints<T extends { fieldId: string }>(
  textConstraints: T[],
  guiConstraints: T[],
): T[] {
  const result = [...textConstraints];
  for (const c of guiConstraints) {
    if (!result.some((tc) => tc.fieldId === c.fieldId)) result.push(c);
  }
  return result;
}

// Compact per-cell formatter for the annotation list: enum → label only,
// bool → +/–, float → 4 sig-figs, int → string.  Color properties excluded.
function formatPropertyForList(
  spec: AnnotationPropertySpec,
  value: number,
): string {
  if (spec.type === "bool") return value ? "+" : "–";
  if (spec.type === "rgb" || spec.type === "rgba") return "";
  if (Number.isNaN(value)) return "NA";
  const numSpec = spec as AnnotationNumericPropertySpec;
  if (numSpec.enumValues !== undefined) {
    const idx = numSpec.enumValues.indexOf(value);
    if (idx !== -1) return numSpec.enumLabels![idx];
  }
  if (spec.type === "float32") return value.toPrecision(4);
  return String(value);
}

/**
 * Format a derived (computed) property value in SI base units.  Linear units
 * (m, s) get an SI prefix; compound units (m^2, m^3) are shown in base units
 * with the pretty unit appended.  NaN (not applicable) renders as "NA".
 */
function formatDerivedValue(
  value: number | undefined,
  baseUnit: string,
): string {
  if (value === undefined || Number.isNaN(value)) return "NA";
  if (baseUnit === "m" || baseUnit === "s") {
    if (value === 0) return `0 ${baseUnit}`;
    // SI prefix selection uses log10, which is NaN for negative values; pick the
    // prefix from the magnitude and re-apply the sign (delta_{dim} is signed).
    const sign = value < 0 ? "-" : "";
    return (
      sign +
      formatScaleWithUnitAsString(Math.abs(value), baseUnit, { precision: 4 })
    );
  }
  return `${value.toPrecision(4)} ${prettyUnit(baseUnit)}`;
}

/** A column shown in the annotation list: a stored property or a derived metric. */
export interface AnnotationListColumn {
  identifier: string;
  /** Stored property spec (value read from annotation.properties). */
  spec?: AnnotationPropertySpec;
  /** SI base unit for a derived column (value read from derivedValues). */
  baseUnit?: string;
  /** Derived value for this annotation, in SI base units (NaN/undefined → NA). */
  derivedValue?: number;
}

export function makeAnnotationListElement(
  layer: UserLayerWithAnnotations,
  annotation: Annotation,
  state: AnnotationLayerState,
  gridTemplate: string,
  globalDimensionIndices: number[],
  localDimensionIndices: number[],
  propertyColumns?: {
    columns: readonly AnnotationListColumn[];
    dimColumnCount: number;
  },
  showTypeColumn = true,
): [HTMLDivElement, number[]] {
  const chunkTransform = state.chunkTransform.value as ChunkTransformParameters;
  const element = document.createElement("div");
  element.classList.add("neuroglancer-annotation-list-entry");
  element.dataset.color = state.displayState.color.toString();
  element.dataset.annotationId = annotation.id;
  element.style.gridTemplateColumns = gridTemplate;
  let icon: HTMLDivElement | undefined;
  if (showTypeColumn) {
    icon = document.createElement("div");
    icon.className = "neuroglancer-annotation-icon";
    icon.textContent = annotationTypeHandlers[annotation.type].icon;
    element.appendChild(icon);
  }

  let deleteButton: HTMLElement | undefined;

  const maybeAddDeleteButton = () => {
    if (!(state.source instanceof AnnotationSource) || state.source.readonly)
      return;
    if (deleteButton !== undefined) return;
    deleteButton = makeDeleteButton({
      title: "Delete annotation",
      onClick: (event) => {
        event.stopPropagation();
        event.preventDefault();
        const ref = state.source.getReference(annotation.id);
        try {
          state.source.delete(ref);
        } finally {
          ref.dispose();
        }
      },
    });
    deleteButton.classList.add("neuroglancer-annotation-list-entry-delete");
    element.appendChild(deleteButton);
  };

  const columnWidths: number[] = [];
  let numRows = 0;
  visitTransformedAnnotationGeometry(
    annotation,
    chunkTransform,
    (layerPosition, isVector) => {
      isVector;
      ++numRows;
      const position = document.createElement("div");
      position.className = "neuroglancer-annotation-position";
      element.appendChild(position);
      let i = 0;

      const addDims = (
        viewDimensionIndices: readonly number[],
        layerDimensionIndices: readonly number[],
      ) => {
        for (const viewDim of viewDimensionIndices) {
          const layerDim = layerDimensionIndices[viewDim];
          if (layerDim !== -1) {
            const coord = Math.floor(layerPosition[layerDim]);
            const coordElement = document.createElement("div");
            const text = coord.toString();
            coordElement.textContent = text;
            coordElement.classList.add("neuroglancer-annotation-coordinate");
            coordElement.style.gridColumn = `dim ${i + 1}`;
            columnWidths[i] = Math.max(columnWidths[i] || 0, text.length);
            position.appendChild(coordElement);
          }
          ++i;
        }
      };
      addDims(
        globalDimensionIndices,
        chunkTransform.modelTransform.globalToRenderLayerDimensions,
      );
      addDims(
        localDimensionIndices,
        chunkTransform.modelTransform.localToRenderLayerDimensions,
      );
      maybeAddDeleteButton();
    },
  );
  if (propertyColumns !== undefined && propertyColumns.columns.length > 0) {
    const { columns, dimColumnCount } = propertyColumns;
    const sourceProps = state.source.properties.value;
    for (let j = 0; j < columns.length; j++) {
      const column = columns[j];
      const propCell = document.createElement("div");
      propCell.classList.add("neuroglancer-annotation-list-property-value");
      propCell.style.gridColumn = `prop ${j + 1}`;
      propCell.style.gridRow = "1";
      let text: string | undefined;
      if (column.baseUnit !== undefined) {
        // Derived (computed) property: value provided on the column descriptor.
        text = formatDerivedValue(column.derivedValue, column.baseUnit);
      } else if (column.spec !== undefined) {
        const propIdx = sourceProps.findIndex(
          (p) => p.identifier === column.identifier,
        );
        if (propIdx >= 0 && propIdx < annotation.properties.length) {
          text = formatPropertyForList(
            column.spec,
            annotation.properties[propIdx] as number,
          );
        }
      }
      if (text !== undefined) {
        propCell.textContent = text;
        columnWidths[dimColumnCount + j] = Math.max(
          columnWidths[dimColumnCount + j] || 0,
          text.length,
        );
      }
      element.appendChild(propCell);
    }
  }
  if (annotation.description && layer.annotationListDescriptionsVisible.value) {
    ++numRows;
    const description = document.createElement("div");
    description.classList.add("neuroglancer-annotation-description");
    description.style.gridColumn = "content / -1";
    description.textContent = annotation.description;
    element.appendChild(description);
  }
  if (icon !== undefined) {
    icon.style.gridRow = `span ${numRows}`;
  }
  if (deleteButton !== undefined) {
    deleteButton.style.gridRow = `span ${numRows}`;
  }
  element.addEventListener("mouseenter", () => {
    layer.annotationDisplayState.hoverState.value = {
      id: annotation.id,
      partIndex: 0,
      annotationLayerState: state,
    };
    layer.selectAnnotation(state, annotation.id, false);
  });
  element.addEventListener("action:select-position", (event) => {
    event.stopPropagation();
    layer.selectAnnotation(state, annotation.id, "toggle");
  });
  element.addEventListener("action:pin-annotation", (event) => {
    event.stopPropagation();
    layer.selectAnnotation(state, annotation.id, true);
  });
  element.addEventListener("action:unpin-selected-position", (event) => {
    event.stopPropagation();
    layer.selectAnnotation(state, annotation.id, "force-unpin");
  });
  element.addEventListener("action:move-to-annotation", (event) => {
    event.stopPropagation();
    event.preventDefault();
    moveToAnnotation(layer, annotation, state);
  });
  return [element, columnWidths];
}
