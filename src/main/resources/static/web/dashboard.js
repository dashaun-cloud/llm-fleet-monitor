const RANGES=[['60 sec',60],['3 min',180],['10 min',600],['1 hr',3600],['12 hr',43200]];
const THEMES=[
  {id:'aurora',label:'Aurora',hint:'Dark · cyan & violet',chip:'linear-gradient(90deg,#22d3ee,#c084fc)'},
  {id:'basalt',label:'Basalt Monitor',hint:'Dark · default basalt look',chip:'linear-gradient(90deg,#6ec68d,#8eb4d4)'},
  {id:'ember',label:'Ember',hint:'Dark · warm copper',chip:'linear-gradient(90deg,#fb923c,#f87171)'},
  {id:'midnight',label:'Midnight',hint:'Dark · indigo',chip:'linear-gradient(90deg,#6366f1,#a5b4fc)'},
  {id:'forest',label:'Forest',hint:'Dark · green',chip:'linear-gradient(90deg,#34d399,#4ade80)'},
  {id:'void',label:'Void',hint:'Dark · high contrast',chip:'linear-gradient(90deg,#525252,#fafafa)'},
  {id:'daylight',label:'Daylight',hint:'Light · cool',chip:'linear-gradient(90deg,#0284c7,#f4f7fb)'},
  {id:'paper',label:'Paper',hint:'Light · warm',chip:'linear-gradient(90deg,#d97706,#faf6ef)'},
];
const ENGINE_TYPES=['auto','llamacpp','seppia','basalt','strata'];
let ctxHS=null;
let ctxRip=null;
let ctxIdleRoll=null;
const CTX_IDLE_KINDS=["raindrop","raining","flame","matrix","snake"];
function ctxHexAssignFlicker(el){
  el.style.setProperty('--cd',(2.6+Math.random()*2.4).toFixed(2)+'s');
  el.style.setProperty('--dl',(Math.random()*3.5).toFixed(2)+'s');
}
const CTX_RAIN_DEFAULT={max:6,sMin:0.25,sVar:0.6,trMin:0.22,trVar:0.18,trailPow:2};
const CTX_RAIN_MATRIX={max:18,sMin:0.083,sVar:0.2,trMin:1.0,trVar:0.6,trailPow:1};
function ctxRainStep(st,dt,cfg){
  cfg=cfg||CTX_RAIN_DEFAULT;
  if(!st.drops)st.drops=[];
  st.rainT=(st.rainT||0)-dt;
  if(st.rainT<=0&&st.drops.length<cfg.max){st.rainT=cfg.sMin+Math.random()*cfg.sVar;
    st.drops.push({x:Math.random()*st.W,y:-4,sp:st.H*(0.45+0.35*Math.random()),tr:st.H*(cfg.trMin+cfg.trVar*Math.random())});}
  st.drops=st.drops.filter(d=>(d.y+=d.sp*dt)<st.H+d.tr);
  const hr=Math.max(5,st.H*0.1),sp=hr*1.6;
  for(let i=0;i<st.polys.length;i++){
    let e=0;
    for(const d of st.drops){
      const dx=Math.abs(st.xs[i]-d.x); if(dx>sp)continue;
      const dy=st.ys[i]-d.y, hx=1-dx/sp;
      if(dy>=0&&dy<hr)e=Math.max(e,(1-dy/hr)*hx*0.55);
      else if(dy<0&&dy>-d.tr){const f=1+dy/d.tr;e=Math.max(e,Math.pow(f,cfg.trailPow)*hx*0.3);}
    }
    st.polys[i].style.fillOpacity=(0.06+Math.min(1,e)*0.6).toFixed(3);
  }
}
function ctxFlameStep(st,dt,t){
  const np=st.polys.length;
  if(!st.fp){st.fp=new Float32Array(np);st.fs=new Float32Array(np);
    for(let i=0;i<np;i++){st.fp[i]=Math.random()*6.283;st.fs[i]=2+Math.random()*5;}}
  if(st.fy0==null){let y0=1e9,y1=-1e9;for(let i=0;i<np;i++){if(st.ys[i]<y0)y0=st.ys[i];if(st.ys[i]>y1)y1=st.ys[i];}st.fy0=y0;st.finv=1/Math.max(1,y1-y0);}
  const gust=0.75+0.25*Math.sin(t*0.9);
  for(let i=0;i<np;i++){
    const r0=(st.ys[i]-st.fy0)*st.finv;
    const f=0.55+0.45*Math.sin(t*st.fs[i]+st.fp[i])*Math.sin(t*st.fs[i]*0.63+st.fp[i]*1.7);
    let e=(0.16+0.84*r0*r0)*f*gust;
    e*=0.7+0.3*Math.sin(st.ys[i]*0.09-t*2.6+st.fp[i]*2);
    st.polys[i].style.fillOpacity=(0.06+Math.min(1,e)*0.6).toFixed(3);
  }
}
let ctxSnakeState=null;
function ctxSnakeNeighbors(r,c,cols,rows){
  const p=((r%2)+2)%2;
  const ds=p===0?[[0,1],[0,-1],[-1,0],[-1,-1],[1,0],[1,-1]]:[[0,1],[0,-1],[-1,1],[-1,0],[1,1],[1,0]];
  const out=[];
  for(const d of ds) out.push({r:(((r+d[0])%rows)+rows)%rows, c:(((c+d[1])%cols)+cols)%cols});
  return out;
}
function ctxSnakeSpawn(S,rows,cols){
  if(S.snakes.length>=5) return;
  const edge=(Math.random()*4)|0, len=3+((Math.random()*2)|0), cells=[];
  if(edge===0){const c=(Math.random()*cols)|0,r=-len-1; for(let i=0;i<len;i++) cells.push({r:r-i,c});}
  else if(edge===1){const c=(Math.random()*cols)|0,r=rows+len; for(let i=0;i<len;i++) cells.push({r:r+i,c});}
  else if(edge===2){const r=(Math.random()*rows)|0,c=-len-1; for(let i=0;i<len;i++) cells.push({r,c:c-i});}
  else{const r=(Math.random()*rows)|0,c=cols+len; for(let i=0;i<len;i++) cells.push({r,c:c+i});}
  const br=0.6+0.4*(S.snakes.length/4);
  S.snakes.push({cells,edge,entering:true,br:br,maxLen:10});
}
function ctxSnakeFood(S,rows,cols){
  const occ=new Set();
  for(const sn of S.snakes) for(const cell of sn.cells){
    if(cell.r>=0&&cell.r<rows&&cell.c>=0&&cell.c<cols) occ.add(cell.r*cols+cell.c);
  }
  for(const f of S.food) occ.add(f);
  if(occ.size>=rows*cols) return false;
  let f=0,tries=0;
  do{f=(Math.random()*rows*cols)|0;tries++;}while(occ.has(f)&&tries<300);
  if(occ.has(f)) return false;
  S.food.push(f);
  return true;
}
function ctxSnakeStepState(S,rows,cols,xs,ys){
  const occ=new Set(),booked=new Set();
  for(const sn of S.snakes){
    for(const cell of sn.cells){
      if(cell.r<0||cell.r>=rows||cell.c<0||cell.c>=cols) continue;
      occ.add(cell.r+","+cell.c);
    }
  }
  const foodSet=new Set(S.food);
  for(const sn of S.snakes){
    const head=sn.cells[0];
    let nh;
    if(sn.entering){
      nh=sn.edge===0?{r:head.r+1,c:head.c}
        :sn.edge===1?{r:head.r-1,c:head.c}
        :sn.edge===2?{r:head.r,c:head.c+1}
        :{r:head.r,c:head.c-1};
      const onG=nh.r>=0&&nh.r<rows&&nh.c>=0&&nh.c<cols;
      if(onG&&occ.has(nh.r+","+nh.c)) continue;
      if(onG) sn.entering=false;
    }else{
      const cands=ctxSnakeNeighbors(head.r,head.c,cols,rows);
      const free=cands.filter(cc=>!occ.has(cc.r+","+cc.c));
      let pick;
      if(!free.length){
        const myTail=sn.cells[sn.cells.length-1];
        const ownTail=cands.find(cc=>cc.r===myTail.r&&cc.c===myTail.c);
        if(ownTail){sn.stall=0;pick=ownTail;}
        else{
          sn.stall=(sn.stall||0)+1;
          if(sn.stall>15){
            sn.stall=0;
            const selfSet=new Set(sn.cells.map(cc=>cc.r+","+cc.c));
            const selfCands=cands.filter(cc=>selfSet.has(cc.r+","+cc.c));
            if(selfCands.length) pick=selfCands[(Math.random()*selfCands.length)|0];
            else continue;
          }
          else continue;
        }
      }else{sn.stall=0;}
      if(free.length&&S.food.length){
        let best=[],bestD=1e9;
        for(const cc of free){
          const fi=cc.r*cols+cc.c;
          let fd=1e9;
          for(const f of S.food) fd=Math.min(fd,Math.hypot(xs[fi]-xs[f],ys[fi]-ys[f]));
          if(fd<bestD-0.5){bestD=fd;best=[cc];}
          else if(fd<=bestD+0.5) best.push(cc);
        }
        pick=best[(Math.random()*best.length)|0];
      }else if(free.length) pick=free[(Math.random()*free.length)|0];
      if(!pick) continue;
      nh={r:pick.r,c:pick.c};
    }
    const onGrid=nh.r>=0&&nh.r<rows&&nh.c>=0&&nh.c<cols;
    const fIdx=onGrid?nh.r*cols+nh.c:-1;
    const eating=onGrid&&!sn.entering&&foodSet.has(fIdx);
    const tailCell=sn.cells[sn.cells.length-1];
    const tailKey=tailCell.r+","+tailCell.c;
    const tailUnique=sn.cells.every(c=>c.r!==tailCell.r||c.c!==tailCell.c);
    if(!eating&&onGrid&&!booked.has(tailKey)&&tailUnique) occ.delete(tailKey);
    if(onGrid){occ.add(nh.r+","+nh.c);booked.add(nh.r+","+nh.c);}
    sn.cells.unshift(nh);
    if(eating) S.food=S.food.filter(f=>f!==fIdx);
    if(!(eating&&sn.cells.length<(sn.maxLen||10))) sn.cells.pop();
  }
}
function ctxSnakeStep(st,dt){
  const cols=st.c,rows=st.r,n=st.polys.length;
  let S=st.snk;
  if(!S){
    S=(ctxSnakeState&&ctxSnakeState.c===cols&&ctxSnakeState.r===rows&&ctxSnakeState.N===n)
      ?ctxSnakeState
      :{snakes:[],food:[],t:0,stepT:0,stepInt:0.28,c:cols,r:rows,N:n};
    st.snk=S;
    if(!S.snakes.length){for(let i=0;i<5;i++)ctxSnakeSpawn(S,rows,cols);ctxSnakeFood(S,rows,cols);ctxSnakeFood(S,rows,cols);}
  }
  S.t+=dt;
  S.stepT+=dt;
  if(S.stepT>=S.stepInt){S.stepT-=S.stepInt;ctxSnakeStepState(S,rows,cols,st.xs,st.ys);}
  let guard=0;
  while(S.food.length<2&&guard++<8){if(!ctxSnakeFood(S,rows,cols)) break;}
  const pulse=(0.34+0.18*Math.sin(S.t*5)).toFixed(3);
  for(const f of S.food) st.polys[f].style.fillOpacity=pulse;
  for(const sn of S.snakes){
    for(let i=0;i<sn.cells.length;i++){
      const cell=sn.cells[i];
      if(cell.r<0||cell.r>=rows||cell.c<0||cell.c>=cols) continue;
      st.polys[cell.r*cols+cell.c].style.fillOpacity=((i===0?0.74:0.42)*sn.br).toFixed(3);
    }
  }
}
function ctxRipStep(st,ts){
  const dt=st.last?Math.min(0.1,(ts-st.last)/1000):0.016; st.last=ts;
  let mode=(typeof serverUi!=='undefined'&&serverUi.hex_idle_ctx)||'raindrop';
  if(mode==='random') mode=ctxIdleRoll||CTX_IDLE_KINDS[0];
  if(mode==='raining'){ctxRainStep(st,dt);return;}
  if(mode==='flame'){ctxFlameStep(st,dt,ts/1000);return;}
  if(mode==='matrix'){ctxRainStep(st,dt,CTX_RAIN_MATRIX);return;}
  if(mode==='snake'){ctxSnakeStep(st,dt);return;}
  if(!st.target) st.target=5+((Math.random()*6)|0);
  st.list=st.list.filter(r=>(r.t+=dt)<r.dur);
  if(!st.list.length) st.target=5+((Math.random()*6)|0);
  if(st.list.length<st.target){
    const i=(Math.random()*st.polys.length)|0;
    st.list.push({x:st.xs[i],y:st.ys[i],t:0,dur:1+2*Math.random()});
  }
  const Rr=Math.hypot(st.W,st.H)/2;
  for(let i=0;i<st.polys.length;i++){
    let e=0;
    for(const r of st.list){
      const rad=(r.t/r.dur)*Rr;
      const dx=st.xs[i]-r.x, dy=st.ys[i]-r.y;
      const d=Math.sqrt(dx*dx+dy*dy);
      const xx=1-Math.abs(d-rad)/16;
      if(xx>0) e=Math.max(e, xx*xx*(1-0.4*(r.t/r.dur)));
    }
    st.polys[i].style.fillOpacity=(0.06+e*0.5).toFixed(3);
  }
}
function ctxRipFrame(ts){
  const st=ctxRip;
  if(!st) return;
  ctxRipStep(st,ts);
  requestAnimationFrame(ctxRipFrame);
}
function ctxHexBuild(c,w){
  const wrap=document.getElementById('ctx-hex-wrap');
  const g=1;
  /* half-size hexes: same footprint, ~4x the cells */
  const w2=w/2, sx2=w2+g, h2=w2*1.1547, sy2=h2*0.75+g*0.87;
  const c2=Math.max(8, Math.floor((wrap.clientWidth-g)/(w2+g)-0.5));
  const h0=w*1.1547, sy0=h0*0.75+g*0.87;
  const oldH=3*sy0+h0*0.25;
  const r=Math.max(3, Math.round((oldH-h2*0.25)/sy2));
  const N=c2*r;
  const usedW=c2*sx2+sx2/2-g, usedH=r*sy2+h2*0.25;
  const pts=(cx,cy)=>[0,1,2,3,4,5].map(k=>{const a=Math.PI/3*k-Math.PI/2;
    return (cx+Math.cos(a)*h2/2).toFixed(1)+','+(cy+Math.sin(a)*h2/2).toFixed(1)}).join(' ');
  let p='';
  for(let i=0;i<N;i++){
    const row=Math.floor(i/c2), col=i%c2;
    p+='<polygon points="'+pts(w2/2+col*sx2+(row%2?sx2/2:0), h2/2+row*sy2)+'"/>';
  }
  wrap.innerHTML='<svg viewBox="0 0 '+usedW.toFixed(1)+' '+usedH.toFixed(1)+'" aria-hidden="true">'+p+'</svg>';
  const xs=[],ys=[];
  for(let i=0;i<N;i++){
    const row=Math.floor(i/c2), col=i%c2;
    xs.push(w2/2+col*sx2+(row%2?sx2/2:0)); ys.push(h2/2+row*sy2);
  }
  ctxHS={c:c2,r:r,N:N,key:c+'|'+w.toFixed(2)+'|'+wrap.clientWidth,polys:Array.from(wrap.querySelectorAll('polygon')),xs:xs,ys:ys,W:usedW,H:usedH};
  let fcv=wrap.querySelector('#ctx-fall-cv');
  if(!fcv){fcv=document.createElement('canvas');fcv.id='ctx-fall-cv';fcv.setAttribute('aria-hidden','true');wrap.appendChild(fcv);}
}
let ctxSweep=null,ctxLast=null;
function ctxSweepApply(el,base){
  el.style.setProperty('--base',base);
  if(!el.classList.contains('on'))ctxHexAssignFlicker(el);
  el.classList.add('on');
  el.style.fillOpacity='';
}
function ctxSweepDark(el){
  el.classList.remove('on');
  el.style.removeProperty('--base');
  el.style.removeProperty('--cd');
  el.style.removeProperty('--dl');
}
function ctxBaseCol(col,target){return (0.18+0.72*(target>1?col/(target-1):0)).toFixed(3);}
function ctxStartRip(){
  if(ctxRip||!ctxHS)return;
  if(((typeof serverUi!=='undefined'&&serverUi.hex_idle_ctx)||'raindrop')==='random') ctxIdleRoll=CTX_IDLE_KINDS[(Math.random()*CTX_IDLE_KINDS.length)|0];
  ctxRip={polys:ctxHS.polys,xs:ctxHS.xs,ys:ctxHS.ys,W:ctxHS.W,H:ctxHS.H,c:ctxHS.c,r:ctxHS.r,list:[],target:0,last:0};
  requestAnimationFrame(ctxRipFrame);
}
function ctxApplyInstant(act,cols){
  ctxHS.polys.forEach((el,i)=>{
    const row=Math.floor(i/ctxHS.c), col=i%ctxHS.c;
    const rank=col*ctxHS.r+row;
    if(rank<act){
      el.style.setProperty('--base',ctxBaseCol(col,cols));
      if(!el.classList.contains('on'))ctxHexAssignFlicker(el);
      el.classList.add('on');
      el.style.fillOpacity='';
    }else{
      el.classList.remove('on');
      el.style.removeProperty('--base');
      el.style.removeProperty('--cd');
      el.style.removeProperty('--dl');
    }
  });
}
// Band-style fill sweep on EVERY context change: the front crosses the whole grid in
// 1.0 s, so a change of X% takes X/100 s. Grows left-to-right, shrinks right-to-left;
// wavy per-column edge + sparse scatter in the band window copy the prefill bands.
// Hexes settle into the gradient bar at the end; landing on 0% hands off to the idle ripple.
function ctxSweepFrame(ts){
  if(!ctxSweep||!ctxHS){ctxSweep=null;return;}
  const S=ctxSweep;
  const dCols=S.target-S.prev;
  const frac=dCols===0?1:Math.min(1,(ts-S.start)/1000*ctxHS.c/Math.abs(dCols));
  const f=S.prev+dCols*frac;
  const done=frac>=1;
  const grow=dCols>0;
  const c=ctxHS.c,r=ctxHS.r,polys=ctxHS.polys;
  for(let i=0;i<polys.length;i++){
    const col=i%c,row=Math.floor(i/c),rank=col*r+row,el=polys[i];
    const onTarget=rank<S.act;
    const edge=f+S.wob[col]*(grow?1:-1);
    let vis=done?onTarget:(grow?(onTarget&&col<=edge):col<edge);
    if(!done&&Math.abs(col-edge)<0.9) vis=Math.random()<0.5?!vis:vis;
    if(vis) ctxSweepApply(el,ctxBaseCol(col,Math.max(1,S.target)));
    else if(el.classList.contains('on')) ctxSweepDark(el);
  }
  if(done){
    ctxSweep=null;
    if(S.act===0) ctxStartRip();
    else{ctxFlashLast(S.act);ctxSwapMake(S.act);}
    return;
  }
  requestAnimationFrame(ctxSweepFrame);
}
let ctxSwap=null;
function ctxSwapRestore(p){
  if(!ctxHS||!ctxLast)return;
  const c=ctxHS.c;
  const cols=Math.max(1,Math.ceil(ctxLast.act/ctxHS.r));
  const fEl=ctxHS.polys[p.f],dEl=ctxHS.polys[p.d];
  if(fEl)fEl.classList.remove('trade');
  if(dEl)dEl.classList.remove('trade');
  if(fEl)ctxSweepApply(fEl,ctxBaseCol(Math.floor(p.f/c),cols));
  if(dEl)ctxSweepDark(dEl);
}
function ctxSwapClear(){
  if(!ctxSwap)return;
  ctxSwap.forEach(function(p){clearTimeout(p.timer);});
  ctxSwap.forEach(ctxSwapRestore);
  ctxSwap=null;
}
function ctxSwapPulse(p,on){
  if(!ctxHS||!ctxLast||!ctxSwap)return;
  const c=ctxHS.c;
  const cols=Math.max(1,Math.ceil(ctxLast.act/ctxHS.r));
  const fEl=ctxHS.polys[p.f],dEl=ctxHS.polys[p.d];
  if(!fEl||!dEl)return;
  if(on){ctxSweepDark(fEl);ctxSweepApply(dEl,ctxBaseCol(Math.floor(p.d/c),cols));}
  else{ctxSweepApply(fEl,ctxBaseCol(Math.floor(p.f/c),cols));ctxSweepDark(dEl);}
}
function ctxSwapCycle(p){
  // short rest on a random clock, then pulse: edge hex fades out, neighbor fades
  // in, hold a beat, revert — high duty cycle so the whole leading edge shimmers
  p.timer=setTimeout(function(){
    ctxSwapPulse(p,true);
    p.timer=setTimeout(function(){
      ctxSwapPulse(p,false);
      p.first=false;
      ctxSwapCycle(p);
    },350+Math.random()*450);
  },p.first?(Math.random()*1200):(350+Math.random()*750));
}
function ctxSwapMake(act){
  ctxSwapClear();
  if(serverUi.reduce_motion||act<=0||!ctxHS||!ctxLast)return;
  const c=ctxHS.c,r=ctxHS.r;
  const cols=Math.max(1,Math.ceil(act/r));
  if(cols<1||cols+1>c)return;
  const pairs=[];
  for(let k=0;k<r;k++){
    const f=k*c+(cols-1),d=k*c+cols;
    if((cols-1)*r+k>=act)continue;
    if(f<0||f>=ctxHS.N||d<0||d>=ctxHS.N)continue;
    pairs.push({f:f,d:d,first:true});
  }
  pairs.forEach(function(p){
    if(ctxHS.polys[p.f])ctxHS.polys[p.f].classList.add('trade');
    if(ctxHS.polys[p.d])ctxHS.polys[p.d].classList.add('trade');
    ctxSwapCycle(p);
  });
  ctxSwap=pairs;
}
function ctxFlashLast(act){
  if(serverUi.reduce_motion||!ctxHS||act<=0)return;
  const c=ctxHS.c,r=ctxHS.r;
  const rank=act-1,col=Math.floor(rank/r),row=rank%r;
  const el=ctxHS.polys[row*c+col];
  if(!el)return;
  el.style.fillOpacity='1';
  setTimeout(function(){el.style.fillOpacity='';},350);
}
function ctxFrontCols(ts){
  const S=ctxSweep,d=Math.abs(S.target-S.prev);
  return S.prev+(S.target-S.prev)*(d?Math.min(1,(ts-S.start)/1000*ctxHS.c/d):1);
}
function ctxHexSet(pct){
  const c=typeof ExpertMap!=='undefined'?ExpertMap.cols():0;
  const w=typeof ExpertMap!=='undefined'?ExpertMap.cellW():0;
  if(!c||!w) return;
  const cw=document.getElementById('ctx-hex-wrap').clientWidth;
  if(!ctxHS||ctxHS.key!==c+'|'+w.toFixed(2)+'|'+cw){ctxHexBuild(c,w); if(ctxRip)ctxSnakeState=ctxRip.snk||ctxSnakeState; ctxRip=null; ctxSweep=null;ctxLast=null;if(ctxSwap){ctxSwap.forEach(function(p){clearTimeout(p.timer);});ctxSwap=null;}}
  if(!ctxHS) return;
  const act=Math.round(Math.max(0,Math.min(100,pct))/100*ctxHS.N);
  const cols=Math.ceil(act/ctxHS.r);
  const prev=ctxLast;
  if(prev&&prev.act===act&&prev.cols===cols) return;
  if(ctxRip&&act>0){ctxSnakeState=ctxRip.snk||ctxSnakeState;ctxRip=null;
    ctxHS.polys.forEach(el=>{el.style.fillOpacity='';el.style.fill='';});}
  ctxLast={act:act,cols:cols};
  ctxSwapClear();
  if(act>0&&!serverUi.reduce_motion)ctxFallStart();else ctxFallStop();
  if(serverUi.reduce_motion){
    ctxSweep=null;
    ctxApplyInstant(act,Math.max(1,cols));
    if(act===0) ctxStartRip();
    return;
  }
  const from=ctxSweep?ctxFrontCols(performance.now()):(prev?prev.cols:0);
  ctxSweep={start:performance.now(),act:act,prev:from,target:cols,wob:Array.from({length:ctxHS.c},()=>(Math.random()-0.5)*1.4)};
  requestAnimationFrame(ctxSweepFrame);
}
function ctxHexSyncMotion(){
  document.documentElement.classList.toggle('ctx-reduce-motion',!!serverUi.reduce_motion);
  if(!serverUi.reduce_motion&&ctxLast&&ctxLast.act>0)ctxFallStart();else ctxFallStop();
}
/* Falling hexes (owner spec 0.1.644, grid-locked rework 0.1.645): random hexes
   ride the grid rows right-to-left at cell size, drag a slight tail, and merge
   into the frontier cell of their row on arrival. Canvas overlay inside
   #ctx-hex-wrap; the shared HexFall module in expert_map.js does the motion.
   Runs only while the bar is lit; reduce-motion keeps it off. */
