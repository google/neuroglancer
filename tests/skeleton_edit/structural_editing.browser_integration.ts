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

import { expect, type Page } from "@playwright/test";
import type { SegmentationUserLayer } from "#src/layer/segmentation/index.js";
import type { Viewer } from "#src/viewer.js";
import {
  startCatmaidMockServer,
  type CatmaidMockServer,
} from "./harness/catmaid_mock_server.js";
import { test as base } from "./harness/fixtures.js";
import {
  SkeletonEditPage,
  readGraph,
  readQueue,
  readRenderedNodeIds,
  parentMap,
  type ViewerNode,
} from "./harness/skeleton_edit_page.js";

const IDS = [101n, 102n, 103n, 201n, 202n, 203n];
const INITIAL_PARENTS = [
  [101n, null],
  [102n, 101n],
  [103n, 102n],
  [201n, null],
  [202n, 201n],
  [203n, 202n],
];

const SPLIT_PARENTS = [
  [101n, null],
  [102n, null],
  [103n, 102n],
  [201n, null],
  [202n, 201n],
  [203n, 202n],
];
const REROOT_PARENTS = [
  [101n, 102n],
  [102n, 103n],
  [103n, null],
  [201n, null],
  [202n, 201n],
  [203n, 202n],
];

function savedParents(server: CatmaidMockServer) {
  return server
    .snapshot()
    .map(({ id, parentId }) => [
      BigInt(id),
      parentId === null ? null : BigInt(parentId),
    ]);
}

const test = base.extend<{ server: CatmaidMockServer }>({
  // Playwright requires destructured fixture arguments, even with no dependencies.
  // eslint-disable-next-line no-empty-pattern
  server: async ({}, use, testInfo) => {
    const server = await startCatmaidMockServer();
    try {
      await use(server);
      expect(server.unknownRequests).toEqual([]);
      expect(server.mutations.every((entry) => entry.status === 200)).toBe(
        true,
      );
      expect(server.maxInFlightMutations).toBe(1);
    } finally {
      try {
        await testInfo.attach("backend", {
          body: JSON.stringify(
            {
              mutations: server.mutations,
              unknown: server.unknownRequests,
              graph: server.snapshot(),
            },
            null,
            2,
          ),
          contentType: "application/json",
        });
      } finally {
        await server.close();
      }
    }
  },
});

function savedTopology(server: CatmaidMockServer) {
  return server.snapshot().map((node) => ({
    id: BigInt(node.id),
    parentId: node.parentId === null ? null : BigInt(node.parentId),
    skeletonId: BigInt(node.skeletonId),
    position: [node.x, node.y, node.z],
  }));
}

function topology(nodes: ViewerNode[]) {
  return nodes.map(({ id, parentId, skeletonId, position }) => ({
    id,
    parentId,
    skeletonId,
    position,
  }));
}

test("split previews the complete branch, then Undo and Redo restore topology", async ({
  page,
  server,
}, testInfo) => {
  const ui = new SkeletonEditPage(page);
  await ui.open(server.sourceUrl);
  const held = server.holdNextMutation("skeleton/split");
  await ui.split(102n);
  await held.received;
  await expect
    .poll(async () => parentMap(await readGraph(page, IDS, "Skeletons", true)))
    .toEqual([
      [101n, null],
      [102n, null],
      [103n, 102n],
      [201n, null],
      [202n, 201n],
      [203n, 202n],
    ]);
  const preview = await readGraph(page, IDS);
  expect(preview.find((n) => n.id === 101n)!.skeletonId).not.toBe(
    preview.find((n) => n.id === 102n)!.skeletonId,
  );
  expect(preview.find((n) => n.id === 102n)!.skeletonId).toBe(
    preview.find((n) => n.id === 103n)!.skeletonId,
  );
  await ui.showQueue();
  await expect(page.getByText("Saving", { exact: true })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("split-preview.png") });
  held.release();
  await ui.waitSaved();
  await expect
    .poll(async () => topology(await readGraph(page, IDS, "Skeletons", true)))
    .toEqual(savedTopology(server));
  expect(savedParents(server)).toEqual(SPLIT_PARENTS);
  const firstSplitId = server.snapshot().find((n) => n.id === 102)!.skeletonId;
  await ui.showSkeleton();
  await ui.undo();
  await ui.waitSaved();
  expect(savedParents(server)).toEqual(INITIAL_PARENTS);
  await expect
    .poll(async () => parentMap(await readGraph(page, IDS, "Skeletons", true)))
    .toEqual(INITIAL_PARENTS);
  await expect
    .poll(async () => topology(await readGraph(page, IDS, "Skeletons", true)))
    .toEqual(savedTopology(server));
  await ui.redo();
  await ui.waitSaved();
  expect(savedParents(server)).toEqual(SPLIT_PARENTS);
  expect(server.snapshot().find((n) => n.id === 102)!.skeletonId).not.toBe(
    firstSplitId,
  );
  await expect
    .poll(async () => topology(await readGraph(page, IDS, "Skeletons", true)))
    .toEqual(savedTopology(server));
  expect(server.mutations.map((r) => r.path)).toEqual([
    "skeleton/split",
    "skeleton/join",
    "skeleton/split",
  ]);
});

