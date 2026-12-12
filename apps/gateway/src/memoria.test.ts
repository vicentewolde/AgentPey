import { describe, expect, it } from "vitest";

import { memoryLine, ppidFromStat, rssFromStatus, treeRss } from "./memoria.js";

describe("memory per app", () => {
  it("reads VmRSS and the parent pid, even with spaces and parentheses in the name", () => {
    expect(rssFromStatus("Name:\tnode\nVmRSS:\t  2048 kB\nThreads:\t7\n")).toBe(2048 * 1024);
    expect(rssFromStatus("Name:\tzombie\nState:\tZ\n")).toBeUndefined();
    expect(ppidFromStat("1234 (node (x) y) S 77 1234 1234 0 -1")).toBe(77);
  });

  it("sums a child's whole tree, not its siblings", () => {
    const procs = [
      { pid: 1, ppid: 0, rss: 10 }, { pid: 2, ppid: 1, rss: 5 }, { pid: 3, ppid: 2, rss: 100 },
      { pid: 4, ppid: 1, rss: 7 }, { pid: 5, ppid: 4, rss: 30 },
    ];
    expect(treeRss(2, procs)).toBe(105);
    expect(treeRss(4, procs)).toBe(37);
  });

  it("writes one line per check, in MB, and nothing when /proc is empty", () => {
    const MB = 1_048_576;
    const procs = [{ pid: 1, ppid: 0, rss: 80 * MB }, { pid: 2, ppid: 1, rss: 2 * MB }, { pid: 3, ppid: 2, rss: 640 * MB }, { pid: 4, ppid: 1, rss: 210 * MB }];
    expect(memoryLine(1, [{ name: "comercios", pid: 2 }, { name: "web", pid: 4 }, { name: "vitrinee", pid: undefined }], procs))
      .toBe("memoria MB: gateway=80 comercios=642 web=210 total=932");
    expect(memoryLine(1, [], [])).toBeUndefined();
  });
});
