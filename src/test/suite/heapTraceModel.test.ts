/*
 * Project: ESP-IDF VSCode Extension
 * Copyright 2026 Espressif Systems (Shanghai) CO LTD
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *    http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import * as assert from "assert";
import { createPinia, setActivePinia } from "pinia";
import {
  analyzeHeapTrace,
  buildHeapPlotTraces,
  detailMatchesHeapFilter,
  eventMatchesHeapFilter,
  CallerSymbol,
  filterHeapDetails,
  HeapDetailRow,
  HeapTraceEvent,
  HeapTraceInput,
  TOTAL_SERIES_NAME,
} from "../../views/tracing/heapTraceModel";
import { TraceType, useTracingStore } from "../../views/tracing/store";

const ALLOC = 1;
const FREE = 2;

function trace(events: HeapTraceEvent[]): HeapTraceInput {
  return {
    streams: { heap: { alloc: ALLOC, free: FREE } },
    events,
  };
}

suite("Heap trace model", () => {
  test("matches a free to its allocation and drops the leak", () => {
    const analysis = analyzeHeapTrace(
      trace([
        { id: ALLOC, ts: 1, addr: "0x1000", size: 16, ctx_name: "main" },
        { id: FREE, ts: 2, addr: "0x1000", ctx_name: "main" },
      ])
    );

    assert.strictEqual(analysis.leaks.length, 0);
    assert.strictEqual(analysis.summary.persistentBytes, 0);
    assert.strictEqual(analysis.summary.persistentCount, 0);
    assert.strictEqual(analysis.summary.transientCount, 1);
    assert.strictEqual(analysis.summary.totalBytes, 16);
    assert.strictEqual(analysis.summary.totalCount, 1);
    assert.deepStrictEqual(analysis.total.x, [1, 2]);
    assert.deepStrictEqual(analysis.total.y, [16, 0]);
    assert.strictEqual(analysis.details[1].kind, "free");
    assert.strictEqual(analysis.details[1].size, 16);
    assert.strictEqual(analysis.details[0].possibleLeak, false);
  });

  test("starts a new lifetime when an address is reused after free", () => {
    const analysis = analyzeHeapTrace(
      trace([
        { id: ALLOC, ts: 1, addr: "0x1000", size: 10, ctx_name: "main" },
        { id: FREE, ts: 2, addr: "0x1000", ctx_name: "main" },
        { id: ALLOC, ts: 3, addr: "0x1000", size: 20, ctx_name: "main" },
      ])
    );

    assert.strictEqual(analysis.leaks.length, 1);
    assert.strictEqual(analysis.leaks[0].size, 20);
    assert.strictEqual(analysis.leaks[0].timestamp, 3);
    assert.deepStrictEqual(analysis.total.y, [10, 0, 20]);
    assert.strictEqual(analysis.summary.persistentBytes, 20);
    assert.strictEqual(analysis.summary.totalBytes, 30);
  });

  test("keeps the older allocation leaked when its address is reused without a free", () => {
    const analysis = analyzeHeapTrace(
      trace([
        { id: ALLOC, ts: 1, addr: "0x1000", size: 5, ctx_name: "main" },
        { id: ALLOC, ts: 2, addr: "0x1000", size: 9, ctx_name: "main" },
        { id: FREE, ts: 3, addr: "0x1000", ctx_name: "main" },
      ])
    );

    assert.strictEqual(analysis.leaks.length, 1);
    assert.strictEqual(analysis.leaks[0].size, 5);
    assert.strictEqual(analysis.leaks[0].timestamp, 1);
    assert.deepStrictEqual(analysis.total.y, [5, 14, 5]);
    assert.strictEqual(analysis.summary.persistentBytes, 5);
  });

  test("applies a free to the context that allocated the block", () => {
    const analysis = analyzeHeapTrace(
      trace([
        { id: ALLOC, ts: 1, addr: "0x10", size: 8, ctx_name: "reader" },
        { id: FREE, ts: 2, addr: "0x10", size: 1, ctx_name: "writer" },
      ])
    );

    const reader = analysis.series.find(
      (series) => series.context === "reader"
    );
    const writer = analysis.series.find(
      (series) => series.context === "writer"
    );
    assert.deepStrictEqual(reader?.y, [8, 0]);
    assert.strictEqual(writer, undefined);
    assert.deepStrictEqual(analysis.total.y, [8, 0]);
    assert.strictEqual(analysis.details[1].context, "writer");
    assert.strictEqual(analysis.details[1].size, 8);
    assert.strictEqual(analysis.leaks.length, 0);
  });

  test("does not change running totals for an unmatched free", () => {
    const analysis = analyzeHeapTrace(
      trace([
        { id: ALLOC, ts: 1, addr: "0x10", size: 4, ctx_name: "main" },
        { id: FREE, ts: 2, addr: "0x99", size: 4, ctx_name: "main" },
      ])
    );

    assert.deepStrictEqual(analysis.total.y, [4]);
    assert.strictEqual(analysis.details.length, 2);
    assert.strictEqual(analysis.details[1].kind, "free");
    assert.strictEqual(analysis.details[1].possibleLeak, false);
    assert.strictEqual(analysis.leaks.length, 1);
    assert.strictEqual(analysis.summary.persistentBytes, 4);
  });

  test("sorts events by timestamp before building series", () => {
    const analysis = analyzeHeapTrace(
      trace([
        { id: ALLOC, ts: 3, addr: "0x2", size: 4, ctx_name: "main" },
        { id: ALLOC, ts: 1, addr: "0x1", size: 10, ctx_name: "main" },
      ])
    );

    assert.deepStrictEqual(analysis.total.x, [1, 3]);
    assert.deepStrictEqual(analysis.total.y, [10, 14]);
  });

  test("filters details to possible leaks", () => {
    const analysis = analyzeHeapTrace(
      trace([
        { id: ALLOC, ts: 1, addr: "0x1", size: 2, ctx_name: "main" },
        { id: FREE, ts: 2, addr: "0x1", ctx_name: "main" },
        { id: ALLOC, ts: 3, addr: "0x2", size: 6, ctx_name: "main" },
      ])
    );

    const leaks = filterHeapDetails(analysis.details, true);
    assert.strictEqual(leaks.length, 1);
    assert.strictEqual(leaks[0].address, "0x2");
    assert.strictEqual(filterHeapDetails(analysis.details, false).length, 3);
  });

  test("filters details by the top function, its location, or its address", () => {
    const rows: HeapDetailRow[] = [
      detailRow({
        index: 0,
        callers: ["0x1000"],
        possibleLeak: true,
      }),
      detailRow({
        index: 1,
        address: "0x2",
        callers: ["0x2000"],
        possibleLeak: true,
      }),
      detailRow({
        index: 2,
        address: "0x3",
        callers: ["0x3000"],
        possibleLeak: false,
      }),
    ];
    const locations: Record<string, CallerSymbol> = {
      "0x1000": {
        funcName: "app_main",
        filePath: "main/app_main.c",
        lineNumber: "42",
      },
      "0x2000": { funcName: "", filePath: "", lineNumber: "" },
    };

    assert.strictEqual(
      filterHeapDetails(rows, false, "app_main", locations)[0].index,
      0
    );
    assert.strictEqual(
      filterHeapDetails(rows, false, "app_main.c:42", locations)[0].index,
      0
    );
    assert.strictEqual(
      filterHeapDetails(rows, true, "0x2000", locations)[0].index,
      1
    );
    assert.strictEqual(
      filterHeapDetails(rows, true, "0x3000", locations).length,
      0
    );
    assert.strictEqual(filterHeapDetails(rows, false, "  ", locations).length, 3);
  });

  test("hides a context trace without dropping it", () => {
    const analysis = analyzeHeapTrace(
      trace([
        { id: ALLOC, ts: 1, addr: "0x1", size: 3, ctx_name: "wifi" },
        { id: ALLOC, ts: 2, addr: "0x2", size: 5, ctx_name: "ble" },
      ])
    );
    const traces = buildHeapPlotTraces(analysis, {
      total: true,
      contexts: { wifi: false, ble: true },
    });

    const total = traces.find((series) => series.name === TOTAL_SERIES_NAME);
    const wifi = traces.find((series) => series.name === "wifi");
    const ble = traces.find((series) => series.name === "ble");
    assert.strictEqual(total?.visible, true);
    assert.strictEqual(wifi?.visible, "legendonly");
    assert.deepStrictEqual(wifi?.y, [3]);
    assert.strictEqual(ble?.visible, true);
    assert.notStrictEqual(wifi?.line.color, ble?.line.color);
  });

  test("matches irq allocation filters and ignores empty callers", () => {
    const alloc: HeapTraceEvent = {
      id: ALLOC,
      ts: 1,
      addr: "0x1",
      size: 1,
      ctx_name: "main",
      in_irq: true,
      callers: ["0x0", "0x4000"],
    };
    const free: HeapTraceEvent = {
      id: FREE,
      ts: 2,
      addr: "0x1",
      ctx_name: "main",
      in_irq: true,
      callers: ["0x4001"],
    };
    const ids = { alloc: ALLOC, free: FREE };

    assert.strictEqual(
      eventMatchesHeapFilter(alloc, "irq-allocations", ids),
      true
    );
    assert.strictEqual(
      eventMatchesHeapFilter(free, "irq-allocations", ids),
      false
    );
    assert.strictEqual(eventMatchesHeapFilter(free, "irq-free", ids), true);
    assert.strictEqual(eventMatchesHeapFilter(alloc, "unknown", ids), false);

    const analysis = analyzeHeapTrace(trace([alloc, free]));
    assert.strictEqual(
      detailMatchesHeapFilter(analysis.details[0], "irq-allocations"),
      true
    );
    assert.strictEqual(
      detailMatchesHeapFilter(analysis.details[1], "irq-allocations"),
      false
    );
    assert.strictEqual(
      detailMatchesHeapFilter(analysis.details[1], "irq-free"),
      true
    );
    assert.deepStrictEqual(analysis.callerAddresses, ["0x4000", "0x4001"]);
    assert.deepStrictEqual(analysis.callStacks, [["0x4000"], ["0x4001"]]);
  });

  test("returns no rows when the heap stream ids are missing", () => {
    const analysis = analyzeHeapTrace({ events: [{ id: 1, ts: 1, size: 1 }] });
    assert.strictEqual(analysis.details.length, 0);
    assert.strictEqual(analysis.total.x.length, 0);
  });

  test("accepts numeric event ids that match string stream ids", () => {
    const analysis = analyzeHeapTrace({
      streams: { heap: { alloc: "1", free: "2" } },
      events: [
        { id: 1, ts: 1.5, addr: "0x20", size: 7, ctx_name: "main", core_id: 0 },
      ],
    });

    assert.strictEqual(analysis.details.length, 1);
    assert.strictEqual(analysis.details[0].possibleLeak, true);
    assert.strictEqual(analysis.details[0].core, "0");
    assert.strictEqual(analysis.details[0].inIrq, false);
    assert.deepStrictEqual(analysis.total.x, [1.5]);
    assert.deepStrictEqual(analysis.total.y, [7]);
  });

  test("keeps the previous heap report when a refresh fails", () => {
    setActivePinia(createPinia());
    const store = useTracingStore();
    store.updateModelWithTraceData({
      trace: {
        fileName: "heap.svdat",
        type: TraceType.HeapTrace,
        idfPath: "/idf",
        workspacePath: "/ws",
      },
    });

    store.showReport();
    store.plotData({
      plot: {
        version: "1.0",
        streams: { heap: { alloc: ALLOC, free: FREE } },
        events: [
          {
            id: ALLOC,
            ts: 1,
            addr: "0x1000",
            size: 32,
            ctx_name: "main",
            callers: ["0x400d0000"],
          },
        ],
      },
    });
    store.selectDetail(store.detailRows[0]);

    assert.strictEqual(store.heap, true);
    assert.strictEqual(store.detailRows.length, 1);
    assert.strictEqual(store.dataPlot.length, 2);
    assert.strictEqual(store.summary.totalBytes, 32);
    assert.strictEqual(store.tracePane, true);

    store.showReport();
    assert.strictEqual(store.isCalculating, true);
    assert.strictEqual(store.detailRows.length, 1);
    assert.strictEqual(store.dataPlot.length, 2);

    store.calculateFailed({ error: "project ELF not found" });
    assert.strictEqual(store.isCalculating, false);
    assert.strictEqual(store.errorMsg, "project ELF not found");
    assert.strictEqual(store.heap, true);
    assert.strictEqual(store.detailRows.length, 1);
    assert.strictEqual(store.dataPlot.length, 2);
    assert.strictEqual(store.summary.totalBytes, 32);
    assert.strictEqual(store.tracePane, true);
  });

  test("replaces the previous heap report when a refresh succeeds", () => {
    setActivePinia(createPinia());
    const store = useTracingStore();
    store.updateModelWithTraceData({
      trace: {
        fileName: "heap.svdat",
        type: TraceType.HeapTrace,
        idfPath: "/idf",
        workspacePath: "/ws",
      },
    });

    store.showReport();
    store.plotData({
      plot: {
        version: "1.0",
        streams: { heap: { alloc: ALLOC, free: FREE } },
        events: [
          { id: ALLOC, ts: 1, addr: "0x1000", size: 32, ctx_name: "main" },
        ],
      },
    });
    store.selectDetail(store.detailRows[0]);
    assert.strictEqual(store.tracePane, true);

    store.showReport();
    store.plotData({
      plot: {
        version: "1.0",
        streams: { heap: { alloc: ALLOC, free: FREE } },
        events: [
          { id: ALLOC, ts: 2, addr: "0x2000", size: 64, ctx_name: "wifi" },
        ],
      },
    });

    assert.strictEqual(store.isCalculating, false);
    assert.strictEqual(store.summary.totalBytes, 64);
    assert.deepStrictEqual(store.contexts, ["wifi"]);
    assert.strictEqual(store.tracePane, false);
    assert.strictEqual(store.selectedDetailIndex, null);
  });

  test("sums caller sizes and counts for the selected Totals event filter", () => {
    setActivePinia(createPinia());
    const store = useTracingStore();
    store.updateModelWithTraceData({
      trace: {
        fileName: "heap.svdat",
        type: TraceType.HeapTrace,
        idfPath: "/idf",
        workspacePath: "/ws",
      },
    });

    store.showReport();
    store.plotData({
      plot: {
        version: "1.0",
        streams: { heap: { alloc: "1", free: "2" }, log: { print: "3" } },
        events: [
          {
            id: 1,
            ts: 1,
            addr: "0x1000",
            size: 24,
            ctx_name: "main",
            callers: ["0x400d0000", "0x0"],
          },
          {
            id: 2,
            ts: 2,
            addr: "0x1000",
            ctx_name: "main",
            callers: ["0x400d0000", "0x400d0004"],
          },
          {
            id: 3,
            ts: 3,
            ctx_name: "main",
            callers: ["0x400d0000"],
          },
          {
            id: 1,
            ts: 4,
            addr: "0x2000",
            size: 8,
            ctx_name: "main",
            in_irq: true,
            callers: ["0x400d0000"],
          },
        ],
      },
    });

    store.populateGlobalCallStackCountAndSize({
      "0x400d0000": { funcName: "app_main" },
      "0x400d0004": { funcName: "free_helper" },
    });

    const table = store.callersAddressTranslationTable as Record<
      string,
      { size?: number; count?: number }
    >;
    // Default All: alloc 24 + free 24 + irq alloc 8
    assert.strictEqual(table["0x400d0000"].size, 56);
    assert.strictEqual(table["0x400d0000"].count, 3);
    assert.strictEqual(table["0x400d0004"].size, 24);
    assert.strictEqual(table["0x400d0004"].count, 1);
    assert.strictEqual(table["0x0"], undefined);
    assert.deepStrictEqual(store.callStacks, [
      ["0x400d0000"],
      ["0x400d0000", "0x400d0004"],
    ]);

    store.filterCallStacks("allocations");
    assert.deepStrictEqual(store.callStacks, [["0x400d0000"]]);
    assert.strictEqual(table["0x400d0000"].size, 32);
    assert.strictEqual(table["0x400d0000"].count, 2);
    assert.strictEqual(table["0x400d0004"].size, 0);
    assert.strictEqual(table["0x400d0004"].count, 0);

    store.filterCallStacks("free");
    assert.deepStrictEqual(store.callStacks, [
      ["0x400d0000", "0x400d0004"],
    ]);
    assert.strictEqual(table["0x400d0000"].size, 24);
    assert.strictEqual(table["0x400d0000"].count, 1);
    assert.strictEqual(table["0x400d0004"].size, 24);
    assert.strictEqual(table["0x400d0004"].count, 1);

    store.filterCallStacks("irq-allocations");
    assert.deepStrictEqual(store.callStacks, [["0x400d0000"]]);
    assert.strictEqual(table["0x400d0000"].size, 8);
    assert.strictEqual(table["0x400d0000"].count, 1);

    const trees = store.createTreesFromAddressArrays(store.callStacks);
    assert.strictEqual(trees.length, 1);
    assert.strictEqual(trees[0].size, 8);
    assert.strictEqual(trees[0].count, 1);
  });

  test("merges shared parent call-stack frames into one tree with child branches", () => {
    setActivePinia(createPinia());
    const store = useTracingStore();
    store.updateModelWithTraceData({
      trace: {
        fileName: "heap.svdat",
        type: TraceType.HeapTrace,
        idfPath: "/idf",
        workspacePath: "/ws",
      },
    });

    store.showReport();
    store.plotData({
      plot: {
        version: "1.0",
        streams: { heap: { alloc: ALLOC, free: FREE } },
        events: [
          {
            id: ALLOC,
            ts: 1,
            addr: "0x1000",
            size: 15972,
            ctx_name: "main",
            callers: ["0x400d0000", "0x400d0010"],
          },
          {
            id: ALLOC,
            ts: 2,
            addr: "0x2000",
            size: 834,
            ctx_name: "main",
            callers: ["0x400d0000", "0x400d0020"],
          },
        ],
      },
    });
    store.populateGlobalCallStackCountAndSize({
      "0x400d0000": { funcName: "esp_sys_event_generate" },
      "0x400d0010": { funcName: "esp_mprot_set_prot" },
      "0x400d0020": { funcName: "esp_sys_event_list" },
    });

    const trees = store.createTreesFromAddressArrays(store.callStacks);
    assert.strictEqual(trees.length, 1);
    assert.strictEqual(trees[0].name, "esp_sys_event_generate");
    assert.strictEqual(trees[0].size, 16806);
    assert.strictEqual(trees[0].count, 2);
    assert.strictEqual(trees[0].children?.length, 2);
    assert.strictEqual(trees[0].children?.[0].name, "esp_mprot_set_prot");
    assert.strictEqual(trees[0].children?.[0].size, 15972);
    assert.strictEqual(trees[0].children?.[0].count, 1);
    assert.strictEqual(trees[0].children?.[1].name, "esp_sys_event_list");
    assert.strictEqual(trees[0].children?.[1].size, 834);
    assert.strictEqual(trees[0].children?.[1].count, 1);
  });

  test("keeps calculation error visible until dismissed or a report succeeds", () => {
    setActivePinia(createPinia());
    const store = useTracingStore();
    store.updateModelWithTraceData({
      trace: {
        fileName: "heap.svdat",
        type: TraceType.HeapTrace,
        idfPath: "/idf",
        workspacePath: "/ws",
      },
    });

    store.showReport();
    store.calculateFailed({ error: "sysviewtrace_proc.py failed" });
    assert.strictEqual(store.errorMsg, "sysviewtrace_proc.py failed");

    store.isCalculating = true;
    store.plotData({
      plot: {
        version: "1.0",
        streams: { heap: { alloc: ALLOC, free: FREE } },
        events: [
          { id: ALLOC, ts: 1, addr: "0x1000", size: 16, ctx_name: "main" },
        ],
      },
    });
    assert.strictEqual(store.errorMsg, "");
  });
});

function detailRow(overrides: Partial<HeapDetailRow>): HeapDetailRow {
  return {
    index: 0,
    timestamp: 1,
    kind: "alloc",
    context: "main",
    core: "0",
    inIrq: false,
    size: 4,
    address: "0x1",
    callers: [],
    possibleLeak: false,
    ...overrides,
  };
}