async function mergeIntoBrowseTarget(ui: SkeletonEditPage) {
  const { page } = ui;
  await ui.selectNode(103n);
  const center = await ui.panelCenter();
  const scale = await page.evaluate(
    () =>
      (window as unknown as { viewer: Viewer }).viewer.crossSectionScale.value,
  );
  await page.mouse.move(center.x, center.y);
  await ui.runEdit(async () => {
    await page.keyboard.down("m");
    try {
      await page.mouse.click(center.x, center.y);
      await page.mouse.click(center.x, center.y + 2000 / scale);
    } finally {
      await page.keyboard.up("m");
    }
  });
}

test("a cold merge appears in Queue immediately and can be undone before its target loads", async ({
  page,
  server,
}) => {
  let releaseReads!: () => void;
  const readBarrier = new Promise<void>((resolve) => {
    releaseReads = resolve;
  });
  let blocked = true;
  await page.route("**/20/compact-detail*", async (route) => {
    if (blocked) await readBarrier;
    await route.continue().catch(() => {});
  });
  const ui = new SkeletonEditPage(page);
  try {
    await ui.open(
      server.sourceUrl,
      [10n, 20n],
      false,
      [2000, 2000, 1000],
      [10n],
    );
    await mergeIntoBrowseTarget(ui);
    const pending = await readQueue(page);
    expect(pending.entries).toMatchObject([
      {
        intent: "execute",
        lifecycle: { authority: "queued", preview: "preparing" },
      },
    ]);
    expect(pending.canUndo).toBe(true);
    expect(server.mutations).toHaveLength(0);
    await ui.showQueue();
    await expect(page.getByText("Preparing", { exact: true })).toBeVisible();
    await ui.showSkeleton();
    await ui.undo();
    expect(server.mutations).toHaveLength(0);
    await expect.poll(async () => (await readQueue(page)).canRedo).toBe(true);
    await ui.redo();
    blocked = false;
    releaseReads();
    await ui.waitSaved();
    expect(server.mutations.map(({ path }) => path)).toEqual(["skeleton/join"]);
    await expect
      .poll(async () =>
        parentMap(await readGraph(page, IDS, "Skeletons", true)),
      )
      .toEqual([
        [101n, null],
        [102n, 101n],
        [103n, 102n],
        [201n, 202n],
        [202n, 203n],
        [203n, 103n],
      ]);
  } finally {
    blocked = false;
    releaseReads();
  }
});

async function readSegVisibilityState(page: Page) {
  return page.evaluate(() => {
    const viewer = (window as unknown as { viewer: Viewer }).viewer;
    const layer = viewer.layerManager.getLayerByName("Skeletons")!
      .layer as SegmentationUserLayer;
    const group = layer.displayState.segmentationGroupState.value;
    return {
      visible: [...group.visibleSegments].map(String).sort(),
      selected: [...group.selectedSegments].map(String).sort(),
    };
  });
}

async function holdRejectedMutation(
  page: Page,
  path: string,
  response: { error: string; meta?: { code: string } },
) {
  const { promise: received, resolve: markReceived } =
    Promise.withResolvers<void>();
  const { promise: released, resolve: release } = Promise.withResolvers<void>();
  await page.route(
    `**/${path}`,
    async (route) => {
      markReceived();
      await released;
      await route.fulfill({ status: 409, json: response });
    },
    { times: 1 },
  );
  return { received, release };
}

test("a rejected merge removes its preview from the Seg list", async ({
  page,
  server,
}) => {
  const ui = new SkeletonEditPage(page);
  await ui.open(server.sourceUrl);
  const initialSegments = await readSegVisibilityState(page);
  const initialGraph = topology(await readGraph(page, IDS, "Skeletons", true));

  const { received, release } = await holdRejectedMutation(
    page,
    "skeleton/join",
    {
      error: "This merge would remove a skeleton linked to a task.",
      meta: { code: "task_skeleton_merge_blocked" },
    },
  );

  try {
    await ui.merge(103n, 203n);
    await received;
    const [target] = await readGraph(page, [203n]);
    expect(initialSegments.visible).not.toContain(String(target.skeletonId));
    expect((await readSegVisibilityState(page)).visible).toContain(
      String(target.skeletonId),
    );
  } finally {
    release();
  }

  await expect.poll(async () => (await readQueue(page)).pending).toBe(false);
  expect(topology(await readGraph(page, IDS, "Skeletons", true))).toEqual(
    initialGraph,
  );
  const queue = await readQueue(page);
  expect(queue).toMatchObject({ canUndo: false, canRedo: false });
  expect(queue.recent[0]).toMatchObject({
    intent: "execute",
    status: "not-saved",
    authorityReason: "rejected",
  });
  expect(await readSegVisibilityState(page)).toEqual(initialSegments);

  await ui.merge(203n, 103n);
  await ui.waitSaved();
  expect(await readSegVisibilityState(page)).toEqual({
    visible: ["20"],
    selected: ["20"],
  });
});

