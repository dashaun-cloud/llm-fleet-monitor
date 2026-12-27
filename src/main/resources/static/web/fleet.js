"use strict";
/* Fleet wall: one card per configured engine with its MoE honeycomb, compact
   speed/queue/stats header, and a list of contexts (one hex-fill meter per
   stream when the engine exposes slots, otherwise the aggregate KV meter). */

function $(id){return document.getElementById(id)}
function esc(s){return String(s==null?'':s).replace(/&/g,'&amp;').replace(/</g,'&lt;')}
function fmt(x,d){
  if(x==null||x===''||isNaN(x))return '—';
  const n=Number(x);
  if(d===0)return Math.round(n).toLocaleString();
  return n.toLocaleString(undefined,{maximumFractionDigits:d==null?1:d});
}
function fmtDecode(x){return fmt(x,0)}
function compact(n){
  if(n==null||isNaN(n))return '—';
  n=Number(n);
  if(n>=1e6)return (n/1e6).toFixed(1)+'M';
  if(n>=1e3)return (n/1e3).toFixed(n>=1e4?0:1)+'k';
  return String(Math.round(n));
}
function fmtPct(p){
  if(p==null||isNaN(p))return '';
  return p>=1?Math.round(p)+'%':(p>0?(Math.round(p*10)/10)+'%':'0%');
}
function reduceMotion(){
  return document.documentElement.classList.contains('ctx-reduce-motion')
    || (window.matchMedia&&window.matchMedia('(prefers-reduced-motion: reduce)').matches);
}

