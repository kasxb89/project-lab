export function audioOutputType(bytes){
 if(!(bytes instanceof Uint8Array)||bytes.length<12)return undefined;
 const b=Buffer.from(bytes);
 if(b.toString('ascii',0,4)==='RIFF'&&b.toString('ascii',8,12)==='WAVE')return {mime:'audio/wav',extension:'wav'};
 if(b.toString('ascii',0,3)==='ID3'||b[0]===0xff&&(b[1]&0xe0)===0xe0)return {mime:'audio/mpeg',extension:'mp3'};
 if(b.toString('ascii',0,4)==='OggS')return {mime:'audio/ogg',extension:'ogg'};
 if(b.toString('ascii',0,4)==='fLaC')return {mime:'audio/flac',extension:'flac'};
 return undefined;
}
