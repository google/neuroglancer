import type { Mock } from "vitest";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { VolumeChunk } from "#src/sliceview/volume/backend.js";
import { VolumeChunkSource } from "#src/sliceview/volume/backend.js";
import { DATA_TYPE_ARRAY_CONSTRUCTOR, DataType } from "#src/util/data_type.js";
import { mat4 } from "#src/util/geom.js";
import { VoxelEditingController } from "#src/voxel_editing/backend.js";
import {
  makeLodChunkKey,
  EMPTY_VOXEL_VALUE,
  VOXEL_EDITING_FAILURE_RPC_ID,
  VOXEL_EDITING_HISTORY_UPDATE_RPC_ID,
  VoxelOperationType,
  BrushShape,
} from "#src/voxel_editing/base.js";
import type { RPC } from "#src/worker_rpc.js";

// applyChunkEdits is a module function: give each source its own spy, which
// calls through to the real function unless a test stubs it, so tests can
// stub and inspect the edits source by source.
const applyChunkEditsMock = vi.hoisted(() => {
  const spies = new WeakMap<object, Mock>();
  const state = {
    actual: undefined as ((...args: any[]) => any) | undefined,
    spyFor(source: object): Mock {
      let spy = spies.get(source);
      if (spy === undefined) {
        spy = vi.fn((...args: any[]) => state.actual!(source, ...args));
        spies.set(source, spy);
      }
      return spy;
    },
  };
  return state;
});

vi.mock("#src/voxel_editing/chunk_edits.js", async (importOriginal) => {
  const actual: any = await importOriginal();
  applyChunkEditsMock.actual = actual.applyChunkEdits;
  return {
    ...actual,
    applyChunkEdits: (source: object, ...args: any[]) =>
      applyChunkEditsMock.spyFor(source)(...args),
  };
});

const editsOf = (source: object) => applyChunkEditsMock.spyFor(source);

const mockQueueManager = {
  sources: new Set(),
  adjustCapacitiesForChunk: vi.fn(),
  updateChunkState: vi.fn(),
  scheduleUpdate: vi.fn(),
  moveChunkToFrontend: vi.fn(),
  markRecentlyUsed: vi.fn(),
  invalidateCachedChunks: vi.fn(),
  gl: {},
};

const mockChunkManager = {
  queueManager: mockQueueManager,
  chunkQueueManager: mockQueueManager,
  rpc: null,
  memoize: { get: (_k: string, fn: Function) => fn() },
};

const mockRpc = {
  get: vi.fn(),
  invoke: vi.fn(),
  newId: () => 0,
  register: vi.fn(),
  set: vi.fn(),
  delete: vi.fn(),
} as unknown as RPC;

const MOCK_SPEC = {
  rank: 3,
  chunkDataSize: new Uint32Array([2, 2, 2]),
  dataType: 0,
  lowerVoxelBound: new Float32Array([0, 0, 0]),
  upperVoxelBound: new Float32Array([100, 100, 100]),
  baseVoxelOffset: new Float32Array([0, 0, 0]),
  fillValue: 0,
};

class MockBackendSource extends VolumeChunkSource {
  public serverStorage = new Map<string, ArrayBuffer>();

  async download(chunk: VolumeChunk) {
    const key = chunk.chunkGridPosition.join(",");
    if (this.serverStorage.has(key)) {
      const buffer = this.serverStorage.get(key)!;
      const Ctor = DATA_TYPE_ARRAY_CONSTRUCTOR[this.spec.dataType];
      chunk.data = new Ctor(buffer.slice(0));
    }
  }

  async writeChunk(
    chunkGridPosition: Float32Array,
    _chunkDataSize: Uint32Array,
    data: ArrayBufferView,
  ) {
    const key = chunkGridPosition.join(",");
    this.serverStorage.set(
      key,
      data.buffer.slice(
        data.byteOffset,
        data.byteOffset + data.byteLength,
      ) as ArrayBuffer,
    );
  }
}

const createMockSource = (specOverride: any = {}) => {
  const source = new MockBackendSource(mockRpc, {
    spec: { ...MOCK_SPEC, ...specOverride },
    chunkManager: 0,
  });
  vi.spyOn(source, "getChunk");
  vi.spyOn(source, "download");
  vi.spyOn(source, "writeChunk");
  return source;
};

const resConfig = (
  lod: number,
  scale: [number, number, number],
  chunkSize: [number, number, number],
  translation: [number, number, number] = [0, 0, 0],
) => {
  const transform = new Float32Array(16);
  mat4.identity(transform as unknown as mat4);
  mat4.translate(
    transform as unknown as mat4,
    transform as unknown as mat4,
    translation as any,
  );
  mat4.scale(
    transform as unknown as mat4,
    transform as unknown as mat4,
    scale as any,
  );
  return {
    lodIndex: lod,
    transform: Array.from(transform),
    chunkSize,
    sourceRpc: 100 + lod,
  };
};

type Grid3D = (number | bigint)[][][]; // Z -> Y -> X

function flattenGrid(grid: Grid3D, Ctor: any = Uint32Array) {
  const d = grid.length;
  const h = grid[0].length;
  const w = grid[0][0].length;
  const data = new Ctor(w * h * d);

  for (let z = 0; z < d; z++) {
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        data[x + y * w + z * w * h] = grid[z][y][x];
      }
    }
  }
  return { data, size: [w, h, d] as [number, number, number] };
}

