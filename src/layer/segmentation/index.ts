/**
 * @license
 * Copyright 2016 Google Inc.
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

import "#src/layer/segmentation/style.css";

import type { CoordinateTransformSpecification } from "#src/coordinate_transform.js";
import { emptyValidCoordinateSpace } from "#src/coordinate_transform.js";
import type { DataSourceSpecification } from "#src/datasource/index.js";
import {
  LocalDataSource,
  localEquivalencesUrl,
} from "#src/datasource/local.js";
import type {
  LayerActionContext,
  ManagedUserLayer,
  MouseSelectionState,
  UserLayerSelectionState,
} from "#src/layer/index.js";
import {
  LinkedLayerGroup,
  registerLayerType,
  registerLayerTypeDetector,
  registerVolumeLayerType,
  UserLayer,
} from "#src/layer/index.js";
import type { LoadedDataSubsource } from "#src/layer/layer_data_source.js";
import { layerDataSourceSpecificationFromJson } from "#src/layer/layer_data_source.js";
import * as json_keys from "#src/layer/segmentation/json_keys.js";
import { registerLayerControls } from "#src/layer/segmentation/layer_controls.js";
import { SkeletonNodeSelection } from "#src/layer/segmentation/skeleton_node_selection.js";
import { SkeletonSourceConnection } from "#src/layer/segmentation/skeleton_source_connection.js";
import { registerVoxelEditingLayerControls } from "#src/layer/voxel_editing/controls.js";
import { UserLayerWithVoxelEditingMixin } from "#src/layer/voxel_editing/index.js";
import {
  MeshLayer,
  MeshSource,
  MultiscaleMeshLayer,
  MultiscaleMeshSource,
} from "#src/mesh/frontend.js";
import type { RenderLayerTransformOrError } from "#src/render_coordinate_transform.js";
import {
  RenderScaleHistogram,
  trackableRenderScaleTarget,
} from "#src/render_scale_statistics.js";
import type { RenderLayer } from "#src/renderlayer.js";
import {
  DEFAULT_USER_MAIN_SEGMENT_COLOR,
  encodeSegmentPropertyShaderDefinition,
  getCssColor,
  SegmentColorHash,
  SegmentColorUserShaderManager,
} from "#src/segment_color.js";
import { getSegmentEquivalences } from "#src/segmentation_display_state/base.js";
import type {
  SegmentationColorGroupState,
  SegmentationDisplayState,
  SegmentationGroupState,
} from "#src/segmentation_display_state/frontend.js";
import {
  augmentSegmentId,
  bindSegmentListWidth,
  getBaseObjectColors,
  makeSegmentWidget,
  maybeAugmentSegmentId,
  registerCallbackWhenSegmentationDisplayStateChanged,
  SegmentSelectionState,
  Uint64MapEntry,
} from "#src/segmentation_display_state/frontend.js";
import type {
  PreprocessedSegmentPropertyMap,
  SegmentPropertyMap,
} from "#src/segmentation_display_state/property_map.js";
import { getPreprocessedSegmentPropertyMap } from "#src/segmentation_display_state/property_map.js";
import { LocalSegmentationGraphSource } from "#src/segmentation_graph/local.js";
import { VisibleSegmentEquivalencePolicy } from "#src/segmentation_graph/segment_id.js";
import type {
  SegmentationGraphSource,
  SegmentationGraphSourceConnection,
} from "#src/segmentation_graph/source.js";
import { SegmentationGraphSourceTab } from "#src/segmentation_graph/source.js";
import { SharedDisjointUint64Sets } from "#src/shared_disjoint_sets.js";
import { SharedWatchableValue } from "#src/shared_watchable_value.js";
import type { EditableSkeletonSource } from "#src/skeleton/edit/edit_commands.js";
import { SpatialSkeletonEditSession } from "#src/skeleton/edit/spatial_skeleton_edit_session.js";
import { SkeletonDataSourceState } from "#src/skeleton/find_path/find_path.js";
import { attachFindPath } from "#src/skeleton/find_path/find_path_attachment.js";
import {
  PerspectiveViewSkeletonLayer,
  SkeletonLayer,
  SkeletonRenderingOptions,
  SliceViewPanelSkeletonLayer,
} from "#src/skeleton/frontend.js";
import type { SkeletonNodeAccess } from "#src/skeleton/navigation.js";
import { SkeletonBrowseState } from "#src/skeleton/node_attributes.js";
import type { MultiscaleSpatiallyIndexedSkeletonSource } from "#src/skeleton/spatial/frontend.js";
import { SkeletonOverlaySegments } from "#src/skeleton/spatial/overlay_segments.js";
import {
  PerspectiveViewSpatiallyIndexedSkeletonLayer,
  SliceViewPanelSpatiallyIndexedSkeletonLayer,
  SpatiallyIndexedSkeletonLayer,
  type SpatiallyIndexedSkeletonLayerDisplayState,
} from "#src/skeleton/spatial/skeleton_render_layer.js";
import { DataType, VolumeType } from "#src/sliceview/volume/base.js";
import { MultiscaleVolumeChunkSource } from "#src/sliceview/volume/frontend.js";
import { SegmentationRenderLayer } from "#src/sliceview/volume/segmentation_renderlayer.js";
import { StatusMessage } from "#src/status.js";
import { trackableAlphaValue } from "#src/trackable_alpha.js";
import { TrackableBoolean } from "#src/trackable_boolean.js";
import type {
  TrackableValueInterface,
  WatchableValueInterface,
} from "#src/trackable_value.js";
import {
  AggregateWatchableValue,
  IndirectTrackableValue,
  IndirectWatchableValue,
  makeCachedDerivedWatchableValue,
  makeCachedLazyDerivedWatchableValue,
  observeWatchable,
  registerNested,
  registerNestedSync,
  TrackableValue,
  WatchableValue,
} from "#src/trackable_value.js";
import { UserLayerWithAnnotationsMixin } from "#src/ui/annotations.js";
import { SegmentDisplayTab } from "#src/ui/segment_list.js";
import { registerSegmentSelectTools } from "#src/ui/segment_select_tools.js";
import { registerSegmentSplitMergeTools } from "#src/ui/segment_split_merge_tools.js";
import { DisplayOptionsTab } from "#src/ui/segmentation_display_options_tab.js";
import { registerSpatialSkeletonEditTool } from "#src/ui/skeleton_edit_tools.js";
import { registerSpatialSkeletonFindPathTool } from "#src/ui/skeleton_find_path_tool.js";
import {
  displayProvisionalSkeletonSegment,
  displaySkeletonNodeSelection,
} from "#src/ui/skeleton_selection_details.js";
import { registerSkeletonTabs } from "#src/ui/skeleton_tab.js";
import { registerVoxelEditingTools } from "#src/ui/voxel_editing.js";
import { Uint64Map } from "#src/uint64_map.js";
import { Uint64OrderedSet } from "#src/uint64_ordered_set.js";
import { Uint64Set } from "#src/uint64_set.js";
import type { TypedArray } from "#src/util/array.js";
import { gatherUpdate } from "#src/util/array.js";
import {
  packColor,
  parseRGBColorSpecification,
  serializeColor,
  TrackableOptionalRGB,
  unpackRGB,
} from "#src/util/color.js";
import type { Borrowed, Owned } from "#src/util/disposable.js";
import { RefCounted } from "#src/util/disposable.js";
import type { vec3 } from "#src/util/geom.js";
import { vec4 } from "#src/util/geom.js";
import {
  parseArray,
  parseUint64,
  verifyFiniteNonNegativeFloat,
  verifyObjectAsMap,
  verifyOptionalObjectProperty,
  verifyString,
} from "#src/util/json.js";
import { NullarySignal, Signal } from "#src/util/signal.js";
import {
  SEGMENTATION_ERASE_SENTINEL,
  EMPTY_VOXEL_VALUE,
  type PaintValueGetter,
} from "#src/voxel_editing/base.js";
import { VoxelEditingPreviewRenderLayerMixin } from "#src/voxel_editing/preview_render_layer.js";
import { GLBuffer } from "#src/webgl/buffer.js";
import type { WatchableShaderError } from "#src/webgl/dynamic_shader.js";
import {
  makeAggregateWatchableShaderError,
  makeTrackableFragmentMain,
  makeWatchableShaderError,
  parameterizedEmitterDependentShaderGetter,
} from "#src/webgl/dynamic_shader.js";
import {
  FramebufferConfiguration,
  makeTextureBuffers,
} from "#src/webgl/offscreen.js";
import type { ShaderModule } from "#src/webgl/shader.js";
import {
  getFallbackBuilderState,
  parseShaderUiControls,
  ShaderControlState,
  type ShaderDataContext,
} from "#src/webgl/shader_ui_controls.js";
import type { DependentViewContext } from "#src/widget/dependent_view_widget.js";
import { DependentViewWidget } from "#src/widget/dependent_view_widget.js";
import { registerLayerShaderControlsTool } from "#src/widget/shader_controls.js";

const MAX_LAYER_BAR_UI_INDICATOR_COLORS = 6;
const MAX_LAYER_BAR_SEGMENTS_TO_CHECK = 10_000;
const emptySegmentColorShaderModule: ShaderModule = () => {};

export function getSegmentColorShaderDataContext(
  segmentPropertyMap: PreprocessedSegmentPropertyMap | undefined,
  isReady: boolean,
): ShaderDataContext | null {
  if (!isReady) return null;
  if (segmentPropertyMap === undefined) return {};
  const properties = new Map<string, DataType>();
  const values = new Map<string, TypedArray<ArrayBuffer>>();
  for (const property of segmentPropertyMap.numericalProperties) {
    properties.set(property.id, property.dataType);
    values.set(property.id, property.values);
  }
  const getPropertyValueExpression = (property: string) => {
    const identifier =
      SegmentColorUserShaderManager.getNumericalPropertyShaderIdentifier(
        segmentPropertyMap,
        property,
      );
    if (identifier === undefined) {
      throw new Error(`Unknown numerical property: ${property}`);
    }
    return identifier;
  };
  return {
    properties,
    values,
    propertySource: "segment",
    getPropertyValueExpression,
    segmentPropertyMap,
  };
}

export class SegmentationUserLayerGroupState
  extends RefCounted
  implements SegmentationGroupState
{
  specificationChanged = new Signal();
  constructor(public layer: SegmentationUserLayer) {
    super();
    const { specificationChanged } = this;
    this.hideSegmentZero.changed.add(specificationChanged.dispatch);
    this.segmentQuery.changed.add(specificationChanged.dispatch);

    const { selectedSegments } = this;
    const visibleSegments = (this.visibleSegments = this.registerDisposer(
      Uint64Set.makeWithCounterpart(layer.manager.rpc),
    ));
    this.segmentEquivalences = this.registerDisposer(
      SharedDisjointUint64Sets.makeWithCounterpart(
        layer.manager.rpc,
        layer.registerDisposer(
          makeCachedDerivedWatchableValue(
            (x) =>
              x?.visibleSegmentEquivalencePolicy ||
              VisibleSegmentEquivalencePolicy.MIN_REPRESENTATIVE,
            [this.graph],
          ),
        ),
      ),
    );

    this.temporaryVisibleSegments = layer.registerDisposer(
      Uint64Set.makeWithCounterpart(layer.manager.rpc),
    );
    this.temporarySegmentEquivalences = layer.registerDisposer(
      SharedDisjointUint64Sets.makeWithCounterpart(
        layer.manager.rpc,
        this.segmentEquivalences.disjointSets.visibleSegmentEquivalencePolicy,
      ),
    );
    this.useTemporaryVisibleSegments = layer.registerDisposer(
      SharedWatchableValue.make(layer.manager.rpc, false),
    );
    this.useTemporarySegmentEquivalences = layer.registerDisposer(
      SharedWatchableValue.make(layer.manager.rpc, false),
    );

    visibleSegments.changed.add(specificationChanged.dispatch);
    selectedSegments.changed.add(specificationChanged.dispatch);
    selectedSegments.changed.add((x, add) => {
      if (!add) {
        if (x) {
          visibleSegments.delete(x);
        } else {
          visibleSegments.clear();
        }
      }
    });
    visibleSegments.changed.add((x, add) => {
      if (add) {
        if (x) {
          selectedSegments.add(x);
        }
      }
    });
  }

  restoreState(specification: unknown) {
    verifyOptionalObjectProperty(
      specification,
      json_keys.HIDE_SEGMENT_ZERO_JSON_KEY,
      (value) => this.hideSegmentZero.restoreState(value),
    );
    verifyOptionalObjectProperty(
      specification,
      json_keys.EQUIVALENCES_JSON_KEY,
      (value) => {
        this.localGraph.restoreState(value);
      },
    );

    verifyOptionalObjectProperty(
      specification,
      json_keys.SEGMENTS_JSON_KEY,
      (segmentsValue) => {
        const { segmentEquivalences, selectedSegments, visibleSegments } = this;
        parseArray(segmentsValue, (value) => {
          let stringValue = String(value);
          const hidden = stringValue.startsWith("!");
          if (hidden) {
            stringValue = stringValue.substring(1);
          }
          const id = parseUint64(stringValue);
          const segmentId = segmentEquivalences.get(id);
          selectedSegments.add(segmentId);
          if (!hidden) {
            visibleSegments.add(segmentId);
          }
        });
      },
    );
    verifyOptionalObjectProperty(
      specification,
      json_keys.SEGMENT_QUERY_JSON_KEY,
      (value) => this.segmentQuery.restoreState(value),
    );
  }

  toJSON() {
    const x: any = {};
    x[json_keys.HIDE_SEGMENT_ZERO_JSON_KEY] = this.hideSegmentZero.toJSON();
    const { selectedSegments, visibleSegments } = this;
    if (selectedSegments.size > 0) {
      x[json_keys.SEGMENTS_JSON_KEY] = [...selectedSegments].map((segment) => {
        if (visibleSegments.has(segment)) {
          return segment.toString();
        }
        return "!" + segment.toString();
      });
    } else {
      x[json_keys.SEGMENTS_JSON_KEY] = [];
    }
    const { segmentEquivalences } = this;
    if (this.localSegmentEquivalences && segmentEquivalences.size > 0) {
      x[json_keys.EQUIVALENCES_JSON_KEY] = segmentEquivalences.toJSON();
    }
    x[json_keys.SEGMENT_QUERY_JSON_KEY] = this.segmentQuery.toJSON();
    return x;
  }

  assignFrom(other: SegmentationUserLayerGroupState) {
    this.maxIdLength.value = other.maxIdLength.value;
    this.hideSegmentZero.value = other.hideSegmentZero.value;
    this.selectedSegments.assignFrom(other.selectedSegments);
    this.visibleSegments.assignFrom(other.visibleSegments);
    this.segmentEquivalences.assignFrom(other.segmentEquivalences);
  }

  localGraph = new LocalSegmentationGraphSource();
  visibleSegments: Uint64Set;
  selectedSegments = this.registerDisposer(new Uint64OrderedSet());

  segmentPropertyMap = new WatchableValue<
    PreprocessedSegmentPropertyMap | undefined
  >(undefined);
  graph = new WatchableValue<SegmentationGraphSource | undefined>(undefined);
  segmentEquivalences: SharedDisjointUint64Sets;
  localSegmentEquivalences = false;
  maxIdLength = new WatchableValue(1);
  hideSegmentZero = new TrackableBoolean(true, true);
  segmentQuery = new TrackableValue<string>("", verifyString);

  temporaryVisibleSegments: Uint64Set;
  temporarySegmentEquivalences: SharedDisjointUint64Sets;
  useTemporaryVisibleSegments: SharedWatchableValue<boolean>;
  useTemporarySegmentEquivalences: SharedWatchableValue<boolean>;
}

export class SegmentationUserLayerColorGroupState
  extends RefCounted
  implements SegmentationColorGroupState
{
  specificationChanged = new Signal();
  constructor(public layer: SegmentationUserLayer) {
    super();
    const { specificationChanged } = this;
    this.segmentColorHash.changed.add(specificationChanged.dispatch);
    this.segmentStatedColors.changed.add(specificationChanged.dispatch);
    this.tempSegmentStatedColors2d.changed.add(specificationChanged.dispatch);
    this.segmentDefaultColor.changed.add(specificationChanged.dispatch);
    this.tempSegmentDefaultColor2d.changed.add(specificationChanged.dispatch);
    this.highlightColor.changed.add(specificationChanged.dispatch);
  }

  restoreState(specification: unknown) {
    verifyOptionalObjectProperty(
      specification,
      json_keys.COLOR_SEED_JSON_KEY,
      (value) => this.segmentColorHash.restoreState(value),
    );
    verifyOptionalObjectProperty(
      specification,
      json_keys.SEGMENT_DEFAULT_COLOR_JSON_KEY,
      (value) => this.segmentDefaultColor.restoreState(value),
    );
    verifyOptionalObjectProperty(
      specification,
      json_keys.SEGMENT_STATED_COLORS_JSON_KEY,
      (y) => {
        const result = verifyObjectAsMap(y, (x) =>
          parseRGBColorSpecification(String(x)),
        );
        for (const [idStr, colorVec] of result) {
          const id = parseUint64(idStr);
          const color = BigInt(packColor(colorVec));
          this.segmentStatedColors.set(id, color);
        }
      },
    );
  }

  toJSON() {
    const x: any = {};
    x[json_keys.COLOR_SEED_JSON_KEY] = this.segmentColorHash.toJSON();
    x[json_keys.SEGMENT_DEFAULT_COLOR_JSON_KEY] =
      this.segmentDefaultColor.toJSON();
    const { segmentStatedColors } = this;
    if (segmentStatedColors.size > 0) {
      const j: any = (x[json_keys.SEGMENT_STATED_COLORS_JSON_KEY] = {});
      for (const [key, value] of segmentStatedColors) {
        j[key.toString()] = serializeColor(unpackRGB(Number(value)));
      }
    }
    return x;
  }

  assignFrom(other: SegmentationUserLayerColorGroupState) {
    this.segmentColorHash.value = other.segmentColorHash.value;
    this.segmentStatedColors.assignFrom(other.segmentStatedColors);
    this.tempSegmentStatedColors2d.assignFrom(other.tempSegmentStatedColors2d);
    this.segmentDefaultColor.value = other.segmentDefaultColor.value;
    this.highlightColor.value = other.highlightColor.value;
  }

  segmentColorHash = SegmentColorHash.getDefault();
  segmentStatedColors = this.registerDisposer(new Uint64Map());
  tempSegmentStatedColors2d = this.registerDisposer(new Uint64Map());
  segmentDefaultColor = new TrackableOptionalRGB();
  tempSegmentDefaultColor2d = new WatchableValue<vec3 | vec4 | undefined>(
    undefined,
  );
  highlightColor = new WatchableValue<vec4 | undefined>(undefined);
}

class LinkedSegmentationGroupState<
  State extends
    | SegmentationUserLayerGroupState
    | SegmentationUserLayerColorGroupState,
>
  extends RefCounted
  implements WatchableValueInterface<State>
{
  private curRoot: SegmentationUserLayer | undefined;
  private curGroupState: Owned<State> | undefined;
  get changed() {
    return this.linkedGroup.root.changed;
  }
  get value() {
    const root = this.linkedGroup.root.value as SegmentationUserLayer;
    if (root !== this.curRoot) {
      this.curRoot = root;
      const groupState = root.displayState[this.propertyName] as State;
      if (root === this.linkedGroup.layer) {
        const { curGroupState } = this;
        if (curGroupState !== undefined) {
          groupState.assignFrom(curGroupState as any);
          curGroupState.dispose();
        }
      }
      this.curGroupState = groupState.addRef() as State;
    }
    return this.curGroupState!;
  }
  disposed() {
    this.curGroupState?.dispose();
  }
  constructor(
    public linkedGroup: LinkedLayerGroup,
    private propertyName: State extends SegmentationUserLayerGroupState
      ? "originalSegmentationGroupState"
      : "originalSegmentationColorGroupState",
  ) {
    super();
    this.value;
  }
}

class SegmentationUserLayerDisplayState implements SegmentationDisplayState {
  private getSegmentColorShader;

  segmentColorShaderControlState: ShaderControlState;
  segmentationColorUserShader: SegmentColorUserShaderManager;

  constructor(public layer: SegmentationUserLayer) {
    // Even though `SegmentationUserLayer` assigns this to its `displayState` property, redundantly
    // assign it here first in order to allow it to be accessed by `segmentationGroupState`.
    layer.displayState = this;

    this.skeletonRenderingOptions = new SkeletonRenderingOptions(layer);
    this.shaderError = makeAggregateWatchableShaderError(this.layer, [
      this.volumeShaderError,
      this.meshShaderError,
      this.offscreenShaderError,
    ]);

    this.linkedSegmentationGroup = layer.registerDisposer(
      new LinkedLayerGroup(
        layer.manager.rootLayers,
        layer,
        (userLayer) => userLayer instanceof SegmentationUserLayer,
        (userLayer: SegmentationUserLayer) =>
          userLayer.displayState.linkedSegmentationGroup,
      ),
    );

    this.linkedSegmentationColorGroup = this.layer.registerDisposer(
      new LinkedLayerGroup(
        layer.manager.rootLayers,
        layer,
        (userLayer) => userLayer instanceof SegmentationUserLayer,
        (userLayer: SegmentationUserLayer) =>
          userLayer.displayState.linkedSegmentationColorGroup,
      ),
    );

    this.originalSegmentationGroupState = layer.registerDisposer(
      new SegmentationUserLayerGroupState(layer),
    );

    this.originalSegmentationColorGroupState = layer.registerDisposer(
      new SegmentationUserLayerColorGroupState(layer),
    );

    this.transparentPickEnabled = layer.pick;

    this.useTempSegmentStatedColors2d = layer.registerDisposer(
      SharedWatchableValue.make(layer.manager.rpc, false),
    );

    this.segmentationGroupState = this.layer.registerDisposer(
      new LinkedSegmentationGroupState<SegmentationUserLayerGroupState>(
        this.linkedSegmentationGroup,
        "originalSegmentationGroupState",
      ),
    );
    this.segmentationColorGroupState = this.layer.registerDisposer(
      new LinkedSegmentationGroupState<SegmentationUserLayerColorGroupState>(
        this.linkedSegmentationColorGroup,
        "originalSegmentationColorGroupState",
      ),
    );

    this.selectSegment = layer.selectSegment;
    this.filterBySegmentLabel = layer.filterBySegmentLabel;

    this.hideSegmentZero = this.layer.registerDisposer(
      new IndirectWatchableValue(
        this.segmentationGroupState,
        (group) => group.hideSegmentZero,
      ),
    );
    this.segmentColorHash = this.layer.registerDisposer(
      new IndirectTrackableValue(
        this.segmentationColorGroupState,
        (group) => group.segmentColorHash,
      ),
    );
    this.segmentStatedColors = this.layer.registerDisposer(
      new IndirectTrackableValue(
        this.segmentationColorGroupState,
        (group) => group.segmentStatedColors,
      ),
    );
    this.tempSegmentStatedColors2d = this.layer.registerDisposer(
      new IndirectTrackableValue(
        this.segmentationColorGroupState,
        (group) => group.tempSegmentStatedColors2d,
      ),
    );
    this.segmentDefaultColor = this.layer.registerDisposer(
      new IndirectTrackableValue(
        this.segmentationColorGroupState,
        (group) => group.segmentDefaultColor,
      ),
    );
    this.tempSegmentDefaultColor2d = this.layer.registerDisposer(
      new IndirectTrackableValue(
        this.segmentationColorGroupState,
        (group) => group.tempSegmentDefaultColor2d,
      ),
    );
    this.highlightColor = this.layer.registerDisposer(
      new IndirectTrackableValue(
        this.segmentationColorGroupState,
        (group) => group.highlightColor,
      ),
    );
    this.segmentQuery = this.layer.registerDisposer(
      new IndirectWatchableValue(
        this.segmentationGroupState,
        (group) => group.segmentQuery,
      ),
    );
    this.segmentPropertyMap = this.layer.registerDisposer(
      new IndirectWatchableValue(
        this.segmentationGroupState,
        (group) => group.segmentPropertyMap,
      ),
    );

    this.segmentColorShaderControlState = this.layer.registerDisposer(
      new ShaderControlState(
        this.fragmentSegmentColor,
        makeCachedLazyDerivedWatchableValue(
          getSegmentColorShaderDataContext,
          this.segmentPropertyMap,
          this.layer.isReadyWatchable,
        ),
        undefined,
        {},
        DEFAULT_USER_MAIN_SEGMENT_COLOR,
      ),
    );

    const gl = this.layer.manager.chunkManager.chunkQueueManager.gl;
    this.segmentationColorUserShader = this.layer.registerDisposer(
      new SegmentColorUserShaderManager(this, gl),
    );
    this.segmentColorFramebuffer = this.layer.registerDisposer(
      new FramebufferConfiguration(gl, {
        colorBuffers: makeTextureBuffers(gl, 1),
      }),
    );
    this.segmentColorVertexArray = gl.createVertexArray();
    this.layer.registerDisposer(() => {
      gl.deleteVertexArray(this.segmentColorVertexArray);
    });
    this.segmentColorIdBuffer = this.layer.registerDisposer(new GLBuffer(gl));
    this.getSegmentColorShader = this.makeSegmentColorShaderGetter();
  }

  private segmentColorFramebuffer;
  private segmentColorVertexArray;
  private segmentColorIdBuffer;

  segmentSelectionState = new SegmentSelectionState();
  selectedAlpha = trackableAlphaValue(0.5);
  saturation = trackableAlphaValue(1.0);
  notSelectedAlpha = trackableAlphaValue(0);
  tempNotSelectedAlpha2d = new WatchableValue<number | undefined>(undefined);
  hoverHighlight = new TrackableBoolean(true, true);
  silhouetteRendering = new TrackableValue<number>(
    0,
    verifyFiniteNonNegativeFloat,
    0,
  );
  objectAlpha = trackableAlphaValue(1.0);
  hiddenObjectAlpha = trackableAlphaValue(0.5);
  spatialSkeletonSpacingTarget2d = trackableRenderScaleTarget(8);
  spatialSkeletonSpacingTarget3d = trackableRenderScaleTarget(8);
  spatialSkeletonSpacingHistogram2d = new RenderScaleHistogram();
  spatialSkeletonSpacingHistogram3d = new RenderScaleHistogram();
  skeletonBrowse = new SkeletonBrowseState();
  ignoreNullVisibleSet = new TrackableBoolean(true, true);
  skeletonRenderingOptions: SkeletonRenderingOptions;
  volumeShaderError = makeWatchableShaderError();
  meshShaderError = makeWatchableShaderError();
  offscreenShaderError = makeWatchableShaderError();
  shaderError: WatchableShaderError;
  fragmentSegmentColor = makeTrackableFragmentMain(
    DEFAULT_USER_MAIN_SEGMENT_COLOR,
  );

  renderScaleHistogram = new RenderScaleHistogram();
  renderScaleTarget = trackableRenderScaleTarget(1);
  selectSegment: SegmentationDisplayState["selectSegment"];
  transparentPickEnabled: TrackableBoolean;
  baseSegmentColoring = new TrackableBoolean(false, false);
  baseSegmentHighlighting = new TrackableBoolean(false, false);
  useTempSegmentStatedColors2d: SharedWatchableValue<boolean>;
  hasVolume = new TrackableBoolean(false, false);

  filterBySegmentLabel: (id: bigint) => void;

  moveToSegment = (id: bigint) => {
    this.layer.moveToSegment(id);
  };

  makeSegmentColorShaderGetter = () => {
    const parameters = this.layer.registerDisposer(
      new AggregateWatchableValue(() => ({
        segmentColorParameters:
          this.segmentationColorUserShader.shaderParameters,
        segmentColorProperties: this.segmentationColorUserShader.usedProperties,
        shaderBuilderState: this.segmentColorShaderControlState.builderState,
      })),
    );
    const fallbackParameters = new WatchableValue({
      segmentColorParameters:
        this.segmentationColorUserShader.shaderParameters.value,
      segmentColorProperties: [],
      shaderBuilderState: getFallbackBuilderState(
        parseShaderUiControls(DEFAULT_USER_MAIN_SEGMENT_COLOR),
      ),
    });
    return parameterizedEmitterDependentShaderGetter(
      this.layer,
      this.layer.manager.chunkManager.chunkQueueManager.gl,
      {
        memoizeKey: `segmentation/ColorShader`,
        parameters,
        fallbackParameters,
        encodeParameters: (p) => {
          return `${p.shaderBuilderState.key}/${JSON.stringify(p.segmentColorParameters)}/${JSON.stringify(p.segmentColorProperties.map(encodeSegmentPropertyShaderDefinition))}`;
        },
        shaderError: this.layer.displayState.offscreenShaderError,
        defineShader: (
          builder,
          { segmentColorParameters, shaderBuilderState },
        ) => {
          this.segmentationColorUserShader.defineShader(
            builder,
            /*fragment=*/ false,
            shaderBuilderState,
            segmentColorParameters,
          );
          builder.addAttribute("highp uvec2", "aID");
          builder.addUniform("highp float", "uFramebufferWidth");
          builder.addVarying("highp vec4", "vColor");
          const vertexMain = `
float x = 2.0 * (float(gl_VertexID) + 0.5) / uFramebufferWidth - 1.0;
gl_Position = vec4(x, 0.0, 0.0, 1.0);
gl_PointSize = 1.0;
vColor = segmentColorUserShader(uint64_t(aID));
`;
          builder.addVertexMain(vertexMain);
          builder.addOutputBuffer("vec4", "out_fragColor", 0);
          builder.setFragmentMain("out_fragColor = vColor;");
        },
      },
    );
  };

  private tempColor = vec4.create();

  getShaderBaseSegmentColors = (
    ids: readonly bigint[],
    colors: Float32Array = new Float32Array(ids.length * 4),
  ) => {
    const numIds = ids.length;
    if (colors.length < numIds * 4) {
      throw new RangeError("Output color buffer is too small");
    }
    if (numIds === 0) return colors;
    const gl = this.layer.manager.chunkManager.chunkQueueManager.gl;
    // The scissor or blend state of a panel that is drawing would return the previous lookup.
    const scissorTestEnabled = gl.isEnabled(gl.SCISSOR_TEST);
    const blendEnabled = gl.isEnabled(gl.BLEND);
    gl.disable(gl.SCISSOR_TEST);
    gl.disable(gl.BLEND);
    try {
      const { shader, parameters, fallback } = this.getSegmentColorShader(
        emptySegmentColorShaderModule,
      );
      if (shader === null) return;
      const maxBatchSize = Math.min(numIds, gl.maxTextureSize);
      this.segmentColorFramebuffer.bind(maxBatchSize, 1);
      gl.bindVertexArray(this.segmentColorVertexArray);
      shader.bind();
      gl.uniform1f(shader.uniform("uFramebufferWidth"), maxBatchSize);

      const idsData = new Uint32Array(maxBatchSize * 2);
      this.segmentColorIdBuffer.bindToVertexAttribI(shader.attribute("aID"), 2);
      try {
        this.segmentationColorUserShader.enable(
          gl,
          shader,
          parameters.shaderBuilderState,
          { fallback, binding: this.layer },
          parameters.segmentColorParameters,
          {
            segmentDefaultColor: this.segmentDefaultColor.value,
            segmentStatedColors: this.segmentStatedColors.value,
            hoverHighlight: false,
          },
        );
        const segmentEquivalences = getSegmentEquivalences(
          this.segmentationGroupState.value,
        );
        const baseSegmentColoring = this.baseSegmentColoring.value;
        const data = new Uint8Array(4 * maxBatchSize);
        for (let batchStart = 0; batchStart < numIds;) {
          const batchSize = Math.min(maxBatchSize, numIds - batchStart);
          for (let i = 0; i < batchSize; ++i) {
            const inputId = ids[batchStart + i];
            const id = baseSegmentColoring
              ? inputId
              : segmentEquivalences.get(inputId);
            idsData[2 * i] = Number(id & 0xffffffffn);
            idsData[2 * i + 1] = Number(id >> 32n);
          }
          this.segmentColorIdBuffer.setData(
            idsData.subarray(0, batchSize * 2),
            WebGL2RenderingContext.STREAM_DRAW,
          );
          gl.drawArrays(gl.POINTS, 0, batchSize);
          gl.readPixels(
            0,
            0,
            batchSize,
            1,
            WebGL2RenderingContext.RGBA,
            WebGL2RenderingContext.UNSIGNED_BYTE,
            data,
          );
          const outputOffset = batchStart * 4;
          for (let i = 0; i < batchSize * 4; ++i) {
            colors[outputOffset + i] = data[i] / 255.0;
          }
          batchStart += batchSize;
        }
      } finally {
        this.segmentationColorUserShader.disable(
          gl,
          shader,
          parameters.segmentColorParameters,
        );
      }
      return colors;
    } finally {
      // UI color lookups run between render stages; release the bindings
      // changed by this lookup before the next stage starts.
      this.segmentColorFramebuffer.unbind();
      gl.useProgram(null);
      gl.bindVertexArray(null);
      gl.bindBuffer(gl.ARRAY_BUFFER, null);
      if (scissorTestEnabled) gl.enable(gl.SCISSOR_TEST);
      if (blendEnabled) gl.enable(gl.BLEND);
    }
  };

  getShaderBaseSegmentColor = (id: bigint) => {
    const colors = this.getShaderBaseSegmentColors([id], this.tempColor);
    return colors === undefined ? undefined : this.tempColor;
  };

  linkedSegmentationGroup: LinkedLayerGroup;
  linkedSegmentationColorGroup: LinkedLayerGroup;
  originalSegmentationGroupState: SegmentationUserLayerGroupState;
  originalSegmentationColorGroupState: SegmentationUserLayerColorGroupState;

  segmentationGroupState: WatchableValueInterface<SegmentationUserLayerGroupState>;
  segmentationColorGroupState: WatchableValueInterface<SegmentationUserLayerColorGroupState>;

  // Indirect properties
  hideSegmentZero: WatchableValueInterface<boolean>;
  segmentColorHash: TrackableValueInterface<number>;
  segmentStatedColors: WatchableValueInterface<Uint64Map>;
  tempSegmentStatedColors2d: WatchableValueInterface<Uint64Map>;
  segmentDefaultColor: WatchableValueInterface<vec3 | undefined>;
  tempSegmentDefaultColor2d: WatchableValueInterface<vec3 | vec4 | undefined>;
  highlightColor: WatchableValueInterface<vec4 | undefined>;
  segmentQuery: WatchableValueInterface<string>;
  segmentPropertyMap: WatchableValueInterface<
    PreprocessedSegmentPropertyMap | undefined
  >;
}

