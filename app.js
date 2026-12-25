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
const axes = new THREE.Group(), planes3 = new THREE.Group(), marks = new THREE.Group(); scene.add(axes, planes3, marks);

// ---------- state ----------
const COL = [['ink', 'Black or white'], ['#0a5cff', 'Blue'], ['#e6261f', 'Red'], ['#00a05a', 'Green'], ['#c026d3', 'Magenta']];
let tool = 'pen', mode = 'arm', color = '#0a5cff', armMode = 0, fingerDraw = false;
let view = {t: V(.15, 0, .12), az: -.9, el: .4, r: .85}, anchor = view.t.clone();
let strokes = [], undoS = [], redoS = [], modelName = 'SO-101', home = null;
let planes = [], planeN = 0, axesOn = true, step = .05, sel = [];
let msel = 'model'; // what the move tool has hold of: the model, or one line
let work = null;    // the plane you chose to draw on, if any: every line lands on it
let fromLine = false; // waiting for a tap on a line, to make the plane that runs through it
const off = V(0, 0, 0); // where the model (and the drawing on it) has been dragged to. Strokes are stored relative to the model.
const inking = () => tool === 'pen' || tool === 'line';
const num = v => String(+v.toFixed(2)).replace('-', '−');

// ---------- drawing the frame, only when something changed ----------
let queued = false;
function draw() { if (!queued) { queued = true; requestAnimationFrame(() => { queued = false; place(); renderer.render(scene, cam); }); } }
function place() {
  const {t, az, el, r} = view, c = Math.cos(el);
  cam.position.set(t.x + r * c * Math.cos(az), t.y + r * c * Math.sin(az), t.z + r * Math.sin(el));
  cam.lookAt(t); cam.updateMatrixWorld();
  planeBox.position.copy(anchor); planeBox.quaternion.copy(cam.quaternion);
  planeBox.visible = mode === 'air' && inking() && !work;
}
function resize() {
  const w = innerWidth, h = innerHeight; renderer.setSize(w, h, false);
  cam.aspect = w / h; cam.fov = w < h ? 50 : 35; cam.updateProjectionMatrix(); scene.traverse(o => o.isSprite && fit(o)); draw();
}
addEventListener('resize', resize);
function theme() {
  scene.background = css('bg');
  const g = css('grid');
  for (const x of [floor, plane]) { const a = x.geometry.attributes.color; for (let i = 0; i < a.count; i++) a.setXYZ(i, g.r, g.g, g.b); a.needsUpdate = true; }
  mats.ink?.color.copy(css('ink')); buildAxes(); draw();
}
matchMedia('(prefers-color-scheme:dark)').addEventListener('change', theme);
new MutationObserver(theme).observe(document.documentElement, {attributeFilter: ['data-theme']});

// ---------- text labels that stay the same size on screen ----------
function fit(s) { const k = 2 * Math.tan(cam.fov * Math.PI / 360) / innerHeight, h = s.userData.px; s.scale.set(h * s.userData.ar * k, h * k, 1); }
function label(text, fg, bg, px = 20) {
  const c = document.createElement('canvas'), g = c.getContext('2d'), F = '700 44px Figtree, system-ui, sans-serif';
  g.font = F; c.width = Math.ceil(g.measureText(text).width) + (bg ? 40 : 8); c.height = 64;
  if (bg) { g.fillStyle = bg; g.beginPath(); g.roundRect ? g.roundRect(0, 0, c.width, 64, 20) : g.rect(0, 0, c.width, 64); g.fill(); }
  g.font = F; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillStyle = fg; g.fillText(text, c.width / 2, 35);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({map: t, sizeAttenuation: false, depthTest: false, transparent: true}));
  s.userData = {px, ar: c.width / 64}; s.renderOrder = 5; fit(s); return s;
}
function trash(g) { g.traverse(o => { o.geometry?.dispose(); o.material?.map?.dispose(); o.material?.dispose(); }); g.clear(); }