describe("VoxelEditingController: _calculateParentUpdate", () => {
  let controller: VoxelEditingController;
  let runDownsample: Function;

  beforeEach(() => {
    vi.resetAllMocks();
    (mockRpc.get as any).mockImplementation((id: number) => {
      if (id === 0) return mockChunkManager;
      const source = createMockSource();
      source.rpcId = id;
      return source;
    });
  });

  const runScenario = (
    scale: [number, number, number],
    parentChunkSize: [number, number, number],
    inputGrid: Grid3D,
    expectedUpdates: {
      x: number;
      y: number;
      z: number;
      val: number | bigint;
    }[],
    childChunkOffset: { x: number; y: number; z: number } = {
      x: 0,
      y: 0,
      z: 0,
    },
    dataCtor: any = Uint32Array,
    translation: [number, number, number] = [0, 0, 0],
  ) => {
    const { data: childData, size: childSize } = flattenGrid(
      inputGrid,
      dataCtor,
    );

    const childRes = resConfig(0, [1, 1, 1], childSize);
    const parentRes = resConfig(1, scale, parentChunkSize, translation);
    controller = new VoxelEditingController(mockRpc, {
      resolutions: [childRes, parentRes],
    });
    runDownsample = (controller as any)._calculateParentUpdate.bind(controller);

    const result = runDownsample(
      childData,
      (controller as any).resolutions.get(0),
      (controller as any).resolutions.get(1),
      childChunkOffset,
      childSize,
    );

    const [pw, ph, pd] = parentChunkSize;
    const actualUpdatesMap = new Map<string, bigint>();

    for (let i = 0; i < result.indices.length; i++) {
      const idx = result.indices[i];
      const val = result.values[i];
      const maxIdx = pw * ph * pd;
      expect(idx).toBeLessThan(maxIdx);
      expect(idx).toBeGreaterThanOrEqual(0);

      const pz = Math.floor(idx / (pw * ph));
      const rem = idx % (pw * ph);
      const py = Math.floor(rem / pw);
      const px = rem % pw;
      actualUpdatesMap.set(`${px},${py},${pz}`, BigInt(val));
    }

    for (const { x, y, z, val } of expectedUpdates) {
      const key = `${x},${y},${z}`;
      const actual = actualUpdatesMap.get(key);
      expect(actual, `Missing update at Parent(${x},${y},${z})`).toBeDefined();
      expect(actual, `Incorrect value at Parent(${x},${y},${z})`).toBe(
        BigInt(val),
      );
      actualUpdatesMap.delete(key);
    }

    if (actualUpdatesMap.size > 0) {
      const extras = Array.from(actualUpdatesMap.entries())
        .map(([k, v]) => `(${k}): ${v}`)
        .join(", ");
      throw new Error(`Unexpected updates at: ${extras}`);
    }
  };

  it("Standard 2x2x2 Downsampling", () => {
    runScenario(
      [2, 2, 2],
      [2, 2, 2],
      [
        [
          [1, 1, 2, 2],
          [1, 1, 2, 3],
          [4, 4, 0, 0],
          [4, 4, 0, 0],
        ],
        [
          [1, 1, 2, 2],
          [1, 1, 3, 3],
          [4, 4, 0, 0],
          [4, 4, 0, 0],
        ],
        [
          [0, 0, 0, 0],
          [0, 0, 0, 0],
          [0, 0, 0, 0],
          [0, 0, 0, 0],
        ],
        [
          [0, 0, 0, 0],
          [0, 0, 0, 0],
          [0, 0, 0, 0],
          [0, 0, 0, 0],
        ],
      ],
      [
        { x: 0, y: 0, z: 0, val: 1 },
        { x: 1, y: 0, z: 0, val: 2 },
        { x: 0, y: 1, z: 0, val: 4 },
        { x: 1, y: 1, z: 0, val: 0 },
        { x: 0, y: 0, z: 1, val: 0 },
        { x: 1, y: 0, z: 1, val: 0 },
        { x: 0, y: 1, z: 1, val: 0 },
        { x: 1, y: 1, z: 1, val: 0 },
      ],
    );
  });

  it("Anisotropic 1x2x1", () => {
    runScenario(
      [1, 2, 1],
      [2, 2, 2],
      [
        [
          [5, 5],
          [5, 5],
          [6, 6],
          [7, 7],
        ],
        [
          [0, 0],
          [0, 0],
          [0, 0],
          [0, 0],
        ],
      ],
      [
        { x: 0, y: 0, z: 0, val: 5 },
        { x: 1, y: 0, z: 0, val: 5 },
        { x: 0, y: 1, z: 0, val: 6 },
        { x: 1, y: 1, z: 0, val: 6 },
        { x: 0, y: 0, z: 1, val: 0 },
        { x: 1, y: 0, z: 1, val: 0 },
        { x: 0, y: 1, z: 1, val: 0 },
        { x: 1, y: 1, z: 1, val: 0 },
      ],
    );
  });

  it("Odd Factors: 3x2x5", () => {
    runScenario(
      [3, 2, 5],
      [3, 3, 1],
      [
        [
          [1, 0, 0, 0],
          [0, 0, 0, 0],
          [0, 0, 0, 0],
          [0, 0, 0, 0],
        ],
        [
          [0, 0, 0, 2],
          [0, 0, 0, 0],
          [0, 0, 0, 0],
          [0, 0, 0, 0],
        ],
        [
          [0, 0, 0, 0],
          [0, 0, 0, 0],
          [0, 3, 0, 0],
          [0, 0, 0, 0],
        ],
        [
          [0, 0, 0, 0],
          [0, 0, 0, 0],
          [0, 0, 0, 0],
          [0, 0, 4, 0],
        ],
      ],
      [
        { x: 0, y: 0, z: 0, val: 1 },
        { x: 1, y: 0, z: 0, val: 2 },
        { x: 0, y: 1, z: 0, val: 3 },
        { x: 1, y: 1, z: 0, val: 0 },
      ],
    );
  });

  it("Erasure: Single non-zero pixel cleared", () => {
    runScenario(
      [2, 2, 1],
      [1, 1, 2],
      [
        [
          [0, 0],
          [0, 0],
        ],
        [
          [0, 0],
          [0, 0],
        ],
      ],
      [
        { x: 0, y: 0, z: 0, val: 0 },
        { x: 0, y: 0, z: 1, val: 0 },
      ],
    );
  });

  it("Offset Parent: Update at z=6", () => {
    runScenario(
      [2, 2, 2],
      [4, 4, 8],
      [
        [
          [99, 99],
          [99, 99],
        ],
        [
          [99, 99],
          [99, 99],
        ],
      ],
      [{ x: 2, y: 2, z: 6, val: 99 }],
      { x: 2, y: 2, z: 6 },
    );
  });

  it("BigUint64Array: Supports large integers > 2^53", () => {
    const bigVal = BigInt(Number.MAX_SAFE_INTEGER) + 50n;
    runScenario(
      [2, 2, 2],
      [2, 2, 2],
      [
        [
          [bigVal, bigVal],
          [bigVal, bigVal],
        ],
      ],
      [{ x: 0, y: 0, z: 0, val: bigVal }],
      { x: 0, y: 0, z: 0 },
      BigUint64Array,
    );
  });

  it("Uint8Array: Supports lower precision types", () => {
    runScenario(
      [2, 2, 2],
      [2, 2, 2],
      [
        [
          [255, 255],
          [255, 255],
        ],
      ],
      [{ x: 0, y: 0, z: 0, val: 255 }],
      { x: 0, y: 0, z: 0 },
      Uint8Array,
    );
  });

  it("Tie Breaking: Lowest value wins when counts are equal", () => {
    runScenario(
      [2, 2, 1],
      [2, 2, 1],
      [
        [
          [10, 10],
          [5, 5],
        ],
      ],
      [{ x: 0, y: 0, z: 0, val: 5 }],
    );
  });

  it("Non-Zero Dominance: 0 only wins if all values are 0", () => {
    runScenario(
      [2, 2, 1],
      [2, 2, 1],
      [
        [
          [0, 0],
          [0, 9],
        ],
      ],
      [{ x: 0, y: 0, z: 0, val: 9 }],
    );
  });

  it("Matrix Translation: Handles misaligned grids", () => {
    runScenario(
      [1, 1, 1],
      [4, 1, 1],
      [[[42]]],
      [{ x: 2, y: 0, z: 0, val: 42 }],
      { x: 0, y: 0, z: 0 },
      Uint32Array,
      [-2, 0, 0],
    );
  });

  it("Fractional Scale: Aggregates across fractional boundaries (2.5x)", () => {
    runScenario(
      [2.5, 1, 1],
      [2, 1, 1],
      [[[1, 1, 2, 2, 2]]],
      [
        { x: 0, y: 0, z: 0, val: 1 },
        { x: 1, y: 0, z: 0, val: 2 },
      ],
    );
  });
});