interface SegmentationActionContext extends LayerActionContext {
  // Restrict the `select` action not to both toggle on and off segments.  If segment would be
  // toggled on in at least one layer, only toggle segments on.
  segmentationToggleSegmentState?: boolean | undefined;
}

export interface SegmentationLayerSelectionState
  extends UserLayerSelectionState {
  nodeId: bigint | undefined;
}

class SegmentationPreviewRenderLayer extends VoxelEditingPreviewRenderLayerMixin(
  SegmentationRenderLayer,
) {
  drawnByHostLayer = true;
}
const Base = UserLayerWithVoxelEditingMixin(
  UserLayerWithAnnotationsMixin(UserLayer),
);
export class SegmentationUserLayer extends Base {
  declare selectionState: SegmentationLayerSelectionState;

  sliceViewRenderScaleHistogram = new RenderScaleHistogram();
  voxelEditingPreviewRenderScaleHistogram = new RenderScaleHistogram();
  sliceViewRenderScaleTarget = trackableRenderScaleTarget(1);
  codeVisible = new TrackableBoolean(true);
  readonly spatialSkeletonEditSession = this.registerDisposer(
    new SpatialSkeletonEditSession(),
  );
  readonly skeletonNodeSelection: SkeletonNodeSelection;
  readonly skeletonOverlaySegments: SkeletonOverlaySegments;
  readonly skeletonSourceConnection: SkeletonSourceConnection;