test("a rejected Merge keeps a hidden browse target hidden", async ({
  page,
  server,
}) => {
  const ui = new SkeletonEditPage(page);
  await ui.open(server.sourceUrl, [10n, 20n], false, [2000, 2000, 1000], [10n]);
  await ui.toggleSegmentVisibility(20n);
  const before = await readSegVisibilityState(page);
  expect(before).toEqual({ visible: ["10"], selected: ["10", "20"] });
  const saved = savedTopology(server);
  const { received, release } = await holdRejectedMutation(
    page,
    "skeleton/join",
    { error: "CATMAID rejected the merge with a hidden target" },
  );

  try {
    await mergeIntoBrowseTarget(ui);
    await received;
    const [target] = await readGraph(page, [203n]);
    const previewId = String(target.skeletonId);
    expect(before.selected).not.toContain(previewId);
    expect((await readSegVisibilityState(page)).visible).toContain(previewId);
  } finally {
    release();
  }

  await expect.poll(async () => (await readQueue(page)).pending).toBe(false);
  const queue = await readQueue(page);
  expect(queue).toMatchObject({ canUndo: false, canRedo: false });
  expect(queue.recent[0]).toMatchObject({
    intent: "execute",
    status: "not-saved",
    authorityReason: "rejected",
  });
  expect(topology(await readGraph(page, IDS, "Skeletons", true))).toEqual(
    saved,
  );
  expect(await readSegVisibilityState(page)).toEqual(before);

  await ui.toggleSegmentVisibility(20n);
  await ui.inspect(20n);
  await ui.merge(103n, 203n);
  await ui.waitSaved();
});

test("a rejected Merge clears its previews after queued Undo and Redo", async ({
  page,
  server,
}) => {
  const ui = new SkeletonEditPage(page);
  await ui.open(server.sourceUrl);
  const before = await readSegVisibilityState(page);
  const beforeGraph = topology(await readGraph(page, IDS, "Skeletons", true));
  const { received, release } = await holdRejectedMutation(
    page,
    "skeleton/join",
    { error: "CATMAID rejected the original merge" },
  );
  const waitForPreview = (intent: "undo" | "redo") =>
    expect
      .poll(
        async () =>
          (await readQueue(page)).entries.find(
            (entry) => entry.intent === intent,
          )?.lifecycle.preview,
      )
      .toBe("exact");

  try {
    await ui.merge(103n, 203n);
    await received;
    await ui.undo();
    await waitForPreview("undo");
    await ui.redo();
    await waitForPreview("redo");
    const [target] = await readGraph(page, [203n]);
    const redoPreviewId = String(target.skeletonId);
    expect(before.visible).not.toContain(redoPreviewId);
    expect((await readSegVisibilityState(page)).visible).toContain(
      redoPreviewId,
    );
  } finally {
    release();
  }

  await expect.poll(async () => (await readQueue(page)).pending).toBe(false);
  const after = await readSegVisibilityState(page);
  const queue = await readQueue(page);
  expect(queue).toMatchObject({ canUndo: false, canRedo: false });
  expect(queue.recent).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        intent: "execute",
        status: "not-saved",
        authorityReason: "rejected",
      }),
      expect.objectContaining({ intent: "undo", status: "not-saved" }),
      expect.objectContaining({ intent: "redo", status: "not-saved" }),
    ]),
  );
  expect(topology(await readGraph(page, IDS, "Skeletons", true))).toEqual(
    beforeGraph,
  );

  await ui.merge(203n, 103n);
  await ui.waitSaved();
  expect(after).toEqual(before);
});

