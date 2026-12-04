/**
 * @license
 * Copyright 2026 Google Inc.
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

import path from "node:path";
import type { TestCase, TestModule, TestSuite } from "vitest/node";
import type { ReportedHookContext, Reporter } from "vitest/reporters";

function log(message: string) {
  process.stderr.write(`[browser-progress] ${message}\n`);
}

function logEntity(event: string, entity: TestModule | TestSuite | TestCase) {
  if (!entity.project.config.browser.enabled) return;
  const module = entity.type === "module" ? entity : entity.module;
  const file = path.relative(process.cwd(), module.moduleId);
  const name = entity.type === "module" ? "" : ` > ${entity.fullName}`;
  log(`${event}: ${file}${name}`);
}

export default class BrowserProgressReporter implements Reporter {
  onTestModuleQueued(module: TestModule) {
    logEntity("file queued", module);
  }

  onTestModuleCollected(module: TestModule) {
    logEntity("file collected", module);
  }

  onTestModuleStart(module: TestModule) {
    logEntity("file start", module);
  }

  onTestModuleEnd(module: TestModule) {
    logEntity(`file end (${module.state()})`, module);
  }

  onTestCaseReady(test: TestCase) {
    logEntity("test start", test);
  }

  onTestCaseResult(test: TestCase) {
    logEntity(`test end (${test.result().state})`, test);
  }

  onHookStart(hook: ReportedHookContext) {
    logEntity(`hook start (${hook.name})`, hook.entity);
  }

  onHookEnd(hook: ReportedHookContext) {
    logEntity(`hook end (${hook.name})`, hook.entity);
  }

  onTestRunEnd: NonNullable<Reporter["onTestRunEnd"]> = (
    _modules,
    _errors,
    reason,
  ) => {
    log(`run end (${reason})`);
  };
}
