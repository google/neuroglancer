# @license
# Copyright 2021 Google Inc.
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
"""Tests that the browser title can be set and cleared from Python."""

import sys

import neuroglancer
import numpy as np


def _assert_document_title(webdriver, expected):
    state = webdriver.sync()
    driver = webdriver.driver
    # The title binding applies the synced state on the next animation frame.
    driver.execute_async_script("requestAnimationFrame(() => arguments[0]())")
    actual = driver.title
    if actual != expected and webdriver.debug:
        document_title = driver.execute_script("return document.title")
        print(
            f"[title-trace] python title mismatch viewerTitle={state.title!r} "
            f"expected={expected!r} seleniumTitle={actual!r} documentTitle={document_title!r}",
            file=sys.stderr,
            flush=True,
        )
    assert actual == expected


def test_title(webdriver):
    a = np.array([[[255]]], dtype=np.uint8)
    with webdriver.viewer.txn() as s:
        s.dimensions = neuroglancer.CoordinateSpace(
            names=["x", "y", "z"], units="nm", scales=[1, 1, 1]
        )
        s.layers.append(
            name="a",
            layer=neuroglancer.ImageLayer(
                source=neuroglancer.LocalVolume(data=a, dimensions=s.dimensions),
            ),
        )

    _assert_document_title(webdriver, "neuroglancer")

    with webdriver.viewer.txn() as s:
        s.title = "the title"

    _assert_document_title(webdriver, "the title - neuroglancer")

    with webdriver.viewer.txn() as s:
        s.title = None

    _assert_document_title(webdriver, "neuroglancer")