for (const [action, hiddenEntry] of [
  ["Undo", undefined],
  ["Undo", "merged survivor"],
  ["Redo", undefined],
] as const) {
  const name =
    hiddenEntry === undefined
      ? `a rejected Merge ${action} restores the saved Seg entries`
      : `a rejected Merge ${action} keeps a ${hiddenEntry} hidden`;
  test(name, async ({ page, server }) => {
    const ui = new SkeletonEditPage(page);
    await ui.open(server.sourceUrl);
    await ui.merge(103n, 203n);
    await ui.waitSaved();
    const merged = savedTopology(server);

    if (action === "Redo") {
      await ui.undo();
      await ui.waitSaved();
    }
    const hiddenId =
      hiddenEntry === undefined
        ? undefined
        : String((await readGraph(page, [203n]))[0].skeletonId);
    if (hiddenId !== undefined) {
      await ui.toggleSegmentVisibility(BigInt(hiddenId));
    }
    const before = await readSegVisibilityState(page);
    if (hiddenId !== undefined) {
      expect(before.visible).not.toContain(hiddenId);
      expect(before.selected).toContain(hiddenId);
    }
    const saved = savedTopology(server);
    const savedSegmentIds = new Set(
      saved.map(({ skeletonId }) => String(skeletonId)),
    );
    const { canUndo, canRedo } = await readQueue(page);
    const path = action === "Undo" ? "skeleton/split" : "skeleton/join";
    const attempt = () => (action === "Undo" ? ui.undo() : ui.redo());

    const { received, release } = await holdRejectedMutation(page, path, {
      error: `CATMAID rejected Merge ${action}`,
    });
    try {
      await attempt();
      await received;
      const preview = await readSegVisibilityState(page);
      if (action === "Undo") {
        const [splitOff] = await readGraph(page, [203n]);
        expect(savedSegmentIds).not.toContain(String(splitOff.skeletonId));
        expect(preview.visible).not.toContain(String(splitOff.skeletonId));
        expect(preview.selected).not.toContain(String(splitOff.skeletonId));
        await expect
          .poll(() => ui.hoverSkeleton(splitOff))
          .toBe(splitOff.skeletonId);
      } else {
        const provisional = preview.visible.filter(
          (id) => !savedSegmentIds.has(id),
        );
        expect(provisional).toHaveLength(1);
        expect(preview.selected).toContain(provisional[0]);
      }
    } finally {
      release();
    }

    await expect.poll(async () => (await readQueue(page)).pending).toBe(false);
    expect(await readSegVisibilityState(page)).toEqual(before);
    expect(topology(await readGraph(page, IDS, "Skeletons", true))).toEqual(
      saved,
    );
    expect(savedTopology(server)).toEqual(saved);
    const queue = await readQueue(page);
    expect(queue).toMatchObject({ canUndo, canRedo });
    expect(queue.recent[0]).toMatchObject({
      intent: action === "Undo" ? "undo" : "redo",
      status: "not-saved",
      authorityReason: "rejected",
    });

    await attempt();
    await ui.waitSaved();
    expect(savedParents(server)).toEqual(
      action === "Undo"
        ? INITIAL_PARENTS
        : merged.map(({ id, parentId }) => [id, parentId]),
    );
    const splitOffId = String((await readGraph(page, [203n]))[0].skeletonId);
    const shownIds = [
      ...new Set(server.snapshot().map(({ skeletonId }) => String(skeletonId))),
    ]
      .filter((id) => action === "Redo" || id !== splitOffId)
      .sort();
    expect(await readSegVisibilityState(page)).toEqual({
      visible: shownIds,
      selected: shownIds,
    });
  });
}

test("merge through a non-root node restores the original root after repeated Undo and reload", async ({
  page,
  server,
}, testInfo) => {
  const ui = new SkeletonEditPage(page);
  await ui.open(server.sourceUrl);
  const heldMerge = server.holdNextMutation("skeleton/join");
  await ui.merge(103n, 203n);
  await heldMerge.received;
  const mergedParents = [
    [101n, null],
    [102n, 101n],
    [103n, 102n],
    [201n, 202n],
    [202n, 203n],
    [203n, 103n],
  ];
  await expect
    .poll(async () => parentMap(await readGraph(page, IDS, "Skeletons", true)))
    .toEqual(mergedParents);
  expect(
    new Set((await readGraph(page, IDS)).map((n) => n.skeletonId)).size,
  ).toBe(1);
  await ui.showQueue();
  await expect(page.getByText("Saving", { exact: true })).toBeVisible();
  heldMerge.release();
  await ui.waitSaved();
  expect(savedParents(server)).toEqual(mergedParents);
  await ui.showSkeleton();

  // The inverse has two real requests. Saved must wait for reroot as well as split.
  const heldSplit = server.holdNextMutation("skeleton/split");
  const heldReroot = server.holdNextMutation("skeleton/reroot");
  await ui.undo();
  await heldSplit.received;
  await expect
    .poll(async () => parentMap(await readGraph(page, IDS, "Skeletons", true)))
    .toEqual(INITIAL_PARENTS);
  expect(server.snapshot().find((n) => n.id === 203)!.parentId).toBeNull();
  expect(server.snapshot().find((n) => n.id === 201)!.parentId).toBe(202);
  heldSplit.release();
  await heldReroot.received;
  expect((await readQueue(page)).pending).toBe(true);
  expect(
    (await readQueue(page)).recent.filter((entry) => entry.intent === "undo"),
  ).toEqual([]);
  await ui.showQueue();
  await expect(page.getByText("Saving", { exact: true })).toBeVisible();
  await page.screenshot({
    path: testInfo.outputPath("merge-undo-reroot-pending.png"),
  });
  heldReroot.release();
  await ui.waitSaved();
  await expect
    .poll(async () => topology(await readGraph(page, IDS, "Skeletons", true)))
    .toEqual(savedTopology(server));
  expect(savedParents(server)).toEqual(INITIAL_PARENTS);
  const restoredId = server.snapshot().find((n) => n.id === 201)!.skeletonId;
  await ui.showSkeleton();
  await ui.redo();
  await ui.waitSaved();
  expect(savedParents(server)).toEqual(mergedParents);
  await expect
    .poll(async () => parentMap(await readGraph(page, IDS, "Skeletons", true)))
    .toEqual(mergedParents);
  await ui.undo();
  await ui.waitSaved();
  expect(savedParents(server)).toEqual(INITIAL_PARENTS);
  await expect
    .poll(async () => parentMap(await readGraph(page, IDS, "Skeletons", true)))
    .toEqual(INITIAL_PARENTS);
  expect(server.snapshot().find((n) => n.id === 201)!.skeletonId).not.toBe(
    restoredId,
  );
  expect(server.mutations.map((r) => r.path)).toEqual([
    "skeleton/join",
    "skeleton/split",
    "skeleton/reroot",
    "skeleton/join",
    "skeleton/split",
    "skeleton/reroot",
  ]);
  expect(savedParents(server)).toEqual(INITIAL_PARENTS);
  expect(
    server.mutations
      .filter((entry) => entry.path === "skeleton/reroot")
      .map((entry) => entry.body.treenode_id),
  ).toEqual(["201", "201"]);
  const persisted = savedTopology(server);
  // Undo of a merge leaves the split-off skeleton hidden.
  const splitOffId = BigInt(
    server.snapshot().find((n) => n.id === 201)!.skeletonId,
  );
  await ui.reload(
    [...new Set(server.snapshot().map((n) => BigInt(n.skeletonId)))].filter(
      (id) => id !== splitOffId,
    ),
  );
  await ui.toggleSegmentVisibility(splitOffId);
  await ui.inspect(splitOffId);
  await expect
    .poll(async () => topology(await readGraph(page, IDS, "Skeletons", true)))
    .toEqual(persisted);
  expect(parentMap(await readGraph(page, IDS, "Skeletons", true))).toEqual(
    INITIAL_PARENTS,
  );
  await page.screenshot({
    path: testInfo.outputPath("original-root-restored-after-reload.png"),
  });
});

