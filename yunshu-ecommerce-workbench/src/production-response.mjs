// Production presentation boundary. Historical simulation records stay in the
// owner's store, but cannot become executable tasks or real results in the UI.
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const marked = value => object(value) && [value.mode, value.executionMode, value.analysisMode, value.generationMode].some(mode => mode === 'mock');
export function containsSimulation(value) {
  if (!object(value)) return false;
  if (marked(value) || marked(value.result) || marked(value.analysis) || marked(value.snapshot?.analysis) || marked(value.snapshot?.result)) return true;
  if (Object.values(value.sceneOutputs || {}).some(marked) || Object.values(value.snapshot?.sceneOutputs || {}).some(marked)) return true;
  if (Array.isArray(value.runs) && value.runs.some(run => containsSimulation(run))) return true;
  if (object(value.session) && containsSimulation(value.session)) return true;
  if (containsSimulation(value.planner) || Array.isArray(value.steps) && value.steps.some(step => containsSimulation(step?.task))) return true;
  if (object(value.data)) {
    if (marked(value.data) || Array.isArray(value.data.chatSessions) && value.data.chatSessions.some(session => session?.messages?.some(marked))) return true;
  }
  return false;
}
export function rejectSimulation(value) {
  if (containsSimulation(value) || object(value) && ['mock', 'mock_mode', 'simulation'].includes(value.reason)) {
    const error = new Error('正式环境禁止模拟内容。原始记录已保留，请使用已接通的真实服务重新创建任务。');
    error.code = 'PRODUCTION_SIMULATION_FORBIDDEN';
    throw error;
  }
  return value;
}
export function productionAgentSession(session) {
  rejectSimulation(session);
  if (!object(session) || !Array.isArray(session.runs) || session.runs.some(run => run?.mode !== 'live' || run.planner && !['live', 'local'].includes(run.planner.mode) || !Array.isArray(run.steps) || run.steps.some(step => step?.task && !['live', 'local'].includes(step.task.mode)))) throw new Error('会话的真实执行来源尚未确认，请重新读取原会话。');
  return session;
}
export function productionResponse(path, value) {
  const pathname = String(path).split('?')[0];
  const realTask = item => !containsSimulation(item) && ['live', 'local'].includes(item?.mode || item?.result?.mode);
  const realProject = item => !containsSimulation(item) && (!item?.analysis || ['live', 'manual'].includes(item.analysis.mode)) && (!item?.result || item.result.mode === 'live') && Object.values(item?.sceneOutputs || {}).every(output => output?.mode === 'live');
  // Only these protocol-defined collections contain executable/result records.
  // Do not walk arbitrary user prompts or rewrite saved canvas/project content.
  if (Array.isArray(value) && /^\/api\/(?:jobs|creative\/jobs)$/.test(pathname)) return value.filter(realTask);
  if (Array.isArray(value) && pathname === '/api/projects') return value.filter(realProject);
  if (Array.isArray(value) && /^\/api\/records\/[^/]+$/.test(pathname)) return value.filter(item => !containsSimulation(item));
  if (pathname === '/api/providers' && value?.mode !== 'live') throw new Error('真实服务状态尚未确认，请检查接口配置。');
  if (object(value) && Array.isArray(value.runs)) productionAgentSession(value);
  if (object(value?.session) && Array.isArray(value.session.runs)) productionAgentSession(value.session);
  if (/^\/api\/(?:jobs\/[^/]+(?:\/(?:retry|resume|cancel))?|creative\/jobs(?:\/[^/]+(?:\/(?:retry|resume|cancel))?)?|projects\/[^/]+\/(?:analyze|generate)|roles\/[^/]+\/speech|projects\/[^/]+\/speech)$/.test(pathname) && object(value) && !realTask(value)) throw new Error('任务的真实执行来源尚未确认，未展示或应用任何输出。');
  if (/^\/api\/projects(?:\/[^/]+)?$/.test(pathname) && object(value) && !realProject(value)) {
    rejectSimulation(value);
    throw new Error('项目分析或输出的真实来源尚未确认。原始记录已保留，请重新核对。');
  }
  if (pathname === '/api/models' && object(value)) {
    const models = items => Array.isArray(items) ? items.map(model => model.executionMode === 'mock' ? { ...model, configured: false, configurationStatus: 'mapping-required', executionMode: 'unavailable', mockReason: '正式环境禁止模拟模型，请配置真实接口。' } : model) : items;
    return { ...value, images: models(value.images), videos: models(value.videos) };
  }
  return rejectSimulation(value);
}
