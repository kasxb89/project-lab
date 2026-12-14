import type { Asset } from '../shared/types';
export interface AssetEditDraft {id:string;name:string;extension:string;libraryId:string;}
export function assetEditDraft(asset: Pick<Asset,'id'|'name'|'libraryId'>): AssetEditDraft;
export function assetEditPatch(draft:AssetEditDraft,libraries?:{id:string;archived?:boolean}[]):{name:string;libraryId:string|null};
export function assetDownloadUrl(asset:Pick<Asset,'id'|'url'>):string;
export function createAssetRefreshState(): {
  begin():{sequence:number;revision:number};
  record(asset:Asset):void;
  merge(token:{sequence:number;revision:number},assets:Asset[]):Asset[]|null;
};