/* ---- reusable context fill meter: compact 2-row hex bar per stream ------- */
const CtxMeter = (() => {
  function create(wrap){
    let grid=null, targetPct=0, shownAct=0, sweepRaf=0;
    let fall=null, fallRaf=0, fallLast=0, fallColor=[56,189,248], colorTheme='';
    let lastW=0;
    const ro=new ResizeObserver(function(){
      const w=wrap.clientWidth;
      if(!w||w===lastW)return;
      lastW=w;
      build();
    });

    function parseColor(){
      const raw=getComputedStyle(document.documentElement).getPropertyValue('--ctx-hex').trim()||'#38bdf8';
      const o=document.createElement('span');
      o.style.color=raw;
      document.documentElement.appendChild(o);
      const m=getComputedStyle(o).color.match(/[\d.]+/g);
      o.remove();
      fallColor=m?[+m[0],+m[1],+m[2]]:[56,189,248];
    }

    function hexPoints(cx,cy,h){
      const out=[];
      for(let k=0;k<6;k++){
        const a=Math.PI/3*k-Math.PI/2;
        out.push((cx+Math.cos(a)*h/2).toFixed(1)+','+(cy+Math.sin(a)*h/2).toFixed(1));
      }
      return out.join(' ');
    }

    function build(){
      const W=wrap.clientWidth;
      if(!W)return false;
      const w=8, g=1, h=w*1.1547, sx=w+g, sy=h*0.75+g*0.87, rows=2;
      const cols=Math.max(6,Math.floor((W-g)/sx-0.5));
      const N=cols*rows;
      const Wv=cols*sx+sx/2-g, Hv=rows*sy+h*0.25;
      let p='';
      for(let i=0;i<N;i++){
        const row=Math.floor(i/cols), col=i%cols;
        const cx=w/2+col*sx+(row%2?sx/2:0), cy=h/2+row*sy;
        p+='<polygon points="'+hexPoints(cx,cy,h)+'"/>';
      }
      wrap.innerHTML='<svg viewBox="0 0 '+Wv.toFixed(1)+' '+Hv.toFixed(1)+'" aria-hidden="true">'+p+'</svg>';
      const cv=document.createElement('canvas');
      cv.className='ctx-fall';
      cv.setAttribute('aria-hidden','true');
      wrap.appendChild(cv);
      const polys=Array.from(wrap.querySelectorAll('polygon'));
      const xs=[],ys=[];
      for(let i=0;i<N;i++){
        const row=Math.floor(i/cols), col=i%cols;
        xs.push(w/2+col*sx+(row%2?sx/2:0));
        ys.push(h/2+row*sy);
      }
      grid={cols:cols,rows:rows,N:N,Wv:Wv,Hv:Hv,h:h,sx:sx,polys:polys,xs:xs,ys:ys,cv:cv};
      if(sweepRaf){cancelAnimationFrame(sweepRaf);sweepRaf=0;}
      shownAct=0;
      applyAct(0);
      showPct(targetPct,true);
      return true;
    }

    function baseCol(col,colsUsed){
      return (0.18+0.72*(colsUsed>1?col/(colsUsed-1):0)).toFixed(3);
    }

    function applyAct(act){
      if(!grid)return;
      act=Math.max(0,Math.min(grid.N,Math.round(act)));
      const rows=grid.rows;
      const colsUsed=Math.max(1,Math.ceil(act/rows));
      for(let i=0;i<grid.N;i++){
        const row=Math.floor(i/grid.cols), col=i%grid.cols;
        const rank=col*rows+row;
        const el=grid.polys[i];
        if(rank<act){
          el.style.setProperty('--base',baseCol(col,colsUsed));
          if(!el.classList.contains('on')){
            el.style.setProperty('--cd',(2.6+Math.random()*2.4).toFixed(2)+'s');
            el.style.setProperty('--dl',(Math.random()*3.5).toFixed(2)+'s');
            el.classList.add('on');
          }
        }else if(el.classList.contains('on')){
          el.classList.remove('on');
          el.style.removeProperty('--base');
          el.style.removeProperty('--cd');
          el.style.removeProperty('--dl');
        }
      }
    }

    function showPct(pct,instant){
      if(!grid)return;
      const targetAct=Math.round(Math.max(0,Math.min(100,pct))/100*grid.N);
      if(sweepRaf){cancelAnimationFrame(sweepRaf);sweepRaf=0;}
      if(instant||reduceMotion()){
        shownAct=targetAct;
        applyAct(targetAct);
        updateFall();
        return;
      }
      const async_=targetAct!==shownAct;
      if(!async_){updateFall();return;}
      const from=shownAct;
      const start=performance.now();
      const dur=220+Math.abs(targetAct-from)/grid.N*720;
      function frame(now){
        sweepRaf=0;
        const t=Math.min(1,(now-start)/dur);
        const ease=1-Math.pow(1-t,2);
        shownAct=from+(targetAct-from)*ease;
        applyAct(shownAct);
        if(t<1)sweepRaf=requestAnimationFrame(frame);
        else{shownAct=targetAct;applyAct(targetAct);updateFall();}
      }
      sweepRaf=requestAnimationFrame(frame);
      updateFall();
    }

    function updateFall(){
      if(targetPct>0&&grid&&!reduceMotion())fallStart();
      else fallStop();
    }

    function fallStart(){
      if(fallRaf||!grid||!window.HexFall)return;
      if(!fall){fall=window.HexFall.create();parseColor();}
      colorTheme=document.documentElement.dataset.theme||'';
      fallLast=0;
      fallRaf=requestAnimationFrame(fallFrame);
    }

    function fallStop(){
      if(fallRaf)cancelAnimationFrame(fallRaf);
      fallRaf=0;
      if(fall)fall.reset();
      if(grid&&grid.cv){
        const g=grid.cv.getContext('2d');
        g.setTransform(1,0,0,1,0,0);
        g.clearRect(0,0,grid.cv.width,grid.cv.height);
      }
    }

    function fallFrame(now){
      fallRaf=0;
      if(!grid||targetPct<=0||reduceMotion()){fallStop();return;}
      const cw=wrap.clientWidth;
      if(!cw){fallRaf=requestAnimationFrame(fallFrame);return;}
      const th=document.documentElement.dataset.theme||'';
      if(th!==colorTheme){colorTheme=th;parseColor();}
      const dpr=Math.min(2,devicePixelRatio||1);
      const dispH=cw*grid.Hv/grid.Wv;
      const cv=grid.cv;
      if(cv.width!==Math.round(cw*dpr)||cv.height!==Math.round(dispH*dpr)){
        cv.width=Math.round(cw*dpr);
        cv.height=Math.round(dispH*dpr);
      }
      const g=cv.getContext('2d');
      const sc=cw/grid.Wv*dpr;
      g.setTransform(sc,0,0,sc,0,0);
      g.clearRect(0,0,grid.Wv,grid.Hv);
      const nowMs=performance.now();
      const dt=fallLast?Math.min(0.1,(nowMs-fallLast)/1000):0.016;
      fallLast=nowMs;
      const colsUsed=shownAct/grid.rows;
      const fc=Math.max(0,Math.min(grid.cols-1,Math.floor(colsUsed)-1));
      const h2=(grid.sx-1)*1.1547;
      const rowYs=[];
      for(let k=0;k<grid.rows;k++)rowYs.push(grid.ys[k*grid.cols]);
      const opts={
        x:0,y:0,w:grid.Wv,h:grid.Hv,r:h2*0.47,speed:grid.Wv*0.21,color:fallColor,
        rows:grid.rows,
        rowY:function(k){return rowYs[k]},
        frontX:function(row){
          const k=Math.max(0,Math.min(grid.rows-1,row));
          return grid.xs[k*grid.cols+fc];
        }
      };
      fall.step(dt,opts);
      fall.draw(g,opts);
      g.globalAlpha=1;
      fallRaf=requestAnimationFrame(fallFrame);
    }

    function set(pct){
      const v=Number(pct);
      targetPct=isNaN(v)?0:Math.max(0,Math.min(100,v));
      showPct(targetPct,false);
    }

    function destroy(){
      if(sweepRaf)cancelAnimationFrame(sweepRaf);
      fallStop();
      ro.disconnect();
    }

    ro.observe(wrap);
    if(wrap.clientWidth){lastW=wrap.clientWidth;build();}
    return {set:set,destroy:destroy};
  }
  return {create:create};
})();

