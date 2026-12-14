import type { CSSProperties } from 'react';
import './source-icon.css';

/** Locally captured source SVGs; masking preserves their geometry and current text colour. */
export default function SourceIcon({name,size=16,className=''}:{name:string;size?:number;className?:string}) {
  const url=`url("/source/${name}.svg?v=20261021-5")`;
  return <span aria-hidden="true" className={'source-icon '+className} style={{width:size,height:size,maskImage:url,WebkitMaskImage:url} as CSSProperties}/>;
}