// ---------- X, Y, Z axes from the origin, with a tick every step and numbers in mm ----------
const AX = [['X', '#e6261f', V(1, 0, 0), V(0, 1, 0)], ['Y', '#00a05a', V(0, 1, 0), V(1, 0, 0)], ['Z', '#0a5cff', V(0, 0, 1), V(1, 0, 0)]];
function buildAxes() {
  trash(axes); axes.visible = axesOn; if (!home) return;
  const b = new THREE.Box3().setFromObject(model).expandByPoint(V()), raw = Math.max(...b.getSize(V()).toArray()) / 6 * 1000, p10 = 10 ** Math.floor(Math.log10(raw));
  step = [5, 2, 1].find(m => m * p10 <= raw) * p10 / 1000;
  const inkCol = '#' + css('ink').getHexString(), r = step * .014, tl = step * .09, G = .5, big = Math.max(step, .05); // G: how far the floor grid reaches
  AX.forEach(([name, col, d, side], i) => {
    // Fine ticks cover the model; past it the axis carries on to the edge of the floor grid with a tick every 50 mm.
    const flo = i === 2 && b.min.z > -step / 2 ? 0 : Math.floor(b.min.getComponent(i) / step) * step, fhi = Math.ceil(b.max.getComponent(i) / step) * step + step;
    const lo = Math.min(flo, i === 2 ? 0 : -G), hi = Math.max(fhi, G), at = new Map();
    for (let n = Math.ceil(lo / big - 1e-6); n * big < hi - big / 2; n++) at.set(Math.round(n * big * 1e5), n % 2 === 0);
    for (let n = Math.round(flo / step); n * step <= fhi + 1e-9 && n * step < hi - step / 2; n++) at.set(Math.round(n * step * 1e5), n % 2 === 0);
    const solid = new THREE.MeshBasicMaterial({color: col}), ghost = new THREE.MeshBasicMaterial({color: col, transparent: true, opacity: .22, depthTest: false}); // ghost: shows faintly through the model
    const q = new THREE.Quaternion().setFromUnitVectors(V(0, 1, 0), d), pts = [];
    const shaft = new THREE.CylinderGeometry(r, r, hi - lo, 8).applyQuaternion(q).translate(...d.clone().multiplyScalar((lo + hi) / 2).toArray());
    const tip = new THREE.ConeGeometry(r * 3.5, r * 11, 12).applyQuaternion(q).translate(...d.clone().multiplyScalar(hi).toArray());
    for (const g of [shaft, tip]) axes.add(new THREE.Mesh(g, solid), new THREE.Mesh(g, ghost));
    for (const [key, named] of at) { if (!key) continue; const t = d.clone().multiplyScalar(key / 1e5);
      pts.push(t.clone().addScaledVector(side, tl), t.clone().addScaledVector(side, -tl));
      if (named) { const s = label(num(key / 100), inkCol); s.position.copy(t).addScaledVector(side, -tl * 3.4); axes.add(s); } }
    const tg = new THREE.BufferGeometry().setFromPoints(pts);
    axes.add(new THREE.LineSegments(tg, new THREE.LineBasicMaterial({color: col})), new THREE.LineSegments(tg, new THREE.LineBasicMaterial({color: col, transparent: true, opacity: .22, depthTest: false})));
    const s = label(name + ' mm', '#fff', col, 24); s.position.copy(d).multiplyScalar(hi + big * .4); axes.add(s);
  });
}

