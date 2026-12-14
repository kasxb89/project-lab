export const FILM_STEP_SECONDS: number;
export const FILM_LOOP_SECONDS: number;
export function filmFramePositions(seconds?: number): {index:number;position:number}[];
export interface FilmReference {url:string;mime:string;name?:string;}
export function createPixelFilm(canvas:HTMLCanvasElement,sources?:FilmReference[],options?:{onReady?:()=>void}):{draw:(seconds?:number)=>void;dispose:()=>void};