/* ---- fleet cards --------------------------------------------------------- */
const fleetEl=$('fleet');
const cards=new Map();
let uiMs=250;
let uiSig='';
const VERSION=((document.querySelector('script[src*="fleet.js"]')||{src:''}).src.split('v=')[1]||'');

function statHtml(label,key){
  return '<div class="stat"><span class="stat-lbl">'+label+'</span><span class="stat-val" data-f="'+key+'">—</span></div>';
}

function cardTemplate(){
  return '<div class="card-head">'
    +'<div class="card-status"><span class="status-dot"></span><span data-f="status">offline</span></div>'
    +'<div class="card-titles"><div class="card-model" data-f="model">—</div><div class="card-engine" data-f="engine"></div></div>'
    +'</div>'
    +'<div class="card-stats">'+statHtml('Decode','decode')+statHtml('Prefill','prefill')+statHtml('Queued','queue')+statHtml('Active','active')+'</div>'
    +'<div class="hex-wrap" data-f="hex"></div>'
    +'<div class="hex-cap" data-f="hexcap"></div>'
    +'<div class="contexts">'
      +'<div class="contexts-head"><span class="contexts-title">Contexts</span><span class="streams-count" data-f="scount">—</span></div>'
      +'<div class="stream-list" data-f="streams"></div>'
      +'<div class="stream-note" data-f="snote" hidden></div>'
    +'</div>';
}

function ensureCard(e){
  const name=e.name||'engine';
  if(cards.has(name))return cards.get(name);
  const empty=$('fleet-empty');
  if(empty)empty.remove();
  const root=document.createElement('section');
  root.className='model-card';
  root.dataset.engine=name;
  root.innerHTML=cardTemplate();
  fleetEl.appendChild(root);
  const refs={};
  root.querySelectorAll('[data-f]').forEach(function(el){refs[el.dataset.f]=el});
  const hexEl=refs.hex;
  const mapInstance=(typeof ExpertMap!=='undefined'&&ExpertMap.create)?ExpertMap.create():ExpertMap;
  const mapHandle=mapInstance.attach(hexEl);
  const card={
    name:name,root:root,refs:refs,mapInstance:mapInstance,mapHandle:mapHandle,
    streamRows:new Map()
  };
  cards.set(name,card);
  return card;
}

function streamDescriptors(e,disp,online){
  if(!online){
    return {items:[],note:''};
  }
  const list=Array.isArray(disp.streams)?disp.streams:[];
  if(disp.streams_exposed&&list.length){
    return {
      items:list.map(function(s,i){
        const used=s.used, cap=s.cap;
        const pct=(used!=null&&cap>0)?Math.max(0,Math.min(100,used/cap*100)):null;
        const sid=(s.id!=null&&s.id!=='')?String(s.id):String(i+1);
        return {
          key:'slot:'+sid,
          name:'Stream '+sid,
          status:s.status||(s.active?'active':'idle'),
          active:!!s.active,
          used:used, cap:cap, pct:pct,
          tokS:s.tok_s
        };
      }),
      note:disp.streams_note||''
    };
  }
  const used=disp.context_used, cap=disp.context_cap;
  const pct=(used!=null&&cap>0)?Math.max(0,Math.min(100,used/cap*100)):null;
  let name='Context';
  if(disp.active_streams!=null){
    name=disp.active_streams===0?'No active streams':disp.active_streams+' active stream'+(disp.active_streams===1?'':'s');
  }else{
    name='Active streams not exposed';
  }
  let status='not exposed';
  if(disp.streams_exposed)status='slots unavailable';
  else if(disp.streams_note)status='aggregate KV';
  return {
    items:[{
      key:'aggregate',name:name,status:status,
      active:disp.active_streams>0,used:used,cap:cap,pct:pct
    }],
    note:disp.streams_note||(disp.streams_exposed?'No context slots reported by this engine.':'')
  };
}