  graphConnection = new WatchableValue<
    SegmentationGraphSourceConnection | undefined
  >(undefined);

  bindSegmentListWidth(element: HTMLElement) {
    return bindSegmentListWidth(this.displayState, element);
  }

  segmentQueryFocusTime = new WatchableValue<number>(Number.NEGATIVE_INFINITY);

  selectSegment = (id: bigint, pin: boolean | "toggle" | "force-unpin") => {
    this.manager.root.selectionState.captureSingleLayerState(
      this,
      (state) => {
        state.value = id;
        return true;
      },
      pin,
    );
  };

  createVoxelEditingPreviewRenderLayer(
    source: MultiscaleVolumeChunkSource,
    transform: WatchableValueInterface<RenderLayerTransformOrError>,
  ): SegmentationRenderLayer {
    return new SegmentationPreviewRenderLayer(source, {
      ...this.displayState,
      transform: transform,
      renderScaleTarget: this.sliceViewRenderScaleTarget,
      renderScaleHistogram: this.voxelEditingPreviewRenderScaleHistogram,
      localPosition: this.localPosition,
    });
  }

  getPaintValue(erase: boolean): PaintValueGetter {
    return (isPreview) => {
      if (erase)
        return isPreview ? SEGMENTATION_ERASE_SENTINEL : EMPTY_VOXEL_VALUE;
      return this.paintValue.value;
    };
  }

