import * as THREE from 'three';
import {toCreasedNormals} from 'three/addons/utils/BufferGeometryUtils.js';
import {MeshBVH, acceleratedRaycast} from 'bvh';

// World units are metres, Z is up (same as the arm's URDF).
const $ = id => document.getElementById(id), V = (x, y, z) => new THREE.Vector3(x, y, z);
const css = n => { const e = document.createElement('i'); e.style.color = `var(--${n})`; document.body.append(e); const c = getComputedStyle(e).color; e.remove(); return new THREE.Color(c); };
const canvas = $('c');
const renderer = new THREE.WebGLRenderer({canvas, antialias: true});
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
const scene = new THREE.Scene(), cam = new THREE.PerspectiveCamera(35, 1, .005, 20);
cam.up.set(0, 0, 1);
scene.add(new THREE.HemisphereLight(0xffffff, 0x9aa3ad, 2.2), cam);
const sun = new THREE.DirectionalLight(0xffffff, 1.8); sun.position.set(-.5, .8, 1); cam.add(sun);
const model = new THREE.Group(), ink = new THREE.Group(); scene.add(model, ink);
const floor = new THREE.GridHelper(1, 20); floor.rotation.x = Math.PI / 2; floor.position.z = -.003; scene.add(floor);
const plane = new THREE.GridHelper(.6, 24); plane.material.transparent = true; plane.material.opacity = .55;
const planeBox = new THREE.Group(); plane.rotation.x = Math.PI / 2; planeBox.add(plane); planeBox.visible = false; scene.add(planeBox);

// ---------- state ----------
const COL = [['ink', 'Black or white'], ['#0a5cff', 'Blue'], ['#e6261f', 'Red'], ['#00a05a', 'Green'], ['#c026d3', 'Magenta']];
let tool = 'pen', mode = 'arm', color = '#0a5cff', armMode = 0, fingerDraw = false;
let view = {t: V(.15, 0, .12), az: -.9, el: .4, r: .85}, anchor = view.t.clone();
let strokes = [], undoS = [], redoS = [], modelName = 'SO-101', home = null;

// ---------- drawing the frame, only when something changed ----------
let queued = false;
function draw() { if (!queued) { queued = true; requestAnimationFrame(() => { queued = false; place(); renderer.render(scene, cam); }); } }
function place() {
  const {t, az, el, r} = view, c = Math.cos(el);
  cam.position.set(t.x + r * c * Math.cos(az), t.y + r * c * Math.sin(az), t.z + r * Math.sin(el));
  cam.lookAt(t); cam.updateMatrixWorld();
  planeBox.position.copy(anchor); planeBox.quaternion.copy(cam.quaternion);
  planeBox.visible = mode === 'air' && tool !== 'erase';
}
function resize() {
  const w = innerWidth, h = innerHeight; renderer.setSize(w, h, false);
  cam.aspect = w / h; cam.fov = w < h ? 50 : 35; cam.updateProjectionMatrix(); draw();
}
addEventListener('resize', resize);
function theme() {
  scene.background = css('bg');
  const g = css('grid');
  for (const x of [floor, plane]) { const a = x.geometry.attributes.color; for (let i = 0; i < a.count; i++) a.setXYZ(i, g.r, g.g, g.b); a.needsUpdate = true; }
  mats.ink?.color.copy(css('ink')); draw();
}
matchMedia('(prefers-color-scheme:dark)').addEventListener('change', theme);
new MutationObserver(theme).observe(document.documentElement, {attributeFilter: ['data-theme']});

