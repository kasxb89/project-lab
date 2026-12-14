export const MEMBERS = [
  {id:'editor',name:'编辑 A'},
  {id:'reviewer',name:'校对 B'}
] as const;
export type MemberId = typeof MEMBERS[number]['id'];
export type Task = {id: string; label: string; hint?: string; quickReason?: string};
export const TASKS: Record<MemberId, Task[]> = {
  editor:[
    {id:'outline',label:'整理提纲',hint:'写明主题和读者'},
    {id:'draft',label:'完成初稿'},
    {id:'media',label:'整理插图',quickReason:'本篇没有配图'}
  ],
  reviewer:[
    {id:'proof',label:'检查文字和链接'},
    {id:'feedback',label:'提交修改意见',quickReason:'本次无需修改'}
  ]
};
export type TaskValue = { complete: boolean; reason: string };
export type Checklist = { schemaVersion: 2; tasks: Record<string, TaskValue>; previousDetails?: Record<string, any> };
export type Status = 'draft' | 'submitted' | 'approved' | 'rejected';
export const STATUS: Record<Status | 'empty', string> = { empty: '未填写', draft: '草稿', submitted: '待审核', approved: '已通过', rejected: '已退回' };
export function today() { return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()); }
export function blank(member: MemberId): Checklist { return { schemaVersion: 2, tasks: Object.fromEntries(TASKS[member].map(t => [t.id, { complete: false, reason: '' }])) }; }
