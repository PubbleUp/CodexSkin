((theme,source,base,extra,revision,lease=22000)=>{
const root=document.documentElement;
if(!root || !document.body) return 'loading';
if (location.protocol==='app:' && (location.host!=='-' || location.pathname!=='/index.html' || new URLSearchParams(location.search).get('initialRoute')?.startsWith('/avatar-overlay'))) return 'excluded';
window.__skinLease?.stop();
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
  :is(button,[role="button"]):is(.bg-neutral-solid,.bg-primary-solid,.bg-token-foreground,.size-token-button-composer,[data-testid="send-button"],[data-testid="composer-submit-button"],[aria-label^="发送"],[aria-label="停止"],[aria-label^="Send" i],[aria-label^="Stop" i],[aria-label^="移除"],[aria-label^="删除"],[aria-label^="Remove" i],[aria-label^="Delete" i],[data-testid*="remove-attachment"],.absolute.rounded-full:has(svg)) {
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
 for(const [key,prop] of [['Border','border-color'],['Bg','background-color'],['Text','color']]){
 const c=key==="Bg"?areaBackground(area,theme.transparency,name+key):codexPlusSkinAreaColor(area[name+key]);if(c&&(key==='Border'||['code','menu'].includes(name))) css+=`${base}{${prop}:${c}!important}`;
 }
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
const result=engine(css,video?'[image omitted]':source,{...theme,revision});
const state=window.__CODEX_SKIN_ENGINE_STATE__;
if(!result||!state)return 'excluded';
if(video){/*VIDEO*/}
const photo=theme.companion;let companion,listener;
if(typeof photo?.dataUrl==="string" && photo.dataUrl.length<=245760 && photo.enabled!==false && /^data:image\/(png|jpeg|webp|gif);base64,[a-zA-Z0-9+/=]+$/.test(photo?.dataUrl)){
 companion=document.createElement('img');companion.src=photo.dataUrl;companion.alt='';
 const sync=()=>{const host=document.querySelector('.composer-surface-chrome,[class*="_ComposerLayoutRoot_"],[data-composer-surface-variant]');if(!host||host===companion.parentElement)return;
 const left=photo.side==='left'||(photo.side==='auto'&&host.getBoundingClientRect().left>150);
 companion.style.cssText=`position:absolute;pointer-events:none;max-height:160px;object-fit:contain;bottom:${n(photo.offsetY,4,-250,250)}px;${left?'right':'left'}:calc(100% + ${n(photo.offsetX,0,-250,250)}px);width:${n(photo.width,96,20,250)}px`;host.append(companion)};
 sync();listener=new MutationObserver(()=>{if(!companion.isConnected&&document.querySelector('.composer-surface-chrome,[class*="_ComposerLayoutRoot_"],[data-composer-surface-variant]'))sync()});listener.observe(document.body,{childList:true,subtree:true});
}
const stopResults=watchCommandResults(area);
let timer;
const stop=()=>{clearTimeout(timer);stopResults?.();listener?.disconnect();companion?.remove();state.cleanup();delete window.__skinLease};
window.__skinLease={stop,revision,beat(){clearTimeout(timer);timer=setTimeout(stop,lease);state.ensure({root:true,parts:false});return root.getAttribute('data-cskin-skin')==='active' && getComputedStyle(root).getPropertyValue('--cskin-proof').trim()==='ready'}};
return window.__skinLease.beat()?'applied':'unverified';
})