// ---------- planes from an equation: a·x + b·y + c·z = d, in mm ----------
const PCOL = ['#c026d3', '#f08a00', '#0aa5b5', '#7a5cff'];
function parsePlane(text) {
  const sides = text.toLowerCase().replace(/[\s*·]|mm/g, '').replace(/[−–—]/g, '-').split('='); if (sides.length !== 2 || !sides[0] || !sides[1]) return null;
  const co = {x: 0, y: 0, z: 0, k: 0};
  for (const [i, side] of sides.entries()) for (let at = 0; at < side.length;) {
    const re = /([+-]?)(\d+\.?\d*|\.\d+)?([xyz]?)/y; re.lastIndex = at; const m = re.exec(side);
    if (!m || (!m[2] && !m[3]) || (at && !m[1])) return null;
    co[m[3] || 'k'] += (m[1] === '-' ? -1 : 1) * (m[2] ? +m[2] : 1) * (i ? -1 : 1); at = re.lastIndex;
  }
  return co.x || co.y || co.z ? {a: co.x, b: co.y, c: co.z, d: -co.k} : null;
}
function eqText(q) {
  let s = ''; for (const [v, n] of [[q.a, 'x'], [q.b, 'y'], [q.c, 'z']]) if (v) s += (s ? (v < 0 ? ' − ' : ' + ') : v < 0 ? '−' : '') + (Math.abs(v) === 1 ? '' : num(Math.abs(v))) + n;
  return s + ' = ' + num(q.d);
}
function makePlane(q) {
  const n = V(q.a, q.b, q.c), len = n.length(); n.divideScalar(len);
  return dress({a: q.a, b: q.b, c: q.c, d: q.d, n, k: q.d / len / 1000, col: PCOL[planeN++ % PCOL.length], g: new THREE.Group()}, false);
}
function dress(p, on) { // (re)draw a plane. on: it is the one being drawn on, so it is shown brighter and as wide as the floor
  trash(p.g);
  const b = new THREE.Box3().setFromObject(model), ctr = b.getCenter(V()), S0 = Math.max(4, Math.ceil(b.getSize(V()).length() / step)) * step, S = on ? Math.max(1, S0) : S0;
  p.far = Math.abs(p.k - p.n.dot(ctr)) > S0;
  p.g.position.copy(ctr).addScaledVector(p.n, p.k - p.n.dot(ctr)); p.g.quaternion.setFromUnitVectors(V(0, 0, 1), p.n);
  p.face = new THREE.Mesh(new THREE.PlaneGeometry(S, S), new THREE.MeshBasicMaterial({color: p.col, transparent: true, opacity: on ? .26 : .14, side: THREE.DoubleSide, depthWrite: false}));
  p.face.userData.n = p.n; // the pen sticks to this face, like it does to the model
  const grid = new THREE.GridHelper(S, Math.round(S / step), p.col, p.col); grid.rotation.x = Math.PI / 2; grid.material.transparent = true; grid.material.opacity = on ? .75 : .45; grid.material.depthWrite = false;
  const tag = label((on ? 'Drawing on ' : '') + eqText(p), '#fff', p.col, 24); tag.position.set(S0 / 2, S0 / 2, 0);
  p.g.add(p.face, grid, tag); return p;
}
const ptText = p => `(${p.pt.map(num).join(', ')})`;
function makePoint(pt) { // pt: [x, y, z] in mm. A dot, its numbers, and a thin line down to z = 0 so you can see where it sits
  const col = PCOL[planeN++ % PCOL.length], g = new THREE.Group(), r = step * .06, p = {pt, col, g}; g.position.set(...pt).divideScalar(1000);
  const ball = new THREE.SphereGeometry(r, 16, 12);
  g.add(new THREE.Mesh(ball, new THREE.MeshBasicMaterial({color: col})), new THREE.Mesh(ball, new THREE.MeshBasicMaterial({color: col, transparent: true, opacity: .3, depthTest: false})));
  g.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints([V(0, 0, 0), V(0, 0, -pt[2] / 1000)]), new THREE.LineBasicMaterial({color: col, transparent: true, opacity: .7})));
  const tag = label(ptText(p), '#fff', col, 22); tag.center.set(.5, -.7); g.add(tag); return p;
}
const showP = p => { planes.push(p); planes3.add(p.g); }, hideP = p => { if (p === work) { work = null; dress(p, false); } planes.splice(planes.indexOf(p), 1); planes3.remove(p.g); };
function listPlanes() { // `planes` holds the points too (they have .pt)
  const X = '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>';
  const row = (p, i, text, extra = '') => `<div class="row"><i style="--k:${p.col}"></i><span>${text}</span>${extra}<button data-x="${i}" aria-label="Remove ${text}">${X}</button></div>`;
  $('plist').innerHTML = planes.map((p, i) => p.pt ? '' : row(p, i, eqText(p), `<button class="on" data-w="${i}" aria-pressed="${p === work}" aria-label="Draw only on the plane ${eqText(p)}">Draw on</button>`)).join('');
  $('ptlist').innerHTML = planes.map((p, i) => p.pt ? row(p, i, ptText(p)) : '').join('');
  $('lock').hidden = !work; $('lock').textContent = work ? `Drawing on ${eqText(work)} · tap to stop` : '';
}
function planeFrom(x, y, R) { // the upright plane through the line you tap. A line that is itself upright gets the plane that faces you
  const s = strokeAt(x, y, R); if (!s) { hint('Tap right on a line.', 4000); return; }
  const f = s.s[0], l = s.s.at(-1), o = V(...(s.o ?? ZERO)).add(off), e0 = V(f[0], f[1], f[2]).add(o), u = V(l.at(-4), l.at(-3), l.at(-2)).add(o).sub(e0);
  if (u.length() < 1e-4) { hint('That one is a dot. Tap a line.', 4000); return; }
  let n = V().crossVectors(u.normalize(), V(0, 0, 1)); if (n.length() < .05) { n = cam.getWorldDirection(V()); n.z = 0; }
  const big = n.toArray().reduce((m, v) => Math.abs(v) > Math.abs(m) ? v : m); n.divideScalar(big); // biggest number becomes 1, so the equation reads cleanly
  const r = (v, k) => Math.round(v * k) / k || 0, q = {a: r(n.x, 1e4), b: r(n.y, 1e4), c: r(n.z, 1e4)}; q.d = r((q.a * e0.x + q.b * e0.y + q.c * e0.z) * 1000, 100);
  fromLine = false; const p = makePlane(q); showP(p); did({padd: [p]});
  $('planes').click(); $('ptip').className = 'tip'; $('ptip').textContent = `Added ${eqText(p)}, the upright plane through your line.`; hint(`Plane through your line: ${eqText(p)}`, 0, true);
}
function setWork(p, quiet) {
  if (work) dress(work, false); work = p; if (p) dress(p, true);
  if (quiet) return;
  if (p && !inking()) { tool = 'pen'; press('tools', 't', tool); clearSel(); selectM('model'); }
  setMode(mode); listPlanes(); save(); hint(p ? `Every line you draw now lands on ${eqText(p)}.` : 'Drawing normally again.', 5000);
}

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
  s.g ??= new THREE.Group(); if (s.o) s.g.position.set(...s.o);
  while (s.g.children.length > from) { const m = s.g.children.at(-1); m.geometry.dispose(); s.g.remove(m); }
  for (let i = from; i < s.s.length; i++) if (s.s[i].length) s.g.add(new THREE.Mesh(tube(s.s[i]), mat(s.c)));
  return s;
}
const show = s => { strokes.push(s); ink.add(s.g); }, hide = s => { strokes.splice(strokes.indexOf(s), 1); ink.remove(s.g); };
function did(op) { undoS.push(op); redoS = []; sync(); }
function undo() { const o = undoS.pop(); if (!o) return; o.add?.forEach(hide); o.del?.forEach(show); o.padd?.forEach(hideP); o.pdel?.forEach(showP); if (o.mv) { setPos(o.mv.w, o.mv.from); buildAxes(); } redoS.push(o); sync(); }
function redo() { const o = redoS.pop(); if (!o) return; o.del?.forEach(hide); o.add?.forEach(show); o.pdel?.forEach(hideP); o.padd?.forEach(showP); if (o.mv) { setPos(o.mv.w, o.mv.to); buildAxes(); } undoS.push(o); sync(); }
function sync() { $('undo').disabled = !undoS.length; $('redo').disabled = !redoS.length; $('clear').disabled = !strokes.length; clearSel(); if (msel !== 'model') strokes.includes(msel) ? paint(msel, hi) : msel = 'model'; listPlanes(); draw(); save(); }
function setOff(v) { off.copy(v); model.position.copy(off); ink.position.copy(off); marks.position.copy(off); $('home0').hidden = off.lengthSq() < 1e-10; }
const posOf = w => w === 'model' ? off.clone() : V(...(w.o ?? [0, 0, 0]));
function setPos(w, v) { if (w === 'model') setOff(v); else { w.o = v.toArray(); w.g.position.copy(v); } }
const posText = w => { const p = posOf(w), t = `X ${num(p.x * 1000)}, Y ${num(p.y * 1000)}, Z ${num(p.z * 1000)} mm`; return w === 'model' ? `Model at ${t}.` : `Line moved ${t} from where you drew it.`; };

