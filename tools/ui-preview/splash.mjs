/** Offline splash study. Node 24+: node tools/ui-preview/splash.mjs */
import assert from 'node:assert/strict';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

export const previewDirectory = join(dirname(fileURLToPath(import.meta.url)), 'out');
const root = resolve(previewDirectory, '../../..');
const brand = join(root, 'apps/mobile/src/ui/brand');

// Extract only the published pure curves: React Native and JSX never enter the
// generated page. Fail explicitly if the source boundaries change during a refactor.
function nativeCurves(source) {
  source = source.replaceAll('\r\n', '\n');
  const start = source.indexOf('export const CHARACTER_SCALE =');
  const stop = source.indexOf('/** Timing helper');
  const keyStart = source.indexOf('export const ENTRANCE_KEYFRAMES');
  const keyStop = source.indexOf('/**\n * How long one blink cycle', keyStart);
  assert.ok(start >= 0 && stop > start && keyStart > stop && keyStop > keyStart, 'native pure-curve boundaries exist');
  return stripTypeScriptTypes(source.slice(start, stop) + source.slice(keyStart, keyStop));
}
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const inlineSafe = (value) => JSON.stringify(value).replaceAll('<', '\\u003c');

export async function generateSplashPreview() {
  const [timeline, animation, performance, open, closed] = await Promise.all([
    readFile(join(brand, 'splash-timeline.ts'), 'utf8'),
    readFile(join(brand, 'SplashAnimation.tsx'), 'utf8'),
    readFile(join(brand, 'SplashPerformance.tsx'), 'utf8'),
    readFile(join(root, 'apps/mobile/assets/brand/whale-maid-blink.png')),
    readFile(join(root, 'apps/mobile/assets/brand/whale-maid-closed.png')),
  ]);
  assert.ok(performance.includes('SONG_INPUT') && performance.includes('MASCOT_INPUT'), 'performance uses shared interpolation tables');
  const pure = nativeCurves(animation) + '\n' + stripTypeScriptTypes(timeline);
  const provenance = {
    animation: digest(animation), timeline: digest(timeline), performance: digest(performance),
    open: digest(open), closed: digest(closed),
  };
  const runtime = pure.replace(/\bexport\s+/g, '') + '\n(' + splashRuntime.toString() + ')({ CHARACTER_SCALE, ENTRANCE_DURATION_MS, ENTRANCE_FROM_SCALE, BREATHE_PERIOD_MS, BREATHE_AMPLITUDE, BLINK_CLOSE_MS, BLINK_DURATION_MS, BLINK_MAX_BLINKS, SONG_DELAY_MS, SONG_TRANSITION_MS, SONG_HOLD_MS, SONG_PERIOD_MS, SONG_LINES, SONG_VERSES, SONG_COLORS, SONG_INPUT, SONG_OPACITY, SONG_Y, MASCOT_INPUT, MASCOT_Y, MASCOT_TILT, entranceKeyframes, sampleKeyframes, blinkGapAt, blinkLayerOpacity });';
  const image = (bytes) => 'data:image/png;base64,' + bytes.toString('base64');
  const stage = (id, extra = '') => `<div class="phone ${extra}" data-stage="${id}" aria-label="Mobile splash stage"><div class="performance"><div class="lyrics" aria-hidden="true">${[0, 1].map((n) => `<div class="bubble-slot" data-layer="${n}"><div class="bubble"><span></span><i></i></div></div>`).join('')}</div><div class="mascot"><div class="entrance"><div class="breathe"><img class="open-frame" width="1024" height="1024" src="${image(open)}" alt="Cetus whale maid"><img class="closed-frame" width="1024" height="1024" src="${image(closed)}" alt="" aria-hidden="true"></div></div></div></div></div>`;
  const frames = [
    ['01', 'Entrance', '150', 'A small spring into view.', '300 ms entrance · soft fade'],
    ['02', 'First lyric', '650', 'A little song while we wake.', '1.8% breathe · 4 px float'],
    ['03', 'Passing the melody', '1710', 'Two voices, one continuous phrase.', '380 ms crossfade · both layers move'],
    ['04', 'Second lyric', '2300', 'Ready for the next thought.', '±2.5° singing tilt · gentle blink'],
  ];
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="dark light"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'none'; base-uri 'none'"><title>Cetus · A small song before we begin</title><style>
*{box-sizing:border-box}html{background:#111214;color:#f4f4f5;font-family:Inter,'Segoe UI',system-ui,sans-serif}body{margin:0}button,input{font:inherit}button{cursor:pointer}button:focus-visible,input:focus-visible{outline:2px solid #c3d4ec;outline-offset:5px}main{max-width:1344px;margin:auto;padding:52px 44px 34px}.eyebrow{display:flex;gap:12px;align-items:center;font-size:10px;letter-spacing:2.5px;text-transform:uppercase;color:#b6c0d0}.brand-dot{width:7px;height:7px;background:#c4d9f6;border-radius:50%}.masthead{display:flex;justify-content:space-between;align-items:start;gap:20px;border-bottom:1px solid #333439;padding-bottom:25px}h1{font-size:clamp(30px,4vw,50px);line-height:1.12;letter-spacing:-2px;font-weight:500;margin:18px 0 13px}.intro{font-size:13px;line-height:1.7;color:#a0a1a9;margin:0;max-width:590px}.edition{text-align:right;font:10px/1.9 'Segoe UI',sans-serif;letter-spacing:1.3px;color:#868891;white-space:nowrap;padding-top:3px}.edition b{display:block;color:#cad0da;font-weight:500}.live-grid{display:grid;grid-template-columns:minmax(0,1fr) minmax(290px,410px);gap:64px;align-items:center;margin:36px auto 46px;max-width:920px}.live-wrap{display:flex;justify-content:center;min-width:0}.phone{position:relative;flex:none;width:290px;aspect-ratio:9/18.5;border:1px solid #3b3c41;border-radius:31px;background:#000;overflow:hidden;box-shadow:0 13px 25px #0003;container-type:size}.phone:after{position:absolute;content:'';height:3px;width:28%;border-radius:5px;background:#4b4b4f;bottom:10px;left:36%}.performance{position:absolute;top:50%;left:50%;width:18cqmin;height:18cqmin;max-width:88px;max-height:88px;transform:translate(-50%,-50%)}.mascot,.entrance,.breathe{position:absolute;inset:0}.breathe{transform-origin:center}.breathe img{position:absolute;inset:0;width:100%;height:100%;display:block}.closed-frame{opacity:0}.lyrics{position:absolute;bottom:90%;left:52%;width:156px;max-width:156px;height:76px;z-index:1;opacity:0}.bubble-slot{position:absolute;inset:0;display:flex;align-items:flex-end;justify-content:flex-start;padding-bottom:8px}.bubble{position:relative;flex:0 1 auto;min-width:0;max-width:100%;background:#1C1C1F;border:1px solid #3F3F46;border-radius:14px;padding:8px 11px;overflow-wrap:anywhere}.bubble span{font:500 13px/18px 'Segoe UI',sans-serif;color:#F4F4F5}.bubble i{position:absolute;bottom:-4px;left:14px;width:7px;height:7px;background:#1C1C1F;border-right:1px solid #3F3F46;border-bottom:1px solid #3F3F46;transform:rotate(45deg)}.panel-kicker{font-size:10px;letter-spacing:2px;color:#9daec7;text-transform:uppercase}.live-panel h2{font-size:29px;font-weight:450;letter-spacing:-.7px;line-height:1.23;margin:14px 0}.live-panel p{font-size:13px;line-height:1.8;color:#a0a1a9}.transport{display:flex;gap:9px;flex-wrap:wrap;margin:22px 0 19px}.transport button{border:1px solid #494b53;border-radius:100px;padding:10px 20px;background:#202125;color:#eee;font-size:12px;min-height:42px}.transport button.primary{background:#e4eaf3;color:#18191c;border-color:#e4eaf3}.transport button:disabled{opacity:.4;cursor:default}.time-row{display:flex;justify-content:space-between;color:#9fa4ae;font:11px/2.5 ui-monospace,monospace}.time-row output{color:#e5eaf3}input[type=range]{display:block;width:100%;min-width:0;margin:3px 0 17px;accent-color:#b7cce8;cursor:pointer}.reduce{display:flex;align-items:center;gap:9px;font-size:12px;color:#c1c4cc;min-height:34px;cursor:pointer}.reduce input{accent-color:#c1d2ea;width:16px;height:16px}.state{font:10px/1.5 ui-monospace,monospace!important;color:#8c98aa!important;min-height:16px}.facts{display:flex;gap:22px;border-top:1px solid #35363c;padding-top:17px;margin-top:20px}.fact{font-size:10px;color:#8b8e98}.fact b{display:block;color:#dddfe5;font-size:14px;font-weight:500;margin-bottom:4px}.story-head{display:flex;justify-content:space-between;align-items:baseline;border-top:1px solid #34353a;padding-top:24px;margin-bottom:22px;gap:12px}.story-head h2{font-size:12px;letter-spacing:1.8px;text-transform:uppercase;font-weight:500;margin:0}.story-head span{font:10px ui-monospace,monospace;color:#9195a0}.storyboard{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:25px}.frame{min-width:0;margin:0}.frame-top{display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;font-size:10px;color:#959aa6}.frame-top b{font-weight:500;color:#c7cedc}.frame .phone{width:100%;border-radius:25px}.frame .performance{width:62cqmin;height:62cqmin}.frame .lyrics{transform-origin:center bottom}.frame figcaption{padding:16px 1px 0}.frame h3{font-weight:500;font-size:15px;letter-spacing:-.2px;margin:0 0 7px}.frame p{font-size:11px;color:#b0b2bb;line-height:1.6;margin:0}.frame small{display:block;font-size:10px;line-height:1.6;color:#7e8798;margin-top:8px}.foot{display:flex;justify-content:space-between;gap:20px;border-top:1px solid #303137;margin-top:29px;padding-top:17px;color:#7f848e;font-size:10px;line-height:1.6}.foot span:last-child{text-align:right}.storyboard-mode main{max-width:none;padding:44px 48px 30px}.storyboard-mode .live-grid{display:none}.storyboard-mode .story-head{border:0;padding-top:0;margin-top:27px}.storyboard-mode .phone{aspect-ratio:9/18}.storyboard-mode .storyboard{gap:30px}.storyboard-mode .frame h3{font-size:16px}.storyboard-mode .foot{margin-top:26px}
html{--stage-background:#000;--stage-indicator:#4b4b4f;color-scheme:dark}.phone{background:var(--stage-background)}.phone:after{background:var(--stage-indicator)}.transport{flex-wrap:wrap}html[data-theme="light"]{background:#f5f5f7;color:#18181b;--stage-background:#fff;--stage-indicator:#a1a1aa;color-scheme:light}html[data-theme="light"] .intro,html[data-theme="light"] .live-panel p,html[data-theme="light"] figcaption p,html[data-theme="light"] .foot{color:#60616b}html[data-theme="light"] .eyebrow,html[data-theme="light"] .edition,html[data-theme="light"] .panel-kicker,html[data-theme="light"] .frame-top,html[data-theme="light"] .story-head span{color:#676974}html[data-theme="light"] .edition b{color:#3f3f46}html[data-theme="light"] .phone,html[data-theme="light"] .masthead{border-color:#d4d4d8}
@media(max-width:800px){main{padding:30px 24px}.live-grid{gap:28px;grid-template-columns:minmax(0,1fr) minmax(0,1fr)}.live-wrap .phone{width:min(100%,290px)}.storyboard{grid-template-columns:repeat(2,minmax(0,1fr));gap:28px}.edition{display:none}.story-head span{max-width:45%;text-align:right;line-height:1.5}}
@media(max-width:480px){main{padding:24px 18px}.live-grid{grid-template-columns:minmax(0,1fr);margin-top:25px;gap:26px}.live-wrap .phone{width:min(100%,280px)}h1{letter-spacing:-1px}.live-panel h2{font-size:25px}.storyboard{grid-template-columns:minmax(0,1fr);max-width:280px;margin:auto;gap:30px}.foot{display:block}.foot span{display:block}.foot span:last-child{text-align:left;margin-top:7px}.facts{justify-content:space-between;gap:8px}.story-head span{font-size:9px}}

@media(max-height:450px) and (min-width:600px){.live-wrap .phone{width:460px;height:250px;aspect-ratio:auto;max-width:100%}.live-grid{grid-template-columns:minmax(0,1.3fr) minmax(0,1fr);gap:24px}.live-panel h2{font-size:23px}.live-panel p{margin:5px 0}.transport{margin:12px 0}}
@media(prefers-reduced-motion:reduce){html{scroll-behavior:auto}}
</style></head><body><main>
<header class="masthead"><div><div class="eyebrow"><i class="brand-dot"></i>Cetus / Motion study 01</div><h1>A small song<br>before we begin.</h1><p class="intro">A quiet entrance. A gentle breath. A melody that makes the wait feel a little more human.</p></div><div class="edition"><b>SPLASH ANIMATION</b>ENTRANCE → BREATHE → SING<br>LIGHT + DARK / ORIGINAL ART</div></header>
<section class="live-grid" aria-label="Interactive splash animation"><div class="live-wrap">${stage('live')}</div><div class="live-panel"><div class="panel-kicker">Interactive preview</div><h2>Let the little<br>things come alive.</h2><p>The character enters in 300 ms, then breathes, blinks, and quietly sings. A small upper-right bubble carries the melody. Replay to try the next song.</p><div class="transport"><button class="primary" id="play" type="button" aria-label="Pause animation">Pause</button><button id="replay" type="button">↻ Replay</button><button id="theme" type="button" aria-label="Switch to light theme">Light theme</button></div><label class="time-row" for="scrub"><span>Animation time</span><span><output id="time">0.00 s</output> / <span id="duration">7.00 s</span></span></label><input id="scrub" type="range" min="0" max="7000" step="1" value="0" aria-label="Scrub animation time"><label class="reduce"><input id="reduce" type="checkbox">Reduce motion</label><p class="state" id="state" role="status">Playing · continuous loop</p><div class="facts"><div class="fact"><b>300 ms</b>ENTRANCE</div><div class="fact"><b>+1.8%</b>BREATHE</div><div class="fact"><b>±2.5°</b>SINGING TILT</div></div></div></section>
<section aria-label="Animation storyboard"><div class="story-head"><h2>Four moments, one melody</h2><span>${frames.map(([, , time]) => (Number(time) / 1000).toFixed(2) + ' s').join(' → ')}</span></div><div class="storyboard">${frames.map(([index, title, time, caption, detail]) => `<figure class="frame"><div class="frame-top"><b>${index} / ${title.toUpperCase()}</b><span>${(Number(time) / 1000).toFixed(2)} s</span></div>${stage('frame-' + index)}<figcaption><h3>${title}</h3><p>${caption}</p><small>${detail}</small></figcaption></figure>`).join('')}</div></section>
<footer class="foot"><span>CETUS — THE WHALE MAID<br>Original app artwork · white / black mobile stage</span><span>18% character · 88 px maximum<br>300 ms entrance · 380 ms lyric handoff · 3.4 s breath</span></footer>
</main><script id="splash-provenance" type="application/json">${inlineSafe(provenance)}</script><script>${runtime.replaceAll('</script', '<\\/script')}</script></body></html>`;
  await mkdir(previewDirectory, { recursive: true });
  const path = join(previewDirectory, 'splash-preview.html');
  await writeFile(path, html, 'utf8');
  console.log(path);
  return { path, provenance };
}

function splashRuntime(C) {
  'use strict';
  const query = new URLSearchParams(location.search);
  const storyboard = query.get('mode') === 'storyboard';
  document.body.classList.toggle('storyboard-mode', storyboard);
  const curve = C.entranceKeyframes();
  const stages = [...document.querySelectorAll('[data-stage]')];
  let theme = query.get('theme') === 'light' ? 'light' : 'dark';
  function setTheme(value) {
    theme = value === 'light' ? 'light' : 'dark';
    document.documentElement.dataset.theme = theme;
    const colors = C.SONG_COLORS[theme];
    for (const stage of stages) {
      stage.setAttribute('aria-label', theme + ' mobile splash stage');
      stage.querySelectorAll('.bubble').forEach((el) => {
        el.style.backgroundColor = colors.bubble;
        el.style.borderColor = colors.border;
        el.querySelector('span').style.color = colors.text;
        el.querySelector('i').style.backgroundColor = colors.bubble;
        el.querySelector('i').style.borderColor = colors.border;
      });
    }
    const button = document.querySelector('#theme');
    const next = theme === 'dark' ? 'light' : 'dark';
    button.textContent = next === 'light' ? 'Light theme' : 'Dark theme';
    button.setAttribute('aria-label', 'Switch to ' + next + ' theme');
    const url = new URL(location.href);
    url.searchParams.set('theme', theme);
    history.replaceState(null, '', url);
  }
  document.querySelector('#theme').addEventListener('click', () => setTheme(theme === 'dark' ? 'light' : 'dark'));
  setTheme(theme);
  function fitStages() {
    for (const stage of stages) {
      const width = stage.clientWidth;
      const height = stage.clientHeight;
      const size = Math.min(Math.min(width, height) * C.CHARACTER_SCALE, 88, Math.max(0, height - 192));
      const performance = stage.querySelector('.performance');
      performance.style.width = performance.style.height = size + 'px';
      stage.querySelector('.lyrics').style.width = Math.min(156, Math.max(0, width / 2 - size * .02 - 16)) + 'px';
    }
  }
  const stageResize = new ResizeObserver(fitStages);
  stages.forEach((stage) => stageResize.observe(stage));
  fitStages();
  let verse = Math.max(0, Math.trunc(Number(query.get('verse')) || 0)) % C.SONG_VERSES.length;
  function setVerse(index) {
    verse = index % C.SONG_VERSES.length;
    for (const stage of stages) stage.querySelectorAll('.bubble span').forEach((el, line) => {
      el.textContent = C.SONG_VERSES[verse][line];
    });
  }
  setVerse(verse);
  const easeQuad = (t) => t < .5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
  // The native chain starts its first blink when the entrance settles, then
  // alternates the two motion legs with blinkGapAt(index)'s deterministic wait.
  const blinkStarts = [];
  let blinkStart = C.ENTRANCE_DURATION_MS;
  for (let index = 0; index < C.BLINK_MAX_BLINKS; index++) {
    blinkStarts.push(blinkStart);
    blinkStart += C.BLINK_DURATION_MS + C.blinkGapAt(index);
  }
  function sample(time, still = false) {
    if (still) return { time: C.ENTRANCE_DURATION_MS, entranceOpacity: 1, entranceScale: 1, breathe: 1, blink: 0, reveal: 1, revealY: 0, y: 0, tilt: 0, layers: [{ opacity: 1, y: 0 }, { opacity: 0, y: C.SONG_Y[1][0] }] };
    const p = Math.max(0, Math.min(1, time / C.ENTRANCE_DURATION_MS));
    const idle = Math.max(0, time - C.ENTRANCE_DURATION_MS);
    const breathePhase = (idle % C.BREATHE_PERIOD_MS) / C.BREATHE_PERIOD_MS;
    const breatheLeg = breathePhase < .5 ? easeQuad(breathePhase * 2) : 1 - easeQuad((breathePhase - .5) * 2);
    const songPhase = Math.max(0, time - C.SONG_DELAY_MS) % C.SONG_PERIOD_MS / C.SONG_PERIOD_MS;
    const appear = Math.max(0, Math.min(1, (time - C.SONG_DELAY_MS) / C.SONG_TRANSITION_MS));
    const reveal = 1 - Math.pow(1 - appear, 3);
    let blink = 0;
    for (const start of blinkStarts) {
      if (start > time) break;
      if (time < start + C.BLINK_DURATION_MS) blink = C.blinkLayerOpacity((time - start) / C.BLINK_DURATION_MS);
    }
    return {
      time, entranceOpacity: C.sampleKeyframes(p, curve.inputRange, curve.opacity),
      entranceScale: C.sampleKeyframes(p, curve.inputRange, curve.scale),
      breathe: 1 + C.BREATHE_AMPLITUDE * breatheLeg, blink, reveal, revealY: 12 * (1 - reveal),
      y: C.sampleKeyframes(songPhase, C.MASCOT_INPUT, C.MASCOT_Y),
      tilt: C.sampleKeyframes(songPhase, C.MASCOT_INPUT, C.MASCOT_TILT),
      layers: C.SONG_LINES.map((_, index) => ({ opacity: C.sampleKeyframes(songPhase, C.SONG_INPUT, C.SONG_OPACITY[index]), y: C.sampleKeyframes(songPhase, C.SONG_INPUT, C.SONG_Y[index]) })),
    };
  }
  function paint(stage, at) {
    stage.querySelector('.entrance').style.opacity = at.entranceOpacity;
    stage.querySelector('.entrance').style.transform = 'scale(' + at.entranceScale + ')';
    stage.querySelector('.breathe').style.transform = 'scale(' + at.breathe + ')';
    stage.querySelector('.closed-frame').style.opacity = at.blink;
    stage.querySelector('.mascot').style.transform = 'translateY(' + at.y + 'px) rotate(' + at.tilt + 'deg)';
    stage.querySelector('.lyrics').style.opacity = at.reveal;
    stage.querySelector('.lyrics').style.transform = 'translateY(' + at.revealY + 'px)';
    stage.querySelectorAll('.bubble-slot').forEach((slot, index) => {
      slot.style.opacity = at.layers[index].opacity;
      slot.style.transform = 'translateY(' + at.layers[index].y + 'px)';
    });
    stage.dataset.time = String(at.time);
  }
  const live = document.querySelector('[data-stage="live"]');
  const play = document.querySelector('#play');
  const replay = document.querySelector('#replay');
  const scrub = document.querySelector('#scrub');
  const reduce = document.querySelector('#reduce');
  const media = matchMedia('(prefers-reduced-motion: reduce)');
  let reduced = media.matches;
  let running = !reduced && !storyboard;
  let time = 0;
  let last;
  let frame;
  const duration = Number(scrub.max);
  let liveSample;
  function render() {
    liveSample = sample(time, reduced);
    paint(live, liveSample);
    scrub.value = String(reduced ? C.ENTRANCE_DURATION_MS : Math.round(time));
    document.querySelector('#time').textContent = ((reduced ? C.ENTRANCE_DURATION_MS : time) / 1000).toFixed(2) + ' s';
    play.textContent = running ? 'Pause' : 'Play';
    play.setAttribute('aria-label', running ? 'Pause animation' : 'Play animation');
    play.disabled = replay.disabled = scrub.disabled = reduced;
    reduce.checked = reduced;
    document.querySelector('#state').textContent = reduced ? 'Reduced motion · settled still frame' : running ? 'Playing · continuous loop' : 'Paused · drag to explore';
  }
  function tick(now) {
    frame = null;
    if (!running || reduced) return;
    if (last !== undefined) time = (time + now - last) % duration;
    last = now;
    render();
    frame = requestAnimationFrame(tick);
  }
  function setRunning(value) {
    if (frame !== undefined && frame !== null) cancelAnimationFrame(frame);
    frame = null;
    running = Boolean(value) && !reduced && !storyboard;
    last = undefined;
    render();
    if (running) frame = requestAnimationFrame(tick);
  }
  function seek(value) { time = Math.max(0, Math.min(duration, Number(value) || 0)); setRunning(false); }
  function setReduced(value) { reduced = Boolean(value); setRunning(false); }
  play.addEventListener('click', () => setRunning(!running));
  replay.addEventListener('click', () => { setVerse(verse + 1); time = 0; setRunning(true); });
  scrub.addEventListener('input', () => seek(scrub.value));
  reduce.addEventListener('change', () => setReduced(reduce.checked));
  media.addEventListener('change', (event) => setReduced(event.matches));
  const storyTimes = [C.ENTRANCE_DURATION_MS / 2, 650, C.SONG_DELAY_MS + C.SONG_HOLD_MS + C.SONG_TRANSITION_MS / 2, 2300];
  stages.filter((stage) => stage !== live).forEach((stage, index) => paint(stage, sample(storyTimes[index])));
  // Deliberately small browser inspection surface for reproducible CDP tests.
  window.splashPreview = {
    setVerse, setTheme, verseCount: C.SONG_VERSES.length,
    seek, pause: () => setRunning(false), play: () => setRunning(true), reduce: setReduced,
    sample, snapshot: () => ({ time, theme, reduced, running, frameScheduled: frame !== null, sample: liveSample }),
    constants: { characterScale: C.CHARACTER_SCALE, characterMax: 88, entrance: C.ENTRANCE_DURATION_MS, amplitude: C.BREATHE_AMPLITUDE, songDelay: C.SONG_DELAY_MS, songHold: C.SONG_HOLD_MS, transition: C.SONG_TRANSITION_MS, period: C.SONG_PERIOD_MS },
    storyTimes, ready: false,
  };
  if (query.has('time')) time = Number(query.get('time')) || 0;
  setRunning(running && !query.has('time'));
  Promise.all([...document.images].map((image) => image.decode())).then(() => { window.splashPreview.ready = true; });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await generateSplashPreview();
