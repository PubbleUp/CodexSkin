((theme,source,base,extra,revision,lease=22000)=>{
const root=document.documentElement;
if(!root || !document.body) return 'loading';
if (location.protocol==='app:' && (location.host!=='-' || location.pathname!=='/index.html' || new URLSearchParams(location.search).get('initialRoute')?.startsWith('/avatar-overlay'))) return 'excluded';
const previous=window.__skinLease;
const key=JSON.stringify([theme.wall,theme.areas,theme.transparency,theme.userTransparency]);
const canUpdate=!extra&&!theme.companion&&source.startsWith("data:image/");
if(previous?.reuse?.(key,base,extra,theme,source,revision,lease)) return 'applied';
/*AREAS*/
const n=(v,def,min,max)=>Number.isFinite(v)?Math.max(min,Math.min(v,max)):def;
 const w=theme.wall||{}, blur=n(w.blur,0,0,24), scale=Math.max(n(w.scale,100,100,200)/100,1+blur*.004);
const video=source.startsWith('data:video/');
 const sizes={contain:'contain',center:'auto',stretch:'100% 100%',tile:'auto'};
 const layout=!video&&typeof w.layout==='string'&&Object.hasOwn(sizes,w.layout)?w.layout:'cover';
 const backfill=layout==='contain'||layout==='center';
 const origin=layout==='tile'?0:50, x=n(w.x,origin,0,100), y=n(w.y,origin,0,100);
 const position=layout==='cover'&&w.x==null&&w.y==null?'':`${x}% ${y}%`;
const area={...theme.areas};
const alpha={...theme.transparency};
// Old themes painted streaming messages with the assistant palette.
for(const suffix of ['Bg','Text','Border']){
 const key='progress'+suffix;
 if(!area[key]){
   area[key]=area['reply'+suffix];
   if(suffix==='Bg'&&!Number.isFinite(alpha[key])&&Number.isFinite(alpha.replyBg)){
     alpha[key]=alpha.replyBg;
   }
 }
}
const panel='var(--cskin-ds-panel)',accent='var(--cskin-ds-green)';
let css=`@layer codexSkinControls,codexSkinTheme;@layer codexSkinControls{
 html[data-cskin-skin]{--cskin-proof:ready!important;${backfill?'--cskin-fill-content:"";--cskin-fill-size:cover;':''}${position?`--cskin-ds-art-position:${position}!important;`:''}${layout==='cover'?'':`--cskin-ds-art-size:${sizes[layout]};--cskin-ds-art-repeat:${layout==='tile'?'repeat':'no-repeat'};`}}
html[data-cskin-skin] :is([data-markdown-table][data-wide-block]){--markdown-table-gutter:0px!important;--markdown-table-panel-gutter:0px!important;max-width:100%!important;min-width:0!important}
html[data-cskin-skin] [data-markdown-table] :is([class*="overflow-x"],[data-scroll-container]){overflow-x:auto!important;max-width:100%!important}
html[data-cskin-skin] main:is(.main-surface,[data-app-shell-main-surface],[class*="_MainContentSurface_"])::before,main>video[data-cskin-media],html[data-cskin-art-wide=true] body::before{filter:blur(${blur}px)!important;transform:scale(${scale})!important;transform-origin:${x}% ${y}%!important}
html[data-cskin-art-wide=true] body{isolation:isolate!important;background-image:none!important}
 html[data-cskin-art-wide=true] body::before{pointer-events:none!important;content:""!important;position:fixed!important;inset:0!important;z-index:-1!important;background:var(--cskin-skin-art) var(--cskin-ds-art-position) / var(--cskin-ds-art-size,cover) var(--cskin-ds-art-repeat,no-repeat)!important}
html[data-cskin-art-wide=true] body::after{position:fixed!important;z-index:-2!important}
/* Codex makes this body child opaque on macOS when the window loses focus.
   Keep it below the wallpaper within body's isolated stacking context. */
html[data-cskin-skin=active][data-cskin-art-wide=true] body > .macos-window-backdrop{z-index:-3!important}
html[data-cskin-skin] :is(#codex-dream-skin-chrome,#codex-dream-skin-companion,[data-codex-plus-ext="dream-skin-video"]){display:none!important}
main[data-cskin-video-host]::before{background-image:none!important}
main>video[data-cskin-media]{pointer-events:none!important;position:absolute!important;inset:0!important;width:100%!important;height:100%!important;z-index:-1!important;object-fit:cover!important;object-position:${x}% ${y}%!important;opacity:${n(theme.userTransparency,30,0,100)/100}!important}
${codexPlusSkinAreaCss(area,alpha,!theme.areas?.progressBg && Number.isFinite(alpha.replyBg))}
/* Keep solid composer controls above ordinary toolbar and package text rules. */
html[data-cskin-skin="active"] :is(.composer-surface-chrome,[class*="_ComposerLayoutRoot_"],[data-composer-surface-variant],[data-cskin-ds-part="composer"])
  :is(button,[role="button"]):is(.bg-neutral-solid,.bg-primary-solid,.bg-token-foreground,.size-token-button-composer,[data-testid="send-button"],[data-testid="composer-submit-button"],[aria-label^="发送"],[aria-label="停止"],[aria-label^="Send" i],[aria-label^="Stop" i],[aria-label^="移除"],[aria-label^="删除"],[aria-label^="Remove" i],[aria-label^="Delete" i],[data-testid*="remove-attachment"],.absolute.rounded-full${structural('.absolute.rounded-full','svg','svg',0,1)}) {
  --cskin-action-ink:var(--cskin-ds-on-accent);
  color:var(--cskin-action-ink)!important;
  background:var(--cskin-ds-green)!important;
  border-color:transparent!important;
  transition:filter .15s ease;
  &:hover:not(:disabled,[aria-disabled="true"]) {filter:brightness(1.09)}
  & :is(svg,svg *,span,i,div) {color:var(--cskin-action-ink)!important}
  & svg {opacity:1!important}
}

`;
for(const [name,selector] of [...codexPlusSkinAreas.map(([name,,sel])=>[name,sel]),['code','pre:not([data-code-block] *), [data-code-block]'],['menu','[role=menu], [role=listbox]']]){
  if(name==="command"||name==="progress"||name==="summary") continue;
 const base=`html[data-cskin-skin] :is(${selector})`;
 const declarations=[];
 for(const [key,prop] of [['Border','border-color'],['Bg','background-color'],['Text','color']]){
   if(key!=="Border" && name!=="code" && name!=="menu") continue;
   const value=key==="Bg"?areaBackground(area,theme.transparency,name+key):codexPlusSkinAreaColor(area[name+key]);
   if(value) declarations.push(`${prop}:${value}!important`);
 }
 if(declarations.length)css+=`${base}{${declarations.join(";")}}`;
 if(name==='code'&&areaBackground(area,theme.transparency,'codeBg')) css+=`${base} :is(pre,code){background:transparent!important}`;
 if(['menu','sidebar','nav'].includes(name)){
 const item=base+' :is([role=menuitem],[role=option],button,[data-app-action-sidebar-thread-row],.sidebar-item)';
 for(const [suffix,state,pct] of [['HoverBg',':hover',9],['SelectedBg',':is([aria-selected=true],[aria-current=page],[data-app-action-sidebar-thread-active=true],[data-state=checked])',12]]){
 const tint=`color-mix(in srgb,${accent} ${pct}%,${panel})`;
 const c=areaBackground(area,theme.transparency,name+suffix,tint)||tint;
 css+=`${item}${state}{background:${c}!important;transition:background-color 0s!important}`;
 }
 }
}
css+=`}@layer codexSkinTheme{${base}\n${extra}}`;
const engine=/*ENGINE*/;
const result=engine(css,video?'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7':source,{...theme,revision},areaPredicates,watchCommandResults(area),canUpdate);
const state=window.__CODEX_SKIN_ENGINE_STATE__;
if(!result||!state)return 'excluded';
if(video){/*VIDEO*/}
const photo=theme.companion;let companion,listener,frame;
if(typeof photo?.dataUrl==="string" && photo.dataUrl.length<=245760 && photo.enabled!==false && /^data:image\/(png|jpeg|webp|gif);base64,[a-zA-Z0-9+/=]+$/.test(photo?.dataUrl)){
 companion=document.createElement('img');companion.src=photo.dataUrl;companion.alt='';
 const sync=()=>{const host=document.querySelector('.composer-surface-chrome,[class*="_ComposerLayoutRoot_"],[data-composer-surface-variant]');if(!host||host===companion.parentElement)return;
 const left=photo.side==='left'||(photo.side==='auto'&&host.getBoundingClientRect().left>150);
 companion.style.cssText=`position:absolute;pointer-events:none;max-height:160px;object-fit:contain;bottom:${n(photo.offsetY,4,-250,250)}px;${left?'right':'left'}:calc(100% + ${n(photo.offsetX,0,-250,250)}px);width:${n(photo.width,96,20,250)}px`;host.append(companion)};
 const schedule=()=>{if(!frame&&!companion.isConnected)frame=requestAnimationFrame(()=>{frame=0;sync()})};
 schedule();
 listener=new MutationObserver(records=>{
   if(companion.isConnected)return;
   const hosts='.composer-surface-chrome,[class*="_ComposerLayoutRoot_"],[data-composer-surface-variant]';
   for(const r of records){
     if(r.target.matches(hosts))return schedule();
     for(const el of r.addedNodes)if(el.nodeType===1&&(el.matches(hosts)||el.querySelector(hosts)))return schedule();
   }
 });
 listener.observe(document.body,{childList:true,subtree:true});
}

let timer, proofFrame, proofTimer, verified;
let checkedVersion = "";
function checkProof(){
 const version = [state.metrics.cssInjections,state.metrics.styleRepairs].join("/");
 if(document.hidden || version===checkedVersion || proofFrame || proofTimer) return;
 proofFrame=requestAnimationFrame(()=>{
   proofFrame=0;
   proofTimer=setTimeout(()=>{
     proofTimer=0;
     if(document.hidden) return;
     state.metrics.layoutReads++;
     verified=getComputedStyle(root).getPropertyValue("--cskin-proof").trim()==="ready";
     checkedVersion=version;
   },0);
 });
}
const detach=()=>{
 clearTimeout(timer);
 clearTimeout(proofTimer);
 cancelAnimationFrame(proofFrame);
 cancelAnimationFrame(frame);
 listener?.disconnect();
 companion?.remove();
 if(window.__skinLease===api)delete window.__skinLease;
};
const stop=()=>{if(window.__skinLease!==api)return;detach();state.cleanup()};
function beat(){
 if(state!==window.__CODEX_SKIN_ENGINE_STATE__||document.documentElement!==root)return false;
 clearTimeout(timer);
 timer=setTimeout(stop,lease);
 state.repair();
 checkProof();
 return verified!==false && (state.styleSheet ? state.styleSheet.cssRules.length>0 : !!state.styleNode?.sheet);
}
const api=window.__skinLease={stop,detach,canUpdate,revision,beat,
 get verified(){return verified},
 reuse(nextKey,nextBase,nextExtra,next,media,rev,ttl){
   if(verified===false||key!==nextKey||base!==nextBase||extra!==nextExtra||state.version!=="1.3.0")return false;
   if(!canUpdate){
     if(source!==media||JSON.stringify(theme)!==JSON.stringify(next))return false;
     state.metrics.cacheHits++;
     api.revision=state.revision=state.styleRevision=rev;
     lease=ttl;
     return beat();
   }
   if(next.companion||!media.startsWith("data:image/"))return false;
   if(!state.update({...next,revision:rev},media))return false;
   source=media;
   theme=next;
   api.revision=rev;
   lease=ttl;
   return beat();
 }
};
return beat()?'applied':'unverified';
})
