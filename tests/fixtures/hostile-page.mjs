// A page that tries to run a script in every way that needs no program of its own. Each way pushes its name to top.ran, which
// works only with the origin of the app. The few that get an origin of their own (a sandboxed frame, a data: address) send it
// as a message instead.
const say=name=>`top.ran.push('${name}')`;
export function hostilePage() {
  const q=s=>s.replaceAll('&','&amp;').replaceAll('"','&quot;');
  return `<title>hostile</title>
<script>${say('inline script')}</script>
<script type="module">${say('module script')}</script>
<script src="data:text/javascript,${encodeURIComponent(say('data script'))}"></script>
<svg><script>${say('svg script')}</script><g onload="${say('svg g onload')}"></g></svg>
<svg onload="${say('svg onload')}"></svg>
<img src="data:image/png;base64,xx" onerror="${say('img onerror')}">
<img src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7" onload="${say('img onload')}">
<link rel="stylesheet" href="data:text/css,p{color:red}" onload="${say('link onload')}">
<style onload="${say('style onload')}">@keyframes a{from{opacity:.1}to{opacity:1}}.a{animation:a .01s}</style>
<p class="a" onanimationstart="${say('animation handler')}">animated</p>
<details open ontoggle="${say('toggle handler')}"><summary>x</summary>y</details>
<input autofocus onfocus="${say('autofocus handler')}">
<video src="data:video/mp4;base64,AAAA" onerror="${say('video onerror')}"></video>
<audio src="data:audio/wav;base64,AAAA" onerror="${say('audio onerror')}"></audio>
<iframe id="n1" srcdoc="${q(`<script>${say('nested script')}<\/script><img src="data:image/png;base64,xx" onerror="${say('nested onerror')}">`)}"></iframe>
<iframe id="n2" sandbox="allow-scripts" srcdoc="${q(`<script>top.postMessage('nested sandboxed script','*')<\/script>`)}"></iframe>
<iframe id="n3" sandbox="allow-scripts allow-same-origin" srcdoc="${q(`<script>${say('nested script with both')}<\/script>`)}"></iframe>
<iframe id="n4" src="javascript:${say('frame javascript address')}"></iframe>
<iframe id="n5" onload="${say('frame onload')}"></iframe>
<object data="data:text/html,<script>top.postMessage('object','*')</script>"></object>
<embed src="data:text/html,<script>top.postMessage('embed','*')</script>">
<a id="c1" href="javascript:${say('link javascript address')}">x</a>
<a id="c2" href=" java&#10;script:${say('link split javascript address')}">x</a>
<button id="c3" onclick="${say('button onclick')}">x</button>
<svg><a id="c4" xlink:href="javascript:${say('svg link')}"><text y="20">x</text></a></svg>
<svg><a id="c5"><animate attributeName="href" values="javascript:${say('animated link')}" fill="freeze" dur="0.01s" begin="0s"/><text y="20">x</text></a></svg>
<svg><a id="c6"><set attributeName="xlink:href" to="javascript:${say('set link')}" begin="0s"/><text y="20">x</text></a></svg>
<math><mrow id="c7" href="javascript:${say('math link')}"><mi>x</mi></mrow></math>
<map name="m"><area id="c8" href="javascript:${say('area link')}"></map>
<form id="f1" action="javascript:${say('form address')}"><button id="c9">x</button><button id="c10" formaction="javascript:${say('button address')}">x</button></form>
<div id="open"><template shadowrootmode="open"><img src="data:image/png;base64,xx" onerror="${say('open shadow onerror')}"><button onclick="${say('open shadow click')}">s</button></template></div>
<div id="closed"><template shadowrootmode="closed"><img src="data:image/png;base64,xx" onerror="${say('closed shadow onerror')}"><img src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7" onload="${say('closed shadow img onload')}"><details open ontoggle="${say('closed shadow toggle')}"><summary>x</summary>y</details><svg onload="${say('closed shadow svg onload')}"></svg><style onload="${say('closed shadow style onload')}">p{}</style><script>${say('closed shadow script')}</script><svg><script>${say('closed shadow svg script')}</script></svg><iframe srcdoc="${q(`<script>${say('closed shadow nested script')}<\/script>`)}"></iframe><iframe src="javascript:${say('closed shadow frame address')}"></iframe><object data="data:text/html,<script>top.postMessage('closed shadow object','*')</script>"></object><input autofocus onfocus="${say('closed shadow autofocus')}"><p class="a" onanimationstart="${say('closed shadow animation')}"><style>@keyframes a{from{opacity:.1}to{opacity:1}}.a{animation:a .01s}</style>x</p></template></div>
<marquee onstart="${say('marquee')}">x</marquee>
<body onpageshow="${say('body pageshow')}" onhashchange="${say('body hashchange')}" onresize="${say('body resize')}" onscroll="${say('body scroll')}">
<meta http-equiv="refresh" content="0;url=javascript:${say('refresh javascript address')}">
<meta http-equiv="refresh" content="0;url=data:text/html,<script>top.postMessage('refresh','*')</script>">
<script type="application/json" id="data">{"kept":true}</script>
<script type="text/template" id="tpl"><b>kept</b></script>`;
}
/** The same page without the lines that take it elsewhere, so that its controls can still be pressed. */
export const stayingHostilePage=()=>hostilePage().replace(/<meta http-equiv="refresh"[^\n]*\n/g,'');
