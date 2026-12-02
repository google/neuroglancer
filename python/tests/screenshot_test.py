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
"""Tests basic screenshot functionality."""

from types import SimpleNamespace
from unittest.mock import Mock

import neuroglancer
import numpy as np
import pytest
from neuroglancer.webdriver import Webdriver


@pytest.mark.parametrize("debug", [True, False])
def test_sync_traces_changed_state_mismatch_only(monkeypatch, capsys, debug):
    source_url = "https://example.invalid/private-source"
    python_state = neuroglancer.ViewerState(
        {"layers": [{"source": [source_url], "visible": True}]}
    )
    other_source_url = "https://example.invalid/other-source"
    different_source = neuroglancer.ViewerState(
        {"layers": [{"source": [other_source_url], "visible": True}]}
    )
    missing_visibility = neuroglancer.ViewerState(
        {"layers": [{"source": [source_url]}]}
    )
    different_source_shape = neuroglancer.ViewerState(
        {
            "layers": [
                {"source": {"url": other_source_url, "subsources": {}}, "visible": True}
            ]
        }
    )
    screenshot = Mock(
        side_effect=[
            SimpleNamespace(viewer_state=state, screenshot=SimpleNamespace(id=str(i)))
            for i, state in enumerate(
                [
                    different_source,
                    different_source,
                    missing_visibility,
                    different_source_shape,
                    python_state,
                ]
            )
        ]
    )
    monkeypatch.setattr(Webdriver, "_init_driver", lambda self: None)
    monkeypatch.setattr("neuroglancer.webdriver.time.sleep", Mock())
    driver = Webdriver(
        viewer=SimpleNamespace(state=python_state, screenshot=screenshot),
        print_logs=False,
        debug=debug,
    )

    assert driver.sync() is python_state
    assert screenshot.call_count == 5
    assert capsys.readouterr().err.splitlines() == (
        [
            "[screenshot-trace] python sync state mismatch id=0 fields=$.layers[0].source[0]",
            "[screenshot-trace] python sync state mismatch id=2 fields=$.layers[0].visible",
            "[screenshot-trace] python sync state mismatch id=3 fields=$.layers[0].source (browser=dict(url,subsources), python=list(len=1, first=[str]))",
            "[screenshot-trace] python sync state matched id=4",
        ]
        if debug
        else []
    )


def test_screenshot_basic(webdriver):
    a = np.array([[[255]]], dtype=np.uint8)
    with webdriver.viewer.txn() as s:
        s.dimensions = neuroglancer.CoordinateSpace(
            names=["x", "y", "z"], units="nm", scales=[1, 1, 1]
        )
        s.layers.append(
            name="a",
            layer=neuroglancer.ImageLayer(
                source=neuroglancer.LocalVolume(data=a, dimensions=s.dimensions),
                shader="void main () { emitRGB(vec3(1.0, 0.0, 0.0)); }",
            ),
        )
        s.layout = "xy"
        s.cross_section_scale = 1e-6
        s.show_axis_lines = False
        s.position = [0.5, 0.5, 0.5]
    screenshot = webdriver.viewer.screenshot(size=[10, 10]).screenshot
    np.testing.assert_array_equal(
        screenshot.image_pixels,
        np.tile(np.array([255, 0, 0, 255], dtype=np.uint8), (10, 10, 1)),
    )
