import test from 'node:test';
import assert from 'node:assert/strict';
import {launchChrome} from './chrome.mjs';

// These check the tools that the other real-Chrome checks stand on, not the app.

// The checks press controls through page.click(). The app's status bar takes 0.22 s to slide in, and a
// check used to press its button the moment it appeared: the place was measured in mid-slide, and when
// the machine was busy the press missed. A control must be pressed where it comes to rest.
test('real Chrome: a click lands on a control that is still sliding into place',{timeout:60000},async()=>{
  const chrome=await launchChrome({firstRun:true});
  try{
    const page=chrome.page;
    await page.evaluate(`(()=>{
      document.body.innerHTML='<style>#bar{position:fixed;left:0;right:0;bottom:0;height:24px;transform:translateY(100%);transition:transform .22s ease}#bar.shown{transform:translateY(0)}#bar button{height:16px;margin:4px}</style><div id="bar"><button id="again">again</button></div>';
      window.__pressed=0;document.querySelector('#again').addEventListener('click',()=>window.__pressed++);
    })()`);
    for(let round=1;round<=5;round++){
      // Hidden below the edge, then told to slide in; the press follows at once.
      await page.evaluate(`(async()=>{const bar=document.querySelector('#bar');bar.classList.remove('shown');await new Promise(resolve=>setTimeout(resolve,300));bar.classList.add('shown');})()`);
      await page.click('#again');
      assert.equal(await page.evaluate('window.__pressed'),round,'press '+round+' reached the button');
    }
    // A control that stands still is pressed as before.
    await page.click('#again');assert.equal(await page.evaluate('window.__pressed'),6);
    assert.deepEqual(chrome.errors,[]);
  }finally{await chrome.close();}
});

// A dialog that is about to close still takes every press outside it. The paste dialog closes a few
// milliseconds after its document is shown; when the machine was busy, a check pressed the settings button
// in that gap, the press went to the dialog, and the check waited in vain for the settings to open.
test('real Chrome: a click waits until a closing dialog no longer covers the control',{timeout:60000},async()=>{
  const chrome=await launchChrome({firstRun:true});
  try{
    const page=chrome.page;
    await page.evaluate(`(()=>{
      document.body.innerHTML='<button id="outside">outside</button><dialog id="cover"><button id="inside">inside</button></dialog>';
      window.__pressed=[];for(const id of ['outside','inside'])document.querySelector('#'+id).addEventListener('click',()=>window.__pressed.push(id));
    })()`);
    for(let round=1;round<=3;round++){
      // Open, and due to close 0.3 s later; the press on the control outside it follows at once.
      await page.evaluate(`(()=>{const dialog=document.querySelector('#cover');dialog.showModal();setTimeout(()=>dialog.close(),300);})()`);
      await page.click('#outside');
      assert.equal(await page.evaluate('window.__pressed.filter(id=>id==="outside").length'),round,'press '+round+' reached the control outside the dialog');
    }
    // A control inside the open dialog is pressed at once; one that stays covered is reported by its cover.
    await page.evaluate(`document.querySelector('#cover').showModal()`);
    await page.click('#inside');assert.equal(await page.evaluate('window.__pressed.at(-1)'),'inside');
    await assert.rejects(page.click('#outside'),/Element is covered by dialog#cover: #outside/u);
    assert.equal(await page.evaluate('window.__pressed.filter(id=>id==="outside").length'),3);
    assert.deepEqual(chrome.errors,[]);
  }finally{await chrome.close();}
});

// A step that is still waiting when its browser is closed must fail at once, not after its time limit:
// the check that opens every format in several browsers closes the others when one of them fails.
test('real Chrome: a wait on a closed browser ends at once',{timeout:60000},async()=>{
  const chrome=await launchChrome({firstRun:true});
  const began=Date.now(),waiting=chrome.page.waitFor('window.__never===true',30000).then(()=>'met',error=>error.message);
  await new Promise(resolve=>setTimeout(resolve,300));
  await chrome.close();
  assert.equal(await waiting,'CDP closed');
  assert.ok(Date.now()-began<10000,'the wait ended '+(Date.now()-began)+' ms after it began');
  await assert.rejects(chrome.page.evaluate('1'),/CDP closed/u);
});