test("Undo during a saving Split shows the restored skeleton at once and saves the inverse after the Split", async ({
  page,
  server,
}) => {
  const ui = new SkeletonEditPage(page);
  await ui.open(server.sourceUrl);
  const held = server.holdNextMutation("skeleton/split");
  await ui.split(102n);
  await held.received;
  await ui.undo();
  expect(parentMap(await readGraph(page, IDS, "Skeletons", true))).toEqual(
    INITIAL_PARENTS,
  );
  expect(server.mutations.map((r) => r.path)).toEqual(["skeleton/split"]);
  await ui.showQueue();
  await expect(page.getByText("Saving", { exact: true })).toBeVisible();
  await expect(page.getByText("Queued", { exact: true })).toBeVisible();
  held.release();
  await ui.waitSaved();
  expect(savedParents(server)).toEqual(INITIAL_PARENTS);
  expect(server.mutations.map((r) => r.path)).toEqual([
    "skeleton/split",
    "skeleton/join",
  ]);
  await expect
    .poll(async () => topology(await readGraph(page, IDS, "Skeletons", true)))
    .toEqual(savedTopology(server));
});

async function reverseNextMerge(page: Page) {
  // Model CATMAID's direction adjustment by reversing the actual backend
  // request, then reporting the swap. Changing only the reply would leave
  // the mock's saved topology inconsistent with the simulated result.
  await page.route(
    "**/skeleton/join",
    async (route) => {
      const body = new URLSearchParams(route.request().postData()!);
      const from = body.get("from_id")!;
      body.set("from_id", body.get("to_id")!);
      body.set("to_id", from);
      const response = await route.fetch({ postData: body.toString() });
      await route.fulfill({
        response,
        json: { ...(await response.json()), stable_annotation_swap: true },
      });
    },
    { times: 1 },
  );
}

test("Undo and Redo during root creation preserve the preview and save in order", async ({
  page,
  server,
}, testInfo) => {
  const ui = new SkeletonEditPage(page);
  await ui.open(server.sourceUrl);
  const held = server.holdNextMutation("treenode/create");
  const center = await ui.panelCenter();
  await page.mouse.move(center.x, center.y);
  await ui.runEdit(async () => {
    await page.keyboard.down("n");
    try {
      await page.mouse.click(center.x + 50, center.y + 30);
    } finally {
      await page.keyboard.up("n");
    }
  });
  await held.received;
  await ui.undo();
  await ui.redo();
  expect(server.mutations).toHaveLength(1);
  const previewNodeId = await page.evaluate(() => {
    const viewer = (window as unknown as { viewer: Viewer }).viewer;
    const layer = viewer.layerManager.getLayerByName("Skeletons")!
      .layer as SegmentationUserLayer;
    return layer.skeletonNodeSelection.selected.value!.nodeId;
  });
  const preview = await readGraph(page, [previewNodeId]);
  expect(preview).toHaveLength(1);

  const undoHeld = server.holdNextMutation("treenode/delete");
  held.release();
  await undoHeld.received;
  expect(await readGraph(page, [previewNodeId])).toEqual(preview);
  await expect
    .poll(() => readRenderedNodeIds(page))
    .toEqual(expect.arrayContaining([previewNodeId]));
  await page.mouse.click(center.x, center.y);
  await expect(
    page.locator(".neuroglancer-skeleton-node-segment-chip", {
      hasText: /^Preview$/,
    }),
  ).toBeVisible();
  await page.screenshot({
    path: testInfo.outputPath("redo-preview-while-undo-saves.png"),
  });
  undoHeld.release();
  await ui.waitSaved();
  expect(
    server.mutations.map(({ path }) => path.split("/").slice(-2).join("/")),
  ).toEqual(["treenode/create", "treenode/delete", "treenode/create"]);
  const ids = [...IDS, 1002n];
  await expect
    .poll(async () => topology(await readGraph(page, ids, "Skeletons", true)))
    .toEqual(savedTopology(server));
  expect(await readGraph(page, [previewNodeId, 1001n])).toEqual([]);
  expect((await readQueue(page)).recent.map(({ status }) => status)).toEqual([
    "saved",
    "saved",
    "saved",
  ]);

  await ui.undo();
  await ui.waitSaved();
  expect(server.snapshot().map(({ id }) => BigInt(id))).toEqual(IDS);
  await ui.redo();
  await ui.waitSaved();
  await ui.reload([
    ...new Set(server.snapshot().map(({ skeletonId }) => BigInt(skeletonId))),
  ]);
  expect(
    topology(await readGraph(page, [...IDS, 1003n], "Skeletons", true)),
  ).toEqual(savedTopology(server));
});

