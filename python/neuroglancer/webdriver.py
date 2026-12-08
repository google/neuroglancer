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
"""Interface for controlling a browser that runs Neuroglancer."""

import contextlib
import json
import os
import re
import sys
import threading
import time
from collections.abc import Callable, Iterator, Sequence
from itertools import islice
from typing import TYPE_CHECKING, TextIO
from urllib.parse import urlsplit

if TYPE_CHECKING:
    from selenium.webdriver.common.bidi.log import ConsoleLogEntry

    from .viewer_state import ViewerState
else:
    ConsoleLogEntry = None

LogListener = Callable[[ConsoleLogEntry], None]


def _parse_firefox_console_line(line: str) -> tuple[str, str] | None:
    match = re.fullmatch(r"console\.(\w+): (.*)", line.rstrip("\n"))
    if match is None:
        return None
    method, text = match.groups()
    # Firefox prints single string arguments as quoted JavaScript source.
    if text.startswith('"'):
        try:
            text = json.loads(text)
        except json.JSONDecodeError:
            # Multiple arguments and non-JSON JavaScript values are printed raw.
            pass
    return method, text


def _source_shape(value: object) -> str:
    if isinstance(value, list):
        entries = [
            type(entry).__name__
            if not isinstance(entry, dict)
            else _source_shape(entry)
            for entry in value[:2]
        ]
        return f"list(len={len(value)}, first=[{'; '.join(entries)}])"
    if isinstance(value, dict):
        fields = (
            key
            for key in ("url", "transform", "enableDefaultSubsources", "subsources")
            if key in value
        )
        return f"dict({','.join(fields)})"
    return type(value).__name__


def _state_difference_paths(
    screenshot: object, python: object, path: str = "$"
) -> Iterator[str]:
    if screenshot == python:
        return
    if isinstance(screenshot, dict) and isinstance(python, dict):
        for key in sorted(screenshot.keys() | python.keys()):
            # Dynamic keys may contain URLs or other user data.
            field = key if re.fullmatch(r"[a-zA-Z0-9_]{1,64}", key) else "<key>"
            child_path = f"{path}.{field}"
            if key not in screenshot or key not in python:
                if key == "source":
                    browser_shape = (
                        _source_shape(screenshot[key])
                        if key in screenshot
                        else "missing"
                    )
                    python_shape = (
                        _source_shape(python[key]) if key in python else "missing"
                    )
                    yield f"{child_path} (browser={browser_shape}, python={python_shape})"
                else:
                    yield child_path
            else:
                yield from _state_difference_paths(
                    screenshot[key], python[key], child_path
                )
    elif (
        isinstance(screenshot, list)
        and isinstance(python, list)
        and len(screenshot) == len(python)
    ):
        for i, (left, right) in enumerate(zip(screenshot, python)):
            yield from _state_difference_paths(left, right, f"{path}[{i}]")
    else:
        if path.endswith(".source"):
            yield f"{path} (browser={_source_shape(screenshot)}, python={_source_shape(python)})"
        else:
            yield path


