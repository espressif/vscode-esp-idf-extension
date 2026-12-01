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

const totalMemory = computed(() => {
  if (store.summary.totalBytes > 0) {
    return store.summary.totalBytes;
  }
  let total = 0;
  Object.keys(props.cache).forEach((addr) => {
    total += props.cache[addr].size ? props.cache[addr].size : 0;
  });
  return total;
});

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
    <div class="field has-addons">
      <div class="control">
        <div class="select">
          <select
            v-model="filter.selectedEventType"
            @change="$emit('event-filter-updated', filter.selectedEventType)"
          >
            <option selected value="all">All</option>
            <option value="allocations">Allocations</option>
            <option value="free">Free</option>
            <option value="irq-all">IRQ All</option>
            <option value="irq-allocations">IRQ Allocations</option>
            <option value="irq-free">IRQ Free</option>
          </select>
        </div>
      </div>
      <div class="control has-icons-left is-expanded">
        <input
          class="input is-small"
          type="text"
          placeholder="Search Function Name"
          v-model="filter.functionName"
        />
        <span class="icon is-small is-left">
          <IconSearch />
        </span>
      </div>
      <div class="control">
        <button class="button" @click="reverseCallStack">
          <span class="icon is-small">
            <IconHistory />
          </span>
          <span>Reverse Call Stack</span>
        </button>
      </div>
      <div class="control">
        <button class="button" @click="collapseOrExpandCalls">
          <template v-if="isExpanded">
            <span class="icon is-small">
              <IconTriangleUp />
            </span>
            <span>Collapse All</span>
          </template>
          <template v-else>
            <span class="icon is-small">
              <IconTriangleDown />
            </span>
            <span>Expand All</span>
          </template>
        </button>
      </div>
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
</style>
