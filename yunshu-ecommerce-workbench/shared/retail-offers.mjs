const equal=(a,b)=>String(a).toLowerCase()===String(b).toLowerCase();
const fail=message=>{throw Object.assign(new Error(message),{status:400,code:'RETAIL_PARAMETERS_UNAVAILABLE'});};

export function retailOffer(model,settings={}) {
  const offers=model?.retailOffers||model?.retail_offers;
  if(!offers?.length)return undefined;
  const id=settings.providerParams?.retail_spec??offers[0].id;
  return offers.find(offer=>offer.id===id);
}

/** A listed offer is an indivisible parameter combination, not a Cartesian product. */
export function retailSettings(input,model,{strict=false,assets=[]}={}) {
  const offers=model.retailOffers||model.retail_offers;
  const schema=model.paramSchema||model.param_schema;
  let offer=retailOffer(model,input);
  if(!offer){if(strict)fail('该规格尚未上架，请重新选择');offer=offers[0];}
  if(strict&&assets.length)fail('当前上架价格仅支持无参考素材生成');
  const params={},supplied=input.providerParams||{};
  if(strict&&(!supplied||typeof supplied!=='object'||Array.isArray(supplied)||Object.keys(supplied).some(key=>!Object.hasOwn(schema,key))))fail('包含未上架或不允许指定的模型参数');
  for(const [key,field]of Object.entries(schema)){
    let value=key==='retail_spec'?offer.id:supplied[key]??field.default;
    if(value===undefined){if(field.required&&strict)fail(`请填写${field.label?.zh||key}`);continue;}
    const match=field.enum?.find(candidate=>equal(candidate,value));
    const valid=field.enum?match!==undefined:field.type==='string'?typeof value==='string'&&value.length<=Math.min(field.max_length||2000,2000):['number','int','float'].includes(field.type)?typeof value==='number'&&Number.isFinite(value)&&(field.type!=='int'||Number.isInteger(value))&&(field.min===undefined||value>=field.min)&&(field.max===undefined||value<=field.max):false;
    if(!valid){if(strict)fail(`${field.label?.zh||key}不支持当前取值`);value=field.default??field.enum?.[0];}
    if(value!==undefined)params[key]=field.enum?(field.enum.find(candidate=>equal(candidate,value))??value):value;
  }
  const next={...input,modelId:model.id,providerParams:params};
  const fixed=offer.params||{};
  const ratio=fixed.aspect_ratio||(/^\d+:\d+$/.test(fixed.size||'')?fixed.size:undefined);
  const resolution=fixed.resolution||(/^[\d.]+[kp]$/i.test(fixed.size||'')?fixed.size:undefined);
  const aliases={...(ratio?{ratio}:{}),...(resolution?{resolution,...(model.kind==='image'?{imageResolution:resolution}:{})}:{}),...(fixed.duration?{duration:Number(fixed.duration)}:{}),...(fixed.generate_audio!==undefined?{audio:fixed.generate_audio}:{}),...(fixed.quality!==undefined?{quality:fixed.quality}:{}),count:1};
  if(strict)for(const [key,value]of Object.entries(aliases))if(input[key]!==undefined&&!equal(input[key],value))fail(`${key}与所选规格不一致，请重新选择参数`);
  Object.assign(next,aliases);delete next.targetDuration;delete next.native;
  if(model.id==='ycapi-minimax-h3'&&fixed.generate_audio===undefined)next.audio=true;
  if(input.prompt!==undefined)next.prompt=input.prompt;
  return next;
}

export function retailRequestParams(model,settings,prompt) {
  const checked=retailSettings(settings,model,{strict:true}),offer=retailOffer(model,checked);
  const {retail_spec,...extras}=checked.providerParams;
  const params={...offer.params,...extras};
  if(model.kind==='audio'){params.input=prompt;if(params.speed!==undefined)params.speed=Number(params.speed);}
  else if(model.kind!=='text')params.prompt=prompt;
  return params;
}

export function retailParameterDetails(model,settings) {
  const offer=retailOffer(model,settings);if(!offer)return [];
  const names={quality:'档位',resolution:'分辨率',aspect_ratio:'画面比例',size:'尺寸／比例',duration:'生成时长（秒）',generate_audio:'原生声音',count:'输出数量'};
  const details=Object.entries(offer.params).filter(([key])=>names[key]).map(([key,value])=>({key:`retail:${key}`,label:names[key],type:'readonly',value:String(value),required:false,options:[],disabled:true,invalid:false}));
  if(offer.rates)for(const [direction,rate]of Object.entries(offer.rates))details.push({key:`retail:${direction}`,label:direction==='input'?'文本输入单价':'输出单价',type:'readonly',value:`¥${rate} / 百万 Token`,required:false,options:[],disabled:true,invalid:false});
  else details.push({key:'retail:price',label:'售价',type:'readonly',value:'以实时核价为准',required:false,options:[],disabled:true,invalid:false});
  return details.map(detail=>({...detail,description:'',step:1}));
}