// ---------- ink ----------
const mats = {};
const mat = c => mats[c] ??= new THREE.MeshLambertMaterial({color: c === 'ink' ? css('ink') : c});
const SIDES = 8;
function tube(p) { // p: flat [x,y,z,radius,...] -> round tube with round ends
  const n = p.length / 4, P = [], pos = [], nor = [], idx = [];
  for (let i = 0; i < n; i++) P.push([V(p[i * 4], p[i * 4 + 1], p[i * 4 + 2]), p[i * 4 + 3]]);
  const tan = i => { const a = P[Math.max(0, i - 1)][0], b = P[Math.min(n - 1, i + 1)][0], d = b.clone().sub(a); return d.lengthSq() > 1e-14 ? d.normalize() : V(0, 0, 1); };
  let t = tan(0), u = Math.abs(t.z) < .9 ? V(0, 0, 1) : V(1, 0, 0); u.cross(t).normalize();
  const ring = (c, r, along, t, u) => { // along: -1..1, where on the end cap
    const w = V().crossVectors(t, u), k = Math.sqrt(Math.max(0, 1 - along * along));
    for (let s = 0; s < SIDES; s++) { const a = s / SIDES * 2 * Math.PI, d = u.clone().multiplyScalar(Math.cos(a) * k).addScaledVector(w, Math.sin(a) * k).addScaledVector(t, along);
      nor.push(d.x, d.y, d.z); pos.push(c.x + d.x * r, c.y + d.y * r, c.z + d.z * r); } };
  for (let i = 0; i < n; i++) {
    const nt = tan(i); u.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(t, nt)); t = nt;
    if (!i) for (const a of [-1, -.7]) ring(P[0][0], P[0][1], a, t, u);
    ring(P[i][0], P[i][1], 0, t, u);
    if (i === n - 1) for (const a of [.7, 1]) ring(P[i][0], P[i][1], a, t, u);
  }
  for (let r = 0; r < pos.length / 3 / SIDES - 1; r++) for (let s = 0; s < SIDES; s++) {
    const a = r * SIDES + s, b = r * SIDES + (s + 1) % SIDES; idx.push(a, b, a + SIDES, b, b + SIDES, a + SIDES); }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3)); g.setIndex(idx);
  return g;
}
function meshFor(s, from = 0) { // (re)build tubes from piece number `from` on
  s.g ??= new THREE.Group();
  while (s.g.children.length > from) { const m = s.g.children.at(-1); m.geometry.dispose(); s.g.remove(m); }
  for (let i = from; i < s.s.length; i++) if (s.s[i].length) s.g.add(new THREE.Mesh(tube(s.s[i]), mat(s.c)));
  return s;
}
const show = s => { strokes.push(s); ink.add(s.g); }, hide = s => { strokes.splice(strokes.indexOf(s), 1); ink.remove(s.g); };
function did(op) { undoS.push(op); redoS = []; sync(); }
function undo() { const o = undoS.pop(); if (!o) return; o.add?.forEach(hide); o.del?.forEach(show); redoS.push(o); sync(); }
function redo() { const o = redoS.pop(); if (!o) return; o.del?.forEach(hide); o.add?.forEach(show); undoS.push(o); sync(); }
function sync() { $('undo').disabled = !undoS.length; $('redo').disabled = !redoS.length; $('clear').disabled = !strokes.length; draw(); save(); }

// ---------- from the screen into 3D ----------
const ray = new THREE.Raycaster(); ray.firstHitOnly = true;
const aim = (x, y) => ray.setFromCamera({x: x / innerWidth * 2 - 1, y: 1 - y / innerHeight * 2}, cam);
function onArm(x, y) {
  if (armMode === 2) return null;
  aim(x, y); const h = ray.intersectObjects(model.children, false)[0]; if (!h) return null;
  const n = h.face.normal.clone(); if (n.dot(ray.ray.direction) > 0) n.negate();
  return {p: h.point, n};
}
const flat = new THREE.Plane();
function onPlane(x, y, through) {
  aim(x, y); flat.setFromNormalAndCoplanarPoint(cam.getWorldDirection(V()), through);
  return ray.ray.intersectPlane(flat, V());
}
const pxSize = p => 2 * p.distanceTo(cam.position) * Math.tan(cam.fov * Math.PI / 360) / innerHeight;

