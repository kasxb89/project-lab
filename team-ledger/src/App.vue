<script setup lang="ts">
import {computed, ref, watch} from 'vue';
import TaskList from './TaskList.vue';
import {MEMBERS, TASKS, STATUS, blank, today, type Checklist, type MemberId, type Status} from './task-model';

const member = ref<MemberId>('editor');
const day = ref(today());
const data = ref<Checklist>(blank(member.value));
const status = ref<Status>('draft');
const message = ref(''), showErrors=ref(false);
const key = computed(() => ['team-ledger-v1', day.value, member.value].join('/'));
const count = computed(() => Object.values(data.value.tasks).filter(row => row.complete).length);
const readonly = computed(() => ['approved','submitted'].includes(status.value));
watch(key, () => {
  showErrors.value=false;
  status.value='draft';
  data.value=blank(member.value);
  message.value='';
  try {
    const raw=localStorage.getItem(key.value);
    if (!raw) return;
    const saved=JSON.parse(raw);
    if (!['draft','submitted','approved','rejected'].includes(saved.status)) throw Error();
    for (const task of TASKS[member.value]) {
      const item=saved.data.tasks[task.id];
      if (typeof item.complete !== 'boolean' || typeof item.reason !== 'string') throw Error();
    }
    data.value=saved.data;
    status.value=saved.status;
  } catch { message.value='旧记录无法读取，请核对浏览器存储。'; }
}, {immediate:true});

function save(next:Status) {
  if (!day.value) { message.value='请选择日期。'; return; }
  showErrors.value=next==='submitted';
  if (showErrors.value && Object.values(data.value.tasks).some(t => !t.complete && !t.reason.trim())) {
    message.value='请给未完成的任务填写原因。';
    return;
  }
  try {
    localStorage.setItem(key.value,JSON.stringify({data:data.value,status:next}));
    status.value=next;
    message.value='已保存到当前浏览器。';
    showErrors.value=false;
  } catch { message.value='保存失败，请检查浏览器存储权限。'; }
}
</script>
<template>
  <main class="demo">
    <h1>团队工作台账</h1>
    <p>单机练习版 · 切换成员或日期前，请先保存草稿。</p>
    <div class="controls">
      <input type="date" aria-label="记录日期" v-model="day">
      <select v-model="member" aria-label="任务成员">
        <option v-for="m in MEMBERS" :key="m.id" :value="m.id">{{m.name}}</option>
      </select>
      <span class="summary">{{ STATUS[status] }} · {{count}} / {{TASKS[member].length}} 项完成</span>
    </div>
    <TaskList :key="key" v-model="data" :member="member" :readonly="readonly" :show-errors="showErrors" />
    <div class="actions">
      <template v-if="!readonly">
        <button class="cmd" @click="save('draft')">保存草稿</button>
        <button class="cmd accent" @click="save('submitted')">提交审核</button>
      </template>
      <template v-else-if="status==='submitted'">
        <button class="cmd" @click="save('rejected')">退回修改</button>
        <button class="cmd accent" @click="save('approved')">审核通过</button>
      </template>
      <button v-else class="cmd" @click="save('draft')">重新编辑</button>
      <output aria-live="polite">{{message}}</output>
    </div>
  </main>
</template>