for (const kind of ["new root", "split"] as const) {
  test(`a pending Merge stays visible when its ${kind} input saves`, async ({
    page,
    server,
  }, testInfo) => {
    const ui = new SkeletonEditPage(page);
    await ui.open(server.sourceUrl);
    const inputHeld = server.holdNextMutation(
      kind === "new root" ? "treenode/create" : "skeleton/split",
    );
    if (kind === "new root") {
      const center = await ui.panelCenter();
      await page.mouse.move(center.x, center.y);
      await ui.runEdit(async () => {
        await page.keyboard.down("n");
        try {
          await page.mouse.click(center.x + 50, center.y + 30);
        } finally {
          await page.keyboard.up("n");
        }
      });
    } else {
      // The merge must start on a visible skeleton.
      await page.evaluate(() => {
        const viewer = (window as unknown as { viewer: Viewer }).viewer;
        const layer = viewer.layerManager.getLayerByName("Skeletons")!
          .layer as SegmentationUserLayer;
        layer.displayState.hiddenObjectAlpha.value = 0;
      });
      await ui.split(102n);
    }
    await inputHeld.received;
    const inputNodeId =
      kind === "split"
        ? 102n
        : await page.evaluate(() => {
            const viewer = (window as unknown as { viewer: Viewer }).viewer;
            const layer = viewer.layerManager.getLayerByName("Skeletons")!
              .layer as SegmentationUserLayer;
            return layer.skeletonNodeSelection.selected.value!.nodeId;
          });
    const [source] = await readGraph(page, [inputNodeId]);
    if (kind === "split") {
      const splitOffId = String(source.skeletonId);
      expect(await readSegVisibilityState(page)).toMatchObject({
        visible: expect.arrayContaining([splitOffId]),
        selected: expect.arrayContaining([splitOffId]),
      });
    }
    const [target] = await readGraph(page, [203n]);
    const center = await ui.panelCenter();
    const camera = await page.evaluate(() => {
      const viewer = (window as unknown as { viewer: Viewer }).viewer;
      return {
        position: [...viewer.position.value],
        scale: viewer.crossSectionScale.value,
      };
    });
    // Click the provisional root directly: its node-list label is "Preview".
    await ui.runEdit(async () => {
      await page.mouse.move(center.x, center.y);
      await page.keyboard.down("m");
      try {
        for (const node of [source, target]) {
          await page.mouse.click(
            center.x + (node.position[0] - camera.position[0]) / camera.scale,
            center.y + (node.position[1] - camera.position[1]) / camera.scale,
          );
        }
      } finally {
        await page.keyboard.up("m");
      }
    });
    const [mergedTarget] = await readGraph(page, [203n]);
    const previewId = mergedTarget.skeletonId;
    expect(previewId).not.toBe(source.skeletonId);
    const previewChip = page.locator(
      ".neuroglancer-skeleton-node-segment-chip",
      { hasText: /^Preview$/ },
    );
    await expect(previewChip).toBeVisible();

    const mergeHeld = server.holdNextMutation("skeleton/join");
    inputHeld.release();
    await mergeHeld.received;
    const savedNodeId = kind === "new root" ? 1001n : 102n;
    const mergedNodeIds =
      kind === "new root"
        ? [201n, 202n, 203n, savedNodeId]
        : [102n, 103n, 201n, 202n, 203n];
    await expect
      .poll(async () => (await readGraph(page, [savedNodeId]))[0]?.skeletonId)
      .toBe(previewId);
    const merged = await readGraph(page, [savedNodeId], "Skeletons", true);
    expect(merged.map(({ id }) => id)).toEqual(mergedNodeIds);
    expect(merged.every(({ skeletonId }) => skeletonId === previewId)).toBe(
      true,
    );
    expect(merged.find(({ id }) => id === 203n)?.parentId).toBe(savedNodeId);
    await expect
      .poll(() => readRenderedNodeIds(page))
      .toEqual(expect.arrayContaining(mergedNodeIds));
    await expect(previewChip).toBeVisible();
    const selected = await page.evaluate(() => {
      const viewer = (window as unknown as { viewer: Viewer }).viewer;
      const layer = viewer.layerManager.getLayerByName("Skeletons")!
        .layer as SegmentationUserLayer;
      return {
        segmentId: layer.skeletonNodeSelection.selected.value?.segmentId,
        visible: [
          ...layer.displayState.segmentationGroupState.value.visibleSegments,
        ],
      };
    });
    expect(selected.segmentId).toBe(previewId);
    expect(selected.visible).toContain(previewId);
    await page.screenshot({ path: testInfo.outputPath("pending-merge.png") });

    mergeHeld.release();
    await ui.waitSaved();
    const ids = kind === "new root" ? [...IDS, savedNodeId] : IDS;
    await expect
      .poll(async () => topology(await readGraph(page, ids, "Skeletons", true)))
      .toEqual(savedTopology(server));
    await expect(previewChip).toHaveCount(0);
    await ui.reload([
      ...new Set(server.snapshot().map(({ skeletonId }) => BigInt(skeletonId))),
    ]);
    expect(topology(await readGraph(page, ids, "Skeletons", true))).toEqual(
      savedTopology(server),
    );
  });
}

