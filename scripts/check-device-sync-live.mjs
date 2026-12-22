// Explicit, synthetic-only check of the public relay that carries the connection messages of device sync.
// No library is opened, no account is used and the room secret never leaves memory.
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {mkdir,writeFile} from 'node:fs/promises';
import {DeviceSyncService} from '../public/src/sync-device-service.js';
const room='HM-CHECK-'+randomBytes(16).toString('hex'),run=randomBytes(12).toString('hex'),padding='Synthetic connection description. '.repeat(140);
const report={scope:'Public ntfy encrypted connection messages; generated test strings only; no app library/account, no document transfer',status:'running'},states=[[],[]],received=[[],[]];
// Node has no WebRTC. A stand-in peer answers one offer, so that both devices send a short message and an attachment.
globalThis.RTCPeerConnection??=class{};
let timer;
const done=[];const waits=[0,1].map(i=>new Promise((resolve,reject)=>done[i]={resolve,reject}));
const services=[0,1].map(i=>{
 const service=new DeviceSyncService({adapter:{},onDataReceived:()=>{},onStatusChange(state,message){states[i].push(state);if(state==='error')done[i].reject(Error(message));}});
 const say=kind=>service.sendSignal({kind,run,padding});
 service.makePeer=()=>{service.peer??={offer:()=>say('offer'),destroy(){},async receive(message){
  assert.equal(message.run,run);assert.equal(message.padding,padding);received[i].push(message.kind);
  if(message.kind==='offer')await say('answer');done[i].resolve();
 }};};
 return service;
});
try{
 const timeout=new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Public relay verification timed out')),45000);});
 await Promise.race([(async()=>{await services[0].initialize(room);await services[1].connect(room);await Promise.all(waits);})(),timeout]);
 assert.deepEqual(received,[['answer'],['offer']]);report.status='pass';report.bothDirections=true;report.attachmentPayloads=true;
}catch(error){report.status='failed';report.error=error.message;process.exitCode=1;}finally{
 clearTimeout(timer);services.forEach(s=>s.destroy());report.states=states;report.connectionsClosed=services.every(s=>s.isDestroyed&&s.ws===null);
 await mkdir(new URL('../test-results/',import.meta.url),{recursive:true});await writeFile(new URL('../test-results/device-sync-live.json',import.meta.url),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report));
}
