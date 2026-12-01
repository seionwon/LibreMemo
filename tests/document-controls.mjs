// Responsive books now close their drawer on small screens. Open it through
// the visible app menu before testing a control inside it; never bypass CSS.
export async function toggleDocumentSidebarFromToolbar(page){
  const menu='.document-host:not([hidden]) [data-action="toggle-sidebar"]';
  if(await page.evaluate(`!!document.querySelector(${JSON.stringify(menu)})?.getClientRects().length`))await page.click(menu);
  else{await page.click('#toolbar [data-action=more]');await page.click('[data-more=sidebar]');}
}
export async function pressEnter(page){
  const key={key:'Enter',code:'Enter',windowsVirtualKeyCode:13};
  await page.send('Input.dispatchKeyEvent',{type:'keyDown',...key,text:'\r'});
  await page.send('Input.dispatchKeyEvent',{type:'keyUp',...key});
}
export async function submitBookSearch(page,doc='document',click=selector=>page.click(selector)){
  if(await page.evaluate(`${doc}.querySelector('.book-search-submit').getClientRects().length>0`))await click('.book-search-submit');
  else await pressEnter(page);
}
export async function searchWholeBook(page,query){
  await page.click('#book-search');await page.evaluate("document.querySelector('#book-search').select()");
  await page.send('Input.insertText',{text:query});await submitBookSearch(page);
}
export async function clickDocumentControl(page,selector){
  await revealDocumentControl(page,selector);
  const point=await page.evaluate(`(async()=>{const f=document.querySelector('.document-host:not([hidden]) iframe.document-frame'),d=f.contentDocument,n=d.querySelector(${JSON.stringify(selector)});if(!n)throw Error('Missing source control: '+${JSON.stringify(selector)});n.scrollIntoView({block:'nearest',inline:'nearest'});await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));const r=n.getBoundingClientRect(),b=f.getBoundingClientRect(),z=b.width/f.offsetWidth,p={x:b.left+(r.left+r.width/2)*z,y:b.top+(r.top+r.height/2)*z},inside=d.elementFromPoint(r.left+r.width/2,r.top+r.height/2),outside=document.elementFromPoint(p.x,p.y);if(outside!==f||!n.contains(inside))throw Error('Source control is obscured: '+JSON.stringify({selector:${JSON.stringify(selector)},point:p,node:r.toJSON(),frame:b.toJSON(),inside:inside?.outerHTML.slice(0,300),outside:outside?.outerHTML.slice(0,300)}));return p;})()`);
  for(const type of ['mousePressed','mouseReleased'])await page.send('Input.dispatchMouseEvent',{type,...point,button:'left',clickCount:1});
}
export async function revealDocumentControl(page,selector){
  await page.evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
  const close=await page.evaluate(`(()=>{const f=document.querySelector('.document-host:not([hidden]) iframe.document-frame'),d=f?.contentDocument,n=d?.querySelector(${JSON.stringify(selector)}),sidebar=d?.querySelector('[data-librememo-native-sidebar]');return !!n&&!n.matches('#reader-menu,[data-action=toggle-sidebar]')&&!n.closest('[data-librememo-native-sidebar]')&&d.documentElement.hasAttribute('data-librememo-compact-ui')&&!!sidebar?.getClientRects().length;})()`);
  // The app row stays visible even when a static document has scrolled its
  // iframe out of view. Use that real control, and wait for the drawer to close.
  if(close){await toggleDocumentSidebarFromToolbar(page);await page.waitFor(`!document.querySelector('.document-host:not([hidden]) iframe.document-frame')?.contentDocument?.querySelector('[data-librememo-native-sidebar]')?.getClientRects().length`);}
  const hidden=await page.evaluate(`(()=>{const f=document.querySelector('.document-host:not([hidden]) iframe.document-frame'),n=f?.contentDocument?.querySelector(${JSON.stringify(selector)});const sidebar=n?.closest('[data-librememo-native-sidebar]');return !!sidebar&&!sidebar.getClientRects().length;})()`);
  if(!await page.evaluate(`!!document.querySelector('.document-host:not([hidden]) iframe.document-frame')?.contentDocument?.querySelector(${JSON.stringify(selector)})?.closest('[data-librememo-native-sidebar]')`))return;
  if(hidden)await toggleDocumentSidebarFromToolbar(page);
  try{await page.waitFor(`!!document.querySelector('.document-host:not([hidden]) iframe.document-frame')?.contentDocument?.querySelector('[data-librememo-native-sidebar]')?.getClientRects().length`);}catch(error){throw Error(error.message+' '+JSON.stringify(await page.evaluate(`(()=>{const d=document.querySelector('.document-host:not([hidden]) iframe.document-frame').contentDocument,n=d.querySelector('[data-librememo-native-sidebar]');return {root:d.documentElement.outerHTML.slice(0,350),body:d.body.className,sidebar:n?.outerHTML.slice(0,250),display:n&&d.defaultView.getComputedStyle(n).display};})()`)));}
  const parents=await page.evaluate(`(()=>{const d=document.querySelector('.document-host:not([hidden]) iframe.document-frame').contentDocument,n=d.querySelector(${JSON.stringify(selector)}),path=e=>e.id?'#'+CSS.escape(e.id):e.parentElement?path(e.parentElement)+' > '+e.localName+':nth-child('+([...e.parentElement.children].indexOf(e)+1)+')':e.localName,result=[];for(let g=n?.parentElement;g;g=g.parentElement)if(g.localName==='details'&&!g.open&&!g.querySelector(':scope > summary')?.contains(n))result.unshift(path(g));return result;})()`);
  for(const parent of parents){
    const point=await page.evaluate(`(async()=>{const f=document.querySelector('.document-host:not([hidden]) iframe.document-frame'),e=f.contentDocument.querySelector(${JSON.stringify(parent+' > summary')});e.scrollIntoView({block:'nearest'});await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));const b=f.getBoundingClientRect(),r=e.getBoundingClientRect(),z=b.width/f.offsetWidth,u=Number.parseFloat(f.contentDocument.documentElement.style.getPropertyValue('--librememo-reader-ui-scale'))||1;return {x:b.left+(r.left+8*u)*z,y:b.top+(r.top+r.height/2)*z};})()`);
    for(const type of ['mousePressed','mouseReleased'])await page.send('Input.dispatchMouseEvent',{type,...point,button:'left',clickCount:1});
    await page.waitFor(`document.querySelector('.document-host:not([hidden]) iframe.document-frame').contentDocument.querySelector(${JSON.stringify(parent)}).open`);
  }

}

export async function revealAppOutline(page,selector){
  const parents=await page.evaluate(`(()=>{const n=document.querySelector(${JSON.stringify(selector)}),parents=[];for(let p=n?.parentElement;p;p=p.parentElement)if(p.matches('details[data-outline-group]')&&!p.open&&!p.querySelector(':scope > summary')?.contains(n))parents.unshift(p.dataset.outlineGroup);return parents;})()`);
  for(const parent of parents){const group='#sidebar [data-outline-group="'+parent+'"]',point=await page.evaluate(`(async()=>{const n=document.querySelector(${JSON.stringify(group+' > summary')});n.scrollIntoView({block:'nearest'});await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));const r=n.getBoundingClientRect();return {x:r.left+8,y:r.top+r.height/2};})()`);for(const type of ['mousePressed','mouseReleased'])await page.send('Input.dispatchMouseEvent',{type,...point,button:'left',clickCount:1});await page.waitFor(`document.querySelector(${JSON.stringify(group)}).open`);}
}