// ---------- one stroke ----------
let cur = null;
function begin(x, y, pr) {
  closeMenus(); hint('');
  cam.updateMatrixWorld();
  if (tool === 'erase') { cur = {erase: [], x, y}; wipe(x, y); return; }
  cur = {st: {c: color, s: [[]]}, x, y, last: anchor.clone(), wasOn: null, raw: [x, y, pr]};
  meshFor(cur.st); ink.add(cur.st.g); point(x, y, pr);
}
function point(x, y, pr) {
  const base = +$('size').value / 2000, r = base * (.45 + 1.1 * pr);
  let p, on = false;
  if (mode === 'arm') { const h = onArm(x, y); if (h) { on = true; p = h.p.addScaledVector(h.n, r * .5); } }
  p ??= onPlane(x, y, mode === 'air' ? anchor : cur.last); if (!p) return;
  const segs = cur.st.s; let seg = segs.at(-1);
  if (tool === 'line') {
    if (!seg.length) seg.push(p.x, p.y, p.z, base); else seg.splice(4, 4, p.x, p.y, p.z, base);
  } else {
    // Sliding off one part onto another behind it: start a new piece instead of a line through space.
    if (seg.length && (on || cur.wasOn)) { const jump = p.distanceTo(cur.last), px = Math.hypot(x - cur.x, y - cur.y) * pxSize(p); if (jump > .006 && jump > px * 5) segs.push(seg = []); }
    seg.push(p.x, p.y, p.z, r);
  }
  cur.last.copy(p); cur.wasOn = on; cur.x = x; cur.y = y; cur.dirty = true;
}
function move(x, y, pr) {
  if (cur.erase) { const n = Math.ceil(Math.hypot(x - cur.x, y - cur.y) / 8); for (let i = 1; i <= n; i++) wipe(cur.x + (x - cur.x) * i / n, cur.y + (y - cur.y) * i / n); cur.x = x; cur.y = y; return; }
  cur.raw = [x, y, pr];
  if (tool === 'pen') { x = cur.x + (x - cur.x) * .55; y = cur.y + (y - cur.y) * .55; if (Math.hypot(x - cur.x, y - cur.y) < 1.2) return; }
  point(x, y, pr);
}
function flush() { if (cur?.dirty) { meshFor(cur.st, Math.max(0, cur.st.g.children.length - 1)); cur.dirty = false; draw(); } }
function end(cancel) {
  if (!cur) return; const k = cur;
  if (k.erase) { cur = null; if (k.erase.length) did({del: k.erase}); return; }
  if (!cancel && tool === 'pen' && Math.hypot(k.raw[0] - k.x, k.raw[1] - k.y) > 1) point(...k.raw);
  cur = null; ink.remove(k.st.g);
  if (!cancel && k.st.s[0].length) { const long = k.st.s.filter(s => s.length > 4); /* drop stray dots left where a stroke changed depth */ k.st.s = (long.length ? long : k.st.s.slice(0, 1)).map(s => s.map(v => +v.toFixed(5))); meshFor(k.st); show(k.st); did({add: [k.st]}); } else draw();
}
function wipe(x, y) {
  const a = V(), b = V(), R = 12, scr = (v, s, i) => { v.set(s[i], s[i + 1], s[i + 2]).project(cam); v.x = (v.x + 1) / 2 * innerWidth; v.y = (1 - v.y) / 2 * innerHeight; };
  for (const s of [...strokes]) if (s.s.some(g => { for (let i = 0; i < g.length; i += 4) { scr(a, g, i); scr(b, g, Math.min(i + 4, g.length - 4));
    const dx = b.x - a.x, dy = b.y - a.y, k = Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / (dx * dx + dy * dy || 1)));
    if (Math.hypot(a.x + dx * k - x, a.y + dy * k - y) < R) return true; } })) { hide(s); cur.erase.push(s); draw(); }
}

