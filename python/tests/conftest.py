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

import os
import pathlib
import re
import subprocess
import sys
import threading
from collections.abc import Callable, Iterator
from concurrent.futures import ThreadPoolExecutor

import neuroglancer.static_file_server
import neuroglancer.webdriver
import pytest


def pytest_addoption(parser):
    parser.addoption(
        "--headless",
        action="store_true",
        default=False,
        help="Run Chrome browser headless",
    )
    parser.addoption(
        "--debug-webdriver",
        action="store_true",
        default=False,
        help=(
            "Show webdriver debug logs and trace screenshots, shared state, "
            "title updates, volume reads, and chunk worker responsiveness"
        ),
    )
    parser.addoption(
        "--webdriver-docker",
        action="store_true",
        default=False,
        help="Use webdriver configuration that supports running inside docker",
    )
    parser.addoption(
        "--neuroglancer-server-debug",
        action="store_true",
        default=False,
        help="Debug the Neuroglancer web server.",
    )
    parser.addoption(
        "--static-content-url", default=None, help="URL to Neuroglancer Python client"
    )
    parser.addoption(
        "--build-client",
        action="store_true",
        default=False,
        help="Test using a client built from source automatically.",
    )
    parser.addoption(
        "--browser",
        choices=["chrome", "firefox"],
        default="chrome",
        help="Specifies the browser to use.",
    )
    parser.addoption(
        "--browser-binary-path",
        help="Overrides default browser executable path.",
    )
    parser.addoption(
        "--skip-browser-tests",
        action="store_true",
        default=False,
        help="Skip tests that rely on a web browser.",
    )
    parser.addoption(
        "--failure-screenshot-dir",
        help="Save screenshots to specified directory in case of test failures.",
    )
    parser.addoption(
        "--firefox-stack-dir",
        type=pathlib.Path,
        help=(
            "Save Linux Firefox native stacks on a constructor-stall trace with "
            "--debug-webdriver, or on a test timeout without it (signal method only)."
        ),
    )
    parser.addoption(
        "--firefox-no-bidi",
        action="store_true",
        help="Use classic Firefox WebDriver and read console traces from stdout.",
    )


def _capture_firefox_stacks(browser_pid: int, output_dir: pathlib.Path) -> None:
    output_dir.mkdir(parents=True, exist_ok=True)
    processes: dict[int, list[tuple[int, bool]]] = {}
    with (output_dir / f"firefox-{browser_pid}-capture.log").open("w") as log:
        try:
            listing = subprocess.check_output(
                ["ps", "-ww", "-eo", "pid=,ppid=,args="],
                text=True,
                timeout=3,
            )
        except (OSError, subprocess.SubprocessError) as error:
            print(f"Could not enumerate Firefox children: {error}", file=log)
            listing = ""

        for line in listing.splitlines():
            pid_text, ppid_text, *args = line.split()
            processes.setdefault(int(ppid_text), []).append(
                (int(pid_text), "-contentproc" in args)
            )
        targets = [browser_pid]
        descendants = [browser_pid]
        while descendants:
            for pid, is_content in processes.get(descendants.pop(), ()):
                descendants.append(pid)
                if is_content:
                    targets.append(pid)

        print(f"Attempting native stacks for Firefox PIDs {targets}", file=log)
        print(f"Firefox native-stack capture: PIDs {targets}", file=sys.stderr)

    def capture(pid: int) -> None:
        role = "browser" if pid == browser_pid else "child"
        with (output_dir / f"firefox-{browser_pid}-{role}-{pid}.txt").open("w") as log:
            print(f"Firefox {role} process {pid}", file=log, flush=True)
            try:
                result = subprocess.run(
                    [
                        "sudo",
                        "-A",
                        "timeout",
                        "--kill-after=1s",
                        "8s",
                        "gdb",
                        "-nx",
                        "-batch",
                        "--pid",
                        str(pid),
                        "-iex",
                        "set auto-load off",
                        "-iex",
                        "set debuginfod enabled off",
                        "-ex",
                        "set print frame-arguments none",
                        "-ex",
                        "thread apply all bt 40",
                        "-ex",
                        "info proc mappings",
                        "-ex",
                        "detach",
                    ],
                    stdin=subprocess.DEVNULL,
                    stdout=log,
                    stderr=subprocess.STDOUT,
                    check=False,
                )
                print(f"GDB command exit status: {result.returncode}", file=log)
            except OSError as error:
                print(f"Could not start GDB: {error}", file=log)

    with ThreadPoolExecutor(max_workers=4) as executor:
        for _ in executor.map(capture, targets):
            pass


def _firefox_browser_pid(webdriver: neuroglancer.webdriver.WebdriverBase) -> int:
    pid = webdriver.driver.capabilities.get("moz:processID")
    if not isinstance(pid, int) or pid <= 1:
        raise RuntimeError("Firefox did not report a valid moz:processID")
    return pid


