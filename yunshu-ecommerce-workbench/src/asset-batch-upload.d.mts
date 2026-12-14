export interface UploadFailure {name:string;message:string;saved:boolean;}
export function uploadAssetBatch<T>(files:File[],upload:(file:File)=>Promise<T>,afterUpload?:(asset:T)=>Promise<unknown>):Promise<{saved:T[];failures:UploadFailure[]}>;
export function batchUploadFailureMessage(failures:UploadFailure[]):string;