  filterBySegmentLabel = (id: bigint) => {
    const augmented = augmentSegmentId(this.displayState, id);
    const { label } = augmented;
    if (!label) return;
    this.filterSegments(label);
  };

  filterSegments = (query: string) => {
    this.displayState.segmentationGroupState.value.segmentQuery.value = query;
    this.segmentQueryFocusTime.value = Date.now();
    this.tabs.value = "segments";
    this.manager.root.selectedLayer.layer = this.managedLayer;
  };

  displayState = new SegmentationUserLayerDisplayState(this);
  readonly skeletonNodeAccess: WatchableValueInterface<
    SkeletonNodeAccess | undefined
  >;
  readonly editableSkeletonSource: WatchableValueInterface<
    EditableSkeletonSource | undefined
  >;

  anchorSegment = new TrackableValue<bigint | undefined>(undefined, (x) =>
    x === undefined ? undefined : parseUint64(x),
  );

  renderingAccordionState = this.accordions.add("rendering", {
    sections: [
      {
        jsonKey: json_keys.VISIBILITY_SECTION_JSON_KEY,
        displayName: "Visibility",
      },
      {
        jsonKey: json_keys.APPEARANCE_SECTION_JSON_KEY,
        displayName: "Appearance",
        defaultExpanded: true,
        isDefaultKey: true,
      },
      {
        jsonKey: json_keys.SLICE_SECTION_JSON_KEY,
        displayName: "Slice 2D",
      },
      {
        jsonKey: json_keys.MESH_SECTION_JSON_KEY,
        displayName: "Mesh 3D",
      },
      {
        jsonKey: json_keys.SKELETON_SECTION_JSON_KEY,
        displayName: "Skeletons",
      },
    ],
  });

