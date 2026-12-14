import { executeAiMediaTask } from './ai-media.mjs';
import { executeNeuralInterpolation } from './neural-interpolation.mjs';

/** Interpolate at source resolution, then enhance every resulting frame. */
export async function executeQualityPipeline(task,context,{interpolate=executeNeuralInterpolation,enhance=executeAiMediaTask}={}){
  const progress=context.onProgress||(async()=>{});
  const intermediate=await interpolate(task,{...context,config:{ffmpegPath:context.config?.ffmpegPath,...context.config?.interpolation},onProgress:(value,message)=>progress(Math.floor(value*.4),message)});
  const source=intermediate.outputs?.[0];if(!source)throw new Error('神经插帧未返回实际视频，未开始画质增强。');
  const enhanced=await enhance({...task,assetIds:[source.id],settings:{...task.settings,fps:'original',interpolation:false,neuralFrameInterpolation:false}},{...context,config:{ffmpegPath:context.config?.ffmpegPath,...context.config?.mediaAi},onProgress:(value,message)=>progress(40+Math.floor(value*.6),message)});
  return {...enhanced,outputs:[...enhanced.outputs,...intermediate.outputs],metadata:{...enhanced.metadata,neuralFrameInterpolation:true,interpolation:intermediate.metadata,sourceAssetIds:task.assetIds,intermediateAssetId:source.id}};
}
