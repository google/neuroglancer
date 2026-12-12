/**
 * @license
 * Copyright 2016 Google Inc.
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

import { throttle } from "lodash-es";
import type {
  ChunkSourceParametersConstructor,
  LayerChunkProgressInfo,
} from "#src/chunk_manager/base.js";
import {
  CHUNK_SOURCE_INVALIDATE_CHUNKS_RPC_ID,
  CHUNK_LAYER_STATISTICS_RPC_ID,
  CHUNK_MANAGER_RPC_ID,
  CHUNK_QUEUE_MANAGER_RPC_ID,
  CHUNK_SOURCE_INVALIDATE_RPC_ID,
  ChunkDownloadStatistics,
  ChunkMemoryStatistics,
  ChunkPriorityTier,
  ChunkState,
  getChunkDownloadStatisticIndex,
  getChunkStateStatisticIndex,
  numChunkMemoryStatistics,
  numChunkStatistics,
  REQUEST_CHUNK_STATISTICS_RPC_ID,
} from "#src/chunk_manager/base.js";
import {
  getDownloadHostKey,
  getFetchPriorityForTier,
  getHostDownloadLimit,
  guessHostProtocol,
  HostProtocol,
  hostProtocolFromNextHopProtocol,
} from "#src/chunk_manager/download_hosts.js";
import type { SharedWatchableValue } from "#src/shared_watchable_value.js";
import type { TypedNumberArray } from "#src/util/array.js";
import type { Borrowed, Disposable } from "#src/util/disposable.js";
import { RefCounted } from "#src/util/disposable.js";
import { observeFetchesWithSignal } from "#src/util/http_request.js";
import type { LinkedListOperations } from "#src/util/linked_list.js";
import makeLinkedListOperations from "#src/util/linked_list.js";
import { StringMemoize } from "#src/util/memoize.js";
import type {
  ComparisonFunction,
  PairingHeapOperations,
} from "#src/util/pairing_heap.js";
import makePairingHeapOperations from "#src/util/pairing_heap.js";
import { NullarySignal } from "#src/util/signal.js";
import type { RPC } from "#src/worker_rpc.js";
import {
  initializeSharedObjectCounterpart,
  registerPromiseRPC,
  registerRPC,
  registerSharedObject,
  registerSharedObjectOwner,
  SharedObject,
  SharedObjectCounterpart,
} from "#src/worker_rpc.js";

const DEBUG_CHUNK_UPDATES = false;

export interface ChunkStateListener {
  (chunk: Chunk, oldState: ChunkState): void;
}

let nextMarkGeneration = 0;
export function getNextMarkGeneration() {
  return ++nextMarkGeneration;
}

export class Chunk implements Disposable {
  // Node properties used for eviction/promotion heaps and LRU linked lists.
  child0: Chunk | null = null;
  next0: Chunk | null = null;
  prev0: Chunk | null = null;
  child1: Chunk | null = null;
  next1: Chunk | null = null;
  prev1: Chunk | null = null;

  source: ChunkSource | null = null;

  key: string | null = null;

  private state_ = ChunkState.NEW;

  error: any = null;

  // Used by layers for marking chunks for various purposes.
  markGeneration = -1;

  /**
   * Specifies existing priority within priority tier.  Only meaningful if priorityTier in
   * CHUNK_ORDERED_PRIORITY_TIERS.  Higher numbers mean higher priority.
   */
  priority = 0;

  /**
   * Specifies updated priority within priority tier, not yet reflected in priority queue state.
   * Only meaningful if newPriorityTier in CHUNK_ORDERED_PRIORITY_TIERS.
   */
  newPriority = 0;

  priorityTier = ChunkPriorityTier.RECENT;

  /**
   * Specifies updated priority tier, not yet reflected in priority queue state.
   */
  newPriorityTier = ChunkPriorityTier.RECENT;

  private systemMemoryBytes_ = 0;
  private gpuMemoryBytes_ = 0;
  private downloadSlots_ = 1;
  isComputational = false;

  /**
   * Specifies lowest numeric state required by any request, if `prioritTier !==
   * ChunkPriorityTier.RECENT`, then this must be one of `GPU_MEMORY`, `SYSTEM_MEMORY`, or
   * `SYSTEM_MEMORY_WORKER`.
   */
  requestedState = ChunkState.NEW;

  newRequestedState = ChunkState.NEW;

  /**
   * Abort controller used to cancel the pending download.  Set to undefined except when state !==
   * DOWNLOADING.  This should not be accessed by code outside this module.
   */
  downloadAbortController: AbortController | undefined = undefined;

  /**
   * Set when the cached data was invalidated while the frontend held a copy,
   * which it keeps on display until refetched data replaces it.
   */
  staleOnFrontend = false;

  initialize(key: string) {
    this.key = key;
    this.staleOnFrontend = false;
    this.priority = Number.NEGATIVE_INFINITY;
    this.priorityTier = ChunkPriorityTier.RECENT;
    this.newPriority = Number.NEGATIVE_INFINITY;
    this.newPriorityTier = ChunkPriorityTier.RECENT;
    this.error = null;
    this.state = ChunkState.NEW;
    this.requestedState = ChunkState.NEW;
    this.newRequestedState = ChunkState.NEW;
  }

  /**
   * Sets this.priority{Tier,} to this.newPriority{Tier,}, and resets this.newPriorityTier to
   * ChunkPriorityTier.RECENT.
   *
   * This does not actually update any queues to reflect this change.
   */
  updatePriorityProperties() {
    this.priorityTier = this.newPriorityTier;
    this.priority = this.newPriority;
    this.newPriorityTier = ChunkPriorityTier.RECENT;
    this.newPriority = Number.NEGATIVE_INFINITY;
    this.requestedState = this.newRequestedState;
    this.newRequestedState = ChunkState.NEW;
  }

  dispose() {
    this.source = null;
    this.error = null;
  }

  get chunkManager() {
    return (<ChunkSource>this.source).chunkManager;
  }

  get queueManager() {
    return (<ChunkSource>this.source).chunkManager.queueManager;
  }

  downloadFailed(error: any) {
    this.error = error;
    this.queueManager.updateChunkState(this, ChunkState.FAILED);
  }

  downloadSucceeded() {
    if (this.requestedState === ChunkState.SYSTEM_MEMORY) {
      this.queueManager.moveChunkToFrontend(this);
      this.queueManager.updateChunkState(this, ChunkState.SYSTEM_MEMORY);
    } else {
      this.queueManager.updateChunkState(this, ChunkState.SYSTEM_MEMORY_WORKER);
    }
  }

  freeSystemMemory() {}

  serialize(msg: any, _transfers: any[]) {
    msg.id = this.key;
    msg.source = (<ChunkSource>this.source).rpcId;
    msg.new = true;
  }

  toString() {
    return this.key;
  }

  set state(newState: ChunkState) {
    if (newState === this.state_) {
      return;
    }
    const oldState = this.state_;
    this.state_ = newState;
    this.source!.chunkStateChanged(this, oldState);
  }

  get state() {
    return this.state_;
  }

  set systemMemoryBytes(bytes: number) {
    updateChunkStatistics(this, -1);
    this.chunkManager.queueManager.adjustCapacitiesForChunk(this, false);
    this.systemMemoryBytes_ = bytes;
    this.chunkManager.queueManager.adjustCapacitiesForChunk(this, true);
    updateChunkStatistics(this, 1);
    this.chunkManager.queueManager.scheduleUpdate();
  }

  get systemMemoryBytes() {
    return this.systemMemoryBytes_;
  }

  set gpuMemoryBytes(bytes: number) {
    updateChunkStatistics(this, -1);
    this.chunkManager.queueManager.adjustCapacitiesForChunk(this, false);
    this.gpuMemoryBytes_ = bytes;
    this.chunkManager.queueManager.adjustCapacitiesForChunk(this, true);
    updateChunkStatistics(this, 1);
    this.chunkManager.queueManager.scheduleUpdate();
  }

  get gpuMemoryBytes() {
    return this.gpuMemoryBytes_;
  }

  get downloadSlots() {
    return this.downloadSlots_;
  }

  set downloadSlots(count: number) {
    if (count === this.downloadSlots_) return;
    updateChunkStatistics(this, -1);
    this.chunkManager.queueManager.adjustCapacitiesForChunk(this, false);
    this.downloadSlots_ = count;
    this.chunkManager.queueManager.adjustCapacitiesForChunk(this, true);
    updateChunkStatistics(this, 1);
    this.chunkManager.queueManager.scheduleUpdate();
  }

  registerListener(listener: ChunkStateListener) {
    if (!this.source) {
      return false;
    }
    return this.source.registerChunkListener(this.key!, listener);
  }

  unregisterListener(listener: ChunkStateListener) {
    if (!this.source) {
      return false;
    }
    return this.source.unregisterChunkListener(this.key!, listener);
  }

  static priorityLess(a: Chunk, b: Chunk) {
    return a.priority < b.priority;
  }

  static priorityGreater(a: Chunk, b: Chunk) {
    return a.priority > b.priority;
  }
}