  constructor(managedLayer: Borrowed<ManagedUserLayer>) {
    super(managedLayer);
    this.codeVisible.changed.add(this.specificationChanged.dispatch);
    this.registerDisposer(
      registerNestedSync((context, group) => {
        context.registerDisposer(
          group.specificationChanged.add(this.specificationChanged.dispatch),
        );
        this.specificationChanged.dispatch();
      }, this.displayState.segmentationGroupState),
    );
    this.registerDisposer(
      registerNestedSync((context, group) => {
        context.registerDisposer(
          group.specificationChanged.add(this.specificationChanged.dispatch),
        );
        this.specificationChanged.dispatch();
      }, this.displayState.segmentationColorGroupState),
    );
    this.displayState.segmentSelectionState.bindTo(
      this.manager.layerSelectedValues,
      this,
    );
    this.displayState.selectedAlpha.changed.add(
      this.specificationChanged.dispatch,
    );
    this.displayState.saturation.changed.add(
      this.specificationChanged.dispatch,
    );
    this.displayState.notSelectedAlpha.changed.add(
      this.specificationChanged.dispatch,
    );
    this.displayState.objectAlpha.changed.add(
      this.specificationChanged.dispatch,
    );
    this.displayState.hiddenObjectAlpha.changed.add(
      this.specificationChanged.dispatch,
    );
    this.displayState.skeletonBrowse.changed.add(
      this.specificationChanged.dispatch,
    );
    this.displayState.spatialSkeletonSpacingTarget2d.changed.add(
      this.specificationChanged.dispatch,
    );
    this.displayState.spatialSkeletonSpacingTarget3d.changed.add(
      this.specificationChanged.dispatch,
    );
    this.displayState.hoverHighlight.changed.add(
      this.specificationChanged.dispatch,
    );
    this.displayState.baseSegmentColoring.changed.add(
      this.specificationChanged.dispatch,
    );
    this.displayState.ignoreNullVisibleSet.changed.add(
      this.specificationChanged.dispatch,
    );
    this.displayState.skeletonRenderingOptions.changed.add(
      this.specificationChanged.dispatch,
    );
    this.displayState.renderScaleTarget.changed.add(
      this.specificationChanged.dispatch,
    );
    this.displayState.silhouetteRendering.changed.add(
      this.specificationChanged.dispatch,
    );
    this.anchorSegment.changed.add(this.specificationChanged.dispatch);
    this.sliceViewRenderScaleTarget.changed.add(
      this.specificationChanged.dispatch,
    );
    this.displayState.originalSegmentationGroupState.localGraph.changed.add(
      this.specificationChanged.dispatch,
    );
    this.displayState.linkedSegmentationGroup.changed.add(() =>
      this.updateDataSubsourceActivations(),
    );
    this.registerDisposer(
      registerNestedSync((context, group) => {
        context.registerDisposer(
          group.segmentEquivalences.changed.add(() => {
            if (
              this.editableSkeletonSource.value !== undefined &&
              this.displayState.linkedSegmentationGroup.root.value !== this
            ) {
              this.updateDataSubsourceActivations();
            }
          }),
        );
      }, this.displayState.segmentationGroupState),
    );
    this.displayState.fragmentSegmentColor.changed.add(
      this.specificationChanged.dispatch,
    );
    this.displayState.segmentColorShaderControlState.changed.add(
      this.specificationChanged.dispatch,
    );
    this.tabs.add("rendering", {
      label: "Render",
      order: -100,
      getter: () => new DisplayOptionsTab(this),
    });
    this.tabs.add("segments", {
      label: "Seg.",
      order: -50,
      getter: () => new SegmentDisplayTab(this),
    });
    this.skeletonNodeAccess = this.registerDisposer(
      makeCachedLazyDerivedWatchableValue(
        (_renderLayers: RenderLayer[]): SkeletonNodeAccess | undefined =>
          this.spatiallyIndexedSkeletonLayer.value ?? this.getSkeletonLayer(),
        { changed: this.layersChanged, value: this.renderLayers },
      ),
    );
    this.editableSkeletonSource = this.registerDisposer(
      makeCachedDerivedWatchableValue(
        (skeletonLayer) => skeletonLayer?.editableSource,
        [this.spatiallyIndexedSkeletonLayer],
      ),
    );
    this.skeletonNodeSelection = this.registerDisposer(
      new SkeletonNodeSelection({
        layer: this,
        skeletonNodeAccess: this.skeletonNodeAccess,
        spatiallyIndexedSkeletonLayer: this.spatiallyIndexedSkeletonLayer,
        spatialSkeletonEditSession: this.spatialSkeletonEditSession,
      }),
    );
    this.skeletonOverlaySegments = this.registerDisposer(
      new SkeletonOverlaySegments({
        segmentationGroupState: this.displayState.segmentationGroupState,
        editSession: this.spatialSkeletonEditSession,
      }),
    );
    this.skeletonSourceConnection = this.registerDisposer(
      new SkeletonSourceConnection({
        spatialSkeletonEditSession: this.spatialSkeletonEditSession,
        selection: this.skeletonNodeSelection,
        overlaySegments: this.skeletonOverlaySegments,
        segmentationGroupState: this.displayState.segmentationGroupState,
        skeletonNodeAccess: this.skeletonNodeAccess,
        spatiallyIndexedSkeletonLayer: this.spatiallyIndexedSkeletonLayer,
      }),
    );
    registerSkeletonTabs(this);
    const hideGraphTab = this.registerDisposer(
      makeCachedDerivedWatchableValue(
        (x) => x === undefined,
        [this.displayState.segmentationGroupState.value.graph],
      ),
    );
    this.tabs.add("graph", {
      label: "Graph",
      order: -25,
      getter: () => new SegmentationGraphSourceTab(this),
      hidden: hideGraphTab,
    });
    this.tabs.default = "rendering";
  }

  get volumeOptions() {
    return { volumeType: VolumeType.SEGMENTATION };
  }

  readonly has2dLayer = this.registerDisposer(
    makeCachedLazyDerivedWatchableValue(
      (layers) => layers.some((x) => x instanceof SegmentationRenderLayer),
      { changed: this.layersChanged, value: this.renderLayers },
    ),
  );

  readonly has3dLayer = this.registerDisposer(
    makeCachedLazyDerivedWatchableValue(
      (layers) =>
        layers.some(
          (x) =>
            x instanceof MeshLayer ||
            x instanceof MultiscaleMeshLayer ||
            x instanceof PerspectiveViewSkeletonLayer ||
            x instanceof PerspectiveViewSpatiallyIndexedSkeletonLayer,
        ),
      { changed: this.layersChanged, value: this.renderLayers },
    ),
  );

  readonly hasMeshLayer = this.registerDisposer(
    makeCachedLazyDerivedWatchableValue(
      (layers) =>
        layers.some(
          (x) => x instanceof MeshLayer || x instanceof MultiscaleMeshLayer,
        ),
      { changed: this.layersChanged, value: this.renderLayers },
    ),
  );

  readonly hasSkeletonsLayer = this.registerDisposer(
    makeCachedLazyDerivedWatchableValue(
      (layers) =>
        layers.some(
          (x) =>
            x instanceof PerspectiveViewSkeletonLayer ||
            x instanceof SliceViewPanelSkeletonLayer ||
            x instanceof PerspectiveViewSpatiallyIndexedSkeletonLayer ||
            x instanceof SliceViewPanelSpatiallyIndexedSkeletonLayer,
        ),
      { changed: this.layersChanged, value: this.renderLayers },
    ),
  );

  readonly spatiallyIndexedSkeletonLayer = this.registerDisposer(
    makeCachedLazyDerivedWatchableValue(
      (layers): SpatiallyIndexedSkeletonLayer | undefined => {
        for (const layer of layers) {
          if (layer instanceof PerspectiveViewSpatiallyIndexedSkeletonLayer) {
            return layer.base;
          }
        }
        return undefined;
      },
      { changed: this.layersChanged, value: this.renderLayers },
    ),
  );

  readonly hasSpatiallyIndexedSkeletonsLayer = this.registerDisposer(
    makeCachedDerivedWatchableValue(
      (skeletonLayer) => skeletonLayer !== undefined,
      [this.spatiallyIndexedSkeletonLayer],
    ),
  );

  readonly getSkeletonLayer = () => {
    for (const layer of this.renderLayers) {
      if (
        layer instanceof PerspectiveViewSkeletonLayer ||
        layer instanceof PerspectiveViewSpatiallyIndexedSkeletonLayer
      ) {
        return layer.base;
      }
    }
    return undefined;
  };

  private makeSpatiallyIndexedSkeletonLayers(
    loadedSubsource: LoadedDataSubsource,
    source: MultiscaleSpatiallyIndexedSkeletonSource,
    displayState: SpatiallyIndexedSkeletonLayerDisplayState & {
      localPosition: WatchableValueInterface<Float32Array>;
    },
    options: { attachFindPath: boolean },
  ): void {
    if (source.getLevelSpecs().length === 0) {
      return;
    }
    // One base serves 2D and 3D panels so their edit state stays consistent.
    const base = new SpatiallyIndexedSkeletonLayer({
      multiscaleSource: source,
      displayState,
      editSession: this.spatialSkeletonEditSession,
      nodeSelection: this.skeletonNodeSelection,
      overlaySegments: this.skeletonOverlaySegments,
    });
    if (options.attachFindPath) {
      attachFindPath(this, loadedSubsource, base);
    }
    loadedSubsource.addRenderLayer(
      new PerspectiveViewSpatiallyIndexedSkeletonLayer(base.addRef()),
    );
    loadedSubsource.addRenderLayer(
      new SliceViewPanelSpatiallyIndexedSkeletonLayer(
        /* transfer ownership */ base,
      ),
    );
  }