describe("VoxelEditingController: _getParentChunkInfo", () => {
  let controller: VoxelEditingController;

  const setupController = (resConfigs: any[]) => {
    (mockRpc.get as any).mockImplementation((id: number) => {
      if (id === 0) return mockChunkManager;
      const source = createMockSource();
      source.rpcId = id;
      return source;
    });
    controller = new VoxelEditingController(mockRpc, {
      resolutions: resConfigs,
    });
    return controller;
  };

  it("Standard Alignment: 2x scaling", () => {
    const childRes = resConfig(0, [1, 1, 1], [4, 4, 4]);
    const parentRes = resConfig(1, [2, 2, 2], [4, 4, 4]);

    setupController([childRes, parentRes]);
    const getInfo = (controller as any)._getParentChunkInfo.bind(controller);

    let res = getInfo(makeLodChunkKey("0,0,0", 0), childRes);
    expect(res.chunkKey).toBe("0,0,0");
    expect(res.parentKey).toBe(makeLodChunkKey("0,0,0", 1));

    res = getInfo(makeLodChunkKey("1,0,0", 0), childRes);
    expect(res.chunkKey).toBe("0,0,0");

    res = getInfo(makeLodChunkKey("2,0,0", 0), childRes);
    expect(res.chunkKey).toBe("1,0,0");
  });

  it("Matrix Translation: Parent Origin Shift", () => {
    const childRes = resConfig(0, [1, 1, 1], [4, 4, 4]);
    const parentRes = resConfig(1, [1, 1, 1], [4, 4, 4], [-4, 0, 0]);

    setupController([childRes, parentRes]);
    const getInfo = (controller as any)._getParentChunkInfo.bind(controller);

    const res = getInfo(makeLodChunkKey("0,0,0", 0), childRes);
    expect(res.chunkKey).toBe("1,0,0");
  });

  it("Negative Coordinates", () => {
    const childRes = resConfig(0, [1, 1, 1], [4, 4, 4]);
    const parentRes = resConfig(1, [1, 1, 1], [4, 4, 4]);

    setupController([childRes, parentRes]);
    const getInfo = (controller as any)._getParentChunkInfo.bind(controller);

    const res = getInfo(makeLodChunkKey("-1,-1,-1", 0), childRes);
    expect(res.chunkKey).toBe("-1,-1,-1");
  });

  it("Max LOD Boundary", () => {
    const childRes = resConfig(0, [1, 1, 1], [4, 4, 4]);
    setupController([childRes]);
    const getInfo = (controller as any)._getParentChunkInfo.bind(controller);

    const res = getInfo(makeLodChunkKey("0,0,0", 0), childRes);
    expect(res).toBeNull();
  });

  it("Odd Integer Scale (3x)", () => {
    const childRes = resConfig(0, [1, 1, 1], [2, 2, 2]);
    const parentRes = resConfig(1, [3, 3, 3], [2, 2, 2]);

    setupController([childRes, parentRes]);
    const getInfo = (controller as any)._getParentChunkInfo.bind(controller);

    const res = getInfo(makeLodChunkKey("3,0,0", 0), childRes);
    expect(res.chunkKey).toBe("1,0,0");
  });

  it("Fractional Scale (2.5x)", () => {
    const childRes = resConfig(0, [1, 1, 1], [10, 10, 10]);
    const parentRes = resConfig(1, [2.5, 2.5, 2.5], [10, 10, 10]);

    setupController([childRes, parentRes]);
    const getInfo = (controller as any)._getParentChunkInfo.bind(controller);

    let res = getInfo(makeLodChunkKey("2,0,0", 0), childRes);
    expect(res.chunkKey).toBe("0,0,0");

    res = getInfo(makeLodChunkKey("3,0,0", 0), childRes);
    expect(res.chunkKey).toBe("1,0,0");
  });

  it("Anisotropic Scale (1x, 2x, 5x)", () => {
    const childRes = resConfig(0, [1, 1, 1], [10, 10, 10]);
    const parentRes = resConfig(1, [1, 2, 5], [10, 10, 10]);

    setupController([childRes, parentRes]);
    const getInfo = (controller as any)._getParentChunkInfo.bind(controller);

    const res = getInfo(makeLodChunkKey("1,1,1", 0), childRes);
    expect(res.chunkKey).toBe("1,0,0");
  });
});