export interface ChunkConstructor<T extends Chunk> {
  new (): T;
}

const numSourceQueueLevels = 2;

/**
 * Base class inherited by both ChunkSource, for implementing the backend part of chunk sources that
 * also have a frontend-part, as well as other chunk sources, such as the GenericFileSource, that
 * has only a backend part.
 */
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class ChunkSourceBase extends SharedObject {
  private listeners_ = new Map<string, ChunkStateListener[]>();
  chunks: Map<string, Chunk> = new Map<string, Chunk>();
  freeChunks: Chunk[] = new Array<Chunk>();
  statistics = new Float64Array(numChunkStatistics);

  /**
   * sourceQueueLevel must be greater than the sourceQueueLevel of any ChunkSource whose download
   * method depends on chunks from this source.  A normal ChunkSource with no other dependencies
   * should have a level of 0.
   */
  sourceQueueLevel = 0;

  /**
   * Host this source downloads from, which limits how many of its chunks download at once.  Set
   * by the ChunkQueueManager; see `ChunkQueueManager.getSourceDownloadHost`.
   */
  downloadHost: DownloadHost | undefined = undefined;

  constructor(public chunkManager: Borrowed<ChunkManager>) {
    super();
    chunkManager.queueManager.sources.add(this);
  }

  disposed() {
    this.chunkManager.queueManager.sources.delete(this);
    super.disposed();
  }

  getNewChunk_<T extends Chunk>(chunkType: ChunkConstructor<T>): T {
    const freeChunks = this.freeChunks;
    const freeChunksLength = freeChunks.length;
    if (freeChunksLength > 0) {
      const chunk = <T>freeChunks[freeChunksLength - 1];
      freeChunks.length = freeChunksLength - 1;
      chunk.source = this;
      return chunk;
    }
    const chunk = new chunkType();
    chunk.source = this;
    return chunk;
  }

  /**
   * Adds the specified chunk to the chunk cache.
   *
   * If the chunk cache was previously empty, also call this.addRef() to increment the reference
   * count.
   */
  addChunk(chunk: Chunk) {
    const { chunks } = this;
    if (chunks.size === 0) {
      this.addRef();
    }
    chunks.set(chunk.key!, chunk);
    updateChunkStatistics(chunk, 1);
  }

  /**
   * Remove the specified chunk from the chunk cache.
   *
   * If the chunk cache becomes empty, also call this.dispose() to decrement the reference count.
   */
  removeChunk(chunk: Chunk) {
    const { chunks, freeChunks } = this;
    chunks.delete(chunk.key!);
    chunk.dispose();
    freeChunks[freeChunks.length] = chunk;
    if (chunks.size === 0) {
      this.dispose();
    }
  }

  registerChunkListener(key: string, listener: ChunkStateListener) {
    if (!this.listeners_.has(key)) {
      this.listeners_.set(key, [listener]);
    } else {
      this.listeners_.get(key)!.push(listener);
    }
    return true;
  }

  unregisterChunkListener(key: string, listener: ChunkStateListener) {
    if (!this.listeners_.has(key)) {
      return false;
    }
    const keyListeners = this.listeners_.get(key)!;
    const idx = keyListeners.indexOf(listener);
    if (idx < 0) {
      return false;
    }
    keyListeners.splice(idx, 1);
    if (keyListeners.length === 0) {
      this.listeners_.delete(key);
    }
    return true;
  }

  chunkStateChanged(chunk: Chunk, oldState: ChunkState) {
    const { key } = chunk;
    if (key === null) return;
    const listeners = this.listeners_.get(key);
    if (listeners === undefined) return;
    for (const listener of listeners.slice()) {
      listener(chunk, oldState);
    }
  }
}

