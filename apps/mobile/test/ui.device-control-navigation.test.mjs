/** Execute the real permission screen and row components with deterministic React hooks. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { codexColors, metrics } from '../src/ui/codex/palette.ts';

const sourceRoot = new URL('../src/', import.meta.url);
const screenUrl = new URL('screens/DeviceControlScreen.tsx', sourceRoot).href;
const componentsUrl = new URL('screens/device-control-components.tsx', sourceRoot).href;
const primitivesUrl = new URL('ui/codex/Primitives.tsx', sourceRoot).href;
const topBarUrl = new URL('ui/codex/TopBar.tsx', sourceRoot).href;
const realComponents = new Set([screenUrl, componentsUrl, primitivesUrl, topBarUrl]);
const stub = 'device-control-test:';
globalThis.__deviceControlPalette = { colors: codexColors('dark'), metrics };
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (realComponents.has(context.parentURL)) {
      if (specifier === 'react' || specifier === 'react/jsx-runtime' || specifier === 'react-native') return { url: stub + specifier, shortCircuit: true };
      if (specifier.endsWith('ThemeProvider.tsx')) return { url: stub + 'theme', shortCircuit: true };
      if (specifier.endsWith('AppStoreProvider.tsx')) return { url: stub + 'store', shortCircuit: true };
      if (specifier.endsWith('/logic.ts')) return { url: stub + 'logic', shortCircuit: true };
      if (specifier.endsWith('tokens.ts') || specifier === './tokens.ts') return { url: stub + 'tokens', shortCircuit: true };
      if (specifier.endsWith('/icons.tsx')) return { url: stub + 'icons', shortCircuit: true };
      if (specifier.endsWith('/Motion.tsx') || specifier === './Motion.tsx') return { url: stub + 'motion', shortCircuit: true };
      if (specifier.endsWith('Controls.tsx')) return { url: stub + 'controls', shortCircuit: true };
      if (specifier.endsWith('ToastHost.tsx')) return { url: stub + 'toast', shortCircuit: true };
      if (specifier.endsWith('useScreenInsets.ts')) return { url: stub + 'insets', shortCircuit: true };
      if (specifier.endsWith('useLayoutFrame.ts')) return { url: stub + 'layout', shortCircuit: true };
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (realComponents.has(url)) return { format: 'module', shortCircuit: true, source: ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, verbatimModuleSyntax: true } }).outputText };
    if (url.startsWith(stub)) {
      const kind = url.slice(stub.length);
      const sources = {
        react: `export const useState = value => globalThis.__dc.useState(value); export const useRef = value => globalThis.__dc.useRef(value); export const useEffect = (fn,deps) => globalThis.__dc.useEffect(fn,deps); export const useCallback = (fn,deps) => globalThis.__dc.useCallback(fn,deps); export const Children = { toArray: value => Array.isArray(value) ? value.flat() : value == null || value === false ? [] : [value] };`,
        'react/jsx-runtime': `export const Fragment=Symbol.for('dc.fragment');export const jsx=(type,props,key)=>({type,props:props??{},key});export const jsxs=jsx;`,
        'react-native': `export const Alert={alert:(title,message,buttons)=>globalThis.__dc.alert={title,message,buttons}};export const View='View',Text='Text',Pressable='Pressable',ScrollView='ScrollView',TextInput='TextInput',FlatList='FlatList';export const StyleSheet={hairlineWidth:0.5,create:s=>s,flatten:s=>Array.isArray(s)?Object.assign({},...s.filter(Boolean)):s};export const StatusBar={currentHeight:24};export const AppState={addEventListener:(_,fn)=>globalThis.__dc.listen('app',fn)};export const BackHandler={addEventListener:(_,fn)=>globalThis.__dc.listen('back',fn)};`,
        store: `export const useAppStore=selector=>selector(globalThis.__dc.store);`,
        logic: `export const describeError=value=>value?.message??String(value);`,
        tokens: `export const metrics=globalThis.__deviceControlPalette.metrics;export const useCodexColors=()=>globalThis.__deviceControlPalette.colors;export const useCodexFonts=()=>globalThis.__deviceControlPalette.metrics.font;export const useCodexFontScale=()=>1;`,
        icons: `export const ShieldIcon='ShieldIcon',ChevronLeftIcon='ChevronLeftIcon',ChevronRightIcon='ChevronRightIcon',CloseIcon='CloseIcon';`,
        theme: `export const useTheme=()=>({reduceMotion:false});`,
        motion: `export const ScalePressable='Pressable';`,
        controls: `export const CodexSwitch=({accessibilityLabel,...props})=>({type:'Switch',props:{...props,accessibilityLabel}});`,
        toast: `export const ToastHost=()=>null;`,
        insets: `export const useScreenInsets=()=>({top:24,bottom:12,left:0,right:0}); export const screenEdges=insets=>({paddingTop:insets.top,paddingLeft:insets.left,paddingRight:insets.right});`,
        layout: `export const useLayoutFrame=()=>({landscape:false,wide:false,twoColumns:false,railWidth:200,messageMaxWidth:640,detailWidth:300,sessionListWidth:260}); export const useKeyboardOpen=()=>false;`,
      };
      return { format: 'module', shortCircuit: true, source: sources[kind] };
    }
    return next(url, context);
  },
});
const { DeviceControlScreen } = await import(screenUrl);
hooks.deregister();
const tick = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => { let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no});return {promise,resolve,reject}; };
const clone = value => structuredClone(value);
const app = (id, name) => ({ resourceId:id,kind:'app',displayName:name,identitySummary:'dev.'+id,userId:'serial:0',systemActions:['observe','act'] });
const file = {resourceId:'file:one',kind:'file',displayName:'账单.csv',identitySummary:'文档',systemActions:['read','modify','delete']};
function initialSnapshot() {
  return {revision:1,settings:{schemaVersion:2,paused:false,confirmFinalSubmission:false,revision:1},capabilities:[
    {id:'screen',label:'屏幕查看与界面操作',status:'unconfigured',systemPermission:{status:'granted',canAskAgain:true},canRequestSystemPermission:true},
    {id:'files',label:'文件目录',status:'unconfigured',systemPermission:{status:'not_required',canAskAgain:false}},
    {id:'media',label:'相册',status:'system_permission_required',systemPermission:{status:'denied',canAskAgain:true},canRequestSystemPermission:true},
    {id:'calendar',label:'日历',status:'unconfigured',systemPermission:{status:'granted',canAskAgain:true},canRequestSystemPermission:true},
  ],sources:[{sourceId:'local',kind:'local',displayName:'本机助手',enabled:true,online:true,dataDestination:'本机所选模型'},{sourceId:'host:B',kind:'host',displayName:'电脑 B',enabled:true,online:false,dataDestination:'电脑 B 及模型'}],resources:[app('app:one','地图'),app('app:two','QQ'),file,{resourceId:'media',kind:'media',displayName:'相册元数据',systemActions:['read']},{resourceId:'calendar',kind:'calendar',displayName:'日历',systemActions:['read']}],grants:[],tasks:[],requests:[],audit:[],migrationPending:false,submissionAdapters:[]};
}
function request(patch={}) { return {requestId:'request:one',sourceId:'local',taskId:'task:one',taskSummary:'汇总资料',targetSummary:'账单.csv',actions:['read'],state:'pending',deadlineAt:new Date(Date.now()+60_000).toISOString(),selectionRevision:1,needsSelection:true,selectionKind:'file',dataDestination:'本机模型',...patch}; }

function fixture(patch={}) {
  const snapshot=Object.assign(initialSnapshot(),patch),calls=[],listeners=new Map(),events={app:new Set(),back:new Set()},fibers=new Map(),effects=[];
  let current,cursor=0,dirty=true,tree,closed=false; const toasts=[];
  const api={
    snapshot:async()=>clone(snapshot),subscribe:fn=>{listeners.set(fn,fn);return()=>listeners.delete(fn)},
    listApps:async()=>{calls.push(['listApps']);return clone(snapshot.resources.filter(row=>row.kind==='app'))},
    updateSettings:async patch=>{calls.push(['settings',patch]);Object.assign(snapshot.settings,patch)},
    stopTask:async id=>{calls.push(['stop',id]);snapshot.tasks=snapshot.tasks.filter(row=>row.taskId!==id)},
    setSourceEnabled:async(id,value)=>{calls.push(['source',id,value]);snapshot.sources.find(row=>row.sourceId===id).enabled=value},
    ensureSystemPermission:async id=>{calls.push(['permission',id]);return false},
    openSystemPermissionSettings:async id=>{calls.push(['openSettings',id])},
    saveGrant:async input=>{calls.push(['save',clone(input)]);snapshot.grants=snapshot.grants.filter(row=>!(row.sourceId===input.sourceId&&row.resourceId===input.resourceId&&row.lifetime==='persistent'));snapshot.grants.push({...input,grantId:'saved',lifetime:'persistent'})},
    revokeGrant:async id=>{calls.push(['revoke',id]);const grant=snapshot.grants.find(row=>row.grantId===id);
      if(grant)snapshot.grants=snapshot.grants.filter(row=>row.sourceId!==grant.sourceId||row.resourceId!==grant.resourceId)},
    pickResource:async input=>{calls.push(['pick',input]);return null},
    selectRequestResource:async(id,selected)=>{calls.push(['selectRequest',id,selected]);return null},
    decideRequest:async input=>{calls.push(['decide',input]);snapshot.requests.find(row=>row.requestId===input.requestId).state=input.decision;return {state:input.decision}},
  };
  function slot() {return [current,cursor++];}
  function same(a,b) {return a&&b&&a.length===b.length&&a.every((item,index)=>Object.is(item,b[index]));}
  const runtime={store:{deps:{deviceControl:api},back:()=>calls.push(['back']),showToast:(...value)=>toasts.push(value)},
    useState(initial){const[fiber,index]=slot();if(!(index in fiber.slots))fiber.slots[index]=typeof initial==='function'?initial():initial;return[fiber.slots[index],value=>{const next=typeof value==='function'?value(fiber.slots[index]):value;if(!Object.is(next,fiber.slots[index])){fiber.slots[index]=next;dirty=true}}]},
    useRef(value){const[fiber,index]=slot();return fiber.slots[index]??(fiber.slots[index]={current:value})},
    useCallback(fn,deps){const[fiber,index]=slot();const previous=fiber.slots[index];if(!previous||!same(previous.deps,deps))fiber.slots[index]={fn,deps};return fiber.slots[index].fn},
    useEffect(fn,deps){const[fiber,index]=slot();const previous=fiber.slots[index];if(!previous||!same(previous.deps,deps)){const effect={deps,cleanup:previous?.cleanup};fiber.slots[index]=effect;effects.push(()=>{effect.cleanup?.();effect.cleanup=fn()})}},
    listen(kind,fn){events[kind].add(fn);return{remove:()=>events[kind].delete(fn)}},
  };
  function render(node,path='root',seen=new Set()) {
    if(node==null||typeof node==='boolean'||typeof node==='string'||typeof node==='number')return node;
    if(Array.isArray(node))return node.map((child,index)=>render(child,path+':'+index,seen));
    if(typeof node.type==='symbol')return render(node.props.children,path+':fragment',seen);
    if(typeof node.type==='function') {
      const id=path+':'+node.type.name+':'+(node.key??'');seen.add(id);const fiber=fibers.get(id)??{slots:[]};fibers.set(id,fiber);
      const before=current,index=cursor;current=fiber;cursor=0;const output=node.type(node.props);current=before;cursor=index;return render(output,id,seen);
    }
    let children=node.props.children;
    if(node.type==='FlatList') {
      const {data=[],renderItem,ListHeaderComponent,ListEmptyComponent}=node.props;
      children=[ListHeaderComponent,data.length?data.slice(0,node.props.initialNumToRender??12).map((item,index)=>renderItem({item,index})):ListEmptyComponent];
      if(node.props.ref)node.props.ref.current={scrollToOffset:offset=>calls.push(['scrollToOffset',offset])};
    }
    return{...node,props:{...node.props,children:render(children,path+':'+node.type+':'+(node.key??'')+':children',seen)}};
  }
  function paint(){globalThis.__dc=runtime;const seen=new Set();tree=render({type:DeviceControlScreen,props:{}},'root',seen);for(const[id,fiber]of fibers)if(!seen.has(id)){for(const hook of fiber.slots)hook?.cleanup?.();fibers.delete(id)}dirty=false;for(const effect of effects.splice(0))effect();}
  async function flush(){for(let index=0;index<10;index++){if(dirty||!tree)paint();await tick();}if(dirty)paint();return tree;}
  function nodes(node){if(arguments.length===0)node=tree;if(!node||typeof node!=='object')return[];if(Array.isArray(node))return node.flatMap(item=>nodes(item));return[node,...nodes(node.props?.children??null)];}
  function find(label,type){const value=nodes().find(node=>(!type||node.type===type)&&node.props?.accessibilityLabel===label);assert.ok(value,`missing ${type??'node'} ${label}; tree text: ${visible()}`);return value;}
  function visible(node){if(arguments.length===0)node=tree;if(node==null||typeof node==='boolean')return'';if(typeof node!=='object')return String(node);if(Array.isArray(node))return node.map(item=>visible(item)).join('');return visible(node.props?.children??null);}
  async function press(label){const node=find(label,'Pressable');assert.notEqual(node.props.disabled,true,'disabled '+label);node.props.onPress();await flush();}
  async function toggle(label,value){const node=find(label,'Pressable');assert.equal(node.props.accessibilityRole,'switch');assert.notEqual(node.props.disabled,true);if(node.props.accessibilityState.checked!==value)node.props.onPress();await flush();}
  async function search(value){const node=nodes().find(node=>node.type==='TextInput');assert.ok(node);node.props.onChangeText(value);await flush();}
  async function back(){assert.equal([...events.back][0]?.(),true);await flush();}
  async function emit(){for(const fn of listeners.values())fn();await flush();}
  function dispose(){closed=true;for(const fiber of fibers.values())for(const hook of fiber.slots)hook?.cleanup?.();fibers.clear();if(globalThis.__dc===runtime)delete globalThis.__dc;}
  return{api,snapshot,calls,toasts,flush,press,toggle,search,back,emit,find,nodes,visible,events,dispose,get alert(){return runtime.alert}};
}
async function inApps(f,source='本机助手'){await f.press('控制来源');await f.press(source);await f.press('应用权限');}

test('overview stays compact; real FlatList lazily loads, searches and opens a detail with pinned save',async()=>{
 const f=fixture();try{await f.flush();assert.equal(f.calls.length,0);assert.doesNotMatch(f.visible(),/账单.csv|配置已登记/);
 await inApps(f);assert.equal(f.calls.filter(row=>row[0]==='listApps').length,1);
 const list=f.nodes().find(row=>row.type==='FlatList');assert.ok(list);assert.equal(list.props.initialNumToRender,12);assert.equal(list.props.windowSize,7);
 await f.search(' QQ ');assert.deepEqual(f.nodes().find(row=>row.type==='FlatList').props.data.map(row=>row.displayName),['QQ']);
 f.nodes().find(row=>row.type==='FlatList').props.onScroll({nativeEvent:{contentOffset:{y:240}}});await f.flush();
 await f.press('QQ');assert.match(f.visible(),/此来源的长期权限/);assert.equal(f.find('查看界面','Switch').props.value,true);assert.equal(f.find('操作界面','Switch').props.value,false);
 assert.equal(f.calls.filter(row=>row[0]==='save').length,0);const save=f.find('保存授权','Pressable');assert.ok(save);assert.ok(!f.nodes(f.nodes().find(row=>row.type==='ScrollView')).includes(save),'save stays outside scroll content');
 assert.ok(f.calls.some(row=>row[0]==='scrollToOffset'&&row[1].offset===0),'query changes reset the visible list');
 await f.toggle('操作界面',true);await f.press('保存授权');
 assert.deepEqual(f.calls.find(row=>row[0]==='save')[1],{sourceId:'local',resourceId:'app:two',actions:['observe','act']});
 assert.equal(f.nodes().find(row=>row.type==='TextInput').props.value,' QQ ');
 assert.equal(f.nodes().find(row=>row.type==='FlatList').props.contentOffset.y,240);assert.match(f.visible(),/查看界面、操作界面/);
 await f.back();await f.back();await f.back();assert.equal(f.calls.filter(row=>row[0]==='back').length,0);await f.back();assert.equal(f.calls.filter(row=>row[0]==='back').length,1);
 }finally{f.dispose()}
});

test('persistent grants refill exactly, unrelated/task grants never widen the editor; revoke stays in detail footer',async()=>{
 const f=fixture({grants:[{grantId:'persistent',sourceId:'local',resourceId:'app:two',actions:['observe'],lifetime:'persistent'},{grantId:'temporary',sourceId:'local',resourceId:'app:two',actions:['observe','act'],lifetime:'task'},{grantId:'other',sourceId:'host:B',resourceId:'app:two',actions:['observe','act'],lifetime:'persistent'}]});
 try{await f.flush();await inApps(f);await f.press('QQ');assert.equal(f.find('操作界面','Switch').props.value,false);await f.toggle('操作界面',true);assert.equal(f.find('查看界面','Switch').props.value,true);await f.toggle('查看界面',false);assert.equal(f.find('操作界面','Switch').props.value,false);
 assert.match(f.visible(),/当前已授权.*本机助手 · 查看界面/);assert.match(f.visible(),/已选 0 项。确认撤销前/);
 await f.press('撤销全部授权');assert.deepEqual(f.calls.filter(row=>row[0]==='revoke'),[]);
 assert.match(f.alert.message,/本机助手.*QQ.*临时授权.*停止此来源的所有活动任务/);
 assert.equal(f.alert.buttons[0].style,'cancel');f.alert.buttons[1].onPress();await f.flush();
 assert.deepEqual(f.calls.filter(row=>row[0]==='revoke'),[['revoke','persistent']]);assert.equal(f.calls.filter(row=>row[0]==='save').length,0);
 assert.deepEqual(f.snapshot.grants.map(g=>g.grantId),['other']);assert.equal(f.toasts.at(-1)[1],'success');
 }finally{f.dispose()}
});

test('revoke rechecks temporary grants before acting and after acknowledgement',async()=>{
 const f=fixture({grants:[{grantId:'saved',sourceId:'local',resourceId:'app:two',actions:['observe'],lifetime:'persistent'}]});
 try {
  await f.flush();await inApps(f);await f.press('QQ');await f.press('撤销授权');
  f.snapshot.grants.push({grantId:'new',sourceId:'local',resourceId:'app:two',actions:['act'],lifetime:'task'});
  f.alert.buttons[1].onPress();await f.flush();assert.equal(f.calls.some(([kind])=>kind==='revoke'),false);
  assert.match(f.toasts.at(-1)[0],/授权已变化/);
  f.api.revokeGrant=async id=>{f.snapshot.grants=f.snapshot.grants.filter(row=>row.grantId!==id)};
  await f.press('撤销授权');f.alert.buttons[1].onPress();await f.flush();
  assert.deepEqual(f.toasts.at(-1),['仍有授权，请核对后重试','error']);
 } finally {f.dispose()}
});

test('draft, cancellation and failed revoke leave the saved scope visible and a stale confirmation cannot revoke a new grant',async()=>{
 const f=fixture({grants:[{grantId:'old',sourceId:'local',resourceId:'app:two',actions:['observe'],lifetime:'persistent'}]});
 try {
  await f.flush();await inApps(f);await f.press('QQ');assert.equal(f.find('保存授权','Pressable').props.disabled,true);
  await f.toggle('操作界面',true);assert.match(f.visible(),/尚未保存 · 已选 2 项/);await f.back();await f.press('QQ');
  assert.equal(f.find('操作界面','Switch').props.value,false);await f.toggle('查看界面',false);
  await f.press('撤销全部授权');f.alert.buttons[0].onPress?.();await f.flush();assert.equal(f.calls.some(([op])=>op==='revoke'||op==='save'),false);
  await f.press('撤销全部授权');f.snapshot.grants[0].grantId='replacement';f.alert.buttons[1].onPress();await f.flush();
  assert.equal(f.calls.some(([op])=>op==='revoke'),false);assert.match(f.toasts.at(-1)[0],/授权已变化/);
  f.api.revokeGrant=async()=>{throw Error('撤销失败')};await f.press('撤销全部授权');f.alert.buttons[1].onPress();await f.flush();
  assert.match(f.visible(),/当前已授权.*本机助手 · 查看界面/);assert.deepEqual(f.toasts.at(-1),['撤销失败','error']);
  await f.press('撤销全部授权');await f.back();f.alert.buttons[1].onPress();await f.flush();assert.equal(f.toasts.length,2);
 } finally { f.dispose() }
});

test('saved grants remain distinct from Android access, global pause and disabled source', async()=>{
 const f=fixture({grants:[{grantId:'stored',sourceId:'local',resourceId:'media',actions:['read'],lifetime:'persistent'}]});
 try {
  await f.flush();await f.press('控制来源');await f.press('本机助手');await f.press('相册权限');await f.press('相册元数据');
  assert.match(f.visible(),/已保存长期授权.*读取 · 缺少系统权限/);assert.doesNotMatch(f.visible(),/当前已授权/);
  f.snapshot.settings.paused=true;await f.emit();assert.match(f.visible(),/读取 · 全部模型访问已暂停/);
  f.snapshot.settings.paused=false;f.snapshot.sources[0].enabled=false;await f.emit();assert.match(f.visible(),/读取 · 来源已停用/);
  assert.equal(f.find('读取','Pressable').props.disabled,true);assert.equal(f.find('撤销授权','Pressable').props.disabled,false);
 } finally { f.dispose() }
});

test('media request only locks its own action; back, pause and stop remain usable and duplicates are suppressed',async()=>{
 const wait=deferred();const f=fixture({tasks:[{taskId:'task:one',sourceId:'local',summary:'浏览地图',state:'running',controlsUi:true}]});
 f.api.ensureSystemPermission=async id=>{f.calls.push(['permission',id]);return wait.promise};
 try{await f.flush();await f.press('相册');const first=f.find('申请系统权限','Pressable');first.props.onPress();first.props.onPress();await f.flush();assert.equal(f.calls.filter(row=>row[0]==='permission').length,1);assert.equal(f.find('正在处理系统权限…','Pressable').props.disabled,true);
 await f.back();await f.toggle('暂停全部模型访问',true);await f.press('当前任务');await f.press('停止当前控制任务');assert.ok(f.calls.some(row=>row[0]==='settings'));assert.ok(f.calls.some(row=>row[0]==='stop'));
 wait.resolve(false);await f.flush();assert.equal(f.toasts.some(row=>row[1]==='success'),false);await f.back();await f.press('相册');assert.match(f.visible(),/未允许/);assert.ok(f.find('申请系统权限','Pressable'));
 }finally{wait.resolve(false);await f.flush();f.dispose()}
});

test('phone task pause/resume passes exact generation and retains a separate permanent stop',async()=>{
 const f=fixture({tasks:[{taskId:'task:one',sourceId:'local',summary:'浏览地图',state:'running',generation:7,controlsUi:true}]});
 f.api.pauseTask=async(id,generation)=>{f.calls.push(['pauseTask',id,generation]);Object.assign(f.snapshot.tasks[0],{state:'paused_user',generation:8,controlsUi:false})};
 f.api.resumeTask=async(id,generation)=>{f.calls.push(['resumeTask',id,generation]);Object.assign(f.snapshot.tasks[0],{state:'waiting_continuation'})};
 try{await f.flush();await f.press('当前任务');await f.press('暂停此任务');assert.deepEqual(f.calls.find(row=>row[0]==='pauseTask'),['pauseTask','task:one',7]);
 await f.emit();assert.match(f.visible(),/保留原任务与到期时间/);await f.press('继续此任务');assert.deepEqual(f.calls.find(row=>row[0]==='resumeTask'),['resumeTask','task:one',8]);
 assert.equal(f.calls.some(row=>row[0]==='stop'),false);await f.press('停止此任务');assert.ok(f.calls.some(row=>row[0]==='stop'));
 }finally{f.dispose()}
});
test('resume is disabled while all model access is paused or the source is disabled',async()=>{
 for(const disabled of ['settings','source']){
  const f=fixture({tasks:[{taskId:'task:one',sourceId:'local',summary:'浏览地图',state:'paused_user',generation:2,controlsUi:false}]});
  f.api.resumeTask=async()=>assert.fail('disabled resume executed');if(disabled==='settings')f.snapshot.settings.paused=true;else f.snapshot.sources[0].enabled=false;
  try{await f.flush();await f.press('当前任务');assert.equal(f.find('继续此任务','Pressable').props.disabled,true);assert.notEqual(f.find('停止此任务','Pressable').props.disabled,true)}finally{f.dispose()}
 }
});
test('granted/partial or permanently denied permission opens settings; AppState refresh determines displayed state',async()=>{
 const f=fixture();try{await f.flush();await f.press('日历');assert.match(f.visible(),/已允许/);assert.match(f.visible(),/来源授权/);await f.press('前往系统权限设置');assert.deepEqual(f.calls.filter(row=>row[0]==='openSettings'),[['openSettings','calendar']]);assert.equal(f.calls.filter(row=>row[0]==='permission').length,0);
 f.snapshot.capabilities.find(row=>row.id==='calendar').systemPermission={status:'partial',canAskAgain:false};for(const fn of f.events.app)fn('active');await f.flush();assert.match(f.visible(),/已允许部分访问/);await f.back();
 f.snapshot.capabilities.find(row=>row.id==='media').systemPermission={status:'denied',canAskAgain:false};await f.emit();await f.press('相册');await f.press('前往系统权限设置');assert.equal(f.calls.filter(row=>row[0]==='permission').length,0);
 }finally{f.dispose()}
});

test('cancelled file choice creates no detail or grant; delayed choice cannot replace another source page',async()=>{
 const f=fixture(),wait=deferred();try{await f.flush();await f.press('控制来源');await f.press('本机助手');await f.press('文件与目录');await f.press('选择单个文件');assert.equal(f.calls.filter(row=>row[0]==='save').length,0);assert.match(f.visible(),/选择单个文件/);assert.ok(f.toasts.some(row=>/已取消/.test(row[0])));
 f.api.pickResource=async input=>{f.calls.push(['pick',input]);return wait.promise};await f.press('选择目录');await f.back();await f.back();await f.press('电脑 B');await f.press('文件与目录');
 wait.resolve({...file,resourceId:'late',displayName:'迟到文件'});await f.flush();assert.doesNotMatch(f.visible(),/此来源的长期权限|迟到文件/);assert.equal(f.calls.filter(row=>row[0]==='save').length,0);
 await f.press('账单.csv');assert.match(f.visible(),/电脑 B/);assert.equal(f.find('永久删除','Switch').props.value,false);await f.press('保存授权');assert.equal(f.calls.find(row=>row[0]==='save')[1].sourceId,'host:B');
 }finally{wait.resolve(null);await f.flush();f.dispose()}
});

test('request app selection stays task-scoped, returns directly to review and requires explicit actual-resource acknowledgement',async()=>{
 const req=request({targetSummary:'目标应用',selectionKind:'app',actions:['observe']});const f=fixture({tasks:[{taskId:'task:one',sourceId:'local',summary:'汇总资料',state:'waiting_authorization',controlsUi:false}],requests:[req]});
 f.api.selectRequestResource=async(id,selected)=>{f.calls.push(['selectRequest',id,selected]);Object.assign(f.snapshot.requests[0],{state:'superseded',needsSelection:false,resolvedResource:f.snapshot.resources.find(row=>row.resourceId===selected),selectionChanged:true,selectionRevision:2});return clone(f.snapshot.requests[0])};
 try{await f.flush();await f.press('待授权请求');await f.press('目标应用');await f.press('选择真实资源');await f.search('QQ');await f.press('QQ');assert.match(f.visible(),/核对任务授权/);assert.equal(f.calls.filter(row=>row[0]==='save').length,0);assert.equal(f.find('批准实际资源，仅此任务','Pressable').props.disabled,true);
 await f.toggle('我确认按上述实际资源继续',true);assert.equal(f.find('批准实际资源，仅此任务','Pressable').props.disabled,false);await f.press('批准实际资源，仅此任务');assert.deepEqual(f.calls.find(row=>row[0]==='decide')[1],{requestId:'request:one',selectionRevision:2,decision:'approved',acceptSelectionChange:true});assert.match(f.visible(),/没有待处理请求/);
 }finally{f.dispose()}
});

test('late request choice after task cancellation cannot enable approval; changed selection invalidates acknowledgement',async()=>{
 const req=request({resolvedResource:file,needsSelection:false,selectionChanged:true,state:'superseded'});const f=fixture({tasks:[{taskId:'task:one',sourceId:'local',summary:'资料',state:'waiting_authorization',controlsUi:false}],requests:[req]});
 try{await f.flush();await f.press('待授权请求');await f.press('账单.csv');await f.toggle('我确认按上述实际资源继续',true);assert.equal(f.find('批准实际资源，仅此任务','Pressable').props.disabled,false);
 f.snapshot.requests[0].selectionRevision++;await f.emit();assert.equal(f.find('我确认按上述实际资源继续','Switch').props.value,false);assert.equal(f.find('批准实际资源，仅此任务','Pressable').props.disabled,true);
 f.snapshot.tasks=[];f.snapshot.requests[0].state='cancelled';await f.emit();assert.equal(f.find('批准实际资源，仅此任务','Pressable').props.disabled,true);assert.match(f.visible(),/请求已结束或到期/);
 }finally{f.dispose()}
});

test('large native app lists render only the virtual window and searching reaches later apps',async()=>{
 const f=fixture();f.snapshot.resources=[...Array.from({length:240},(_,index)=>app('app:'+index,'应用 '+String(index).padStart(3,'0'))),file];
 try{await f.flush();await inApps(f);const list=f.nodes().find(row=>row.type==='FlatList');assert.equal(list.props.data.length,240);assert.equal(f.nodes().filter(row=>row.type==='Pressable'&&/^应用 \d/.test(row.props.accessibilityLabel??'')).length,12);
 await f.search('应用 239');await f.press('应用 239');assert.ok(f.find('保存授权','Pressable'));assert.equal(f.calls.filter(row=>row[0]==='save').length,0);
 }finally{f.dispose()}
});

test('duplicate saves are deduplicated and a late completion never closes another source draft',async()=>{
 const f=fixture(),wait=deferred();f.api.saveGrant=async input=>{f.calls.push(['save',clone(input)]);await wait.promise};
 try{await f.flush();await inApps(f);await f.press('QQ');await f.toggle('操作界面',true);const save=f.find('保存授权','Pressable');save.props.onPress();save.props.onPress();await f.flush();assert.equal(f.calls.filter(row=>row[0]==='save').length,1);
 await f.back();await f.back();await f.back();await f.press('电脑 B');await f.press('应用权限');await f.press('QQ');assert.equal(f.find('操作界面','Switch').props.value,false);wait.resolve();await f.flush();assert.match(f.visible(),/此来源的长期权限/);assert.match(f.visible(),/电脑 B/);assert.equal(f.find('操作界面','Switch').props.value,false);
 }finally{wait.resolve();await f.flush();f.dispose()}
});

test('expired requests are absent from pending list even if a stale snapshot still lists their task',async()=>{
 const f=fixture({tasks:[{taskId:'task:one',sourceId:'local',summary:'任务',state:'waiting_authorization',controlsUi:false}],requests:[request({deadlineAt:new Date(0).toISOString()})]});
 try{await f.flush();assert.equal(f.nodes().some(row=>row.props?.accessibilityLabel==='待授权请求'),false);assert.doesNotMatch(f.visible(),/账单.csv/)}finally{f.dispose()}
});

test('pending summary leads the overview, names each source and target, and opens the exact request without granting',async()=>{
 const requests=[request(),request({requestId:'request:two',sourceId:'host:B',taskId:'task:two',targetSummary:'QQ',taskSummary:'核对聊天内容',selectionKind:'app',actions:['observe']}),request({requestId:'request:three',taskId:'task:three',targetSummary:'工作周报'})];
 const tasks=requests.map(row=>({taskId:row.taskId,sourceId:row.sourceId,summary:row.taskSummary,state:'waiting_authorization',controlsUi:false}));
 const f=fixture({requests,tasks});
 try{
  await f.flush();
  assert.ok(f.visible().indexOf('待授权请求')<f.visible().indexOf('能力总览'));
  assert.match(f.visible(),/待授权请求3 项/);
  assert.match(f.visible(),/本机助手账单.csv读取 · 仅此任务/);
  assert.match(f.visible(),/电脑 BQQ查看界面 · 仅此任务/);
  assert.equal(f.nodes().filter(row=>row.props?.accessibilityLabel==='待授权请求').length,1);
  assert.equal(f.nodes().filter(row=>/^处理 .* 的授权请求：/.test(row.props?.accessibilityLabel??'')).length,2);
  assert.doesNotMatch(f.visible(),/工作周报/);
  await f.press('处理 电脑 B 的授权请求：QQ');
  assert.match(f.visible(),/核对任务授权/);
  assert.match(f.visible(),/电脑 B核对聊天内容/);
  assert.match(f.visible(),/申请目标：QQ/);
  assert.equal(f.calls.filter(row=>row[0]==='save'||row[0]==='decide'||row[0]==='selectRequest').length,0);
  await f.back();await f.press('待授权请求');
  assert.match(f.visible(),/工作周报/);
  await f.press('工作周报');assert.match(f.visible(),/申请目标：工作周报/);
 }finally{f.dispose()}
});

test('overview adds pending summary on arrival and removes it after settlement or task loss, without zero-count navigation',async()=>{
 const f=fixture();
 try{
  await f.flush();
  assert.equal(f.nodes().some(row=>row.props?.accessibilityLabel==='待授权请求'),false);
  assert.doesNotMatch(f.visible(),/分别检查|0 项待授权|点入具体资源/);
  f.snapshot.tasks=[{taskId:'task:one',sourceId:'local',summary:'资料',state:'waiting_authorization',controlsUi:false}];
  f.snapshot.requests=[request()];await f.emit();assert.match(f.visible(),/待授权请求1 项/);
  f.snapshot.requests[0].state='denied';await f.emit();
  assert.equal(f.nodes().some(row=>row.props?.accessibilityLabel==='待授权请求'),false);
  f.snapshot.requests[0].state='pending';f.snapshot.tasks=[];await f.emit();
  assert.equal(f.nodes().some(row=>row.props?.accessibilityLabel==='待授权请求'),false);
  assert.ok(f.find('控制来源','Pressable'));assert.ok(f.find('当前任务','Pressable'));
 }finally{f.dispose()}
});

test('pending count omits expired, replaced and settled requests while retaining actionable resource differences',async()=>{
 const active=request({state:'superseded',selectionChanged:true,needsSelection:false,resolvedResource:file});
 const values=[active,request({requestId:'expired',deadlineAt:new Date(0).toISOString()}),request({requestId:'settled',state:'approved'}),request({requestId:'original'}),request({requestId:'replacement',state:'denied',replacesRequestId:'original'})];
 const f=fixture({tasks:[{taskId:'task:one',sourceId:'local',summary:'资料',state:'waiting_authorization',controlsUi:false}],requests:values});
 try{
  await f.flush();assert.match(f.visible(),/待授权请求1 项/);
  await f.press('处理 本机助手 的授权请求：账单.csv');assert.match(f.visible(),/选择存在差异/);
  assert.equal(f.find('批准实际资源，仅此任务','Pressable').props.disabled,true);
  assert.equal(f.calls.filter(row=>row[0]==='decide').length,0);
 }finally{f.dispose()}
});

test('late native request picker after cancellation neither navigates nor approves',async()=>{
 const wait=deferred(),req=request();const f=fixture({tasks:[{taskId:'task:one',sourceId:'local',summary:'资料',state:'waiting_authorization',controlsUi:false}],requests:[req]});
 f.api.selectRequestResource=async()=>wait.promise;
 try{await f.flush();await f.press('待授权请求');await f.press('账单.csv');await f.press('选择真实资源');f.snapshot.tasks=[];f.snapshot.requests[0].state='cancelled';await f.emit();wait.resolve({...req,resolvedResource:file,needsSelection:false});await f.flush();assert.equal(f.calls.filter(row=>row[0]==='save'||row[0]==='decide').length,0);assert.equal(f.find('批准，仅此任务','Pressable').props.disabled,true);
 }finally{wait.resolve(null);await f.flush();f.dispose()}
});