describe("VoxelEditingController: Downsampling Integration", () => {
  let controller: VoxelEditingController;
  let childSource: any;
  let parentSource: any;
  let grandParentSource: any;

  const setupIntegration = (numLevels: number = 2) => {
    // Chunk data is injected through the mock server storage (the download
    // path) rather than by stubbing `getChunk`: edit-path reads now download
    // into isolated chunks and never consult `getChunk`.
    childSource = createMockSource();
    childSource.serverStorage.set(
      "0,0,0",
      new Uint8Array(8).fill(1).buffer, // dataType 0 = UINT8
    );

    parentSource = createMockSource();
    // Parent/grandparent are absent from server storage: applyChunkEdits creates
    // them as empty (zero-filled) chunks, matching the old zero-filled stubs.

    grandParentSource = createMockSource();

    (mockRpc.get as any).mockImplementation((id: number) => {
      if (id === 0) return mockChunkManager;
      if (id === 100) return childSource;
      if (id === 101) return parentSource;
      if (id === 102) return grandParentSource;
      if (id === 999) return { value: 0 };
      return null;
    });

    const resolutions = [
      resConfig(0, [1, 1, 1], [2, 2, 2]), // Child
      resConfig(1, [2, 2, 2], [2, 2, 2]), // Parent (2x scale)
    ];

    if (numLevels > 2) {
      resolutions.push(resConfig(2, [4, 4, 4], [2, 2, 2])); // Grandparent (4x scale)
    }

    controller = new VoxelEditingController(mockRpc, {
      resolutions,
      pendingOpCount: 999,
    });

    vi.spyOn(controller as any, "callChunkReload");
  };

  it("Single Step Flow: Writes to parent and notifies frontend", async () => {
    setupIntegration(2);
    const key = makeLodChunkKey("0,0,0", 0);

    (controller as any).enqueueDownsample(key);

    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(childSource.download).toHaveBeenCalled();

    expect(editsOf(parentSource)).toHaveBeenCalledWith(
      "0,0,0",
      expect.any(Array),
      expect.arrayContaining([1n]),
    );

    // The real parent is reloaded lazily; when it reaches the GPU it clears the
    // originating LOD-0 preview (swap-on-arrival), passed as a { real -> preview }
    // map along with the origin's covered dispatch seq (0 here: no seq-tagged
    // edit was flushed for the origin). The old eager preview-clear call no
    // longer exists.
    expect((controller as any).callChunkReload).toHaveBeenCalledWith(
      [makeLodChunkKey("0,0,0", 1)],
      false, // isForPreviewChunks
      { [makeLodChunkKey("0,0,0", 1)]: makeLodChunkKey("0,0,0", 0) },
      { [makeLodChunkKey("0,0,0", 1)]: 0 },
    );
  });

  it("Coverage echo: flush and cascade reloads carry the max flushed dispatch seq", async () => {
    setupIntegration(2);
    const key = makeLodChunkKey("0,0,0", 0);

    // Two dispatched strokes touch the chunk before the flush runs: the write
    // covers both, so the echoed coverage must be the max seq (7).
    controller.commitVoxels([
      { key, indices: [0], value: 1n, seq: 3 },
      { key, indices: [1], value: 1n, seq: 7 },
    ]);
    await (controller as any).flushPending();

    expect((controller as any).callChunkReload).toHaveBeenCalledWith(
      [key],
      false,
      undefined,
      { [key]: 7 },
    );

    // The cascade reload claims the origin's flushed coverage for the parent.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect((controller as any).callChunkReload).toHaveBeenCalledWith(
      [makeLodChunkKey("0,0,0", 1)],
      false,
      { [makeLodChunkKey("0,0,0", 1)]: key },
      { [makeLodChunkKey("0,0,0", 1)]: 7 },
    );
  });

  it("Coverage pruning: lastFlushedSeq entry dropped once the cascade completes", async () => {
    setupIntegration(2);
    const key = makeLodChunkKey("0,0,0", 0);

    controller.commitVoxels([{ key, indices: [0], value: 1n, seq: 3 }]);
    await (controller as any).flushPending();
    // Queued for cascade: still readable for the chain-start capture.
    expect((controller as any).lastFlushedSeq.has(key)).toBe(true);

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect((controller as any).lastFlushedSeq.has(key)).toBe(false);
  });

  it("Coverage pruning: a later flush still covers older preview tags", async () => {
    setupIntegration(2);
    const key = makeLodChunkKey("0,0,0", 0);

    controller.commitVoxels([{ key, indices: [0], value: 1n, seq: 3 }]);
    await (controller as any).flushPending();
    await new Promise((resolve) => setTimeout(resolve, 0)); // cascade done, pruned

    // Dispatch seqs are globally monotonic: the recomputed coverage (7)
    // exceeds anything an old tag could require.
    controller.commitVoxels([{ key, indices: [1], value: 1n, seq: 7 }]);
    await (controller as any).flushPending();
    expect((controller as any).callChunkReload).toHaveBeenCalledWith(
      [key],
      false,
      undefined,
      { [key]: 7 },
    );
  });

  it("Coverage echo: a chain claims its start-of-chain coverage even if a flush lands mid-chain", async () => {
    setupIntegration(3);
    const originKey = makeLodChunkKey("0,0,0", 0);

    (controller as any).lastFlushedSeq.set(originKey, 1);

    // Mid-chain (during the L0->L1 write), a newer flush of the same origin
    // completes (seq 5). The data propagated by the running chain derives from
    // a read made before that write, so the L1->L2 reload must keep claiming
    // seq 1 — claiming 5 would clear the preview over a parent lacking those
    // edits.
    editsOf(parentSource).mockImplementation(async () => {
      parentSource.serverStorage.set("0,0,0", new Uint8Array(8).fill(1).buffer);
      (controller as any).lastFlushedSeq.set(originKey, 5);
    });

    (controller as any).enqueueDownsample(originKey);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(editsOf(grandParentSource)).toHaveBeenCalled();
    expect((controller as any).callChunkReload).toHaveBeenCalledWith(
      [makeLodChunkKey("0,0,0", 2)],
      false,
      { [makeLodChunkKey("0,0,0", 2)]: originKey },
      { [makeLodChunkKey("0,0,0", 2)]: 1 },
    );
  });

  it("Recursive Propagation: L0 -> L1 -> L2", async () => {
    setupIntegration(3);

    // After the L0->L1 write, the L1 chunk must read back as 1s so the L1->L2
    // step propagates. Simulate by publishing it to the mock server storage.
    editsOf(parentSource).mockImplementation(async () => {
      parentSource.serverStorage.set("0,0,0", new Uint8Array(8).fill(1).buffer);
    });

    const key = makeLodChunkKey("0,0,0", 0);
    (controller as any).enqueueDownsample(key);

    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(editsOf(parentSource)).toHaveBeenCalled();

    expect(editsOf(grandParentSource)).toHaveBeenCalled();

    const reloadCalls = (controller as any).callChunkReload.mock.calls;
    const keysReloaded = reloadCalls.flatMap((c: any) => c[0]);

    expect(keysReloaded).toContain(makeLodChunkKey("0,0,0", 1));
    expect(keysReloaded).toContain(makeLodChunkKey("0,0,0", 2));

    // The frontend may now clear the origin's preview.
    expect(mockRpc.invoke).toHaveBeenCalledWith(
      "voxelEditing.cascadeDone",
      expect.objectContaining({ lodChunkKey: key }),
    );
  });

  it("Queue Deduplication: Processes same key once per batch", async () => {
    setupIntegration(2);
    const key = makeLodChunkKey("0,0,0", 0);

    (controller as any).enqueueDownsample(key);
    (controller as any).enqueueDownsample(key);
    (controller as any).enqueueDownsample(key);

    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(editsOf(parentSource)).toHaveBeenCalledTimes(1);
  });

  it("Lazy Loading: Downloads child chunk if missing", async () => {
    setupIntegration(2);

    // Chunk absent from server storage; the isolated-chunk download fills it.
    childSource.serverStorage.delete("0,0,0");
    childSource.download.mockImplementation(async (chunk: any) => {
      chunk.data = new Uint32Array(8).fill(1);
    });

    const key = makeLodChunkKey("0,0,0", 0);
    (controller as any).enqueueDownsample(key);

    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(childSource.download).toHaveBeenCalled();
    expect(editsOf(parentSource)).toHaveBeenCalled();
  });

  it("Error Handling: Child download failure aborts chain gracefully", async () => {
    setupIntegration(2);
    (mockRpc.invoke as any).mockClear();
    const consoleSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    childSource.download.mockRejectedValue(new Error("Network Error"));

    const key = makeLodChunkKey("0,0,0", 0);
    (controller as any).enqueueDownsample(key);

    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(editsOf(parentSource)).not.toHaveBeenCalled();
    // The preview stays rather than reveal parents that lack the edits.
    expect(mockRpc.invoke).not.toHaveBeenCalledWith(
      "voxelEditing.cascadeDone",
      expect.anything(),
    );

    consoleSpy.mockRestore();
  });

  it("Error Handling: Parent write failure reports error and stops recursion", async () => {
    setupIntegration(3);
    (mockRpc.invoke as any).mockClear();
    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    editsOf(parentSource).mockRejectedValue(new Error("Write Failed"));

    const key = makeLodChunkKey("0,0,0", 0);
    (controller as any).enqueueDownsample(key);

    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(editsOf(parentSource)).toHaveBeenCalled();

    expect(editsOf(grandParentSource)).not.toHaveBeenCalled();

    expect(mockRpc.invoke).toHaveBeenCalledWith(
      "voxelEditing.failure",
      expect.objectContaining({
        lodChunkKeys: [makeLodChunkKey("0,0,0", 1)],
      }),
    );
    expect(mockRpc.invoke).not.toHaveBeenCalledWith(
      "voxelEditing.cascadeDone",
      expect.anything(),
    );

    consoleSpy.mockRestore();
  });
});

