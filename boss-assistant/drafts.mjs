/** Missing facts belong in the internal report, not a stock personal-uncertainty reply. */
export function replyDeflects(value) {
  const compact = value.normalize('NFKC').replace(/[\s\p{Cf}]/gu, '');
  return /我(?:们)?(?:这边)?[，,]?(?:目前|现在)?(?:还|暂时|暂)?(?:没(?:有)?(?:确认|核实|准确信息)|(?:尚未|暂未)(?:确认|核实)|不(?:太)?(?:确定|清楚|了解)|(?:无法|没法|不能)(?:给[你您])?(?:准确(?:的)?)?(?:回答|说明))|(?:没有|暂无)准确信息|(?:目前|现在)(?:还|暂时|暂)?(?:无法|没法|不能)(?:给[你您])?(?:准确(?:的)?)?(?:回答|说明)|(?:这项安排|这点|其他安排).{0,12}(?:不确定|不清楚|没确认|没有确认|未确认)/u.test(compact);
}

export function messageKey(userId, conversationId, latestId) {
  return JSON.stringify([userId, conversationId, latestId]);
}

export function automaticDraftAllowed(draft) {
  return automaticDraftBlockedReason(draft) === null;
}

export function automaticDraftBlockedReason(draft) {
  const risk = /(录用|聘用|拒绝|淘汰|不合适|评分|打分|排名|薪|工资|底薪|奖金|佣金|待遇|入职|转正|合同|承诺|保证|保底|担保|赔偿|offer\b|salary|compensation|hired|rejected|wages?\b|guarantee)/i;
  const contact = /(?:1[3-9]\d{9}|[\w.+-]+@[\w.-]+\.[A-Za-z]{2,})/;
  if (draft.auto_send_allowed !== true || draft.needs_human) {
    return draft.guard_reason?.trim() || '当前回复尚未获得检查许可。';
  }
  if (draft.status !== 'draft' || !Number.isFinite(Date.parse(draft.expires_at)) || Date.parse(draft.expires_at) <= Date.now()) {
    return '该草稿已处理或已过期。';
  }
  if (!draft.body.trim() || draft.body.length > 800) return '回复为空或超过长度限制。';
  if (replyDeflects(draft.body)) return '这句话可能缺少事实依据，请核实后再回复。';
  const policyBody = draft.body.normalize('NFKC').replace(/\p{Cf}/gu, '');
  if (risk.test(policyBody) || contact.test(policyBody)) return '回复包含超出检查范围的内容。';
  if (draft.source_kind === 'conversation') {
    if (draft.sources.length === 0) return null;
  }
  if (draft.source_kind === 'faq') {
    if (draft.sources.length > 0 && draft.sources.every((source) =>
      source.kind === 'faq' && typeof source.id === 'string' && source.id.length > 0 &&
      typeof source.quote === 'string' && source.quote.trim().length > 0)) return null;
  }
  if (draft.source_kind === 'rag') {


    if (draft.sources.length > 0 && draft.sources.every((source) =>
      source.kind === 'document' && typeof source.id === 'string' && source.id.length > 0 &&
      typeof source.quote === 'string' && source.quote.trim().length > 0)) return null;
  }
  return '当前回复缺少可核验的引用依据。';
}
