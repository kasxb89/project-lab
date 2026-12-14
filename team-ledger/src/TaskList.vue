<script setup lang="ts">
import { ref } from 'vue';
import { TASKS, type Checklist, type MemberId } from './task-model';
import Icon from './Icon.vue';
const props = withDefaults(defineProps<{ member: MemberId; modelValue: Checklist; readonly?: boolean; showErrors?: boolean; prefix?: string }>(), { prefix: 'task' });
const emit = defineEmits<{ 'update:modelValue': [value: Checklist] }>();
const opened = ref(new Set<string>());
function update(id: string, changes: { complete?: boolean; reason?: string }) {
  const value = { ...props.modelValue, tasks: { ...props.modelValue.tasks, [id]: { ...props.modelValue.tasks[id], ...changes } } };
  if (changes.complete === false) opened.value.add(id);
  emit('update:modelValue', value);
}
function focusReason(id: string) { opened.value.add(id); requestAnimationFrame(() => document.getElementById(`${props.prefix}-${id}-reason`)?.focus()); }
</script>
<template>
  <ul class="task-list">
    <li v-for="task in TASKS[member]" :key="task.id" class="task-row" :class="{ complete: modelValue.tasks[task.id].complete, 'has-reason': !modelValue.tasks[task.id].complete && modelValue.tasks[task.id].reason.trim(), invalid: showErrors && !modelValue.tasks[task.id].complete && !modelValue.tasks[task.id].reason.trim() }">
      <div class="task-line">
        <label class="task-check" :for="`${prefix}-${task.id}`">
          <input :id="`${prefix}-${task.id}`" type="checkbox" :aria-label="task.label" :checked="modelValue.tasks[task.id].complete" :disabled="readonly" @change="update(task.id, { complete: ($event.target as HTMLInputElement).checked })" :aria-describedby="task.hint ? `${prefix}-${task.id}-hint` : undefined" />
          <span class="check-box" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="m5 12 4 4L19 6" /></svg></span>
          <span class="task-copy"><span class="task-label">{{ task.label }}</span><span v-if="task.hint" class="task-hint" :id="`${prefix}-${task.id}-hint`">{{ task.hint }}</span></span>
        </label>
        <span v-if="modelValue.tasks[task.id].complete" class="task-result"><Icon name="check" :size="14" />已完成</span>
        <span v-else-if="readonly" class="task-result unfinished">未完成</span>
        <button v-else type="button" class="reason-toggle" :aria-expanded="opened.has(task.id) || !!modelValue.tasks[task.id].reason || showErrors" :aria-controls="`${prefix}-${task.id}-reason-wrap`" @click="focusReason(task.id)">{{ modelValue.tasks[task.id].reason.trim() ? '修改原因' : '未完成，填原因' }}</button>
      </div>
      <Transition name="reason">
        <div v-if="!modelValue.tasks[task.id].complete && (readonly || opened.has(task.id) || modelValue.tasks[task.id].reason || showErrors)" :id="`${prefix}-${task.id}-reason-wrap`" class="reason-area">
          <p v-if="readonly" class="reason-text">{{ modelValue.tasks[task.id].reason || '原记录未填写该项原因' }}</p>
          <template v-else>
            <label class="sr-only" :for="`${prefix}-${task.id}-reason`">{{ task.label }}未完成原因</label>
            <textarea :id="`${prefix}-${task.id}-reason`" :value="modelValue.tasks[task.id].reason" rows="2" maxlength="1000" placeholder="写下这项没完成的原因" :aria-invalid="showErrors && !modelValue.tasks[task.id].reason.trim()" @input="update(task.id, { reason: ($event.target as HTMLTextAreaElement).value })" />
            <button v-if="task.quickReason" type="button" class="quick-reason" @click="update(task.id, { reason: task.quickReason })">{{ task.quickReason }}</button>
          </template>
        </div>
      </Transition>
    </li>
  </ul>
</template>