describe("VoxelEditingController: flushPending", () => {
  let controller: VoxelEditingController;
  let mockSource0: any;
  let mockSource1: any;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();

    mockSource0 = createMockSource();
    editsOf(mockSource0).mockResolvedValue({
      indices: new Uint32Array([]),
      oldValues: new BigUint64Array([]),
      newValues: new BigUint64Array([]),
    });

    mockSource1 = createMockSource();
    editsOf(mockSource1).mockResolvedValue({});

    (mockRpc.get as any).mockImplementation((id: number) => {
      if (id === 0) return mockChunkManager;
      if (id === 100) return mockSource0;
      if (id === 101) return mockSource1;
      if (id === 999) return { value: 0 };
      return null;
    });

    controller = new VoxelEditingController(mockRpc, {
      resolutions: [
        resConfig(0, [1, 1, 1], [2, 2, 2]),
        resConfig(1, [2, 2, 2], [2, 2, 2]),
      ],
      pendingOpCount: 999,
    });

    vi.spyOn(controller as any, "enqueueDownsample").mockImplementation(
      () => {},
    );
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("Batching: Aggregates multiple edits to the same chunk into one write", async () => {
    const key = makeLodChunkKey("0,0,0", 0);

    controller.commitVoxels([
      { key, indices: [1], value: 50n },
      { key, indices: [2], value: 60n },
    ]);

    const otherKey = makeLodChunkKey("1,0,0", 0);
    controller.commitVoxels([{ key: otherKey, indices: [5], value: 99n }]);

    controller.commitVoxels([
      { key, indices: [1], value: 42n },
      { key, indices: [3], value: 70n },
    ]);

    await vi.runAllTimersAsync();

    expect(editsOf(mockSource0)).toHaveBeenCalledWith(
      "0,0,0",
      [1, 2, 3],
      [42n, 60n, 70n],
    );

    expect(editsOf(mockSource0)).toHaveBeenCalledWith("1,0,0", [5], [99n]);
  });

  it("History: Updates stacks and notifies frontend correctly", async () => {
    const key = makeLodChunkKey("0,0,0", 0);

    (controller as any).redoStack.push({
      changes: new Map(),
      timestamp: 0,
      description: "dummy",
    });
    expect((controller as any).redoStack.length).toBe(1);

    controller.commitVoxels([{ key, indices: [1], value: 50n }]);
    await vi.runAllTimersAsync();

    expect((controller as any).undoStack.length).toBe(1);

    expect((controller as any).redoStack.length).toBe(0);

    expect(mockRpc.invoke).toHaveBeenCalledWith(
      VOXEL_EDITING_HISTORY_UPDATE_RPC_ID,
      expect.objectContaining({
        undoCount: 1,
        redoCount: 0,
      }),
    );
  });

  it("Partial Failure: Succeeds for valid chunks even if one chunk fails", async () => {
    const validKey = makeLodChunkKey("0,0,0", 0);
    const failKey = makeLodChunkKey("1,0,0", 0);

    editsOf(mockSource0).mockImplementation((chunkKey: string) => {
      if (chunkKey === "1,0,0") {
        return Promise.reject(new Error("Network Error"));
      }
      return Promise.resolve({
        indices: new Uint32Array([1]),
        oldValues: new BigUint64Array([EMPTY_VOXEL_VALUE]),
        newValues: new BigUint64Array([50n]),
      });
    });

    controller.commitVoxels([
      { key: validKey, indices: [1], value: 50n },
      { key: failKey, indices: [1], value: 50n },
    ]);

    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    await vi.runAllTimersAsync();

    expect(editsOf(mockSource0)).toHaveBeenCalledWith(
      "0,0,0",
      expect.anything(),
      expect.anything(),
    );

    expect(editsOf(mockSource0)).toHaveBeenCalledWith(
      "1,0,0",
      expect.anything(),
      expect.anything(),
    );

    expect(mockRpc.invoke).toHaveBeenCalledWith(
      VOXEL_EDITING_FAILURE_RPC_ID,
      expect.objectContaining({
        lodChunkKeys: [failKey],
      }),
    );

    const undoStack = (controller as any).undoStack;
    expect(undoStack.length).toBe(1);
    expect(undoStack[0].changes.has(validKey)).toBe(true);
    expect(undoStack[0].changes.has(failKey)).toBe(false);

    errorSpy.mockRestore();
  });

  it("Invalid Data: Handles malformed keys gracefully without crashing", async () => {
    const validKey = makeLodChunkKey("0,0,0", 0);
    const badKey = "invalid_format_key";

    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    controller.commitVoxels([
      { key: validKey, indices: [1], value: 50n },
      { key: badKey, indices: [1], value: 50n },
    ]);

    await vi.runAllTimersAsync();

    expect(editsOf(mockSource0)).toHaveBeenCalledWith(
      "0,0,0",
      expect.anything(),
      expect.anything(),
    );

    expect(mockRpc.invoke).toHaveBeenCalledWith(
      VOXEL_EDITING_FAILURE_RPC_ID,
      expect.objectContaining({
        lodChunkKeys: [badKey],
      }),
    );

    errorSpy.mockRestore();
  });

  it("Downsample Trigger: Enqueues modified keys for processing", async () => {
    const key = makeLodChunkKey("0,0,0", 0);
    const enqueueSpy = vi.spyOn(controller as any, "enqueueDownsample");

    controller.commitVoxels([{ key, indices: [1], value: 50n }]);
    await vi.runAllTimersAsync();

    expect(enqueueSpy).toHaveBeenCalledWith(key);
  });
});