for (const secondDirectionAdjusted of [false, true]) {
  test(`when CATMAID swaps the direction of a Merge, a second Merge still undoes and redoes correctly after reload, including a second Merge that CATMAID ${secondDirectionAdjusted ? "also swaps" : "keeps"}`, async ({
    page,
    server,
  }) => {
    const initial = server.snapshot();
    initial.find(({ id }) => id === 101)!.confidence = 3;
    initial.find(({ id }) => id === 201)!.confidence = 2;
    initial.push({
      ...initial[0],
      id: 301,
      skeletonId: 40,
      x: 4000,
      y: 2000,
      parentId: null,
    });
    server.reset(initial);
    const ids = [...IDS, 301n];
    const ui = new SkeletonEditPage(page);
    await ui.open(server.sourceUrl, [10n, 20n, 40n]);
    await reverseNextMerge(page);
    const held = server.holdNextMutation("skeleton/join");
    await ui.merge(103n, 203n);
    await held.received;
    if (secondDirectionAdjusted) {
      await reverseNextMerge(page);
      await ui.merge(103n, 301n);
    } else {
      await ui.merge(301n, 103n);
    }
    expect(server.mutations).toHaveLength(1);
    held.release();
    await ui.waitSaved();

    const assertRestored = async () => {
      expect(savedParents(server)).toEqual([
        [101n, 102n],
        [102n, 103n],
        [103n, 203n],
        [201n, null],
        [202n, 201n],
        [203n, 202n],
        [301n, null],
      ]);
      expect(server.snapshot().find(({ id }) => id === 201)?.confidence).toBe(
        2,
      );
      await expect
        .poll(async () =>
          topology(await readGraph(page, ids, "Skeletons", true)),
        )
        .toEqual(savedTopology(server));
      expect((await readGraph(page, [201n]))[0]?.confidence).toBe(25);
    };
    const restoredSegmentIds = [];
    for (let cycle = 0; cycle < 2; ++cycle) {
      await ui.undo();
      await ui.waitSaved();
      await assertRestored();
      restoredSegmentIds.push(
        server.snapshot().find(({ id }) => id === 201)!.skeletonId,
      );
      if (cycle === 0) {
        await ui.redo();
        await ui.waitSaved();
      }
    }
    expect(restoredSegmentIds[1]).not.toBe(restoredSegmentIds[0]);
    expect(
      server.mutations
        .filter(({ path }) => path === "skeleton/reroot")
        .map(({ body }) => body.treenode_id),
    ).toEqual(["201", "201"]);
    expect(
      (await readQueue(page)).recent.every(({ status }) => status === "saved"),
    ).toBe(true);
    // Undo of a merge leaves the split-off skeleton hidden.
    const splitOffId = BigInt(restoredSegmentIds[1]);
    await ui.reload(
      [
        ...new Set(
          server.snapshot().map(({ skeletonId }) => BigInt(skeletonId)),
        ),
      ].filter((id) => id !== splitOffId),
    );
    await ui.toggleSegmentVisibility(splitOffId);
    await ui.inspect(splitOffId);
    await assertRestored();
  });
}

for (const action of ["Undo Merge", "Reroot then Undo"] as const) {
  test(`when CATMAID swaps the direction of a Merge, a queued ${action} still matches the saved skeleton`, async ({
    page,
    server,
  }) => {
    const ui = new SkeletonEditPage(page);
    await ui.open(server.sourceUrl);
    await reverseNextMerge(page);
    const held = server.holdNextMutation("skeleton/join");
    await ui.merge(103n, 203n);
    await held.received;
    if (action === "Undo Merge") {
      await ui.undo();
    } else {
      await ui.reroot(102n);
    }
    held.release();
    await ui.waitSaved();
    if (action === "Reroot then Undo") {
      await ui.undo();
      await ui.waitSaved();
      expect(
        server.mutations
          .filter(({ path }) => path === "skeleton/reroot")
          .map(({ body }) => body.treenode_id),
      ).toEqual(["102", "201"]);
    }
    const expectedParents =
      action === "Undo Merge"
        ? INITIAL_PARENTS
        : [
            [101n, 102n],
            [102n, 103n],
            [103n, 203n],
            [201n, null],
            [202n, 201n],
            [203n, 202n],
          ];
    expect(savedParents(server)).toEqual(expectedParents);
    await expect
      .poll(async () => topology(await readGraph(page, IDS, "Skeletons", true)))
      .toEqual(savedTopology(server));
    expect(
      (await readQueue(page)).recent.every(({ status }) => status === "saved"),
    ).toBe(true);
  });
}

