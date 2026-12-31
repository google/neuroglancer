import { describe, it, expect } from "vitest";
import type { CodecChainSpec } from "#src/datasource/zarr/codec/index.js";
import {
  CodecKind,
  codecChainSupportsWriting,
} from "#src/datasource/zarr/codec/index.js";

function codecChain(
  bytesToBytes: string[],
  sourceDataType = "uint8",
): CodecChainSpec {
  return {
    [CodecKind.arrayToArray]: [],
    [CodecKind.arrayToBytes]: {
      name: "bytes",
      kind: CodecKind.arrayToBytes,
      configuration: {},
    },
    [CodecKind.bytesToBytes]: bytesToBytes.map((name) => ({
      name,
      kind: CodecKind.bytesToBytes,
      configuration: {},
    })),
    arrayInfo: [{ sourceDataType, chunkShape: [1] }],
    layoutInfo: [],
    encodedSize: [],
  };
}

describe("codecChainSupportsWriting", () => {
  it.for([[], ["gzip"], ["zlib"], ["blosc"]])(
    "accepts the bytes -> bytes chain %j",
    (bytesToBytes) => {
      expect(codecChainSupportsWriting(codecChain(bytesToBytes))).toBe(true);
    },
  );

  it.for([["zstd"], ["crc32c"], ["gzip", "crc32c"]])(
    "rejects the bytes -> bytes chain %j, which has no encoder",
    (bytesToBytes) => {
      expect(codecChainSupportsWriting(codecChain(bytesToBytes))).toBe(false);
    },
  );

  it.for(["float16", "bfloat16", "float64"])(
    "rejects %s, which chunks hold converted",
    (sourceDataType) => {
      expect(codecChainSupportsWriting(codecChain([], sourceDataType))).toBe(
        false,
      );
    },
  );

  it("accepts int64, which chunks hold as its own bits", () => {
    expect(codecChainSupportsWriting(codecChain([], "int64"))).toBe(true);
  });

  it("rejects an array -> array codec", () => {
    const codecs = codecChain([]);
    codecs[CodecKind.arrayToArray].push({
      name: "transpose",
      kind: CodecKind.arrayToArray,
      configuration: {},
    });
    expect(codecChainSupportsWriting(codecs)).toBe(false);
  });
});