describe("VoxelEditingController: Undo/Redo", () => {
  let controller: VoxelEditingController;
  let mockSource0: any;

  beforeEach(() => {
    vi.clearAllMocks();

    mockSource0 = createMockSource();
    editsOf(mockSource0).mockResolvedValue({
      indices: new Uint32Array([]),
      oldValues: new BigUint64Array([]),
      newValues: new BigUint64Array([]),
    });

    (mockRpc.get as any).mockImplementation((id: number) => {
      if (id === 0) return mockChunkManager;
      if (id === 100) return mockSource0;
      if (id === 999) return { value: 0 };
      return null;
    });

    controller = new VoxelEditingController(mockRpc, {
      resolutions: [resConfig(0, [1, 1, 1], [2, 2, 2])],
      pendingOpCount: 999,
    });

    vi.spyOn(controller as any, "callChunkReload");
    vi.spyOn(controller as any, "enqueueDownsample").mockImplementation(
      () => {},
    );
    (mockRpc.invoke as any).mockClear();
  });

  it("A flush triggered during an undo waits for the undo to finish", async () => {
    const key = makeLodChunkKey("0,0,0", 0);
    const order: string[] = [];
    let releaseUndo!: () => void;
    const undoGate = new Promise<void>((resolve) => (releaseUndo = resolve));
    editsOf(mockSource0).mockImplementation(async () => {
      if (order.length === 0) {
        order.push("undo-start");
        await undoGate;
        order.push("undo-end");
      } else {
        order.push("flush");
      }
      return {
        indices: new Uint32Array([]),
        oldValues: new BigUint64Array([]),
        newValues: new BigUint64Array([]),
      };
    });
    (controller as any).undoStack.push({
      changes: new Map([
        [
          key,
          {
            indices: new Uint32Array([0]),
            oldValues: new BigUint64Array([0n]),
            newValues: new BigUint64Array([10n]),
          },
        ],
      ]),
      timestamp: Date.now(),
      description: "stroke",
    });

    const undoDone = controller.undo();
    await new Promise((resolve) => setTimeout(resolve, 0));
    // A stroke committed mid-undo: its flush must queue behind the undo.
    controller.commitVoxels([{ key, indices: [1], value: 42n, seq: 2 }]);
    const flushDone = (controller as any).runExclusive(() =>
      (controller as any).flushPendingLocked(),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(order).toEqual(["undo-start"]);

    releaseUndo();
    await undoDone;
    await flushDone;
    expect(order).toEqual(["undo-start", "undo-end", "flush"]);
  });

  it("Concurrent undos are serialized and pop in order", async () => {
    const key = makeLodChunkKey("0,0,0", 0);
    const makeAction = (label: string) => ({
      changes: new Map([
        [
          key,
          {
            indices: new Uint32Array([0]),
            oldValues: new BigUint64Array([0n]),
            newValues: new BigUint64Array([10n]),
          },
        ],
      ]),
      timestamp: Date.now(),
      description: label,
    });
    const action1 = makeAction("stroke 1");
    const action2 = makeAction("stroke 2");
    (controller as any).undoStack.push(action1, action2);

    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => (releaseFirst = resolve));
    let calls = 0;
    editsOf(mockSource0).mockImplementation(async () => {
      if (++calls === 1) await firstGate;
      return {
        indices: new Uint32Array([]),
        oldValues: new BigUint64Array([]),
        newValues: new BigUint64Array([]),
      };
    });

    const undo1 = controller.undo();
    const undo2 = controller.undo();
    await new Promise((resolve) => setTimeout(resolve, 0));
    // The second undo must not have started while the first is writing.
    expect(calls).toBe(1);

    releaseFirst();
    await undo1;
    await undo2;
    expect((controller as any).undoStack.length).toBe(0);
    expect((controller as any).redoStack).toEqual([action2, action1]);
  });

  it("Undo flushes pending edits first, so it targets the latest stroke", async () => {
    const key = makeLodChunkKey("0,0,0", 0);
    const action1 = {
      changes: new Map([
        [
          key,
          {
            indices: new Uint32Array([0]),
            oldValues: new BigUint64Array([0n]),
            newValues: new BigUint64Array([10n]),
          },
        ],
      ]),
      timestamp: Date.now(),
      description: "stroke 1",
    };
    (controller as any).undoStack.push(action1);

    // A second stroke is still pending (debounce not fired) when undo runs:
    // it must be flushed and become the undo target, not stroke 1.
    controller.commitVoxels([{ key, indices: [1], value: 42n, seq: 2 }]);
    await controller.undo();

    expect((controller as any).undoStack).toEqual([action1]);
    expect((controller as any).redoStack.length).toBe(1);
    expect((controller as any).redoStack[0]).not.toBe(action1);
  });

  it("Successful Undo and Redo Lifecycle", async () => {
    const key = makeLodChunkKey("0,0,0", 0);
    const editAction = {
      changes: new Map([
        [
          key,
          {
            indices: new Uint32Array([0]),
            oldValues: new BigUint64Array([10n]),
            newValues: new BigUint64Array([20n]),
          },
        ],
      ]),
      timestamp: Date.now(),
      description: "Test Action",
    };

    (controller as any).undoStack.push(editAction);

    await controller.undo();

    expect(editsOf(mockSource0)).toHaveBeenCalledWith(
      "0,0,0",
      expect.any(Uint32Array),
      expect.any(BigUint64Array),
    );
    const undoCallArgs = editsOf(mockSource0).mock.calls[0];
    expect(undoCallArgs[2][0]).toBe(10n);

    // A single rollback reload: the frontend purges the preview tags and the
    // swap clears on first arrival.
    expect((controller as any).callChunkReload).toHaveBeenCalledWith(
      [key],
      false,
      undefined,
      undefined,
      true,
    );
    expect(mockRpc.invoke).toHaveBeenCalledWith(
      VOXEL_EDITING_HISTORY_UPDATE_RPC_ID,
      expect.objectContaining({ undoCount: 0, redoCount: 1 }),
    );

    expect((controller as any).undoStack.length).toBe(0);
    expect((controller as any).redoStack.length).toBe(1);

    editsOf(mockSource0).mockClear();
    (mockRpc.invoke as any).mockClear();

    await controller.redo();

    expect(editsOf(mockSource0)).toHaveBeenCalledWith(
      "0,0,0",
      expect.any(Uint32Array),
      expect.any(BigUint64Array),
    );
    const redoCallArgs = editsOf(mockSource0).mock.calls[0];
    expect(redoCallArgs[2][0]).toBe(20n);

    expect((controller as any).callChunkReload).toHaveBeenCalledWith(
      [key],
      false,
      undefined,
      undefined,
      true,
    );
    expect(mockRpc.invoke).toHaveBeenCalledWith(
      VOXEL_EDITING_HISTORY_UPDATE_RPC_ID,
      expect.objectContaining({ undoCount: 1, redoCount: 0 }),
    );

    expect((controller as any).redoStack.length).toBe(0);
    expect((controller as any).undoStack.length).toBe(1);
  });

  it("Empty Stack Behavior", async () => {
    await expect(controller.undo()).rejects.toThrow(/Nothing to undo/);
    await expect(controller.redo()).rejects.toThrow(/Nothing to redo/);
  });

  it("Undo Failure Handling", async () => {
    const key = makeLodChunkKey("0,0,0", 0);
    const editAction = {
      changes: new Map([
        [
          key,
          {
            indices: new Uint32Array([0]),
            oldValues: new BigUint64Array([10n]),
            newValues: new BigUint64Array([20n]),
          },
        ],
      ]),
      timestamp: Date.now(),
      description: "Test Action",
    };
    (controller as any).undoStack.push(editAction);

    editsOf(mockSource0).mockRejectedValue(new Error("Backend Write Failed"));
    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    await controller.undo();

    expect(mockRpc.invoke).toHaveBeenCalledWith(
      VOXEL_EDITING_FAILURE_RPC_ID,
      expect.objectContaining({
        lodChunkKeys: [key],
        message: "Undo failed.",
      }),
    );

    expect((controller as any).undoStack.length).toBe(1);
    expect((controller as any).redoStack.length).toBe(0);

    expect((controller as any).callChunkReload).not.toHaveBeenCalled();

    consoleSpy.mockRestore();
  });

  it("Redo Failure Handling", async () => {
    const key = makeLodChunkKey("0,0,0", 0);
    const editAction = {
      changes: new Map([
        [
          key,
          {
            indices: new Uint32Array([0]),
            oldValues: new BigUint64Array([10n]),
            newValues: new BigUint64Array([20n]),
          },
        ],
      ]),
      timestamp: Date.now(),
      description: "Test Action",
    };
    (controller as any).redoStack.push(editAction);

    editsOf(mockSource0).mockRejectedValue(new Error("Backend Write Failed"));
    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    await controller.redo();

    expect(mockRpc.invoke).toHaveBeenCalledWith(
      VOXEL_EDITING_FAILURE_RPC_ID,
      expect.objectContaining({
        lodChunkKeys: [key],
        message: "Redo failed.",
      }),
    );

    expect((controller as any).redoStack.length).toBe(1);
    expect((controller as any).undoStack.length).toBe(0);

    consoleSpy.mockRestore();
  });

  it("Multi-Chunk Action Consistency", async () => {
    const key1 = makeLodChunkKey("0,0,0", 0);
    const key2 = makeLodChunkKey("1,0,0", 0);

    const editAction = {
      changes: new Map([
        [
          key1,
          {
            indices: new Uint32Array([0]),
            oldValues: new BigUint64Array([1n]),
            newValues: new BigUint64Array([2n]),
          },
        ],
        [
          key2,
          {
            indices: new Uint32Array([0]),
            oldValues: new BigUint64Array([3n]),
            newValues: new BigUint64Array([4n]),
          },
        ],
      ]),
      timestamp: Date.now(),
      description: "Multi Chunk Action",
    };

    (controller as any).undoStack.push(editAction);

    await controller.undo();

    expect(editsOf(mockSource0)).toHaveBeenCalledTimes(2);
    expect(editsOf(mockSource0)).toHaveBeenCalledWith(
      "0,0,0",
      expect.anything(),
      expect.anything(),
    );
    expect(editsOf(mockSource0)).toHaveBeenCalledWith(
      "1,0,0",
      expect.anything(),
      expect.anything(),
    );

    expect((controller as any).callChunkReload).toHaveBeenCalledWith(
      expect.arrayContaining([key1, key2]),
      false,
      undefined,
      undefined,
      true,
    );

    expect((controller as any).undoStack.length).toBe(0);
    expect((controller as any).redoStack.length).toBe(1);
  });
});