// ---------- from the screen into 3D ----------
const ray = new THREE.Raycaster(); ray.firstHitOnly = true;
const aim = (x, y) => ray.setFromCamera({x: x / innerWidth * 2 - 1, y: 1 - y / innerHeight * 2}, cam);
function onArm(x, y, modelOnly) { // the nearest thing under the pen: the model, or a plane you added
  aim(x, y); const h = ray.intersectObjects([...(armMode === 2 ? [] : model.children), ...(modelOnly ? [] : planes.map(p => p.face))], false)[0]; if (!h) return null;
  const n = (h.object.userData.n ?? h.face.normal).clone(); if (n.dot(ray.ray.direction) > 0) n.negate();
  return {p: h.point, n, exact: !!h.object.userData.n}; // on a plane the line sits exactly in it; on the model it is lifted a hair so it shows
}
const wp = new THREE.Plane();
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
  if (fromLine) { planeFrom(x, y, 18); return; }
  if (tool === 'erase') { cur = {erase: [], x, y}; wipe(x, y); return; }
  if (tool === 'angle') { pick(x, y, 18); return; }
  if (tool === 'move') { // slides along the floor; seen from the side it moves up, down and sideways instead
    const s = strokeAt(x, y, 14), w = s ?? 'model', h = s ? nearAt.clone() : onArm(x, y, true)?.p;
    if (w !== msel) hint(s ? 'Line picked. Drag it, or use the arrows.' : 'Model picked. Drag it, or use the arrows.', 5000); selectM(w);
    const d = cam.getWorldDirection(V()), n = Math.abs(d.z) > .34 ? V(0, 0, 1) : V(d.x, d.y, 0).normalize();
    const pl = new THREE.Plane().setFromNormalAndCoplanarPoint(n, h ?? home.t.clone().add(off)); aim(x, y);
    const p0 = h ?? ray.ray.intersectPlane(pl, V()); if (p0) cur = {mv: {w, from: posOf(w), pl, p0}}; return;
  }
  cur = {st: {c: color, s: [[]]}, x, y, last: anchor.clone(), wasOn: null, raw: [x, y, pr]};
  meshFor(cur.st); ink.add(cur.st.g); point(x, y, pr);
}
function point(x, y, pr) {
  const base = +$('size').value / 2000, r = base * (.45 + 1.1 * pr);
  let p, on = false;
  if (work) { aim(x, y); p = ray.ray.intersectPlane(wp.set(work.n, -work.k), V()); if (!p || p.distanceTo(cam.position) > 10) return; } // the whole plane, not just the square that is drawn
  else if (mode === 'arm') { const h = onArm(x, y); if (h) { on = true; p = h.exact ? h.p : h.p.addScaledVector(h.n, r * .5); } }
  p ??= onPlane(x, y, mode === 'air' ? anchor : cur.last); if (!p) return;
  const segs = cur.st.s; let seg = segs.at(-1);
  if (tool === 'line') {
    const q = [p.x - off.x, p.y - off.y, p.z - off.z, base]; if (!seg.length) seg.push(...q); else seg.splice(4, 4, ...q);
  } else {
    // Sliding off one part onto another behind it: start a new piece instead of a line through space.
    if (seg.length && (on || cur.wasOn)) { const jump = p.distanceTo(cur.last), px = Math.hypot(x - cur.x, y - cur.y) * pxSize(p); if (jump > .006 && jump > px * 5) segs.push(seg = []); }
    seg.push(p.x - off.x, p.y - off.y, p.z - off.z, r);
  }
  cur.last.copy(p); cur.wasOn = on; cur.x = x; cur.y = y; cur.dirty = true;
}
function move(x, y, pr) {
  if (cur.erase) { const n = Math.ceil(Math.hypot(x - cur.x, y - cur.y) / 8); for (let i = 1; i <= n; i++) wipe(cur.x + (x - cur.x) * i / n, cur.y + (y - cur.y) * i / n); cur.x = x; cur.y = y; return; }
  if (cur.mv) { aim(x, y); const p = ray.ray.intersectPlane(cur.mv.pl, V()); if (p && p.distanceTo(cur.mv.p0) < 3) { setPos(cur.mv.w, p.sub(cur.mv.p0).add(cur.mv.from)); draw(); } return; }
  cur.raw = [x, y, pr];
  if (tool === 'pen') { x = cur.x + (x - cur.x) * .55; y = cur.y + (y - cur.y) * .55; if (Math.hypot(x - cur.x, y - cur.y) < 1.2) return; }
  point(x, y, pr);
}
function flush() { if (cur?.dirty) { meshFor(cur.st, Math.max(0, cur.st.g.children.length - 1)); cur.dirty = false; draw(); } }
function end(cancel) {
  if (!cur) return; const k = cur;
  if (k.erase) { cur = null; if (k.erase.length) did({del: k.erase}); return; }
  if (k.mv) { cur = null; const w = k.mv.w; setPos(w, cancel ? k.mv.from : posOf(w).multiplyScalar(1000).round().divideScalar(1000));
    if (posOf(w).distanceTo(k.mv.from) > 1e-5) { did({mv: {w, from: k.mv.from, to: posOf(w)}}); if (w === 'model') buildAxes(); hint(posText(w), 6000); } draw(); return; }
  if (!cancel && tool === 'pen' && Math.hypot(k.raw[0] - k.x, k.raw[1] - k.y) > 1) point(...k.raw);
  cur = null; ink.remove(k.st.g);
  if (!cancel && k.st.s[0].length) { const long = k.st.s.filter(s => s.length > 4); /* drop stray dots left where a stroke changed depth */ k.st.s = (long.length ? long : k.st.s.slice(0, 1)).map(s => s.map(v => +v.toFixed(5))); meshFor(k.st); show(k.st); did({add: [k.st]}); } else draw();
}
const sa = V(), sb = V(), nearAt = V(), ZERO = [0, 0, 0];
const scr = (v, g, i, o) => { v.set(g[i] + o[0], g[i + 1] + o[1], g[i + 2] + o[2]).add(off).project(cam); v.x = (v.x + 1) / 2 * innerWidth; v.y = (1 - v.y) / 2 * innerHeight; };
function near(s, x, y, R) { // is the stroke within R pixels of this spot on screen? Returns how close, or null. nearAt: that spot in 3D
  let best = R, hit = null; const o = s.o ?? ZERO;
  for (const g of s.s) for (let i = 0; i < g.length; i += 4) { const j = Math.min(i + 4, g.length - 4); scr(sa, g, i, o); scr(sb, g, j, o);
    const dx = sb.x - sa.x, dy = sb.y - sa.y, k = Math.max(0, Math.min(1, ((x - sa.x) * dx + (y - sa.y) * dy) / (dx * dx + dy * dy || 1))), d = Math.hypot(sa.x + dx * k - x, sa.y + dy * k - y);
    if (d < best) { best = d; hit = [g, i, j, k]; } }
  if (!hit) return null; const [g, i, j, k] = hit;
  nearAt.set(g[i] + (g[j] - g[i]) * k + o[0], g[i + 1] + (g[j + 1] - g[i + 1]) * k + o[1], g[i + 2] + (g[j + 2] - g[i + 2]) * k + o[2]).add(off); return best;
}
function strokeAt(x, y, R) { cam.updateMatrixWorld(); let best = null, bd = R; for (const s of strokes) { const d = near(s, x, y, bd); if (d !== null) { best = s; bd = d; } } return best; }
function wipe(x, y) { for (const s of [...strokes]) if (near(s, x, y, 12) !== null) { hide(s); cur.erase.push(s); draw(); } }

