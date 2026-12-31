# @license
# Copyright 2020 Google Inc.
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#      http://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.


from copy import deepcopy

import numpy as np
import pytest
from neuroglancer import viewer_state
from neuroglancer.coordinate_space import CoordinateSpace
from neuroglancer.json_wrappers import JsonObjectWrapper, wrapped_property


def test_coordinate_space_from_json():
    """Test that CoordinateSpace can be initialized from both object and array representations and that properties are consistent."""
    object_representation = {
        "x": [4e-9, "m"],
        "y": [5e-9, "m"],
        "z": [6e-9, "m"],
        "t": [2, "s"],
    }
    object_representation_copy = deepcopy(object_representation)
    array_representation = [
        {"name": "x", "scale": [4e-9, "m"]},
        {"name": "y", "scale": [5e-9, "m"]},
        {"name": "z", "scale": [6e-9, "m"]},
        {"name": "t", "scale": [2, "s"]},
    ]
    array_representation_copy = deepcopy(array_representation)
    coord_spaces = [
        viewer_state.CoordinateSpace(object_representation),
        viewer_state.CoordinateSpace(array_representation),
    ]
    for x in coord_spaces:
        assert x.names == ("x", "y", "z", "t")
        np.testing.assert_array_equal(x.scales, [4e-9, 5e-9, 6e-9, 2])
        assert x.units == ("m", "m", "m", "s")
        assert x.rank == 4
        assert x[0] == viewer_state.DimensionScale(4e-9, "m")
        assert x[0:2] == [
            viewer_state.DimensionScale(4e-9, "m"),
            viewer_state.DimensionScale(5e-9, "m"),
        ]
        assert x["x"] == viewer_state.DimensionScale(4e-9, "m")
        assert x[1] == viewer_state.DimensionScale(5e-9, "m")
        assert x["y"] == viewer_state.DimensionScale(5e-9, "m")
        assert x[2] == viewer_state.DimensionScale(6e-9, "m")
        assert x["z"] == viewer_state.DimensionScale(6e-9, "m")
        assert x[3] == viewer_state.DimensionScale(2, "s")
        assert x["t"] == viewer_state.DimensionScale(2, "s")
        assert x.to_json() == array_representation
    # Test that the input json was not mutated by to_json
    assert object_representation == object_representation_copy
    assert array_representation == array_representation_copy


def test_coordinate_space_from_split():
    """Test that CoordinateSpace can be initialized from split lists of names, scales, and units and that to_json produces the correct array representation."""
    x = viewer_state.CoordinateSpace(
        names=["x", "y", "z", "t"], scales=[4, 5, 6, 2], units=["nm", "nm", "nm", "s"]
    )
    assert x.to_json() == [
        {"name": "x", "scale": [4e-9, "m"]},
        {"name": "y", "scale": [5e-9, "m"]},
        {"name": "z", "scale": [6e-9, "m"]},
        {"name": "t", "scale": [2, "s"]},
    ]


def test_coordinate_space_supports_validation():
    """Test that CoordinateSpace.supports_validation enables dict/list conversion in wrapped_property setters."""

    class WrappedCoordinateSpace(JsonObjectWrapper):
        coordspace = wrapped_property("coordspace", CoordinateSpace)

    state = WrappedCoordinateSpace()

    # Test 1: Setting coordspace with dict format
    # without the proper validator, this would raise TypeError
    dict_format = {
        "x": [4e-9, "m"],
        "y": [5e-9, "m"],
        "z": [6e-9, "m"],
    }
    state.coordspace = dict_format
    assert isinstance(state.coordspace, CoordinateSpace)
    assert state.coordspace.names == ("x", "y", "z")
    np.testing.assert_array_equal(state.coordspace.scales, [4e-9, 5e-9, 6e-9])

    # Test 2: Setting coordspace with list format
    list_format = [
        {"name": "a", "scale": [1, "m"]},
        {"name": "b", "scale": [2, "m"]},
    ]
    state.coordspace = list_format

    assert isinstance(state.coordspace, CoordinateSpace)
    assert state.coordspace.names == ("a", "b")
    np.testing.assert_array_equal(state.coordspace.scales, [1, 2])

    # Test 3: Setting coordspace with CoordinateSpace instance
    coord_space = viewer_state.CoordinateSpace(
        names=["x", "y"], scales=[3, 4], units="nm"
    )
    state.coordspace = coord_space
    assert isinstance(state.coordspace, CoordinateSpace)
    assert state.coordspace.names == ("x", "y")
    np.testing.assert_array_equal(state.coordspace.scales, [3e-9, 4e-9])


