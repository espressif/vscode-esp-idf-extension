<script setup lang="ts">
import { TraceInfo, useTracingStore } from "../store";
const props = defineProps<{
  info: TraceInfo;
}>();

const store = useTracingStore();
</script>

<template>
  <div class="notification quick-call-stack">
    <button class="delete" @click="$emit('dismiss')"></button>
    <p class>
      {{ info.ts }}s: {{ info.type }} {{ info.size }} bytes @
      <code>{{ info.addr }}</code> in <code>{{ info.task }}</code> task
    </p>
    <stack-trace
      v-bind:tree="store.createTreeFromAddressArray(info.callers)"
    ></stack-trace>
  </div>
</template>

<style scoped lang="scss">
.quick-call-stack {
  position: sticky;
  bottom: 0;
  z-index: 5;
  margin-bottom: 0;
  border-top: 1px solid var(--vscode-settings-dropdownBorder);
  box-shadow: 0 -2px 8px rgba(0, 0, 0, 0.25);
  max-height: 30vh;
  overflow: auto;
}
</style>