function updateChunkStatistics(chunk: Chunk, sign: number) {
  const { statistics } = chunk.source!;
  const { systemMemoryBytes, gpuMemoryBytes } = chunk;
  const index = getChunkStateStatisticIndex(chunk.state, chunk.priorityTier);
  statistics[
    index * numChunkMemoryStatistics + ChunkMemoryStatistics.numChunks
  ] += sign;
  statistics[
    index * numChunkMemoryStatistics + ChunkMemoryStatistics.systemMemoryBytes
  ] += sign * systemMemoryBytes;
  statistics[
    index * numChunkMemoryStatistics + ChunkMemoryStatistics.gpuMemoryBytes
  ] += sign * gpuMemoryBytes;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export interface ChunkSourceBase {
  /**
   * Begin downloading the specified the chunk.  The returned promise should resolve when the
   * downloaded data has been successfully decoded and stored in the chunk, or rejected if the
   * download or decoding fails.
   *
   * Note: This method must be defined by subclasses.
   *
   * @param chunk Chunk to download.
   * @param signal Used to abort download.
   *
   * TODO(jbms): Move this back to the class definition above and declare this abstract once mixins
   * are compatible with abstract classes.
   */
  download(chunk: Chunk, signal: AbortSignal): Promise<void>;
}

export class ChunkSource extends ChunkSourceBase {
  constructor(rpc: RPC, options: any) {
    // No need to add a reference, since the owner counterpart will hold a reference to the owner
    // counterpart of chunkManager.
    const chunkManager = <ChunkManager>rpc.get(options.chunkManager);
    super(chunkManager);
    initializeSharedObjectCounterpart(this, rpc, options);
  }
}

function startChunkDownload(chunk: Chunk) {
  const downloadAbortController = (chunk.downloadAbortController =
    new AbortController());
  const { signal } = downloadAbortController;
  const source = chunk.source!;
  const { queueManager } = source.chunkManager;
  let fetched = false;
  observeFetchesWithSignal(signal, (url) => {
    if (chunk.downloadAbortController !== downloadAbortController) {
      return undefined;
    }
    if (!fetched) {
      fetched = true;
      queueManager.noteSourceFetch(source, url);
    }
    return getFetchPriorityForTier(chunk.priorityTier);
  });
  const startTime = Date.now();
  source.download(chunk, signal).then(
    () => {
      if (chunk.downloadAbortController === downloadAbortController) {
        chunk.downloadAbortController = undefined;
        if (!fetched) {
          queueManager.noteSourceDownloadWithoutFetch(source);
        }
        const endTime = Date.now();
        const { statistics } = chunk.source!;
        statistics[
          getChunkDownloadStatisticIndex(ChunkDownloadStatistics.totalTime)
        ] += endTime - startTime;
        ++statistics[
          getChunkDownloadStatisticIndex(ChunkDownloadStatistics.totalChunks)
        ];
        chunk.downloadSucceeded();
      }
    },
    (error: any) => {
      if (chunk.downloadAbortController === downloadAbortController) {
        chunk.downloadAbortController = undefined;
        chunk.downloadFailed(error);
        console.log(`Error retrieving chunk ${chunk}: ${error}`);
      }
    },
  );
}

function cancelChunkDownload(chunk: Chunk) {
  const controller = chunk.downloadAbortController!;
  chunk.downloadAbortController = undefined;
  controller.abort(new DOMException("chunk download cancelled", "AbortError"));
}

class ChunkPriorityQueue {
  /**
   * Heap roots for VISIBLE and PREFETCH priority tiers.
   */
  private heapRoots: (Chunk | null)[] = [null, null];

  /**
   * Head node for RECENT linked list.
   */
  private recentHead = new Chunk();
  constructor(
    private heapOperations: PairingHeapOperations<Chunk>,
    private linkedListOperations: LinkedListOperations<Chunk>,
  ) {
    linkedListOperations.initializeHead(this.recentHead);
  }

  add(chunk: Chunk) {
    const priorityTier = chunk.priorityTier;
    if (priorityTier === ChunkPriorityTier.RECENT) {
      this.linkedListOperations.insertAfter(this.recentHead, chunk);
    } else {
      const { heapRoots } = this;
      heapRoots[priorityTier] = this.heapOperations.meld(
        heapRoots[priorityTier],
        chunk,
      );
    }
  }

  *candidates(): Iterator<Chunk> {
    if (this.heapOperations.compare === Chunk.priorityLess) {
      // Start with least-recently used RECENT chunk.
      const { linkedListOperations, recentHead } = this;
      while (true) {
        const chunk = linkedListOperations.back(recentHead);
        if (chunk == null) {
          break;
        }
        yield chunk;
      }
      const { heapRoots } = this;
      for (
        let tier = ChunkPriorityTier.LAST_ORDERED_TIER;
        tier >= ChunkPriorityTier.FIRST_ORDERED_TIER;
        --tier
      ) {
        while (true) {
          const root = heapRoots[tier];
          if (root == null) {
            break;
          }
          yield root;
        }
      }
    } else {
      const heapRoots = this.heapRoots;
      for (
        let tier = ChunkPriorityTier.FIRST_ORDERED_TIER;
        tier <= ChunkPriorityTier.LAST_ORDERED_TIER;
        ++tier
      ) {
        while (true) {
          const root = heapRoots[tier];
          if (root == null) {
            break;
          }
          yield root;
        }
      }
      const { linkedListOperations, recentHead } = this;
      while (true) {
        const chunk = linkedListOperations.front(recentHead);
        if (chunk == null) {
          break;
        }
        yield chunk;
      }
    }
  }

  /**
   * Deletes a chunk from this priority queue.
   * @param chunk The chunk to delete from the priority queue.
   */
  delete(chunk: Chunk) {
    const priorityTier = chunk.priorityTier;
    if (priorityTier === ChunkPriorityTier.RECENT) {
      this.linkedListOperations.pop(chunk);
    } else {
      const heapRoots = this.heapRoots;
      heapRoots[priorityTier] = this.heapOperations.remove(
        <Chunk>heapRoots[priorityTier],
        chunk,
      );
    }
  }
}

const linkedList0 = makeLinkedListOperations({ next: "next0", prev: "prev0" });
const linkedList1 = makeLinkedListOperations({ next: "next1", prev: "prev1" });

function makeChunkPriorityQueue0(compare: ComparisonFunction<Chunk>) {
  return new ChunkPriorityQueue(
    makePairingHeapOperations({
      compare,
      child: "child0",
      next: "next0",
      prev: "prev0",
    }),
    linkedList0,
  );
}

function makeChunkPriorityQueue1(compare: ComparisonFunction<Chunk>) {
  return new ChunkPriorityQueue(
    makePairingHeapOperations({
      compare,
      child: "child1",
      next: "next1",
      prev: "prev1",
    }),
    linkedList1,
  );
}

/**
 * Priority queue that reports when it becomes empty or non-empty.
 */
class TrackedChunkPriorityQueue extends ChunkPriorityQueue {
  size = 0;
  constructor(
    heapOperations: PairingHeapOperations<Chunk>,
    linkedListOperations: LinkedListOperations<Chunk>,
    private onEmptyChanged: (empty: boolean) => void,
  ) {
    super(heapOperations, linkedListOperations);
  }

  add(chunk: Chunk) {
    super.add(chunk);
    if (this.size++ === 0) this.onEmptyChanged(false);
  }

  delete(chunk: Chunk) {
    super.delete(chunk);
    if (--this.size === 0) this.onEmptyChanged(true);
  }
}

const queue1HeapOperations = makePairingHeapOperations({
  compare: Chunk.priorityGreater,
  child: "child1",
  next: "next1",
  prev: "prev1",
});

/**
 * Compares chunks of any priority tier: true if `a` has higher priority than `b`.
 */
function chunkPriorityGreater(a: Chunk, b: Chunk) {
  return (
    a.priorityTier < b.priorityTier ||
    (a.priorityTier === b.priorityTier && a.priority > b.priority)
  );
}

export enum DownloadHostKind {
  /** A network host, identified by its origin. */
  NETWORK = 0,
  /**
   * Stands in for the host of a source until its first download shows where it downloads from.
   * One download at a time, so that many new sources on the same host can't flood it before
   * their host is known.
   */
  PENDING = 1,
  /** Shared by sources whose downloads make no observed requests: no per-host limit. */
  NONE = 2,
}

/**
 * Downloads from one host: the chunks queued for download, for each sourceQueueLevel, and the
 * chunks downloading.
 */
export class DownloadHost {
  queued: TrackedChunkPriorityQueue[];
  downloading = new Set<Chunk>();

  constructor(
    public kind: DownloadHostKind,
    public key: string | undefined,
    public protocol: HostProtocol,
    activeHosts: Set<DownloadHost>[],
  ) {
    this.queued = activeHosts.map(
      (active) =>
        new TrackedChunkPriorityQueue(
          queue1HeapOperations,
          linkedList1,
          (empty) => {
            if (empty) {
              active.delete(this);
            } else {
              active.add(this);
            }
          },
        ),
    );
  }

  /**
   * Maximum number of chunks downloading at once from this host.
   */
  getLimit(overallLimit: number) {
    switch (this.kind) {
      case DownloadHostKind.NONE:
        return overallLimit;
      case DownloadHostKind.PENDING:
        return Math.min(1, overallLimit);
      default:
        return getHostDownloadLimit(this.protocol, overallLimit);
    }
  }

  /**
   * Returns the downloading chunk to cancel to start `chunk` on this host when it is at its limit:
   * the lowest-priority chunk at the same sourceQueueLevel, if it is in a lower priority tier than
   * `chunk`.  Chunks in the same tier are never cancelled for each other, since their priorities
   * change continuously as the view moves.
   */
  getPreemptionCandidate(chunk: Chunk, sourceQueueLevel: number) {
    let lowest: Chunk | undefined;
    for (const other of this.downloading) {
      if (other.source!.sourceQueueLevel !== sourceQueueLevel) continue;
      if (lowest === undefined || chunkPriorityGreater(lowest, other)) {
        lowest = other;
      }
    }
    if (lowest !== undefined && lowest.priorityTier > chunk.priorityTier) {
      return lowest;
    }
    return undefined;
  }

  toString() {
    return `${this.key ?? DownloadHostKind[this.kind]}: ${this.downloading.size}`;
  }
}

function tryToFreeCapacity(
  size: number,
  capacity: AvailableCapacity,
  priorityTier: ChunkPriorityTier,
  priority: number,
  evictionCandidates: Iterator<Chunk>,
  evict: (chunk: Chunk) => void,
) {
  while (capacity.availableItems < 1 || capacity.availableSize < size) {
    const evictionCandidate = evictionCandidates.next().value;
    if (evictionCandidate === undefined) {
      // No eviction candidates available, promotions are done.
      return false;
    }
    const evictionTier = evictionCandidate.priorityTier;
    if (
      evictionTier < priorityTier ||
      (evictionTier === priorityTier && evictionCandidate.priority >= priority)
    ) {
      // Lowest priority eviction candidate has priority >= highest
      // priority promotion candidate.  No more promotions are
      // possible.
      return false;
    }
    evict(evictionCandidate);
  }
  return true;
}

class AvailableCapacity extends RefCounted {
  currentSize = 0;
  currentItems = 0;

  capacityChanged = new NullarySignal();

  constructor(
    public itemLimit: Borrowed<SharedWatchableValue<number>>,
    public sizeLimit: Borrowed<SharedWatchableValue<number>>,
  ) {
    super();
    this.registerDisposer(itemLimit.changed.add(this.capacityChanged.dispatch));
    this.registerDisposer(sizeLimit.changed.add(this.capacityChanged.dispatch));
  }

  /**
   * Adjust available capacity by the specified amounts.
   */
  adjust(items: number, size: number) {
    this.currentItems -= items;
    this.currentSize -= size;
  }

  get availableSize() {
    return this.sizeLimit.value - this.currentSize;
  }
  get availableItems() {
    return this.itemLimit.value - this.currentItems;
  }

  toString() {
    return (
      `bytes=${this.currentSize}/${this.sizeLimit.value},` +
      `items=${this.currentItems}/${this.itemLimit.value}`
    );
  }
}

@registerSharedObject(CHUNK_QUEUE_MANAGER_RPC_ID)
export class ChunkQueueManager extends SharedObjectCounterpart {
  gpuMemoryCapacity: AvailableCapacity;
  systemMemoryCapacity: AvailableCapacity;

  /**
   * Download capacity for each sourceQueueLevel.
   */
  downloadCapacity: AvailableCapacity[];
  computeCapacity: AvailableCapacity;

  enablePrefetch: SharedWatchableValue<boolean>;

  /**
   * Set of chunk sources associated with this queue manager.
   */
  sources = new Set<Borrowed<ChunkSource>>();

  /**
   * Hosts with chunks in QUEUED state pending download, for each sourceQueueLevel.  Each host
   * holds its own queue of those chunks.
   */
  private activeDownloadHosts = Array.from(
    { length: numSourceQueueLevels },
    () => new Set<DownloadHost>(),
  );

  /**
   * Network hosts, by origin.
   */
  private downloadHosts = new Map<string, DownloadHost>();

  private noDownloadHost = new DownloadHost(
    DownloadHostKind.NONE,
    undefined,
    HostProtocol.UNKNOWN,
    this.activeDownloadHosts,
  );

  /**
   * Contains all chunks in QUEUED state pending compute.
   */
  private queuedComputePromotionQueue = makeChunkPriorityQueue1(
    Chunk.priorityGreater,
  );

  /**
   * Contains all chunks in DOWNLOADING state, for each sourceQueueLevel.
   */
  private downloadEvictionQueue = [
    makeChunkPriorityQueue1(Chunk.priorityLess),
    makeChunkPriorityQueue1(Chunk.priorityLess),
  ];

  /**
   * Contains all chunks in COMPUTING state.
   */
  private computeEvictionQueue = makeChunkPriorityQueue1(Chunk.priorityLess);

  /**
   * Contains all chunks that take up memory (DOWNLOADING, SYSTEM_MEMORY,
   * GPU_MEMORY).
   */
  private systemMemoryEvictionQueue = makeChunkPriorityQueue0(
    Chunk.priorityLess,
  );

  /**
   * Contains all chunks in SYSTEM_MEMORY state not in RECENT priority tier.
   */
  private gpuMemoryPromotionQueue = makeChunkPriorityQueue1(
    Chunk.priorityGreater,
  );

  /**
   * Contains all chunks in GPU_MEMORY state.
   */
  private gpuMemoryEvictionQueue = makeChunkPriorityQueue1(Chunk.priorityLess);

  // Should be `number|null`, but marked `any` to work around @types/node being pulled in.
  private updatePending: any = null;

  gpuMemoryChanged = new NullarySignal();

  private numQueued = 0;
  private numFailed = 0;
  private gpuMemoryGeneration = 0;

  constructor(rpc: RPC, options: any) {
    super(rpc, options);
    const getCapacity = (capacity: any) => {
      const result = this.registerDisposer(
        new AvailableCapacity(
          rpc.get(capacity.itemLimit),
          rpc.get(capacity.sizeLimit),
        ),
      );
      result.capacityChanged.add(() => this.scheduleUpdate());
      return result;
    };
    this.gpuMemoryCapacity = getCapacity(options.gpuMemoryCapacity);
    this.systemMemoryCapacity = getCapacity(options.systemMemoryCapacity);
    this.enablePrefetch = rpc.get(options.enablePrefetch);
    this.downloadCapacity = [
      getCapacity(options.downloadCapacity),
      getCapacity(options.downloadCapacity),
    ];
    this.computeCapacity = getCapacity(options.computeCapacity);
    this.observeHostProtocols();
  }

  /**
   * Updates the protocol of hosts whose responses expose it (same-origin responses, and responses
   * with a `Timing-Allow-Origin` header).
   */
  private observeHostProtocols() {
    if (typeof PerformanceObserver === "undefined") return;
    const observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        const protocol = hostProtocolFromNextHopProtocol(
          (entry as PerformanceResourceTiming).nextHopProtocol ?? "",
        );
        if (protocol === HostProtocol.UNKNOWN) continue;
        const key = getDownloadHostKey(entry.name);
        if (key === undefined) continue;
        const host = this.getDownloadHost(key);
        if (host.protocol !== protocol) {
          host.protocol = protocol;
          this.scheduleUpdate();
        }
      }
    });
    try {
      observer.observe({ type: "resource" });
    } catch {
      return;
    }
    this.registerDisposer(() => observer.disconnect());
  }

  private getDownloadHost(key: string) {
    let host = this.downloadHosts.get(key);
    if (host === undefined) {
      host = new DownloadHost(
        DownloadHostKind.NETWORK,
        key,
        guessHostProtocol(key),
        this.activeDownloadHosts,
      );
      this.downloadHosts.set(key, host);
    }
    return host;
  }

  /**
   * Returns the host of `source`.  A source starts on a host of its own, of kind PENDING, until its
   * first download makes a request (`noteSourceFetch`) or completes without one
   * (`noteSourceDownloadWithoutFetch`).
   */
  getSourceDownloadHost(source: ChunkSourceBase) {
    let host = source.downloadHost;
    if (host === undefined) {
      host = source.downloadHost = new DownloadHost(
        DownloadHostKind.PENDING,
        undefined,
        HostProtocol.UNKNOWN,
        this.activeDownloadHosts,
      );
    }
    return host;
  }

  /**
   * Called for the first request of each chunk download.  Moves the source to the host of the
   * request if its host isn't known yet.  A source keeps the host of its first request, even if
   * it also downloads from other hosts.
   */
  noteSourceFetch(source: ChunkSourceBase, url: string) {
    if (this.getSourceDownloadHost(source).kind === DownloadHostKind.NETWORK) {
      return;
    }
    const key = getDownloadHostKey(url);
    if (key === undefined) return;
    this.setSourceDownloadHost(source, this.getDownloadHost(key));
  }

  /**
   * Called when a chunk download completes without making an observed request, e.g. a computed
   * chunk or one served from a cache.  A source whose host isn't known yet gets no per-host limit.
   */
  noteSourceDownloadWithoutFetch(source: ChunkSourceBase) {
    if (this.getSourceDownloadHost(source).kind === DownloadHostKind.PENDING) {
      this.setSourceDownloadHost(source, this.noDownloadHost);
    }
  }

  private setSourceDownloadHost(source: ChunkSourceBase, host: DownloadHost) {
    const oldHost = this.getSourceDownloadHost(source);
    if (oldHost === host) return;
    const level = source.sourceQueueLevel;
    const moved: Chunk[] = [];
    for (const chunk of source.chunks.values()) {
      if (chunk.isComputational) continue;
      if (chunk.state === ChunkState.QUEUED) {
        oldHost.queued[level].delete(chunk);
        moved.push(chunk);
      } else if (chunk.state === ChunkState.DOWNLOADING) {
        oldHost.downloading.delete(chunk);
        moved.push(chunk);
      }
    }
    source.downloadHost = host;
    for (const chunk of moved) {
      if (chunk.state === ChunkState.QUEUED) {
        host.queued[level].add(chunk);
      } else {
        host.downloading.add(chunk);
      }
    }
    this.scheduleUpdate();
  }

  scheduleUpdate() {
    if (this.updatePending === null) {
      this.updatePending = setTimeout(this.process.bind(this), 0);
    }
  }

  *chunkQueuesForChunk(chunk: Chunk) {
    switch (chunk.state) {
      case ChunkState.QUEUED:
        if (chunk.isComputational) {
          yield this.queuedComputePromotionQueue;
        } else {
          yield this.getSourceDownloadHost(chunk.source!).queued[
            chunk.source!.sourceQueueLevel
          ];
        }
        break;

      case ChunkState.DOWNLOADING:
        if (chunk.isComputational) {
          yield this.computeEvictionQueue;
        } else {
          yield this.downloadEvictionQueue[chunk.source!.sourceQueueLevel];
          yield this.systemMemoryEvictionQueue;
        }
        break;

      case ChunkState.SYSTEM_MEMORY_WORKER:
      case ChunkState.SYSTEM_MEMORY:
        yield this.systemMemoryEvictionQueue;
        if (chunk.requestedState === ChunkState.GPU_MEMORY) {
          yield this.gpuMemoryPromotionQueue;
        }
        break;

      case ChunkState.GPU_MEMORY:
        yield this.systemMemoryEvictionQueue;
        yield this.gpuMemoryEvictionQueue;
        break;
    }
  }

  adjustCapacitiesForChunk(chunk: Chunk, add: boolean) {
    const factor = add ? -1 : 1;
    switch (chunk.state) {
      case ChunkState.FAILED:
        this.numFailed -= factor;
        break;

      case ChunkState.QUEUED:
        this.numQueued -= factor;
        break;

      case ChunkState.DOWNLOADING:
        if (!chunk.isComputational) {
          const { downloading } = this.getSourceDownloadHost(chunk.source!);
          if (add) {
            downloading.add(chunk);
          } else {
            downloading.delete(chunk);
          }
        }
        (chunk.isComputational
          ? this.computeCapacity
          : this.downloadCapacity[chunk.source!.sourceQueueLevel]
        ).adjust(
          factor * chunk.downloadSlots,
          factor * chunk.systemMemoryBytes,
        );
        this.systemMemoryCapacity.adjust(
          factor,
          factor * chunk.systemMemoryBytes,
        );
        break;

      case ChunkState.SYSTEM_MEMORY:
      case ChunkState.SYSTEM_MEMORY_WORKER:
        this.systemMemoryCapacity.adjust(
          factor,
          factor * chunk.systemMemoryBytes,
        );
        break;

      case ChunkState.GPU_MEMORY:
        this.systemMemoryCapacity.adjust(
          factor,
          factor * chunk.systemMemoryBytes,
        );
        this.gpuMemoryCapacity.adjust(factor, factor * chunk.gpuMemoryBytes);
        break;
    }
  }

  private removeChunkFromQueues_(chunk: Chunk) {
    updateChunkStatistics(chunk, -1);
    for (const queue of this.chunkQueuesForChunk(chunk)) {
      queue.delete(chunk);
    }
  }

  // var freedChunks = 0;
  private addChunkToQueues_(chunk: Chunk) {
    if (
      chunk.state === ChunkState.QUEUED &&
      chunk.priorityTier === ChunkPriorityTier.RECENT
    ) {
      // Delete this chunk.
      const { source } = chunk;
      if (chunk.staleOnFrontend) {
        // Nothing will refetch it: drop the stale copy the frontend still holds.
        this.rpc!.invoke("Chunk.update", {
          id: chunk.key,
          state: ChunkState.EXPIRED,
          source: source!.rpcId,
        });
      }
      source!.removeChunk(chunk);
      this.adjustCapacitiesForChunk(chunk, false);
      return false;
    }
    updateChunkStatistics(chunk, 1);
    for (const queue of this.chunkQueuesForChunk(chunk)) {
      queue.add(chunk);
    }
    return true;
  }

  performChunkPriorityUpdate(chunk: Chunk) {
    if (
      chunk.priorityTier === chunk.newPriorityTier &&
      chunk.priority === chunk.newPriority
    ) {
      chunk.newPriorityTier = ChunkPriorityTier.RECENT;
      chunk.newPriority = Number.NEGATIVE_INFINITY;
      return;
    }
    if (DEBUG_CHUNK_UPDATES) {
      console.log(
        `${chunk}: changed priority ${chunk.priorityTier}:` +
          `${chunk.priority} -> ${chunk.newPriorityTier}:${chunk.newPriority}`,
      );
    }
    this.removeChunkFromQueues_(chunk);
    chunk.updatePriorityProperties();
    if (chunk.state === ChunkState.NEW) {
      chunk.state = ChunkState.QUEUED;
      this.adjustCapacitiesForChunk(chunk, true);
    }
    this.addChunkToQueues_(chunk);
  }

  updateChunkState(chunk: Chunk, newState: ChunkState) {
    if (newState === chunk.state) {
      return;
    }
    if (DEBUG_CHUNK_UPDATES) {
      console.log(
        `${chunk}: changed state ${ChunkState[chunk.state]} -> ${
          ChunkState[newState]
        }`,
      );
    }
    this.adjustCapacitiesForChunk(chunk, false);
    this.removeChunkFromQueues_(chunk);
    chunk.state = newState;
    this.adjustCapacitiesForChunk(chunk, true);
    this.addChunkToQueues_(chunk);
    this.scheduleUpdate();
  }

  markRecentlyUsed(chunk: Chunk) {
    this.removeChunkFromQueues_(chunk);
    this.addChunkToQueues_(chunk);
  }

  private processGPUPromotions_() {
    const queueManager = this;
    function evictFromGPUMemory(chunk: Chunk) {
      queueManager.freeChunkGPUMemory(chunk);
      chunk.source!.chunkManager.queueManager.updateChunkState(
        chunk,
        ChunkState.SYSTEM_MEMORY,
      );
    }
    const promotionCandidates = this.gpuMemoryPromotionQueue.candidates();
    const evictionCandidates = this.gpuMemoryEvictionQueue.candidates();
    const capacity = this.gpuMemoryCapacity;
    while (true) {
      const promotionCandidate = promotionCandidates.next().value;
      if (promotionCandidate === undefined) {
        break;
      }
      const priorityTier = promotionCandidate.priorityTier;
      const priority = promotionCandidate.priority;
      if (
        !tryToFreeCapacity(
          promotionCandidate.gpuMemoryBytes,
          capacity,
          priorityTier,
          priority,
          evictionCandidates,
          evictFromGPUMemory,
        )
      ) {
        break;
      }
      this.copyChunkToGPU(promotionCandidate);
      this.updateChunkState(promotionCandidate, ChunkState.GPU_MEMORY);
    }
  }

  freeChunkGPUMemory(chunk: Chunk) {
    ++this.gpuMemoryGeneration;
    this.rpc!.invoke("Chunk.update", {
      id: chunk.key,
      state: ChunkState.SYSTEM_MEMORY,
      source: chunk.source!.rpcId,
    });
  }

  freeChunkSystemMemory(chunk: Chunk) {
    if (chunk.state === ChunkState.SYSTEM_MEMORY_WORKER) {
      chunk.freeSystemMemory();
    } else {
      this.rpc!.invoke("Chunk.update", {
        id: chunk.key,
        state: ChunkState.EXPIRED,
        source: chunk.source!.rpcId,
      });
    }
  }

  retrieveChunkData(chunk: Chunk) {
    return this.rpc!.promiseInvoke<TypedNumberArray>("Chunk.retrieve", {
      key: chunk.key!,
      source: chunk.source!.rpcId,
    });
  }

  copyChunkToGPU(chunk: Chunk) {
    ++this.gpuMemoryGeneration;
    const rpc = this.rpc!;
    if (chunk.state === ChunkState.SYSTEM_MEMORY) {
      rpc.invoke("Chunk.update", {
        id: chunk.key,
        source: chunk.source!.rpcId,
        state: ChunkState.GPU_MEMORY,
      });
    } else {
      const msg: any = {};
      const transfers: any[] = [];
      chunk.serialize(msg, transfers);
      msg.state = ChunkState.GPU_MEMORY;
      rpc.invoke("Chunk.update", msg, transfers);
    }
  }

  moveChunkToFrontend(chunk: Chunk) {
    chunk.staleOnFrontend = false;
    const rpc = this.rpc!;
    const msg: any = {};
    const transfers: any[] = [];
    chunk.serialize(msg, transfers);
    msg.state = ChunkState.SYSTEM_MEMORY;
    rpc.invoke("Chunk.update", msg, transfers);
  }

  private processQueuePromotions_() {
    const evict = (chunk: Chunk) => {
      switch (chunk.state) {
        case ChunkState.DOWNLOADING:
          cancelChunkDownload(chunk);
          break;
        case ChunkState.GPU_MEMORY:
          this.freeChunkGPUMemory(chunk);
        // fallthrough
        case ChunkState.SYSTEM_MEMORY_WORKER:
        case ChunkState.SYSTEM_MEMORY:
          this.freeChunkSystemMemory(chunk);
          break;
      }
      // Note: After calling this, chunk may no longer be valid.
      this.updateChunkState(chunk, ChunkState.QUEUED);
    };

    const promoteDownloads = (sourceQueueLevel: number) => {
      const capacity = this.downloadCapacity[sourceQueueLevel];
      const evictionCandidates =
        this.downloadEvictionQueue[sourceQueueLevel].candidates();
      const systemMemoryEvictionCandidates =
        this.systemMemoryEvictionQueue.candidates();
      const activeHosts = this.activeDownloadHosts[sourceQueueLevel];
      while (true) {
        // Highest-priority queued chunk whose host can start another download, possibly by
        // cancelling a lower-tier download from the same host.
        let best: Chunk | undefined;
        let preempt: Chunk | undefined;
        const overallLimit = capacity.itemLimit.value;
        for (const host of activeHosts) {
          const candidate: Chunk | undefined = host.queued[sourceQueueLevel]
            .candidates()
            .next().value;
          if (candidate === undefined) continue;
          if (best !== undefined && !chunkPriorityGreater(candidate, best)) {
            continue;
          }
          let hostPreempt: Chunk | undefined;
          if (host.downloading.size >= host.getLimit(overallLimit)) {
            hostPreempt = host.getPreemptionCandidate(
              candidate,
              sourceQueueLevel,
            );
            if (hostPreempt === undefined) continue;
          }
          best = candidate;
          preempt = hostPreempt;
        }
        if (best === undefined) return;
        const { priorityTier, priority } = best;
        if (preempt !== undefined) {
          evict(preempt);
        }
        const size = 0; /* unknown size, since it hasn't been downloaded yet. */
        if (
          !tryToFreeCapacity(
            size,
            capacity,
            priorityTier,
            priority,
            evictionCandidates,
            evict,
          ) ||
          !tryToFreeCapacity(
            size,
            this.systemMemoryCapacity,
            priorityTier,
            priority,
            systemMemoryEvictionCandidates,
            evict,
          )
        ) {
          return;
        }
        this.updateChunkState(best, ChunkState.DOWNLOADING);
        startChunkDownload(best);
      }
    };

    const promotionLambda = (
      promotionCandidates: Iterator<Chunk>,
      evictionCandidates: Iterator<Chunk>,
      capacity: AvailableCapacity,
    ) => {
      const systemMemoryEvictionCandidates =
        this.systemMemoryEvictionQueue.candidates();
      const systemMemoryCapacity = this.systemMemoryCapacity;
      while (true) {
        const promotionCandidateResult = promotionCandidates.next();
        if (promotionCandidateResult.done) {
          return;
        }
        const promotionCandidate = promotionCandidateResult.value;
        const size = 0; /* unknown size, since it hasn't been downloaded yet. */
        const priorityTier = promotionCandidate.priorityTier;
        const priority = promotionCandidate.priority;
        // console.log("Download capacity: " + downloadCapacity);
        if (
          !tryToFreeCapacity(
            size,
            capacity,
            priorityTier,
            priority,
            evictionCandidates,
            evict,
          )
        ) {
          return;
        }
        if (
          !tryToFreeCapacity(
            size,
            systemMemoryCapacity,
            priorityTier,
            priority,
            systemMemoryEvictionCandidates,
            evict,
          )
        ) {
          return;
        }
        this.updateChunkState(promotionCandidate, ChunkState.DOWNLOADING);
        startChunkDownload(promotionCandidate);
      }
    };

    for (
      let sourceQueueLevel = 0;
      sourceQueueLevel < numSourceQueueLevels;
      ++sourceQueueLevel
    ) {
      promoteDownloads(sourceQueueLevel);
    }
    promotionLambda(
      this.queuedComputePromotionQueue.candidates(),
      this.computeEvictionQueue.candidates(),
      this.computeCapacity,
    );
  }

  process() {
    if (!this.updatePending) {
      return;
    }
    this.updatePending = null;
    const gpuMemoryGeneration = this.gpuMemoryGeneration;
    this.processGPUPromotions_();
    this.processQueuePromotions_();
    this.logStatistics();
    if (this.gpuMemoryGeneration !== gpuMemoryGeneration) {
      this.gpuMemoryChanged.dispatch();
    }
  }

  logStatistics() {
    if (DEBUG_CHUNK_UPDATES) {
      console.log(
        `[Chunk status] QUEUED: ${this.numQueued}, FAILED: ` +
          `${this.numFailed}, DOWNLOAD: ${this.downloadCapacity}, ` +
          `MEM: ${this.systemMemoryCapacity}, GPU: ${this.gpuMemoryCapacity}`,
      );
    }
  }

  invalidateCachedChunks(source: ChunkSource, keys: string[]) {
    for (const key of keys) {
      const chunk = source.chunks.get(key);
      if (!chunk) continue;
      switch (chunk.state) {
        case ChunkState.GPU_MEMORY:
        case ChunkState.SYSTEM_MEMORY:
          chunk.staleOnFrontend = true;
          break;
        case ChunkState.DOWNLOADING:
          cancelChunkDownload(chunk);
          break;
        case ChunkState.SYSTEM_MEMORY_WORKER:
          chunk.freeSystemMemory();
          break;
      }
      // Note: After calling this, chunk may no longer be valid.
      this.updateChunkState(chunk, ChunkState.QUEUED);
    }
  }

  invalidateSourceCache(source: ChunkSource) {
    this.invalidateCachedChunks(source, [...source.chunks.keys()]);
    this.rpc!.invoke("Chunk.update", { source: source.rpcId });
    this.scheduleUpdate();
  }
}

