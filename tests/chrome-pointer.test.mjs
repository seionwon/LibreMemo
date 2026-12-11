import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {parseHTML} from 'linkedom';
import {CDP} from './chrome.mjs';

test('Chrome input targets the current button after a library redraw during animation frames',async()=>{
 const {document}=parseHTML('<html><body><button id="action">메뉴</button></body></html>'),old=document.querySelector('#action'),replacement=document.createElement('button');replacement.id='action';
 old.scrollIntoView=()=>{};replacement.scrollIntoView=()=>{};
 // The press asks the page what stands at the point; the stand-in page answers with the button of the moment.
 document.elementFromPoint=()=>document.querySelector('#action');
 old.getBoundingClientRect=()=>old.isConnected?{x:100,y:200,width:80,height:40}:{x:0,y:0,width:0,height:0};replacement.getBoundingClientRect=()=>({x:100,y:200,width:80,height:40});
 let changed=false;const context=vm.createContext({document,requestAnimationFrame:callback=>{if(!changed){changed=true;old.replaceWith(replacement);}queueMicrotask(callback);}}),clicks=[];
 const page=Object.create(CDP.prototype);page.evaluate=expression=>vm.runInContext(expression,context);page.send=async(method,params)=>clicks.push({method,params});
 await page.click('#action');assert.equal(clicks.length,2);for(const click of clicks){assert.equal(click.params.x,140);assert.equal(click.params.y,220);}assert.equal(clicks[0].params.type,'mousePressed');assert.equal(clicks[1].params.type,'mouseReleased');
});

// A dialog that is about to close still takes every press outside it, so the press waits until it would
// reach the control (the real-Chrome side of this is in browser-harness.integration.mjs).
test('Chrome input waits while something else covers the control, and names what covers one that stays covered',async()=>{
 const {document}=parseHTML('<html><body><button id="action"><span id="icon"></span></button><label id="named"><input id="box" type="checkbox"><span id="text">이름</span></label><dialog id="cover" class="modal wide"></dialog></body></html>');
 for(const node of document.querySelectorAll('*')){node.scrollIntoView=()=>{};node.getBoundingClientRect=()=>({x:100,y:200,width:80,height:40});}
 let frames=0,at=()=>null;document.elementFromPoint=()=>at();
 const context=vm.createContext({document,requestAnimationFrame:callback=>{frames++;queueMicrotask(callback);}}),clicks=[];
 const page=Object.create(CDP.prototype);page.evaluate=expression=>vm.runInContext(expression,context);page.send=async(method,params)=>clicks.push({method,params});
 const cover=document.querySelector('#cover');
 // Covered through the tenth frame, free from the eleventh: pressed then, at the same place.
 at=()=>frames<=10?cover:document.querySelector('#icon');
 await page.click('#action');assert.equal(clicks.length,2);assert.equal(frames,11);assert.equal(clicks[0].params.x,140);assert.equal(clicks[0].params.y,220);
 // What stands inside the control, around it, in its own label, or nothing at all at that point is no
 // cover: the press comes after two frames, as it always did.
 for(const [selector,hit] of [['#action','#action'],['#action','#icon'],['#icon','#action'],['#box','#text'],['#action',null]]){
  clicks.length=0;frames=0;at=()=>hit&&document.querySelector(hit);
  await page.click(selector);assert.equal(clicks.length,2,selector+' under '+hit);assert.equal(frames,2,selector+' under '+hit);
 }
 // Covered for good: no press, and the failure names the cover.
 clicks.length=0;frames=0;at=()=>cover;
 await assert.rejects(page.click('#action'),/Element is covered by dialog#cover\.modal\.wide: #action/u);
 assert.equal(clicks.length,0);assert.equal(frames,120);
});