function updateStreams(card,desc){
  const box=card.refs.streams;
  const seen=new Set();
  desc.items.forEach(function(it){
    seen.add(it.key);
    let ent=card.streamRows.get(it.key);
    if(!ent){
      const row=document.createElement('div');
      row.className='stream-row';
      row.innerHTML='<div class="stream-top">'
        +'<span class="stream-name"><span data-r="name"></span><span class="stream-state" data-r="state"></span></span>'
        +'<span class="stream-vals"><b data-r="used">—</b> / <span data-r="cap">—</span><span class="stream-pct" data-r="pct"></span></span>'
        +'</div><div class="ctx-hex-wrap" data-r="meter"></div>';
      box.appendChild(row);
      const q=function(k){return row.querySelector('[data-r="'+k+'"]')};
      ent={
        row:row,
        meter:CtxMeter.create(q('meter')),
        name:q('name'),state:q('state'),used:q('used'),cap:q('cap'),pct:q('pct')
      };
      card.streamRows.set(it.key,ent);
    }
    box.appendChild(ent.row);
    ent.row.classList.toggle('active',!!it.active);
    ent.name.textContent=it.name;
    ent.state.textContent=it.status||'';
    ent.state.style.display=it.status?'':'none';
    ent.state.classList.toggle('warn',/unavailable|not exposed|aggregate/i.test(it.status||''));
    ent.used.textContent=it.used!=null?compact(it.used):'—';
    ent.used.title=it.used!=null?Number(it.used).toLocaleString()+' tokens':'not exposed';
    ent.cap.textContent=it.cap!=null?compact(it.cap):'—';
    ent.cap.title=it.cap!=null?Number(it.cap).toLocaleString()+' tokens':'';
    ent.pct.textContent=fmtPct(it.pct);
    const fill=it.pct!=null?(it.pct>0?Math.max(it.pct,1.5):0):0;
    ent.meter.set(fill);
  });
  card.streamRows.forEach(function(ent,key){
    if(!seen.has(key)){
      ent.meter.destroy();
      ent.row.remove();
      card.streamRows.delete(key);
    }
  });
  const noteEl=card.refs.snote;
  const note=(desc.note||'').trim();
  if(note){
    noteEl.textContent=note;
    noteEl.hidden=false;
  }else{
    noteEl.textContent='';
    noteEl.hidden=true;
  }
}

function updateCard(card,e){
  const disp=e.display||{};
  const disabled=!!(e.details&&e.details.disabled);
  const online=!!e.online&&!disabled;
  const status=disabled?'disabled':(disp.status||(online?'idle':'offline'));
  card.root.classList.toggle('offline',!online);
  card.root.classList.toggle('disabled',disabled);
  if(e.error)card.root.title=String(e.error);
  else card.root.removeAttribute('title');

  card.refs.model.textContent=disp.model||e.name||'no engine';
  const ename=disp.engine_name||e.type||'';
  card.refs.engine.textContent=e.name+(ename&&ename!==e.name?' · '+ename:'');
  card.refs.status.textContent=status;
  card.root.dataset.status=status;

  const dec=disp.decode_tok_s, pre=disp.prefill_tok_s;
  card.refs.decode.textContent=dec!=null?fmtDecode(dec):'—';
  card.refs.decode.classList.toggle('live',!!disp.decode_live);
  card.refs.decode.classList.toggle('hold',dec>0&&!disp.decode_live);
  card.refs.prefill.textContent=pre!=null?fmt(pre,0):'—';
  card.refs.prefill.classList.toggle('live',!!disp.prefill_live);
  card.refs.prefill.classList.toggle('hold',pre>0&&!disp.prefill_live);
  card.refs.queue.textContent=online?(disp.queue!=null?String(disp.queue):'—'):'—';
  card.refs.active.textContent=online&&disp.active_streams!=null?String(disp.active_streams):'—';

  const hasMap=!!disp.experts_map;
  const activeStreams=typeof disp.active_streams==='number'?disp.active_streams:0;
  const generating=online&&(!!disp.decode_live||status==='generating'||status==='busy'
    ||(!hasMap&&status!=='thinking'&&activeStreams>0));
  const prefill=online&&!generating&&(!!disp.prefill_live||status==='thinking');
  try{
    const ref=(disp.engine_type==='llamacpp')?1000:6000;
    card.mapHandle.feed(disp.experts_map,generating,{
      live:prefill,
      tok_s:disp.prefill_tok_s,
      ref:ref
    });
  }catch(err){console.error('expert map feed',card.name,err);}

  if(!online){
    card.refs.hexcap.textContent=disabled?'Engine disabled':'Engine offline';
  }else if(disp.experts_slots!=null){
    card.refs.hexcap.textContent=Number(disp.experts_slots).toLocaleString()+' experts in VRAM';
  }else if(hasMap){
    card.refs.hexcap.textContent='MoE expert map · live routing';
  }else if(generating){
    card.refs.hexcap.textContent='MoE activity · synthetic (no expert telemetry)';
  }else{
    card.refs.hexcap.textContent='No expert routing telemetry';
  }

  const slots=Array.isArray(disp.streams)?disp.streams:[];
  const active=disp.active_streams;
  let countTxt='not exposed';
  if(!online)countTxt=disabled?'disabled':'offline';
  else if(active!=null){
    countTxt=active+' active';
    if(disp.streams_exposed)countTxt+=' · '+slots.length+' context'+(slots.length===1?'':'s');
  }
  card.refs.scount.textContent=countTxt;

  updateStreams(card,streamDescriptors(e,disp,online));
}