// ---------- Pencil draws, fingers move the view ----------
let drawing = null, orbit = null, tap = null, penAt = 0; const touches = new Map();
function turn(dx, dy) { view.az -= dx * .007; view.el = Math.max(-1.55, Math.min(1.55, view.el + dy * .007)); draw(); }
function pan(dx, dy) {
  const k = pxSize(view.t), m = V(1, 0, 0).applyQuaternion(cam.quaternion).multiplyScalar(-dx * k).add(V(0, 1, 0).applyQuaternion(cam.quaternion).multiplyScalar(dy * k));
  view.t.add(m); anchor.add(m); draw();
}
const zoom = f => { view.r = Math.max(.08, Math.min(5, view.r * f)); draw(); };
canvas.addEventListener('pointerdown', e => {
  e.preventDefault(); try { canvas.setPointerCapture(e.pointerId); } catch {}
  if (e.pointerType === 'pen') { penAt = Date.now(); if (fingerDraw) setFinger(false); touches.clear(); if (drawing !== null) end(true); drawing = e.pointerId; begin(e.clientX, e.clientY, e.pressure || .5); flush(); return; }
  if (e.pointerType === 'mouse') { if (e.button === 0 && !e.shiftKey) { drawing = e.pointerId; begin(e.clientX, e.clientY, .5); flush(); } else orbit = {id: e.pointerId, pan: e.shiftKey || e.button === 1}; return; }
  if (drawing !== null && !fingerDraw || Date.now() - penAt < 250) return; // palm
  closeMenus();
  touches.set(e.pointerId, {x: e.clientX, y: e.clientY});
  if (touches.size === 1) { tap = {t: Date.now(), moved: 0, n: 1}; if (fingerDraw) { drawing = e.pointerId; begin(e.clientX, e.clientY, .5); flush(); } }
  else { if (tap) tap.n = touches.size; if (drawing !== null) { end(true); drawing = null; } }
});
canvas.addEventListener('pointermove', e => {
  if (e.pointerId === drawing && cur) {
    if (e.pointerType === 'pen') penAt = Date.now();
    const ev = e.getCoalescedEvents?.() ?? []; for (const q of ev.length ? ev : [e]) move(q.clientX, q.clientY, e.pointerType === 'pen' ? q.pressure || .5 : .5);
    flush(); return;
  }
  if (orbit?.id === e.pointerId) { orbit.pan ? pan(e.movementX, e.movementY) : turn(e.movementX, e.movementY); return; }
  const f = touches.get(e.pointerId); if (!f) return;
  const dx = e.clientX - f.x, dy = e.clientY - f.y; if (tap) tap.moved += Math.hypot(dx, dy);
  if (touches.size === 1) { if (!fingerDraw) turn(dx, dy); }
  else if (touches.size === 2) { const o = [...touches].find(([i]) => i !== e.pointerId)[1]; pan(dx / 2, dy / 2); zoom(Math.hypot(f.x - o.x, f.y - o.y) / Math.max(1, Math.hypot(e.clientX - o.x, e.clientY - o.y))); }
  f.x = e.clientX; f.y = e.clientY;
});
const up = e => {
  if (e.pointerId === drawing) { drawing = null; end(e.type === 'pointercancel'); if (e.pointerType === 'pen') penAt = Date.now(); }
  if (orbit?.id === e.pointerId) { orbit = null; save(); }
  if (touches.delete(e.pointerId) && !touches.size) { if (tap?.n === 2 && tap.moved < 14 && Date.now() - tap.t < 300) undo(); tap = null; save(); }
};
for (const t of ['pointerup', 'pointercancel']) canvas.addEventListener(t, up);
canvas.addEventListener('wheel', e => { e.preventDefault(); zoom(Math.exp(e.deltaY * .0015)); save(); }, {passive: false});
canvas.addEventListener('contextmenu', e => e.preventDefault());
for (const t of ['touchstart', 'touchmove', 'gesturestart']) canvas.addEventListener(t, e => e.preventDefault(), {passive: false}); // no Scribble, no page zoom
addEventListener('keydown', e => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); } if (e.key === 'Escape') closeMenus(); });

// ---------- buttons ----------
const press = (box, key, val) => $(box).querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', b.dataset[key] === val));
let hintT; function hint(s, ms) { clearTimeout(hintT); $('msg').textContent = s; if (ms) hintT = setTimeout(() => $('msg').textContent = '', ms); }
function closeMenus() { for (const m of ['view', 'more']) { $(m + 'M').hidden = true; $(m).setAttribute('aria-expanded', false); } }
for (const m of ['view', 'more']) $(m).onclick = () => { const was = $(m + 'M').hidden; closeMenus(); $(m + 'M').hidden = !was; $(m).setAttribute('aria-expanded', was); };
$('tools').onclick = e => { const b = e.target.closest('button'); if (b) { tool = b.dataset.t; press('tools', 't', tool); setMode(mode); } };
function setMode(m) { mode = m; press('modes', 'm', m); $('dep').hidden = m !== 'air' || tool === 'erase'; draw(); }
function recentre() { anchor.copy(view.t); $('depth').value = 0; dv = 0; }
$('modes').onclick = e => { const b = e.target.closest('button'); if (!b) return; if (b.dataset.m === 'air' && mode !== 'air') { recentre(); hint('You draw on the grid. Slide it nearer or farther, or turn the view to tilt it.', 6000); } setMode(b.dataset.m); };
let dv = 0; $('depth').oninput = e => { const v = +e.target.value; anchor.addScaledVector(cam.getWorldDirection(V()), -(v - dv) * .002); dv = v; draw(); };
$('cols').innerHTML = COL.map(([c, n]) => `<button data-c="${c}" aria-label="${n}" aria-pressed="${c === color}"><i style="--k:${c === 'ink' ? 'var(--ink)' : c}"></i></button>`).join('');
$('cols').onclick = e => { const b = e.target.closest('button'); if (!b) return; color = b.dataset.c; press('cols', 'c', color); if (tool === 'erase') { tool = 'pen'; press('tools', 't', tool); setMode(mode); } };
$('undo').onclick = undo; $('redo').onclick = redo;
$('clear').onclick = () => { closeMenus(); if (strokes.length) { const d = [...strokes]; d.forEach(hide); did({del: d}); hint('Cleared. Undo brings it back.', 4000); } };
function setArm(n) { armMode = n; $('arm').textContent = 'Arm: ' + ['solid', 'see-through', 'hidden'][n]; model.visible = n < 2;
  model.traverse(o => { if (o.isMesh) { const m = o.material; m.transparent = n === 1; m.opacity = n === 1 ? .22 : 1; m.depthWrite = n !== 1; m.needsUpdate = true; } }); draw(); }