describe("VoxelEditingController: Tool Operations", () => {
  let controller: VoxelEditingController;
  let mockSource: MockBackendSource;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();

    const spec = {
      rank: 3,
      chunkDataSize: new Uint32Array([10, 10, 10]),
      dataType: DataType.UINT64,
      lowerVoxelBound: new Float32Array([0, 0, 0]),
      upperVoxelBound: new Float32Array([100, 100, 100]),
      baseVoxelOffset: new Float32Array([0, 0, 0]),
      fillValue: EMPTY_VOXEL_VALUE,
    };
    mockSource = createMockSource({ ...spec });
    editsOf(mockSource).mockResolvedValue({
      indices: new Uint32Array([]),
      oldValues: new BigUint64Array([]),
      newValues: new BigUint64Array([]),
    });

    (mockRpc.get as any).mockImplementation((id: number) => {
      if (id === 0) return mockChunkManager;
      if (id === 100) return mockSource;
      if (id === 999) return { value: 0 };
      return null;
    });

    controller = new VoxelEditingController(mockRpc, {
      resolutions: [resConfig(0, [1, 1, 1], [10, 10, 10])],
      pendingOpCount: 999,
    });

    vi.spyOn(controller as any, "enqueueDownsample").mockImplementation(
      () => {},
    );
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("paintBrushWithShape: 3D Sphere", async () => {
    const center = new Float32Array([5, 5, 5]);
    const radius = 3;
    const value = 5n;

    await controller.performOperation({
      type: VoxelOperationType.BRUSH,
      centers: [center],
      radius,
      value,
      shape: BrushShape.SPHERE,
      basis: { u: new Float32Array([1, 0, 0]), v: new Float32Array([0, 1, 0]) },
    });

    await vi.runAllTimersAsync();

    expect(editsOf(mockSource)).toHaveBeenCalledWith(
      "0,0,0",
      expect.any(Array),
      expect.any(Array),
    );

    const call = editsOf(mockSource).mock.calls[0];
    const indices = call[1];
    const values = call[2];
    const indexSet = new Set(indices);

    const getIdx = (x: number, y: number, z: number) => z * 100 + y * 10 + x;
    expect(indexSet.has(getIdx(5, 5, 5))).toBe(true);
    expect(indexSet.has(getIdx(7, 5, 5))).toBe(true);
    expect(indexSet.has(getIdx(8, 5, 5))).toBe(false);
    expect(values[0]).toBe(5n);
  });

  it("paintBrushWithShape: 2D Disk", async () => {
    const center = new Float32Array([5, 5, 5]);
    const radius = 3;
    const value = 3n;
    const basis = {
      u: new Float32Array([1, 0, 0]),
      v: new Float32Array([0, 1, 0]),
    };

    await controller.performOperation({
      type: VoxelOperationType.BRUSH,
      centers: [center],
      radius,
      value,
      shape: BrushShape.DISK,
      basis,
    });

    await vi.runAllTimersAsync();

    const call = editsOf(mockSource).mock.calls[0];
    const indices = call[1];
    const values = call[2];
    const indexSet = new Set(indices);
    const getIdx = (x: number, y: number, z: number) => z * 100 + y * 10 + x;

    for (const idx of indices) {
      const z = Math.floor(idx / 100);
      expect(z).toBe(5);
    }
    expect(indexSet.has(getIdx(5, 5, 5))).toBe(true);
    expect(indexSet.has(getIdx(7, 5, 5))).toBe(true);
    expect(values[0]).toBe(3n);
  });

  it("floodFillPlane2D: Bounded region (Bucket)", async () => {
    const data = new BigUint64Array(1000);
    for (let x = 3; x <= 7; x++) {
      data[0 * 100 + 3 * 10 + x] = 1n; // y=3
      data[0 * 100 + 7 * 10 + x] = 1n; // y=7
    }
    for (let y = 3; y <= 7; y++) {
      data[0 * 100 + y * 10 + 3] = 1n; // x=3
      data[0 * 100 + y * 10 + 7] = 1n; // x=7
    }
    mockSource.serverStorage.set("0,0,0", data.buffer);

    const seed = new Float32Array([5, 5, 0]);
    const fillValue = 5n;
    const maxVoxels = 100;
    const basis = {
      u: new Float32Array([1, 0, 0]),
      v: new Float32Array([0, 1, 0]),
    };

    await controller.performOperation({
      type: VoxelOperationType.FLOOD_FILL,
      seed,
      value: fillValue,
      maxVoxels,
      basis,
    });

    await vi.runAllTimersAsync();

    const call = editsOf(mockSource).mock.calls[0];
    const indices = call[1];
    expect(indices.length).toBe(9);
  });

  it("floodFillPlane2D: Plane constraint", async () => {
    const data = new BigUint64Array(1000);
    const z = 5;
    for (let x = 3; x <= 7; x++) {
      data[z * 100 + 3 * 10 + x] = 1n;
      data[z * 100 + 7 * 10 + x] = 1n;
    }
    for (let y = 3; y <= 7; y++) {
      data[z * 100 + y * 10 + 3] = 1n;
      data[z * 100 + y * 10 + 7] = 1n;
    }
    mockSource.serverStorage.set("0,0,0", data.buffer);

    const seed = new Float32Array([5, 5, 5]);
    const basis = {
      u: new Float32Array([1, 0, 0]),
      v: new Float32Array([0, 1, 0]),
    };

    await controller.performOperation({
      type: VoxelOperationType.FLOOD_FILL,
      seed,
      value: 2n,
      maxVoxels: 100,
      basis,
    });

    await vi.runAllTimersAsync();

    const call = editsOf(mockSource).mock.calls[0];
    const indices = call[1];
    expect(indices.length).toBe(9);
    for (const idx of indices) {
      const cz = Math.floor(idx / 100);
      expect(cz).toBe(5);
    }
  });

  it("floodFillPlane2D: Max voxels exceeded", async () => {
    const seed = new Float32Array([5, 5, 0]);
    const maxVoxels = 5;
    const basis = {
      u: new Float32Array([1, 0, 0]),
      v: new Float32Array([0, 1, 0]),
    };

    await expect(
      controller.performOperation({
        type: VoxelOperationType.FLOOD_FILL,
        seed,
        value: 9n,
        maxVoxels,
        basis,
      }),
    ).rejects.toThrow("Flood fill failed: too many voxels filled.");
  });

  it("floodFillPlane2D: Seed value equals fill value", async () => {
    const data = new BigUint64Array(1000);
    const seedIdx = 0 * 100 + 5 * 10 + 5;
    data[seedIdx] = 5n;
    mockSource.serverStorage.set("0,0,0", data.buffer);

    const seed = new Float32Array([5, 5, 0]);
    const basis = {
      u: new Float32Array([1, 0, 0]),
      v: new Float32Array([0, 1, 0]),
    };

    await controller.performOperation({
      type: VoxelOperationType.FLOOD_FILL,
      seed,
      value: 5n,
      maxVoxels: 100,
      basis,
    });

    await vi.runAllTimersAsync();

    expect(editsOf(mockSource)).not.toHaveBeenCalled();
  });

  it("floodFillPlane2D: Leak prevention (morphological)", async () => {
    (controller as any).morphologicalConfig = {
      growthThresholds: [{ count: 5, size: 3 }],
      maxSize: 9,
    };

    const data = new BigUint64Array(1000);
    // Box 0..9 in X, Y, at Z=0.
    for (let x = 0; x <= 9; x++) {
      if (x !== 0) data[0 * 100 + 0 * 10 + x] = 1n; // y=0
      data[0 * 100 + 9 * 10 + x] = 1n; // y=9
    }
    for (let y = 0; y <= 9; y++) {
      if (y !== 5) data[0 * 100 + y * 10 + 0] = 1n; // x=0 (hole at y=5)
      data[0 * 100 + y * 10 + 9] = 1n; // x=9
    }
    mockSource.serverStorage.set("0,0,0", data.buffer);

    const seed = new Float32Array([5, 5, 0]);
    const basis = {
      u: new Float32Array([1, 0, 0]),
      v: new Float32Array([0, 1, 0]),
    };

    await controller.performOperation({
      type: VoxelOperationType.FLOOD_FILL,
      seed,
      value: 2n,
      maxVoxels: 1000,
      basis,
    });

    await vi.runAllTimersAsync();

    expect(editsOf(mockSource)).toHaveBeenCalled();
    const indices = editsOf(mockSource).mock.calls[0][1];
    expect(indices.length).toBeLessThan(100);
    expect(indices.length).toBeGreaterThan(50);
  });

  it("floodFillPlane2D: morphological=false fills through thin channels", async () => {
    (controller as any).morphologicalConfig = {
      growthThresholds: [{ count: 5, size: 3 }],
      maxSize: 9,
    };

    const data = new BigUint64Array(1000);
    // Closed box 0..9 at z=0, split by a wall column at x=5 with a 1-voxel
    // hole at y=5.
    for (let i = 0; i <= 9; i++) {
      data[0 * 100 + 0 * 10 + i] = 1n;
      data[0 * 100 + 9 * 10 + i] = 1n;
      data[0 * 100 + i * 10 + 0] = 1n;
      data[0 * 100 + i * 10 + 9] = 1n;
      if (i !== 5) data[0 * 100 + i * 10 + 5] = 1n;
    }
    mockSource.serverStorage.set("0,0,0", data.buffer);

    await controller.performOperation({
      type: VoxelOperationType.FLOOD_FILL,
      seed: new Float32Array([2, 5, 0]),
      value: 2n,
      maxVoxels: 1000,
      basis: { u: new Float32Array([1, 0, 0]), v: new Float32Array([0, 1, 0]) },
      morphological: false,
    });

    await vi.runAllTimersAsync();

    // Left chamber (4×8) + hole + right chamber (3×8).
    const indices = editsOf(mockSource).mock.calls[0][1];
    expect(indices.length).toBe(57);
  });

  it("performOperation: flood fill returns the covered voxel chunk keys", async () => {
    const data = new BigUint64Array(1000);
    for (let x = 3; x <= 7; x++) {
      data[0 * 100 + 3 * 10 + x] = 1n;
      data[0 * 100 + 7 * 10 + x] = 1n;
    }
    for (let y = 3; y <= 7; y++) {
      data[0 * 100 + y * 10 + 3] = 1n;
      data[0 * 100 + y * 10 + 7] = 1n;
    }
    mockSource.serverStorage.set("0,0,0", data.buffer);

    const covered = await controller.performOperation({
      type: VoxelOperationType.FLOOD_FILL,
      seed: new Float32Array([5, 5, 0]),
      value: 5n,
      maxVoxels: 100,
      basis: { u: new Float32Array([1, 0, 0]), v: new Float32Array([0, 1, 0]) },
    });

    expect(covered).toEqual(["lod0#0,0,0"]);
    await vi.runAllTimersAsync();
  });

  it("performOperation: refused flood fill returns empty coverage", async () => {
    const data = new BigUint64Array(1000);
    data[0 * 100 + 5 * 10 + 5] = 5n;
    mockSource.serverStorage.set("0,0,0", data.buffer);

    const covered = await controller.performOperation({
      type: VoxelOperationType.FLOOD_FILL,
      seed: new Float32Array([5, 5, 0]),
      value: 5n,
      maxVoxels: 100,
      basis: { u: new Float32Array([1, 0, 0]), v: new Float32Array([0, 1, 0]) },
    });

    expect(covered).toEqual([]);
    expect(editsOf(mockSource)).not.toHaveBeenCalled();
  });

  it("performOperation: brush returns the covered voxel chunk keys", async () => {
    const covered = await controller.performOperation({
      type: VoxelOperationType.BRUSH,
      centers: [new Float32Array([5, 5, 5])],
      radius: 3,
      value: 5n,
      shape: BrushShape.SPHERE,
      basis: { u: new Float32Array([1, 0, 0]), v: new Float32Array([0, 1, 0]) },
    });

    expect(covered).toEqual(["lod0#0,0,0"]);
    await vi.runAllTimersAsync();
  });

  it("performOperation: filtered brush counts already-written voxels as covered", async () => {
    const data = new BigUint64Array(1000).fill(5n);
    mockSource.serverStorage.set("0,0,0", data.buffer);

    const covered = await controller.performOperation({
      type: VoxelOperationType.BRUSH,
      centers: [new Float32Array([5, 5, 5])],
      radius: 3,
      value: 5n,
      shape: BrushShape.SPHERE,
      basis: { u: new Float32Array([1, 0, 0]), v: new Float32Array([0, 1, 0]) },
      filterValue: 1n,
    });

    expect(covered).toEqual(["lod0#0,0,0"]);
    expect(editsOf(mockSource)).not.toHaveBeenCalled();
  });

  it("performOperation: filtered brush leaves filtered-out chunks uncovered", async () => {
    const data = new BigUint64Array(1000).fill(7n);
    mockSource.serverStorage.set("0,0,0", data.buffer);

    const covered = await controller.performOperation({
      type: VoxelOperationType.BRUSH,
      centers: [new Float32Array([5, 5, 5])],
      radius: 3,
      value: 5n,
      shape: BrushShape.SPHERE,
      basis: { u: new Float32Array([1, 0, 0]), v: new Float32Array([0, 1, 0]) },
      filterValue: 1n,
    });

    expect(covered).toEqual([]);
    expect(editsOf(mockSource)).not.toHaveBeenCalled();
  });
});

