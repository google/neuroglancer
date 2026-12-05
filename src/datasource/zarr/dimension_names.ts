/**
 * @license
 * Copyright 2020 Google Inc.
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

import {
  isLocalOrChannelDimension,
  isValidDimensionName,
} from "#src/coordinate_transform.js";

export function getNormalizedDimensionNames(
  names: (string | null)[],
  zarrVersion: 2 | 3,
): string[] {
  const explicitNames = new Set(
    names.filter(
      (name): name is string => name !== null && isValidDimensionName(name),
    ),
  );
  const seenNames = new Set<string>();
  const dimPrefix = zarrVersion === 2 ? "d" : "dim_";
  const isAvailable = (name: string) =>
    !seenNames.has(name) && !explicitNames.has(name);

  return names.map((name, i) => {
    const isExplicit = name !== null && explicitNames.has(name);
    const base = isExplicit
      ? name
      : name?.match(/^[a-zA-Z][a-zA-Z_0-9]*['^]?/)?.[0];
    if (base === undefined) {
      let j = i;
      while (true) {
        const generatedName = `${dimPrefix}${j++}`;
        if (isAvailable(generatedName)) {
          seenNames.add(generatedName);
          return generatedName;
        }
      }
    }
    if (isExplicit ? !seenNames.has(base) : isAvailable(base)) {
      seenNames.add(base);
      return base;
    }
    const suffix = isLocalOrChannelDimension(base) ? base.slice(-1) : "";
    const stem = suffix === "" ? base : base.slice(0, -1);
    let j = 1;
    while (true) {
      const generatedName = `${stem}${j++}${suffix}`;
      if (isAvailable(generatedName)) {
        seenNames.add(generatedName);
        return generatedName;
      }
    }
  });
}
