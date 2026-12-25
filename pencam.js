// Pen in the air (experiment).
// The camera watches your hand. The spot where thumb and index finger meet (where you would grip a pen)
// moves a 3D cursor in the scene, and pinching, holding Space or holding the Draw button draws a line there.
// Nothing here runs, and the camera stays off, until you pick "Pen in the air" in the "..." menu.
//
// Left/right and up/down come straight from where the hand is in the picture.
// Depth comes from how big the hand looks, which is coarse: expect a centimetre or two of wobble.

// Pinned to 0.10.35 on purpose: from 1.0 on, this library reports usage metrics to Google with no way to turn that off.
// 0.10.35 has no such reporting, and still works on older iPads (it ships a fallback for browsers without WASM SIMD).
const MP = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.35';
const MODEL = 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';
const HFOV = 70 * Math.PI / 180; // assumed width of the camera's view. Only sets the overall scale, which Reach adjusts anyway.
const REACH = 0.5;               // metres of hand travel that cross the visible height of the scene
const PINCH_ON = .30, PINCH_OFF = .42; // thumb tip to index tip, as a share of palm length

const $ = id => document.getElementById(id);
const app = () => window.sketch;

// ---------- One Euro filter: steady when the hand is still, quick when it moves ----------
class Euro {
  constructor(minCut, beta) { this.minCut = minCut; this.beta = beta; this.x = null; this.dx = 0; }
  static a(cut, dt) { const r = 2 * Math.PI * cut * dt; return r / (r + 1); }
  next(x, dt) {
    if (this.x === null || !(dt > 0)) { this.x = x; this.dx = 0; return x; }
    const dx = (x - this.x) / dt; this.dx += Euro.a(1, dt) * (dx - this.dx);
    this.x += Euro.a(this.minCut + this.beta * Math.abs(this.dx), dt) * (x - this.x); return this.x;
  }
  reset() { this.x = null; }
}

// ---------- from 21 hand landmarks to a point in front of the camera, in metres ----------
// lm: landmarks in the picture (0..1). wl: the same hand as a metric 3D model. w, h: picture size in pixels.
export function handPoint(lm, wl, w, h) {
  let px = 0, py = 0, wx = 0, wy = 0; const n = lm.length;
  for (let i = 0; i < n; i++) { px += lm[i].x * w; py += lm[i].y * h; wx += wl[i].x; wy += wl[i].y; }
  px /= n; py /= n; wx /= n; wy /= n;
  let sp = 0, sw = 0; // spread of the hand in the picture (pixels) and in the model (metres), as seen from the front
  for (let i = 0; i < n; i++) { sp += (lm[i].x * w - px) ** 2 + (lm[i].y * h - py) ** 2; sw += (wl[i].x - wx) ** 2 + (wl[i].y - wy) ** 2; }
  if (!(sw > 1e-9) || !(sp > 1)) return null;
  const f = w / (2 * Math.tan(HFOV / 2)), z = f / Math.sqrt(sp / sw); // a hand that looks half as big is twice as far
  const tx = (lm[4].x + lm[8].x) / 2 * w, ty = (lm[4].y + lm[8].y) / 2 * h; // the grip point: between thumb tip and index tip
  const d3 = (a, b) => Math.hypot(wl[a].x - wl[b].x, wl[a].y - wl[b].y, wl[a].z - wl[b].z);
  return {x: (tx - w / 2) * z / f, y: (ty - h / 2) * z / f, z, pinch: d3(4, 8) / (d3(0, 9) || 1), u: tx / w, v: ty / h};
}

// ---------- state ----------
let on = false, starting = false, stream = null, video = null, lander = null, raf = 0, lastT = 0, lastSeen = 0, fps = 0;
let centre = null, origin = null, pinchOn = true, pinched = false, pinchN = 0, keyDown = false, btnDown = false, st = null, lastP = null;
const fx = new Euro(1.0, 10), fy = new Euro(1.0, 10), fz = new Euro(.4, 3);
let cursor = null, ui = null, lastHand = null, frames = 0;

