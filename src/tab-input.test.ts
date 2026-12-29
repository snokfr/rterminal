// @vitest-environment node
import { describe, expect, it } from "vitest";
import { PendingInputBuffer } from "./tab-input";

describe("PendingInputBuffer", () => {
  it("joins buffered chunks in order and clears when taken", () => {
    const buffer = new PendingInputBuffer(10);
    expect(buffer.append("dir")).toBe(true);
    expect(buffer.append(" /w")).toBe(true);
    expect(buffer.take()).toBe("dir /w");
    expect(buffer.take()).toBe("");
  });

  it("rejects a chunk that would exceed the limit and keeps earlier data", () => {
    const buffer = new PendingInputBuffer(5);
    expect(buffer.append("abc")).toBe(true);
    expect(buffer.append("def")).toBe(false);
    expect(buffer.append("de")).toBe(true);
    expect(buffer.take()).toBe("abcde");
  });

  it("drops all buffered data on clear", () => {
    const buffer = new PendingInputBuffer(20);
    buffer.append("partial");
    buffer.clear();
    expect(buffer.take()).toBe("");
  });
});