  activateDataSubsources(subsources: Iterable<LoadedDataSubsource>) {
    const loadedSubsources = [...subsources];
    const spatialSkeletonSubsource = loadedSubsources.find(
      ({ subsourceEntry }) =>
        subsourceEntry.subsource.spatialSkeleton !== undefined,
    );
    this.skeletonSourceConnection.sourceChanged(
      spatialSkeletonSubsource?.subsourceEntry.subsource.spatialSkeleton,
    );
    const hasEditableSpatialSkeletonSource =
      spatialSkeletonSubsource?.subsourceEntry.subsource.spatialSkeleton
        ?.editableSource !== undefined;
    const { linkedSegmentationGroup } = this.displayState;
    const linkedRoot = linkedSegmentationGroup.root.value;
    if (
      hasEditableSpatialSkeletonSource &&
      linkedRoot !== this &&
      this.displayState.segmentationGroupState.value.segmentEquivalences.size >
        0
    ) {
      StatusMessage.showTemporaryMessage(
        `Unlinked ${this.managedLayer.name} from ${linkedRoot.managedLayer.name}: layers with editable skeletons do not support equivalences.`,
      );
      linkedSegmentationGroup.isolate();
      return;
    }
    const updatedSegmentPropertyMaps: SegmentPropertyMap[] = [];
    const isGroupRoot = linkedRoot === this;
    let updatedGraph: SegmentationGraphSource | undefined;
    let hasVolume = false;
    for (const loadedSubsource of loadedSubsources) {
      if (this.addStaticAnnotations(loadedSubsource)) continue;
      const {
        volume,
        mesh,
        spatialSkeleton,
        segmentPropertyMap,
        segmentationGraph,
        local,
      } = loadedSubsource.subsourceEntry.subsource;
      if (volume instanceof MultiscaleVolumeChunkSource) {
        switch (volume.dataType) {
          case DataType.FLOAT32:
            loadedSubsource.deactivate(
              "Data type not compatible with segmentation layer",
            );
            continue;
        }
        hasVolume = true;
        loadedSubsource.activate((context) => {
          const segmentationRenderLayer = new SegmentationRenderLayer(volume, {
            ...this.displayState,
            transform: loadedSubsource.getRenderLayerTransform(),
            renderScaleTarget: this.sliceViewRenderScaleTarget,
            renderScaleHistogram: this.sliceViewRenderScaleHistogram,
            localPosition: this.localPosition,
          });
          loadedSubsource.addRenderLayer(segmentationRenderLayer);
          context.registerDisposer(
            registerNested((context, writingEnabled) => {
              this.initializeVoxelEditingForSubsource(
                loadedSubsource,
                segmentationRenderLayer,
                writingEnabled,
              );
              context.registerDisposer(() => {
                this.deinitializeVoxelEditingForSubsource(loadedSubsource);
              });
            }, loadedSubsource.writingEnabled),
          );
        }, this.displayState.segmentationGroupState.value);
      } else if (mesh !== undefined) {
        loadedSubsource.activate(() => {
          const displayState = {
            ...this.displayState,
            transform: loadedSubsource.getRenderLayerTransform(),
          };
          if (mesh instanceof MeshSource) {
            loadedSubsource.addRenderLayer(
              new MeshLayer(this.manager.chunkManager, mesh, displayState),
            );
          } else if (mesh instanceof MultiscaleMeshSource) {
            loadedSubsource.addRenderLayer(
              new MultiscaleMeshLayer(
                this.manager.chunkManager,
                mesh,
                displayState,
              ),
            );
          } else {
            const base = new SkeletonLayer(
              this.manager.chunkManager,
              mesh,
              displayState,
            );
            loadedSubsource.addRenderLayer(
              new PerspectiveViewSkeletonLayer(base.addRef()),
            );
            loadedSubsource.addRenderLayer(
              new SliceViewPanelSkeletonLayer(/* transfer ownership */ base),
            );
          }
        }, this.displayState.segmentationGroupState.value);
      } else if (spatialSkeleton !== undefined) {
        if (loadedSubsource !== spatialSkeletonSubsource) {
          loadedSubsource.deactivate(
            "Only one spatially indexed skeleton source is supported",
          );
          continue;
        }
        loadedSubsource.activate(() => {
          const displayState = {
            ...this.displayState,
            transform: loadedSubsource.getRenderLayerTransform(),
            localPosition: this.localPosition,
          };
          this.makeSpatiallyIndexedSkeletonLayers(
            loadedSubsource,
            spatialSkeleton,
            displayState,
            {
              attachFindPath:
                loadedSubsource.loadedDataSource.dataSource.state instanceof
                SkeletonDataSourceState,
            },
          );
        }, this.displayState.segmentationGroupState.value);
      } else if (segmentPropertyMap !== undefined) {
        if (!isGroupRoot) {
          loadedSubsource.deactivate(
            "Not supported on non-root linked segmentation layers",
          );
        } else {
          loadedSubsource.activate(() => {});
          updatedSegmentPropertyMaps.push(segmentPropertyMap);
        }
      } else if (segmentationGraph !== undefined) {
        if (!isGroupRoot) {
          loadedSubsource.deactivate(
            "Not supported on non-root linked segmentation layers",
          );
        } else {
          if (updatedGraph !== undefined) {
            loadedSubsource.deactivate(
              "Only one segmentation graph is supported",
            );
          } else {
            updatedGraph = segmentationGraph;
            loadedSubsource.activate((refCounted) => {
              const graphConnection = segmentationGraph.connect(this);
              refCounted.registerDisposer(() => {
                graphConnection.dispose();
                this.graphConnection.value = undefined;
              });
              const displayState = {
                ...this.displayState,
                transform: loadedSubsource.getRenderLayerTransform(),
              };

              const graphRenderLayers = graphConnection.createRenderLayers(
                this.manager.chunkManager,
                displayState,
                this.localPosition,
              );
              this.graphConnection.value = graphConnection;
              for (const renderLayer of graphRenderLayers) {
                loadedSubsource.addRenderLayer(renderLayer);
              }
            });
          }
        }
      } else if (local === LocalDataSource.equivalences) {
        if (!isGroupRoot) {
          loadedSubsource.deactivate(
            "Not supported on non-root linked segmentation layers",
          );
        } else if (hasEditableSpatialSkeletonSource) {
          loadedSubsource.deactivate("Not supported with editable skeletons");
        } else {
          if (updatedGraph !== undefined) {
            loadedSubsource.deactivate(
              "Only one segmentation graph is supported",
            );
          } else {
            updatedGraph =
              this.displayState.originalSegmentationGroupState.localGraph;
            loadedSubsource.activate((refCounted) => {
              this.graphConnection.value = refCounted.registerDisposer(
                updatedGraph!.connect(this),
              );
              refCounted.registerDisposer(() => {
                this.graphConnection.value = undefined;
              });
            });
          }
        }
      } else {
        loadedSubsource.deactivate("Not compatible with segmentation layer");
      }
    }
    if (hasEditableSpatialSkeletonSource && isGroupRoot) {
      this.displayState.segmentationGroupState.value.segmentEquivalences.clear();
    }
    this.displayState.originalSegmentationGroupState.segmentPropertyMap.value =
      getPreprocessedSegmentPropertyMap(
        this.manager.chunkManager,
        updatedSegmentPropertyMaps,
      );
    this.displayState.originalSegmentationGroupState.graph.value = updatedGraph;
    this.displayState.hasVolume.value = hasVolume;
  }

  getLegacyDataSourceSpecifications(
    sourceSpec: any,
    layerSpec: any,
    legacyTransform: CoordinateTransformSpecification | undefined,
    explicitSpecs: DataSourceSpecification[],
  ): DataSourceSpecification[] {
    const specs = super.getLegacyDataSourceSpecifications(
      sourceSpec,
      layerSpec,
      legacyTransform,
      explicitSpecs,
    );
    const meshPath = verifyOptionalObjectProperty(
      layerSpec,
      json_keys.MESH_JSON_KEY,
      (x) => (x === null ? null : verifyString(x)),
    );
    const skeletonsPath = verifyOptionalObjectProperty(
      layerSpec,
      json_keys.SKELETONS_JSON_KEY,
      (x) => (x === null ? null : verifyString(x)),
    );
    if (meshPath !== undefined || skeletonsPath !== undefined) {
      for (const spec of specs) {
        spec.enableDefaultSubsources = false;
        spec.subsources = new Map([
          ["default", { enabled: true }],
          ["bounds", { enabled: true }],
        ]);
      }
    }
    if (meshPath != null) {
      specs.push(
        layerDataSourceSpecificationFromJson(
          this.manager.dataSourceProviderRegistry.convertLegacyUrl({
            url: meshPath,
            type: "mesh",
          }),
        ),
      );
    }
    if (skeletonsPath != null) {
      specs.push(
        layerDataSourceSpecificationFromJson(
          this.manager.dataSourceProviderRegistry.convertLegacyUrl({
            url: skeletonsPath,
            type: "skeletons",
          }),
        ),
      );
    }
    if (
      layerSpec[json_keys.EQUIVALENCES_JSON_KEY] !== undefined &&
      explicitSpecs.find((spec) => spec.url === localEquivalencesUrl) ===
        undefined
    ) {
      specs.push({
        url: localEquivalencesUrl,
        enableDefaultSubsources: true,
        transform: {
          outputSpace: emptyValidCoordinateSpace,
          sourceRank: 0,
          transform: undefined,
          inputSpace: emptyValidCoordinateSpace,
        },
        subsources: new Map(),
      });
    }
    return specs;
  }

