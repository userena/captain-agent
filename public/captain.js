// Device-independent portrait for clean installs. All geometry is in 512-unit space.
export function drawCaptain(ctx, mood, elapsed, beat) {
  const gradient=(x,y,ex,ey,...colors)=>{
    const g=ctx.createLinearGradient(x,y,ex,ey);
    colors.forEach((color,i)=>g.addColorStop(i/(colors.length-1),color));
    return g;
  };
  function finish(fill,line,width=3){
    ctx.fillStyle=fill;ctx.fill();
    if(line){ctx.strokeStyle=line;ctx.lineWidth=width;ctx.stroke();}
  }
  function oval(x,y,rx,ry,fill,line,width){
    ctx.beginPath();ctx.ellipse(x,y,rx,ry,0,0,2*Math.PI);finish(fill,line,width);
  }
  function box(x,y,w,h,r,fill,line,width){
    ctx.beginPath();ctx.roundRect(x,y,w,h,r);finish(fill,line,width);
  }
  function path(d,fill,line,width){const item=new Path2D(d);ctx.fillStyle=fill;ctx.fill(item);
    if(line){ctx.strokeStyle=line;ctx.lineWidth=width;ctx.stroke(item);}}
  const ink='#5a315e', white='#fffaff', edge='#ffc2e8';
  const enamel=(a,b)=>gradient(0,a,0,b,'#ffffff','#fff8fe','#f9dafa','#d9a4df');
  const pink=(a,b)=>gradient(0,a,0,b,'#ffbee5','#ff66b3','#fa308d','#bf357f');
  const chrome=(a,b)=>gradient(a,0,b,0,'#8e6ab6','#f3e4ff','#fff','#fda5df','#bb669a');
  const active=mood==='listening', thinking=mood==='thinking', speaking=mood==='speaking';
  const led=mood==='error'?'#ffe087':active?'#74fff6':thinking?'#d2bcff':'#ff96db';
  ctx.save();
  ctx.lineJoin='round';ctx.lineCap='round';
  ctx.shadowColor='#95297d44';ctx.shadowBlur=16;ctx.shadowOffsetY=12;
  oval(256,380,100,82,enamel(310,467),ink,5);
  ctx.shadowColor='transparent';
  box(190,386,132,53,26,pink(384,439),ink,4);
  path('M256 427 C213 399 250 388 256 405 C264 388 297 399 256 427',white);
  for(const side of [-1,1]){
    ctx.save();ctx.translate(256,0);ctx.scale(side,1);
    oval(65,451,37,25,enamel(425,476),ink,5);
    ctx.translate(130,377);ctx.rotate((active?-.82:-.44)+(mood==='happy'?-.7:0));
    oval(0,0,29,50,enamel(-50,50),ink,5);
    oval(-5,15,15,20,pink(-5,35));
    ctx.restore();
  }
  box(248,56,16,65,8,chrome(248,264),ink,4);
  ctx.shadowColor=led;ctx.shadowBlur=active?28:10;
  oval(256,52,23,23,pink(32,74),ink,4);
  ctx.shadowColor='transparent';oval(249,44,7,6,white);
  box(65,102,382,242,112,pink(100,350),ink,6);
  for(const x of [42,411]){
    box(x,181,59,119,29,chrome(x,x+59),ink,5);
    box(x+11,196,37,87,18,pink(196,284),ink,3);
    box(x+23,216,13,46,6,led);
  }
  box(76,111,360,251,115,enamel(111,366),ink,5);
  box(104,160,304,173,80,gradient(0,160,0,333,'#8f669d','#492b58','#291c40','#49264f'),ink,5);
  box(111,167,290,159,75,'#ffffff04','#ffffff59',2);
  path('M131 202 Q151 168 202 170 L326 170 Q364 170 385 202 Q262 177 131 202','#ffffff2a');
  const blink=elapsed%3850>3500&&elapsed%3850<3650;
  for(const x of [192,320]){
    oval(x+(x<256?-26:26),272,20,9,'#eb7abb91');
    ctx.shadowColor=led;ctx.shadowBlur=14;
    if(mood==='happy'||blink){
      ctx.strokeStyle=led;ctx.lineWidth=11;ctx.beginPath();ctx.moveTo(x-17,238);
      ctx.quadraticCurveTo(x,blink?238:211,x+17,238);ctx.stroke();
    }else{
      oval(x+(thinking?9:0),thinking?221:234,active?19:16,active?31:26,led);
      oval(x+(thinking?6:-4),thinking?210:222,6,8,white);
    }
    ctx.shadowColor='transparent';
  }
  if(speaking)oval(256,270,16,7+8*Math.abs(Math.sin(elapsed/95))+beat*7,led);
  else{
    ctx.strokeStyle=led;ctx.lineWidth=7;ctx.beginPath();ctx.moveTo(242,265);
    ctx.quadraticCurveTo(256,mood==='error'?253:282,270,265);ctx.stroke();
  }
  path('M149 148 Q168 127 204 127 L307 127 Q346 127 363 148 Q303 139 260 140 Q192 139 149 148',white);
  path('M256 112 L263 125 L279 129 L263 135 L256 149 L249 135 L233 129 L249 125 Z',pink(114,149));
  ctx.restore();
}