def _setup_webdriver(request, cls):
    config = request.config
    stack_dir = config.getoption("--firefox-stack-dir")
    debug = config.getoption("--debug-webdriver")
    if stack_dir is not None:
        if sys.platform != "linux" or config.getoption("--browser") != "firefox":
            raise pytest.UsageError("--firefox-stack-dir requires Linux and Firefox")
        if not debug and config.getoption("timeout_method", None) != "signal":
            raise pytest.UsageError(
                "--firefox-stack-dir without --debug-webdriver requires --timeout-method=signal"
            )

    webdriver = cls(
        headless=config.getoption("--headless"),
        docker=config.getoption("--webdriver-docker"),
        debug=debug,
        browser=config.getoption("--browser"),
        browser_binary_path=config.getoption("--browser-binary-path"),
        firefox_console_stdout=config.getoption("--firefox-no-bidi"),
    )

    # Note: Regular atexit functions are run only after non-daemon threads are joined.
    # However, Selenium creates a non-daemon thread for bidi websocket communication,
    # which blocks Python from exiting.
    #
    # The `threading._register_atexit` function registers an early atexit callback to be
    # invoked *before* non-daemon threads are joined.
    threading._register_atexit(webdriver.driver.quit)
    if stack_dir is not None and debug:
        pid = _firefox_browser_pid(webdriver)
        stall = re.compile(
            r"^\[volume-trace\] browser main chunk worker ping still unanswered "
            r"after 5s heartbeatAdvanced=false \S+ independentProbeReplied=false "
            r'rpcPingHandled=false lastWorkerEvent="[^"]* constructor starting\b'
        )
        capture_lock = threading.Lock()

        def on_log(log: neuroglancer.webdriver.ConsoleLogEntry) -> None:
            # Capture once per browser without blocking log delivery.
            if (
                log.text
                and stall.match(log.text)
                and capture_lock.acquire(blocking=False)
            ):
                threading.Thread(
                    target=_capture_firefox_stacks,
                    args=(pid, stack_dir),
                    daemon=True,
                ).start()

        webdriver.add_log_listener(on_log)
    return webdriver


@pytest.fixture(scope="session")
def _webdriver_internal(request):
    if request.config.getoption("--skip-browser-tests"):
        pytest.skip("--skip-browser-tests")
    if request.config.getoption("--build-client"):
        neuroglancer.set_dev_server_content_source()
    else:
        static_content_url = request.config.getoption("--static-content-url")
        if static_content_url is not None:
            neuroglancer.set_static_content_source(url=static_content_url)
    webdriver = _setup_webdriver(request, neuroglancer.webdriver.Webdriver)
    if request.config.getoption("--neuroglancer-server-debug"):
        neuroglancer.server.debug = True
    return webdriver


@pytest.fixture(scope="session")
def webdriver_generic(request):
    if request.config.getoption("--skip-browser-tests"):
        pytest.skip("--skip-browser-tests")
    webdriver = _setup_webdriver(request, neuroglancer.webdriver.WebdriverBase)
    return webdriver


# https://docs.pytest.org/en/latest/example/simple.html#making-test-result-information-available-in-fixtures
@pytest.hookimpl(tryfirst=True, hookwrapper=True)
def pytest_runtest_makereport(item, call):
    # execute all other hooks to obtain the report object
    outcome = yield
    rep = outcome.get_result()

    # set a report attribute for each phase of a call, which can
    # be "setup", "call", "teardown"

    setattr(item, "rep_" + rep.when, rep)
    stack_dir = item.config.getoption("--firefox-stack-dir")
    if stack_dir is not None and not item.config.getoption("--debug-webdriver"):
        webdriver = item.funcargs.get("webdriver")
        if (
            webdriver is not None
            and rep.when == "call"
            and rep.failed
            and call.excinfo is not None
            and call.excinfo.errisinstance(pytest.fail.Exception)
            and re.fullmatch(
                r"Timeout \(>[\d.]+s\) from pytest-timeout\.", str(call.excinfo.value)
            )
        ):
            print(
                f"Capturing Firefox native stacks after timeout: {item.nodeid}",
                file=sys.stderr,
            )
            _capture_firefox_stacks(_firefox_browser_pid(webdriver), stack_dir)


# browser-based tests are flaky and can hang, so set a 30 second timeout and retry up to 5 times.
# Use `func_only=true` to work around https://github.com/pytest-dev/pytest-rerunfailures/issues/99
@pytest.fixture(
    params=[
        pytest.param(
            None,
            marks=[
                pytest.mark.flaky(reruns=5),
                pytest.mark.timeout(timeout=30, func_only=True),
            ],
        )
    ]
)
def webdriver(_webdriver_internal, request):
    viewer = _webdriver_internal.viewer
    viewer.set_state({})
    viewer.actions.clear()
    viewer.config_state.set_state({})
    yield _webdriver_internal
    if request.node.rep_setup.passed and request.node.rep_call.failed:
        screenshot_dir = request.config.getoption("--failure-screenshot-dir")
        if screenshot_dir:
            # Collect screenshot
            os.makedirs(screenshot_dir, exist_ok=True)
            _webdriver_internal.driver.save_screenshot(
                os.path.join(screenshot_dir, request.node.nodeid + ".png")
            )


@pytest.fixture
def static_file_server() -> Iterator[Callable[[pathlib.Path], str]]:
    servers: list[neuroglancer.static_file_server.StaticFileServer] = []

    def serve_path(path: pathlib.Path):
        server = neuroglancer.static_file_server.StaticFileServer(str(path))
        servers.append(server)
        return server.url

    try:
        yield serve_path
    finally:
        for server in servers:
            server.request_stop()
        for server in servers:
            server.stop()


@pytest.fixture
def tempdir_server(tmp_path: pathlib.Path, static_file_server):
    yield (tmp_path, static_file_server(tmp_path))