  restoreState(specification: any) {
    super.restoreState(specification);
    this.displayState.selectedAlpha.restoreState(
      specification[json_keys.SELECTED_ALPHA_JSON_KEY],
    );
    this.displayState.saturation.restoreState(
      specification[json_keys.SATURATION_JSON_KEY],
    );
    this.displayState.notSelectedAlpha.restoreState(
      specification[json_keys.NOT_SELECTED_ALPHA_JSON_KEY],
    );
    this.displayState.hoverHighlight.restoreState(
      specification[json_keys.HOVER_HIGHLIGHT_JSON_KEY],
    );
    this.displayState.objectAlpha.restoreState(
      specification[json_keys.OBJECT_ALPHA_JSON_KEY],
    );
    this.displayState.hiddenObjectAlpha.restoreState(
      specification[json_keys.HIDDEN_OPACITY_3D_JSON_KEY],
    );
    this.displayState.skeletonBrowse.restoreState(
      specification[json_keys.SKELETON_BROWSE_JSON_KEY],
    );
    this.displayState.spatialSkeletonSpacingTarget2d.restoreState(
      specification[json_keys.SKELETON_CROSS_SECTION_SPACING_JSON_KEY],
    );
    this.displayState.spatialSkeletonSpacingTarget3d.restoreState(
      specification[json_keys.SKELETON_PROJECTION_SPACING_JSON_KEY],
    );
    this.displayState.baseSegmentColoring.restoreState(
      specification[json_keys.BASE_SEGMENT_COLORING_JSON_KEY],
    );
    this.displayState.silhouetteRendering.restoreState(
      specification[json_keys.MESH_SILHOUETTE_RENDERING_JSON_KEY],
    );
    this.displayState.ignoreNullVisibleSet.restoreState(
      specification[json_keys.IGNORE_NULL_VISIBLE_SET_JSON_KEY],
    );
    this.displayState.fragmentSegmentColor.restoreState(
      specification[json_keys.SEGMENT_COLOR_SHADER_JSON_KEY],
    );

    const { skeletonRenderingOptions } = this.displayState;
    skeletonRenderingOptions.restoreState(
      specification[json_keys.SKELETON_RENDERING_JSON_KEY],
    );
    const skeletonShader = specification[json_keys.SKELETON_SHADER_JSON_KEY];
    if (skeletonShader !== undefined) {
      skeletonRenderingOptions.shader.restoreState(skeletonShader);
    }
    this.codeVisible.restoreState(
      specification[json_keys.SKELETON_CODE_VISIBLE_KEY],
    );
    this.displayState.renderScaleTarget.restoreState(
      specification[json_keys.MESH_RENDER_SCALE_JSON_KEY],
    );
    this.anchorSegment.restoreState(
      specification[json_keys.ANCHOR_SEGMENT_JSON_KEY],
    );
    this.sliceViewRenderScaleTarget.restoreState(
      specification[json_keys.CROSS_SECTION_RENDER_SCALE_JSON_KEY],
    );
    const linkedSegmentationGroupName = verifyOptionalObjectProperty(
      specification,
      json_keys.LINKED_SEGMENTATION_GROUP_JSON_KEY,
      verifyString,
    );
    if (linkedSegmentationGroupName !== undefined) {
      this.displayState.linkedSegmentationGroup.linkByName(
        linkedSegmentationGroupName,
      );
    }
    const linkedSegmentationColorGroupName = verifyOptionalObjectProperty(
      specification,
      json_keys.LINKED_SEGMENTATION_COLOR_GROUP_JSON_KEY,
      (x) => (x === false ? undefined : verifyString(x)),
      linkedSegmentationGroupName,
    );
    if (linkedSegmentationColorGroupName !== undefined) {
      this.displayState.linkedSegmentationColorGroup.linkByName(
        linkedSegmentationColorGroupName,
      );
    }
    this.displayState.segmentationGroupState.value.restoreState(specification);
    this.displayState.segmentationColorGroupState.value.restoreState(
      specification,
    );
    this.displayState.segmentColorShaderControlState.restoreState(
      specification[json_keys.SHADER_CONTROLS_JSON_KEY],
    );
  }

  toJSON() {
    const x = super.toJSON();
    x[json_keys.SELECTED_ALPHA_JSON_KEY] =
      this.displayState.selectedAlpha.toJSON();
    x[json_keys.NOT_SELECTED_ALPHA_JSON_KEY] =
      this.displayState.notSelectedAlpha.toJSON();
    x[json_keys.SATURATION_JSON_KEY] = this.displayState.saturation.toJSON();
    x[json_keys.OBJECT_ALPHA_JSON_KEY] = this.displayState.objectAlpha.toJSON();
    x[json_keys.SKELETON_BROWSE_JSON_KEY] =
      this.displayState.skeletonBrowse.toJSON();
    x[json_keys.HIDDEN_OPACITY_3D_JSON_KEY] =
      this.displayState.hiddenObjectAlpha.toJSON();
    x[json_keys.SKELETON_CROSS_SECTION_SPACING_JSON_KEY] =
      this.displayState.spatialSkeletonSpacingTarget2d.toJSON();
    x[json_keys.SKELETON_PROJECTION_SPACING_JSON_KEY] =
      this.displayState.spatialSkeletonSpacingTarget3d.toJSON();
    x[json_keys.HOVER_HIGHLIGHT_JSON_KEY] =
      this.displayState.hoverHighlight.toJSON();
    x[json_keys.BASE_SEGMENT_COLORING_JSON_KEY] =
      this.displayState.baseSegmentColoring.toJSON();
    x[json_keys.IGNORE_NULL_VISIBLE_SET_JSON_KEY] =
      this.displayState.ignoreNullVisibleSet.toJSON();
    x[json_keys.MESH_SILHOUETTE_RENDERING_JSON_KEY] =
      this.displayState.silhouetteRendering.toJSON();
    x[json_keys.ANCHOR_SEGMENT_JSON_KEY] = this.anchorSegment
      .toJSON()
      ?.toString();
    x[json_keys.SKELETON_RENDERING_JSON_KEY] =
      this.displayState.skeletonRenderingOptions.toJSON();
    x[json_keys.SKELETON_CODE_VISIBLE_KEY] = this.codeVisible.toJSON();
    x[json_keys.MESH_RENDER_SCALE_JSON_KEY] =
      this.displayState.renderScaleTarget.toJSON();
    x[json_keys.CROSS_SECTION_RENDER_SCALE_JSON_KEY] =
      this.sliceViewRenderScaleTarget.toJSON();
    x[json_keys.SEGMENT_COLOR_SHADER_JSON_KEY] =
      this.displayState.fragmentSegmentColor.toJSON();

    const { linkedSegmentationGroup, linkedSegmentationColorGroup } =
      this.displayState;
    x[json_keys.LINKED_SEGMENTATION_GROUP_JSON_KEY] =
      linkedSegmentationGroup.toJSON();
    if (
      linkedSegmentationColorGroup.root.value !==
      linkedSegmentationGroup.root.value
    ) {
      x[json_keys.LINKED_SEGMENTATION_COLOR_GROUP_JSON_KEY] =
        linkedSegmentationColorGroup.toJSON() ?? false;
    }
    x[json_keys.EQUIVALENCES_JSON_KEY] =
      this.displayState.originalSegmentationGroupState.localGraph.toJSON();
    if (linkedSegmentationGroup.root.value === this) {
      Object.assign(x, this.displayState.segmentationGroupState.value.toJSON());
    }
    if (linkedSegmentationColorGroup.root.value === this) {
      Object.assign(
        x,
        this.displayState.segmentationColorGroupState.value.toJSON(),
      );
    }
    x[json_keys.SHADER_CONTROLS_JSON_KEY] =
      this.displayState.segmentColorShaderControlState.toJSON();
    return x;
  }

  transformPickedValue(value: any) {
    if (value == null) {
      return value;
    }
    return maybeAugmentSegmentId(this.displayState, value);
  }

  getMissingAnnotationToolMessage() {
    const editDisabledReason =
      this.skeletonSourceConnection.getActionsDisabledReason();
    const layerName = JSON.stringify(this.managedLayer.name);
    if (editDisabledReason === undefined) {
      return `Activate the edit mode tool to place skeletons in layer ${layerName}`;
    }
    return `The selected layer (${layerName}) does not have an active annotation tool or support editable skeletons (${editDisabledReason}).`;
  }

  handleAction(action: string, context: SegmentationActionContext) {
    switch (action) {
      case "recolor": {
        this.displayState.segmentationColorGroupState.value.segmentColorHash.randomize();
        break;
      }
      case "clear-segments": {
        if (!this.pick.value) break;
        this.displayState.segmentationGroupState.value.visibleSegments.clear();
        break;
      }
      case "select":
      case "star": {
        if (!this.pick.value) break;
        const { segmentSelectionState } = this.displayState;
        if (segmentSelectionState.hasSelectedSegment) {
          const segment = segmentSelectionState.selectedSegment;
          const group = this.displayState.segmentationGroupState.value;
          const segmentSet =
            action === "select"
              ? group.visibleSegments
              : group.selectedSegments;
          const newValue = !segmentSet.has(segment);
          if (
            newValue ||
            context.segmentationToggleSegmentState === undefined
          ) {
            context.segmentationToggleSegmentState = newValue;
          }
          context.defer(() => {
            if (context.segmentationToggleSegmentState === newValue) {
              segmentSet.set(segment, newValue);
            }
          });
        }
        break;
      }
    }
  }

  initializeSelectionState(state: this["selectionState"]) {
    super.initializeSelectionState(state);
    this.skeletonNodeSelection.initializeSelectionState(state);
  }

  resetSelectionState(state: this["selectionState"]) {
    super.resetSelectionState(state);
    this.skeletonNodeSelection.resetSelectionState(state);
  }

  copySelectionState(
    dest: this["selectionState"],
    source: this["selectionState"],
  ) {
    super.copySelectionState(dest, source);
    this.skeletonNodeSelection.copySelectionState(dest, source);
  }

