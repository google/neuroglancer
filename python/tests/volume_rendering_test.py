# @license
# Copyright 2026 Google Inc.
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
"""Test volume rendering picking and rendering."""

import threading

import neuroglancer
import numpy as np
import pytest


def _setup_viewer_with_volume_and_mesh(webdriver, orthographic, mesh_opacity=1.0):
    shape = (20, 20, 20)

    # Image data in the far half of the volume (high z = far from default camera,
    # which looks in the +z direction so low z is nearest).
    image_data = np.zeros(shape, dtype=np.uint8)
    image_data[1:19, 1:19, 11:20] = 255

    # Segmentation cube in the near half (low z = close to default camera).
    # The cube must not touch any array boundary so that marching cubes generates
    # a fully closed mesh rather than an open plane.
    seg_data = np.zeros(shape, dtype=np.uint64)
    seg_data[1:19, 1:19, 1:9] = 1

    with webdriver.viewer.txn() as s:
        s.dimensions = neuroglancer.CoordinateSpace(
            names=["x", "y", "z"], units="nm", scales=[1, 1, 1]
        )
        s.layers.append(
            name="image",
            layer=neuroglancer.ImageLayer(
                source=neuroglancer.LocalVolume(
                    data=image_data, dimensions=s.dimensions
                ),
                volume_rendering_mode="Max",
                shader="""
#uicontrol invlerp normalized
void main() {
    emitRGBA(vec4(0.0, 0.0, normalized(), 1.0));
}
                """,
            ),
        )
        s.layers.append(
            name="seg",
            layer=neuroglancer.SegmentationLayer(
                source=neuroglancer.LocalVolume(data=seg_data, dimensions=s.dimensions),
                segments=[1],
                segment_default_color="#ff0000",
                hover_highlight=False,
                object_alpha=mesh_opacity,
            ),
        )
        s.layout = "3d"
        s.layout.orthographic_projection = orthographic
        s.show_axis_lines = False
        s.position = [10, 10, 10]
        s.projection_scale = 15


@pytest.mark.parametrize("orthographic", [False, True])
def test_volume_rendering_occlusion(webdriver, orthographic):
    """Test that an opaque mesh occludes a volume rendered from an image volume.

    Specifically, this aims to check the harder case where the mesh sits
    inside a single image chunk, as opposed to fully being in front of the chunk.
    """
    _setup_viewer_with_volume_and_mesh(webdriver, orthographic=orthographic)

    # Capture the same mesh without the volume to control for lighting.
    with webdriver.viewer.txn() as s:
        s.layers["image"].visible = False

    webdriver.sync()
    mesh_pixels = webdriver.viewer.screenshot(size=[10, 10]).screenshot.image_pixels
    np.testing.assert_array_equal(mesh_pixels[..., 1], 0)
    np.testing.assert_array_equal(mesh_pixels[..., 2], 0)
    np.testing.assert_array_equal(mesh_pixels[..., 3], 255)
    assert np.all(mesh_pixels[..., 0] > 0)

    # Adding a volume behind the opaque mesh must not change any pixels.
    with webdriver.viewer.txn() as s:
        s.layers["image"].visible = True

    webdriver.sync()
    pixels = webdriver.viewer.screenshot(size=[10, 10]).screenshot.image_pixels
    np.testing.assert_array_equal(pixels, mesh_pixels)

    # Verify that the hidden volume actually covers the tested pixels.
    with webdriver.viewer.txn() as s:
        s.layers["seg"].visible = False

    webdriver.sync()
    volume_pixels = webdriver.viewer.screenshot(size=[10, 10]).screenshot.image_pixels
    expected_volume_pixels = np.tile(
        np.array([0, 0, 255, 255], dtype=np.uint8), (10, 10, 1)
    )
    np.testing.assert_array_equal(volume_pixels, expected_volume_pixels)

    # Capture a volume-only control with the reversed camera as well.
    with webdriver.viewer.txn() as s:
        s.projection_orientation = [0, 1, 0, 0]

    webdriver.sync()
    volume_pixels = webdriver.viewer.screenshot(size=[10, 10]).screenshot.image_pixels
    np.testing.assert_array_equal(volume_pixels, expected_volume_pixels)

    # Adding the mesh behind the opaque volume must not change any pixels.
    with webdriver.viewer.txn() as s:
        s.layers["seg"].visible = True

    webdriver.sync()
    pixels = webdriver.viewer.screenshot(size=[10, 10]).screenshot.image_pixels
    np.testing.assert_array_equal(pixels, volume_pixels)


@pytest.mark.parametrize("orthographic", [False, True])
def test_transparent_mesh_color_is_premultiplied(webdriver, orthographic):
    _setup_viewer_with_volume_and_mesh(webdriver, orthographic=orthographic)

    webdriver.sync()
    opaque_pixels = webdriver.viewer.screenshot(size=[10, 10]).screenshot.image_pixels

    with webdriver.viewer.txn() as s:
        s.layers["seg"].object_alpha = 0.5

    webdriver.sync()
    transparent_pixels = webdriver.viewer.screenshot(
        size=[10, 10]
    ).screenshot.image_pixels
    assert np.all(transparent_pixels[..., 0] > 0)
    assert np.all(transparent_pixels[..., 0] < opaque_pixels[..., 0])


