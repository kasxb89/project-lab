const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Only the authenticated asset route can supply bytes for a WebAudio source.
 * The original asset URL remains unchanged for downloads and provider inputs.
 */
export function processingPlaybackUrl(asset,{origin=globalThis.location?.origin}={}) {
  if(!asset||!uuid.test(asset.id||'')||!/^audio\/|^video\//.test(asset.mime||''))return '';
  const expected='/api/assets/'+asset.id+'/file';
  try {
    const parsed=new URL(asset.url,origin||'http://processing.invalid');
    if(parsed.origin!==(origin||'http://processing.invalid')||parsed.pathname!==expected||parsed.hash)return '';
    return expected+'?playback=local';
  }catch{return '';}
}