// ---------- the 3D cursor: a ball, a ring so it reads at any size, and a line down to the floor for depth ----------
function makeCursor() {
  const {THREE} = app(), g = new THREE.Group(), over = o => ({color: '#ff9d00', transparent: true, depthTest: false, depthWrite: false, ...o});
  const ball = new THREE.Mesh(new THREE.SphereGeometry(1, 20, 14), new THREE.MeshBasicMaterial(over({})));
  const ring = new THREE.Mesh(new THREE.RingGeometry(2.2, 2.6, 40), new THREE.MeshBasicMaterial(over({opacity: .8, side: THREE.DoubleSide})));
  const drop = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(0, 0, -1)]), new THREE.LineBasicMaterial(over({opacity: .7})));
  const foot = new THREE.Mesh(new THREE.CircleGeometry(2.2, 32), new THREE.MeshBasicMaterial(over({opacity: .35, side: THREE.DoubleSide})));
  for (const m of [ball, ring, drop, foot]) m.renderOrder = 6;
  g.add(ball, ring, drop, foot); g.visible = false; app().scene.add(g);
  return {g, ball, ring, drop, foot};
}
function placeCursor(p, drawing) {
  const {cam, color} = app(), c = cursor, r = p.distanceTo(cam.position) * .006; // about the same size on screen at any zoom
  c.g.visible = true; c.g.position.copy(p);
  c.ball.scale.setScalar(r); c.ring.scale.setScalar(r); c.ring.quaternion.copy(cam.quaternion);
  c.drop.scale.set(1, 1, p.z || 1e-6); c.foot.scale.setScalar(r); c.foot.position.set(0, 0, -p.z); // the floor is at z = 0
  const col = drawing ? (color() === 'ink' ? getComputedStyle(document.body).color : color()) : '#ff9d00';
  for (const m of [c.ball, c.ring, c.drop, c.foot]) m.material.color.set(col);
}

// ---------- where the hand is -> where the cursor is ----------
// The hand's travel from the centre you set is laid over the scene as you see it: right is right, up is up,
// and pushing towards the screen goes deeper into the scene.
function toScene(hp) {
  const {THREE, cam, view, work} = app(), q = cam.quaternion, V = (x, y, z) => new THREE.Vector3(x, y, z);
  const gain = 2 * view().r * Math.tan(cam.fov * Math.PI / 360) / REACH;
  const p = origin.clone()
    .addScaledVector(V(1, 0, 0).applyQuaternion(q), -(hp.x - centre.x) * gain)  // the picture is a mirror: your right is its left
    .addScaledVector(V(0, 1, 0).applyQuaternion(q), -(hp.y - centre.y) * gain)
    .addScaledVector(V(0, 0, -1).applyQuaternion(q), (centre.z - hp.z) * gain);
  const w = work(); if (w) p.addScaledVector(w.n, w.k - w.n.dot(p)); // "Draw on" a plane is active: stay on it, so depth wobble disappears
  return p;
}
function setCentre(hp = lastHand) {
  if (!hp) { say('Show your hand to the camera first.'); return; }
  centre = {x: hp.x, y: hp.y, z: hp.z}; origin = app().view().t.clone(); fx.reset(); fy.reset(); fz.reset();
  say('Centre set. Your hand here is the middle of the view.');
}

// ---------- strokes go through the app's own stroke path, so undo, save and the move tool treat them like any line ----------
function penDown(p) {
  const {color, meshFor, ink} = app(); st = {c: color(), s: [[]]}; meshFor(st); ink.add(st.g); lastP = null; penMove(p);
}
function penMove(p) {
  const {off, size, meshFor, draw} = app();
  if (lastP && p.distanceTo(lastP) < .0012) return;
  st.s[0].push(p.x - off.x, p.y - off.y, p.z - off.z, size() / 2000); lastP = p.clone(); meshFor(st, 0); draw();
}
function penUp(cancel) {
  if (!st) return; const {ink, meshFor, show, did, draw} = app(), k = st; st = null; ink.remove(k.g);
  if (!cancel && k.s[0].length > 4) { k.s = k.s.map(g => g.map(v => +v.toFixed(5))); meshFor(k); show(k); did({add: [k]}); }
  else { k.g.traverse(o => o.geometry?.dispose()); draw(); }
}

