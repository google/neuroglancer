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


def test_reload_browser_preserves_log_listener(webdriver):
    old_page = webdriver.page
    logs = []
    with webdriver.log_listener(logs.append):
        webdriver.reload_browser()
        assert old_page.is_closed()
        assert webdriver.page.url == old_page.url
        with webdriver.wait_for_log_message("browser restarted", timeout=3):
            webdriver.page.evaluate(
                "() => setTimeout(() => console.log('browser restarted'), 10)"
            )
    assert any(log.text == "browser restarted" for log in logs)