@pytest.mark.parametrize("orthographic", [False, True])
def test_segment_color_shader_alpha_makes_mesh_transparent(webdriver, orthographic):
    _setup_viewer_with_volume_and_mesh(webdriver, orthographic=orthographic)

    with webdriver.viewer.txn() as s:
        s.layers["seg"].segment_color_shader = """
vec4 segmentColor(vec4 color, bool hasProperties, bool isStated) {
    return vec4(color.rgb, 0.5);
}
"""

    webdriver.sync()
    pixels = webdriver.viewer.screenshot(size=[10, 10]).screenshot.image_pixels
    assert np.all(pixels[..., 0] > 0)
    assert np.all(pixels[..., 2] > 0)


@pytest.mark.parametrize("orthographic", [False, True])
def test_volume_rendering_picking_does_not_occlude_mesh(webdriver, orthographic):
    """Volume rendering must not steal pick buffer entries from a transparent entry in front of it.

    Scene: a transparent segmentation mesh occupies the near half of the volume (low z,
    close to the default camera which looks in the +z direction), and an image volume
    occupies the far half (high z).  Clicking the centre of the 3-D view should pick
    the mesh, not the image.

    The regression being guarded: before the fix, volume rendering wrote the near-plane
    depth (≈ 0) to the picking buffer, making it appear closer than any real geometry
    and stealing pick buffer entries from meshes that were geometrically in front of it.
    """
    _setup_viewer_with_volume_and_mesh(
        webdriver, orthographic=orthographic, mesh_opacity=0.5
    )

    # threading.Event is required because the pick callback fires on a background
    # thread (browser → Python action dispatch), not on the test's main thread.
    event = threading.Event()
    result = [None]

    def pick_action(action_state):
        result[0] = action_state
        event.set()

    webdriver.viewer.actions.add("pick-action", pick_action)
    with webdriver.viewer.config_state.txn() as cs:
        cs.show_ui_controls = False
        cs.show_panel_borders = False
        cs.input_event_bindings.perspective_view["click0"] = "pick-action"

    webdriver.sync()

    webdriver.action_chain().move_to_element(webdriver.root_element).click().perform()

    assert event.wait(timeout=30.0), "Pick action was not triggered"
    action_state = result[0]
    assert action_state is not None

    seg_pick = action_state.selected_values.get("seg")
    assert seg_pick is not None, (
        "Segmentation mesh was not picked — volume rendering may be incorrectly "
        "occluding it via a wrong picking depth"
    )
    assert seg_pick.value == 1

    # Flip camera 180° around Y so it now looks from +z toward -z.  The image
    # volume (high z) is now in front of the mesh (low z), so the volume should
    # be picked instead.
    event.clear()
    result[0] = None
    with webdriver.viewer.txn() as s:
        s.projection_orientation = [0, 1, 0, 0]
    webdriver.sync()

    webdriver.action_chain().move_to_element(webdriver.root_element).click().perform()

    assert event.wait(timeout=30.0), "Pick action was not triggered after camera flip"
    action_state = result[0]
    assert action_state is not None

    image_pick = action_state.selected_values.get("image")
    assert image_pick is not None, (
        "Image volume was not picked when it is in front of the mesh"
    )
    # We don't assert the value because currently volume rendering reports 0


@pytest.mark.parametrize("orthographic", [False, True])
def test_min_projection_ignores_zarr_edge_chunk_padding(
    tempdir_server, webdriver, orthographic
):
    import tensorstore as ts

    tmp_path, server_url = tempdir_server
    # z has 12 voxels in chunks of 8, so the second chunk stores z 12-15 as
    # fill value 0 past the array bound.
    store = ts.open(
        {
            "driver": "zarr3",
            "kvstore": {"driver": "file", "path": str(tmp_path)},
            "metadata": {
                "chunk_grid": {
                    "name": "regular",
                    "configuration": {"chunk_shape": [16, 16, 8]},
                }
            },
        },
        create=True,
        dtype=ts.uint8,
        shape=[16, 16, 12],
    ).result()
    store[...] = np.full([16, 16, 12], 128, dtype=np.uint8)

    with webdriver.viewer.txn() as s:
        s.layers.append(
            name="image",
            layer=neuroglancer.ImageLayer(
                source=server_url,
                volume_rendering_mode="min",
                shader="""
#uicontrol invlerp normalized(range=[0, 255])
void main() {
    emitRGBA(vec4(vec3(normalized()), 1.0));
}
                """,
            ),
        )
        s.layout = "3d"
        s.layout.orthographic_projection = orthographic
        s.show_axis_lines = False
        # Ray samples at this position and zoom do not land on the z = 12 face.
        s.position = [8, 8, 6.3]
        s.projection_scale = 13
        # Puts high z, and so the padding, nearest the camera.
        s.projection_orientation = [0, 1, 0, 0]

    webdriver.sync()
    pixels = webdriver.viewer.screenshot(size=[10, 10]).screenshot.image_pixels
    np.testing.assert_array_equal(pixels[..., :3], 128)