// ---------- one camera frame ----------
// res: what the hand tracker found ({landmarks, worldLandmarks}), t: time in ms. Kept separate so it can be tested with made-up hands.
function onResult(res, t) {
  frames++; const dt = lastT ? (t - lastT) / 1000 : 0; lastT = t; if (dt > 0) fps += (1 / dt - fps) * .1;
  const lm = res?.landmarks?.[0], wl = res?.worldLandmarks?.[0], hp = lm && wl ? handPoint(lm, wl, video?.videoWidth || 640, video?.videoHeight || 480) : null;
  paintPreview(lm, hp);
  if (!hp) {
    if (t - lastSeen > 350) { lastHand = null; if (st) penUp(); if (cursor.g.visible) { cursor.g.visible = false; app().draw(); } status('Show your hand to the camera.'); pinched = false; }
    return;
  }
  lastSeen = t;
  const s = {x: fx.next(hp.x, dt), y: fy.next(hp.y, dt), z: fz.next(hp.z, dt)}; lastHand = s;
  if (!centre) setCentre(s);
  // pinch, with two thresholds and a two-frame wait so it does not flicker
  const want = pinched ? hp.pinch < PINCH_OFF : hp.pinch < PINCH_ON; pinchN = want === pinched ? 0 : pinchN + 1; if (pinchN >= 2) { pinched = want; pinchN = 0; }
  const down = keyDown || btnDown || (pinchOn && pinched), p = toScene(s);
  if (down && !st) penDown(p); else if (down) penMove(p); else if (st) penUp();
  placeCursor(p, down); app().draw();
  const mm = v => String(Math.round(v * 1000)).replace('-', '−');
  status(`${down ? 'Drawing' : 'Tracking'} · X ${mm(p.x)}  Y ${mm(p.y)}  Z ${mm(p.z)} mm · ${Math.round(fps)} fps`);
}
function loop() {
  if (!on) return;
  if (video.readyState >= 2 && !document.hidden) { const t = performance.now(); let res = null; try { res = lander.detectForVideo(video, t); } catch (e) { console.warn('pencam', e); } onResult(res, t); }
  raf = video.requestVideoFrameCallback ? video.requestVideoFrameCallback(loop) : requestAnimationFrame(loop);
}

// ---------- the small camera panel ----------
const BONES = [[0, 1], [1, 2], [2, 3], [3, 4], [0, 5], [5, 6], [6, 7], [7, 8], [5, 9], [9, 10], [10, 11], [11, 12], [9, 13], [13, 14], [14, 15], [15, 16], [13, 17], [17, 18], [18, 19], [19, 20], [0, 17]];
function buildUI() {
  const css = document.createElement('style'); css.textContent = `
#pencam{position:fixed;left:12px;top:176px;width:212px;flex-direction:column;gap:6px;padding:6px}
#pencam .pic{position:relative;border-radius:12px;overflow:hidden;background:#000;aspect-ratio:4/3}
#pencam video,#pencam canvas{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;transform:scaleX(-1)}
#pencam p{margin:0 4px;font-size:13px;color:var(--mute);font-variant-numeric:tabular-nums;min-height:2.7em}
#pencam .r{display:flex;gap:4px}#pencam .r button{flex:1;font-size:14px;padding:0 8px;background:var(--bg)}
#pencam .r button[aria-pressed=true]{background:var(--on);color:var(--onink)}
#pencam #pcHold{height:52px;font-weight:700;touch-action:none}#pencam #pcHold.down{background:var(--on);color:var(--onink)}
@media(max-width:560px){#pencam{width:156px}#pencam .r button{font-size:13px;padding:0 4px;white-space:normal;line-height:1.1}}
@media(max-height:620px){#pencam{top:72px;left:180px}}`;
  document.head.append(css);
  const el = document.createElement('div'); el.id = 'pencam'; el.className = 'grp'; el.hidden = true;
  el.innerHTML = `<div class="pic"><video playsinline muted autoplay aria-label="Camera preview"></video><canvas width="320" height="240"></canvas></div>
<p id="pcStat" role="status">Starting the camera…</p>
<div class="r"><button id="pcHold" aria-label="Hold to draw">Hold to draw</button></div>
<div class="r"><button id="pcCentre">Set centre</button><button id="pcPinch" aria-pressed="true">Pinch draws</button></div>
<div class="r"><button id="pcOff">Turn camera off</button></div>`;
  (document.getElementById('plot') ?? document.body.firstElementChild).before(el); // early in the page, so menus open on top of it
  const hold = el.querySelector('#pcHold'), set = v => { btnDown = v; hold.classList.toggle('down', v); };
  hold.addEventListener('pointerdown', e => { e.preventDefault(); try { hold.setPointerCapture(e.pointerId); } catch {} set(true); });
  for (const t of ['pointerup', 'pointercancel']) hold.addEventListener(t, () => set(false));
  el.querySelector('#pcCentre').onclick = () => setCentre();
  el.querySelector('#pcPinch').onclick = e => { pinchOn = !pinchOn; e.currentTarget.setAttribute('aria-pressed', pinchOn); say(pinchOn ? 'Pinch thumb and finger together to draw.' : 'Pinch is off. Hold Space or the Draw button to draw. Use this when you are holding a real pen.'); };
  el.querySelector('#pcOff').onclick = stop;
  return {el, video: el.querySelector('video'), cv: el.querySelector('canvas'), stat: el.querySelector('#pcStat')};
}
const status = s => { if (ui.stat.textContent !== s) ui.stat.textContent = s; };
const say = s => app().hint(s, 6000);
function paintPreview(lm, hp) {
  const g = ui.cv.getContext('2d'), W = ui.cv.width, H = ui.cv.height; g.clearRect(0, 0, W, H); if (!lm) return;
  g.lineWidth = 2; g.strokeStyle = 'rgba(255,255,255,.75)'; g.beginPath();
  for (const [a, b] of BONES) { g.moveTo(lm[a].x * W, lm[a].y * H); g.lineTo(lm[b].x * W, lm[b].y * H); } g.stroke();
  if (hp) { g.fillStyle = st ? '#0a5cff' : '#ff9d00'; g.beginPath(); g.arc(hp.u * W, hp.v * H, 7, 0, 7); g.fill(); g.lineWidth = 2; g.strokeStyle = '#fff'; g.stroke(); }
}