export class ChunkRenderLayerBackend
  extends SharedObjectCounterpart
  implements LayerChunkProgressInfo
{
  chunkManagerGeneration = -1;

  numVisibleChunksNeeded = 0;
  numVisibleChunksAvailable = 0;
  numPrefetchChunksNeeded = 0;
  numPrefetchChunksAvailable = 0;
}

const LAYER_CHUNK_STATISTICS_INTERVAL = 200;

@registerSharedObject(CHUNK_MANAGER_RPC_ID)
export class ChunkManager extends SharedObjectCounterpart {
  queueManager: ChunkQueueManager;

  /**
   * Array of chunks within each existing priority tier.
   */
  private existingTierChunks: Chunk[][] = [];

  /**
   * Array of chunks whose new priorities have not yet been reflected in the
   * queue states.
   */
  private newTierChunks: Chunk[] = [];

  // Should be `number|null`, but marked `any` to workaround `@types/node` being pulled in.
  private updatePending: any = null;

  recomputeChunkPriorities = new NullarySignal();

  /**
   * Dispatched immediately after recomputeChunkPriorities is dispatched.
   * This signal should be used for handlers that depend on the result of another handler.
   */
  recomputeChunkPrioritiesLate = new NullarySignal();

  memoize = new StringMemoize();

