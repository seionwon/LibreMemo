import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizePreferences, loadPreferences, storePreferences, migrateLegacyDefaultAnnotationColors, serializeSettings, parseSettings, readSettingsFile, PREFERENCES_KEY, DEFAULT_COLOR_MIGRATION_KEY, PRESET_COLORS, PRESET_PALETTES, normalizeHexColor, hexToRgb, rgbToHex, hexToHsv, hsvToHex } from '../public/src/preferences.js';
import {namedHighlightColors} from '../public/src/highlight-color-names.js';
const storage=()=>{const values=new Map();return {getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,value),values};};
test('pen and highlighter colors stay independent through storage and portable settings, rejecting malformed highlight colors',()=>{
  const local=storage(),preferences=storePreferences({annotation:{color:'#334155',highlightColor:'#F39DA2'}},local);
  assert.equal(preferences.annotation.highlightColor,'#f39da2');assert.equal(preferences.annotation.color,'#334155');
  assert.deepEqual(loadPreferences(local),preferences);assert.deepEqual(parseSettings(serializeSettings(preferences)).preferences,preferences);
  assert.equal(normalizePreferences().annotation.color,'#dc2626');
  assert.equal(normalizePreferences().annotation.highlightColor,'#ffbf00');
  for(const highlightColor of [null,42,{},[],true,'red','#abc','#12345678','url(x)'])assert.throws(()=>normalizePreferences({annotation:{highlightColor}}),/주석 색상/);
});
test('all portable preferences round trip through a local settings file',async()=>{const preferences=normalizePreferences({theme:'dark',librarySort:'title',librarySortDirection:'desc',libraryView:'list',annotation:{color:'#123456',width:9,opacity:.7,penTTL:10},toolbarPosition:{x:.2,y:.8}});const json=serializeSettings(preferences,'My HTML');const result=await readSettingsFile(new File([json],'settings.json'));assert.deepEqual(result,{preferences,folderName:'My HTML'});assert.equal(JSON.parse(json).storage,'local');});
test('preferences stay in local storage and migrate the existing theme',()=>{const local=storage();local.setItem('librememo-theme','dark');assert.equal(loadPreferences(local).theme,'dark');const expected=storePreferences({theme:'system',librarySort:'created'},local);assert.deepEqual(loadPreferences(local),expected);assert.ok(local.values.has(PREFERENCES_KEY));});
test('a backup contains no document data, file handles or arbitrary properties',()=>{const text=serializeSettings({theme:'light',documents:['PRIVATE-DOCUMENT'],fileHandle:{name:'PRIVATE-PATH'},annotation:{color:'#123456',secret:'PRIVATE-TOKEN'}},'folder');assert.ok(!text.includes('PRIVATE'));assert.deepEqual(Object.keys(JSON.parse(text).preferences),['readingLayout','aiSearch','viewerPresets','viewerDefaults','theme','designTheme','uiFontSizes','librarySort','librarySortDirection','libraryView','annotation','toolbarPosition','sidebarWidth']);});
test('sidebar width migrates old settings, round-trips with portable preferences and rejects invalid values',()=>{
  const local=storage();assert.equal(loadPreferences(local).sidebarWidth,300);assert.equal(normalizePreferences({}).sidebarWidth,300);
  const preferences=storePreferences({sidebarWidth:420.4},local);assert.equal(loadPreferences(local).sidebarWidth,420);assert.equal(parseSettings(serializeSettings(preferences)).preferences.sidebarWidth,420);
  for(const sidebarWidth of [8,179,640]){storePreferences({sidebarWidth},local);assert.equal(loadPreferences(local).sidebarWidth,sidebarWidth);assert.equal(parseSettings(serializeSettings(loadPreferences(local))).preferences.sidebarWidth,sidebarWidth);}
  for(const sidebarWidth of [NaN,Infinity,0,7,641,'420',{},-1])assert.throws(()=>normalizePreferences({sidebarWidth}),/사이드바 폭/);
});
test('library view defaults to cards, persists lists and rejects unknown modes',()=>{const local=storage();assert.equal(loadPreferences(local).libraryView,'card');storePreferences({libraryView:'list'},local);assert.equal(loadPreferences(local).libraryView,'list');assert.throws(()=>normalizePreferences({libraryView:'tiles'}));});
test('damaged, future, oversized and remote-storage settings are rejected before applying',()=>{const base=JSON.parse(serializeSettings({}));for(const input of [{...base,storage:'cloud'},{...base,version:2},{...base,preferences:{theme:'invalid'}},{...base,preferences:{annotation:{width:100}}},{...base,preferences:{toolbarPosition:{x:NaN,y:2}}}])assert.throws(()=>parseSettings(JSON.stringify(input)));assert.throws(()=>parseSettings('bad json'));assert.throws(()=>parseSettings(' '.repeat(131073)));});
test('reloading a connected handle reads the latest bytes rather than a cached file',async()=>{let json=serializeSettings({theme:'light'});const handle={kind:'file',getFile:async()=>new File([json],'settings.json')};assert.equal((await readSettingsFile(handle)).preferences.theme,'light');json=serializeSettings({theme:'dark'});assert.equal((await readSettingsFile(handle)).preferences.theme,'dark');});
test('20 preset colors, 20 preset palettes, user custom colors/palettes, and color picker HSV/RGB/HEX conversions work and round-trip',()=>{
  assert.equal(PRESET_COLORS.length,20);
  assert.equal(PRESET_PALETTES.length,20);
  assert.equal(PRESET_PALETTES[0].id,'preset-7');
  assert.equal(PRESET_PALETTES[0].name,'교재,논문 마킹');
  assert.deepEqual([...PRESET_PALETTES[0].colors],['#dc2626','#ffbf00','#86efac','#7dd3fc','#c4b5fd','#fda4af','#2563eb','#1e293b']);
  assert.equal(normalizePreferences().annotation.color,PRESET_PALETTES[0].colors[0]);
  assert.equal(normalizePreferences().annotation.highlightColor,PRESET_PALETTES[0].colors[1]);
  assert.equal(normalizePreferences().annotation.paletteId,PRESET_PALETTES[0].id);
  assert.equal(loadPreferences(storage()).annotation.paletteId,PRESET_PALETTES[0].id);
  for(const c of PRESET_COLORS)assert.match(c,/^#[\da-f]{6}$/);
  for(const p of PRESET_PALETTES){assert.ok(p.id&&p.name&&p.colors.length>=8);for(const c of p.colors)assert.match(c,/^#[\da-f]{6}$/);}
  assert.equal(normalizeHexColor(' #F0A '), '#ff00aa');
  assert.deepEqual(hexToRgb('#3b82f6'), {r:59,g:130,b:246});
  assert.equal(rgbToHex({r:59,g:130,b:246}), '#3b82f6');
  const hsv = hexToHsv('#ff0000');
  assert.deepEqual(hsv, {h:0,s:100,v:100});
  assert.equal(hsvToHex({h:120,s:100,v:100}), '#00ff00');
  const prefs = normalizePreferences({annotation:{color:'#3B82F6',paletteId:'custom-1',customColors:['#AABBCC','#aabbcc','#112233'],customPalettes:[{id:'custom-1',name:'내 팔레트',colors:['#AABBCC','#3B82F6']}]}});
  assert.deepEqual(prefs.annotation.customColors,['#aabbcc','#112233']);
  assert.deepEqual(prefs.annotation.customPalettes,[{id:'custom-1',name:'내 팔레트',colors:['#aabbcc','#3b82f6']}]);
  assert.equal(prefs.annotation.paletteId,'custom-1');
});

test('sort directions preserve legacy ordering and round-trip through preferences and backups',()=>{
  for(const librarySort of ['modified','created','title']){
    assert.equal(normalizePreferences({librarySort}).librarySortDirection,librarySort==='title'?'asc':'desc');
    for(const librarySortDirection of ['asc','desc']){
      const local=storage(),expected=storePreferences({librarySort,librarySortDirection},local);
      assert.deepEqual(loadPreferences(local),expected);
      assert.deepEqual(parseSettings(serializeSettings(expected)).preferences,expected);
    }
  }
  const legacy={format:'LibreMemo.settings',version:1,storage:'local',preferences:{librarySort:'title'}};
  assert.equal(parseSettings(JSON.stringify(legacy)).preferences.librarySortDirection,'asc');
  for(const librarySortDirection of ['sideways','ASC',12,false])assert.throws(()=>normalizePreferences({librarySortDirection}));
});

test('highlight names follow each preset, travel in settings and apply to stored colours', () => {
  const local = storage();
  const custom = {id:'custom-study', name:'시험 준비', colors:['#ffbf00','#7dd3fc']};
  const first = storePreferences({annotation:{
    paletteId:'preset-7', customPalettes:[custom],
    highlightColorNames:{
      'preset-7':{'#7DD3FC':'근거', '#FFBF00':' 핵심 '},
      'custom-study':{'#ffbf00':'질문', '#7dd3fc':'  '},
    },
  }},local).annotation;
  const original = {type:'highlight', color:'#ffbf00'};
  assert.deepEqual(namedHighlightColors(first), [
    {color:original.color,name:'핵심'}, {color:'#7dd3fc',name:'근거'},
  ]);
  const copy = parseSettings(serializeSettings(loadPreferences(local))).preferences.annotation;
  assert.deepEqual(copy, first);
  assert.deepEqual(namedHighlightColors({...copy,paletteId:custom.id}), [{color:original.color,name:'질문'}]);
  const removed = normalizePreferences({annotation:{...copy, paletteId:custom.id, customPalettes:[]}}).annotation;
  assert.equal(removed.paletteId,'preset-7');
  assert.equal(Object.hasOwn(removed.highlightColorNames,custom.id),false);
  assert.deepEqual(namedHighlightColors(normalizePreferences().annotation),[]);
});

test('highlight names validate portable input, preserve literal text and omit blank colours', () => {
  const input = settings => normalizePreferences({annotation:{paletteId:'preset-7',highlightColorNames:settings}}).annotation;
  for(const invalid of [[],null,{'preset-7':[]},{'preset-7':{'background:red':'근거'}},{'preset-7':{'#ffbf00':42}},{'preset-7':{'#ffbf00':'가'.repeat(33)}},{'preset-7':{'#ffbf00':'첫\n줄'}}]) {
    assert.throws(()=>input(invalid),/색 이름/);
  }
  assert.deepEqual(input({'preset-7':{'#ffbf00':'  '}}).highlightColorNames,{});
  const literal='<질문> & "근거"';
  assert.deepEqual(namedHighlightColors(input({'preset-7':{'#ffbf00':literal}})),[{color:'#ffbf00',name:literal}]);
});

test('UI type sizes retain independent overrides through local storage, backup and device sync', async()=>{
  const {effectiveUIFonts,uiFontStyle}=await import('../public/src/ui-fonts.js');
  const {syncSettingsDifferences,sameSyncSettings}=await import('../public/src/sync-adapter.js');
  const settings={all:111,sidebar:135,outline:100,search:157,'library-title':72};
  const local=storage(), saved=storePreferences({uiFontSizes:settings},local);
  assert.deepEqual(loadPreferences(local).uiFontSizes,settings);
  assert.deepEqual(parseSettings(serializeSettings(saved)).preferences.uiFontSizes,settings);
  const values=effectiveUIFonts(saved.uiFontSizes);
  assert.equal(values.outline,100);assert.equal(values.annotations,135);assert.equal(values.search,157);
  assert.equal(values.reader,111);assert.equal(values['library-title'],72);
  const pack=uiFontSizes=>({entries:{[PREFERENCES_KEY]:JSON.stringify({uiFontSizes})}});
  assert.ok(sameSyncSettings(pack({}),pack({all:100})));
  assert.ok(!sameSyncSettings(pack(settings),pack({all:111,sidebar:135})));
  assert.ok(syncSettingsDifferences(pack(settings),pack({})).some(row=>row.label.includes('목차')&&row.local==='100%'));
  assert.equal(uiFontStyle({}), '');assert.doesNotMatch(uiFontStyle(settings),/:root\{font-size/);
  for(const value of [0,59,201,100.5,'120',null,{}])assert.throws(()=>normalizePreferences({uiFontSizes:{sidebar:value}}),/UI 글자 크기/);
  assert.deepEqual(normalizePreferences({}).uiFontSizes,{});
});

test('Reader defaults assign deep forsythia yellow (2nd preset color) to highlighters and red (1st preset color) to all other tools', async()=>{
  const {DEFAULT_PREFERENCES}=await import('../public/src/preferences.js');
  const {Reader}=await import('../public/src/reader.js');
  const r=Object.assign(Object.create(Reader.prototype),{
    color:DEFAULT_PREFERENCES.annotation.color,
    highlightColor:DEFAULT_PREFERENCES.annotation.highlightColor,
    width:DEFAULT_PREFERENCES.annotation.width,
    opacity:DEFAULT_PREFERENCES.annotation.opacity,
    rectFill:false,pdf:null,readingFontScale:()=>1,
  });
  assert.equal(r.color,'#dc2626');
  assert.equal(r.highlightColor,'#ffbf00');
  assert.equal(Reader.prototype.annotation.call(r,'highlight',{}).color,'#ffbf00');
  assert.equal(Reader.prototype.annotation.call(r,'area',{}).color,'#ffbf00');
  for(const type of ['pen','underline','area-underline','strike','rect','circle','ellipse','arrow','note','text']){
    assert.equal(Reader.prototype.annotation.call(r,type,{}).color,'#dc2626',type);
  }
});

test('legacy stored default colors migrate once to red pen and deep forsythia highlighter without overriding custom choices',()=>{
  const legacy=storage();
  legacy.setItem(PREFERENCES_KEY,JSON.stringify(normalizePreferences({annotation:{paletteId:'preset-7',color:'#edcf67',highlightColor:'#fde047'}})));
  const first=migrateLegacyDefaultAnnotationColors(loadPreferences(legacy),legacy);
  assert.equal(first.migrated,true);
  assert.equal(first.preferences.annotation.color,'#dc2626');
  assert.equal(first.preferences.annotation.highlightColor,'#ffbf00');
  assert.equal(legacy.getItem(DEFAULT_COLOR_MIGRATION_KEY),'1');
  assert.equal(loadPreferences(legacy).annotation.color,'#dc2626');
  assert.equal(loadPreferences(legacy).annotation.highlightColor,'#ffbf00');
  // Deliberate user choice after migration is never overwritten.
  storePreferences({annotation:{paletteId:'preset-7',color:'#edcf67',highlightColor:'#fde047'}},legacy);
  const second=migrateLegacyDefaultAnnotationColors(loadPreferences(legacy),legacy);
  assert.equal(second.migrated,false);
  assert.equal(second.preferences.annotation.color,'#edcf67');
  assert.equal(second.preferences.annotation.highlightColor,'#fde047');
  // Custom colors and other presets remain untouched.
  const custom=storage();
  custom.setItem(PREFERENCES_KEY,JSON.stringify(normalizePreferences({annotation:{paletteId:'preset-7',color:'#2563eb',highlightColor:'#86efac'}})));
  const keptCustom=migrateLegacyDefaultAnnotationColors(loadPreferences(custom),custom);
  assert.equal(keptCustom.migrated,false);
  assert.equal(keptCustom.preferences.annotation.color,'#2563eb');
  assert.equal(keptCustom.preferences.annotation.highlightColor,'#86efac');
  const otherPreset=storage();
  otherPreset.setItem(PREFERENCES_KEY,JSON.stringify(normalizePreferences({annotation:{paletteId:'preset-2',color:'#edcf67',highlightColor:'#fde047'}})));
  const keptPreset=migrateLegacyDefaultAnnotationColors(loadPreferences(otherPreset),otherPreset);
  assert.equal(keptPreset.migrated,false);
  assert.equal(keptPreset.preferences.annotation.color,'#edcf67');
  assert.equal(keptPreset.preferences.annotation.highlightColor,'#fde047');
});