// ---------- on and off ----------
async function loadLander() {
  const {FilesetResolver, HandLandmarker} = await import(MP + '/vision_bundle.mjs'), files = await FilesetResolver.forVisionTasks(MP + '/wasm');
  const make = delegate => HandLandmarker.createFromOptions(files, {baseOptions: {modelAssetPath: MODEL, delegate}, runningMode: 'VIDEO', numHands: 1});
  try { return await make('GPU'); } catch (e) { console.warn('pencam: GPU tracker failed, using CPU', e); return await make('CPU'); }
}
// opts.stream: use this video stream instead of the camera (for tests)
export async function start(opts = {}) {
  if (on || starting) return; starting = true;
  ui ??= buildUI(); cursor ??= makeCursor(); video = ui.video; ui.el.hidden = false; setBtn(true); status('Starting the camera…');
  try {
    if (!opts.stream && !navigator.mediaDevices?.getUserMedia) throw Object.assign(Error('no camera'), {name: 'NotSupportedError'});
    stream = opts.stream ?? await navigator.mediaDevices.getUserMedia({audio: false, video: {facingMode: 'user', width: {ideal: 640}, height: {ideal: 480}, frameRate: {ideal: 30}}});
    video.srcObject = stream; await video.play();
    status('Loading the hand tracker (about 8 MB, once)…'); lander ??= await loadLander();
    on = true; lastT = 0; lastSeen = 0; centre = null; fx.reset(); fy.reset(); fz.reset();
    status('Show your hand to the camera.'); say('Pen in the air is on. Pinch thumb and finger to draw, or hold Space.'); loop();
  } catch (e) {
    console.warn('pencam', e); stop();
    say(e.name === 'NotAllowedError' ? 'The camera was not allowed. Allow it for this page, then try again.' : e.name === 'NotFoundError' || e.name === 'NotSupportedError' ? 'No camera was found on this device.' : 'Pen in the air could not start. Check your connection and try again.');
  } finally { starting = false; }
}
export function stop() {
  on = false; if (st) penUp(); keyDown = btnDown = pinched = false;
  if (video?.cancelVideoFrameCallback && raf) try { video.cancelVideoFrameCallback(raf); } catch {} cancelAnimationFrame(raf);
  stream?.getTracks().forEach(t => t.stop()); stream = null; if (video) video.srcObject = null;
  if (ui) ui.el.hidden = true; if (cursor) cursor.g.visible = false; setBtn(false); app()?.draw();
}
let btn; const setBtn = v => btn?.setAttribute('aria-pressed', v);

// Space draws while it is held. C sets the centre.
addEventListener('keydown', e => { if (!on || e.target.tagName === 'INPUT') return; if (e.code === 'Space') { e.preventDefault(); keyDown = true; } else if (e.key === 'c' || e.key === 'C') setCentre(); });
addEventListener('keyup', e => { if (e.code === 'Space') keyDown = false; });
addEventListener('blur', () => { keyDown = false; });

// The one entry point: a button in the "..." menu, added here so the page itself needs no changes.
btn = document.createElement('button'); btn.id = 'pencamBtn'; btn.setAttribute('aria-pressed', 'false'); btn.textContent = 'Pen in the air (experiment)';
btn.onclick = () => { $('moreM').hidden = true; $('more').setAttribute('aria-expanded', false); on || starting ? stop() : start(); };
($('finger') ?? $('moreM').lastElementChild).after(btn);

window.pencam = {start, stop, handPoint, test: {onResult, state: () => ({on, centre, origin: origin?.toArray(), pinched, keyDown, btnDown, pinchOn, frames, pts: st ? st.s[0].length / 4 : 0, drawing: !!st, cursor: cursor?.g.visible ? cursor.g.position.toArray() : null})}};