class WebdriverBase:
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
        firefox_console_stdout: bool = False,
    ):
        self.headless = headless
        self.browser = browser
        self.window_size = window_size
        self.headless = headless
        self.docker = docker
        self.extra_command_line_args = (
            list(extra_command_line_args) if extra_command_line_args else []
        )
        self.debug = debug
        self.browser_binary_path = browser_binary_path
        if firefox_console_stdout and browser != "firefox":
            raise ValueError("firefox_console_stdout requires Firefox")
        self._firefox_console_stdout = firefox_console_stdout
        self._stdout_listeners: list[LogListener] = []
        self._stdout_listener_lock = threading.Lock()

        self._closed = False
        self._init_driver()

        if print_logs:
            self.add_log_listener(
                lambda log: print(f"console.{log.level}: {log.text}", file=sys.stderr)
            )

    def _init_chrome(self):
        import selenium.webdriver

        chrome_options = selenium.webdriver.ChromeOptions()
        chrome_options.enable_bidi = True
        if self.headless:
            chrome_options.add_argument("--headless=new")
        chrome_options.add_experimental_option("excludeSwitches", ["enable-automation"])
        if self.browser_binary_path:
            chrome_options.binary_location = self.browser_binary_path
        if self.docker:
            # https://www.intricatecloud.io/2019/05/running-webdriverio-tests-using-headless-chrome-inside-a-container/
            chrome_options.add_argument("--no-sandbox")
            chrome_options.add_argument("--disable-gpu")
            chrome_options.add_argument("--disable-setuid-sandbox")
            chrome_options.add_argument("--disable-dev-shm-usage")
        chrome_options.add_argument(
            "--window_size=%dx%d" % (self.window_size[0], self.window_size[1])
        )
        for arg in self.extra_command_line_args:
            chrome_options.add_argument(arg)
        self.driver = selenium.webdriver.Chrome(options=chrome_options)

    def _init_firefox(self):
        import selenium.webdriver
        from selenium.webdriver.firefox.service import Service

        options = selenium.webdriver.FirefoxOptions()
        if self.headless:
            options.add_argument("--headless")
        options.arguments.extend(self.extra_command_line_args)
        if self.browser_binary_path:
            options.binary_location = self.browser_binary_path
        if self._firefox_console_stdout:
            options.enable_bidi = False
            options.set_capability("moz:debuggerAddress", False)
            options.set_preference("devtools.console.stdout.content", True)
            read_fd, write_fd = os.pipe()
            threading.Thread(
                target=self._read_firefox_console,
                args=(os.fdopen(read_fd, encoding="utf-8", errors="replace"),),
                daemon=True,
            ).start()
            with os.fdopen(write_fd, "wb") as output:
                self.driver = selenium.webdriver.Firefox(
                    options=options,
                    service=Service(
                        service_args=["--log", "debug"] if self.debug else None,
                        log_output=output,
                    ),
                )
            if self.driver.capabilities.get(
                "webSocketUrl"
            ) or self.driver.capabilities.get("moz:debuggerAddress"):
                self.driver.quit()
                raise RuntimeError("Firefox unexpectedly enabled remote debugging")
            return

        options.enable_bidi = True
        self.driver = selenium.webdriver.Firefox(
            options=options,
            # Selenium closes its log output on shutdown.
            service=Service(
                service_args=["--log", "debug"],
                log_output=os.fdopen(os.dup(2), "wb"),
            )
            if self.debug
            else None,
        )

    def _read_firefox_console(self, stream: TextIO) -> None:
        from selenium.webdriver.common.bidi.log import ConsoleLogEntry

        with stream:
            for line in stream:
                entry = _parse_firefox_console_line(line)
                if entry is None:
                    if self.debug:
                        print(line, end="", file=sys.stderr, flush=True)
                    continue
                method, text = entry
                log = ConsoleLogEntry(
                    level=method,
                    text=text,
                    timestamp=str(time.time_ns() // 1_000_000),
                    method=method,
                    args=[],
                    type_="console",
                )
                with self._stdout_listener_lock:
                    listeners = tuple(self._stdout_listeners)
                for listener in listeners:
                    listener(log)

    def _init_driver(self):
        if self.browser == "chrome":
            self._init_chrome()
        elif self.browser == "firefox":
            self._init_firefox()
        else:
            raise ValueError(
                f'unsupported browser: {self.browser}, must be "chrome" or "firefox"'
            )

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc_value, traceback):
        self.driver.quit()
        self._closed = True

    def add_log_listener(self, listener: LogListener) -> Callable[[], None]:
        if self._firefox_console_stdout:
            with self._stdout_listener_lock:
                self._stdout_listeners.append(listener)

            def unregister_stdout():
                with self._stdout_listener_lock:
                    self._stdout_listeners.remove(listener)

            return unregister_stdout

        console_id = self.driver.script.add_console_message_handler(listener)
        error_id = self.driver.script.add_javascript_error_handler(listener)

        def unregister():
            self.driver.script.remove_console_message_handler(console_id)
            self.driver.script.remove_javascript_error_handler(error_id)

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
        event = threading.Event()

        def handle_message(msg):
            if event.is_set():
                return
            if re.fullmatch(pattern, msg.text):
                event.set()

        with self.log_listener(handle_message):
            yield
            if not event.wait(timeout):
                raise TimeoutError

    def reload_browser(self):
        """Reloads the browser (useful if it crashes/becomes unresponsive)."""
        try:
            self.driver.quit()
        except Exception:
            pass
        self._init_driver()

    @property
    def root_element(self):
        return self.driver.find_element("xpath", "//body")

    def action_chain(self):
        import selenium.webdriver

        return selenium.webdriver.ActionChains(self.driver)


class Webdriver(WebdriverBase):
    def __init__(self, viewer=None, **kwargs):
        if viewer is None:
            from .viewer import Viewer

            viewer = Viewer()
        self.viewer = viewer
        super().__init__(**kwargs)

    def _init_driver(self):
        super()._init_driver()
        url = self.viewer.get_viewer_url()
        if self.debug:
            self.viewer._trace_screenshots = True
            self.viewer._trace_volume_requests = True
            parts = urlsplit(url)
            query = "&".join(
                filter(None, (parts.query, "traceScreenshots=1", "traceVolumes=1"))
            )
            url = parts._replace(query=query).geturl()
        self.driver.get(url)

    def sync(self) -> "ViewerState":
        """Wait until client is ready."""
        last_mismatch: tuple[str, ...] | None = None
        while True:
            reply = self.viewer.screenshot()
            new_state = reply.viewer_state
            # Ensure self.viewer.state has also been updated to the new state.
            # The state sent in the screenshot reply can be newer.
            python_state = self.viewer.state
            if new_state == python_state:
                if last_mismatch is not None:
                    print(
                        f"[screenshot-trace] python sync state matched id={reply.screenshot.id}",
                        file=sys.stderr,
                        flush=True,
                    )
                return new_state
            if self.debug:
                paths = tuple(
                    islice(
                        _state_difference_paths(
                            new_state.to_json(), python_state.to_json()
                        ),
                        13,
                    )
                )
                if len(paths) > 12:
                    paths = (*paths[:12], "...")
                if paths != last_mismatch:
                    last_mismatch = paths
                    fields = ", ".join(paths) or "$"
                    print(
                        f"[screenshot-trace] python sync state mismatch id={reply.screenshot.id} fields={fields}",
                        file=sys.stderr,
                        flush=True,
                    )
            time.sleep(0.1)
