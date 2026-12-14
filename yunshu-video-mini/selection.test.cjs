const test = require('node:test');
const assert = require('node:assert/strict');
const {writeAssetSelection,readAssetSelection,validateNativeUpload} = require('./miniprogram/lib/asset-selection.js');
const {directorReferenceGroups} = require('./miniprogram/lib/director-reference-groups.js');

test('storage keeps each account separate and removes duplicates', () => {
  const db = new Map();
  const store = {setStorageSync:(k,v)=>db.set(k,v),getStorageSync:k=>db.get(k)};
  writeAssetSelection(store,'demo',{assetIds:['a','a'],assetRoles:{a:'product'}});
  assert.deepEqual(readAssetSelection(store,'demo').assetIds,['a']);
  assert.deepEqual(readAssetSelection(store,'other').assetIds,[]);
  assert.throws(()=>validateNativeUpload({tempFilePath:'demo',size:21*1024*1024},'image'));
});
test('a spoken line crossing the first cut stays together', () => {
  const scenes = [{start:0,end:12,dialogue:'',assetIds:['a']},
    {start:12,end:18,dialogue:'早上好',assetIds:['b']}];
  const assets = ['a','b'].map(id=>({id,mime:'image/jpeg'}));
  assert.deepEqual(directorReferenceGroups({scenes},{duration:18,audio:true},assets), [[assets[0]],[assets[1]]]);
});
