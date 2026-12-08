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

import json
import os
import re
import subprocess
import sys
import threading
from types import SimpleNamespace
from unittest.mock import Mock

import neuroglancer
import numpy as np
import pytest
from neuroglancer.webdriver import Webdriver, WebdriverBase


def test_firefox_debug_service_preserves_stderr():
    pytest.importorskip("selenium.webdriver")
    result = subprocess.run(
        [
            sys.executable,
            "-c",
            """
import sys
from unittest.mock import Mock, patch

from neuroglancer.webdriver import WebdriverBase

def launch(*, options, service):
    service.process = None
    return Mock(quit=service.stop)

with patch("selenium.webdriver.Firefox", launch):
    with WebdriverBase(browser="firefox", debug=True, print_logs=False):
        pass
    sys.stderr.buffer.write(b"late browser diagnostic")
""",
        ],
        capture_output=True,
        text=True,
        timeout=10,
    )
    assert result.returncode == 0, result.stderr
    assert result.stderr == "late browser diagnostic"


def test_firefox_stdout_delivers_worker_trace_without_bidi(monkeypatch):
    selenium_webdriver = pytest.importorskip("selenium.webdriver")
    driver = Mock(capabilities={})
    outputs = []

    def launch(*, options, service):
        capabilities = options.to_capabilities()
        assert capabilities["webSocketUrl"] is False
        assert capabilities["moz:debuggerAddress"] is False
        assert capabilities["moz:firefoxOptions"]["prefs"][
            "devtools.console.stdout.content"
        ]
        outputs.append(os.fdopen(os.dup(service.log_output.fileno()), "wb"))
        return driver

    monkeypatch.setattr(selenium_webdriver, "Firefox", launch)
    webdriver = WebdriverBase(
        browser="firefox", firefox_console_stdout=True, print_logs=False
    )
    message = (
        "[volume-trace] browser main chunk worker ping still unanswered after 5s "
        'lastWorkerEvent="worker=1 constructor starting awaitingReady=[]"'
    )
    observed = []
    done = threading.Event()

    def record(log):
        observed.append(log.text)
        done.set()

    with outputs[0] as output, webdriver.log_listener(record):
        with webdriver.wait_for_log_message(re.escape(message), timeout=3):
            output.write(f"console.info: {json.dumps(message)}\n".encode())
            output.flush()
        assert done.wait(3)
    assert observed == [message]
    assert not driver.script.mock_calls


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
