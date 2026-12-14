import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import {createModelCatalog} from '../server/provider-catalog.mjs';
import {normalizeModelParameterSettings} from '../shared/model-parameter-settings.mjs';
import {buildYcapiParams} from '../shared/ycapi-parameters.mjs';

// Internal documentation: reads public catalog and price audit, never secrets.
const root=new URL('../',import.meta.url);
const read=async name=>JSON.parse(await fs.readFile(new URL(name,root),'utf8'));
const [catalog,book,audit]=await Promise.all([read('shared/retail-model-catalog.json'),read('server/retail-price-book.json'),read('verification/model-retail-table-2026-10-30/price-book.json')]);
assert.equal(catalog.models.length,66);
assert.equal(book.rows.length,160);
assert.equal(new Set(book.rows.map(row=>row.modelId)).size,catalog.models.length);
assert(book.rows.every(row=>row.procurementCny<row.retailCny&&row.retailCny<row.officialCny&&row.laneId));
const fmt=n=>Number(Number(n).toFixed(9)).toString();
const cell=value=>String(value??'—').replace(/\|/g,'\\|').replace(/\r?\n/g,' ');
const code=value=>'`'+cell(value)+'`';
const block=(language,value)=>'```'+language+'\n'+value+'\n```';
const json=value=>block('json',JSON.stringify(value,null,2));
const table=(headers,rows)=>'| '+headers.map(cell).join(' | ')+' |\n| '+headers.map(()=>'---').join(' | ')+' |\n'+rows.map(row=>'| '+row.map(cell).join(' | ')+' |').join('\n');
const rowsFor=id=>book.rows.filter(row=>row.modelId===id);
const localTime=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai',dateStyle:'short',timeStyle:'medium'}).format(new Date(book.checkedAt));
const mapping=createModelCatalog({provider:{info:()=>({mode:'live'})},config:{ycapi:{retailOnly:true,apiKey:'documentation-validation-only'}}});
const example=(id,prompt)=>{
  const model=mapping.validate('ycapi-'+id,catalog.models.find(model=>model.id===id)?.type);
  const settings=normalizeModelParameterSettings({},model);
  const params=model.kind==='text'?undefined:buildYcapiParams({model,settings,prompt,assets:[]});
  return {model,settings,params,prompt,body:{tool:model.kind==='text'?'chat':model.kind,prompt,assetIds:[],settings:{modelId:model.id,providerParams:settings.providerParams}}};
};
const examples=[example('gpt-6.1-sol','用三句话介绍这款产品。'),example('gemini-3.1-flash-image','白色背景上的一只陶瓷杯。'),example('grok-imagine-video','镜头缓慢推进，展示桌上的陶瓷杯。'),example('gpt-4o-mini-tts','欢迎使用云枢 AI。')];
const parts=[];
parts.push(`# 云枢 AI：模型接入、参数与价格说明

供项目开发和后台运营使用，包含采购成本与渠道。初始价格依据为本账户在 **${localTime}（北京时间）** 核对的费率卡、固定渠道免费报价及对应官方公开价，不代表未来永久不变的报价。版本：${code(book.version)}。

后续渠道复核：${(book.channelUpdates||[]).map(update=>`${code(update.modelId)} 的旧渠道已下架，于 ${new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai',dateStyle:'short',timeStyle:'medium'}).format(new Date(update.rateVerifiedAt))}（北京时间）免费复核后固定到 ${code(update.laneId)}。成本更新为已核实的新值，已约定的用户售价保持不变；凭据未进入证据文件。`).join(' ')}

## 目录

- [本次范围](#scope)
- [地址与配置](#addresses)
- [Web 调用流程和四类示例](#web-flow)
- [Node 调用上游](#upstream)
- [逐模型完整参数与价目表](#models)
- [结算和折扣口径](#billing)
- [源码、同步与交付状态](#implementation)

<a id="scope"></a>

## 1. 本次上架范围

只收录“采购成本 < 用户最终单价 < 可比官方公开单价”的型号和参数组合。

${table(['类别','型号数','规格／计费方向数','单位'],['text','image','video','audio'].map(kind=>[({text:'文本',image:'图片',video:'视频',audio:'音频'})[kind],catalog.models.filter(model=>model.type===kind).length,book.rows.filter(row=>row.category===(kind==='text'?'chat':kind)).length,({text:'元／百万 Token，输入／输出分别计费',image:'元／张',video:'元／秒，另列原生整段总价',audio:'元／百万 Token，文本输入／音频输出分别计费'})[kind]]))}

合计 **66 个型号、160 条价格记录**，其中图片 21 个规格，视频 53 个规格。文本与音频不能只拿输入价代表整个模型。

- 图片：无参考图、正方形、每次 1 张；规格独立核价。
- 视频：无参考素材、16:9、每次 1 段；按秒价格为原生整段均价，实际生成时长以所选规格为准。
- 文本：普通按量纯文本、非缓存输入，保守输入预算不超过 32K；输出档位 1024／2048／4096／8192 Token，默认 4096。不含搜索、工具、视觉、文件或另收费缓存服务。
- 音频：TTS 文字转语音、预置音色，文案最多 2000 字符；不把未核实的元／秒或元／字换算成承诺价。

<a id="addresses"></a>

## 2. 地址、身份与配置

${table(['用途','地址／路径','说明'],[
 ['YCAPI 上游','https://ycapi.token6688.com','仅服务端持有本账户 Key'],
 ['Web / Node','http://127.0.0.1:4174','本地约定入口；是否已运行需独立检查'],
 ['管理后台','http://127.0.0.1:4181/models/web','管理员查看内部目录和价目表'],
 ['后台目录 API','GET /api/yunshu-video/model-catalog','4181，管理员会话鉴权'],
 ['用户目录','GET /api/models','4174，images / videos / texts / audios'],
 ['免费读取费用','POST /api/creative/quote','返回 fingerprint、用户费率和预占额度'],
 ['确认后提交','POST /api/creative/jobs','必须带同一输入的 quoteFingerprint'],
 ['查询原任务','GET /api/creative/jobs/:id','状态、文字与已保存产物'],
 ['用户产物','GET /api/assets/:id/file','受工作区身份保护的稳定地址'],
])}

Node 是模型白名单、渠道选择、报价、积分预占和结算权威；Go 后台读取同步镜像展示，不重复加价。浏览器用户目录不返回采购成本和固定渠道。本文是内部接入文档。

前端使用项目已有 workspaceRequest、workspaceApi、accountApi，沿用登录会话和 X-Workspace-Owner。该 Header 只用于工作区匹配，不能授权任意切换用户。

服务端配置示例（不含真实 Key）：

${block('dotenv','YCAPI_ENABLED=1\nYCAPI_RETAIL_ONLY=1\nYCAPI_API_BASE_URL=https://ycapi.token6688.com\nYCAPI_API_KEY_FILE=.data/ycapi/key\nCREDIT_BILLING_CREDITS_PER_CNY=1000')}

凭据目录权限 0700、文件 0600；不要将 Key 写入前端、Markdown、公开仓库或后台目录 JSON。YCAPI_RETAIL_ONLY=1 必须在进程启动时加载；修改文件不会自动改变已经运行的进程。
`);
parts.push(`<a id="web-flow"></a>

## 3. Web 接入流程

1. GET /api/models，按类别读取模型。Web 使用带 ycapi- 前缀的 ID，上游使用去掉该前缀的原始 ID。
2. 依据所选模型的 paramSchema、retailOffers 渲染参数，调用 normalizeModelParameterSettings。切换模型或规格后重新规范化，清除旧报价。
3. 图片和视频选择 providerParams.retail_spec；它代表不可拆分的完整组合。不能把一个规格的分辨率、另一个规格的时长拼在一起。
4. POST /api/creative/quote，提交 tool、prompt、assetIds、settings；本批目录 assetIds 必须为空。报价失败则不显示可确认的生成价。
5. 向用户显示本次单价、数量或原生时长、总价／预占上限。用户确认后，以相同内容 POST /api/creative/jobs，并附 quoteFingerprint。
6. 保存返回的本地任务 id，GET /api/creative/jobs/:id 轮询；成功后展示 text 或 outputs。下载播放使用 outputs[].url。
7. 参数、模型、提示词或素材变化必须重新报价。提交网络中断先核对原任务，不自动重发 POST。

### 请求字段

${table(['字段','类型／取值','规则'],[
 ['tool','chat / image / video / audio','文本入口对应 chat；不要传 text'],
 ['prompt','string','图片／视频／文本最多 16000 字符；音频 2000 字符，仍受实际输入预算限制'],
 ['assetIds','string[]','本次核价组合固定为 []'],
 ['settings.modelId','string','使用 GET /api/models 返回的 Web ID'],
 ['settings.providerParams','object','只允许该模型 paramSchema 列出的字段'],
 ['settings.providerParams.retail_spec','string','图片／视频的规格 ID；不能拿渠道 ID 代替'],
 ['settings.providerParams.max_tokens','1024 / 2048 / 4096 / 8192','文本最大输出量；默认 4096，枚举值按 schema 提交'],
 ['本地输出保存限制','图片 20 MiB；视频 200 MiB；音频 20 MiB','实际文件需通过类型和大小检查；当前音频页面只选择 MP3／WAV'],
 ['quoteFingerprint','string','创建任务时必填，值为报价返回的 fingerprint'],
])}

前端不接收或发送 api_key、lane_id、pinned_lane_id、baseUrl 等服务端路由字段。图片／视频表中的固定原生参数由服务端生成，不能直接塞进 providerParams。

### 四类 Web 报价请求示例

以下示例通过当前模型目录和参数适配器生成，展示真实字段结构；不会执行付费生成。
`);
for(const ex of examples){
  const title=({text:'文本',image:'图片',video:'视频',audio:'音频'})[ex.model.kind];
  parts.push(`#### ${title}：${ex.model.name}\n\nPOST /api/creative/quote：\n\n${json(ex.body)}\n\n创建任务时在上述对象的顶层增加 ${code('quoteFingerprint: 报价返回的 fingerprint')}，提交到 POST /api/creative/jobs。\n`);
}
parts.push(`<a id="upstream"></a>

## 4. Node 如何调用 YCAPI 上游

所有上游请求由 Node 加 Authorization: Bearer 环境中的私有 Key。前端业务调用只走上一节的本地接口。下面的上游报文用于维护适配器，不应复制到浏览器执行。

${table(['类别','免费核价／费率','创建生成','查询原任务'],[
 ['文本','POST /v1/pricing-estimate；GET /v1/skills/models/:id/pricing?status=active','POST /v1/chat/completions','同步／流式文本响应，没有本实现可查询的上游生成 task_id'],
 ['图片','POST /v1/pricing-estimate','POST /api/v1/model-runtime/invoke','GET /api/v1/model-runtime/tasks/:task_id'],
 ['视频','POST /v1/pricing-estimate','POST /v1/videos/generations','GET /v1/tasks/:task_id'],
 ['音频','POST /v1/pricing-estimate；GET /v1/skills/models/:id/pricing?status=active','POST /api/v1/model-runtime/invoke，operation=speech','GET /api/v1/model-runtime/tasks/:task_id'],
])}

固定渠道核价请求：

${json({model:'从模型表读取上游 ID',params:{'参数名':'所选规格的原生参数'},include_all_channels:true,pinned_lane_id:'从服务端价格表读取完整 laneId'})}

返回渠道必须等于 pinned_lane_id，不能因首选渠道失效自动换贵价渠道。文本／音频还核对活动费率卡的输入、输出费率；图片／视频核对固定参数、人民币总成本及无参数改写。报价与执行绑定同一渠道、参数快照和确认指纹。
`);
for(const ex of examples){
  const row=rowsFor(ex.model.upstreamModelId)[0];
  const body=ex.model.kind==='text'?{model:row.modelId,messages:[{role:'user',content:ex.prompt}],max_tokens:4096,stream:true,stream_options:{include_usage:true},lane_id:row.laneId}:ex.model.kind==='video'?{...ex.params,model:row.modelId,lane_id:row.laneId,client_request_id:'服务端持久化的唯一请求编号'}:{model_id:row.modelId,modality:ex.model.kind,operation:ex.model.kind==='audio'?'speech':'generate',params:ex.params,lane_id:row.laneId,client_request_id:'服务端持久化的唯一请求编号'};
  parts.push(`### ${ex.model.name} 上游报文示例\n\n${json(body)}\n`);
}
parts.push(`文本上游示例展示传输结构；实际 system 消息、流式开关、输出字段及请求序列化均由现有文字执行器生成并冻结。不要绕过执行器另发一次请求。

图片、视频、音频在提交前持久化执行计划与 client_request_id；受理后持久化 task_id，再轮询和下载。超时、取消等待或连接中断不等于上游未扣费。只查询原任务；没有 task_id 的未知受理必须保留核对记录。

### 前端参数的正确联动

- 使用 ModelParameterSettings 以及共享的 normalizeModelParameterSettings / updateModelParameter / modelParameterFields。
- 选中 retail_spec 后，分辨率、比例、质量、时长、声音与数量全部来自同一 offer；固定值以只读方式显示。
- 服务器通过 retailSettings、validateYcapiSettings、buildYcapiParams 再次检查，不能只靠前端隐藏选项。
- 上游实际参数由 retailRequestParams 生成；retail_spec 是本应用选择器字段，不传给 YCAPI。
- 音频文案映射为上游 params.input；文本提示映射为 messages；图／视频提示映射为 params.prompt 或视频请求顶层 prompt。

<a id="models"></a>

## 5. 逐模型参数、渠道与完整价目表

金额均为人民币；美元官方价按核价时 1 USD = ${fmt(book.fx.usdCny)} CNY 换算。[汇率来源](${book.fx.source})。表格金额最多显示 9 位小数；计算与结算使用原始数据。折扣栏中 5 折等于官方价的 50%。

同一模型可以在不同规格绑定不同渠道。必须按“模型 + 规格”取 laneId，不能给整个供应商品牌随意指定一个默认渠道。只允许下表组合，不能从上游完整参数 schema 任意扩展。
`);
let count=0;
for(const kind of ['text','image','video','audio']){
  parts.push(`### ${({text:'5.1 文本',image:'5.2 图片',video:'5.3 视频',audio:'5.4 音频'})[kind]}\n`);
  for(const model of catalog.models.filter(item=>item.type===kind)){
    const rows=rowsFor(model.id);
    count+=rows.length;
    parts.push(`#### ${model.display_name_zh}（${model.id}）\n\nWeb ID：${code('ycapi-'+model.id)}；上游 ID：${code(model.id)}。\n`);
    if(['text','audio'].includes(kind)){
      parts.push(`固定渠道：${code(rows[0].laneId)}。单位：元／百万 Token。\n\n${table(['方向','中转成本','用户售价','官方基准','成本为官方几折','用户价为官方几折'],rows.map(row=>[row.parameter,fmt(row.procurementCny),fmt(row.retailCny),fmt(row.officialCny),fmt(row.procurementZhe)+' 折',fmt(row.retailZhe)+' 折']))}\n`);
      parts.push(`可提交参数：\n\n${table(['字段','可用值／约束','默认值','必填'],Object.entries(model.param_schema).map(([key,field])=>[code(key),field.enum?.map(code).join('、')||field.description||(field.type==='string'?'string，最多 2000 字符':field.type),field.default===undefined?'未指定':code(field.default),field.required?'是':'否']))}\n`);
      if(kind==='text')parts.push('每个文本型号均使用普通按量纯文本范围；无需图片、视频参考字段。Web 仍按 32K 保守输入预算、8192 最大输出执行，不能直接使用上游宣传的更大窗口和全部功能。\n');
    }else{
      const isVideo=kind==='video';
      const priceHeaders=['retail_spec','固定原生参数',isVideo?'成本／秒':'成本／张',isVideo?'售价／秒':'售价／张',isVideo?'官方／秒':'官方／张','成本折扣','用户折扣','固定渠道'];
      parts.push(table(priceHeaders,rows.map((row,index)=>{
        const offer=model.retail_offers[index];
        const {prompt,...params}=row.params;
        assert.deepEqual(offer.params,params);
        const descriptor=mapping.validate('ycapi-'+model.id,kind);
        const settings=normalizeModelParameterSettings({providerParams:{retail_spec:offer.id}},descriptor);
        const generated=buildYcapiParams({model:descriptor,settings,prompt:'Documentation validation only',assets:[]});
        const {prompt:generatedPrompt,...actualParams}=generated;
        assert.deepEqual(actualParams,params);
        return [code(offer.id),code(JSON.stringify(params)),fmt(row.procurementCny),fmt(row.retailCny),fmt(row.officialCny),fmt(row.procurementZhe)+' 折',fmt(row.retailZhe)+' 折',code(row.laneId)];
      }))+'\n');
      if(isVideo)parts.push(`原生整段总价（不是只付 1 秒费用）：\n\n${table(['retail_spec','原生秒数','中转整段成本','用户整段售价','官方整段基准'],rows.map((row,index)=>[code(model.retail_offers[index].id),row.nativeQuantity,fmt(row.procurementTotalCny),fmt(row.retailTotalCny),fmt(row.officialTotalCny)]))}\n`);
    }
    const originals=[...new Set(rows.map(row=>JSON.stringify(row.officialOriginal)))].map(value=>JSON.parse(value));
    parts.push(`官方来源：${[...new Set(rows.map(row=>row.source))].map(url=>'[官方价格／型号页面]('+url+')').join('；')}。\n\n比较条件：${[...new Set(rows.map(row=>row.officialConditions))].join('；')}\n\n官方原币记录：${code(JSON.stringify(originals))}。每行的原币金额、适用单位与核价时间保存在服务端价格源文件。\n`);
  }
}
assert.equal(count,160);
parts.push(`<a id="billing"></a>

## 6. 定价、折扣和结算口径

图片：核价采购成本 + 0.10 元／张。视频：核价整段采购成本 + 原生输出计费秒数 × 0.10 元；表中每秒价格 = 对应整段总价 ÷ 原生秒数。不承诺不同原生时长线性同价，也不承诺任意生成 1 秒。

文本／音频按输入和输出分别计算：采购费率低于官方一半时，用户费率取官方的一半；否则取采购与官方的中点，向上保留至 0.0001 元／百万 Token。仅保留两方向都满足“成本 < 用户价 < 官方价”的模型。已核价售价冻结在目录，不因成本小幅下降随意改价；成本上涨、费率变化或渠道不符会阻止继续确认。

${block('text','成本折扣 = 中转成本 ÷ 同参数官方价 × 10\n用户折扣 = 用户售价 ÷ 同参数官方价 × 10\n文本总价 = 非缓存输入 Token × 输入费率 ÷ 1,000,000 + 输出 Token × 输出费率 ÷ 1,000,000\n音频总价 = 文本输入 Token × 文本输入费率 ÷ 1,000,000 + 音频输出 Token × 音频输出费率 ÷ 1,000,000')}

- 官方比较按每行所列范围：地区、普通按量、缓存、画幅、分辨率、声音、质量和输出单位不能混用。部分图片采用官方输出费用下限，比较条件已逐模型注明。
- 1 元 = 1000 积分；钱包最小精度 0.01 积分，即 0.00001 元。文本／音频结算有官方价格上限，避免最小精度取整把最终扣费推到官方价之上。
- 预占额度是生成前预算，不是最终账单；结果回来后按可信用量／实际回执结算，释放多余预占。
- 当前文本表只销售非缓存输入；未单独核价的缓存命中不按非缓存输入费率加收。若回执未提供可信缓存拆分，本次输入 Token 不收费，只按已核实的输出计费。推理输出包含在上游实际计费输出中，不能从可见字数估算 Token。
- 音频优先按明确的输入／输出 Token 用量结算；只有最终回执给出了明确人民币实际成本但缺少 Token 拆分时，按两方向中较低的“零售价／成本价”比例保守结算。它是较低收费兜底，不代表精确还原 Token。
- CREDIT、USD、micro-USD 不会被直接当作 CNY。没有可信最终回执或超出原预占时保留待核对记录，不猜测已结算金额。
- 免费费率和报价检查不能证明中转底层权重身份、质量和交付稳定性；型号比较遵循上游标识与已记录映射。

### 未上架型号

以下是本次 137 个来源型号中未进入 66 个合格型号目录的记录；“未核实”不代表“没有该模型”，也不代表“官方一定更贵”。DeepSeek 的别名不能直接当作另一个日期型号核价后上架。

${table(['上游型号','类别','未上架原因'],audit.excludedModels.map(model=>[code(model.modelId),model.category,({
 'current-exact-official-price-unverified':'当前精确型号的可比官方价尚未核实',
 'paired-input-output-not-cheaper':'输入／输出配对未同时满足低于官方的条件',
 'no-qualified-verified-parameter-combination':'未找到已核实且用户价低于官方的参数组合',
 'unavailable':'当前来源目录不可用',
 'not-currently-available':'当前来源目录不可用',
})[model.reason]||model.reason]))}

<a id="implementation"></a>

## 7. 源码、后台同步与维护

${table(['用途','文件'],[
 ['核价原始依据','verification/model-retail-table-2026-10-30/price-book.json'],
 ['生成本批上架目录','scripts/build-retail-catalog.mjs'],
 ['用户侧安全目录','shared/retail-model-catalog.json'],
 ['私有渠道与价格源','server/retail-price-book.json'],
 ['复核后的渠道修订依据','server/retail-channel-overrides.json'],
 ['四类目录与禁售拦截','server/ycapi-catalog.mjs；server/provider-catalog.mjs'],
 ['固定参数规范化','shared/retail-offers.mjs；shared/ycapi-parameters.mjs'],
 ['渠道／成本检查','server/retail-policy.mjs'],
 ['图片／视频价格快照','server/ycapi-pricing.mjs'],
 ['文字／音频计费快照','server/retail-token-pricing.mjs；server/text-pricing.mjs'],
 ['创作执行与上游任务恢复','server/creative-tools.mjs；server/ycapi-runtime.mjs'],
 ['YCAPI HTTP 适配器','server/providers/ycapi.mjs'],
 ['用户报价、预占和结算','server/commerce.mjs；server/workspace-routes.mjs'],
 ['统一参数 UI','src/ModelParameterSettings.tsx；shared/model-parameter-settings.mjs'],
 ['文字／音频页面','src/TextAudioWorkspace.tsx'],
 ['Web 与后台同步契约','docs/backend/ycapi-web-contract.json'],
 ['更新后台契约','scripts/sync-retail-backend.mjs'],
 ['生成管理员目录','backend/ecommerce-api/yunshu/catalog/sync-catalog.mjs'],
 ['后台目录镜像','backend/ecommerce-api/yunshu/catalog/model-catalog.json'],
 ['后台价格展示','backend/ecommerce-api/web/src/features/models/yunshu-catalog/model-prices.tsx'],
 ['本 Markdown 生成器','scripts/build-model-integration-guide.mjs'],
])}

管理员价目表应以“模型 + 参数／方向”为一行，包含中转成本、用户售价、可比官方价、两种折扣、固定渠道、比较条件和核价时间。用户页面只显示零售部分。管理后台不自行改写 Node 的价格快照。

### 更新顺序

先用当前账户重新核实来源目录、官方同型号同参数价、活动费率及固定渠道免费报价；人工确认新的价格规则与比较范围后更新核价依据，再执行：

${block('sh','node scripts/build-retail-catalog.mjs\nnode scripts/sync-retail-backend.mjs\nnode backend/ecommerce-api/yunshu/catalog/sync-catalog.mjs\nnode scripts/build-model-integration-guide.mjs')}

以上是本地生成／同步命令，不调用付费生成。更新完检查目录数量、每行成本 < 售价 < 官方价、每规格 laneId、前后端参数一致性，再完成针对性测试、Web／后台构建及实际启动验收。旧 shared/ycapi-catalog.json 的 62 款媒体历史目录不等于本批 66 款上架目录，不要重新混入。

### 本文可确认的状态与验证边界

- 核价快照：66 型号、160 条价格；74 个媒体规格固定渠道免费报价，以及 43 个文字／音频输入输出渠道对已有核对依据。
- 本文生成时对 66 型号、160 行做完整性和价格不等式检查；四类请求示例由当前目录和参数适配器生成，未调用生成接口。
- 本轮没有新增付费出图、出片或语音任务，不能把免费报价成功写成所有型号已真实出作品。
- 目录生成、代码存在、前端构建、服务已启动、生产正式上架是不同状态。本文说明接入契约与核价快照；实际发布结果以运行验收和发布记录为准。
- 旧版 [YCAPI 媒体说明](ycapi-integration.md) 中 62 款媒体、参考素材、MJ 和 H3 长片描述属于此前范围；启用本批优惠白名单后，新增售卖只采用本文已列出的组合。

价格源 SHA-256：${code(createHash('sha256').update(JSON.stringify(book)).digest('hex'))}。目录模型 SHA-256：${code(catalog.metadata.sha256)}。
`);
let release;
try { release=await read('verification/retail-release-2026-10-30/release-acceptance.json'); }
catch(error) { if(error.code!=='ENOENT')throw error; }
if(release){
  assert.equal(release.models.total,catalog.models.length);
  assert.equal(release.priceRows,count);
  parts.push(`## 8. 本机更新与验收记录

记录时间：${new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai',dateStyle:'short',timeStyle:'medium'}).format(new Date(release.checkedAt))}（北京时间）。本次更新到本机运行环境，公网网站未在本轮部署。

${table(['项目','结果'],[
 ['本地 Web','http://127.0.0.1:4174，健康检查 HTTP 200，已启用优惠白名单'],
 ['本地后台','http://127.0.0.1:4181/models/web，服务已启动；当前浏览器需用原管理员账号登录'],
 ['价目表','文本 40、图片 10、视频 13、音频 3；160 条，图片／视频 74 个规格'],
 ['最新固定渠道免费检查',`${release.freeQuotes.passed} / ${release.freeQuotes.total} 通过；媒体 74 组 + 文本／音频 43 对`],
 ['模型、参数与计费专项','312 项通过；包含四类 HTTP 报价→确认→执行→结算的受控协议测试及音频原任务恢复'],
 ['后台页面与接口测试','页面 17 项、Go 目录接口 3 项通过；页面测试包含 7 种界面语言、非法语言降级与切换语言'],
 ['构建','Web、后台前端和 Go 二进制均通过'],
 ['未登录读取后台目录','HTTP 401；未泄露采购价格'],
 ['浏览器实测','文本 40、图片 10、视频 13、音频 3 个型号；图片 1k→2k 规格、视频 1080p 的 5→10 秒规格联动正确；文本／音频免费报价未点确认生成'],
 ['真实付费生成','本轮新增 0 次；受控协议测试使用测试响应，不能代替每个供应商的实际出作品验证'],
])}

首次全量回归记录为 2278 通过、9 失败、3 跳过。其中 2 个环境配置预期已随新开关更新并在专项测试通过；当时还出现旧 UI 测试夹具依赖、文件句柄耗尽（EMFILE）及本地 RIFE 执行错误。本次不宣称全量回归已全部通过。原始日志保留在 tests-root.log，相关发布专项以各自日志为准。

已对 Web 与后台业务库、环境文件和旧后台二进制建立私有备份，路径为 ${code(release.backups)}。项目由桌面移动到文稿后，OSS 的旧绝对路径和目录绑定已按原路径哈希核对迁移；10 个已归档本地文件的内容哈希全部一致，账号、凭据、归档项和 owner 绑定保持不变。

证据：[验收记录](../verification/retail-release-2026-10-30/release-acceptance.json)、[免费报价](../verification/retail-release-2026-10-30/free-quote-acceptance.json)、[计费与参数测试](../verification/retail-release-2026-10-30/tests-final-pricing.log)、[后台页面测试](../verification/retail-release-2026-10-30/tests-admin-catalog.log)、[目录迁移核对](../verification/retail-release-2026-10-30/workspace-path-repair.json)。
`);
}
const guide=parts.join('\n');
assert(!/sk-[a-z0-9_-]{16,}/i.test(guide),'documentation must not contain an API key');
const target='docs/模型接入与价格参数说明-2026-10-30.md';
await fs.writeFile(new URL(target,root),guide);
console.log(JSON.stringify({file:target,models:catalog.models.length,priceRows:count,validatedExamples:examples.length,bytes:Buffer.byteLength(guide)}));