// ---------- angle between two lines ----------
const HI = '#ff9d00', hi = new THREE.MeshBasicMaterial({color: HI});
const paint = (s, m) => s.g.children.forEach(c => c.material = m);
function clearSel() { sel.forEach(s => paint(s, mat(s.c))); sel = []; trash(marks); }
function selectM(w) { if (msel !== 'model') paint(msel, mat(msel.c)); msel = w; if (w !== 'model') paint(w, hi); draw(); }
function showAngle(P, u, v, apart) { // the arc, a faint wedge and the number, drawn at the corner P between directions u and v
  const th = u.angleTo(v), R = Math.max(.008, Math.min(.06, .3 * Math.min(u.length(), v.length()))), a = u.clone().normalize(), b = v.clone().normalize();
  const over = o => ({color: HI, transparent: true, depthTest: false, depthWrite: false, ...o}), add = (g, o, order = 3) => { const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial(over(o))); m.renderOrder = order; marks.add(m); };
  if (Math.sin(th) > 1e-3) {
    const n = Math.max(8, Math.ceil(th / .07)), arc = [], fan = [];
    for (let i = 0; i <= n; i++) { const t = i / n, q = a.clone().multiplyScalar(Math.sin((1 - t) * th)).addScaledVector(b, Math.sin(t * th)).multiplyScalar(R / Math.sin(th)).add(P); arc.push(q.x, q.y, q.z, R * .035);
      if (i) fan.push(P.x, P.y, P.z, arc[i * 4 - 4], arc[i * 4 - 3], arc[i * 4 - 2], q.x, q.y, q.z); }
    add(tube(arc), {}, 4); add(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(fan, 3)), {opacity: .28, side: THREE.DoubleSide});
  }
  if (apart) { const e = P.clone().addScaledVector(b, R * 1.8); add(tube([P.x, P.y, P.z, R * .02, e.x, e.y, e.z, R * .02]), {opacity: .6}); } // the lines don't touch: show the second line's direction at the corner
  const mid = a.clone().add(b); if (mid.lengthSq() < 1e-6) mid.set(-a.y, a.x, 0); if (mid.lengthSq() < 1e-6) mid.set(0, -a.z, a.y);
  const s = label((th * 180 / Math.PI).toFixed(1) + '°', '#14171a', HI, 26); s.position.copy(P).addScaledVector(mid.normalize(), R * 1.5); marks.add(s);
}
function pick(x, y, R) {
  const best = strokeAt(x, y, R);
  if (!best) { hint(strokes.length < 2 ? 'Draw two lines first, then tap them.' : 'Tap right on a line.', 4000); return; }
  if (sel.length === 2) clearSel();
  if (sel.includes(best)) { draw(); return; }
  sel.push(best); paint(best, hi); draw();
  if (sel.length === 1) { hint('Now tap the second line.'); return; }
  const ends = s => { const f = s.s[0], l = s.s.at(-1); let len = 0; for (const g of s.s) for (let i = 4; i < g.length; i += 4) len += Math.hypot(g[i] - g[i - 4], g[i + 1] - g[i - 3], g[i + 2] - g[i - 2]);
    const o = V(...(s.o ?? ZERO)); return {e: [V(f[0], f[1], f[2]).add(o), V(l.at(-4), l.at(-3), l.at(-2)).add(o)], len}; };
  const A = ends(sel[0]), B = ends(sel[1]);
  if (A.e[0].distanceTo(A.e[1]) < 1e-4 || B.e[0].distanceTo(B.e[1]) < 1e-4) { hint('One of those is a dot. Tap two lines.', 4000); clearSel(); draw(); return; }
  // The two ends that sit closest together are the corner; each line is measured pointing away from it.
  let c = [0, 0], cd = Infinity; for (const i of [0, 1]) for (const j of [0, 1]) { const d = A.e[i].distanceTo(B.e[j]); if (d < cd) { cd = d; c = [i, j]; } }
  const u = A.e[1 - c[0]].clone().sub(A.e[c[0]]), v = B.e[1 - c[1]].clone().sub(B.e[c[1]]), deg = u.angleTo(v) * 180 / Math.PI;
  const bent = A.len > u.length() * 1.15 || B.len > v.length() * 1.15, apart = cd > .2 * Math.min(u.length(), v.length());
  showAngle(apart ? A.e[c[0]] : A.e[c[0]].clone().add(B.e[c[1]]).multiplyScalar(.5), u, v, apart); draw();
  hint(`Angle: ${deg.toFixed(1)}°` + (Math.abs(deg - 90) > .05 ? `  (${(180 - deg).toFixed(1)}° the other way)` : '') + (bent ? '  Curved lines are measured end to end.' : ''), 0, true);
}

