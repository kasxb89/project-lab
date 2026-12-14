import { readFile, writeFile, copyFile } from 'node:fs/promises';
import { basename } from 'node:path';
const catalog=JSON.parse(await readFile('public/source/catalog.json','utf8'));
let added=0;
for(const path of process.argv.slice(2)){
  const manifest=JSON.parse(await readFile(path,'utf8'));
  for(const asset of manifest.assets||[]){
    if(catalog.some(entry=>entry.url===asset.url))continue;
    const filename=basename(asset.path);await copyFile(asset.path,'public/source/'+filename);
    catalog.push({name:asset.name,path:'/source/'+filename,url:asset.url,kind:asset.kind});added++;
  }
}
await writeFile('public/source/catalog.json',JSON.stringify(catalog,null,2));
console.log(`Saved ${added} source assets; catalog has ${catalog.length} files`);
