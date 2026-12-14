import type { Asset } from '../../lib/business';

export interface ImagePreviewRequest { asset:Asset; owner:string; identity:number; generation:number; }

/** A page's read-only image requests retain their real slots while hidden. */
export class ImagePreviewQueue {
  readonly failures=new Set<string>();
  private readonly refresh=new Set<string>();
  private queued:ImagePreviewRequest[]=[];
  private readonly busy=new Map<string,ImagePreviewRequest>();
  private inFlight=0;
  constructor(private readonly current:(request:ImagePreviewRequest)=>boolean,
    private readonly load:(request:ImagePreviewRequest,refresh:boolean)=>Promise<void>){}
  replace(requests:ImagePreviewRequest[]):void {
    const seen=new Set<string>();
    this.queued=requests.filter(request=>{
      const id=request.asset.id,pending=this.busy.get(id);
      if(seen.has(id)||this.failures.has(id)||!this.current(request))return false;
      seen.add(id);
      return !pending||pending.owner!==request.owner||pending.identity!==request.identity||pending.generation!==request.generation;
    });
    this.pump();
  }
  clear():void {this.queued=[];}
  reset():void {this.clear();this.failures.clear();this.refresh.clear();}
  retryFailures():void {for(const id of this.failures)this.refresh.add(id);this.failures.clear();}
  succeeded(id:string):void {this.failures.delete(id);this.refresh.delete(id);}
  private pump():void {
    while(this.inFlight<2&&this.queued.length){
      const index=this.queued.findIndex(request=>!this.busy.has(request.asset.id));if(index<0)return;
      const request=this.queued.splice(index,1)[0],id=request.asset.id;
      if(!this.current(request)||this.failures.has(id))continue;
      this.busy.set(id,request);this.inFlight++;
      void this.load(request,this.refresh.delete(id)).catch(()=>{if(this.current(request))this.failures.add(id);}).finally(()=>{
        if(this.busy.get(id)===request)this.busy.delete(id);
        this.inFlight--;this.pump();
      });
    }
  }
}