for (const action of ["Delete", "Split", "Confidence"] as const) {
  test(`when CATMAID swaps the direction of a Merge, Undo of a dependent ${action} still restores the right skeleton`, async ({
    page,
    server,
  }) => {
    const initial = server.snapshot();
    initial.find(({ id }) => id === 202)!.confidence = 2;
    initial.find(({ id }) => id === 203)!.confidence = 4;
    server.reset(initial);
    const ui = new SkeletonEditPage(page);
    await ui.open(server.sourceUrl);
    await reverseNextMerge(page);
    const held = server.holdNextMutation("skeleton/join");
    await ui.merge(103n, 203n);
    await held.received;
    expect((await readGraph(page, [202n]))[0]).toMatchObject({
      parentId: 203n,
      confidence: 75,
    });
    if (action === "Split") {
      await ui.split(202n);
    } else {
      await ui.selectNode(202n);
      await ui.runEdit(async () => {
        if (action === "Delete") {
          await page
            .locator(
              '.neuroglancer-selection-details-skeleton-action[title="Delete node"]',
            )
            .click();
        } else {
          await page
            .locator(
              "select.neuroglancer-selection-details-skeleton-properties-input",
            )
            .selectOption("50");
        }
      });
    }
    expect(server.mutations).toHaveLength(1);
    held.release();
    await ui.waitSaved();

    const assertRestored = async () => {
      const saved = server.snapshot();
      const restored = saved.find(({ x, y }) => x === 2000 && y === 3000)!;
      expect(restored).toMatchObject({
        parentId: 201,
        confidence: 2,
        radius: 40,
      });
      expect(savedParents(server)).toEqual([
        [101n, 102n],
        [102n, 103n],
        [103n, 203n],
        [201n, null],
        ...(action === "Delete" ? [] : [[202n, 201n]]),
        [203n, BigInt(restored.id)],
        ...(action === "Delete" ? [[BigInt(restored.id), 201n]] : []),
      ]);
      const ids = saved.map(({ id }) => BigInt(id));
      await expect
        .poll(async () =>
          topology(await readGraph(page, ids, "Skeletons", true)),
        )
        .toEqual(savedTopology(server));
      expect((await readGraph(page, [BigInt(restored.id)]))[0]).toMatchObject({
        confidence: 25,
        radius: 40,
      });
      if (action === "Delete") expect(restored.id).not.toBe(202);
      return restored.id;
    };
    for (let cycle = 0; cycle < 2; ++cycle) {
      await ui.undo();
      await ui.waitSaved();
      const restoredId = await assertRestored();
      if (cycle === 0) {
        await ui.redo();
        await ui.waitSaved();
        if (action === "Delete") {
          expect(
            server.mutations
              .filter(({ path }) => path === "treenode/delete")
              .map(({ body }) => body.treenode_id),
          ).toEqual(["202", String(restoredId)]);
        }
      }
    }
    expect(
      (await readQueue(page)).recent.every(({ status }) => status === "saved"),
    ).toBe(true);
    const segmentIds = [
      ...new Set(server.snapshot().map(({ skeletonId }) => BigInt(skeletonId))),
    ];
    await ui.reload(segmentIds);
    await assertRestored();
  });
}

test("reroot reverses the full path and preserves values through Undo and Redo", async ({
  page,
  server,
}) => {
  const ui = new SkeletonEditPage(page);
  await ui.open(server.sourceUrl);
  const initial = await readGraph(page, IDS, "Skeletons", true);
  const initialSaved = server.snapshot();
  await ui.reroot(103n);
  await ui.waitSaved();
  expect(savedParents(server)).toEqual(REROOT_PARENTS);
  await expect
    .poll(async () => parentMap(await readGraph(page, IDS, "Skeletons", true)))
    .toEqual([
      [101n, 102n],
      [102n, 103n],
      [103n, null],
      [201n, null],
      [202n, 201n],
      [203n, 202n],
    ]);
  await ui.undo();
  await ui.waitSaved();
  expect(savedParents(server)).toEqual(INITIAL_PARENTS);
  await expect
    .poll(() => readGraph(page, IDS, "Skeletons", true))
    .toEqual(initial);
  expect(server.snapshot()).toEqual(initialSaved);
  await ui.redo();
  await ui.waitSaved();
  expect(savedParents(server)).toEqual(REROOT_PARENTS);
  await expect
    .poll(async () => topology(await readGraph(page, IDS, "Skeletons", true)))
    .toEqual(savedTopology(server));
  expect(server.mutations.map((r) => r.body.treenode_id)).toEqual([
    "103",
    "101",
    "103",
  ]);
});
