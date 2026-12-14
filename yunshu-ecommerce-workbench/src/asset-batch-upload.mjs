export async function uploadAssetBatch(files, upload, afterUpload) {
  const saved=[],failures=[];
  for(const file of files){
    let asset;
    try{asset=await upload(file);saved.push(asset);}
    catch(error){failures.push({name:file.name,message:error instanceof Error?error.message:'上传失败',saved:false});continue;}
    if(afterUpload)try{await afterUpload(asset);}catch(error){failures.push({name:file.name,message:'文件已保存，但移入资产库失败：'+(error instanceof Error?error.message:'请稍后重试'),saved:true});}
  }
  return {saved,failures};
}
export function batchUploadFailureMessage(failures) {
  return failures.map(item=>`${item.name}：${item.message}`).join('\n');
}
