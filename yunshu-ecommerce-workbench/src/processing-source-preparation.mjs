export function preparedEraseRegions(regions, {originalId,prepared,subtitle = false,allowPixels = true,createId = () => crypto.randomUUID()}) {
  const fallback=()=>[{id:createId(),unit:'normalized',x:subtitle?.05:.78,y:subtitle?.78:.04,width:subtitle?.9:.18,height:subtitle?.17:.1}];
  const source=prepared.id===originalId?prepared:prepared.processing?.sourceMetadata;
  let reset=false;
  const converted=(regions || []).slice(0,subtitle?1:4).map(value=>{
    let {x,y,width,height}=value;const pixels=value.unit==='pixels';
    if(pixels){if(!allowPixels||!Number.isFinite(source?.width)||!Number.isFinite(source?.height)||source.width<=0||source.height<=0){reset=true;return null;}x/=source.width;y/=source.height;width/=source.width;height/=source.height;}
    if(![x,y,width,height].every(Number.isFinite)||x<0||y<0||width<=0||height<=0||x+width>1.00001||y+height>1.00001){reset=true;return null;}
    return {...value,unit:'normalized',x,y,width,height};
  }).filter(Boolean);
  if(reset||!converted.length)return {regions:fallback(),reset:true};
  return {regions:converted,reset:false};
}