// ---------- arrow pad: nudge what the move tool has hold of along the nearest axis ----------
let axesT; const axesSoon = () => { clearTimeout(axesT); axesT = setTimeout(() => { buildAxes(); draw(); }, 350); };
function nudge(k) {
  cam.updateMatrixWorld(); const w = msel, from = posOf(w), d = cam.getWorldDirection(V());
  const snap = v => { const a = v.toArray().map(Math.abs), i = a.indexOf(Math.max(...a)); return V().setComponent(i, Math.sign(v.getComponent(i)) || 1); };
  const side = V(1, 0, 0).applyQuaternion(cam.quaternion); side.z = 0; const sx = snap(side); // the floor axis that runs left to right on screen
  let up = V(0, 0, 1); // seen from the side, up is up
  if (Math.abs(d.z) > .34) { up = V(0, 1, 0).applyQuaternion(cam.quaternion); up.z = 0; up.setComponent(sx.x ? 0 : 1, 0); up = snap(up); } // seen from above, up pushes it away along the floor
  const dir = k === 'l' ? sx.negate() : k === 'r' ? sx : k === 'u' ? up : up.negate();
  const to = from.clone().addScaledVector(dir, step / 10).multiplyScalar(1e4).round().divideScalar(1e4), last = undoS.at(-1);
  setPos(w, to);
  if (last?.nudge && last.mv.w === w && Date.now() - last.nudge < 1500) { last.mv.to = to; last.nudge = Date.now(); redoS = []; $('redo').disabled = true; draw(); save(); } // one undo for a run of taps
  else { undoS.push({mv: {w, from, to}, nudge: Date.now()}); redoS = []; sync(); }
  if (w === 'model') axesSoon(); hint(posText(w), 6000);
}
function centre() { // back to where it started: the model to the origin, a line to where it was drawn
  const w = msel, from = posOf(w), isM = w === 'model';
  if (from.lengthSq() < 1e-12) { hint(isM ? 'The model is already where it started.' : 'That line is already where you drew it.', 4000); return; }
  setPos(w, V(0, 0, 0)); did({mv: {w, from, to: V(0, 0, 0)}}); if (isM) buildAxes(); hint(isM ? 'Model back where it started.' : 'Line back where you drew it.', 4000);
}
let repT, repI; const stopRep = () => { clearTimeout(repT); clearInterval(repI); };
$('pad').addEventListener('pointerdown', e => { const b = e.target.closest('button'); if (!b) return; e.preventDefault(); stopRep(); if (b.id === 'ctr') return centre();
  const k = b.dataset.k; nudge(k); repT = setTimeout(() => repI = setInterval(() => nudge(k), 70), 380); });