  selectionStateFromJson(state: this["selectionState"], json: any) {
    super.selectionStateFromJson(state, json);
    this.skeletonNodeSelection.restoreSelectionState(state, json);
    let { value } = state;
    if (typeof value === "number") value = value.toString();
    try {
      state.value = parseUint64(value);
    } catch {
      state.value = undefined;
    }
  }

  captureSelectionState(
    state: this["selectionState"],
    mouseState: MouseSelectionState,
  ) {
    super.captureSelectionState(state, mouseState);
    this.skeletonNodeSelection.captureSelectionState(state, mouseState);
  }

  selectionStateToJson(state: this["selectionState"], forPython: boolean): any {
    const json = super.selectionStateToJson(state, forPython);
    this.skeletonNodeSelection.writeSelectionState(state, json);
    const { value } = state;
    if (value instanceof Uint64MapEntry) {
      if (forPython) {
        json.value = {
          key: value.key.toString(),
          value: value.value ? value.value.toString() : undefined,
          label: value.label,
        };
      } else {
        json.value = (value.value || value.key).toString();
      }
    } else if (typeof value === "bigint") {
      json.value = value.toString();
    }
    return json;
  }

  private displaySegmentationSelection(
    state: this["selectionState"],
    parent: HTMLElement,
    context: DependentViewContext,
  ): boolean {
    const { value } = state;
    let id: bigint;
    if (typeof value === "number" || typeof value === "string") {
      try {
        id = parseUint64(value);
      } catch {
        return false;
      }
    }
    if (typeof value === "bigint") {
      id = value;
    } else if (value instanceof Uint64MapEntry) {
      id = value.key;
    } else {
      return false;
    }
    const segmentDisplayChanged = new NullarySignal();
    registerCallbackWhenSegmentationDisplayStateChanged(
      this.displayState,
      context,
      () => segmentDisplayChanged.dispatch(),
    );
    parent.appendChild(
      context.registerDisposer(
        new DependentViewWidget(
          { value: id, changed: segmentDisplayChanged },
          (id, parent, context) => this.displaySegment(id, parent, context),
        ),
      ).element,
    );
    return true;
  }

  private displaySegment(
    id: bigint,
    parent: HTMLElement,
    context: DependentViewContext,
  ) {
    const { displayState } = this;
    const normalizedId = augmentSegmentId(displayState, id);
    const {
      segmentEquivalences,
      segmentPropertyMap: { value: segmentPropertyMap },
    } = this.displayState.segmentationGroupState.value;
    const mapped = segmentEquivalences.get(id);
    const row = makeSegmentWidget(this.displayState, normalizedId);
    context.registerDisposer(bindSegmentListWidth(displayState, row));
    row.classList.add("neuroglancer-selection-details-segment");
    parent.appendChild(row);

    if (segmentPropertyMap !== undefined) {
      const { inlineProperties } = segmentPropertyMap.segmentPropertyMap;
      if (inlineProperties !== undefined) {
        const index = segmentPropertyMap.getSegmentInlineIndex(mapped);
        if (index !== -1) {
          for (const property of inlineProperties.properties) {
            if (property.type === "label") continue;
            if (property.type === "description") {
              const value = property.values[index];
              if (!value) continue;
              const descriptionElement = document.createElement("div");
              descriptionElement.classList.add(
                "neuroglancer-selection-details-segment-description",
              );
              descriptionElement.textContent = value;
              parent.appendChild(descriptionElement);
            } else if (
              property.type === "number" ||
              property.type === "string"
            ) {
              const value = property.values[index];
              if (
                property.type === "number"
                  ? Number.isNaN(value as number)
                  : !value
              )
                continue;
              const propertyElement = document.createElement("div");
              propertyElement.classList.add(
                "neuroglancer-selection-details-segment-property",
              );
              const nameElement = document.createElement("div");
              nameElement.classList.add(
                "neuroglancer-selection-details-segment-property-name",
              );
              nameElement.textContent = property.id;
              if (property.description) {
                nameElement.title = property.description;
              }
              const valueElement = document.createElement("div");
              valueElement.classList.add(
                "neuroglancer-selection-details-segment-property-value",
              );
              valueElement.textContent = value.toString();
              propertyElement.appendChild(nameElement);
              propertyElement.appendChild(valueElement);
              parent.appendChild(propertyElement);
            }
          }
        }
      }
    }
  }

  displaySelectionState(
    state: this["selectionState"],
    parent: HTMLElement,
    context: DependentViewContext,
  ): boolean {
    let displayed =
      displayProvisionalSkeletonSegment(this, state, parent) ||
      this.displaySegmentationSelection(state, parent, context);
    if (displaySkeletonNodeSelection(this, state, parent, context)) {
      displayed = true;
    }
    if (super.displaySelectionState(state, parent, context)) displayed = true;
    return displayed;
  }

  moveToSegment(id: bigint) {
    for (const layer of this.renderLayers) {
      if (!(
        layer instanceof MultiscaleMeshLayer || layer instanceof MeshLayer
      )) {
        continue;
      }
      const transform = layer.displayState.transform.value;
      if (transform.error !== undefined) return undefined;
      const { rank, globalToRenderLayerDimensions } = transform;
      const { globalPosition } = this.manager.root;
      const globalLayerPosition = new Float32Array(rank);
      const renderToGlobalLayerDimensions: number[] = [];
      for (let i = 0; i < rank; i++) {
        renderToGlobalLayerDimensions[globalToRenderLayerDimensions[i]] = i;
      }
      gatherUpdate(
        globalLayerPosition,
        globalPosition.value,
        renderToGlobalLayerDimensions,
      );
      const layerPosition =
        layer instanceof MeshLayer
          ? layer.getObjectPosition(id, globalLayerPosition)
          : layer.getObjectPosition(id);
      if (layerPosition === undefined) continue;
      this.setLayerPosition(transform, layerPosition);
      return;
    }
    StatusMessage.showTemporaryMessage(
      `No position information loaded for segment ${id}`,
    );
  }

  observeLayerColor(callback: () => void) {
    const disposer = super.observeLayerColor(callback);
    const defaultColorDisposer = observeWatchable(
      callback,
      this.displayState.segmentDefaultColor,
    );
    const shaderDisposer = observeWatchable(
      callback,
      this.displayState.fragmentSegmentColor,
    );
    const visibleSegmentDisposer =
      this.displayState.segmentationGroupState.value.visibleSegments.changed.add(
        callback,
      );
    const colorHashChangeDisposer =
      this.displayState.segmentationColorGroupState.value.segmentColorHash.changed.add(
        callback,
      );
    const showAllByDefaultDisposer =
      this.displayState.ignoreNullVisibleSet.changed.add(callback);
    const hasVolumeDisposer = this.displayState.hasVolume.changed.add(callback);
    return () => {
      disposer();
      defaultColorDisposer();
      shaderDisposer();
      visibleSegmentDisposer();
      colorHashChangeDisposer();
      showAllByDefaultDisposer();
      hasVolumeDisposer();
    };
  }

  get automaticLayerBarColors() {
    const { displayState } = this;
    const visibleSegmentsSet =
      displayState.segmentationGroupState.value.visibleSegments;

    if (
      visibleSegmentsSet.size === 0 &&
      (!displayState.ignoreNullVisibleSet.value ||
        !displayState.hasVolume.value)
    ) {
      return []; // No segments visible
    }

    const defaultColor = displayState.segmentDefaultColor.value;
    if (
      defaultColor !== undefined &&
      displayState.fragmentSegmentColor.value ===
        DEFAULT_USER_MAIN_SEGMENT_COLOR
    ) {
      return [getCssColor(defaultColor)];
    }

    if (visibleSegmentsSet.size === 0) {
      return undefined; // Rainbow colors
    }

    const visibleSegments: bigint[] = [];
    for (const id of visibleSegmentsSet) {
      visibleSegments.push(id);
      if (visibleSegments.length === MAX_LAYER_BAR_SEGMENTS_TO_CHECK) break;
    }
    visibleSegments.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

    const baseColors = getBaseObjectColors(displayState, visibleSegments);
    const uniqueColors = new Set<string>();
    for (let i = 0; i < visibleSegments.length; ++i) {
      uniqueColors.add(getCssColor(baseColors.subarray(4 * i, 4 * i + 4)));
    }
    if (uniqueColors.size > MAX_LAYER_BAR_UI_INDICATOR_COLORS) {
      return undefined; // Too many colors to show
    }
    return [...uniqueColors];
  }

  static type = "segmentation";
  static typeAbbreviation = "seg";
  static supportsPickOption = true;
  static supportsLayerBarColorSyncOption = true;
}

registerLayerControls(SegmentationUserLayer);
registerVoxelEditingTools(SegmentationUserLayer);
registerVoxelEditingLayerControls(SegmentationUserLayer);
registerLayerType(SegmentationUserLayer);
registerVolumeLayerType(VolumeType.SEGMENTATION, SegmentationUserLayer);
registerLayerTypeDetector((subsource) => {
  if (subsource.mesh !== undefined || subsource.spatialSkeleton !== undefined) {
    return { layerConstructor: SegmentationUserLayer, priority: 1 };
  }
  return undefined;
});

registerLayerShaderControlsTool(SegmentationUserLayer, (layer) => ({
  shaderControlState: layer.displayState.segmentColorShaderControlState,
}));

registerLayerShaderControlsTool(
  SegmentationUserLayer,
  (layer) => ({
    shaderControlState:
      layer.displayState.skeletonRenderingOptions.shaderControlState,
  }),
  json_keys.SKELETON_RENDERING_SHADER_CONTROL_TOOL_ID,
);

registerSpatialSkeletonEditTool(SegmentationUserLayer);
registerSpatialSkeletonFindPathTool(SegmentationUserLayer);
registerSegmentSplitMergeTools(SegmentationUserLayer);
registerSegmentSelectTools(SegmentationUserLayer);
