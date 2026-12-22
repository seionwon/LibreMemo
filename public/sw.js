const CACHE = 'librememo-v44';
const VERSION = 'development';
const DIGESTS = {};
const SHELL = ["./","./index.html","./styles.css","./manifest.webmanifest","./example.html","./icons/icon.svg","./icons/icon-192.png","./icons/icon-512.png","./shared/capture.js","./src/app.js","./src/app-themes.js","./src/annotation-review.js","./src/highlight-color-names.js","./src/updates.js","./src/help.js","./src/help-content.js","./src/web.js","./src/markdown.js","./src/document.js","./src/bookmark-location.js","./src/search-index.js","./src/book-search-field.js","./src/local-files.js","./src/mhtml.js","./src/migrate.js","./src/model.js","./src/reader.js","./src/isolated-runtime.js","./src/read-aloud.js","./src/storage.js","./src/data-folder.js","./src/library-folders.js","./src/folder-tree.js","./src/utils.js","./src/preferences.js","./src/zip.js","./src/bundler.js","./src/distribution.js","./src/install.js","./src/version.js","./src/sync-service.js","./src/sync-crypto.js","./src/sync-adapter.js","./src/sync-ui.js","./src/sync-device-service.js","./src/sync-peer.js","./src/sync-stream.js","./src/sync-temp.js","./src/sync-qr.js","./vendor/markdown-it.js","./vendor/markdown-it-LICENSE.txt","./vendor/html5-qrcode.min.js","./vendor/html5-qrcode-LICENSE.txt","./vendor/qrcodegen-LICENSE.txt"];
// Worker messages follow the device language (the page setting is not readable here).
const KO=(()=>{const value=String(self.navigator?.language||'').toLowerCase();return !value||value.startsWith('ko');})();
const say=(ko,en)=>KO?ko:en;
const BASE=new URL('./',self.location.href),STORE=CACHE+':'+BASE.pathname,CONTROL='librememo-control-v1:'+BASE.pathname;
const identity={cache:STORE,version:VERSION};
const key=name=>new URL('.librememo-update/'+name,BASE).href;
async function read(name){return(await(await caches.open(CONTROL)).match(key(name)))?.json();}
async function write(name,value){await(await caches.open(CONTROL)).put(key(name),new Response(JSON.stringify(value),{headers:{'Content-Type':'application/json'}}));}
const locked=action=>self.navigator?.locks?.request?self.navigator.locks.request('librememo-app-update:'+BASE.pathname,action):action();
const application=url=>{try{const u=new URL(url);return u.origin===BASE.origin&&(u.pathname===BASE.pathname||u.pathname===BASE.pathname+'index.html');}catch{return false;}};
// This checksum detects incomplete/mixed deployments; HTTPS supplies source authentication.
const crcTable=Array.from({length:256},(_,i)=>{for(let b=0;b<8;b++)i=i&1?0xedb88320^(i>>>1):i>>>1;return i>>>0;});
function checksum(bytes){let crc=0xffffffff;for(let i=0;i<bytes.length;i++)crc=crcTable[(crc^bytes[i])&255]^(crc>>>8);return(crc^0xffffffff)>>>0;}
async function fetchVerified(url,expected,isUpgrade=false){
  if(!isUpgrade&&expected!==undefined){
    const cached=await fetch(new Request(url,{credentials:'same-origin'})).catch(()=>null);
    if(cached?.ok&&checksum(new Uint8Array(await cached.clone().arrayBuffer()))===expected)return cached;
  }
  const response=await fetch(new Request(url,{cache:'reload',credentials:'same-origin'}));
  if(!response.ok)throw Error(say('앱 파일을 받지 못했습니다.','Could not download the app files.'));
  if(expected!==undefined&&checksum(new Uint8Array(await response.clone().arrayBuffer()))!==expected)throw Error(say('새 앱 파일이 일치하지 않습니다.','The new app files do not match.'));
  return response;
}
async function prepare(){
  const cache=await caches.open(STORE),inflight=new Map();
  try{
    const prevNames=(await caches.keys()).filter(name=>name!==STORE&&name.startsWith('librememo-')&&name.endsWith(':'+BASE.pathname));
    const prevCaches=await Promise.all(prevNames.map(async name=>({cache:await caches.open(name),digests:await read('digests/'+encodeURIComponent(name))})));
    const isUpgrade=prevCaches.length>0;
    const load=(url,name,expected)=>{
      let task=inflight.get(name);
      if(!task){task=fetchVerified(url,expected,isUpgrade);if(expected!==undefined)inflight.set(name,task);}
      return task.then(r=>r.clone());
    };
    const missing=[];
    await Promise.all(SHELL.map(async path=>{
      const url=new URL(path,BASE),name=path==='./'?'index.html':path.slice(2),expected=DIGESTS[name];
      if(expected!==undefined){
        for(const prev of prevCaches){
          const hit=await prev.cache.match(url.href);
          if(hit&&(prev.digests?.[name]===expected||!prev.digests&&(name.startsWith('vendor/')&&name!=='vendor/office/genoffice.js'||checksum(new Uint8Array(await hit.clone().arrayBuffer()))===expected))){
            await cache.put(url.href,hit);return;
          }
        }
      }
      missing.push({url,name,expected});
    }));
    for(let offset=0;offset<missing.length;offset+=64)await Promise.all(missing.slice(offset,offset+64).map(async({url,name,expected})=>{
      await cache.put(url.href,await load(url,name,expected));
    }));
    await locked(async()=>{if(!await read('selected'))await write('selected',identity);await write('latest',identity);await write('digests/'+encodeURIComponent(STORE),DIGESTS);});
    await prune();
  }catch(error){if((await read('selected'))?.cache!==STORE)await caches.delete(STORE);throw error;}
}
async function pin(id,value){if(id)await write('client/'+id,value);return value;}
async function chosen(id){return id&&await read('client/'+id)||await read('selected')||identity;}
async function prune(){
  const control=await caches.open(CONTROL),before=new Set((await control.keys()).map(request=>request.url));
  const live=(await self.clients.matchAll({type:'window',includeUncontrolled:true})).filter(client=>application(client.url));
  const liveIds=new Set(live.map(client=>client.id));
  // Window discovery can queue work on those windows. Never hold the navigation
  // lock while waiting for it, or make worker activation wait for discovery.
  return locked(async()=>{
  const selected=await read('selected')||identity,latest=await read('latest'),keep=new Set([CONTROL,STORE,selected.cache]);
  if(latest?.cache)keep.add(latest.cache);
  for(const client of live){const value=await chosen(client.id);keep.add(value.cache);await pin(client.id,value);}
  for(const request of await control.keys())if(request.url.startsWith(key('client/'))){
    // clients.get() can wait for a navigating window to become execution-ready.
    // That navigation needs this same update lock to select its cached shell.
    // Use the completed client snapshot instead; selected/new caches are kept
    // above, and every live old window already retains its own pinned cache.
    if(!liveIds.has(request.url.slice(key('client/').length))&&before.has(request.url))await control.delete(request);
    else keep.add((await(await control.match(request)).json()).cache);
  }
  for(const name of await caches.keys())if(name.startsWith('librememo-')&&name.endsWith(':'+BASE.pathname)&&!keep.has(name)){await caches.delete(name);await control.delete(key('digests/'+encodeURIComponent(name)));}
  });
}
self.addEventListener('install',event=>event.waitUntil(prepare()));
self.addEventListener('activate',event=>event.waitUntil(self.clients.claim()));
// The page around the frame that runs a document's own scripts (isolated-runtime.js). GitHub Pages cannot send headers of
// its own, and only this header stops every connection from inside: WebRTC, and the link hints a script adds. The inner
// frame inherits this policy, so it must not forbid scripts.
const ROOM=new URL('script-room.html',BASE).pathname;
const scriptRoom=()=>new Response('<!doctype html><html data-librememo-script-room><meta charset="utf-8"><title>LibreMemo</title><body>',{headers:{'Content-Type':'text/html;charset=utf-8','Connection-Allowlist':'()','Content-Security-Policy':"frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'"}});
self.addEventListener('fetch',event=>{
  const url=new URL(event.request.url);
  if(event.request.method!=='GET'||url.origin!==BASE.origin||!url.pathname.startsWith(BASE.pathname))return;
  if(url.pathname===ROOM){event.respondWith(scriptRoom());return;}
  if(url.searchParams.has('librememo-version-check')&&url.pathname===new URL('src/version.js',BASE).pathname)return;
  event.respondWith((async()=>{
    const navigation=event.request.mode==='navigate'&&application(url.href);
    const value=navigation?await locked(async()=>pin(event.resultingClientId,await read('selected')||identity)):await chosen(event.clientId);
    const path=navigation?new URL('index.html',BASE).href:event.request;
    const cached=await(await caches.open(value.cache)).match(path,{ignoreSearch:true});
    if(cached)return cached;
    // Never mix a missing old code file with a newer network release.
    if(navigation||SHELL.some(path=>new URL(path,BASE).pathname===url.pathname))return new Response(say('앱 파일을 불러오지 못했습니다. 앱을 다시 실행해주세요.','Could not load the app files. Please restart the app.'),{status:503,headers:{'Content-Type':'text/plain;charset=utf-8'}});
    return fetch(event.request);
  })());
});
self.addEventListener('message',event=>{
  if(!event.ports?.[0]||!['LIBREMEMO_UPDATE_INFO','LIBREMEMO_UPDATE_APPLY'].includes(event.data?.type))return;
  event.waitUntil((async()=>{
    try{
      const client=event.source?.id&&await self.clients.get(event.source.id);
      if(!client||!application(client.url)||client.frameType&&client.frameType!=='top-level')throw Error(say('앱 창에서만 업데이트할 수 있습니다.','Updates can only be installed from an app window.'));
      const current=await chosen(client.id),latest=await read('latest');
      if(event.data.type==='LIBREMEMO_UPDATE_INFO'){
        await pin(client.id,current);
        event.ports[0].postMessage({ok:true,available:latest?.cache===STORE&&current.cache!==STORE,version:VERSION,currentVersion:current.version,build:CACHE,selected:(await read('selected'))?.cache===STORE});
      }else{
        await locked(async()=>{
          if(event.data.build!==CACHE||(await read('latest'))?.cache!==STORE)throw Error(say('새 버전이 변경되었습니다. 앱을 다시 실행해주세요.','The new version has changed. Please restart the app.'));
          if(!await(await caches.open(STORE)).match(new URL('index.html',BASE).href))throw Error(say('새 버전 준비를 끝내지 못했습니다.','Could not finish preparing the new version.'));
          await write('selected',identity);
        });
        // Selection is durable and the old worker can serve this cache on the
        // next navigation. A delayed activation must not delay this receipt.
        event.ports[0].postMessage({ok:true,navigationReady:true});
        await self.skipWaiting();
      }
    }catch(error){event.ports[0].postMessage({ok:false,error:error.message});}
  })());
});
