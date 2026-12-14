import type {Asset} from '../shared/types';
export function preparedEraseRegions(regions:{id:string;unit?:string;x:number;y:number;width:number;height:number}[],options:{originalId:string;prepared:Asset;subtitle?:boolean;allowPixels?:boolean;createId?:()=>string}):{regions:{id:string;unit:'normalized';x:number;y:number;width:number;height:number}[];reset:boolean};