for (const t of ['pointerup', 'pointercancel', 'pointerleave']) $('pad').addEventListener(t, stopRep); addEventListener('blur', stopRep);
$('pad').addEventListener('click', e => { const b = e.target.closest('button'); if (b && !e.detail) b.id === 'ctr' ? centre() : nudge(b.dataset.k); }); // keyboard and switch control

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
  if (touches.size === 1) { tap = {t: Date.now(), moved: 0, n: 1, x: e.clientX, y: e.clientY}; if (fingerDraw) { drawing = e.pointerId; begin(e.clientX, e.clientY, .5); flush(); } }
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
  if (touches.delete(e.pointerId) && !touches.size) { if (tap?.n === 2 && tap.moved < 14 && Date.now() - tap.t < 300) undo();
    else if (tap?.n === 1 && tap.moved < 10 && !fingerDraw && fromLine) planeFrom(tap.x, tap.y, 26); else if (tap?.n === 1 && tap.moved < 10 && !fingerDraw && tool === 'angle') pick(tap.x, tap.y, 26);
    else if (tap?.n === 1 && tap.moved < 10 && !fingerDraw && tool === 'move') { const s = strokeAt(tap.x, tap.y, 26); selectM(s ?? 'model'); hint(s ? 'Line picked. Use the arrows, or drag it with the Pencil.' : 'Model picked. Use the arrows, or drag it with the Pencil.', 5000); } tap = null; save(); }
};
for (const t of ['pointerup', 'pointercancel']) canvas.addEventListener(t, up);
canvas.addEventListener('wheel', e => { e.preventDefault(); zoom(Math.exp(e.deltaY * .0015)); save(); }, {passive: false});
canvas.addEventListener('contextmenu', e => e.preventDefault());
for (const t of ['touchstart', 'touchmove', 'gesturestart']) canvas.addEventListener(t, e => e.preventDefault(), {passive: false}); // no Scribble, no page zoom
addEventListener('keydown', e => { if (e.target.tagName === 'INPUT') return; if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); } if (e.key === 'Escape') { closeMenus(); if (fromLine) { fromLine = false; hint(''); } }
  const k = {ArrowLeft: 'l', ArrowRight: 'r', ArrowUp: 'u', ArrowDown: 'd'}[e.key]; if (k && tool === 'move') { e.preventDefault(); nudge(k); } });

// ---------- buttons ----------
const press = (box, key, val) => $(box).querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', b.dataset[key] === val));
let hintT; function hint(s, ms, big = false) { clearTimeout(hintT); $('msg').textContent = s; $('msg').classList.toggle('big', big); if (ms) hintT = setTimeout(() => $('msg').textContent = '', ms); }
function closeMenus() { for (const m of ['view', 'more']) { $(m + 'M').hidden = true; $(m).setAttribute('aria-expanded', false); } for (const [b, m, i] of SIDE) { $(m).hidden = true; $(b).setAttribute('aria-expanded', false); $(i).blur(); } }
const SIDE = [['points', 'pointM', 'pt'], ['planes', 'planeM', 'eq']];
for (const [b, m, i] of SIDE) $(b).onclick = () => { const was = $(m).hidden; closeMenus(); $(m).hidden = !was; $(b).setAttribute('aria-expanded', was); if (was && matchMedia('(pointer:fine)').matches) $(i).focus(); };
for (const m of ['view', 'more']) $(m).onclick = () => { const was = $(m + 'M').hidden; closeMenus(); $(m + 'M').hidden = !was; $(m).setAttribute('aria-expanded', was); };
const TIP = {angle: 'Tap two lines to get the angle between them.', move: 'Drag the model or a line, or tap one and use the arrows. The middle button puts it back.'};
$('tools').onclick = e => { const b = e.target.closest('button'); if (b) { tool = b.dataset.t; press('tools', 't', tool); clearSel(); selectM('model'); fromLine = false; setMode(mode); hint(TIP[tool] ?? '', 7000); } };
function setMode(m) { mode = m; press('modes', 'm', m); $('dep').hidden = m !== 'air' || !inking() || !!work; $('pad').hidden = tool !== 'move'; draw(); }
function recentre() { anchor.copy(view.t); $('depth').value = 0; dv = 0; }
$('modes').onclick = e => { const b = e.target.closest('button'); if (!b) return; if (b.dataset.m === 'air' && mode !== 'air') { recentre(); hint('You draw on the grid. Slide it nearer or farther, or turn the view to tilt it.', 6000); } setMode(b.dataset.m); };
let dv = 0; $('depth').oninput = e => { const v = +e.target.value; anchor.addScaledVector(cam.getWorldDirection(V()), -(v - dv) * .002); dv = v; draw(); };
$('cols').innerHTML = COL.map(([c, n]) => `<button data-c="${c}" aria-label="${n}" aria-pressed="${c === color}"><i style="--k:${c === 'ink' ? 'var(--ink)' : c}"></i></button>`).join('');
$('cols').onclick = e => { const b = e.target.closest('button'); if (!b) return; color = b.dataset.c; press('cols', 'c', color); if (!inking()) { tool = 'pen'; press('tools', 't', tool); clearSel(); selectM('model'); hint(''); setMode(mode); } };
$('undo').onclick = undo; $('redo').onclick = redo;
$('clear').onclick = () => { closeMenus(); if (strokes.length) { const d = [...strokes]; d.forEach(hide); did({del: d}); hint('Cleared. Undo brings it back.', 4000); } };
function setArm(n) { armMode = n; $('arm').textContent = 'Arm: ' + ['solid', 'see-through', 'hidden'][n]; model.visible = n < 2;
  model.traverse(o => { if (o.isMesh) { const m = o.material; m.transparent = n === 1; m.opacity = n === 1 ? .22 : 1; m.depthWrite = n !== 1; m.needsUpdate = true; } }); draw(); }