$('arm').onclick = () => { setArm((armMode + 1) % 3); save(); };
$('viewM').onclick = e => { const b = e.target.closest('button'); if (!b) return; const [a, l] = b.dataset.v.split(',').map(Number); view = {t: home.t.clone(), r: home.r, az: a, el: l}; recentre(); closeMenus(); draw(); save(); };
function setFinger(v) { fingerDraw = v; $('finger').setAttribute('aria-pressed', v); }
$('finger').onclick = () => { setFinger(!fingerDraw); closeMenus(); hint(fingerDraw ? 'One finger draws. Two fingers move the view.' : 'Fingers move the view. Pencil draws.', 5000); };

// ---------- models ----------
function addMesh(geo, col) {
  geo = toCreasedNormals(geo, .6); geo.boundsTree = new MeshBVH(geo);
  const m = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({color: col, roughness: .6, side: THREE.DoubleSide})); m.raycast = acceleratedRaycast; model.add(m);
}
function wipeModel() { model.traverse(o => o.geometry?.dispose()); model.clear(); }
function frame() {
  const b = new THREE.Box3().setFromObject(model), s = b.getSize(V()).length(); home = {t: b.getCenter(V()), r: s * 2.05};
  floor.position.z = b.min.z - .001; view = {...home, t: home.t.clone(), az: -.9, el: .4}; recentre();
}
const bytes = s => Uint8Array.from(atob(s), c => c.charCodeAt(0)).buffer;
let armData;
async function loadArm() {
  if (!armData) {
    const r = await fetch('arm.json'); if (!r.ok) throw Error(r.status);
    const rd = r.body.getReader(), parts = []; let n = 0;
    for (;;) { const {done, value} = await rd.read(); if (done) break; parts.push(value); n += value.length; $('lp').value = Math.min(1, n / 1562460); }
    armData = JSON.parse(await new Blob(parts).text());
  }
  wipeModel();
  for (const p of armData) {
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(Float32Array.from(new Int16Array(bytes(p.pos)), v => v / 20000), 3));
    g.setIndex(new THREE.BufferAttribute(new Uint16Array(bytes(p.idx)), 1)); addMesh(g, p.servo ? 0x33383d : 0xffc814);
  }
  modelName = 'SO-101';
}
async function loadFile(name, buf) {
  const ext = name.split('.').pop().toLowerCase(), geos = [];
  const A = 'three/addons/loaders/';
  if (ext === 'stl') geos.push(new (await import(A + 'STLLoader.js')).STLLoader().parse(buf));
  else if (ext === 'obj' || ext === 'glb') {
    const o = ext === 'obj' ? new (await import(A + 'OBJLoader.js')).OBJLoader().parse(new TextDecoder().decode(buf)) : (await new (await import(A + 'GLTFLoader.js')).GLTFLoader().parseAsync(buf, '')).scene;
    o.rotation.x = Math.PI / 2; o.updateMatrixWorld(true); // these are Y-up
    o.traverse(m => { if (m.isMesh) geos.push(m.geometry.clone().applyMatrix4(m.matrixWorld)); });
  } else throw Error(/^ste?p$/.test(ext) ? 'STEP files don’t open here. Export the part as STL first.' : 'That file type doesn’t open here. Use STL, OBJ or GLB.');
  const box = new THREE.Box3();
  const clean = geos.map(g => { const q = new THREE.BufferGeometry(); q.setAttribute('position', new THREE.Float32BufferAttribute(Float32Array.from({length: g.attributes.position.count * 3}, (_, i) => g.attributes.position.getComponent(i / 3 | 0, i % 3)), 3)); if (g.index) q.setIndex(g.index.clone()); q.computeBoundingBox(); box.union(q.boundingBox); return q; });
  const size = box.getSize(V()).length(); if (!(size > 0)) throw Error('That file has no 3D shape in it.');
  let k = size > 3 ? .001 : 1; if (size * k > 3 || size * k < .01) k = .3 / size; // millimetres, or fit to view
  const c = box.getCenter(V());
  wipeModel(); for (const g of clean) addMesh(g.translate(-c.x, -c.y, -box.min.z).scale(k, k, k), 0xffc814);
  modelName = name;
}
async function use(job, resetView = true) {
  await job(); $('name').textContent = modelName; $('back').hidden = modelName === 'SO-101';
  strokes.forEach(s => ink.remove(s.g)); strokes = []; undoS = []; redoS = [];
  frame(); const d = await db('get', 'doc:' + modelName);
  if (d) { for (const s of d.strokes) show(meshFor({c: s.c, s: s.s})); if (d.view) { view = {...d.view, t: V(...d.view.t)}; recentre(); } armMode = d.arm ?? 0; }
  setArm(armMode); sync();
}
$('open').onclick = () => { closeMenus(); $('file').click(); };
$('file').onchange = async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return; hint('Opening ' + f.name);
  try { await saveNow(); const buf = await f.arrayBuffer(); await use(() => loadFile(f.name, buf)); db('put', 'model', {name: f.name, buf}); hint('Opened ' + f.name, 3000); }
  catch (x) { hint(x.message || 'That file could not be opened.', 7000); }
};
$('back').onclick = async () => { closeMenus(); await saveNow(); await use(loadArm); db('put', 'model', null); };