function updateSummary(d){
  let online=0,total=0,streams=0,known=false;
  (d.engines||[]).forEach(function(e){
    if(e.details&&e.details.disabled)return;
    total++;
    if(e.online)online++;
    const disp=e.display||{};
    if(typeof disp.active_streams==='number'){
      known=true;
      streams+=disp.active_streams;
    }
  });
  $('sum-online').textContent=online+' / '+total+' online';
  $('sum-streams').textContent=known?(streams+' active stream'+(streams===1?'':'s')):'streams n/a';
  const t=(d.ts?new Date(d.ts*1000):new Date());
  $('sum-updated').textContent='updated '+t.toLocaleTimeString();
}

function applyUi(d){
  const ui=d.ui||{};
  document.documentElement.classList.toggle('ctx-reduce-motion',!!ui.reduce_motion);
  const sig=JSON.stringify(ui);
  const changed=sig!==uiSig;
  if(changed)uiSig=sig;
  const kind=ui.hex_idle_prefill||'fadedrip';
  const calm=!!ui.reduce_motion;
  cards.forEach(function(card){
    if(card.mapInstance&&card.mapInstance.setIdleAnim&&(changed||card.uiKind!==kind)){
      card.uiKind=kind;
      card.mapInstance.setIdleAnim(kind);
    }
    if(card.mapInstance&&card.mapInstance.setCalm&&(changed||card.uiCalm!==calm)){
      card.uiCalm=calm;
      card.mapInstance.setCalm(calm);
    }
  });
}

function render(d){
  const engines=Array.isArray(d.engines)?d.engines:[];
  engines.forEach(function(e){
    const card=ensureCard(e);
    updateCard(card,e);
  });
  // drop cards for engines removed from config
  const names=new Set(engines.map(function(e){return e.name||'engine'}));
  cards.forEach(function(card,name){
    if(!names.has(name)){
      card.mapHandle.destroy();
      card.streamRows.forEach(function(ent){ent.meter.destroy()});
      card.root.remove();
      cards.delete(name);
    }
  });
  if(!engines.length&&!$('fleet-empty')){
    const empty=document.createElement('div');
    empty.className='fleet-empty';
    empty.id='fleet-empty';
    empty.textContent='No engines configured.';
    fleetEl.appendChild(empty);
  }
  updateSummary(d);
  applyUi(d);
}

async function pollLoop(){
  let d=null;
  try{
    const r=await fetch('/api/state',{cache:'no-store'});
    d=await r.json();
  }catch(e){
    setTimeout(pollLoop,uiMs);
    return;
  }
  const ms=Number(d.ui_refresh_ms);
  uiMs=(!isNaN(ms)&&ms>0)?Math.max(100,Math.min(5000,ms)):250;
  if(d.version&&VERSION&&d.version!==VERSION){location.reload();return;}
  const first=d.display||{};
  if(first.app_version&&VERSION&&first.app_version!==VERSION){location.reload();return;}
  render(d);
  setTimeout(pollLoop,uiMs);
}

pollLoop();