describe("BackendVoxelAccessor: mid-flight invalidation", () => {
  let controller: VoxelEditingController;
  let source: any;

  beforeEach(() => {
    vi.clearAllMocks();
    source = createMockSource();
    (mockRpc.get as any).mockImplementation((id: number) => {
      if (id === 0) return mockChunkManager;
      if (id === 100) return source;
      if (id === 999) return { value: 0 };
      return null;
    });
    controller = new VoxelEditingController(mockRpc, {
      resolutions: [resConfig(0, [1, 1, 1], [2, 2, 2])],
      pendingOpCount: 999,
    });
  });

  it("a load in flight across a write does not re-cache pre-write data", async () => {
    source.serverStorage.set("0,0,0", new Uint8Array(8).fill(1).buffer);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    source.download.mockImplementation(async (chunk: any) => {
      // Snapshot at request time, deliver after the gate: simulates a read
      // whose response predates a write that lands while it is in flight.
      const buffer = source.serverStorage.get("0,0,0")!.slice(0);
      await gate;
      chunk.data = new Uint8Array(buffer);
    });

    const accessor = (controller as any).getAccessor(0);
    const read = accessor.getValue(0, 0, 0);

    source.serverStorage.set("0,0,0", new Uint8Array(8).fill(9).buffer);
    accessor.invalidate("0,0,0");
    release();

    expect(await read).toBe(9n);
    expect(await accessor.getValue(0, 0, 0)).toBe(9n);
  });

  it("callers keep sharing the in-flight load across an invalidation", async () => {
    source.serverStorage.set("0,0,0", new Uint8Array(8).fill(1).buffer);
    const accessor = (controller as any).getAccessor(0);
    const p1 = accessor.getOrLoadChunkContext("0,0,0", 0, 0, 0);
    accessor.invalidate("0,0,0");
    const p2 = accessor.getOrLoadChunkContext("0,0,0", 0, 0, 0);
    expect(p2).toBe(p1);
    await p1;
  });

  it("reads after an undo or redo see the restored data", async () => {
    const key = makeLodChunkKey("0,0,0", 0);
    const accessor = (controller as any).getAccessor(0);
    controller.commitVoxels([{ key, indices: [0], value: 5n, seq: 1 }]);
    await (controller as any).flushPendingLocked();
    // Each read caches the chunk that the next step rewrites.
    expect(await accessor.getValue(0, 0, 0)).toBe(5n);
    await controller.undo();
    expect(await accessor.getValue(0, 0, 0)).toBe(0n);
    await controller.redo();
    expect(await accessor.getValue(0, 0, 0)).toBe(5n);
  });

  it("flood fill flushes pending edits before reading", async () => {
    const key = makeLodChunkKey("0,0,0", 0);
    controller.commitVoxels([{ key, indices: [0], value: 5n, seq: 1 }]);

    // Fill value equals the seed's current value: early return right after
    // the flush, keeping the test cheap.
    await (controller as any).performOperation({
      type: VoxelOperationType.FLOOD_FILL,
      seq: 2,
      seed: new Float32Array([0, 0, 0]),
      value: 5n,
      maxVoxels: 8,
      basis: { u: new Float32Array([1, 0, 0]), v: new Float32Array([0, 1, 0]) },
    });

    expect(editsOf(source)).toHaveBeenCalledWith(
      "0,0,0",
      [0],
      expect.arrayContaining([5n]),
    );
  });
});
