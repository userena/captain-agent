import sharp from 'sharp';
import {createHash} from 'node:crypto';
import {readFile,writeFile} from 'node:fs/promises';
const svg=await readFile(new URL('icon.svg',import.meta.url));
const sha=data=>createHash('sha256').update(data).digest('hex');
const raw={width:512,height:512,channels:4};
const pixels=await sharp(svg).ensureAlpha().raw().toBuffer();
const choices=[];
for(const adaptiveFiltering of [true,false]){
  const bytes=await sharp(pixels,{raw}).png({adaptiveFiltering,compressionLevel:9}).toBuffer();
  const image=sharp(bytes);
  const meta=await image.metadata();
  if(!(await image.raw().toBuffer()).equals(pixels)||meta.orientation||meta.icc||!meta.hasAlpha||
    meta.width!==raw.width||meta.height!==raw.height)throw Error('PNG integrity');
  choices.push({adaptiveFiltering,bytes:bytes.length,sha256:sha(bytes),data:bytes});
}
choices.sort((a,b)=>a.bytes-b.bytes);
await writeFile(new URL('../public/icon.png',import.meta.url),choices[0].data);
await writeFile(new URL('icon-verification.json',import.meta.url),JSON.stringify({
  svg:{bytes:svg.length,sha256:sha(svg)},raster:{...raw,sha256:sha(pixels),alpha:sha(pixels.filter((_,i)=>i%4===3))},
  pngForAppleTouchIcon:choices.map(({data,...item})=>item),selected:0,verifiedAgainstRender:true
},null,2)+'\n');
