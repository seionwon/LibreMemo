import {installableLocation} from './install.js';
import {t} from './i18n.js';

const VERSION_PROBE_PARAM='librememo-version-check';
const VERSION_PATTERN=/APP_VERSION\s*=\s*['"]([^'"]+)['"]/;

function workerReady(worker,timeout=30000){
  if(!worker||['installed','activated'].includes(worker.state))return Promise.resolve(worker);
  return new Promise((resolve,reject)=>{
    const finish=error=>{clearTimeout(timer);worker.removeEventListener('statechange',changed);error?reject(error):resolve(worker);};
    const changed=()=>{if(['installed','activated'].includes(worker.state))finish();else if(worker.state==='redundant')finish(Error(t('새 버전 준비를 끝내지 못했습니다.')));};
    const timer=setTimeout(()=>finish(Error(t('새 버전 확인 시간이 초과되었습니다.'))),timeout);worker.addEventListener('statechange',changed);changed();
  });
}
const failure=(message,code)=>Object.assign(Error(message),{code});
function checkRequest(task,timeout){return new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(failure(t('새 버전 확인 시간이 초과되었습니다. 현재 버전으로 계속합니다.'),'UPDATE_CHECK_TIMEOUT')),timeout);Promise.resolve(task).then(value=>{clearTimeout(timer);resolve(value);},error=>{clearTimeout(timer);reject(error);});});}
function parseRemoteVersion(text){return String(text||'').match(VERSION_PATTERN)?.[1]||null;}
async function refreshRegistration(registration,timeout){
  let found=false,release=null;
  const onUpdateFound=()=>{found=true;release?.();};
  registration.addEventListener?.('updatefound',onUpdateFound,{once:true});
  try{
    await checkRequest(registration.update(),timeout);
    if(typeof registration.addEventListener==='function'&&!registration.installing&&!registration.waiting&&!found){
      await new Promise(resolve=>{const timer=setTimeout(resolve,0);release=()=>{clearTimeout(timer);resolve();};});
    }
  }finally{registration.removeEventListener?.('updatefound',onUpdateFound);}
}
function request(worker,message,Channel,timeout=15000){
  if(!worker||worker.state==='redundant')return Promise.reject(failure(t('준비된 업데이트가 바뀌었습니다. 앱을 다시 실행해주세요.'),'UPDATE_WORKER_CHANGED'));
  return new Promise((resolve,reject)=>{
    let settled=false;const channel=new Channel(),finish=(value,error)=>{if(settled)return;settled=true;clearTimeout(timer);worker.removeEventListener?.('statechange',changed);channel.port1.close();channel.port2.close();error?reject(error):resolve(value);};
    const changed=()=>{if(worker.state==='redundant')finish(null,failure(t('준비된 업데이트가 바뀌었습니다. 앱을 다시 실행해주세요.'),'UPDATE_WORKER_CHANGED'));};
    const timer=setTimeout(()=>finish(null,failure(t('업데이트 응답을 받지 못했습니다. 앱을 다시 실행해주세요.'),'UPDATE_TIMEOUT')),timeout);worker.addEventListener?.('statechange',changed);
    channel.port1.onmessage=event=>event.data?.ok?finish(event.data):finish(null,failure(event.data?.error||t('업데이트하지 못했습니다.'),'UPDATE_REJECTED'));
    channel.port1.onmessageerror=()=>finish(null,failure(t('업데이트 응답을 읽지 못했습니다.'),'UPDATE_COMMUNICATION'));
    try{worker.postMessage(message,[channel.port2]);}catch(error){finish(null,failure(error.message||t('업데이트를 요청하지 못했습니다.'),'UPDATE_COMMUNICATION'));}
  });
}
function controlledBy(service,worker,timeout=15000){
  if(service.controller===worker)return Promise.resolve();
  return new Promise((resolve,reject)=>{
    const finish=error=>{clearTimeout(timer);service.removeEventListener('controllerchange',changed);error?reject(error):resolve();};
    const changed=()=>{if(service.controller===worker)finish();};
    const timer=setTimeout(()=>finish(Error(t('새 버전으로 전환하지 못했습니다. 앱을 다시 실행해주세요.'))),timeout);service.addEventListener('controllerchange',changed);changed();
  });
}
// One check first on every launch/reload. No focus, online, visibility or periodic update checks.
export class UpdateController {
  constructor({navigator,location,onOffer=async()=>false,beforeUpdate=async()=>{},onState=()=>{},reload=()=>location.reload(),Channel=globalThis.MessageChannel,requestTimeout=15000,checkTimeout=8000,installTimeout=30000,currentVersion='',fetch:fetchFn=null}){
    Object.assign(this,{navigator,location,onOffer,beforeUpdate,onState,reload,Channel,requestTimeout,checkTimeout,installTimeout,currentVersion,fetchFn});this.started=false;this.cancelled=false;
  }
  state(value,error=null){this.onState(value,error);}
  cancel(){this.cancelled=true;}
  async probeRemoteVersion(registration){
    if(!this.fetchFn||!this.currentVersion||this.navigator?.onLine===false)return null;
    const probeUrl=new URL('./src/version.js',registration?.scope||this.location.href);
    probeUrl.searchParams.set(VERSION_PROBE_PARAM,String(Date.now()));
    const controller=typeof AbortController==='function'?new AbortController():null;
    const timeout=Math.min(this.checkTimeout,4000);
    const timer=setTimeout(()=>controller?.abort(),timeout);
    try{
      const response=await checkRequest(this.fetchFn(probeUrl.href,{cache:'no-store',credentials:'same-origin',...(controller?{signal:controller.signal}:{})}),timeout);
      if(!response?.ok)return null;
      return parseRemoteVersion(await checkRequest(response.text(),timeout));
    }catch{return null;}
    finally{clearTimeout(timer);}
  }
  start(){return this.task||=(async()=>{
    this.started=true;const service=this.navigator.serviceWorker;
    if(!installableLocation(this.location)||!service?.register){this.state('unavailable');return;}
    this.state('checking');
    try{
      const online=this.navigator?.onLine!==false;
      const existing=await checkRequest(service.getRegistration?.('./'),this.checkTimeout);
      let registration=existing||await checkRequest(service.register('./sw.js',{updateViaCache:'none'}),this.checkTimeout);
      if(!registration){this.state('current');return;}
      // The first visit: this device keeps no version of the app yet, and the page has just come from the server, so there is
      // nothing to compare. The browser collects the files for offline use while the app is already open. Waiting for all of
      // them (340 files, 16 MB) held the start for about 2 seconds, and for 20 when the server was slow to hand them out.
      if(!registration.active&&!registration.waiting){this.registration=registration;this.state('current');return;}
      let published=null;
      if(existing&&online){
        // Asked together with the browser's own check, not after it: one wait for the network instead of two.
        published=this.probeRemoteVersion(existing);
        try{
          if(existing.updateViaCache&&existing.updateViaCache!=='none'){
            const upgraded=await checkRequest(service.register('./sw.js',{updateViaCache:'none'}),this.checkTimeout);
            if(upgraded)registration=upgraded;
          }
          await refreshRegistration(registration,this.checkTimeout);
        }catch{/* Offline: a previously prepared release can still be offered. */}
      }
      let installAttempted=false;
      const resolveWorker=async reg=>{
        const installing=reg.installing;
        if(installing){installAttempted=true;this.state('preparing');}
        const installed=await workerReady(installing,this.installTimeout);
        return installed||reg.waiting||reg.active;
      };
      let worker=await resolveWorker(registration);
      if(!worker){this.state('current');return;}
      this.registration=registration;
      let info=await request(worker,{type:'LIBREMEMO_UPDATE_INFO'},this.Channel,this.requestTimeout);
      if(!info.available&&existing&&online&&!installAttempted){
        const remoteVersion=await published;
        if(remoteVersion&&remoteVersion!==this.currentVersion&&remoteVersion!==info.version){
          try{
            const refreshed=await checkRequest(service.register('./sw.js',{updateViaCache:'none'}),this.checkTimeout);
            if(refreshed)registration=refreshed;
            await refreshRegistration(registration,this.checkTimeout);
          }catch{/* Keep current release if refresh fails. */}
          const nextWorker=await resolveWorker(registration);
          if(nextWorker){
            this.registration=registration;worker=nextWorker;
            info=await request(worker,{type:'LIBREMEMO_UPDATE_INFO'},this.Channel,this.requestTimeout);
          }
        }
      }
      if(!info.available){this.state('current');return;}
      this.offer={worker,info};
      this.state('available');
      if(!await this.onOffer(info)||this.cancelled){this.state('deferred');return;}
      await this.install();
    }catch(error){this.state('error',error);}
  })();}
  async target(info){
    const registration=await this.navigator.serviceWorker.getRegistration?.('./')||this.registration;
    const offered=this.offer.worker,worker=registration?.waiting||(['installed','activating'].includes(offered?.state)?offered:registration?.active)||offered;
    if(worker!==this.offer.worker){
      const current=await request(worker,{type:'LIBREMEMO_UPDATE_INFO'},this.Channel,this.requestTimeout);
      if(current.build!==info.build)throw failure(t('준비된 새 버전이 바뀌었습니다. 앱을 다시 실행해 확인해주세요.'),'UPDATE_WORKER_CHANGED');
      this.offer.worker=worker;
    }
    return worker;
  }
  async install(){
    if(this.busy||!this.offer)return;this.busy=true;this.cancelled=false;
    const {info}=this.offer,service=this.navigator.serviceWorker;let applying=false;
    try{
      this.state('saving');await this.beforeUpdate();
      if(this.cancelled){this.state('deferred');return;}
      const worker=await this.target(info);if(this.cancelled){this.state('deferred');return;}
      this.state('applying');applying=true;let receipt;
      try{receipt=await request(worker,{type:'LIBREMEMO_UPDATE_APPLY',build:info.build},this.Channel,this.requestTimeout);}
      catch(error){
        if(!['UPDATE_TIMEOUT','UPDATE_COMMUNICATION'].includes(error.code))throw error;
        // A reply can be lost after the user-approved selection was persisted.
        // Reload only after the exact proposed build confirms that selection.
        const current=await this.target(info),proof=await request(current,{type:'LIBREMEMO_UPDATE_INFO'},this.Channel,this.requestTimeout).catch(()=>null);
        if(proof?.build!==info.build||proof.selected!==true)throw error;
        receipt={navigationReady:true};
      }
      if(!receipt.navigationReady)await controlledBy(service,worker);
      this.state('reloading');this.reload();
    }catch(error){if(applying)error.applying=true;this.state('error',error);}
    finally{this.busy=false;}
  }
}
