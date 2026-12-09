<script setup lang="ts">
import { Ref, computed, ref } from "vue";
import { TracingTree, useTracingStore } from "../store";
import {
  IconHistory,
  IconSearch,
  IconTriangleUp,
  IconTriangleDown,
} from "@iconify-prerendered/vue-codicon";

const props = defineProps<{
  callstack: any;
  cache: Object;
}>();

const callRefs = ref<
  Array<{ collapseAndExpandAll?: (isExpand: boolean) => void }>
>([]);

const store = useTracingStore();

const isExpanded: Ref<boolean> = ref(false);
const filter: Ref<{ functionName: string; selectedEventType: string }> = ref({
  functionName: "",
  selectedEventType: "all",
});
const sort: Ref<{ by: string; order: number }> = ref({
  by: "",
  order: 0,
});

function sortTreeNodes(nodes: TracingTree[]): TracingTree[] {
  const sorted = [...nodes].map((node) => ({
    ...node,
    children: node.children ? sortTreeNodes(node.children) : [],
  }));
  sorted.forEach((node) => {
    node.child = node.children?.[0] ?? node.child ?? null;
  });
  if (sort.value.by !== "" && sort.value.order !== 0) {
    const key = sort.value.by as "size" | "count";
    const order = sort.value.order;
    sorted.sort((left, right) =>
      order === -1 ? left[key] - right[key] : right[key] - left[key]
    );
  }
  return sorted;
}

const callTrees = computed<TracingTree[]>(() => {
  const query = filter.value.functionName?.trim().toLowerCase() ?? "";
  const filtered = props.callstack.filter((calls: string[]) => {
    if (!query) {
      return true;
    }
    return calls.some(
      (addr) =>
        fetchFunctionNameForAddr(addr).toLowerCase().includes(query) ||
        fetchFilePathForAddr(addr).toLowerCase().includes(query)
    );
  });
  return sortTreeNodes(store.createTreesFromAddressArrays(filtered));
});

const totalMemory = computed(() =>
  callTrees.value.reduce((sum, tree) => sum + (tree.size || 0), 0)
);

function sortData(columnName) {
  sort.value.by = columnName;
  sort.value.order = sort.value.order === 0 ? 1 : -sort.value.order;
}
function fetchFunctionNameForAddr(addr: string): string {
  return props.cache[addr]
    ? props.cache[addr].funcName !== ""
      ? props.cache[addr].funcName
      : addr
    : addr;
}
function fetchFilePathForAddr(addr: string): string {
  return props.cache[addr]
    ? props.cache[addr].filePath !== ""
      ? props.cache[addr].filePath
      : addr
    : addr;
}
function reverseCallStack() {
  props.callstack.forEach((calls) => {
    calls.reverse();
  });
}
function collapseOrExpandCalls() {
  const nextExpanded = !isExpanded.value;
  callRefs.value.forEach((callComponent) => {
    callComponent?.collapseAndExpandAll?.(nextExpanded);
  });
  isExpanded.value = nextExpanded;
}
</script>