let ctxFall=null,ctxFallRAF=0,ctxFallLast=0,ctxFallTheme='',ctxFallRGB=[56,189,248];
function ctxFallParseColor(){
  const raw=getComputedStyle(document.documentElement).getPropertyValue('--ctx-hex').trim();
  const o=document.createElement('span');o.style.color=raw||'#38bdf8';
  document.documentElement.appendChild(o);
  const m=getComputedStyle(o).color.match(/[\d.]+/g);o.remove();
  ctxFallRGB=m?[+m[0],+m[1],+m[2]]:[56,189,248];
}
function ctxFallFrame(){
  ctxFallRAF=0;
  if(!ctxHS||!ctxFall||!ctxLast||ctxLast.act<=0||serverUi.reduce_motion){ctxFallStop();return;}
  const wrap=document.getElementById('ctx-hex-wrap');
  const fcv=wrap&&wrap.querySelector('#ctx-fall-cv');
  if(!fcv){ctxFallStop();return;}
  const th=document.documentElement.dataset.theme||'';
  if(th!==ctxFallTheme){ctxFallTheme=th;ctxFallParseColor();}
  const dpr=Math.min(2,devicePixelRatio||1);
  const cw=wrap.clientWidth,ch=wrap.clientHeight;
  if(!cw||!ch){ctxFallRAF=requestAnimationFrame(ctxFallFrame);return;}
  if(fcv.width!==Math.round(cw*dpr)||fcv.height!==Math.round(ch*dpr)){fcv.width=Math.round(cw*dpr);fcv.height=Math.round(ch*dpr);}
  const g=fcv.getContext('2d');
  const sc=cw/ctxHS.W*dpr;
  g.setTransform(sc,0,0,sc,0,0);
  g.clearRect(0,0,ctxHS.W,ctxHS.H);
  const now=performance.now();
  const dt=ctxFallLast?Math.min(0.1,(now-ctxFallLast)/1000):0.016;
  ctxFallLast=now;
  const frontCol=ctxSweep?ctxFrontCols(now):(ctxLast?ctxLast.cols:0);
  const fc=Math.max(0,Math.min(ctxHS.c-1,Math.floor(frontCol)-1));
  const pitch=ctxHS.xs.length>1?ctxHS.xs[1]-ctxHS.xs[0]:6;
  const h2=(pitch-1)*1.1547;
  const rowYs=[];for(let k=0;k<ctxHS.r;k++)rowYs.push(ctxHS.ys[k*ctxHS.c]);
  const opts={x:0,y:0,w:ctxHS.W,h:ctxHS.H,r:h2*0.47,speed:ctxHS.W*0.21,
    color:ctxFallRGB,rows:ctxHS.r,rowY:function(k){return rowYs[k];},
    frontX:function(row){
      return ctxHS.xs[Math.max(0,Math.min(ctxHS.r-1,row))*ctxHS.c+fc];
    }};
  ctxFall.step(dt,opts);
  ctxFall.draw(g,opts);
  g.globalAlpha=1;
  ctxFallRAF=requestAnimationFrame(ctxFallFrame);
}
function ctxFallStart(){
  if(ctxFallRAF||!window.HexFall)return;
  if(!ctxFall){ctxFall=window.HexFall.create();ctxFallParseColor();ctxFallTheme=document.documentElement.dataset.theme||'';}
  ctxFallLast=0;
  ctxFallRAF=requestAnimationFrame(ctxFallFrame);
}
function ctxFallStop(){
  if(ctxFallRAF)cancelAnimationFrame(ctxFallRAF);
  ctxFallRAF=0;
  if(ctxFall)ctxFall.reset();
  const wrap=document.getElementById('ctx-hex-wrap');
  const fcv=wrap&&wrap.querySelector('#ctx-fall-cv');
  if(fcv){const g=fcv.getContext('2d');g.setTransform(1,0,0,1,0,0);g.clearRect(0,0,fcv.width,fcv.height);}
}
const CHARTS=[
  {key:'decode', title:'Decode speed', desc:'tokens per second', unit:'tps', fmt:0},
  {key:'prefill', title:'Prefill speed', desc:'tokens per second', unit:'tps', fmt:0},
  {key:'pcie_mb', title:'PCIe', desc:'MB per second to the GPU', unit:'MB/s', fmt:1},
  {key:'gpu_temp', title:'GPU temp', desc:'degrees C', unit:'°C', fmt:0},
  {key:'context_tokens', title:'Context used', desc:'tokens in the context window', unit:'tokens', fmt:0, compact:1},
  {key:'gpu_util', title:'GPU load', desc:'percent busy', unit:'%', fmt:0},
  {key:'gpu_power', title:'GPU power', desc:'watts', unit:'W', fmt:0},
  {key:'vram_hit', title:'VRAM hit rate', desc:'percent of routed experts', unit:'%', fmt:1},
  {key:'cpu', title:'CPU load', desc:'percent busy', unit:'%', fmt:0},
];
let win=60, points=[], avgPoints=[], view='charts', panel='main', configWritable=false, draftEngines=[];
let selEngine='', lastD=null;
// #engine=NAME in the URL preselects a tab so screenshots and bookmarks work
let serverUi={theme:'aurora',default_chart_window_s:60,reduce_motion:false,temp_unit:'celsius',hex_idle_prefill:'raindrop',hex_idle_ctx:'raindrop',dashboard_mode:'standard'};
let lastUiSig='';
function useFahrenheit(){return (serverUi.temp_unit||'celsius')==='fahrenheit';}
function toTempDisp(c){
  if(c==null||c===''||isNaN(c))return null;
  c=Number(c);
  return useFahrenheit()?c*9/5+32:c;
}
function tempUnitLabel(){return useFahrenheit()?'°F':'°C';}
function fmtTempC(c){const v=toTempDisp(c);return v==null?'—':Math.round(v)+' '+tempUnitLabel();}
function syncTempChartMeta(){
  const c=CHARTS.find(function(x){return x.key==='gpu_temp';});
  if(!c)return;
  c.unit=tempUnitLabel();
  c.desc=useFahrenheit()?'degrees F':'degrees C';
  const ce=chartEls.gpu_temp;
  if(ce){ce.root.querySelector('.chart-desc').textContent=c.desc;}
}
function chartSeriesVal(key,v){
  if(key==='gpu_temp')return toTempDisp(v);
  if(key==='prefill')return capPrefill(v);
  return v;
}
function applyUiPrefs(ui){
  ui=ui||{};
  serverUi={
    theme:ui.theme||'aurora',
    default_chart_window_s:ui.default_chart_window_s||60,
    reduce_motion:!!ui.reduce_motion,
    temp_unit:ui.temp_unit||'celsius',
    hex_idle_prefill:ui.hex_idle_prefill||'raindrop',
    hex_idle_ctx:ui.hex_idle_ctx||'raindrop',
    chart_order:Array.isArray(ui.chart_order)?ui.chart_order.slice(0,64):[],
    dashboard_mode:ui.dashboard_mode==='hex'?'hex':'standard',
  };
  if(document.documentElement.dataset.theme!==serverUi.theme)applyTheme(serverUi.theme,false);
  else document.querySelectorAll('.theme-swatch').forEach(function(el){
    el.classList.toggle('active',el.dataset.theme===serverUi.theme);
  });
  const dw=Number(serverUi.default_chart_window_s)||60;
  if(dw!==win&&RANGES.some(function(r){return r[1]===dw;})){
    win=dw;
    if(rangesEl)rangesEl.querySelectorAll('button').forEach(function(b,i){
      b.classList.toggle('active',RANGES[i][1]===win);
    });
    loadHistory();
  }
  const rm=$('set-reduce-motion'),tu=$('set-temp-unit'),dwEl=$('set-default-win');
  if(rm)rm.checked=serverUi.reduce_motion;
  if(tu)tu.value=serverUi.temp_unit;
  if(dwEl)dwEl.value=String(dw);
  const hp=$('set-hex-idle-prefill'),hc=$('set-hex-idle-ctx');
  if(hp)hp.value=serverUi.hex_idle_prefill;
  if(hc)hc.value=serverUi.hex_idle_ctx;
  if(typeof ExpertMap!=='undefined'&&ExpertMap.setIdleAnim)ExpertMap.setIdleAnim(serverUi.hex_idle_prefill);
  ctxHexSyncMotion();
  syncTempChartMeta();
  applyChartOrder();
  applyDashMode(serverUi.dashboard_mode);
  redrawCharts();
}
function chartStyle(){
  const s=getComputedStyle(document.documentElement);
  return {a:s.getPropertyValue('--chart-a').trim()||'#38bdf8',b:s.getPropertyValue('--chart-b').trim()||'#22d3ee',
    grid:s.getPropertyValue('--chart-grid').trim()||'rgba(51,65,85,.55)',muted:s.getPropertyValue('--muted').trim()||'#8fa3bf'};
}
function applyTheme(id,syncServer){
  const t=THEMES.find(x=>x.id===id)||THEMES[0];
  document.documentElement.dataset.theme=t.id;
  if(syncServer!==false)serverUi.theme=t.id;
  document.querySelectorAll('.theme-swatch').forEach(el=>el.classList.toggle('active',el.dataset.theme===t.id));
  if(typeof ExpertMap!=='undefined'&&ExpertMap.refreshTheme)ExpertMap.refreshTheme();
  if(typeof HexDash!=='undefined'&&HexDash.refreshTheme)HexDash.refreshTheme();
  if(typeof HexSaver!=='undefined'&&HexSaver.refreshTheme)HexSaver.refreshTheme();
  const pctEl=$('s-ctx-pct');
  const pctTxt=pctEl?pctEl.textContent:'';
  const pct=pctTxt&&pctTxt!=='—'?parseInt(pctTxt,10):0;
  if(typeof ctxHexSet==='function')ctxHexSet(isNaN(pct)?0:pct);
  ctxHexSyncMotion();
  redrawCharts();
}
function $(id){return document.getElementById(id)}
function fmt(x,d){
  if(x==null||x===''||isNaN(x))return '—';
  const n=Number(x);
  if(d===0)return Math.round(n).toLocaleString();
  return n.toLocaleString(undefined,{maximumFractionDigits:d==null?1:d});
}
function fmtDecode(x){return fmt(x,0);}
function esc(s){return String(s==null?'':s).replace(/&/g,'&amp;').replace(/</g,'&lt;')}
function compact(n){if(n==null||isNaN(n))return '—';n=Number(n);if(n>=1e6)return (n/1e6).toFixed(1)+'M';if(n>=1e3)return Math.round(n/1e3)+'k';return String(Math.round(n))}
let expertMap=null;
try{expertMap=ExpertMap.attach($('hex-wrap'));}catch(e){console.error('expert map',e);}

