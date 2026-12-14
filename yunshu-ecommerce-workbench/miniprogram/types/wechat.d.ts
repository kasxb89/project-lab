// This is the minimal native API surface used by this project, not a browser shim.
declare const wx: import('../lib/platform').Platform & {
  getAccountInfoSync(): { miniProgram: { appId: string; envVersion: 'develop' | 'trial' | 'release' } };
  navigateTo(options: { url: string }): void;
  navigateBack(options?:{delta?:number}):void;
  switchTab(options: { url: string }): void;
  showToast(options: { title: string; icon: 'none' | 'success' }): void;
  showModal(options:{title:string;content?:string;showCancel?:boolean;confirmText?:string;cancelText?:string;editable?:boolean;placeholderText?:string;success?(result:{confirm:boolean;cancel:boolean;content?:string}):void;fail?():void}):void;
  chooseMedia(options:{count?:number;mediaType?:('image'|'video')[];sourceType?:('album'|'camera')[];maxDuration?:number;success(result:{tempFiles:{tempFilePath:string;size:number;fileType?:string;width?:number;height?:number;duration?:number;originalFilePath?:string;thumbTempFilePath?:string}[];type?:string}):void;fail?(error:import('../lib/platform').PlatformError):void}):void;
  previewImage(options:{current?:string;urls:string[]}):void;
  getRecorderManager():{
    start(options:{duration?:number;sampleRate?:number;numberOfChannels?:number;encodeBitRate?:number;format?:'mp3'|'aac'|'wav'}):void;
    stop():void;
    onStop(callback:(result:{tempFilePath:string;duration:number;fileSize:number})=>void):void;
    onError(callback:(error:{errMsg?:string})=>void):void;
    offStop?(callback:(result:{tempFilePath:string;duration:number;fileSize:number})=>void):void;
    offError?(callback:(error:{errMsg?:string})=>void):void;
  };
  chooseMessageFile(options:{count:number;type:'file';extension?:string[];success(result:{tempFiles:{path:string;name:string;size:number;type?:string}[]}):void;fail?(error:{errMsg?:string}):void}):void;
  setClipboardData(options:{data:string;success?():void;fail?():void}):void;
  getWindowInfo():{windowWidth:number;windowHeight:number};
  nextTick(callback:()=>void):void;
  createIntersectionObserver?(component:unknown,options:{observeAll:boolean}):NativeIntersectionObserver;
  getImageInfo(options:{src:string;success(result:{width:number;height:number;path:string;type:string}):void;fail?():void}):void;
  getFileInfo(options:{filePath:string;success(result:{size:number}):void;fail?():void}):void;
  createCanvasContext(id:string,component?:unknown):RegionCanvasContext;
  canvasToTempFilePath(options:{canvasId:string;x:number;y:number;width:number;height:number;destWidth:number;destHeight:number;fileType:'png';success(result:{tempFilePath:string}):void;fail?():void},component?:unknown):void;
};
declare function App(options: { onLaunch?(): void; onShow?(): void }): void;
interface InputEvent { detail: { value: string }; currentTarget: { dataset: Record<string, string> }; }
interface TapEvent { currentTarget: { dataset: Record<string, string> }; }
interface CheckboxEvent { detail: { value: string[] }; currentTarget:{dataset:Record<string,string>}; }
declare function Page<D extends Record<string, unknown>, M>(options: { data: D } & M & ThisType<M & {
  data: D; setData(update: Partial<D> | Record<string, unknown>): void;
}>): void;
declare function setInterval(callback: () => void, delay: number): number;
declare function clearInterval(id: number): void;
declare function setTimeout(callback: () => void, delay: number): number;
declare function clearTimeout(id: number): void;
interface PickerEvent { detail:{value:string};currentTarget:{dataset:Record<string,string>}; }
interface SwitchEvent { detail:{value:boolean};currentTarget:{dataset:Record<string,string>}; }
interface RegionCanvasContext {
  save():void;restore():void;clearRect(x:number,y:number,w:number,h:number):void;
  setFillStyle(color:string):void;setStrokeStyle(color:string):void;setLineWidth(width:number):void;
  setLineCap(cap:'round'):void;setLineJoin(join:'round'):void;
  beginPath():void;arc(x:number,y:number,r:number,start:number,end:number):void;fill():void;
  moveTo(x:number,y:number):void;lineTo(x:number,y:number):void;stroke():void;
  drawImage(path:string,x:number,y:number,w:number,h:number):void;
  draw(reserve?:boolean,callback?:()=>void):void;
}
interface RegionTouchEvent {touches:{x:number;y:number}[];changedTouches:{x:number;y:number}[];}
interface NativeIntersectionObserver {
  relativeToViewport(margins:{top?:number;bottom?:number;left?:number;right?:number}):NativeIntersectionObserver;
  observe(selector:string,callback:(entry:{intersectionRatio:number;dataset?:Record<string,unknown>})=>void):void;
  disconnect():void;
}