  layers: ChunkRenderLayerBackend[] = [];

  private sendLayerChunkStatistics = this.registerCancellable(
    throttle(() => {
      this.rpc!.invoke(CHUNK_LAYER_STATISTICS_RPC_ID, {
        id: this.rpcId,
        layers: this.layers.map((layer) => ({
          id: layer.rpcId,
          numVisibleChunksAvailable: layer.numVisibleChunksAvailable,
          numVisibleChunksNeeded: layer.numVisibleChunksNeeded,
          numPrefetchChunksAvailable: layer.numPrefetchChunksAvailable,
          numPrefetchChunksNeeded: layer.numPrefetchChunksNeeded,
        })),
      });
    }, LAYER_CHUNK_STATISTICS_INTERVAL),
  );

  constructor(rpc: RPC, options: any) {
    super(rpc, options);
    this.queueManager = (<ChunkQueueManager>(
      rpc.get(options.chunkQueueManager)
    )).addRef();

    // Update chunk priorities periodically after GPU memory changes to ensure layer chunk
    // statistics are updated.
    this.registerDisposer(
      this.queueManager.gpuMemoryChanged.add(
        this.registerCancellable(
          throttle(
            () => this.scheduleUpdateChunkPriorities(),
            LAYER_CHUNK_STATISTICS_INTERVAL,
            { leading: false, trailing: true },
          ),
        ),
      ),
    );

    for (
      let tier = ChunkPriorityTier.FIRST_TIER;
      tier <= ChunkPriorityTier.LAST_TIER;
      ++tier
    ) {
      if (tier === ChunkPriorityTier.RECENT) {
        continue;
      }
      this.existingTierChunks[tier] = [];
    }
  }

