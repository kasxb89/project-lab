import { automaticDraftBlockedReason } from './drafts.mjs';

document.querySelector('#check').addEventListener('click', () => {
  // Local text review only. Fields below model a fresh draft for the policy function.
  const draft = {
    body: document.querySelector('#draft').value,
    source_kind: 'conversation',
    sources: [],
    auto_send_allowed: true,
    needs_human: false,
    status: 'draft',
    expires_at: new Date(Date.now() + 60000).toISOString()
  };
  const issue = automaticDraftBlockedReason(draft);
  document.querySelector('#result').textContent = issue || '未触发本地规则，仍需人工核对。';
});