function showPanel(which){
  panel=which;
  const settings=which==='settings', logs=which==='logs';
  const away=settings||logs;
  $('settings-wrap').classList.toggle('show',settings);
  $('logs-wrap').classList.toggle('show',logs);
  $('main-pane').style.display=away?'none':'';
  $('s-model').style.display=away?'none':'';
  $('s-engine').style.display=away?'none':'';
  $('btn-screensaver').style.display=away?'none':'';
  $('btn-hex').style.display=away?'none':'';
  $('btn-settings').classList.toggle('active',settings);
  $('btn-logs').classList.toggle('active',logs);
  if(settings)loadConfigForm();
  if(logs)loadLogs();
}
let toastTimer=null;
let prevOnline={};
function toast(msg,ok){
  const t=$('toast-pill');
  t.textContent=msg;
  t.className='toast-pill show '+(ok?'ok':'err');
  clearTimeout(toastTimer);
  toastTimer=setTimeout(function(){t.className='toast-pill';},3500);
}
$('view-tabs').addEventListener('click',function(ev){
  const b=ev.target.closest('button[data-view]');if(!b)return;
  if(panel!=='main')showPanel('main');
  view=b.dataset.view;
  $('view-tabs').querySelectorAll('button').forEach(x=>x.classList.toggle('active',x===b));
  $('chart-list').style.display=view==='charts'?'':'none';
  $('req-wrap').classList.toggle('show',view==='requests');
});
$('btn-settings').addEventListener('click',function(){showPanel(panel==='settings'?'main':'settings');});