<template>
  <div>
    <div class="callstack-toolbar">
      <select
        class="callstack-select"
        v-model="filter.selectedEventType"
        aria-label="Event type filter"
        @change="$emit('event-filter-updated', filter.selectedEventType)"
      >
        <option value="all">All</option>
        <option value="allocations">Allocations</option>
        <option value="free">Free</option>
        <option value="irq-all">IRQ All</option>
        <option value="irq-allocations">IRQ Allocations</option>
        <option value="irq-free">IRQ Free</option>
      </select>
      <div class="callstack-search">
        <span class="callstack-search-icon" aria-hidden="true">
          <IconSearch />
        </span>
        <input
          type="search"
          placeholder="Search Function Name"
          aria-label="Search Function Name"
          v-model="filter.functionName"
        />
      </div>
      <button type="button" class="callstack-action" @click="reverseCallStack">
        <span class="callstack-action-icon" aria-hidden="true">
          <IconHistory />
        </span>
        Reverse Call Stack
      </button>
      <button
        type="button"
        class="callstack-action"
        @click="collapseOrExpandCalls"
      >
        <span class="callstack-action-icon" aria-hidden="true">
          <IconTriangleUp v-if="isExpanded" />
          <IconTriangleDown v-else />
        </span>
        {{ isExpanded ? "Collapse All" : "Expand All" }}
      </button>
    </div>
    <div class="columns head">
      <div class="column is-2">
        Bytes Used
        <span class="is-pointer" @click="sortData('size')">{{
          sort.by === "size" && sort.order === 1 ? "▾" : "▴"
        }}</span>
      </div>
      <div class="column is-2">
        Count
        <span class="is-pointer" @click="sortData('count')">{{
          sort.by === "count" && sort.order === 1 ? "▾" : "▴"
        }}</span>
      </div>
      <div class="column">Function Name</div>
    </div>
    <div class="scroll-container">
      <div v-for="(tree, index) in callTrees" :key="index">
        <calls
          ref="callRefs"
          v-bind:tree="tree"
          :index="index"
          :space="1"
          :total="totalMemory"
        ></calls>
      </div>
    </div>
  </div>
</template>

<style lang="scss" scoped>
@use "table" as *;

.callstack-toolbar {
  display: flex;
  align-items: center;
  gap: 0.75rem;
  flex-wrap: wrap;
  margin-bottom: 0.75rem;
}

.callstack-select,
.callstack-search input,
.callstack-action {
  height: 24px;
  font: inherit;
  font-size: 12px;
  color: var(--vscode-foreground);
  border: 1px solid var(--vscode-input-border, transparent);
  border-radius: 2px;
  background: var(--vscode-input-background);
}

.callstack-select {
  padding: 0 24px 0 8px;
  color: var(--vscode-dropdown-foreground);
  background-color: var(--vscode-dropdown-background);
  border-color: var(--vscode-dropdown-border, var(--vscode-input-border, transparent));
  appearance: none;
  -webkit-appearance: none;
  background-image: url("data:image/svg+xml;charset=utf-8,%3Csvg width='16' height='16' viewBox='0 0 16 16' fill='none' xmlns='http://www.w3.org/2000/svg'%3E%3Cpath d='M4 6l4 4 4-4' stroke='%238C8C8C' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E");
  background-repeat: no-repeat;
  background-position: right 6px center;
  cursor: pointer;
}

.callstack-select option {
  color: var(--vscode-dropdown-foreground);
  background-color: var(--vscode-dropdown-background);
}

.callstack-select:focus,
.callstack-search input:focus,
.callstack-action:focus {
  outline: 1px solid var(--vscode-focusBorder);
  outline-offset: -1px;
}

.callstack-search {
  position: relative;
  flex: 1 1 12rem;
  min-width: 12rem;
}

.callstack-search-icon {
  position: absolute;
  left: 8px;
  top: 50%;
  transform: translateY(-50%);
  display: flex;
  color: var(--vscode-input-placeholderForeground);
  pointer-events: none;
}

.callstack-search input {
  width: 100%;
  padding: 0 8px 0 28px;
  color: var(--vscode-input-foreground);
}

.callstack-search input::placeholder {
  color: var(--vscode-input-placeholderForeground);
}

.callstack-action {
  display: inline-flex;
  align-items: center;
  gap: 0.35rem;
  padding: 0 8px;
  background: var(
    --vscode-button-secondaryBackground,
    var(--vscode-button-background)
  );
  color: var(
    --vscode-button-secondaryForeground,
    var(--vscode-button-foreground)
  );
  border: none;
  cursor: pointer;
}

.callstack-action:hover {
  background: var(
    --vscode-button-secondaryHoverBackground,
    var(--vscode-button-hoverBackground)
  );
}

.callstack-action-icon {
  display: inline-flex;
}
</style>

