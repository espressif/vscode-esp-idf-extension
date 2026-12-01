<script setup lang="ts">
import { computed, onMounted, ref, Ref } from "vue";
import { TracingTree, useTracingStore } from "../store";

const props = defineProps<{
  tree: TracingTree;
  space: number;
  total: number;
}>();

let isOpen: Ref<boolean> = ref(false);

const callRefs = ref<
  Array<{ collapseAndExpandAll?: (isExpand: boolean) => void }>
>([]);

const store = useTracingStore();

const spaces = computed(() => {
  return new Array(props.space).join("&nbsp;&nbsp;&nbsp;&nbsp;");
});

const childTrees = computed<TracingTree[]>(() => {
  if (props.tree.children && props.tree.children.length > 0) {
    return props.tree.children;
  }
  return props.tree.child ? [props.tree.child] : [];
});

function collapseAndExpandAll(isExpand: boolean) {
  if (childTrees.value.length > 0) {
    isOpen.value = isExpand;
  }
  callRefs.value.forEach((child) => {
    child?.collapseAndExpandAll?.(isExpand);
  });
}

defineExpose({
  collapseAndExpandAll,
});

function toggle() {
  if (childTrees.value.length > 0) {
    isOpen.value = !isOpen.value;
  }
}
function percentage() {
  if (!props.total || !props.tree.size) {
    return "";
  }
  const percentageStr = `(${Math.ceil(
    (props.tree.size / props.total) * 100
  ).toFixed(2)}%)`;
  return percentageStr === "(0.00%)" ? "" : percentageStr;
}
function openFileAtLine(filePath: string, lineNumber: string) {
  let lineNumMatches = lineNumber.match(/\d+/);
  if (lineNumMatches && lineNumMatches.length) {
    const lineNumberInt = parseInt(lineNumMatches[0], 10);
    store.treeOpenFileHandler(filePath, lineNumberInt);
  }
}

onMounted(() => {
  console.log(props.tree);
})
</script>

<template>
  <div class="calls">
    <div class="columns">
      <div class="column is-2">
        {{ tree.size }}
        &nbsp;
        <span class="is-pulled-right is-hidden-mobile">
          {{ percentage() }}
          &nbsp;&nbsp;
        </span>
      </div>
      <div class="column is-2">{{ tree.count }}</div>
      <div class="column">
        <span v-html="spaces"></span>
        <span class="link" @click="toggle" v-if="childTrees.length > 0">{{
          isOpen ? "▼" : "▶"
        }}</span>
        <span v-else>&nbsp;&nbsp;&nbsp;&nbsp;</span>
        <strong>{{ tree.name }}</strong>
        <span class="is-pull-right">
          <template v-if="tree.filePath !== '' && tree.lineNumber !== ''">
            <a
              href="#"
              @click="openFileAtLine(tree.filePath, tree.lineNumber)"
              >{{ tree.description }}</a
            >
          </template>
          <template v-else>{{
            tree.description !== ":" ? `(${tree.description})` : ""
          }}</template>
        </span>
      </div>
    </div>
    <div v-show="isOpen" v-if="childTrees.length > 0">
      <Calls
        v-for="(childTree, index) in childTrees"
        :key="index"
        ref="callRefs"
        v-bind:tree="childTree"
        v-bind:space="space + 1"
        :total="total"
      ></Calls>
    </div>
  </div>
</template>

<style lang="scss" scoped>
* {
  font-size: 12px;
}
.link {
  cursor: pointer;
}
.columns {
  margin: 0 auto;
  border-bottom-width: 1px;
  border-bottom-style: solid;
  border-bottom-color: var(--vscode-foreground);
}
.column {
  padding: 0.3rem;
}
</style>