// ---------- remembers the drawing in this browser ----------
let dbp; const idb = () => dbp ??= new Promise((ok, no) => { const r = indexedDB.open('so101-sketch', 1); r.onupgradeneeded = () => r.result.createObjectStore('k'); r.onsuccess = () => ok(r.result); r.onerror = no; });
async function db(op, key, val) { try { const s = (await idb()).transaction('k', op === 'get' ? 'readonly' : 'readwrite').objectStore('k'), q = op === 'get' ? s.get(key) : s.put(val, key); return await new Promise((ok, no) => { q.onsuccess = () => ok(q.result); q.onerror = no; }); } catch { return null; } }
let saveT; const save = () => { clearTimeout(saveT); saveT = setTimeout(saveNow, 400); };
const saveNow = () => { clearTimeout(saveT); if (home) return db('put', 'doc:' + modelName, {strokes: strokes.map(s => ({c: s.c, s: s.s})), arm: armMode, view: {...view, t: view.t.toArray()}}); };
addEventListener('pagehide', saveNow); document.addEventListener('visibilitychange', () => { if (document.hidden) saveNow(); });

// ---------- saving files ----------
(async () => {
  const dl = await window.claude?.use?.('downloads'); if (!dl) return; $('glb').hidden = $('png').hidden = false;
  const put = async (filename, data) => { try { await dl.save({filename, data}); } catch { hint('Not saved.', 3000); } };
  $('png').onclick = () => { closeMenus(); place(); planeBox.visible = false; renderer.render(scene, cam); canvas.toBlob(b => put('arm-sketch.png', b)); draw(); };
  $('glb').onclick = async () => { closeMenus(); const {GLTFExporter} = await import('three/addons/exporters/GLTFExporter.js');
    const root = new THREE.Group(); root.rotation.x = -Math.PI / 2; if (armMode < 2) root.add(model.clone()); root.add(ink.clone()); root.updateMatrixWorld(true);
    put('arm-sketch.glb', new Blob([await new GLTFExporter().parseAsync(root, {binary: true})], {type: 'model/gltf-binary'})); };
})();

// ---------- start ----------
mat('ink'); theme(); resize();
try {
  const m = await db('get', 'model');
  try { await use(m ? () => loadFile(m.name, m.buf) : loadArm); } catch (x) { if (!m) throw x; await use(loadArm); }
  $('load').remove();
  if (!strokes.length) hint('Draw with your Pencil. One finger turns the arm, two fingers move and zoom.');
} catch { $('lt').textContent = 'The arm did not load. Reload the page to try again.'; $('lp').remove(); }
