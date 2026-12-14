/** Display preference only. It is independent of accounts, drafts and requests. */
export const MOTION_PREFERENCE_KEY='yunshu.mp.ui.reduce-motion.v1';
interface MotionStorage {getStorageSync(key:string):unknown;setStorageSync?(key:string,value:unknown):void;}
export function getMotionPreference(storage:MotionStorage):boolean {
  try{return storage.getStorageSync(MOTION_PREFERENCE_KEY)===true;}catch{return true;}
}
export function setMotionPreference(storage:MotionStorage,reduced:boolean):void {
  if(!storage.setStorageSync)throw new Error('当前环境无法保存显示设置');
  storage.setStorageSync(MOTION_PREFERENCE_KEY,reduced===true);
}
export interface MotionState {mounted:boolean;phase:'entering'|'open'|'leaving'|'hidden';}
interface MotionScheduler {set(callback:()=>void,ms:number):number;clear(handle:number):void;}
/** No business callbacks: timers only publish presentation state. */
export class MotionPresence {
  private state:MotionState={mounted:false,phase:'hidden'};
  private target=false;
  private revision=0;
  private timer:number|undefined;
  private readonly duration:number;
  constructor(private readonly options:{publish:(state:MotionState)=>void;reduced:()=>boolean;durationMs?:number;scheduler?:MotionScheduler}){
    this.duration=Math.max(160,Math.min(260,options.durationMs??200));
  }
  snapshot():MotionState{return {...this.state};}
  private scheduler():MotionScheduler{return this.options.scheduler||{set:(callback,ms)=>setTimeout(callback,ms),clear:handle=>clearTimeout(handle)};}
  private cancel():number {this.revision++;if(this.timer!==undefined)this.scheduler().clear(this.timer);this.timer=undefined;return this.revision;}
  private publish(state:MotionState):void {this.state=state;this.options.publish({...state});}
  show():void {this.set(true);}
  hide():void {this.set(false);}
  private set(open:boolean):void {
    if(this.target===open&&(this.state.phase===(open?'open':'hidden')||this.timer!==undefined))return;
    this.target=open;const revision=this.cancel();
    if(this.options.reduced()){this.publish(open?{mounted:true,phase:'open'}:{mounted:false,phase:'hidden'});return;}
    if(!open&&!this.state.mounted){this.publish({mounted:false,phase:'hidden'});return;}
    this.publish({mounted:true,phase:open?'entering':'leaving'});
    this.timer=this.scheduler().set(()=>{if(revision!==this.revision)return;this.timer=undefined;this.publish(this.target?{mounted:true,phase:'open'}:{mounted:false,phase:'hidden'});},this.duration);
  }
  finish():void {this.cancel();this.publish(this.target?{mounted:true,phase:'open'}:{mounted:false,phase:'hidden'});}
  sync(open:boolean):void {this.cancel();this.target=open;this.publish(open?{mounted:true,phase:'open'}:{mounted:false,phase:'hidden'});}
  reset():void {this.cancel();this.target=false;this.publish({mounted:false,phase:'hidden'});}
}
