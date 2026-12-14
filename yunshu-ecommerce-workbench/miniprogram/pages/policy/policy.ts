import { getMotionPreference } from '../../lib/motion';
import { config } from '../../config';

Page({
  onShow(){this.setData({reduceMotion:getMotionPreference(wx)});},
  data:{reduceMotion:getMotionPreference(wx), title: '', version: '', paragraphs: [] as string[], ready: false },
  onLoad(query: { kind?: string }) {
    const policy = config.policies[query.kind === 'privacy' ? 'privacy' : 'agreement'];
    this.setData({ title: policy.title, version: policy.version, paragraphs: policy.paragraphs,
      ready: policy.version.trim().length > 0 && policy.paragraphs.length > 0 && policy.paragraphs.every(text => text.trim().length > 0) });
  },
});
