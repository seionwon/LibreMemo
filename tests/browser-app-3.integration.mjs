// A quarter of browser.integration.mjs. That file holds almost half of the real-Chrome checks,
// so its tests run as four files side by side (shardOf in ./chrome.mjs).
process.env.LIBREMEMO_BROWSER_SHARD='3/4';
const {registeredShard}=await import('./browser.integration.mjs');
// Loaded a second time in one process, the file would register nothing more: each part needs a process of its own.
if(registeredShard!=='3/4')throw new Error('tests/browser.integration.mjs was already loaded as part "'+registeredShard+'"; run the browser-app files in separate processes (the default of node --test).');