def test_layers():
    layer_json = [
        {"name": "a", "type": "segmentation", "visible": False},
        {"name": "b", "type": "image"},
    ]
    layers_ro = viewer_state.Layers(layer_json, _readonly=True)
    assert layers_ro[0].name == "a"
    assert isinstance(layers_ro[0].layer, viewer_state.SegmentationLayer)
    assert layers_ro[0].visible is False
    assert isinstance(layers_ro["a"].layer, viewer_state.SegmentationLayer)
    assert layers_ro[1].name == "b"
    assert isinstance(layers_ro[1].layer, viewer_state.ImageLayer)
    assert layers_ro[1].visible is True
    assert isinstance(layers_ro["b"].layer, viewer_state.ImageLayer)

    with pytest.raises(AttributeError):
        layers_ro["c"] = viewer_state.ImageLayer()

    with pytest.raises(AttributeError):
        del layers_ro[0]
    with pytest.raises(AttributeError):
        del layers_ro["a"]
    with pytest.raises(AttributeError):
        del layers_ro[:]

    layers_rw = viewer_state.Layers(layer_json)
    del layers_rw[0]
    assert layers_rw.to_json() == [
        {"name": "b", "type": "image"},
    ]

    layers_rw = viewer_state.Layers(layer_json)
    del layers_rw["a"]
    assert layers_rw.to_json() == [
        {"name": "b", "type": "image"},
    ]

    layers_rw = viewer_state.Layers(layer_json)
    layers_rw[0:1] = [viewer_state.ManagedLayer("c", viewer_state.ImageLayer())]
    assert [layer.name for layer in layers_rw] == ["c", "b"]
    with pytest.raises(TypeError):
        layers_rw[0:1] = ["not_a_layer"]  # type: ignore[list-item]

    layers_rw = viewer_state.Layers(layer_json)
    del layers_rw[:]
    assert layers_rw.to_json() == []


def test_tool():
    p = viewer_state.Tool("shaderControl", control="abc")
    assert isinstance(p, viewer_state.ShaderControlTool)
    assert p.control == "abc"

    p2 = viewer_state.ShaderControlTool(control="abc")
    assert p2.control == "abc"


def test_voxel_editing_tools():
    p = viewer_state.Tool("paintBrush")
    assert isinstance(p, viewer_state.PaintBrushTool)
    assert viewer_state.UndoPaintTool(layer="seg").to_json() == {
        "type": "undoPaint",
        "layer": "seg",
    }


def test_voxel_editing_state():
    layer = viewer_state.SegmentationLayer(
        source={
            "url": "zarr://http://localhost/seg",
            "subsources": {"default": {"enabled": True, "writingEnabled": True}},
        },
        voxelEditing={"paintValue": "18446744073709551615", "brushShape": "sphere"},
    )
    assert layer.source[0].subsources["default"].writing_enabled is True
    assert layer.voxel_editing.paint_value == 2**64 - 1
    assert layer.voxel_editing.brush_shape == "sphere"
    assert layer.voxel_editing.brush_radius == 3

    layer.voxel_editing.paint_value = -5
    layer.voxel_editing.erase_paint_value_only = True
    json = layer.to_json()["voxelEditing"]
    assert json["paintValue"] == "-5"
    assert json["erasePaintValueOnly"] is True


def test_annotation():
    viewer_state.PointAnnotation(point=[1])
