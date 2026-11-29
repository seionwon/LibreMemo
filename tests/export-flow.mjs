// Existing HTML round-trip scenarios make an explicit choice in the export menu.
// Keep web-page capture clicks unchanged; verify defaults (with-source + HTML).
import assert from 'node:assert/strict';
const MODES={
  html:['with-source','html'],
  'with-source':['with-source','html'],
  'with-source-html':['with-source','html'],
  pdf:['with-source','pdf'],
  'with-source-pdf':['with-source','pdf'],
  'annotations-only':['annotations-only','html'],
  'annotations-only-html':['annotations-only','html'],
  'source-only':['source-only','html'],
  'source-only-html':['source-only','html'],
  'source-only-pdf':['source-only','pdf'],
};
export async function chooseDocumentExport(page,mode='html'){
  const documentOpen=await page.evaluate('!!document.querySelector(".document-host:not([hidden]) iframe")');
  const incomplete=await page.evaluate('!!document.querySelector("[data-book-incomplete]")');
  await page.click('#save-page');if(!documentOpen||incomplete)return;
  await page.waitFor('!!document.querySelector("#dialog[open] [data-document-export]")');
  assert.equal(await page.evaluate('document.querySelector("[data-document-export] input[name=export-scope]:checked").value'),'with-source');
  assert.equal(await page.evaluate('document.querySelector("[data-document-export] input[name=export-format]:checked").value'),'html');
  const [scope,format]=MODES[mode]||['with-source','html'];
  if(scope!=='with-source')await page.click(`[data-document-export] input[name="export-scope"][value="${scope}"]`);
  if(format!=='html')await page.click(`[data-document-export] input[name="export-format"][value="${format}"]`);
  await page.waitFor('!document.querySelector("[data-export-save]").disabled');
  await page.click('[data-export-save]');
}
