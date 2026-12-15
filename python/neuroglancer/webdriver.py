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
"""Interface for controlling a browser that runs Neuroglancer with Playwright."""

import contextlib
import re
import sys
import time
from collections.abc import Callable, Sequence
from typing import TYPE_CHECKING, NamedTuple

if TYPE_CHECKING:
    from playwright.sync_api import Browser, Page


class BrowserLog(NamedTuple):
    level: str
    text: str


LogListener = Callable[[BrowserLog], None]


class WebdriverBase:
    """Owns a Playwright page. Use and close it on the thread that created it."""

    def __init__(
        self,
        headless=True,
        browser="chrome",
        browser_binary_path: str | None = None,
        window_size=(1920, 1080),
        debug=False,
        docker=False,
        print_logs=True,
        extra_command_line_args: Sequence[str] | None = None,
    ):
        from playwright.sync_api import sync_playwright

        if browser not in ("chrome", "firefox"):
            raise ValueError(
                f'unsupported browser: {browser}, must be "chrome" or "firefox"'
            )
        self.headless = headless
        self.browser = browser
        self.window_size = window_size
        self.docker = docker
        self.extra_command_line_args = list(extra_command_line_args or ())
        self.debug = debug
        self.browser_binary_path = browser_binary_path
        self._listeners: list[LogListener] = []
        if print_logs:
            self.add_log_listener(
                lambda log: print(f"console.{log.level}: {log.text}", file=sys.stderr)
            )

        with contextlib.ExitStack() as stack:
            self._playwright = stack.enter_context(sync_playwright())
            self._open_browser()
            self._cleanup = stack.pop_all()

    def _launch_browser(self) -> "Browser":
        args = self.extra_command_line_args.copy()
        if self.debug:
            print(f"Launching {self.browser} with Playwright", file=sys.stderr)
        if self.browser == "chrome":
            if self.docker:
                args.extend(["--disable-dev-shm-usage", "--disable-gpu"])
            return self._playwright.chromium.launch(
                channel=None if self.browser_binary_path else "chromium",
                headless=self.headless,
                executable_path=self.browser_binary_path,
                args=args,
            )
        return self._playwright.firefox.launch(
            headless=self.headless,
            executable_path=self.browser_binary_path,
            args=args,
        )

    def _open_browser(self) -> None:
        with contextlib.ExitStack() as stack:
            browser = self._launch_browser()
            stack.callback(browser.close)
            self.page: Page = browser.new_page(
                viewport={"width": self.window_size[0], "height": self.window_size[1]}
            )
            self.page.on(
                "console", lambda msg: self._emit_log(BrowserLog(msg.type, msg.text))
            )
            self.page.on(
                "pageerror",
                lambda error: self._emit_log(BrowserLog("error", str(error))),
            )
            self._navigate()
            self._browser_cleanup = stack.pop_all()

    def _navigate(self):
        pass

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc_value, traceback):
        self.close()

    def close(self):
        try:
            self._browser_cleanup.close()
        finally:
            self._cleanup.close()

    def _emit_log(self, log: BrowserLog):
        for listener in tuple(self._listeners):
            listener(log)

    def add_log_listener(self, listener: LogListener) -> Callable[[], None]:
        self._listeners.append(listener)

        def unregister():
            self._listeners.remove(listener)

        return unregister

    @contextlib.contextmanager
    def log_listener(self, listener: LogListener):
        unregister = self.add_log_listener(listener)
        try:
            yield
        finally:
            unregister()

    @contextlib.contextmanager
    def wait_for_log_message(self, pattern: str, timeout: float | None = None):
        """Wait for a matching browser console message, with timeout in seconds."""
        with self.page.expect_console_message(
            lambda msg: re.fullmatch(pattern, msg.text) is not None,
            timeout=0 if timeout is None else timeout * 1000,
        ):
            yield

    def reload_browser(self):
        """Restart the browser (useful if it crashes/becomes unresponsive)."""
        self._browser_cleanup.close()
        self._open_browser()


class Webdriver(WebdriverBase):
    def __init__(self, viewer=None, **kwargs):
        if viewer is None:
            from .viewer import Viewer

            viewer = Viewer()
        self.viewer = viewer
        super().__init__(**kwargs)

    def _navigate(self):
        self.page.goto(self.viewer.get_viewer_url())

    def sync(self):
        """Wait until client is ready."""
        while True:
            new_state = self.viewer.screenshot().viewer_state
            # The state sent in the screenshot reply can be newer.
            if new_state == self.viewer.state:
                return new_state
            time.sleep(0.1)