  scheduleUpdateChunkPriorities() {
    if (this.updatePending === null) {
      this.updatePending = setTimeout(
        this.recomputeChunkPriorities_.bind(this),
        0,
      );
    }
  }

  registerLayer(layer: ChunkRenderLayerBackend) {
    const generation = this.recomputeChunkPriorities.count;
    if (layer.chunkManagerGeneration !== generation) {
      layer.chunkManagerGeneration = generation;
      this.layers.push(layer);
      layer.numVisibleChunksAvailable = 0;
      layer.numVisibleChunksNeeded = 0;
      layer.numPrefetchChunksAvailable = 0;
      layer.numPrefetchChunksNeeded = 0;
    }
  }

  private recomputeChunkPriorities_() {
    this.updatePending = null;
    this.layers.length = 0;
    this.recomputeChunkPriorities.dispatch();
    this.recomputeChunkPrioritiesLate.dispatch();
    this.updateQueueState([
      ChunkPriorityTier.VISIBLE,
      ChunkPriorityTier.PREFETCH,
    ]);
    this.sendLayerChunkStatistics();
  }

  /**
   * @param chunk
   * @param tier New priority tier.  Must not equal ChunkPriorityTier.RECENT.
   * @param priority Priority within tier.
   * @param requestedState Indicates requested chunk state.
   */
  requestChunk(
    chunk: Chunk,
    tier: ChunkPriorityTier,
    priority: number,
    requestedState: ChunkState = ChunkState.GPU_MEMORY,
  ) {
    if (Number.isNaN(priority)) {
      return;
    }
    if (tier === ChunkPriorityTier.RECENT) {
      throw new Error("Not going to request a chunk with the RECENT tier");
    }
    chunk.newRequestedState = Math.min(chunk.newRequestedState, requestedState);
    if (chunk.newPriorityTier === ChunkPriorityTier.RECENT) {
      this.newTierChunks.push(chunk);
    }
    const newPriorityTier = chunk.newPriorityTier;
    if (
      tier < newPriorityTier ||
      (tier === newPriorityTier && priority > chunk.newPriority)
    ) {
      chunk.newPriorityTier = tier;
      chunk.newPriority = priority;
    }
  }