$('arm').onclick = () => { setArm((armMode + 1) % 3); save(); };
$('viewM').onclick = e => { const b = e.target.closest('button'); if (!b) return; const [a, l] = b.dataset.v.split(',').map(Number); view = {t: home.t.clone().add(off), r: home.r, az: a, el: l}; recentre(); closeMenus(); draw(); save(); };
function setFinger(v) { fingerDraw = v; $('finger').setAttribute('aria-pressed', v); }
$('axes').onclick = () => { axesOn = !axesOn; $('axes').setAttribute('aria-pressed', axesOn); axes.visible = axesOn; closeMenus(); draw(); save(); };
$('home0').onclick = () => { closeMenus(); const from = off.clone(); setOff(V(0, 0, 0)); did({mv: {w: 'model', from, to: V(0, 0, 0)}}); buildAxes(); draw(); };
$('pf').onsubmit = e => {
  e.preventDefault(); const q = parsePlane($('eq').value), tip = $('ptip');
  if (!q) { tip.className = 'tip bad'; tip.textContent = 'That isn’t a plane. Write it like z = 50 or 2x + y − z = 100.'; return; }
  const p = makePlane(q); showP(p); did({padd: [p]}); $('eq').value = '';
  tip.className = 'tip'; tip.textContent = p.far ? 'Added, but it sits far from the model. Zoom out to see it.' : 'Added. Tap “Draw on” to make every line land on it.';
};
$('ptf').onsubmit = e => {
  e.preventDefault(); const v = $('pt').value.replace(/[−–—]/g, '-').match(/-?(\d+\.?\d*|\.\d+)/g)?.map(Number), tip = $('pttip');
  if (v?.length !== 3) { tip.className = 'tip bad'; tip.textContent = 'Type three numbers: x, y, z in mm. Like 100, 0, 150.'; return; }
  const p = makePoint(v); showP(p); did({padd: [p]}); $('pt').value = ''; tip.className = 'tip'; tip.textContent = 'Added ' + ptText(p) + '.';
};
for (const l of ['plist', 'ptlist']) $(l).onclick = e => { const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.w) { const p = planes[+b.dataset.w]; setWork(p === work ? null : p); return; }
  const p = planes[+b.dataset.x]; hideP(p); did({pdel: [p]}); setMode(mode); };
$('lock').onclick = () => setWork(null);
$('fromLine').onclick = () => { closeMenus(); if (!strokes.length) { hint('Draw a line first, then tap it.', 5000); return; } fromLine = true; hint('Tap a line. You get the upright plane that runs through it.'); };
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
window.sketch = {THREE, scene, cam, ink, off, meshFor, show, did, draw, hint, view: () => view, color: () => color, size: () => +$('size').value, work: () => work}; // lets experiments (pencam.js) add lines the normal way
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
  strokes.forEach(s => ink.remove(s.g)); strokes = []; undoS = []; redoS = []; sel = []; msel = 'model'; trash(marks);
  work = null; [...planes].forEach(hideP); planeN = 0; setOff(V(0, 0, 0));
  frame(); const d = await db('get', 'doc:' + modelName);
  if (d) { for (const s of d.strokes) show(meshFor({c: s.c, s: s.s, ...(s.o && {o: s.o})})); if (d.view) { view = {...d.view, t: V(...d.view.t)}; recentre(); } armMode = d.arm ?? 0; }
  if (d?.off) setOff(V(...d.off)); axesOn = d?.axes ?? true; $('axes').setAttribute('aria-pressed', axesOn);
  buildAxes(); for (const q of d?.planes ?? []) { const p = makePlane(q); showP(p); if (q.on) setWork(p, true); } for (const q of d?.points ?? []) showP(makePoint(q));
  setMode(mode);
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
const saveNow = () => { clearTimeout(saveT); if (home) return db('put', 'doc:' + modelName, {strokes: strokes.map(s => ({c: s.c, s: s.s, ...(s.o?.some(Boolean) && {o: s.o})})), arm: armMode, view: {...view, t: view.t.toArray()}, off: off.toArray(), axes: axesOn, planes: planes.filter(p => !p.pt).map(p => ({a: p.a, b: p.b, c: p.c, d: p.d, ...(p === work && {on: true})})), points: planes.filter(p => p.pt).map(p => p.pt)}); };
addEventListener('pagehide', saveNow); document.addEventListener('visibilitychange', () => { if (document.hidden) saveNow(); });

// ---------- saving files ----------
(async () => {
  const dl = await window.claude?.use?.('downloads')?.catch?.(() => null); $('glb').hidden = $('png').hidden = false;
  const put = async (filename, data) => { try {
    if (dl) return await dl.save({filename, data});
    const a = document.createElement('a'); a.href = URL.createObjectURL(data); a.download = filename; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    hint('Saved ' + filename + ' to your downloads.', 4000);
  } catch { hint('Not saved.', 3000); } };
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
