import {t} from './i18n.js';
// Ported from MemoSuite MemoReadAloud.tsx (UI) and readAloudRuntime.ts (browser engine).
// See docs/tts-source.md for provenance and the iframe/lifecycle adapters.
import {currentSection,textIndex,resolveTextAnchor,rangeFromOffsets} from './document.js';
import {PAGE_BOTTOM} from './reading-layout.js';
import {parentOf} from './utils.js';

// The imported HTML can itself contain an application shell. Read its prose pane,
// never its navigation, including navigation nested inside <main>.
const READING_CHROME = 'nav, aside, [role="navigation"], [role="complementary"], [role="menu"], [role="menubar"], [role="toolbar"], #librememo-annotation-layer, [data-librememo-box-layer], .toc, #toc, .sidebar, #sidebar, .book-toc, #book-toc, .book-sidebar, #book-sidebar, .table-of-contents, #table-of-contents, [data-toc], [data-sidebar]';
export function isReadAloudChrome(element) { return !!element?.closest(READING_CHROME); }
export function readAloudRoot(doc) {
  const selectors=['[data-tts-root]', '[data-book-content]', '.wm-doc', 'main, [role="main"]', '#main-content, #book-content, .main-content, .book-content', 'article'];
  for (const selector of selectors) {
    const root=[...doc.querySelectorAll(selector)].find(el=>!isReadAloudChrome(el)&&!el.closest('[hidden], [aria-hidden="true"]'));
    if(root)return root;
  }
  return doc.body;
}
/** Resolve a TTS boundary without scanning all later text nodes per sentence. */
export function readAloudPosition(parts,offset,isEnd=false) {
  let lo=0,hi=parts.length;
  while(lo<hi){const mid=(lo+hi)>>>1;if(isEnd?parts[mid].start<offset:parts[mid].start<=offset)lo=mid+1;else hi=mid;}
  if(!parts.length)return null;
  if(!lo)return {node:parts[0].node,offset:parts[0].offset,part:0};
  const part=lo-1,pt=parts[part];
  return {node:pt.node,offset:pt.offset+Math.max(0,Math.min(offset-pt.start,pt.length)),part};
}
// ── Stopping a network voice (twin of MemoSuite readAloudEngine.ts) ──
// Chrome's "Google …" network voices fetch a sentence's audio before they play it, and their
// engine DROPS a cancel() that arrives during the fetch: the page is told the utterance was
// cancelled, yet the engine plays the whole sentence. No later cancel() reaches it either; a
// speak() of anything makes the engine drop it at once (measured 2026-12-11, Chrome 158, the
// engine's own <audio> element watched). ⏸ pressed between two sentences lands exactly in that
// fetch, so the voice read one more sentence under a player that showed "paused". For these
// voices a stop that comes before `start` is therefore followed by a FLUSH: an utterance of one
// space at volume 0, for which the engine drops the sentence and "plays" 0.3 s of nothing.
const startedUtterances = new WeakSet();
const flushing = new WeakMap();   // speechSynthesis → its silent utterance, until the engine is done with it
export function dropsEarlyStop(voice) { return !!voice && voice.localService === false && /^Google\b/i.test(voice.name || ''); }
function speakUtterance(synth, utterance) {
  // Not behind a flush still in flight: cancel + speak in one task replaces it.
  if (flushing.has(synth)) { flushing.delete(synth); try { synth.cancel(); } catch (e) { /* ignore */ } }
  synth.speak(utterance);
}
function stopUtterance(win, utterance) {
  const synth = win.speechSynthesis;
  try { synth.cancel(); } catch (e) { /* ignore */ }
  if (!utterance || startedUtterances.has(utterance) || !dropsEarlyStop(utterance.voice)) return;
  try {
    const silent = new win.SpeechSynthesisUtterance(' ');
    silent.voice = utterance.voice; silent.lang = utterance.lang; silent.volume = 0;
    silent.onend = silent.onerror = () => { if (flushing.get(synth) === silent) flushing.delete(synth); };
    flushing.set(synth, silent);
    synth.speak(silent);
  } catch (e) { flushing.delete(synth); }
}
// ── Finding the place again after the page changed (twin of MemoSuite readAloudAnchor.ts) ──
// Where is old[i] in next? old[i-1] and before were heard, old[i+1] and after were not. Returns
// {at, exact}: `at` indexes the new list (it can be its length: nothing left), `exact` says it is
// the very sentence asked for; when that sentence is gone, `at` is where the unread text most
// likely begins. Returns null when the page no longer holds this reading (it is empty, or shares
// next to nothing with what was being read): the caller must not read on from a guess then.
// known(k) is what the caller knows about old[k] beyond its words, which repeat (every chapter
// ends with the same headings): a number ≥ 0 — it is this sentence of the new list; -1 — it is no
// longer read (folded, hidden), so the same words elsewhere are another sentence; undefined —
// only its words can find it. Sentences known to stand also fence in those found by words alone.
export function reanchorSentence(old, i, next, known) {
  if (!next.length) return null;
  const norm = text => text.replace(/\s+/g, ' ').trim();
  const oldKeys = old.map(s => norm(s.text)), nextKeys = next.map(s => norm(s.text)), where = new Map();
  nextKeys.forEach((key, j) => { const list = where.get(key); if (list) list.push(j); else where.set(key, [j]); });
  // The same document? At least two sentences and a fifth of the shorter list must be found in
  // the other one. Two different chapters still share a heading; a fold, a highlight or text still
  // arriving leaves far more than that in common.
  const distinct = new Set(oldKeys);
  let shared = 0;
  distinct.forEach(key => { if (where.has(key)) shared++; });
  const shorter = Math.min(distinct.size, where.size);
  if (shared < Math.min(2, shorter) || shared * 5 < shorter) return null;
  const asked = new Map();
  const sure = k => {
    if (!known) return undefined;
    if (!asked.has(k)) { const j = known(k); asked.set(k, j !== undefined && j >= next.length ? undefined : j); }
    return asked.get(k);
  };
  const itself = i < old.length ? sure(i) : undefined;
  if (itself !== undefined && itself >= 0) return {at: itself, exact: true};
  // The nearest sentences known to stand, before and after: the fence for everything between.
  let lowK = -1, lowJ = -1, highK = old.length, highJ = next.length;
  if (known) {
    for (let k = i - 1; k >= 0; k--) { const j = sure(k); if (j !== undefined && j >= 0) { lowK = k; lowJ = j; break; } }
    for (let k = i + 1; k < old.length; k++) { const j = sure(k); if (j !== undefined && j >= 0) { highK = k; highJ = j; break; } }
    if (highJ <= lowJ) { highK = old.length; highJ = next.length; }   // the two changed order: trust what was heard
  }
  const places = k => {
    if (k < 0 || k >= old.length) return [];
    const j = sure(k);
    if (j !== undefined) return j >= 0 ? [j] : [];
    const found = where.get(oldKeys[k]);
    if (!found) return [];
    return known ? found.filter(at => at > lowJ && at < highJ) : found;
  };
  // A sentence can occur twice: its neighbours decide which one is ours, then the one nearest to
  // where the old position falls in the new list.
  const pick = (k, candidates) => {
    const expected = old.length > 1 ? (k / (old.length - 1)) * (next.length - 1) : 0;
    let best = candidates[0], bestScore = -1, bestDistance = Infinity;
    for (const j of candidates) {
      let score = 0;
      for (const d of [-2, -1, 1, 2]) { const a = oldKeys[k + d]; if (a !== undefined && a === nextKeys[j + d]) score++; }
      const distance = Math.abs(j - expected);
      if (score > bestScore || (score === bestScore && distance < bestDistance)) { best = j; bestScore = score; bestDistance = distance; }
    }
    return best;
  };
  // The nearest surviving sentence already heard, and the nearest one still ahead.
  let heard = -1, back = 0, ahead = -1, by = 0;
  for (let k = 1; i - k >= Math.max(0, lowK); k++) { const found = places(i - k); if (found.length) { heard = pick(i - k, found); back = k; break; } }
  for (let k = 1; i + k <= Math.min(old.length - 1, highK); k++) { const found = places(i + k); if (found.length) { ahead = pick(i + k, found); by = k; break; } }
  if (heard >= 0 && ahead <= heard) ahead = -1;   // the two changed order: trust what was heard
  // 1. The sentence itself, where it still stands between those two.
  const here = places(i).filter(j => j > heard && (ahead < 0 || j < ahead));
  if (here.length) return {at: pick(i, here), exact: true};
  // 2. Gone: the unread text begins somewhere between the two. Of the two guesses take the
  //    earlier: hearing a sentence twice is better than skipping one.
  if (heard >= 0 && ahead >= 0) return {at: Math.max(heard + 1, Math.min(heard + back, ahead - by)), exact: false};
  if (heard >= 0) return {at: Math.min(next.length, heard + back), exact: false};
  if (ahead >= 0) return {at: Math.max(0, ahead - by), exact: false};
  return null;
}
export function createReadAloud(reader) {
  const U = reader.host.ownerDocument, W = U.defaultView, D = reader.doc, R = D.defaultView;
  const CSS = R.CSS, NodeFilter = R.NodeFilter, SpeechSynthesisUtterance = W.SpeechSynthesisUtterance;
  const events = new W.AbortController();
  const listen = (target, type, fn, capture=false) => target.addEventListener(type, fn, {capture, signal:events.signal});
  const mount = U.getElementById('app') || U.body;
  let highlightSheet;
  try {
    highlightSheet = new R.CSSStyleSheet();
    highlightSheet.replaceSync('::highlight(mstts){background:#7b61ff33;text-decoration:underline 2px #7b61ff66;}');
    D.adoptedStyleSheets=[...D.adoptedStyleSheets,highlightSheet];
  } catch {}
  function visibleRect(rect) {
    const frame=reader.frame.getBoundingClientRect(),bottom=Number.isFinite(rect.bottom)?rect.bottom:rect.top+rect.height;
    return {top:frame.top+rect.top*reader.zoom,bottom:frame.top+bottom*reader.zoom,height:rect.height*reader.zoom};
  }
  function visibleViewBounds(root) {
    const vp=reader.viewport.getBoundingClientRect(),vpH=reader.viewport.clientHeight>0?Math.min(vp.height,reader.viewport.clientHeight):vp.height;
    let top=vp.top,bottom=vp.top+vpH;
    const zoom=Math.max(0.2,Number(reader.zoom)||1),frame=reader.frame?.getBoundingClientRect?.()||{top:0};
    try {
      const host=reader.findAnnotationScrollHost?.();
      if(host&&host!==D.body&&host!==D.documentElement&&(!root||host===root||host.contains?.(root))){
        const hr=host.getBoundingClientRect?.();
        if(hr&&hr.height>0){
          const hTop=frame.top+hr.top*zoom,hBottom=frame.top+hr.bottom*zoom;
          if(Math.min(bottom,hBottom)-Math.max(top,hTop)>=40){top=Math.max(top,hTop);bottom=Math.min(bottom,hBottom);}
        }
      }
      const pageTop=D.getElementById?.('librememo-page-top'),ptr=pageTop?.getBoundingClientRect?.();
      if(ptr&&ptr.height>0){const ptBottom=frame.top+ptr.bottom*zoom;if(bottom-Math.max(top,ptBottom)>=40)top=Math.max(top,ptBottom);}
      const pageBottom=D.getElementById?.('librememo-page-bottom'),pbr=pageBottom?.getBoundingClientRect?.();
      if(pbr&&pbr.height>0&&pbr.top>0){const pbTop=frame.top+pbr.top*zoom;if(Math.min(bottom,pbTop)-top>=40)bottom=Math.min(bottom,pbTop);}
      if(typeof R?.getComputedStyle==='function'&&D.querySelectorAll){
        const vpW=vp.width||reader.viewport.clientWidth||0;
        const bars=D.querySelectorAll('[data-librememo-doc-topbar], header, nav, [role="banner"], [role="navigation"], .topbar, #topbar, .navbar, #navbar');
        for(const barEl of bars){
          if(root?.contains?.(barEl)||barEl.closest?.('[hidden], [aria-hidden="true"]'))continue;
          const st=R.getComputedStyle(barEl);
          if(!st||(st.position!=='fixed'&&st.position!=='sticky'))continue;
          if(st.display==='none'||st.visibility==='hidden'||st.pointerEvents==='none'||Number(st.opacity)===0)continue;
          const br=barEl.getBoundingClientRect();
          if(!(br.height>0)||br.height*zoom>Math.min(120,vpH*0.25)||br.top*zoom>8||br.bottom*zoom<=4)continue;
          if(vpW>0&&br.width*zoom<vpW*0.5)continue;
          const barBottom=frame.top+br.bottom*zoom;
          if(bottom-Math.max(top,barBottom)>=40)top=Math.max(top,barBottom);
        }
      }
    } catch {}
    return {top,bottom,height:Math.max(1,bottom-top)};
  }

  if (!('speechSynthesis' in W)) return;                       // no engine → no button at all
  var ROOT = readAloudRoot(D);
  if (!ROOT) return;
  var T = {play:t('소리내어 읽기'),pause:t('일시정지'),prev:t('이전 문장'),next:t('다음 문장'),speed:t('읽는 속도'),settings:t('낭독 설정'),stop:t('정지'),close:t('플레이어 닫기'),lang:t('언어'),voice:t('음성'),voice_auto:t('자동 (UI 언어)'),voice_none:t('이 언어의 설치된 음성이 없어 브라우저 기본 음성으로 읽습니다.'),hint:t('선택한 언어의 음성 하나로 끝까지 읽습니다 — 본문 속 다른 언어 단어도 포함해서요.')};
  var lb = function (k, d) { return T[k] || d; };
  var BOOK_LANG = String(U.documentElement.lang || 'ko').split('-')[0];

  var UTTER_TAG = { ko: 'ko-KR', en: 'en-US', ja: 'ja-JP', 'zh-CN': 'zh-CN', 'zh-TW': 'zh-TW',
    es: 'es-ES', fr: 'fr-FR', de: 'de-DE', ru: 'ru-RU', pt: 'pt-BR', it: 'it-IT' };
  var LANG_LABEL = { ko: '한국어', en: 'English', ja: '日本語', 'zh-CN': '简体中文', 'zh-TW': '繁體中文',
    es: 'Español', fr: 'Français', de: 'Deutsch', ru: 'Русский', pt: 'Português', it: 'Italiano' };
  var RATES = [0.8, 1, 1.25, 1.5, 2];
  var RATE_KEY = 'msuite_tts_rate', LANG_KEY = 'librememo_tts_lang_' + reader.metadata.id;
  var voiceKey = function (l) { return 'msuite_tts_voice_' + l; };
  var ls = function (k) { try { return W.localStorage.getItem(k); } catch (e) { return null; } };
  var lsSet = function (k, v) { try { W.localStorage.setItem(k, v); reader.callbacks?.onPreferenceChange?.(); } catch (e) { /* private mode */ } };

  // ── Voice quality gate (twin of MemoReadAloud) ──
  var JUNK = /espeak|eloquence|\bdesktop\b|compact|albert|bad news|bahh|bells|boing|bubbles|cellos|wobble|good news|jester|organ|superstar|trinoids|whisper|zarvox|junior|kathy|ralph|fred|grandma|grandpa|rocko|shelley|\beddy\b|\bflo\b|\breed\b|\bsandy\b/i;
  var PREMIUM = /natural|neural|premium|enhanced|google|siri|향상|프리미엄/i;
  function rankOf(v) {
    var n = v.name || '';
    if (/natural|neural/i.test(n)) return 4;
    if (/google/i.test(n)) return 3;
    if (/premium|enhanced|siri|향상|프리미엄/i.test(n)) return 2;
    return v.localService ? 0 : 1;
  }
  function voicesForLang(all, lang) {
    var tag = (UTTER_TAG[lang] || 'en-US').toLowerCase(), primary = tag.split('-')[0];
    var norm = function (l) { return String(l || '').replace('_', '-').toLowerCase(); };
    var exact = all.filter(function (v) { return norm(v.lang).indexOf(tag) === 0; });
    var loose = all.filter(function (v) { return norm(v.lang).split('-')[0] === primary && exact.indexOf(v) < 0; });
    var usable = exact.concat(loose).filter(function (v) { return !JUNK.test(v.name || ''); });
    var premium = usable.filter(function (v) { return PREMIUM.test(v.name || ''); });
    return (premium.length ? premium : usable).sort(function (a, b) { return rankOf(b) - rankOf(a); });
  }

  // ── LaTeX → speech (twin of utils/texSpeech.ts) ──
  var GREEK = { alpha: ['알파', 'alpha'], beta: ['베타', 'beta'], gamma: ['감마', 'gamma'], delta: ['델타', 'delta'],
    epsilon: ['엡실론', 'epsilon'], zeta: ['제타', 'zeta'], eta: ['에타', 'eta'], theta: ['세타', 'theta'],
    iota: ['요타', 'iota'], kappa: ['카파', 'kappa'], lambda: ['람다', 'lambda'], mu: ['뮤', 'mu'], nu: ['뉴', 'nu'],
    xi: ['크시', 'xi'], pi: ['파이', 'pi'], rho: ['로', 'rho'], sigma: ['시그마', 'sigma'], tau: ['타우', 'tau'],
    upsilon: ['웁실론', 'upsilon'], phi: ['피', 'phi'], chi: ['카이', 'chi'], psi: ['프사이', 'psi'], omega: ['오메가', 'omega'],
    Gamma: ['대문자 감마', 'capital gamma'], Delta: ['대문자 델타', 'capital delta'], Theta: ['대문자 세타', 'capital theta'],
    Lambda: ['대문자 람다', 'capital lambda'], Pi: ['대문자 파이', 'capital pi'], Sigma: ['대문자 시그마', 'capital sigma'],
    Phi: ['대문자 피', 'capital phi'], Psi: ['대문자 프사이', 'capital psi'], Omega: ['대문자 오메가', 'capital omega'] };
  var SYMS = { pm: [' 플러스마이너스 ', ' plus or minus '], mp: [' 마이너스플러스 ', ' minus or plus '],
    times: [' 곱하기 ', ' times '], cdot: [' 곱하기 ', ' times '], div: [' 나누기 ', ' divided by '],
    infty: ['무한대', 'infinity'], le: [' 작거나 같다 ', ' is less than or equal to '], leq: [' 작거나 같다 ', ' is less than or equal to '],
    ge: [' 크거나 같다 ', ' is greater than or equal to '], geq: [' 크거나 같다 ', ' is greater than or equal to '],
    ne: [' 같지 않다 ', ' is not equal to '], neq: [' 같지 않다 ', ' is not equal to '], approx: [' 약 ', ' approximately '],
    equiv: [' 합동 ', ' is equivalent to '], to: [' 에서 ', ' to '], rightarrow: [' 에서 ', ' to '],
    Rightarrow: [' 이면 ', ' implies '], 'in': [' 는 다음의 원소 ', ' in '], subset: [' 는 다음의 부분집합 ', ' is a subset of '],
    cup: [' 합집합 ', ' union '], cap: [' 교집합 ', ' intersection '], partial: ['편미분 ', 'partial '],
    nabla: ['나블라 ', 'nabla '], cdots: [' 등등 ', ' and so on '], dots: [' 등등 ', ' and so on '], ldots: [' 등등 ', ' and so on '],
    sin: ['사인 ', 'sine '], cos: ['코사인 ', 'cosine '], tan: ['탄젠트 ', 'tangent '], cot: ['코탄젠트 ', 'cotangent '],
    sec: ['시컨트 ', 'secant '], csc: ['코시컨트 ', 'cosecant '], log: ['로그 ', 'log '], ln: ['자연로그 ', 'natural log '],
    exp: ['지수함수 ', 'exponential '], max: ['최댓값 ', 'max '], min: ['최솟값 ', 'min '] };
  var UNI = [['±', ' 플러스마이너스 ', ' plus or minus '], ['×', ' 곱하기 ', ' times '], ['÷', ' 나누기 ', ' divided by '],
    ['≤', ' 작거나 같다 ', ' is less than or equal to '], ['≥', ' 크거나 같다 ', ' is greater than or equal to '],
    ['≠', ' 같지 않다 ', ' is not equal to '], ['≈', ' 약 ', ' approximately '], ['∞', ' 무한대 ', ' infinity '],
    ['√', ' 루트 ', ' square root of '], ['∑', ' 합 ', ' sum '], ['∫', ' 적분 ', ' integral '], ['∂', ' 편미분 ', ' partial '],
    ['π', ' 파이 ', ' pi '], ['²', ' 제곱', ' squared'], ['³', ' 세제곱', ' cubed']];
  // 아래 기호 규칙은 utils/texSpeech.ts와 같다(두 엔진을 재 보고 정한 것 — 그쪽 주석 참고).
  // 가운뎃점은 낱말을 잇는 부호이고("매주·매달"), 곱셈은 양옆이 홀로 선 수식 조각일 때뿐이다.
  var MIDDOT_MATH = /(^|[^0-9A-Za-z가-힣])(\d+|[A-Za-z])[ \t]*[·⋅‧・][ \t]*(?=(?:\d+|[A-Za-z])(?![0-9A-Za-z가-힣]))/g;
  // 자판 기호에 이름을 붙인다 — 그러지 않으면 "⇧⌘S 로 저장"이 "S로 저장"이 된다.
  var KEYS = [[/⌘/g, ' 커맨드 ', ' command '], [/⇧/g, ' 시프트 ', ' shift '], [/⌥/g, ' 옵션 ', ' option '],
    [/⌃/g, ' 컨트롤 ', ' control '], [/[⏎↵]/g, ' 엔터 ', ' enter '], [/⌫/g, ' 백스페이스 ', ' backspace '],
    [/⇥/g, ' 탭 ', ' tab '], [/⎋/g, ' 이에스씨 ', ' escape ']];
  function atomPair(op) {
    return new RegExp('(^|[^0-9A-Za-z가-힣])(\\d+|[A-Za-z])[ \\t]*' + op + '[ \\t]*(?=(?:\\d+|[A-Za-z])(?![0-9A-Za-z가-힣]))', 'g');
  }
  // 수식이면 낱말로, 아니면 쉼표(또는 지움)로 — [math, ko말, en말, 나머지, 나머지 ko, 나머지 en]
  var CONTEXTUAL = [
    [atomPair('→'), ' 에서 ', ' to ', /[ \t]*→[ \t]*/g, ', ', ', '],
    [atomPair('='), ' 는 ', ' equals ', /[ \t]*=[ \t]*/g, null, null],
    [atomPair('>'), ' 크다 ', ' is greater than ', /[ \t]+>[ \t]+/g, ', ', ', '],
    [atomPair('<'), ' 작다 ', ' is less than ', /[ \t]+<[ \t]+/g, ', ', ', '],
    [/(\d)[ \t]*~[ \t]*(?=\d)/g, ' 에서 ', ' to ', /~/g, null, null],
    [/(\w)[ \t]*@[ \t]*(?=\w)/g, ' 골뱅이 ', ' at ', /@/g, null, null]];
  // 숫자+단위 → 한글 수사. 규칙과 애매한 단위 처리는 utils/texSpeech.ts와 같다(그쪽 주석 참고).
  var SINO_UNITS = ['학년','교시','학기','주차','개월','인분','세기','퍼센트','단계','번지','분기',
    '부','장','절','편','항','조','호','급','종','형','년','월','일','분','초','원','층',
    '회','차','등','위','주','쪽','면','도','점','인','문항','교'];
  var NATIVE_UNITS = ['번째','시간','가지','켤레','군데','봉지','상자','다발','송이','조각','방울',
    '개','명','분들','마리','대','권','잔','병','그릇','살','시','달','벌','자루','채','척',
    '통','곳','줄','판','그루','쌍','칸','배','자리','종류','걸음','번'];
  var NATIVE_NUM = ['','한','두','세','네','다섯','여섯','일곱','여덟','아홉','열',
    '열한','열두','열세','열네','열다섯','열여섯','열일곱','열여덟','열아홉','스무'];
  var SINO_DIGIT = ['','일','이','삼','사','오','육','칠','팔','구'];
  function sinoNum(n) {
    if (n <= 0 || n > 99) return '';
    if (n < 10) return SINO_DIGIT[n];
    var t = Math.floor(n / 10), o = n % 10;
    return (t === 1 ? '십' : SINO_DIGIT[t] + '십') + (o ? SINO_DIGIT[o] : '');
  }
  var SHEET_CUES = /(종이|사진|카드|티켓|명함|복사|인쇄|전지|색종이|우표|지폐|서류|프린트|A4|a4)[^가-힣]{0,4}$/;
  var ALL_UNITS = SINO_UNITS.concat(NATIVE_UNITS).sort(function (a, b) { return b.length - a.length; });
  var UNIT_RE = new RegExp('(^|[^0-9.,:/-])(\\d{1,2})[ \\t]*(' + ALL_UNITS.join('|') + ')', 'g');
  var SINO_SET = {}, NATIVE_SET = {};
  for (var si = 0; si < SINO_UNITS.length; si++) SINO_SET[SINO_UNITS[si]] = 1;
  for (var ni = 0; ni < NATIVE_UNITS.length; ni++) NATIVE_SET[NATIVE_UNITS[ni]] = 1;
  function speakKoreanCounters(s) {
    return s.replace(UNIT_RE, function (m, lead, digits, unit, off, full) {
      var n = parseInt(digits, 10);
      if (!n) return m;
      var before = full.slice(0, off + lead.length), after = full.slice(off + m.length);
      var sino = !!SINO_SET[unit] && !NATIVE_SET[unit];
      if (unit === '장') sino = !SHEET_CUES.test(before);
      else if (unit === '번') sino = !/^(씩|이나|밖에|\s*더)/.test(after);
      else if (unit === '대') sino = /^\s*\d/.test(after);
      else if (NATIVE_SET[unit] && SINO_SET[unit]) sino = false;
      if (/제$/.test(before)) sino = true;
      var word = sino ? sinoNum(n) : (n <= 20 ? NATIVE_NUM[n] : '');
      return word ? lead + word + ' ' + unit : m;
    });
  }
  // 한자·가나는 한글 음으로 (한국어로 읽을 때만). 한자 표는 발행할 때 그 책에 실제로 쓰인
  // 글자만 window.__MSTTS_HANJA로 실어 준다 — 1만 자짜리 표를 통째로 넣을 수는 없으므로.
  var KANA_COMBO = 'きゃ캬きゅ큐きょ쿄ぎゃ갸ぎゅ규ぎょ교しゃ샤しゅ슈しょ쇼じゃ자じゅ주じょ조ちゃ차ちゅ추ちょ초ぢゃ자ぢゅ주ぢょ조にゃ냐にゅ뉴にょ뇨ひゃ햐ひゅ휴ひょ효びゃ뱌びゅ뷰びょ뵤ぴゃ퍄ぴゅ퓨ぴょ표みゃ먀みゅ뮤みょ묘りゃ랴りゅ류りょ료';
  var KANA_BASE = 'あ아い이う우え에お오か카が가き키ぎ기く쿠ぐ구け케げ게こ코ご고さ사ざ자し시じ지す스ず즈せ세ぜ제そ소ぞ조た타だ다ち치ぢ지つ츠づ즈て테で데と토ど도な나に니ぬ누ね네の노は하ば바ぱ파ひ히び비ぴ피ふ후ぶ부ぷ푸へ헤べ베ぺ페ほ호ぼ보ぽ포ま마み미む무め메も모や야ゆ유よ요ら라り리る루れ레ろ로わ와ゐ이ゑ에を오ゔ부';
  function flatMap(flat, keyLen) {
    var m = {}, i;
    for (i = 0; i < flat.length; i += keyLen + 1) m[flat.substr(i, keyLen)] = flat.charAt(i + keyLen);
    return m;
  }
  var KANA1 = flatMap(KANA_BASE, 1), KANA2 = flatMap(KANA_COMBO, 2);
  var HANJA = flatMap(String(W.__MSTTS_HANJA || ''), 1);
  var HAN_BASE = 0xAC00;
  function withFinal(s, jong) {
    var i = s.length - 1, code = s.charCodeAt(i) - HAN_BASE;
    if (code >= 0 && code < 11172 && code % 28 === 0) return s.slice(0, i) + String.fromCharCode(HAN_BASE + code + jong);
    return s;
  }
  function cjkToHangul(s) {
    if (!/[\u3040-\u30FF\u3400-\u9FFF\uF900-\uFAFF]/.test(s)) return s;
    var out = '', i, ch, code, kana, next, nk, two, one;
    for (i = 0; i < s.length; i++) {
      ch = s.charAt(i); code = s.charCodeAt(i);
      kana = code >= 0x30A1 && code <= 0x30F6 ? String.fromCharCode(code - 0x60) : ch;   // 가타카나 → 히라가나
      next = s.charAt(i + 1);
      nk = next && next.charCodeAt(0) >= 0x30A1 && next.charCodeAt(0) <= 0x30F6 ? String.fromCharCode(next.charCodeAt(0) - 0x60) : next;
      two = nk ? KANA2[kana + nk] : null;
      if (two) { out += two; i++; continue; }
      one = KANA1[kana];
      if (one) { out += one; continue; }
      if (kana === 'ん') { out = withFinal(out, 4); continue; }
      if (kana === 'っ') { out = withFinal(out, 19); continue; }
      if (ch === 'ー' || ch === '々') continue;
      out += HANJA[ch] || ch;
    }
    return out;
  }
  // 애플 음성은 이모지 이름을 통째로 읽는다(🔁 = "미디어 반복 재생을 의미하는 시계 방향 화살표").
  var PICTO = /[\p{Extended_Pictographic}✓✔✗✘★☆️‍\u{1F3FB}-\u{1F3FF}]/gu;
  function pick(pair, ko) { return ko ? pair[0] : pair[1]; }
  function readGroup(s, i) {
    while (s.charAt(i) === ' ') i++;
    if (s.charAt(i) === '{') {
      var depth = 1, j = i + 1, out = '';
      while (j < s.length && depth > 0) {
        var ch = s.charAt(j);
        if (ch === '{') depth++;
        else if (ch === '}') { depth--; if (!depth) break; }
        out += ch; j++;
      }
      return [out, j + 1];
    }
    if (s.charAt(i) === '\\') {
      var k = i + 1;
      while (k < s.length && /[a-zA-Z]/.test(s.charAt(k))) k++;
      var end = k === i + 1 ? i + 2 : k;
      return [s.slice(i, end), end];
    }
    return [s.charAt(i) || '', i + 1];
  }
  function powerWord(exp, ko) {
    var e = String(exp).trim();
    if (ko) return e === '2' ? ' 제곱' : e === '3' ? ' 세제곱' : ' 의 ' + e + ' 승';
    return e === '2' ? ' squared' : e === '3' ? ' cubed' : ' to the power ' + e;
  }
  function texSpeak(tex, lang) {
    var ko = String(lang || '').indexOf('ko') === 0;
    var src = String(tex || '').replace(/\\left|\\right|\\displaystyle|\\limits|[~]/g, '').replace(/\\[,;:!]/g, ' ');
    var out = '', i = 0, N = src.length, g;
    while (i < N) {
      var c = src.charAt(i);
      if (c === '\\') {
        var j = i + 1;
        while (j < N && /[a-zA-Z]/.test(src.charAt(j))) j++;
        var cmd = src.slice(i + 1, j);
        i = j;
        if (cmd === 'frac' || cmd === 'dfrac' || cmd === 'tfrac') {
          var a = readGroup(src, i); i = a[1];
          var b = readGroup(src, i); i = b[1];
          var A = texSpeak(a[0], lang), B = texSpeak(b[0], lang);
          out += ko ? ' ' + B + ' 분의 ' + A + ' ' : ' ' + A + ' over ' + B + ' ';
        } else if (cmd === 'sqrt') {
          var n = '';
          // Without its closing bracket this went back to the start of the formula, and never came to an end.
          var e0 = src.charAt(i) === '[' ? src.indexOf(']', i) : -1;
          if (e0 >= 0) { n = src.slice(i + 1, e0); i = e0 + 1; }
          g = readGroup(src, i); i = g[1];
          var S = texSpeak(g[0], lang);
          out += n ? (ko ? ' ' + n + '제곱근 ' + S + ' ' : ' ' + n + 'th root of ' + S + ' ')
                   : (ko ? ' 루트 ' + S + ' ' : ' square root of ' + S + ' ');
        } else if (cmd === 'int' || cmd === 'sum' || cmd === 'prod' || cmd === 'lim' || cmd === 'oint') {
          var lo = '', hi = '';
          while (src.charAt(i) === '_' || src.charAt(i) === '^') {
            var which = src.charAt(i); i++;
            g = readGroup(src, i); i = g[1];
            if (which === '_') lo = texSpeak(g[0], lang); else hi = texSpeak(g[0], lang);
          }
          if (cmd === 'lim') {
            var m = ko ? lo.match(/^(.+?) 에서 (.+)$/) : null;
            out += ko ? (m ? ' ' + m[1] + '가 ' + m[2] + '로 갈 때 극한, ' : ' ' + lo + ' 일 때 극한, ')
                      : ' limit as ' + lo + ' of ';
          } else {
            var nm = cmd === 'int' ? ['적분', 'integral'] : cmd === 'oint' ? ['폐곡선 적분', 'contour integral']
                   : cmd === 'sum' ? ['합', 'sum'] : ['곱', 'product'];
            if (lo || hi) out += ko ? ' ' + lo + '부터 ' + hi + '까지 ' + nm[0] + ', ' : ' ' + nm[1] + ' from ' + lo + ' to ' + hi + ' of ';
            else out += ' ' + pick(nm, ko) + ' ';
          }
        } else if (cmd === 'text' || cmd === 'mathrm' || cmd === 'mathbf' || cmd === 'mathit' || cmd === 'operatorname' || cmd === 'mathbb' || cmd === 'mathcal') {
          g = readGroup(src, i); i = g[1];
          out += ' ' + g[0] + ' ';
        } else if (cmd === 'vec' || cmd === 'hat' || cmd === 'bar' || cmd === 'dot' || cmd === 'tilde') {
          g = readGroup(src, i); i = g[1];
          var W2 = { vec: ['벡터', 'vector'], hat: ['햇', 'hat'], bar: ['바', 'bar'], dot: ['도트', 'dot'], tilde: ['틸데', 'tilde'] }[cmd];
          out += ko ? ' ' + W2[0] + ' ' + texSpeak(g[0], lang) + ' ' : ' ' + texSpeak(g[0], lang) + ' ' + W2[1] + ' ';
        } else if (cmd === 'begin') {
          g = readGroup(src, i); i = g[1];
          var endMark = '\\end{' + g[0] + '}';
          var e1 = src.indexOf(endMark, i);
          if (/matrix|cases|array|align/.test(g[0])) {
            out += ko ? ' 행렬 ' : ' matrix ';
            i = e1 >= 0 ? e1 + endMark.length : N;
          }
        } else if (cmd === 'end') {
          g = readGroup(src, i); i = g[1];
        } else if (GREEK[cmd]) { out += ' ' + pick(GREEK[cmd], ko) + ' '; }
        else if (SYMS[cmd]) { out += pick(SYMS[cmd], ko); }
        else if (cmd === '') { i++; }
        else { out += ' ' + cmd + ' '; }
      } else if (c === '^') {
        i++; g = readGroup(src, i); i = g[1];
        out += powerWord(texSpeak(g[0], lang), ko);
      } else if (c === '_') {
        i++; g = readGroup(src, i); i = g[1];
        out += ' ' + texSpeak(g[0], lang) + ' ';
      } else if (c === '=') { out += ko ? ' 는 ' : ' equals '; i++; }
      else if (c === '<') { out += ko ? ' 작다 ' : ' is less than '; i++; }
      else if (c === '>') { out += ko ? ' 크다 ' : ' is greater than '; i++; }
      else if (c === '+') { out += ko ? ' 더하기 ' : ' plus '; i++; }
      else if (c === '-') { out += ko ? ' 마이너스 ' : ' minus '; i++; }
      else if (c === '/') { out += ko ? ' 나누기 ' : ' over '; i++; }
      else if (c === '{' || c === '}') { i++; }
      else { out += c; i++; }
    }
    return out.replace(/\s+/g, ' ').trim();
  }
  function verbalize(s, lang) {
    var ko = String(lang || '').indexOf('ko') === 0, out = String(s || ''), prev = '', i;
    if (ko) out = speakKoreanCounters(cjkToHangul(out));   // 한자·가나 → 한글 음, 숫자+단위 → 한글 수사
    for (i = 0; i < KEYS.length; i++) out = out.replace(KEYS[i][0], ko ? KEYS[i][1] : KEYS[i][2]);
    while (out !== prev) { prev = out; out = out.replace(MIDDOT_MATH, function (m, lead, atom) { return lead + atom + (ko ? ' 곱하기 ' : ' times '); }); }
    out = out.replace(/[ \t]*[·⋅‧・•][ \t]*/g, function (m, off, full) { return String(full).slice(0, off).trim() ? ', ' : ' '; });
    for (i = 0; i < CONTEXTUAL.length; i++) {
      (function (c) {
        var word = ko ? c[1] : c[2], restTo = ko ? c[4] : c[5], p = '';
        while (out !== p) {
          p = out;
          // 그룹이 하나인 규칙도 있다 — 둘째 인자가 문자열이 아니면 그것은 offset이다.
          out = out.replace(c[0], function (m, a, b) { return (typeof b === 'string' ? a + b : a) + word; });
        }
        out = out.replace(c[3], restTo === null ? ' ' : restTo);
      })(CONTEXTUAL[i]);
    }
    for (i = 0; i < UNI.length; i++) out = out.split(UNI[i][0]).join(ko ? UNI[i][1] : UNI[i][2]);
    return out.replace(PICTO, ' ');
  }
  function isNoise(s) {
    var t = String(s || '').replace(/\s+/g, '');
    if (t.length < 9) return false;
    var mathish = 0;
    for (var i = 0; i < t.length; i++) if (/[0-9=+\-*/^_()<>|,.±×÷≤≥≠√∑∫∂π{}\[\]]/.test(t.charAt(i))) mathish++;
    var words = String(s).split(/\s+/).filter(function (w) { return /[a-zA-Z가-힣]{3,}/.test(w); });
    return mathish / t.length > 0.5 && words.length <= 1;
  }

  // ── Reading index over the RENDERED text (twin of buildIndex) ──
  // The nav sidebar (.toc) is skipped: it is a duplicate of the headings, and reading the whole
  // contents list before the book is not what anyone wants.
  // A code BOX (pre) stays silent — reading a whole listing aloud is noise. INLINE code is NOT
  // skipped: it is part of the sentence ("현재 src에 있다면" must not lose the word), so only a
  // <code> that sits inside a <pre> is rejected (see acceptNode).
  var SKIP = 'script, style, noscript, button, input, textarea, select, [hidden], #librememo-annotation-layer, [data-librememo-box-layer], [data-memo-panel], [data-tts-skip], pre, .toc, .mstts-player, .wm-nav-btn, .wm-pdf-float, .office-slide > h2, .office-page > h2';
  // A skipped island may still hold the one thing that IS prose (a widget's finished piece),
  // marked [data-tts-keep]. The NEAREST marker decides — same rule as the in-app player, kept in
  // sync with it.
  function skipped(el, inSelection = false) {
    if (!el || isReadAloudChrome(el) || el.closest('[hidden], [aria-hidden="true"]')) return true;
    // Folded text is not on screen: reading it leaves the voice with no highlight and nothing for
    // the view to follow. Every closed <details> around the element hides it, except from inside
    // that <details>' own <summary> (same rule as MemoSuite's players).
    for (var folded = el.closest('details:not([open])'); folded; folded = parentOf(folded) && parentOf(folded).closest('details:not([open])')) {
      var summary = null;
      for (var child = folded.firstElementChild; child; child = child.nextElementSibling) if (child.localName === 'summary') { summary = child; break; }
      if (!(summary && summary.contains(el))) return true;
    }
    if (!inSelection && ROOT === D.body && el.closest('header, footer')) return true;
    var sk = el.closest(SKIP);
    if (!sk) return false;
    var keep = el.closest('[data-tts-keep]');
    return !(keep && sk.contains(keep));
  }
  // Crossing into a new BLOCK ends the sentence. Without this a heading (which has no full stop)
  // runs into the paragraph below it as ONE sentence, and a sentence can span a SKIPPED block
  // (a code box): the DOM range then covers the whole box, and the follow-scroll yanks the view up
  // to the top of that range before the next sentence brings it back.
  var BLOCK = 'p, li, h1, h2, h3, h4, h5, h6, blockquote, pre, td, th, dt, dd, figcaption, section, article, div, nav, aside, header, footer, main, details, summary, table, tr';
  function blockOf(n) {
    var e = n.parentElement;
    if (!e) return null;
    if (e.closest('.rhwp-text, .djvu-text')) return e.closest('.office-page, [data-djvu-page], svg');
    return e.closest(BLOCK);
  }
  function hasBrInScope(scope, brCache) {
    if (!scope || !scope.querySelector) return false;
    if (!brCache.has(scope)) brCache.set(scope, !!scope.querySelector('br'));
    return brCache.get(scope);
  }
  function lineBreakBetween(a, b, scope, brCache) {
    if (!a || !b || !hasBrInScope(scope, brCache)) return false;
    var cur = a;
    while (cur && cur !== scope) {
      var sib = cur.nextSibling;
      while (sib) {
        if (sib === b || (sib.contains && sib.contains(b))) return false;
        if (sib.localName === 'br' || (sib.querySelector && sib.querySelector('br'))) return true;
        sib = sib.nextSibling;
      }
      cur = cur.parentNode;
    }
    return false;
  }
  function slideLineOf(pe, prevLine) {
    if (!pe || pe.closest('.rhwp-text, .djvu-text')) return null;
    var fo = pe.closest('foreignObject');
    if (fo) {
      var inner = pe.closest(BLOCK);
      if (inner && fo.contains(inner)) return null;
      var group = fo.closest('g, svg'), x = parseFloat(fo.getAttribute('x')), y = parseFloat(fo.getAttribute('y'));
      var w = parseFloat(fo.getAttribute('width')) || 0, h = parseFloat(fo.getAttribute('height')) || 16;
      var endX = Number.isFinite(x) ? x + Math.max(0, w - h / 1.5) : NaN;
      if (prevLine && prevLine.kind === 'fo' && prevLine.group === group && Number.isFinite(y) && Number.isFinite(prevLine.y) &&
          Math.abs(y - prevLine.y) <= Math.max(h, prevLine.h) * 0.45 && (!Number.isFinite(x) || !Number.isFinite(prevLine.x) || x >= prevLine.x - 4)) {
        var joined = fo !== prevLine.node;
        var gap = joined && Number.isFinite(x) && Number.isFinite(prevLine.endX) ? x - prevLine.endX : 0;
        return { kind: 'fo', token: prevLine.token, group: group, x: x, y: y, w: w, h: h, endX: Number.isFinite(endX) ? endX : prevLine.endX, joined: joined, gap: gap, node: fo };
      }
      return { kind: 'fo', token: fo, group: group, x: x, y: y, w: w, h: h, endX: endX, joined: false, gap: 0, node: fo };
    }
    var svgText = pe.closest('text');
    if (svgText) {
      var standalone = !!pe.closest('.office-slide, .office-page, .ebook-fixed-page') || (prevLine?.kind === 'svg-text' && prevLine.node !== svgText);
      return { kind: 'svg-text', token: svgText === prevLine?.node ? prevLine.token : (standalone ? svgText : null), group: svgText.closest('g, svg'), node: svgText };
    }
    return null;
  }
  function buildIndex(root, range = null) {
    // `raw` is the read text without the separators added between nodes: splitting, merging or
    // wrapping text nodes (a highlight, a search mark) changes those separators, never `raw`.
    var parts = [], mathRanges = [], text = '', raw = '', prevBlock = null, prevNode = null, prevSlideLine = null, prevPdfSpan = null, brCache = new WeakMap();
    var walker = D.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode: function (n) {
        var pe = n.parentElement;
        if (!pe || skipped(pe,!!range)) return NodeFilter.FILTER_REJECT;
        if (pe.closest('.katex')) return pe.closest('annotation') ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      }
    });
    var n;
    while ((n = walker.nextNode())) {
      if (range && !range.intersectsNode(n)) continue;
      var from = range && range.startContainer === n ? range.startOffset : 0;
      var to = range && range.endContainer === n ? range.endOffset : n.data.length;
      if (to <= from) continue;
      var data = n.data.slice(from,to), pe2 = n.parentElement;
      var slideLine = slideLineOf(pe2, prevSlideLine);
      var blk = slideLine?.token || blockOf(n);
      var pdfSpan = pe2 ? pe2.closest('[data-pdf-text]') : null;
      if (prevBlock && blk !== prevBlock) text += '\n';   // block boundary = sentence boundary
      else if (prevNode && lineBreakBetween(prevNode, n, blk || root, brCache)) text += '\n';
      else if (pdfSpan && prevPdfSpan && pdfSpan !== prevPdfSpan) {
        var top1 = parseFloat(prevPdfSpan.style?.top), top2 = parseFloat(pdfSpan.style?.top);
        var left1 = parseFloat(prevPdfSpan.style?.left), left2 = parseFloat(pdfSpan.style?.left);
        if ((!prevPdfSpan.style?.top && !pdfSpan.style?.top) || (Number.isFinite(top1) && Number.isFinite(top2) && Math.abs(top1 - top2) > 0.4) || (Number.isFinite(left1) && Number.isFinite(left2) && left2 < left1 - 0.5)) text += '\n';
        else if (!/\s$/.test(text) && !/^\s/.test(data)) text += ' ';
      } else if (slideLine?.joined && !/\s$/.test(text) && !/^\s/.test(data) && (/[.!?…。]$/.test(text) || slideLine.gap > Math.min(slideLine.h, prevSlideLine.h) * 0.15)) {
        text += ' ';
      } else if (prevNode && pe2 !== prevNode.parentElement && /[.!?…。]$/.test(text) && !/^\s/.test(data) &&
          (/[\p{Script=Hangul}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(data.charAt(0)) || pe2?.closest('.rhwp-text, .djvu-text') !== prevNode.parentElement?.closest('.rhwp-text, .djvu-text'))) {
        text += ' ';
      }
      prevBlock = blk; prevNode = n; prevSlideLine = slideLine; prevPdfSpan = pdfSpan;
      if (pe2 && pe2.closest('annotation')) mathRanges.push({ start: text.length, end: text.length + data.length, tex: data });
      parts.push({ node: n, start: text.length, offset:from, length:to-from, diagram:!!pe2.closest('svg'), raw:raw.length });
      text += data; raw += data;
    }
    return { text: text, raw: raw, parts: parts, mathRanges: mathRanges };
  }
  // isEnd: a range END that falls exactly on a node boundary must stay in the node it closes —
  // resolving it to the START of the next node made ranges reach across the gap (into whatever
  // follows a skipped code block), which is what produced the giant highlight + scroll jump.
  function posAt(parts, offset, isEnd) { return readAloudPosition(parts,offset,isEnd); }
  // A sentence too long for one breath is read in pieces. Past 1,000 spoken characters the rest
  // of a sentence used to be dropped (the page showed it, the voice never read it), and far longer
  // text makes Chrome's network voices hang without a word (measured 2026-12-11, Chrome 158: a
  // sentence of 1,500 characters starts, one of 2,000 never does, with no event at all). A piece
  // ends where a reader would pause: after a comma or the like, else at a space, else anywhere.
  // Sentences up to LONGEST_SENTENCE stay whole, so no piece is a few stray words.
  var PIECE_CHARS = 400, LONGEST_SENTENCE = 500, SAY_CHARS = 1000;
  function cutLongSentence(text, start, end) {
    var out = [];
    while (end - start > LONGEST_SENTENCE) {
      var win = text.slice(start, start + PIECE_CHARS), cut = -1, m2;
      // A comma inside a number (1,000) or a colon inside a time (12:30) is no pause: a latin
      // mark counts only before whitespace.
      var marks = /[,;:]\s+|[，、；：]\s*/g;
      while ((m2 = marks.exec(win))) { if (m2.index + m2[0].length > PIECE_CHARS / 2) cut = m2.index + m2[0].length; }
      if (cut < 0) { var space = win.search(/\s+\S*$/); if (space > PIECE_CHARS / 2) cut = space; }
      if (cut < 0) cut = /[\uD800-\uDBFF]$/.test(win) ? PIECE_CHARS - 1 : PIECE_CHARS;
      var stop = start + cut;
      while (stop > start && /\s/.test(text.charAt(stop - 1))) stop--;
      out.push({ start: start, end: stop });
      start += cut;
      while (start < end && /\s/.test(text.charAt(start))) start++;
    }
    if (end > start) {
      // What is left may be nothing to read (a closing bracket): it stays with the piece before.
      if (out.length && !/[\p{L}\p{N}]/u.test(text.slice(start, end))) out[out.length - 1].end = end;
      else out.push({ start: start, end: end });
    }
    return out;
  }
  function splitSentences(text, allowShort = false) {
    var seg = [], re = /[^.!?…。\n]+[.!?…。]*\s*/g, m;
    while ((m = re.exec(text))) {
      var raw = m[0], t = raw.trim();
      if (t.length >= (allowShort ? 1 : 2) && /[\p{L}\p{N}]/u.test(t)) {
        seg.push({ start: m.index + (raw.length - raw.replace(/^\s+/, '').length), end: m.index + raw.replace(/\s+$/, '').length });
      }
    }
    // The whole text, however long: a list cut short (it used to stop at 4,000 sentences) has no
    // entry for what is on screen further down, and ▶ there started reading the first sentence of
    // the document instead.
    // A dot INSIDE a token is not a full stop: 'apps/server/.env', '1.2.3', 'e.g.' would otherwise be
    // cut mid-word ("설정은 apps/server/." then "env 파일에…"). A real terminator is followed by
    // whitespace or the end of the text, so glue a segment to the next one when it is not.
    var out = [];
    for (var i = 0; i < seg.length; i++) {
      var cur = seg[i];
      while (i + 1 < seg.length) {
        var after = text.charAt(cur.end);
        if (!after || /\s/.test(after)) break;
        i++;
        cur = { start: cur.start, end: seg[i].end };
      }
      var pieces = cur.end - cur.start > LONGEST_SENTENCE ? cutLongSentence(text, cur.start, cur.end) : [cur];
      for (var p = 0; p < pieces.length; p++) out.push({ start: pieces[p].start, end: pieces[p].end, text: text.slice(pieces[p].start, pieces[p].end) });
    }
    return out;
  }
  function caretAt(x, y) {
    if (typeof D.caretPositionFromPoint === 'function') {
      var p = D.caretPositionFromPoint(x, y);
      return p ? { node: p.offsetNode, offset: p.offset } : null;
    }
    if (typeof D.caretRangeFromPoint === 'function') {
      var r = D.caretRangeFromPoint(x, y);
      return r ? { node: r.startContainer, offset: r.startOffset } : null;
    }
    return null;
  }

  // ── State ──
  var state = 'idle';                   // idle | ready | playing | paused
  var run = null;                       // { sents, i, stopped }; parts, part: a speech said in several utterances (speakFrom)
  var idx = null;
  var activeUtterance = null, lastUtterance = null, startTimer = null;
  var staleIndex = false;               // a <details> was folded or opened since the index was built
  var pausedAt = null, pausedTarget = null, pausedSelection = null;
  var selectionScope = null;             // pinned DOM range; never expands to the document
  var rate = (function () { var v = Number(ls(RATE_KEY)); return RATES.indexOf(v) >= 0 ? v : 1; })();
  var lang = (function () { var v = ls(LANG_KEY); return v && UTTER_TAG[v] ? v : (UTTER_TAG[BOOK_LANG] ? BOOK_LANG : 'en'); })();
  var languageChoice = ls(LANG_KEY) || 'auto';
  var voiceURI = ls(voiceKey(lang)) || 'auto';
  var voices = [];
  function loadVoices() { try { voices = W.speechSynthesis.getVoices() || []; } catch (e) { voices = []; } }
  loadVoices();
  if (W.speechSynthesis.addEventListener) listen(W.speechSynthesis,'voiceschanged',function () {
    loadVoices();if(!panel)return;
    const expanded=panel.querySelector('.mstts-select-trigger[aria-expanded=true]')?.getAttribute('aria-label');
    fillPanel();
    if(expanded)[...panel.querySelectorAll('.mstts-select-trigger')].find(button=>button.getAttribute('aria-label')===expanded)?.click();
  });
  function resolveVoice() {
    var list = voicesForLang(voices, lang);
    if (voiceURI && voiceURI !== 'auto') {
      for (var i = 0; i < voices.length; i++) if (voices[i].voiceURI === voiceURI) return voices[i];
    }
    return list.length ? list[0] : null;
  }
  let diagramPaint=null, diagramRanges=[], diagramResize=null, diagramFrame=null;
  function clearPaint() {
    try { if (CSS && CSS.highlights) CSS.highlights['delete']('mstts'); } catch (e) { /* ignore */ }
    if(diagramFrame!==null)R.cancelAnimationFrame?.(diagramFrame);diagramFrame=null;
    diagramResize?.disconnect();diagramResize=null;diagramPaint?.remove();diagramPaint=null;diagramRanges=[];
  }
  function drawDiagramPaint() {
    diagramFrame=null;if(!diagramPaint)return;
    const boxes=[],seen=new Set(),zoom=Math.max(.2,Number(reader.zoom)||1);
    for(const range of diagramRanges){
      if(!range.startContainer.isConnected||!range.endContainer.isConnected)continue;
      for(const rect of range.getClientRects()){
        if(!(rect.width>0&&rect.height>0))continue;
        const key=[rect.left,rect.top,rect.width,rect.height].join(',');if(seen.has(key))continue;seen.add(key);
        const box=D.createElement('div');
        box.style.cssText=`all:initial!important;display:block!important;position:fixed!important;left:${rect.left}px!important;top:${rect.top}px!important;width:${rect.width}px!important;height:${rect.height+2/zoom}px!important;box-sizing:border-box!important;background:#7b61ff1f!important;box-shadow:inset 0 -${1/zoom}px 0 #7b61ff99!important;pointer-events:none!important;`;
        boxes.push(box);
      }
    }
    diagramPaint.replaceChildren(...boxes);
  }
  function refreshDiagramPaint() {
    if(!diagramPaint||diagramFrame!==null)return;
    if(R.requestAnimationFrame)diagramFrame=R.requestAnimationFrame(drawDiagramPaint);else drawDiagramPaint();
  }
  function paintSentence(start, end) {
    const groups=[], ranges=[[],[]];
    let from=start, diagram=idx.parts[start.part].diagram;
    for (let i=start.part+1;i<=end.part;i++) {
      const part=idx.parts[i];
      if (part.diagram===diagram) continue;
      const previous=idx.parts[i-1];
      groups.push({from,to:{node:previous.node,offset:previous.offset+previous.length},diagram});
      from={node:part.node,offset:part.offset};diagram=part.diagram;
    }
    groups.push({from,to:end,diagram});
    for (const group of groups) {
      if (group.diagram) continue;
      const range=D.createRange();range.setStart(group.from.node,group.from.offset);range.setEnd(group.to.node,group.to.offset);
      ranges[0].push(range);
    }
    for (let i=start.part;i<=end.part;i++) {
      const part=idx.parts[i];
      if (!part.diagram) continue;
      const fromOffset=i===start.part?start.offset:part.offset;
      const toOffset=i===end.part?end.offset:part.offset+part.length;
      if (toOffset<=fromOffset||!/\S/.test(part.node.data.slice(fromOffset,toOffset))) continue;
      const range=D.createRange();range.setStart(part.node,fromOffset);range.setEnd(part.node,toOffset);
      ranges[1].push(range);
    }
    clearPaint();
    if(ranges[0].length)CSS.highlights.set('mstts',new R.Highlight(...ranges[0]));
    if(ranges[1].length){
      // Native SVG Custom Highlights can paint over/clip glyphs even without a
      // decoration. Draw outside SVG so viewBox scaling cannot thicken the line.
      diagramRanges=ranges[1];diagramPaint=D.createElement('div');diagramPaint.setAttribute('data-librememo-ui','');diagramPaint.setAttribute('data-librememo-tts-paint','');diagramPaint.setAttribute('aria-hidden','true');
      diagramPaint.style.cssText='all:initial!important;position:fixed!important;inset:0!important;pointer-events:none!important;z-index:2147483646!important;';D.documentElement.append(diagramPaint);drawDiagramPaint();
      if(R.ResizeObserver){diagramResize=new R.ResizeObserver(refreshDiagramPaint);const targets=new Set(diagramRanges.flatMap(range=>[range.startContainer.parentElement,range.endContainer.parentElement]));for(const target of targets)diagramResize.observe(target);}
    }
  }
  listen(D,'scroll',refreshDiagramPaint,true);
  if(R.addEventListener)listen(R,'resize',refreshDiagramPaint);

  // ── Player DOM ──
  var bar = null, panel = null, btnPlay = null, cnt = null, btnRate = null, savedPosition = null;
  function makeBtn(label, title, onClick) {
    var b = U.createElement('button');
    b.type = 'button'; b.className = 'mstts-btn'; b.textContent = label;
    if (title) { b.title = title; b.setAttribute('aria-label', title); }
    b.addEventListener('click', function (e) { e.stopPropagation(); onClick(); });
    return b;
  }
  function buildBar() {
    bar = U.createElement('div');
    bar.className = 'mstts-player';bar.setAttribute('data-memo-readaloud','');bar.setAttribute('role','toolbar');bar.setAttribute('aria-label',t('낭독'));
    bar.style.left = '12px'; bar.style.bottom = '12px';
    if(savedPosition){bar.style.left=savedPosition.x+'px';bar.style.top=savedPosition.y+'px';bar.style.bottom='auto';}
    var grip = U.createElement('span'); grip.className = 'mstts-grip'; grip.textContent = '⠿'; grip.setAttribute('aria-hidden', 'true');
    bar.appendChild(grip);
    btnPlay = makeBtn('▶', lb('play', 'Read aloud'), pauseResume); bar.appendChild(btnPlay);
    bar.appendChild(makeBtn('⏮', lb('prev', 'Previous sentence'), function () { jumpBy(-1); }));
    bar.appendChild(makeBtn('⏭', lb('next', 'Next sentence'), function () { jumpBy(1); }));
    btnRate = makeBtn(rate + '×', lb('speed', 'Reading speed'), cycleRate);
    btnRate.classList.add('mstts-speed'); btnRate.style.fontWeight = '700';
    bar.appendChild(btnRate);
    var gear=makeBtn('⚙', lb('settings', 'Read-aloud settings'), togglePanel);gear.setAttribute('data-tts-gear','');bar.appendChild(gear);
    bar.appendChild(makeBtn('⏹', lb('stop', 'Stop'), stop));
    cnt = U.createElement('span'); cnt.className = 'mstts-count'; bar.appendChild(cnt);
    var closer=makeBtn('✕', lb('close', 'Close the player'), close);closer.classList.add('mstts-close');bar.appendChild(closer);
    // Drag by the bar itself (buttons stop propagation), mirroring the in-app player.
    var drag = null;
    bar.addEventListener('pointerdown', function (e) {
      // A pointerdown that lands on a CONTROL must not start a drag: setPointerCapture on the bar
      // retargets the following click to the bar, so every button would go dead (same guard the
      // in-app player has — 'button, [data-tts-panel]').
      if (e.target && e.target.closest && e.target.closest('button, select, option, .mstts-panel')) return;
      var r = bar.getBoundingClientRect();
      drag = { dx: e.clientX - r.left, dy: e.clientY - r.top };
      bar.style.left = r.left + 'px'; bar.style.top = r.top + 'px'; bar.style.bottom = 'auto';
      try { bar.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    });
    bar.addEventListener('pointermove', function (e) {
      if (!drag) return;
      var x = Math.max(4, Math.min(W.innerWidth - bar.offsetWidth - 4, e.clientX - drag.dx));
      var y = Math.max(4, Math.min(W.innerHeight - bar.offsetHeight - 4, e.clientY - drag.dy));
      bar.style.left = x + 'px'; bar.style.top = y + 'px';savedPosition={x,y};
      if (panel) placePanel();
    });
    bar.addEventListener('pointerup', function () { drag = null; });
    mount.appendChild(bar);
    render();
  }
  function placePanel() {
    if (!panel || !bar) return;
    for(const trigger of panel.querySelectorAll('.mstts-select-trigger[aria-expanded=true]'))trigger.click();
    const r=bar.getBoundingClientRect(),above=Math.max(0,r.top-16),below=Math.max(0,W.innerHeight-r.bottom-16);
    const useBelow=above<panel.scrollHeight+2&&below>above;
    panel.style.maxHeight=(useBelow?below:above)+'px';
    panel.style.left=Math.max(8,Math.min(r.left,W.innerWidth-panel.offsetWidth-8))+'px';
    panel.style.top=(useBelow?r.bottom+8:Math.max(8,r.top-panel.offsetHeight-8))+'px';
  }
  // DOM adapter for MemoSuite Select.tsx (size="sm"). Same trigger, chevron and option layout.
  function mountSelect(select, label) {
    const wrap=U.createElement('div');wrap.className='mstts-select';
    const button=U.createElement('button');button.type='button';button.className='mstts-select-trigger';
    button.setAttribute('aria-label',label);button.setAttribute('aria-haspopup','listbox');button.setAttribute('aria-expanded','false');
    const caption=U.createElement('span');caption.className='mstts-select-label';
    const chevron=U.createElementNS('http://www.w3.org/2000/svg','svg');chevron.setAttribute('width','16');chevron.setAttribute('height','16');chevron.setAttribute('viewBox','0 0 24 24');chevron.setAttribute('fill','none');chevron.setAttribute('stroke','currentColor');chevron.setAttribute('stroke-width','2');
    const path=U.createElementNS('http://www.w3.org/2000/svg','path');path.setAttribute('d','m6 9 6 6 6-6');chevron.append(path);button.append(caption,chevron);wrap.append(button);
    let menu=null;
    function shut() {menu?.remove();menu=null;button.setAttribute('aria-expanded','false');}
    function show() {
      if(menu){shut();return;}
      for(const other of panel?.querySelectorAll('.mstts-select-trigger[aria-expanded=true]')||[])if(other!==button)other.click();
      menu=U.createElement('div');menu.className='mstts-select-menu';menu.setAttribute('role','listbox');menu.setAttribute('aria-label',label);
      for(const option of select.options){
        const item=U.createElement('button');item.type='button';item.className='mstts-select-item';item.setAttribute('role','option');item.setAttribute('aria-selected',String(option.selected));item.textContent=option.textContent;
        if(option.selected){const check=U.createElement('span');check.textContent='✓';item.append(check);}
        item.onclick=()=>{select.value=option.value;caption.textContent=option.textContent;shut();select.dispatchEvent(new W.Event('change'));if(button.isConnected)button.focus();};menu.append(item);
      }
      wrap.append(menu);button.setAttribute('aria-expanded','true');
      const r=button.getBoundingClientRect(),width=Math.min(W.innerWidth-16,Math.max(180,r.width));
      menu.style.left=Math.max(8,Math.min(r.left,W.innerWidth-width-8))+'px';menu.style.width=width+'px';
      const below=Math.max(0,W.innerHeight-r.bottom-12),above=Math.max(0,r.top-12),useBelow=below>=Math.min(menu.scrollHeight,240)||below>above;
      menu.style.maxHeight=Math.min(320,useBelow?below:above)+'px';
      if(useBelow){menu.style.top=r.bottom+4+'px';}else menu.style.bottom=W.innerHeight-r.top+4+'px';
      (menu.querySelector('[aria-selected=true]')||menu.firstChild)?.focus();
    }
    caption.textContent=select.selectedOptions[0]?.textContent||select.options[0]?.textContent||'';
    button.onclick=show;
    wrap.onkeydown=e=>{if(e.key==='Escape'&&menu){e.preventDefault();e.stopPropagation();shut();button.focus();}else if(['ArrowDown','ArrowUp','Home','End'].includes(e.key)){e.preventDefault();if(!menu){show();return;}const items=[...menu.children];let at=items.indexOf(U.activeElement);at=e.key==='Home'?0:e.key==='End'?items.length-1:(at+(e.key==='ArrowDown'?1:-1)+items.length)%items.length;items[at]?.focus();}};
    return wrap;
  }

  function fillPanel() {
    if (!panel) return;
    panel.textContent = '';
    var list = voicesForLang(voices, lang);
    var rowL = U.createElement('div'); rowL.className = 'mstts-row';
    var lblL = U.createElement('span'); lblL.textContent = lb('lang', 'Language'); rowL.appendChild(lblL);
    var selL = U.createElement('select');
    var autoLanguage=U.createElement('option');autoLanguage.value='auto';autoLanguage.textContent=t('UI 언어 ({name})',{name:LANG_LABEL[BOOK_LANG]||BOOK_LANG});autoLanguage.selected=languageChoice==='auto';selL.append(autoLanguage);
    Object.keys(UTTER_TAG).forEach(function (k) {
      if (!voicesForLang(voices, k).length && k !== lang) return;      // only languages this browser can speak
      var o = U.createElement('option'); o.value = k; o.textContent = LANG_LABEL[k] || k;
      if (k === languageChoice) o.selected = true;
      selL.appendChild(o);
    });
    selL.addEventListener('change', function () {
      languageChoice=selL.value;lang=languageChoice==='auto'?(UTTER_TAG[BOOK_LANG]?BOOK_LANG:'en'):languageChoice;lsSet(LANG_KEY,languageChoice);
      voiceURI = ls(voiceKey(lang)) || 'auto';
      fillPanel();
    });
    rowL.appendChild(mountSelect(selL,lb('lang','Language'))); panel.appendChild(rowL);
    var rowV = U.createElement('div'); rowV.className = 'mstts-row';
    var lblV = U.createElement('span'); lblV.textContent = lb('voice', 'Voice'); rowV.appendChild(lblV);
    var selV = U.createElement('select');
    var oAuto = U.createElement('option'); oAuto.value = 'auto'; oAuto.textContent = lb('voice_auto', 'Automatic');
    if (voiceURI === 'auto') oAuto.selected = true;
    selV.appendChild(oAuto);
    list.forEach(function (v) {
      var o = U.createElement('option'); o.value = v.voiceURI; o.textContent = v.name;
      if (v.voiceURI === voiceURI) o.selected = true;
      selV.appendChild(o);
    });
    selV.addEventListener('change', function () { voiceURI = selV.value; lsSet(voiceKey(lang), voiceURI); });
    rowV.appendChild(mountSelect(selV,lb('voice','Voice'))); panel.appendChild(rowV);
    if (!list.length) {
      var h0 = U.createElement('div'); h0.className = 'mstts-hint';
      h0.textContent = lb('voice_none', 'No installed voice for this language — the browser default will read.');
      panel.appendChild(h0);
    }
    var h = U.createElement('div'); h.className = 'mstts-hint';
    h.textContent = lb('hint', 'Reads everything with one voice in the chosen language.');
    panel.appendChild(h);
    if (T.hint2) {
      var h2 = U.createElement('div'); h2.className = 'mstts-hint'; h2.textContent = T.hint2;
      panel.appendChild(h2);
    }
    placePanel();
  }
  function togglePanel() {
    if (panel) { panel.remove(); panel = null; return; }
    panel = U.createElement('div');
    panel.className = 'mstts-panel';panel.setAttribute('data-tts-panel','');panel.setAttribute('data-memo-readaloud','');
    panel.addEventListener('pointerdown', function (e) { e.stopPropagation(); });
    // A sibling avoids inheriting the draggable bar's touch-action:none.
    // Settings can scroll normally with a finger in a short viewport.
    mount.appendChild(panel);
    fillPanel();
  }
  function closePanel() { if (panel) { panel.remove(); panel = null; } }
  function render() {
    if (!bar) return;
    bar.dataset.ttsScope = selectionScope ? 'selection' : 'document';
    bar.setAttribute('aria-label',selectionScope ? t('선택한 텍스트 낭독') : t('낭독'));
    btnPlay.textContent = state === 'playing' ? '⏸' : '▶';
    btnPlay.title = state === 'playing' ? lb('pause', 'Pause') : lb('play', 'Read aloud');btnPlay.setAttribute('aria-label',btnPlay.title);
    btnPlay.setAttribute('aria-pressed',String(state === 'playing'));
    btnRate.textContent = rate + '×';
    cnt.textContent = state !== 'ready' && run && run.sents.length ? (Math.min(run.i + 1, run.sents.length) + '/' + run.sents.length) : '';
  }

  // ── Transport ──
  function clearStartTimer() {if(startTimer !== null){W.clearTimeout(startTimer);startTimer = null;}}
  function cancelSpeech() {
    // Invalidate BEFORE cancel(): some engines report cancellation synchronously.
    var spoken = lastUtterance;
    activeUtterance = lastUtterance = null;clearStartTimer();
    // Not a bare cancel(): a network voice drops a stop that arrives before its audio starts.
    stopUtterance(W, spoken);
  }
  function resumeEngine() {
    // Neither cancel() nor speak() clears the native engine's paused state.
    // Keep speak() in the user's gesture, but release a stranded native pause first.
    if (W.speechSynthesis.paused) W.speechSynthesis.resume();
  }
  function pauseReading() {
    if (run) run.stopped = true;
    state = 'paused';resetPause();render();cancelSpeech();
    // A transient/detached selection must never leave a canceled run showing Pause.
    try { pausedAt = readingPosition(); } catch (e) { /* use the current view on Play */ }
    pausedSelection = selectedPosition();
  }
  function failSpeech(message) {
    if (run && idx && run.sents.length) pauseReading();
    else {cancelSpeech();state = 'ready';clearPaint();render();}
    reader.callbacks?.onNotice?.(message || t('음성을 재생하지 못했습니다. ▶를 눌러 같은 문장에서 다시 시도하세요.'));
  }
  function cycleRate() {
    closePanel();
    rate = RATES[(RATES.indexOf(rate) + 1) % RATES.length];
    lsSet(RATE_KEY, String(rate));
    render();
    // Applies from the NEXT sentence — each sentence is its own utterance (same as in-app).
  }
  function isLineVisibleAtTop(rect, top) {
    return rect.bottom > top + 1 && (rect.top + rect.bottom) * 0.5 >= top - 1;
  }
  function sentenceRects(sent, index) {
    var s = posAt(index.parts, sent.start, false), e = posAt(index.parts, sent.end, true);
    if (!s || !e) return [];
    var out = [];
    for (var k = s.part; k <= e.part; k++) {
      var part = index.parts[k];
      var from = k === s.part ? s.offset : part.offset;
      var to = k === e.part ? e.offset : part.offset + part.length;
      if (to <= from || !/\S/.test(part.node.data.slice(from, to))) continue;
      var r = D.createRange();
      r.setStart(part.node, from);
      r.setEnd(part.node, to);
      var rl = r.getClientRects && r.getClientRects();
      if (rl && rl.length) {
        for (var j = 0; j < rl.length; j++) if (rl[j].height > 0) out.push(visibleRect(rl[j]));
      } else if (r.getBoundingClientRect) {
        var br = r.getBoundingClientRect();
        if (br && br.height > 0) out.push(visibleRect(br));
      }
    }
    return out;
  }
  function firstVisibleSentence(sents, index) {
    var bounds = visibleViewBounds(ROOT), top = bounds.top, boxes = new WeakMap();
    var boxOf = function (el) {
      if (!el) return null;
      var b = boxes.get(el);
      if (b === undefined) {
        var raw = el.getBoundingClientRect && el.getBoundingClientRect();
        b = raw && raw.height > 0 ? visibleRect(raw) : null;
        boxes.set(el, b);
      }
      return b;
    };
    for (var i = 0; i < sents.length; i++) {
      var s = posAt(index.parts, sents[i].start, false), e = posAt(index.parts, sents[i].end, true);
      var sEl = s && s.node.parentElement, eEl = e && e.node.parentElement;
      var sBox = boxOf(sEl), eBox = sEl === eEl ? sBox : boxOf(eEl);
      if (sBox && (!eBox || sEl === eEl)) {
        if (sBox.bottom <= top + 1) continue;
        if (sBox.top >= top - 1) return i;
      } else if (sBox && eBox && sBox.bottom <= top + 1 && eBox.bottom <= top + 1) {
        continue;
      }
      var rects = sentenceRects(sents[i], index);
      if (rects.length) {
        for (var j = 0; j < rects.length; j++) if (isLineVisibleAtTop(rects[j], top)) return i;
        continue;
      }
      if (sBox && isLineVisibleAtTop(sBox, top)) return i;
      if (eBox && isLineVisibleAtTop(eBox, top)) return i;
    }
    return 0;
  }
  function innerScrollTop(root) {
    var sum = 0;
    for (var n = root; n && n !== D.body && n !== D.documentElement; n = parentOf(n)) sum += Number(n.scrollTop) || 0;
    return sum;
  }
  function readingPosition() {
    var root = readAloudRoot(D);
    return {root:root,section:currentSection(D),top:Number(reader.scrollTop)||0,innerTop:innerScrollTop(root),left:Number(reader.scrollLeft)||0};
  }
  function samePosition(a, b) {
    return !!a && !!b && a.root === b.root && a.section === b.section && Math.abs(a.top-b.top)<2 && Math.abs(a.innerTop-b.innerTop)<2 && Math.abs(a.left-b.left)<2;
  }
  function selectedPosition() {
    try {
      var sel = D.getSelection();
      if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
      var r = sel.getRangeAt(0), root = readAloudRoot(D);
      if (!root.contains(r.startContainer)) return null;
      return {node:r.startContainer,offset:r.startOffset,endNode:r.endContainer,endOffset:r.endOffset};
    } catch (e) { return null; }
  }
  function sameSelection(a, b) {
    return a === b || !!a && !!b && a.node === b.node && a.offset === b.offset && a.endNode === b.endNode && a.endOffset === b.endOffset;
  }
  function resetPause() { pausedAt = pausedTarget = pausedSelection = null; }
  // ── When the page changes under a running read ──
  // The index points at text nodes, and the run's sentences at offsets into the index text. A
  // highlight or a search mark splits and merges those nodes, a reader folds or opens a section,
  // a book swaps a chapter in: the voice read on from the old list while the highlight failed to
  // paint and the view stopped following (user, 2026-12-11: 「읽는 부분이 화면과 맞지 않는 현상」).
  // Does the sentence still stand where the index says, as text that is read?
  function indexHolds(index, sent) {
    var at = posAt(index.parts, sent.start, false);
    if (!at) return false;
    for (var k = at.part; k < index.parts.length && index.parts[k].start < sent.end; k++) {
      var part = index.parts[k], node = part.node;
      if (!ROOT.contains(node) || node.data.substr(part.offset, part.length) !== index.text.substr(part.start, part.length)) return false;
      if (skipped(node.parentElement, !!selectionScope)) return false;
    }
    return true;
  }
  // Where a sentence of the old index stands in a new one, told from its first text node: its new
  // number (same node, same place, same words), -1 when the node still stands in the page but is
  // no longer read (folded away, hidden), undefined when only its words can find it.
  function sentencePlace(old, sent, next, nextSents, where) {
    var at = posAt(old.parts, sent.start, false);
    if (!at) return undefined;
    var j = where.get(at.node);
    if (j === undefined) return ROOT.contains(at.node) && skipped(at.node.parentElement, !!selectionScope) ? -1 : undefined;
    var part = next.parts[j];
    if (at.offset < part.offset || at.offset >= part.offset + part.length) return undefined;
    var flat = part.start + at.offset - part.offset, lo = 0, hi = nextSents.length;
    while (lo < hi) { var mid = (lo + hi) >>> 1; if (nextSents[mid].end <= flat) lo = mid + 1; else hi = mid; }
    return lo < nextSents.length && nextSents[lo].start === flat && nextSents[lo].text === sent.text ? lo : undefined;
  }
  // Where sentence i of an old index's list stands in a new index and its list: {at, exact}, as
  // reanchorSentence gives it. null when the new index no longer holds that reading.
  function placeIn(old, oldSents, i, next, sents) {
    if (!old || !next || i < 0 || i >= oldSents.length) return null;
    var found = null, lo, hi, mid;
    if (next.raw === old.raw) {
      // The same words in the same order: only the text nodes were cut up differently (a
      // highlight, a search mark). The sentence keeps its place among those words, whatever
      // separators the new node boundaries added to the index text.
      var sent = oldSents[i], from = old.parts[posAt(old.parts, sent.start, false).part], rawAt = from.raw + (sent.start - from.start);
      for (lo = 0, hi = next.parts.length; lo < hi;) { mid = (lo + hi) >>> 1; if (next.parts[mid].raw <= rawAt) lo = mid + 1; else hi = mid; }
      var part = next.parts[Math.max(0, lo - 1)], flat = part.start + (rawAt - part.raw);
      for (lo = 0, hi = sents.length; lo < hi;) { mid = (lo + hi) >>> 1; if (sents[mid].end <= flat) lo = mid + 1; else hi = mid; }
      found = {at: lo, exact: true};
    } else {
      var where = null;
      found = reanchorSentence(oldSents, i, sents, function (k) {
        if (!where) { where = new Map(); for (var j = next.parts.length - 1; j >= 0; j--) where.set(next.parts[j].node, j); }
        return sentencePlace(old, oldSents[k], next, sents, where);
      });
    }
    return found && found.at < sents.length ? found : null;
  }
  // Re-read the page and find sentence i of the run in it. null when the page no longer holds
  // this reading.
  function rereadIndex(ctx, i) {
    var next = readingIndex();
    if (!next) return null;
    var sents = splitSentences(next.text, !!selectionScope), found = placeIn(idx, ctx.sents, i, next, sents);
    if (!found) return null;
    idx = next; ctx.sents = sents; staleIndex = false;
    return found;
  }
  function scopeIsCurrent() {
    if (!selectionScope) return true;
    try {
      var scope=selectionScope;
      return !reader.disposed && !reader.host.hidden && scope.proseRoot===readAloudRoot(D) && scope.section===currentSection(D) &&
        scope.root.contains(scope.first) && scope.root.contains(scope.last) && scope.range.toString()===scope.raw;
    } catch (e) {return false;}
  }
  function invalidateSelection() {
    stop();run=idx=null;
    reader.callbacks?.onNotice?.(t('선택한 글이 바뀌었거나 다른 장으로 이동했습니다. 글을 다시 선택해 읽어주세요.'));
  }
  function readingIndex() {
    ROOT=selectionScope?.root||readAloudRoot(D);
    if (!scopeIsCurrent()) {invalidateSelection();return null;}
    return buildIndex(ROOT,selectionScope?.range);
  }
  function openSelection(anchor) {
    if (!anchor?.quote?.trim() || reader.disposed || reader.host.hidden) return false;
    try {
      var proseRoot=readAloudRoot(D),section=currentSection(D),index=reader.searchCache?.().get()||textIndex(D),resolved=resolveTextAnchor(index,anchor);
      var range=resolved && rangeFromOffsets(D,resolved.start,resolved.end,index);
      var root=range && proseRoot.contains(range.startContainer) && proseRoot.contains(range.endContainer) ? proseRoot : D.body;
      if ((anchor.section||'')!==section || !range || !root.contains(range.startContainer) || !root.contains(range.endContainer)) throw new Error('Missing selection');
      if (!splitSentences(buildIndex(root,range).text,true).length) {
        reader.callbacks?.onNotice?.(t('선택한 부분에 읽을 수 있는 본문이 없습니다.'));return false;
      }
      stop();run=idx=null;
      ROOT=root;selectionScope={root,proseRoot,section,range,first:range.startContainer,last:range.endContainer,raw:range.toString()};
      if (!bar) buildBar();
      state='ready';render();pauseResume();return true;
    } catch (e) {
      reader.callbacks?.onNotice?.(t('선택한 글의 위치를 찾지 못했습니다. 글을 다시 선택해 주세요.'));return false;
    }
  }
  // keep: {parts, part} of a long speech paused in the middle — ▶ says that part again.
  function beginReading(index, sents, at, fromView, keep) {
    if (run) run.stopped = true;
    cancelSpeech();idx = index;staleIndex = false;resetPause();
    if (!sents.length) {run = null;clearPaint();state = 'ready';render();return;}
    run = {sents:sents,i:at,stopped:false};
    if (keep) { run.parts = keep.parts; run.partsLang = keep.lang; }
    state = 'playing';render();speakFrom(at, !!fromView, false, keep ? keep.part : null);
  }
  function startReading() {
    var index = readingIndex();if(!index)return;
    var sents = splitSentences(index.text,!!selectionScope);
    beginReading(index, sents, selectionScope ? 0 : firstVisibleSentence(sents, index), !selectionScope);
  }
  function resumeReading() {
    var position = readingPosition();
    ROOT = position.root;
    // Rebuild on an explicit Play so a new/lazy chapter never uses old text or DOM ranges.
    var index = readingIndex();if(!index)return;
    var sents = splitSentences(index.text,!!selectionScope);
    var held = run && idx && (selectionScope || samePosition(pausedAt, position)), unchanged = held && idx.text === index.text;
    // The view was not moved, but the page changed during the pause (a highlight, a section
    // folded or opened): ▶ still reads the sentence that was paused, where it stands now.
    var kept = held && !unchanged && !reader.pdf ? placeIn(idx, run.sents, Math.min(run.i, run.sents.length-1), index, sents) : null;
    var at = unchanged ? Math.min(run.i, sents.length-1) : kept ? kept.at : selectionScope ? 0 : firstVisibleSentence(sents, index);
    // Paused inside a speech said in several parts: the same sentence goes on from that part.
    var keep = run && run.parts && !run.gone && (unchanged || (kept && kept.exact)) ? {parts:run.parts,part:run.part,lang:run.partsLang,at:at} : null;
    if (pausedTarget && samePosition(pausedTarget.position, position)) {
      var target = pausedTarget.point, textTarget = target.node.nodeType === 3;
      var child = !textTarget && target.node.childNodes[target.offset];
      var part = index.parts.find(function (p) {return textTarget ? p.node === target.node : child && (child === p.node || child.contains(p.node));});
      if (part) {
        var flat = part.start + (textTarget ? Math.max(0,Math.min(target.offset-part.offset,part.length)) : 0);
        var selected = sents.findIndex(function (sent) {return flat < sent.end;});
        if (selected >= 0) at = selected;
      }
    }
    beginReading(index, sents, at, !selectionScope, keep && keep.at === at ? keep : null);
  }
  function bottomLineMetrics(sent, rects, bounds) {
    var paged = !!(reader.pager && reader.pager.active);
    var zoom = Math.max(0.2, Number(reader.zoom) || 1), rectH = 0;
    for (var k = 0; k < rects.length; k++) {
      if (rects[k].height > rectH) rectH = rects[k].height;
    }
    rectH = Math.min(rectH || 20 * zoom, 72 * zoom);
    var cssLineH = 0;
    try {
      var endPos = posAt(idx.parts, sent.end, true);
      var el = endPos && endPos.node && endPos.node.parentElement;
      if (el && typeof R?.getComputedStyle === 'function') {
        var block = el.closest && el.closest('p, li, dd, dt, blockquote, td, th, h1, h2, h3, h4, h5, h6');
        for (var m = 0; m < 2; m++) {
          var target = m === 0 ? el : block;
          if (!target) continue;
          var lh = parseFloat(R.getComputedStyle(target).lineHeight);
          if (Number.isFinite(lh) && lh > 0) cssLineH = Math.max(cssLineH, Math.min(lh * zoom, 80 * zoom));
        }
      }
    } catch (e) { /* ignore */ }
    var lineStride = Math.max(30, cssLineH, Math.round(rectH * 1.2));
    var reserve = lineStride - 2;
    if (paged) {
      // A page ends on a line boundary at or just above its limit. The last row of a page stays
      // free as well: the page moves on once the second-to-last row has been read. A page that
      // already stops a row or more short of the limit (the last page of a chapter) needs no
      // more room — the empty space under its last row is that margin.
      var pageEnd = Number(reader.pager.end), pageHeight = Number((reader.pager.win || R || {}).innerHeight);
      if (pageEnd > 0 && pageHeight > 0 && (pageHeight - PAGE_BOTTOM - pageEnd) * zoom >= lineStride) return {reserve:0,halfLead:0};
    } else {
      try {
        var br = bar && bar.getBoundingClientRect && bar.getBoundingClientRect();
        if (br && br.height > 0 && br.top >= bounds.bottom - Math.max(48, lineStride * 1.4) && br.top < bounds.bottom) {
          reserve = Math.max(reserve, Math.round(bounds.bottom - br.top));
        }
      } catch (e2) { /* ignore */ }
    }
    reserve = Math.max(0, Math.min(Math.floor(bounds.height * 0.35), reserve));
    return {reserve:reserve, halfLead:cssLineH > rectH ? (cssLineH - rectH) * 0.5 : 0};
  }
  // A sentence in a box that scrolls by itself is brought into sight there first.
  function revealInBox(sent) {
    var s = posAt(idx.parts, sent.start, false);
    if (!s || !reader.innerBox?.(s.node)) return;
    var range = D.createRange();
    range.setStart(s.node, s.offset); range.setEnd(s.node, Math.min(s.offset + 1, s.node.data.length));
    reader.revealNestedScroll(range);
  }
  function followSentence(sent, fromView) {
    if (!(reader.pager && reader.pager.active)) revealInBox(sent);
    var rects = sentenceRects(sent, idx);
    if (!rects.length) return;
    var bounds = visibleViewBounds(ROOT), viewH = bounds.height;
    var topPad = Math.min(28, Math.max(8, Math.round(viewH * 0.05)));
    var first = rects[0], last = rects[rects.length - 1];
    var bm = bottomLineMetrics(sent, rects, bounds), reserve = bm.reserve;
    var bottomLimit = Math.max(bounds.top + topPad + (first.height || 0) + bm.halfLead + 2, bounds.bottom - reserve);
    var firstVisibleTop = isLineVisibleAtTop(first, bounds.top);
    var anyVisibleTop = firstVisibleTop || isLineVisibleAtTop(last, bounds.top);
    var outAbove = fromView ? !anyVisibleTop : !firstVisibleTop;
    var fitsViewport = last.bottom + bm.halfLead - first.top <= Math.max(24, bottomLimit - bounds.top - topPad);
    var checkBottom = (fitsViewport ? last.bottom : first.bottom) + bm.halfLead;
    var outBelow = checkBottom > (reserve > 0 ? bottomLimit : bounds.bottom + 2);
    if (!outAbove && !outBelow) return;
    var targetY = bounds.top + topPad;
    if (reader.pager && reader.pager.active) {
      var zoom = Math.max(0.2, Number(reader.zoom) || 1);
      if (outBelow && !outAbove && first.top >= bounds.bottom - 4 && first.top < bounds.bottom + viewH * 0.75) {
        if (reader.pager.next()) {
          var after = sentenceRects(sent, idx), afterBounds = visibleViewBounds(ROOT);
          if (!after.length || (isLineVisibleAtTop(after[0], afterBounds.top) && after[0].bottom <= afterBounds.bottom + 2)) return;
          first = after[0]; bounds = afterBounds;
        }
      }
      reader.pager.go(reader.pager.top + (first.top - (bounds.top + 8)) / zoom);
      return;
    }
    reader.scrollTop = (Number(reader.scrollTop) || 0) + (first.top - targetY);
  }
  // What a sentence comes to in WORDS, which can differ from what is shown: formulas become words,
  // unicode math is verbalized, and a segment that is pure symbol soup is announced as "formula".
  // A formula is spoken ONCE, where it begins. A sentence boundary inside its source (the space
  // after a factorial's "!", or the cut of an over-long sentence) used to make the next sentence
  // read the whole formula again, with nothing lit on the page.
  function spokenOf(sent) {
    var speakText = sent.text;
    try {
      var mrs = (idx && idx.mathRanges ? idx.mathRanges : []).filter(function (r2) { return r2.start < sent.end && r2.end > sent.start; })
        .sort(function (a, b) { return b.start - a.start; });
      for (var k = 0; k < mrs.length; k++) {
        var s0 = Math.max(mrs[k].start, sent.start) - sent.start;
        var e0 = Math.min(mrs[k].end, sent.end) - sent.start;
        speakText = speakText.slice(0, s0) + ' ' + (mrs[k].start < sent.start ? '' : texSpeak(mrs[k].tex, lang)) + ' ' + speakText.slice(e0);
      }
      speakText = verbalize(speakText, lang).replace(/\s+/g, ' ').trim();
      if (isNoise(speakText)) speakText = lang.indexOf('ko') === 0 ? '수식.' : 'Formula.';
    } catch (err2) { /* fall back to the raw sentence */ }
    return speakText;
  }
  // The words can be far more than the sentence: one long formula is a few hundred characters of
  // source and thousands of spoken ones. One utterance takes SAY_CHARS (Chrome's network voices
  // never start on about 2,000 characters), and what was past 1,000 used to be dropped. Longer
  // speech is said in several utterances, cut where a reader would pause.
  function partsOf(speakText) {
    if (speakText.length <= SAY_CHARS) return [speakText];
    var said = cutLongSentence(speakText, 0, speakText.length), parts = [];
    for (var q = 0; q < said.length; q++) parts.push(speakText.slice(said[q].start, said[q].end));
    return parts;
  }
  // back: ⏮ brought the read here. A sentence with nothing to say is then stepped over backwards.
  // part: go on with this part of the run's long speech (ctx.parts) instead of starting sentence i.
  function speakFrom(i, fromView, back, part) {
    var ctx = run;
    if (!ctx || ctx.stopped) return;
    if (!scopeIsCurrent()) {invalidateSelection();return;}
    if (i >= ctx.sents.length) {
      if(reader.pdf&&!selectionScope){reader.pdf.nextSpeechPage(()=>run===ctx&&!ctx.stopped).then(moved=>{if(run!==ctx||ctx.stopped)return;if(moved)startReading();else stop();}).catch(()=>failSpeech());return;}
      stop(); return;
    }
    ctx.i = i; ctx.gone = false;
    if (part == null) { ctx.parts = null; ctx.part = 0; }   // a sentence begins: the parts of the one before are done with
    render();
    var sent = ctx.sents[i];
    // Paint the sentence + keep the user's scroll position down through the second-to-last visible
    // line, scrolling once reaching the bottommost line so the last row stays free for the TTS bar.
    try {
      if (!idx) idx = readingIndex();
      if (!idx) return;
      // A PDF page turns its own text layer; everything else is checked before it is read.
      if (!reader.pdf && (staleIndex || !indexHolds(idx, sent))) {
        var again = rereadIndex(ctx, i);
        if (!again) { stop(); return; }
        if (!again.exact) part = null;   // the sentence is gone: what is read instead has its own words
        i = again.at; ctx.i = i; sent = ctx.sents[i]; render();
      }
      // The sentence carries its own offsets into idx.text. Searching by TEXT (indexOf) matched the
      // FIRST occurrence, so a repeated sentence sent the highlight back up the page and the next
      // one brought it down again.
      var s = posAt(idx.parts, sent.start, false), e = posAt(idx.parts, sent.end, true);
      if (s && e) {
        if (CSS && CSS.highlights && R.Highlight) paintSentence(s, e);
        followSentence(sent, !!fromView);
      }
    } catch (err) { /* painting is best-effort */ }
    var speakText, parted = part != null && !!ctx.parts && part >= 0 && part < ctx.parts.length;
    if (parted && ctx.partsLang !== lang) {
      // The reading language was changed since the parts were cut. Their words belong to the other
      // language (the new voice cannot say them), and the same number is another place in the new
      // words. The speech is made again in the new language and said from its first part: nothing
      // of it is stepped over, as a sentence paused and played again is read from its first word.
      var redo = spokenOf(sent);
      if (redo) { ctx.parts = partsOf(redo); ctx.partsLang = lang; part = 0; }
    }
    if (parted) { ctx.part = part; speakText = ctx.parts[part]; }   // the next part of the same speech
    else {
      ctx.parts = null; ctx.part = 0;
      speakText = spokenOf(sent);
      // 읽을 것이 남지 않은 문장(이모지만 있던 줄, 수식 원문 안에서 시작하는 조각 등)은 건너뛴다 —
      // 빈 발화는 onend가 오지 않아 재생이 멈춰 서는 엔진이 있다. ⏮로 왔으면 뒤쪽으로 건너뛴다:
      // 앞쪽으로 건너뛰면 떠나온 문장으로 되돌아가서 ⏮가 듣지 않는다.
      if (!speakText) { if (!ctx.stopped) { if (back && i > 0) speakFrom(i - 1, false, true); else speakFrom(i + 1); } return; }
      // Too many words for one utterance: they are said in several, one part after another. The
      // parts belong to the run, not to the list: the sentence stays one entry (one highlight, one
      // number in the counter), and a list made again under it (a section opened, a highlight painted) leaves
      // the parts still to be said where they are. ⏭ ⏮ and a pause work part by part; ⏮ into such
      // a sentence begins with its last part.
      if (speakText.length > SAY_CHARS) {
        ctx.parts = partsOf(speakText); ctx.partsLang = lang;
        ctx.part = back ? ctx.parts.length - 1 : 0;
        speakText = ctx.parts[ctx.part];
      }
    }
    var u;
    try {
      u = new SpeechSynthesisUtterance(speakText);
      u.lang = UTTER_TAG[lang] || 'en-US';
      var v = resolveVoice();
      if (v) u.voice = v;
      u.rate = rate;activeUtterance = u;
      var current = function () {return state === 'playing' && run === ctx && !ctx.stopped && activeUtterance === u;};
      u.onstart = function () {startedUtterances.add(u);if(current())clearStartTimer();};
      u.onresume = function () {if(current())clearStartTimer();};
      u.onend = function () {
        if (!current()) return;
        // ctx.i, not this call's i: a re-read of the page can renumber the sentences meanwhile.
        // gone: the sentence just heard left the list, and ctx.i already names the next one.
        clearStartTimer();activeUtterance = null;
        if (ctx.parts && !ctx.gone && ctx.part + 1 < ctx.parts.length) speakFrom(ctx.i, false, false, ctx.part + 1);
        else speakFrom(ctx.gone ? ctx.i : ctx.i + 1);
      };
      u.onerror = function () {if(current())failSpeech();};
      u.onpause = function () {
        if (!current()) return;
        try {resumeEngine();} catch (e) {failSpeech();}
      };
      // A silent/failed native start must not leave a permanently misleading Pause.
      // Never retry automatically: the next explicit Play retries this sentence.
      startTimer = W.setTimeout(function () {
        if(current())failSpeech(t('음성 시작 응답이 없습니다. 브라우저·기기의 음성 설정을 확인한 뒤 ▶를 눌러 다시 시도하세요.'));
      },8000);
      resumeEngine();lastUtterance = u;speakUtterance(W.speechSynthesis, u);
    } catch (err3) {if(!u || activeUtterance === u)failSpeech();}
  }
  // part: stay in the sentence and say this part of its long speech.
  function jump(to, back, part) {
    closePanel();
    if (!run) return;
    if (!scopeIsCurrent()) {invalidateSelection();return;}
    resetPause();
    var target = Math.min(Math.max(0, to), run.sents.length - 1), parts = part != null ? run.parts : null, partsLang = run.partsLang;
    run.stopped = true;                 // silence the old run FIRST so its onend can't advance
    cancelSpeech();
    run = { sents: run.sents, i: target, stopped: false };
    if (parts) { run.parts = parts; run.partsLang = partsLang; }
    state = 'playing'; render();
    speakFrom(target, false, !!back, parts ? part : null);
  }
  function jumpBy(delta) {
    if (run) {
      // Inside a speech said in several parts, ⏭ ⏮ go to its next and previous part.
      var p = run.parts && !run.gone ? run.part + delta : -1;
      if (p >= 0 && p < (run.parts ? run.parts.length : 0)) { jump(run.i, false, p); return; }
      jump(run.i + delta - (run.gone && delta > 0 ? 1 : 0), delta < 0); return;
    }
    var index = readingIndex();if(!index)return;
    var sents = splitSentences(index.text,!!selectionScope);
    if (!sents.length) return;
    idx = index;
    var at = selectionScope ? 0 : firstVisibleSentence(sents, index);
    run = { sents: sents, i: at, stopped: true };
    jump(at + delta, delta < 0);
  }
  var pdfPlayGeneration=0;
  function pauseResume() {
    closePanel();
    if(reader.pdf&&!selectionScope&&state==='paused'&&samePosition(pausedAt,readingPosition())){resumeReading();return;}
    if(reader.pdf&&!selectionScope&&state!=='playing'){
      const generation=++pdfPlayGeneration,expected=state;
      reader.pdf.prepareSpeech().then(hasText=>{if(generation!==pdfPlayGeneration||state!==expected||reader.disposed)return;if(!hasText){reader.callbacks?.onNotice?.(t('이 쪽에는 읽을 수 있는 텍스트가 없습니다.'));return;}if(state==='ready')startReading();else if(state==='paused')resumeReading();}).catch(()=>failSpeech());return;
    }
    try {
      if (state === 'ready') startReading();
      // Pause cancels and remembers the view; Play uses a new reading position when it changed.
      // Without navigation the same sentence is repeated. Native pause()/resume() is
      // unreliable on phones. Button intent belongs to our state; native paused is checked
      // only to release a stranded engine before a new utterance.
      else if (state === 'playing') pauseReading();
      else if (state === 'paused') resumeReading();
    } catch (e) {failSpeech();}
  }
  function stop() {                     // ⏹ stops the voice, keeps the bar (back to 'ready')
    pdfPlayGeneration++;
    closePanel();
    resetPause();
    if (run) run.stopped = true;
    cancelSpeech(); clearPaint();
    state = 'ready'; render();
  }
  function close() {                    // ✕ puts the player away
    closePanel();
    resetPause();
    if (run) run.stopped = true;
    cancelSpeech(); clearPaint();
    run = idx = selectionScope = null; state = 'idle';
    if (bar) { bar.remove(); bar = null; }
    render();
  }

  listen(D,'selectionchange',function () {
    if (state !== 'paused' || selectionScope) return;
    var target = selectedPosition();
    if (sameSelection(target, pausedSelection)) return;
    pausedSelection = target;
    if (target) {pausedTarget = {point:target,position:readingPosition(),selection:true};clearPaint();}
    else if (pausedTarget && pausedTarget.selection) pausedTarget = null;
  });

  // Playing clicks jump immediately; paused clicks only choose the next Play's sentence.
  listen(D,'click', function (e) {
    if (state !== 'playing' && state !== 'paused') return;
    var t = e.target;
    var root = state === 'paused' ? readAloudRoot(D) : ROOT;
    if (!t || !root.contains(t)) return;
    if (t.closest('a, button, input, textarea, select, summary, .mstts-player, .mstts-panel')) return;
    if (skipped(t)) return;
    var sel = D.getSelection();
    if (sel && !sel.isCollapsed) return;
    var pt = caretAt(e.clientX, e.clientY);
    if (!pt || pt.node.nodeType !== 3) return;
    if (selectionScope && (!scopeIsCurrent() || !idx?.parts.some(part=>part.node===pt.node && pt.offset>=part.offset && pt.offset<=part.offset+part.length))) return;
    if (state === 'paused') {pausedTarget = {point:pt,position:readingPosition(),selection:false};clearPaint();return;}
    if (!run || !idx) return;
    var part = null;
    for (var i = 0; i < idx.parts.length; i++) if (idx.parts[i].node === pt.node) { part = idx.parts[i]; break; }
    if (!part && !reader.pdf) {
      // The clicked text node is not in the index: a highlight or a search mark split the text since.
      var again = rereadIndex(run, Math.min(run.i, run.sents.length - 1));
      if (!again) return;
      run.i = again.exact ? again.at : again.at - 1;render();
      for (i = 0; i < idx.parts.length; i++) if (idx.parts[i].node === pt.node) { part = idx.parts[i]; break; }
    }
    if (!part) return;
    var flat = part.start + pt.offset - part.offset;
    for (var k = 0; k < run.sents.length; k++) if (flat <= run.sents[k].end) { jump(k); return; }
  }, true);

  // Folding or opening a <details> changes what is on screen without touching a text node. The
  // list is read again at once, around the sentence the voice is on (or is paused on), so that
  // what comes after it — the next sentence, ⏭, ⏮, ▶ — is numbered as the page now stands.
  // Looking again only when the next sentence came up stepped over a section the reader opened
  // under the very title being read.
  listen(D,'toggle',function () {
    if (!run || !idx || reader.pdf) return;
    staleIndex = true;
    if (state !== 'playing' && state !== 'paused') return;   // a stopped read builds its list on ▶
    try {
      var again = run.i < run.sents.length ? rereadIndex(run, run.i) : null;
      // Nothing left to go on with: the next sentence looks again and ends the read.
      if (!again) { if (state === 'playing' && run.i < run.sents.length && !indexHolds(idx, run.sents[run.i])) clearPaint(); return; }
      // Folded away itself: run.i now names the first sentence not read yet, and the highlight
      // must not stay behind on text nobody sees.
      run.i = again.at; run.gone = !again.exact;
      if (run.gone) clearPaint();
      render();
    } catch (e) { /* the next sentence looks again */ }
  }, true);

  // Lifecycle is owned by LibreMemo; no listener or voice survives a tab switch/dispose.
  listen(W,'pagehide',close);
  const dismissSettings = e => {if(panel && !e.target.closest?.('[data-tts-panel],[data-tts-gear],[role=listbox]'))closePanel();};
  listen(U,'pointerdown',dismissSettings,true);listen(D,'pointerdown',dismissSettings,true);
  listen(W,'resize',()=>{refreshDiagramPaint();if(!bar)return;const r=bar.getBoundingClientRect();bar.style.left=Math.max(4,Math.min(r.left,W.innerWidth-r.width-4))+'px';bar.style.top=Math.max(4,Math.min(r.top,W.innerHeight-r.height-4))+'px';bar.style.bottom='auto';if(panel)placePanel();});
  return {
    toggle() { if(state !== 'idle') {close();return;} buildBar();state='ready';render(); },
    openSelection,
    isPlaying:()=>state==='playing',
    isPaused:()=>state==='paused',
    refreshPaint:refreshDiagramPaint,
    close,
    escape() {if(state==='idle')return false;if(panel)closePanel();else close();return true;},
    dispose() {close();events.abort();if(highlightSheet)D.adoptedStyleSheets=D.adoptedStyleSheets.filter(s=>s!==highlightSheet);},
  };
}