  /**
   * Update queue state to reflect updated contents of the specified priority tiers.  Existing
   * chunks within those tiers not present in this.newTierChunks will be moved to the RECENT tier
   * (and removed if in the QUEUED state).
   */
  updateQueueState(tiers: ChunkPriorityTier[]) {
    const existingTierChunks = this.existingTierChunks;
    const queueManager = this.queueManager;
    for (const tier of tiers) {
      const chunks = existingTierChunks[tier];
      if (DEBUG_CHUNK_UPDATES) {
        console.log(
          `existingTierChunks[${ChunkPriorityTier[tier]}].length=${chunks.length}`,
        );
      }
      for (const chunk of chunks) {
        if (chunk.newPriorityTier === ChunkPriorityTier.RECENT) {
          // Downgrade the priority of this chunk.
          queueManager.performChunkPriorityUpdate(chunk);
        }
      }
      chunks.length = 0;
    }
    const newTierChunks = this.newTierChunks;
    for (const chunk of newTierChunks) {
      queueManager.performChunkPriorityUpdate(chunk);
      existingTierChunks[chunk.priorityTier].push(chunk);
    }
    if (DEBUG_CHUNK_UPDATES) {
      console.log(
        `updateQueueState: newTierChunks.length = ${newTierChunks.length}`,
      );
    }
    newTierChunks.length = 0;
    this.queueManager.scheduleUpdate();
  }
}

