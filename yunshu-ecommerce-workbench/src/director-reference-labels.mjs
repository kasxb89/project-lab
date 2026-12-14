// UI labels are independent of immutable upload aliases and paid task snapshots.
// A source image is not evidence of a person merely because an old uploader
// assigned it a person alias. Subject names come only from this saved plan.
export function directorReferenceLabels(plan, assets, selected = []) {
  const byId = new Map(assets.filter(asset => !asset.archived).map(asset => [asset.id, asset]));
  const ids = [...new Set(selected.length ? selected : [...(plan?.subjects || []).flatMap(subject => subject.assetIds || []), ...(plan?.scenes || []).flatMap(scene => scene.assetIds || []), ...(plan?.audioAssetIds || [])])];
  const counters = { image: 0, video: 0, audio: 0 }, labels = new Map();
  for (const id of ids) {
    const asset = byId.get(id);
    if (!asset) continue;
    const type = asset.mime?.startsWith('video/') ? 'video' : asset.mime?.startsWith('audio/') ? 'audio' : 'image';
    const titles = [...new Set((plan?.subjects || []).filter(subject => Array.isArray(subject.assetIds) && subject.assetIds.includes(id) && typeof subject.title === 'string').map(subject => subject.title.trim()).filter(Boolean))];
    const name = titles.length === 1 ? titles[0] : '';
    labels.set(id, `${name ? name + ' · ' : ''}@${{ image: '图片', video: '视频', audio: '音频' }[type]}${++counters[type]}`);
  }
  return labels;
}