function hexModeField(){
  const box=$('hex-mode-field');
  if(!box)return;
  const w=Math.max(320,window.innerWidth),h=Math.max(240,window.innerHeight);
  const r=30,dx=r*1.5,dy=Math.sqrt(3)*r;
  const cols=Math.ceil(w/dx)+2,rows=Math.ceil(h/dy)+2;
  let out='';
  for(let c=-1;c<cols;c++){
    const ox=((c%2)+2)%2?dy/2:0;
    for(let rw=-1;rw<rows;rw++){
      const cx=c*dx,cy=rw*dy+ox;
      let pt='';
      for(let i=0;i<6;i++){const a=Math.PI/3*i;pt+=(i?'L':'M')+(cx+r*Math.cos(a)).toFixed(1)+' '+(cy+r*Math.sin(a)).toFixed(1);}
      out+='<path d="'+pt+'Z"/>';
    }
  }
  box.innerHTML='<svg width="100%" height="100%" aria-hidden="true">'+out+'</svg>';
}
let hdLast=null;
function applyDashMode(mode){
  const hex=mode==='hex';
  document.body.classList.toggle('hex-mode',hex);
  const b=$('btn-hex');
  if(b)b.classList.toggle('active',hex);
  if(typeof HexDash!=='undefined'){
    if(hex){HexDash.enter();if(hdLast)HexDash.feed(hdLast.disp,hdLast.gpus,hdLast.on,serverUi.reduce_motion,serverUi.temp_unit);}
    else HexDash.exit();
  }else if(hex)hexModeField();
}
$('btn-hex').addEventListener('click',async function(){
  const next=serverUi.dashboard_mode==='hex'?'standard':'hex';
  serverUi.dashboard_mode=next;
  applyDashMode(next);
  try{
    const j=await (await fetch('/api/config')).json();
    const cfg=j.config||{};
    delete cfg.available_disks;
    cfg.ui=Object.assign({},cfg.ui,{dashboard_mode:next});
    const r=await (await fetch('/api/config',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({config:cfg})})).json();
    if(!r.ok)throw new Error(r.error||'save failed');
  }catch(e){
    serverUi.dashboard_mode=next==='hex'?'standard':'hex';
    applyDashMode(serverUi.dashboard_mode);
    toast('Could not save dashboard mode.',false);
  }
});
$('btn-screensaver').addEventListener('click',function(){if(typeof HexSaver!=='undefined'){HexSaver.enter();if(hdLast)HexSaver.feed(hdLast.disp,hdLast.gpus,hdLast.on,serverUi.reduce_motion);}});
let logActive=null, pendingLog=null;
const LOG_METRICS=[
  {key:'decode',label:'Decode speed',unit:'tps',fmt:0},
  {key:'prefill',label:'Prefill speed',unit:'tps',fmt:0},
  {key:'pcie_mb',label:'PCIe',unit:'MB/s',fmt:1},
  {key:'gpu_util',label:'GPU load',unit:'%',fmt:0},
  {key:'gpu_temp',label:'GPU temp',unit:'°C',fmt:0},
  {key:'gpu_power',label:'GPU power',unit:'W',fmt:0},
  {key:'vram_hit',label:'VRAM hit rate',unit:'%',fmt:1},
  {key:'cpu',label:'CPU load',unit:'%',fmt:0},
  {key:'disk_r',label:'Disk read',unit:'MB/s',fmt:1},
  {key:'disk_w',label:'Disk write',unit:'MB/s',fmt:1},
  {key:'context_tokens',label:'Context used',unit:'tokens',fmt:0,compact:1},
  {key:'ram_gib',label:'System RAM',unit:'GB',fmt:1},
];
function syncLogBtn(){
  const b=$('btn-log');
  b.textContent=logActive?'Stop log':'Start log';
  b.classList.toggle('recording',!!logActive);
  b.title=logActive?'Stop the running log':'Record a log session';
}
function logPost(path,body){
  return fetch(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body||{})}).then(function(r){return r.json();});
}
$('btn-log').addEventListener('click',async function(){
  if(pendingLog)return;
  try{
    if(logActive){
      const id=logActive.id;
      const j=await logPost('/api/log/stop',{id:id});
      if(!j.ok)throw new Error(j.error||'stop failed');
      logActive=null;syncLogBtn();
      pendingLog={id:id};
      $('log-name').value='';
      $('log-modal').classList.add('show');
      setTimeout(function(){$('log-name').focus();},50);
    }else{
      const j=await logPost('/api/log/start');
      if(!j.ok)throw new Error(j.error||'start failed');
      logActive=j.log;syncLogBtn();
      toast('Log started',true);
    }
  }catch(e){toast(String(e.message||e),false);}
});
$('btn-logs').addEventListener('click',function(){showPanel(panel==='logs'?'main':'logs');});
function closeLogModal(){$('log-modal').classList.remove('show');pendingLog=null;}
$('log-save').addEventListener('click',async function(){
  if(!pendingLog)return;
  try{
    const j=await logPost('/api/log/save',{id:pendingLog.id,name:$('log-name').value});
    if(!j.ok)throw new Error(j.error||'save failed');
    closeLogModal();toast('Saved "'+j.name+'"',true);
    if(panel==='logs')loadLogs();
  }catch(e){toast(String(e.message||e),false);}
});
$('log-discard').addEventListener('click',async function(){
  if(!pendingLog)return;
  try{
    await logPost('/api/log/discard',{id:pendingLog.id});
    closeLogModal();toast('Log discarded',true);
    if(panel==='logs')loadLogs();
  }catch(e){toast(String(e.message||e),false);}
});
$('log-name').addEventListener('keydown',function(ev){if(ev.key==='Enter')$('log-save').click();});
function fmtLogDur(s){s=Math.max(0,Math.round(s||0));if(s<60)return s+' s';const m=Math.floor(s/60);if(m<60)return m+' min '+(s%60)+' s';return Math.floor(m/60)+' h '+(m%60)+' min';}
function fmtLogDate(t){return new Date(t*1000).toLocaleString([],{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'});}
async function loadLogs(){
  $('logs-status').textContent='';
  $('logs-compare').innerHTML='';
  let logs=[];
  try{logs=(await (await fetch('/api/logs')).json()).logs||[];}catch(e){}
  const box=$('logs-list');
  if(!logs.length){box.innerHTML='<div class="log-empty">No logs yet. Hit Start log above the graphs to record one.</div>';return;}
  box.innerHTML=logs.map(function(l){
    const badge=l.status==='recording'?'<span class="log-badge">recording</span>':(l.status==='stopped'?'<span class="log-badge">unsaved</span>':'');
    const dur=l.ended_at?(l.ended_at-l.started_at):null;
    return '<div class="log-row" data-id="'+l.id+'">'
      +'<input type="checkbox" class="log-pick" title="Select for comparison">'
      +'<div class="log-main"><div class="log-name">'+esc(l.name||'Untitled')+'</div>'
      +'<div class="log-meta">'+fmtLogDate(l.started_at)+(dur!=null?' · '+fmtLogDur(dur):'')+' · '+l.samples+' samples'+(l.engine?' · '+esc(l.engine):'')+'</div></div>'
      +badge
      +'<button type="button" class="tool log-del" data-id="'+l.id+'">Delete</button>'
      +'</div>';
  }).join('');
  box.querySelectorAll('.log-del').forEach(function(b){
    b.onclick=async function(){
      if(!b.dataset.confirm){b.dataset.confirm='1';b.textContent='Sure?';setTimeout(function(){delete b.dataset.confirm;b.textContent='Delete';},2500);return;}
      try{await logPost('/api/log/discard',{id:Number(b.dataset.id)});loadLogs();}
      catch(e){toast(String(e.message||e),false);}
    };
  });
}
$('logs-compare-btn').addEventListener('click',async function(){
  const ids=Array.prototype.map.call(document.querySelectorAll('.log-pick:checked'),function(c){return Number(c.closest('.log-row').dataset.id);});
  const st=$('logs-status');
  if(ids.length<2){st.textContent='Pick at least two logs to compare.';return;}
  st.textContent='Comparing…';
  try{
    const j=await (await fetch('/api/log/compare?ids='+ids.join(','))).json();
    renderCompare(j.logs||[]);
    st.textContent='';
  }catch(e){st.textContent='Compare failed: '+String(e.message||e);}
});
function renderCompare(logs){
  const out=$('logs-compare');
  if(!logs.length){out.innerHTML='';return;}
  const base=logs[0];
  let html='<table class="cmp-table"><thead><tr><th>Metric</th>'
    +logs.map(function(l,i){return '<th>'+esc(l.name||'Untitled')+(i===0?' <span class="cmp-pct">(base)</span>':'')+'</th>';}).join('')
    +'</tr></thead><tbody>';
  LOG_METRICS.forEach(function(m){
    html+='<tr><td>'+esc(m.label)+'</td>';
    logs.forEach(function(l){
      const raw=l.values[m.key];
      if(raw==null||isNaN(raw)){html+='<td>—</td>';return;}
      const v=m.key==='gpu_temp'?toTempDisp(raw):raw;
      const unit=m.key==='gpu_temp'?tempUnitLabel():m.unit;
      const shown=m.compact?compact(v):fmt(v,m.fmt);
      const bv=base.values[m.key];
      const pct=(bv!=null&&!isNaN(bv)&&bv!==0)?' <span class="cmp-pct">'+Math.round(raw/bv*100)+'%</span>':'';
      html+='<td>'+shown+' '+unit+pct+'</td>';
    });
    html+='</tr>';
  });
  html+='</tbody></table>';
  out.innerHTML=html;
}
const chartList=$('chart-list');
const chartEls={};
let chartDefs=CHARTS.slice(), lastDriveSig=null;
function driveSafe(n){return String(n==null?'':n).replace(/[^A-Za-z0-9_]/g,'_');}
function diskCharts(drives){
  const out=[];
  (drives||[]).forEach(function(d){
    out.push({key:'drives.'+driveSafe(d.name)+'.r', title:'Disk read · '+d.name, desc:'MB per second', unit:'MB/s', fmt:1});
    out.push({key:'drives.'+driveSafe(d.name)+'.w', title:'Disk write · '+d.name, desc:'MB per second', unit:'MB/s', fmt:1});
  });
  return out;
}
function buildChartDom(defs){
  chartList.innerHTML='';
  Object.keys(chartEls).forEach(function(k){delete chartEls[k];});
  defs.forEach(function(c){
    const div=document.createElement('div');div.className='chart';div.dataset.key=c.key;
    div.innerHTML='<div class="chart-top"><div><div class="chart-title"></div><div class="chart-desc"></div></div>'
      +'<div class="chart-stats"></div><div class="chart-now">—</div></div><canvas></canvas>';
    div.querySelector('.chart-title').textContent=c.title;
    div.querySelector('.chart-desc').textContent=c.desc;
    chartList.appendChild(div);
    chartEls[c.key]={root:div, stats:div.querySelector('.chart-stats'), now:div.querySelector('.chart-now'), cv:div.querySelector('canvas')};
  });
}
function syncDriveCharts(drives){
  const sig=JSON.stringify((drives||[]).map(function(d){return d.name;}));
  if(sig===lastDriveSig)return;
  lastDriveSig=sig;
  const dc=diskCharts(drives);
  chartDefs=CHARTS.slice(0,4).concat(dc,CHARTS.slice(4));
  applyChartOrder();
}
let diskSig=null, diskRowEls={};
function renderDiskRows(drives){
  const sig=JSON.stringify((drives||[]).map(function(d){return d.name;}));
  if(sig!==diskSig){
    diskSig=sig;diskRowEls={};
    const box=$('host-disks');box.innerHTML='';
    (drives||[]).forEach(function(d){
      [['r','read'],['w','write']].forEach(function(pair){
        const row=document.createElement('div');row.className='kv';
        const sp=document.createElement('span');sp.textContent=d.name+' '+pair[1];
        const b=document.createElement('b');b.textContent='—';
        row.appendChild(sp);row.appendChild(b);box.appendChild(row);
        diskRowEls[d.name+pair[0]]=b;
      });
    });
  }
  (drives||[]).forEach(function(d){
    const er=diskRowEls[d.name+'r'];if(er)er.textContent=d.r!=null?fmt(d.r,1)+' MB/s':'—';
    const ew=diskRowEls[d.name+'w'];if(ew)ew.textContent=d.w!=null?fmt(d.w,1)+' MB/s':'—';
  });
}
buildChartDom(chartDefs);
function applyChartOrder(){
  const order=serverUi.chart_order||[];
  if(order.length){
    const idx=function(k){const i=order.indexOf(k);return i<0?Infinity:i;};
    chartDefs=chartDefs.slice().sort(function(a,b){return idx(a.key)-idx(b.key);});
  }
  buildChartDom(chartDefs);
  renderChartOrderBlocks();
}
function renderChartOrderBlocks(){
  const box=$('chart-order-list');
  if(!box)return;
  box.innerHTML=chartDefs.map(function(c){
    return '<div class="gorder-block" draggable="true" data-key="'+esc(c.key)+'"><span class="gorder-grip">\u22ee\u22ee</span>'+esc(c.title)+'</div>';
  }).join('');
}
function chartOrderFromBlocks(){
  return Array.from($('chart-order-list').children).map(function(el){return el.dataset.key;});
}
(function(){
  const box=$('chart-order-list');
  let gKey=null;
  const blockByKey=function(k){return Array.from(box.children).find(function(el){return el.dataset.key===k;});};
  box.addEventListener('dragstart',function(ev){
    const el=ev.target.closest('.gorder-block');
    if(!el)return;
    gKey=el.dataset.key;
    ev.dataTransfer.effectAllowed='move';
    try{ev.dataTransfer.setData('text/plain',gKey);}catch(e){}
    el.classList.add('dragging');
  });
  box.addEventListener('dragover',function(ev){
    if(!gKey)return;
    ev.preventDefault();
    const over=ev.target.closest('.gorder-block');
    if(!over||over.dataset.key===gKey)return;
    const dragEl=blockByKey(gKey);
    if(!dragEl||dragEl===over)return;
    const r=over.getBoundingClientRect();
    box.insertBefore(dragEl,(ev.clientY<r.top+r.height/2)?over:over.nextSibling);
  });
  box.addEventListener('drop',function(ev){ev.preventDefault();});
  box.addEventListener('dragend',function(){
    const el=blockByKey(gKey);
    if(el)el.classList.remove('dragging');
    gKey=null;
  });
})();

function stats(vals){
  const v=vals.filter(x=>x!=null&&!isNaN(x));if(!v.length)return null;
  const min=Math.min.apply(null,v),max=Math.max.apply(null,v);
  const avg=v.reduce((a,b)=>a+b,0)/v.length;
  return {min,max,avg};
}
function capPrefill(v){return (v==null||isNaN(v))?v:Math.min(v,15000);}
function statsActive(series,key){
  let v=series.map(p=>p[key]);
  if(key==='prefill')v=v.map(capPrefill);
  v=v.filter(x=>x!=null&&!isNaN(x)&&x>0);
  if(!v.length)return null;
  return {min:Math.min.apply(null,v),max:Math.max.apply(null,v),avg:v.reduce((a,b)=>a+b,0)/v.length};
}
function updateActiveAverages(){
  const da=statsActive(avgPoints,'decode');
  const pa=statsActive(avgPoints,'prefill');
  $('s-decode-avg').textContent=da?fmtDecode(da.avg):'—';
  $('s-prefill-avg').textContent=pa?fmt(pa.avg,0):'—';
}
const NICE_STEPS=[10,20,50,100,120,150,160,200,250,300,400,500,600,800,1000,1200,1500,2000,3000,4000,5000,8000,10000,16000,20000,32000,50000];
function niceMax(v){for(let i=0;i<NICE_STEPS.length;i++){if(NICE_STEPS[i]>=v*1.15)return NICE_STEPS[i];}return Math.ceil(v*1.15/10000)*10000;}
function tickLbl(n){return n>=1e6?(+(n/1e6).toFixed(1))+'M':n>=10000?Math.round(n/1000)+'k':n>=1000?(+(n/1000).toFixed(1))+'k':String(Math.round(n));}
function drawLine(cv, series, key, color, zeroBase){
  const dpr=window.devicePixelRatio||1,w=cv.clientWidth,h=cv.clientHeight;if(!w)return;
  if(cv.width!==Math.round(w*dpr)||cv.height!==Math.round(h*dpr)){cv.width=Math.round(w*dpr);cv.height=Math.round(h*dpr);}
  const g=cv.getContext('2d');g.setTransform(dpr,0,0,dpr,0,0);g.clearRect(0,0,w,h);
  const det=h>=280?{grid:6,font:13,yL:true}:h>=150?{grid:4,font:11,yL:true}:h>=80?{grid:3,font:10,yL:false}:{grid:2,font:9,yL:false};
  const pts=[];
  let lastV=null;
  series.forEach(function(p){
    let v=p[key];
    if(v==null){
      // no data at this sample: hold the last value so the line stays continuous
      if(lastV!=null)pts.push({t:p.t,v:lastV});
      return;
    }
    v=chartSeriesVal(key,v);
    lastV=v;
    pts.push({t:p.t,v:v});
  });
  const cs=chartStyle();
  if(!pts.length){g.fillStyle=cs.muted;g.font=Math.max(11,det.font)+'px Chakra Petch,sans-serif';g.textAlign='center';g.fillText('no data in this window',w/2,h/2);return;}
  const vals=pts.map(function(p){return p.v});
  let ymin,ymax;
  if(zeroBase){ymin=0;ymax=niceMax(Math.max.apply(null,vals.concat([40])));}
  else{ymin=Math.min.apply(null,vals);ymax=Math.max.apply(null,vals);}
  const padL=2,padR=2,padT=6,padB=det.font+5,plotW=w-padL-padR,plotH=h-padT-padB;
  const span=ymax-ymin||1;
  g.strokeStyle=cs.grid;g.lineWidth=1;
  for(let i=0;i<=det.grid;i++){const y=padT+plotH*i/det.grid;g.beginPath();g.moveTo(padL,y);g.lineTo(w-padR,y);g.stroke();}
  g.fillStyle=cs.muted;g.font=det.font+'px JetBrains Mono,monospace';g.textAlign='left';
  if(det.yL){for(let i=0;i<=det.grid;i++){const y=padT+plotH*i/det.grid;g.fillText(tickLbl(ymax-span*i/det.grid),padL+2,y+det.font-2);}}
  else if(zeroBase){g.fillText(tickLbl(ymax),padL,padT+det.font);}
  // x by real time; the line stays continuous across missing samples
  const t0=pts[0].t,t1=pts[pts.length-1].t,tspan=(t1-t0)||1;
  const lg=g.createLinearGradient(0,padT,0,padT+plotH);
  lg.addColorStop(0,cs.a);lg.addColorStop(1,cs.b);
  g.strokeStyle=lg;g.lineWidth=2;g.shadowColor=cs.b;g.shadowBlur=serverUi.reduce_motion?0:6;g.beginPath();
  for(let i=0;i<pts.length;i++){
    const p=pts[i];
    const x=padL+((p.t-t0)/tspan)*plotW;
    const y=padT+plotH*(1-(p.v-ymin)/span);
    if(i===0)g.moveTo(x,y);else g.lineTo(x,y);
  }
  g.stroke();g.shadowBlur=0;
  g.fillStyle=cs.muted;g.font=det.font+'px JetBrains Mono,monospace';g.textAlign='left';
  g.fillText(new Date(t0*1000).toLocaleTimeString([],{hour:'numeric',minute:'2-digit'}),padL,h-3);
  g.textAlign='right';g.fillText(new Date(t1*1000).toLocaleTimeString([],{hour:'numeric',minute:'2-digit'}),w-padR,h-3);
}
function redrawCharts(){
  chartDefs.forEach(function(c){
    const ce=chartEls[c.key];drawLine(ce.cv,points,c.key,'#58a6ff',c.key==='decode'||c.key==='prefill');
    let st;
    if(c.key==='decode'||c.key==='prefill')st=statsActive(points,c.key);
    else if(c.key==='gpu_temp')st=stats(points.map(function(p){return toTempDisp(p.gpu_temp);}));
    else st=stats(points.map(function(p){return p[c.key];}));
    const f=c.key==='decode'?fmtDecode:(c.key==='gpu_temp'?function(v){return fmt(v,0);}:function(v){return fmt(v,c.fmt);});
    if(st)ce.stats.textContent='Min '+f(st.min)+' · Max '+f(st.max)+' · Avg '+f(st.avg);
    else ce.stats.textContent='';
  });
  updateActiveAverages();
}
let historyBusy=false;
async function loadHistory(){
  if(historyBusy)return;
  historyBusy=true;
  try{
    const qs=selEngine?'&engine='+encodeURIComponent(selEngine):'';
    const urls=win===600?['/api/history?window=600'+qs]:['/api/history?window='+win+qs,'/api/history?window=600'+qs];
    const rs=await Promise.all(urls.map(function(u){return fetch(u);}));
    const js=await Promise.all(rs.map(function(r){return r.json();}));
    points=js[0].points||[];
    avgPoints=(win===600?points:js[1].points)||[];
    redrawCharts();
  }catch(e){}finally{historyBusy=false;}
}

function kn(n){n=Number(n);const t=n>=1e6?(n/1e6).toFixed(1)+'M':n>=1e5?Math.round(n/1e3)+'k':n>=1e3?(n/1e3).toFixed(1)+'k':String(Math.round(n));
  return n>=1e3?'<span title="'+Number(n).toLocaleString()+'">'+t+'</span>':t;}
function epPath(p){return String(p||'-').replace('/v1/','').replace('chat/completions','chat');}
function clockS(t){const d=new Date(t*1000),p=x=>String(x).padStart(2,'0');
  return p(d.getHours())+':'+p(d.getMinutes())+':'+p(d.getSeconds());}
const rqAccept=r=>(r&&Number(r.drafts_offered)>20)?Math.round(r.drafts_accepted/r.drafts_offered*100):null;
const rqPrefixHit=r=>(r&&Number(r.reused)&&Number(r.prompt_tokens)>0)?Math.round(r.reused/r.prompt_tokens*100):null;
const rqReadOf=r=>(Number(r.prompt_tokens)||0)-(Number(r.reused)||0);
const rqReadRate=r=>rqReadOf(r)/((Number(r.prompt_ms)||0)/1000);
const rqRealRead=r=>Number(r.prompt_ms)>0&&rqReadOf(r)>=512;
function renderRequests(recent,liveReq){
  const tb=$('req-body'),th=$('req-head');
  const rows=[];
  if(liveReq&&(liveReq.state==='reading'||liveReq.state==='generating'))rows.push({live:true,lr:liveReq});
  (recent||[]).forEach(function(r){rows.push({r:r});});
  if(!rows.length){th.innerHTML='';tb.innerHTML='<tr><td colspan="12" class="chart-empty">No recent requests</td></tr>';return;}
  const draft=(recent||[]).some(function(r){return Number(r.drafts_offered)||Number(r.draft_len);});
  const hit=(recent||[]).some(function(r){return Number(r.hit_rate);});
  th.innerHTML='<th>Time</th><th>ID</th><th>Endpoint</th><th class="r">Duration</th><th class="r">Prompt</th>'
    +'<th class="r">Cache</th><th class="r">Prefill</th><th class="r">TTFT</th><th class="r">Output</th><th class="r">Rate</th>'
    +(draft?'<th class="r">Draft</th>':'')+(hit?'<th class="r">Experts</th>':'');
  const td=function(v){return '<td class="r">'+v+'</td>';};
  tb.innerHTML=rows.map(function(row){
    if(row.live){const l=row.lr;
      return '<tr class="live"><td>'+clockS(Date.now()/1000-(Number(l.elapsed_s)||0))+'</td><td>Running</td><td>-</td>'
        +td(fmt(l.elapsed_s,1)+' s')+'<td>-</td><td>-</td><td>-</td><td>-</td>'
        +td(kn(l.generated||0))+'<td>'+fmt(l.tok_s,1)+'</td>'
        +(draft?'<td>-</td>':'')+(hit?'<td>-</td>':'')+'</tr>';
    }
    const r=row.r;
    const odd=r.finish&&r.finish!=='stop'?(r.finish==='error'?'err':'warn'):'';
    return '<tr><td>'+clockS(r.time)+'</td><td class="'+odd+'">'+esc(String(r.id))+(odd?' &middot; '+esc(r.finish):'')+'</td>'
      +'<td>'+epPath(r.path)+'</td>'+td(fmt(r.duration_s,1)+' s')
      +td(Number(r.prompt_tokens)>0?kn(r.prompt_tokens):'-')
      +td(rqPrefixHit(r)!=null?rqPrefixHit(r)+'%':'-')
      +td(rqRealRead(r)?kn(rqReadRate(r)):'-')
      +td(Number(r.ttft_s)?fmt(r.ttft_s,1)+' s':'-')
      +td(Number(r.output_tokens)?kn(r.output_tokens):'-')
      +td(Number(r.decode_tok_s)?fmt(r.decode_tok_s,1):'-')
      +(draft?td(rqAccept(r)!=null?rqAccept(r)+'%':'-'):'')
      +(hit?td(Number(r.hit_rate)?(r.hit_rate*100).toFixed(1)+'%':'-'):'')+'</tr>';
  }).join('');
}

const VERSION=((document.querySelector('script[src*="expert_map"]')||{src:''}).src.split('v=')[1]||'');
let uiMs=250;
function effectiveUiMs(serverMs){
  const ms=Number(serverMs);
  if(!isNaN(ms)&&ms>0)return Math.max(100,Math.min(5000,ms));
  return 250;
}
async function pollLoop(){
  let d=null;
  try{d=await (await fetch('/api/state')).json();}catch(e){setTimeout(pollLoop,uiMs);return;}
  uiMs=effectiveUiMs(d.ui_refresh_ms);
  if(d.log){
    if(!logActive||logActive.id!==d.log.id){logActive=d.log;syncLogBtn();}
  }else if(logActive&&!pendingLog){logActive=null;syncLogBtn();}
  if(d.ui){
    const sig=JSON.stringify(d.ui);
    if(sig!==lastUiSig){lastUiSig=sig;applyUiPrefs(d.ui);}
  }
  const cap=d.capabilities||{};
  const hsn=$('host-stats-note');
  if(hsn)hsn.hidden=!!cap.host_cpu_disk;
  const on=(d.engines||[]).some(e=>e.online);
  for(const e of (d.engines||[])){
    const was=prevOnline[e.name];
    if(was!==undefined&&was!==!!e.online){
      toast(e.name+(e.online?' back online':' went offline'),!!e.online);
    }
    prevOnline[e.name]=!!e.online;
  }
  const disp0=d.display||{};
  if(disp0.app_version&&VERSION&&disp0.app_version!==VERSION){location.reload();return;}
  $('side').classList.toggle('off',!on);
  lastD=d;
  renderState(d);
  loadHistory();
  setTimeout(pollLoop,uiMs);
}

// Renders the whole dashboard for the selected engine. The engine tabs call
// this with the last state payload so a click switches instantly.
function renderState(d){
  const engines=d.engines||[];
  const liveEngines=engines.filter(e=>!(e.details&&e.details.disabled));
  const lead=d.display_engine||'';
  if(selEngine&&!liveEngines.some(e=>e.name===selEngine))selEngine='';
  const act=selEngine?engines.find(e=>e.name===selEngine):null;
  const disp=(act&&act.display)||d.display||{};
  const on=engines.some(e=>e.online);
  const dot=document.querySelector('#s-status .status-dot');
  if(dot)dot.classList.toggle('warn',on&&liveEngines.some(e=>!e.online));
  const tabsEl=$('eng-tabs');
  if(tabsEl){
    const sig=liveEngines.map(e=>e.name).join('|');
    if(tabsEl.dataset.sig!==sig){
      tabsEl.dataset.sig=sig;
      tabsEl.innerHTML='';
      liveEngines.forEach(function(e){
        const b=document.createElement('button');b.type='button';b.textContent=e.name;
        b.addEventListener('click',function(){
          selEngine=selEngine===e.name?'':e.name;
          renderState(lastD);loadHistory();
        });
        tabsEl.appendChild(b);
      });
    }
    const cur=selEngine||lead;
    tabsEl.querySelectorAll('button').forEach(function(b){b.classList.toggle('active',b.textContent===cur);});
  }
  $('s-model').textContent=disp.model||(act?act.name:'no engine');
  $('s-engine').textContent=disp.engine_name||'';
  $('s-status-txt').textContent=disp.status||'offline';
  const decEl=$('s-decode'),preEl=$('s-prefill');
  decEl.textContent=disp.decode_tok_s!=null?fmtDecode(disp.decode_tok_s):'—';
  preEl.textContent=disp.prefill_tok_s!=null?fmt(disp.prefill_tok_s,0):'—';
  decEl.classList.toggle('live',!!disp.decode_live);
  decEl.classList.toggle('hold',disp.decode_tok_s>0&&!disp.decode_live);
  preEl.classList.toggle('live',!!disp.prefill_live);
  preEl.classList.toggle('hold',disp.prefill_tok_s>0&&!disp.prefill_live);
if(expertMap)expertMap.feed(disp.experts_map,!!disp.decode_live,{live:!!disp.prefill_live,tok_s:disp.prefill_tok_s,ref:((d.engines||[]).find(e=>e.online)||{}).type==='llamacpp'?1000:6000});
  hdLast={disp:disp,gpus:d.gpus||[],on:on};
  if(typeof HexDash!=='undefined'&&document.body.classList.contains('hex-mode'))HexDash.feed(disp,d.gpus||[],on,serverUi.reduce_motion,serverUi.temp_unit);
  if(typeof HexSaver!=='undefined'&&HexSaver.active())HexSaver.feed(disp,d.gpus||[],on,serverUi.reduce_motion);
  const em=disp.experts_map;
  $('hex-cap').textContent=disp.experts_slots!=null
    ? Number(disp.experts_slots).toLocaleString()+' experts in VRAM'
    : '—';
  const cu=disp.context_used,cc=disp.context_cap;
  if(cu!=null&&cc){const pct=Math.min(100,cu/cc*100);
    // small ratios (a few tokens against a 1M window) must stay readable:
    // one decimal below 1%, and the hex bar gets a floor so it is never empty
    // while the context is non-zero
    $('s-ctx-pct').textContent=pct>=1?Math.round(pct)+'%':(pct>0?(Math.round(pct*10)/10)+'%':'0%');
    $('s-ctx-tok').textContent=compact(cu)+' / '+compact(cc);
    ctxHexSet(cu>0?Math.max(pct,1.5):0);}else{$('s-ctx-pct').textContent='—';$('s-ctx-tok').textContent='—';ctxHexSet(0);}
  $('s-queue').textContent=disp.queue!=null?disp.queue:'0';
  const gpu=disp.gpu||{};
  $('s-gpu-util').textContent=gpu.util!=null?Math.round(gpu.util)+' %':'—';
  $('s-gpu-temp').textContent=fmtTempC(gpu.temp);
  $('s-gpu-pow').textContent=gpu.power!=null?Math.round(gpu.power)+' W':'—';
  $('s-gpu-mem').textContent=(gpu.mem_gib!=null&&gpu.mem_total_gib!=null)?gpu.mem_gib.toFixed(1)+' / '+gpu.mem_total_gib.toFixed(1)+' GiB':'—';
  $('s-experts').textContent=disp.experts_slots!=null?Number(disp.experts_slots).toLocaleString():'—';
  $('s-experts-gib').textContent=disp.experts_gib!=null?disp.experts_gib+' GB':'—';
  $('s-cpu-info').textContent=(disp.cores&&disp.threads)?disp.cores+' cores · '+disp.threads+' threads':'—';
  $('s-cpu').textContent=disp.cpu_pct!=null?Math.round(disp.cpu_pct)+' %':'—';
  $('s-pcie').textContent=disp.pcie_mb_s!=null?fmt(disp.pcie_mb_s,1)+' MB/s':'—';
  renderDiskRows(disp.drives||[]);
  $('s-ram').textContent=(disp.ram_gib!=null)?disp.ram_gib+(disp.ram_total_gib?' / '+disp.ram_total_gib:'')+' GB':'—';
  renderRequests(disp.recent_requests,disp.live_req);
  syncDriveCharts(disp.drives||[]);
  chartDefs.forEach(function(c){
    const ce=chartEls[c.key];
    let val;
    if(c.key.indexOf('drives.')===0){
      const parts=c.key.split('.');
      const dd=(disp.drives||[]).find(function(x){return driveSafe(x.name)===parts[1];});
      val=dd?dd[parts[2]]:null;
    }else val=disp[c.key];
    if(c.key==='decode')val=disp.decode_live?disp.decode_tok_s:0;
    if(c.key==='prefill')val=disp.prefill_live?disp.prefill_tok_s:0;
    if(c.key==='context_tokens')val=disp.context_used;
    if(c.key==='gpu_util')val=gpu.util;
    if(c.key==='gpu_temp'){ce.now.textContent=fmtTempC(gpu.temp);return;}
    if(c.key==='gpu_power')val=gpu.power;
    if(c.key==='pcie_mb')val=disp.pcie_mb_s;
    if(c.key==='vram_hit')val=disp.hit_rate!=null?disp.hit_rate*100:null;
    if(c.key==='cpu')val=disp.cpu_pct;
    if(val==null){ce.now.textContent='—';return;}
    if(c.key==='decode'){ce.now.textContent=fmtDecode(val)+' '+c.unit;return;}
    ce.now.textContent=(c.compact?compact(val):fmt(val,c.fmt))+' '+c.unit;
  });
}
const rangesEl=$('ranges');
const mEng=/#engine=([^&]+)/.exec(location.hash||'');
if(mEng)selEngine=decodeURIComponent(mEng[1]);
RANGES.forEach(function(r){
  const b=document.createElement('button');b.type='button';b.textContent=r[0];
  if(r[1]===win)b.classList.add('active');
  b.addEventListener('click',function(){win=r[1];rangesEl.querySelectorAll('button').forEach(x=>x.classList.toggle('active',x===b));loadHistory();});
  rangesEl.appendChild(b);
});
THEMES.forEach(function(t){
  const btn=document.createElement('button');btn.type='button';btn.className='theme-swatch';btn.dataset.theme=t.id;
  btn.innerHTML='<div class="chip" style="background:'+t.chip+'"></div><span>'+esc(t.label)+'</span><small>'+esc(t.hint)+'</small>';
  btn.addEventListener('click',function(){applyTheme(t.id);});
  $('theme-pick').appendChild(btn);
});
$('set-reduce-motion').onchange=function(){serverUi.reduce_motion=this.checked;ctxHexSyncMotion();redrawCharts();};
$('set-default-win').onchange=function(){const v=Number(this.value);if(!RANGES.some(r=>r[1]===v))return;win=v;serverUi.default_chart_window_s=v;
  rangesEl.querySelectorAll('button').forEach(function(b,i){b.classList.toggle('active',RANGES[i][1]===win);});loadHistory();};
$('set-temp-unit').onchange=function(){serverUi.temp_unit=this.value;syncTempChartMeta();redrawCharts();};
$('set-hex-idle-prefill').onchange=function(){serverUi.hex_idle_prefill=this.value;if(typeof ExpertMap!=='undefined'&&ExpertMap.setIdleAnim)ExpertMap.setIdleAnim(this.value);};
$('set-hex-idle-ctx').onchange=function(){serverUi.hex_idle_ctx=this.value;if(this.value==='random')ctxIdleRoll=CTX_IDLE_KINDS[(Math.random()*CTX_IDLE_KINDS.length)|0];};
function syncDisplayEngineOptions(){const sel=$('set-display-engine'),cur=sel.value;
  sel.innerHTML='<option value="">First online engine</option>'+draftEngines.filter(e=>e.name).map(e=>'<option value="'+esc(e.name)+'">'+esc(e.name)+'</option>').join('');
  if(cur)sel.value=cur;}
function renderEngineCards(){
  $('eng-list').innerHTML=draftEngines.map(function(e,i){
    const dis=e.enabled===false;
    const types=ENGINE_TYPES.map(tp=>'<option value="'+tp+'"'+(e.type===tp?' selected':'')+'>'+tp+'</option>').join('');
    return '<div class="eng-card'+(dis?' disabled':'')+'" data-i="'+i+'"><div class="eng-top"><input type="text" data-f="name" value="'+esc(e.name)+'"><select data-f="type">'+types+'</select>'
      +'<label style="font-size:16px;color:var(--muted)"><input type="checkbox" data-f="enabled"'+(dis?'':' checked')+'> enabled</label>'
      +'<button type="button" class="tool" data-rm="'+i+'">Remove</button></div><input type="text" data-f="url" value="'+esc(e.url)+'" style="width:100%"></div>';
  }).join('');
  $('eng-list').querySelectorAll('[data-rm]').forEach(b=>b.onclick=function(){
    if(draftEngines.length<2){$('set-status').textContent='At least one engine is required.';return;}
    draftEngines.splice(Number(this.dataset.rm),1);renderEngineCards();syncDisplayEngineOptions();});
  $('eng-list').querySelectorAll('.eng-card').forEach(function(card){
    const i=Number(card.dataset.i);
    card.querySelectorAll('[data-f]').forEach(function(inp){inp.onchange=function(){
      const f=this.dataset.f;if(f==='enabled')draftEngines[i].enabled=this.checked;else draftEngines[i][f]=this.value.trim();
      if(f==='name')syncDisplayEngineOptions();card.classList.toggle('disabled',draftEngines[i].enabled===false);};});
  });}
function renderDiskChecks(cfg){
  const box=$('set-disks'), avail=cfg.available_disks||[], sel=cfg.disks||[];
  if(!avail.length){box.innerHTML='<span class="set-note">No drives detected on this host.</span>';return;}
  box.innerHTML=avail.map(function(n){
    return '<label><input type="checkbox" value="'+esc(n)+'"'+(sel.indexOf(n)>=0?' checked':'')+'> '+esc(n)+'</label>';
  }).join('');
}
function fillConfigForm(cfg){
  cfg=cfg||{};
  draftEngines=(cfg.engines||[]).map(e=>({name:e.name||'',type:e.type||'auto',url:e.url||'',enabled:e.enabled!==false}));
  $('set-poll-s').value=cfg.poll_interval_s!=null?cfg.poll_interval_s:'';
  $('set-retention-h').value=cfg.retention_hours!=null?cfg.retention_hours:'';
  renderDiskChecks(cfg);
  $('set-ui-ms').value=cfg.ui_refresh_ms!=null?cfg.ui_refresh_ms:'';
  $('set-display-engine').value=cfg.display_engine||'';
  if(cfg.ui){lastUiSig=JSON.stringify(cfg.ui);applyUiPrefs(cfg.ui);}
  renderEngineCards();syncDisplayEngineOptions();}
async function loadConfigForm(){
  $('set-status').textContent='';
  try{const j=await (await fetch('/api/config')).json();
    configWritable=!!j.writable;
    $('set-writable').textContent=configWritable?'':'Config file is read-only on this host.';
    fillConfigForm(j.config||{});}catch(e){$('set-status').textContent='Could not load configuration.';}}
$('set-reload').onclick=loadConfigForm;
let chartH=76;
function applyChartH(){document.documentElement.style.setProperty('--chart-h',chartH+'px');redrawCharts();}
$('chart-h-up').onclick=function(){chartH=Math.min(480,chartH+24);applyChartH();};
$('chart-h-down').onclick=function(){chartH=Math.max(40,chartH-24);applyChartH();};
let sideW=340;
function applySideW(){document.documentElement.style.setProperty('--side-w',sideW+'px');if(typeof ExpertMap!=='undefined'&&ExpertMap.reflow)ExpertMap.reflow();redrawCharts();}
$('side-w-up').onclick=function(){sideW=Math.min(640,sideW+24);applySideW();};
$('side-w-down').onclick=function(){sideW=Math.max(240,sideW-24);applySideW();};
$('eng-add').onclick=function(){draftEngines.push({name:'engine-'+(draftEngines.length+1),type:'auto',url:'http://127.0.0.1:8080',enabled:true});renderEngineCards();syncDisplayEngineOptions();};
$('set-save').onclick=async function(){
  $('set-status').textContent='Saving…';
  const uiMs=Number($('set-ui-ms').value);
  const payload={
    engines:draftEngines.map(e=>{const o={name:e.name,type:e.type,url:e.url};if(e.enabled===false)o.enabled=false;return o;}),
    poll_interval_s:Number($('set-poll-s').value),
    retention_hours:Number($('set-retention-h').value),
    ui_refresh_ms:isNaN(uiMs)?undefined:uiMs,
    disks:Array.prototype.map.call($('set-disks').querySelectorAll('input:checked'),function(i){return i.value;}),
    display_engine:$('set-display-engine').value||null,
    ui:{
      theme:document.documentElement.dataset.theme||serverUi.theme||'aurora',
      default_chart_window_s:Number($('set-default-win').value)||60,
      reduce_motion:!!$('set-reduce-motion').checked,
      temp_unit:$('set-temp-unit').value||'celsius',
      hex_idle_prefill:$('set-hex-idle-prefill').value||'raindrop',
      hex_idle_ctx:$('set-hex-idle-ctx').value||'raindrop',
      chart_order:chartOrderFromBlocks(),
      dashboard_mode:serverUi.dashboard_mode||'standard',
    },
  };
  if(!configWritable){$('set-status').textContent='Config file is not writable on this host.';toast('Config file is not writable on this host.',false);return;}
  try{const j=await (await fetch('/api/config',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({config:payload})})).json();
    if(!j.ok)throw new Error(j.error||'save failed');fillConfigForm(j.config);$('set-status').textContent='Saved.';
    showPanel('main');toast('Settings saved.',true);
  }catch(e){$('set-status').textContent=String(e.message||e);toast(String(e.message||e),false);}};
async function boot(){
  try{
    const j=await (await fetch('/api/config')).json();
    configWritable=!!j.writable;
    if(j.config)fillConfigForm(j.config);
  }catch(e){applyUiPrefs(serverUi);}
  syncTempChartMeta();
  pollLoop();
}
boot();
let rt;window.addEventListener('resize',function(){clearTimeout(rt);rt=setTimeout(function(){redrawCharts();if(document.body.classList.contains('hex-mode')){if(typeof HexDash!=='undefined')HexDash.reflow();else hexModeField();}},150);});
