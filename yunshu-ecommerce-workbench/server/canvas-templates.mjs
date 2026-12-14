const settings={ratio:'9:16',resolution:'1k',duration:4,audio:true,format:'png',quality:'标准'};
const node=(id,type,title,x,y,extra={})=>({id,type,title,x,y,prompt:'',text:'',assetIds:[],dependencies:[],settings:{...settings},...extra});
const record=(id,title,nodes)=>({id,type:'canvas',title,data:{nodes,viewport:{x:0,y:0,zoom:.7},isTemplate:true,isSystemTemplate:true,messages:[]},archived:false,createdAt:'2026-10-11T00:00:00.000Z',updatedAt:'2026-10-11T00:00:00.000Z'});
export function canvasTemplates(){return [
 record('10000000-0000-4000-8000-000000000001','商品主图 → 商品短视频',[
   node('product','image','上传商品图',100,100),node('main','image','商品白底主图',500,100,{skill:'商品白底图',prompt:'保持商品包装、结构与原文字，生成清晰白底电商主图。',dependencies:['product']}),
   node('video','video','商品展示视频',900,100,{prompt:'围绕参考商品进行缓慢镜头推进，保持商品结构和包装文字，不添加字幕。',dependencies:['main'],settings:{...settings,resolution:'480p'}})]),
 record('10000000-0000-4000-8000-000000000002','原片拆解 → 分镜替换 → 新视频',[
   node('source','video','上传参考视频',100,100),node('product','image','上传替换商品或人物',100,540),
   node('shots','image','逐秒分镜',500,100,{operation:'frames',dependencies:['source'],settings:{...settings,ratio:'original',resolution:'original',mode:'per-second',interval:1,maxFrames:12,contactSheet:true}}),
   node('script','text','视频脚本拆解',500,540,{operation:'chat',skill:'视频拆解',prompt:'按镜头返回原片的时间、画面、动作、运镜、口播与商品信息；对白引用原声转写，不要把字幕当对白。',dependencies:['source']}),
   node('replace','image','一键替换分镜',900,100,{skill:'一键替换分镜',prompt:'保留参考分镜构图、镜头顺序和画幅，将商品或人物替换为另一参考素材。',dependencies:['shots','product']}),
   node('final','video','分镜复刻视频',1300,100,{prompt:'按参考脚本和分镜顺序生成新视频，保持商品外观，不额外生成字幕。',dependencies:['replace','script'],settings:{...settings,resolution:'480p'}})]),
 record('10000000-0000-4000-8000-000000000003','脚本 → 故事分镜 → 视频',[
   node('script','text','填写脚本',100,100,{text:'第1镜：商品细节特写。第2镜：展示商品使用场景。'}),node('product','image','上传商品参考',100,540),
   node('story','image','脚本故事版',500,100,{skill:'脚本故事版',dependencies:['script','product']}),
   node('video','video','故事视频',900,100,{prompt:'依照参考故事分镜和脚本生成连贯的产品展示视频，不添加字幕。',dependencies:['story','script'],settings:{...settings,resolution:'480p'}})])
];}