/**
 * Mixin for adding a `parameters` member to a ChunkSource, and for registering the shared object
 * type based on the `RPC_ID` member of the Parameters class.
 */
export function WithParameters<
  Parameters,
  TBase extends { new (...args: any[]): SharedObject },
>(
  Base: TBase,
  parametersConstructor: ChunkSourceParametersConstructor<Parameters>,
) {
  @registerSharedObjectOwner(parametersConstructor.RPC_ID)
  class C extends Base {
    parameters: Parameters;
    constructor(...args: any[]) {
      super(...args);
      const options = args[1];
      this.parameters = options.parameters;
    }
  }
  return C;
}

/**
 * Interface that represents shared objects that request chunks from a ChunkManager.
 */
export interface ChunkRequester extends SharedObject {
  chunkManager: ChunkManager;
}

/**
 * Mixin that adds a chunkManager property initialized from the RPC-supplied options.
 *
 * The resultant class implements `ChunkRequester`.
 */
export function withChunkManager<
  T extends { new (...args: any[]): SharedObject },
>(Base: T) {
  return class extends Base implements ChunkRequester {
    chunkManager: ChunkManager;
    constructor(...args: any[]) {
      super(...args);
      const rpc: RPC = args[0];
      const options = args[1];
      // We don't increment the reference count, because our owner owns a reference to the
      // ChunkManager.
      this.chunkManager = <ChunkManager>rpc.get(options.chunkManager);
    }
  };
}

registerRPC(CHUNK_SOURCE_INVALIDATE_RPC_ID, function (x) {
  const source = <ChunkSource>this.get(x.id);
  source.chunkManager.queueManager.invalidateSourceCache(source);
});

registerRPC(CHUNK_SOURCE_INVALIDATE_CHUNKS_RPC_ID, function (x) {
  const source = <ChunkSource>this.get(x.id);
  source.chunkManager.queueManager.invalidateCachedChunks(source, x.keys);
  source.chunkManager.queueManager.scheduleUpdate();
});

registerPromiseRPC(
  REQUEST_CHUNK_STATISTICS_RPC_ID,
  function (x: { queue: number }) {
    const queue = this.get(x.queue) as ChunkQueueManager;
    const results = new Map<number, Float64Array>();
    for (const source of queue.sources) {
      results.set(source.rpcId!, source.statistics);
    }
    return Promise.resolve({ value: results });
  },
);
