import * as THREE from 'three';
import {toCreasedNormals, mergeGeometries} from 'three/addons/utils/BufferGeometryUtils.js';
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
let angs = []; // measured angles, each a pair of lines. They stay on screen until one of their lines goes or you clear them
let msel = 'model'; // what the move tool has hold of: the model, or one line
let work = null;    // the plane you chose to draw on, if any: every line lands on it
let fromLine = false; // waiting for a tap on a line, to make the plane that runs through it
// The arm's moving parts. Each link: {joint, axis, lo, hi, q0, q, spin (the group its joint turns), parent}.
// Drawings are stored in the pose the arm file was made in (every joint at q0). rel[i] takes a point from that pose to where link i is now.
let links = [], rel = [], solid = [];
const I4 = new THREE.Matrix4(), tM = new THREE.Matrix4(), relOf = l => rel[l] ?? I4;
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
const vis = (p, hid) => { p.hid = hid; p.g.visible = !hid; };
const showP = p => { planes.push(p); planes3.add(p.g); }, hideP = p => { if (p === work) { work = null; dress(p, false); } planes.splice(planes.indexOf(p), 1); planes3.remove(p.g); };
function listPlanes() { // `planes` holds the points too (they have .pt)
  const X = '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>';
  const EYE = '<svg viewBox="0 0 24 24"><path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12z"/><circle cx="12" cy="12" r="2.8"/></svg>', SHUT = '<svg viewBox="0 0 24 24"><path d="M3 9c2 2.6 5 4.5 9 4.5s7-1.9 9-4.5M6 12.5l-1.5 2.6M12 13.5v3M18 12.5l1.5 2.6"/></svg>';
  const row = (p, i, text, extra = '') => `<div class="row${p.hid ? ' hid' : ''}"><i style="--k:${p.col}"></i><span>${text}</span><button data-h="${i}" aria-pressed="${!!p.hid}" aria-label="${p.hid ? 'Show' : 'Hide'} ${text}">${p.hid ? SHUT : EYE}</button>${extra}<button data-x="${i}" aria-label="Remove ${text}">${X}</button></div>`;
  $('plist').innerHTML = planes.map((p, i) => p.pt ? '' : row(p, i, eqText(p), `<button class="on" data-w="${i}" aria-pressed="${p === work}" aria-label="Draw only on the plane ${eqText(p)}">Draw on</button>`)).join('');
  $('ptlist').innerHTML = planes.map((p, i) => p.pt ? row(p, i, ptText(p)) : '').join('');
  $('lock').hidden = !work; $('lock').textContent = work ? `Drawing on ${eqText(work)} · tap to stop` : '';
}
function planeFrom(x, y, R) { // the upright plane through the line you tap. A line that is itself upright gets the plane that faces you
  const s = strokeAt(x, y, R); if (!s) { hint('Tap right on a line.', 4000); return; }
  const [e0, e1] = tips(s).map(v => v.add(off)), u = e1.sub(e0);
  if (u.length() < 1e-4) { hint('That one is a dot. Tap a line.', 4000); return; }
  let n = V().crossVectors(u.normalize(), V(0, 0, 1)); if (n.length() < .05) { n = cam.getWorldDirection(V()); n.z = 0; }
  const big = n.toArray().reduce((m, v) => Math.abs(v) > Math.abs(m) ? v : m); n.divideScalar(big); // biggest number becomes 1, so the equation reads cleanly
  const r = (v, k) => Math.round(v * k) / k || 0, q = {a: r(n.x, 1e4), b: r(n.y, 1e4), c: r(n.z, 1e4)}; q.d = r((q.a * e0.x + q.b * e0.y + q.c * e0.z) * 1000, 100);
  fromLine = false; const p = makePlane(q); showP(p); did({padd: [p]});
  $('planes').click(); $('ptip').className = 'tip'; $('ptip').textContent = `Added ${eqText(p)}, the upright plane through your line.`; hint(`Plane through your line: ${eqText(p)}`, 0, true);
}
function setWork(p, quiet) {
  if (work) dress(work, false); work = p; if (p) { dress(p, true); vis(p, false); }
  if (quiet) return;
  if (p && !inking()) { tool = 'pen'; press('tools', 't', tool); clearSel(); selectM('model'); }
  setMode(mode); listPlanes(); save(); hint(p ? `Every line you draw now lands on ${eqText(p)}.` : 'Drawing normally again.', 5000);
}

// ---------- ink ----------
const mats = {};
const mat = c => mats[c] ??= new THREE.MeshLambertMaterial({color: c === 'ink' ? css('ink') : c});
const SIDES = 8;
function dashes(p) { // cut one piece of a line, flat [x,y,z,radius,...], into its dashes
  const n = p.length / 4; if (n < 2) return [p];
  const L = [0]; let r = p[3]; for (let i = 1; i < n; i++) { L.push(L[i - 1] + Math.hypot(p[i * 4] - p[i * 4 - 4], p[i * 4 + 1] - p[i * 4 - 3], p[i * 4 + 2] - p[i * 4 - 2])); r += p[i * 4 + 3]; }
  const len = L[n - 1]; r /= n; let on = Math.max(.003, r * 8), gap = Math.max(.0025, r * 6); // dash and gap grow with the line's thickness
  if (n === 2) { const k = Math.max(1, Math.round((len + gap) / (on + gap))); if (k === 1) return [p]; const f = len / (k * on + (k - 1) * gap); on *= f; gap *= f; } // a straight line begins and ends on a dash
  const at = d => { let i = 1; while (i < n - 1 && L[i] < d) i++; const t = L[i] > L[i - 1] ? (d - L[i - 1]) / (L[i] - L[i - 1]) : 0, a = i * 4 - 4; return [0, 1, 2, 3].map(j => p[a + j] + (p[a + 4 + j] - p[a + j]) * t); };
  const out = [];
  for (let a = 0; a < len - 1e-9; a += on + gap) { const b = Math.min(len, a + on), d = at(a); for (let i = 0; i < n; i++) if (L[i] > a + 1e-9 && L[i] < b - 1e-9) d.push(p[i * 4], p[i * 4 + 1], p[i * 4 + 2], p[i * 4 + 3]); d.push(...at(b)); out.push(d); }
  return out.length ? out : [p];
}
function shape(s, i) { // the solid for piece i of a stroke: one tube, or its dashes joined into one mesh
  if (!s.d) return tube(s.s[i]); const parts = dashes(s.s[i]).map(tube); if (parts.length === 1) return parts[0];
  const g = mergeGeometries(parts); parts.forEach(q => q.dispose()); return g;
}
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
  s.g ??= new THREE.Group(); s.l ??= s.s.map(() => -1);
  while (s.g.children.length && s.g.children.at(-1).userData.k >= from) { const m = s.g.children.at(-1); m.geometry.dispose(); s.g.remove(m); }
  for (let i = from; i < s.s.length; i++) if (s.s[i].length) { const m = new THREE.Mesh(shape(s, i), mat(s.c)); m.userData.k = i; m.matrixAutoUpdate = false; s.g.add(m); }
  return seat(s);
}
function seat(s) { // put each piece where its link is now
  const o = s.o ?? ZERO; for (const m of s.g.children) { m.matrix.copy(relOf(s.l[m.userData.k])).multiply(tM.makeTranslation(o[0], o[1], o[2])); m.matrixWorldNeedsUpdate = true; } return s;
}
const show = s => { strokes.push(s); ink.add(s.g); }, hide = s => { strokes.splice(strokes.indexOf(s), 1); ink.remove(s.g); };
function did(op) { undoS.push(op); redoS = []; sync(); }
function undo() { const o = undoS.pop(); if (!o) return; o.add?.forEach(hide); o.del?.forEach(show); o.padd?.forEach(hideP); o.pdel?.forEach(showP); if (o.mv) { setPos(o.mv.w, o.mv.from); buildAxes(); } if (o.q) { setPose(o.q.from); buildAxes(); } o.dash?.forEach(flipDash); redoS.push(o); sync(); }
function redo() { const o = redoS.pop(); if (!o) return; o.del?.forEach(hide); o.add?.forEach(show); o.pdel?.forEach(hideP); o.padd?.forEach(showP); if (o.mv) { setPos(o.mv.w, o.mv.to); buildAxes(); } if (o.q) { setPose(o.q.to); buildAxes(); } o.dash?.forEach(flipDash); undoS.push(o); sync(); }
function sync() { $('undo').disabled = !undoS.length; $('redo').disabled = !redoS.length; $('clear').disabled = !strokes.length; clearSel(); angles(); if (msel !== 'model') strokes.includes(msel) ? paint(msel, hi) : msel = 'model'; dashUI(); listPlanes(); draw(); save(); }
function setOff(v) { off.copy(v); model.position.copy(off); ink.position.copy(off); marks.position.copy(off); $('home0').hidden = off.lengthSq() < 1e-10; }
const posOf = w => w === 'model' ? off.clone() : V(...(w.o ?? [0, 0, 0]));
function setPos(w, v) { if (w === 'model') setOff(v); else { w.o = v.toArray(); seat(w); if (angs.length) angles(); } }
const posText = w => { const p = posOf(w), t = `X ${num(p.x * 1000)}, Y ${num(p.y * 1000)}, Z ${num(p.z * 1000)} mm`; return w === 'model' ? `Model at ${t}.` : `Line moved ${t} from where you drew it.`; };

// ---------- from the screen into 3D ----------
const ray = new THREE.Raycaster(); ray.firstHitOnly = true;
const aim = (x, y) => ray.setFromCamera({x: x / innerWidth * 2 - 1, y: 1 - y / innerHeight * 2}, cam);
function onArm(x, y, modelOnly) { // the nearest thing under the pen: the model, or a plane you added
  aim(x, y); const h = ray.intersectObjects([...(armMode === 2 ? [] : solid), ...(modelOnly ? [] : planes.filter(p => p.face && !p.hid).map(p => p.face))], false)[0]; if (!h) return null;
  const n = h.object.userData.n?.clone() ?? h.face.normal.clone().transformDirection(h.object.matrixWorld); if (n.dot(ray.ray.direction) > 0) n.negate();
  return {p: h.point, n, exact: !!h.object.userData.n, link: h.object.userData.link ?? -1}; // on a plane the line sits exactly in it; on the model it is lifted a hair so it shows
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
  if (tool === 'pose') { // grab a part and swing it about its own joint
    const h = links.length ? onArm(x, y, true) : null, L = links[h?.link];
    if (!L || L.parent < 0) { hint(!links.length ? 'Posing works on the SO-101 arm, not on files you open.' : 'Grab a part that moves: an arm segment, the wrist or the jaw. Or use the sliders.', 5000); return; }
    cur = {pose: {i: h.link, grab: L.spin.worldToLocal(h.p.clone()), from: links.map(l => l.q)}, x, y}; return;
  }
  if (tool === 'move') { // slides along the floor; seen from the side it moves up, down and sideways instead
    const s = strokeAt(x, y, 14), w = s ?? 'model', h = s ? nearAt.clone() : onArm(x, y, true)?.p;
    if (w !== msel) hint(s ? 'Line picked. Drag it, or use the arrows.' : 'Model picked. Drag it, or use the arrows.', 5000); selectM(w);
    const d = cam.getWorldDirection(V()), n = Math.abs(d.z) > .34 ? V(0, 0, 1) : V(d.x, d.y, 0).normalize();
    const pl = new THREE.Plane().setFromNormalAndCoplanarPoint(n, h ?? home.t.clone().add(off)); aim(x, y);
    const p0 = h ?? ray.ray.intersectPlane(pl, V()); if (p0) cur = {mv: {w, from: posOf(w), pl, p0}}; return;
  }
  cur = {st: {c: color, s: [[]], l: [-1], ...(dashed && {d: true})}, x, y, x0: x, y0: y, last: anchor.clone(), wasOn: null, raw: [x, y, pr]};
  meshFor(cur.st); ink.add(cur.st.g); point(x, y, pr);
}
function snap(x, y, skip) { // line tool: the spot on a line already drawn that the pointer is on, if any. Close to one of its ends, the end wins
  let s = null, bd = 14, k = 0; const p = V(); for (const t of strokes) { if (t === skip) continue; const d = near(t, x, y, bd); if (d !== null) { s = t; bd = d; p.copy(nearAt); k = nearK; } }
  if (!s) return null; let ed = 16;
  for (const [i, t] of tips(s).entries()) { const q = sb.copy(t.add(off)).project(cam), d = Math.hypot((q.x + 1) / 2 * innerWidth - x, (1 - q.y) / 2 * innerHeight - y); if (d < ed) { ed = d; p.copy(t); k = i ? s.s.length - 1 : 0; } }
  return {p, l: s.l?.[k] ?? -1, s};
}
// How far a pen stroke on the arm will leave the surface to meet a line: a line on the same part may cut across a hollow, any other line has to be right there.
const reach = (a, b) => a >= 0 && a === b ? .04 : .008;
function endSnap(k) { // pen: a stroke that stops on a line is eased over so it finishes exactly on it, even when that line is nearer or farther away
  const g = k.st.s.at(-1), n = g.length / 4, [x, y] = k.raw; if (n < 2) return;
  const sn = snap(x, y, Math.hypot(x - k.x0, y - k.y0) < 30 ? k.fromS : null); if (!sn) return; // a short flick does not fold back onto the line it began on
  if (work && Math.abs(wp.set(work.n, -work.k).distanceToPoint(sn.p)) > 5e-4) return;
  const l = k.st.l.at(-1), d = sn.p.clone().sub(off).applyMatrix4(tM.copy(relOf(l)).invert()).sub(V(g[n * 4 - 4], g[n * 4 - 3], g[n * 4 - 2]));
  if ((l >= 0 || k.wasOn) && d.length() > reach(sn.l, l)) return; // drawn on the arm: it stays on the surface unless the line is right there
  const L = [0]; for (let i = 1; i < n; i++) L.push(L[i - 1] + Math.hypot(g[i * 4] - g[i * 4 - 4], g[i * 4 + 1] - g[i * 4 - 3], g[i * 4 + 2] - g[i * 4 - 2])); if (!L[n - 1]) return;
  for (let i = 1; i < n; i++) { const t = L[i] / L[n - 1]; g[i * 4] += d.x * t; g[i * 4 + 1] += d.y * t; g[i * 4 + 2] += d.z * t; } // the start stays put, the end lands on the line
  hint(k.fromS ? 'Joined both lines.' : 'Ends on that line.', 2500);
}
function point(x, y, pr) {
  const base = +$('size').value / 2000, r = base * (.45 + 1.1 * pr);
  let p, on = false, li, sn = tool === 'line' || !cur.st.s[0].length ? snap(x, y, cur.fromS) : null; // the pen joins at its first point here, and at its last in endSnap
  if (sn && work && Math.abs(wp.set(work.n, -work.k).distanceToPoint(sn.p)) > 5e-4) sn = null; // drawing on a plane: only join lines that lie in it
  if (sn && tool === 'pen' && !work && mode === 'arm') { const h = onArm(x, y); if (h && h.p.distanceTo(sn.p) > reach(sn.l, h.link)) sn = null; } // pen on the arm: a line far behind it is not what you touched
  if (sn) { p = sn.p; li = work ? -1 : sn.l; if (!cur.st.s[0].length) { cur.from = p.clone(); cur.fromS = sn.s; hint('Starting from that line.', 2500); } } // the new line joins the old one, and stays with the same part of the arm
  else if (work) { aim(x, y); p = ray.ray.intersectPlane(wp.set(work.n, -work.k), V()); if (!p || p.distanceTo(cam.position) > 10) return; li = -1; } // the whole plane, not just the square that is drawn
  else if (mode === 'arm') { const h = onArm(x, y); if (h) { on = true; li = h.link; p = h.exact ? h.p : h.p.addScaledVector(h.n, r * .5); } }
  p ??= onPlane(x, y, cur.from ?? (mode === 'air' ? anchor : cur.last)); if (!p) return; // a line begun on another line stays at that line's depth
  const segs = cur.st.s, ls = cur.st.l; let seg = segs.at(-1);
  // A piece belongs to the link it is drawn on, and is stored as if the arm were in its file pose, so it follows that link when you pose the arm.
  const keep = (g, w, l, rad) => { const q = sa.copy(w).sub(off).applyMatrix4(tM.copy(relOf(l)).invert()); g.push(q.x, q.y, q.z, rad); };
  if (seg.length && (li === undefined || tool === 'line')) li = ls.at(-1); li ??= -1; // off the edge of a part: the line stays with that part
  if (tool === 'line') {
    if (!seg.length) { ls[0] = li; keep(seg, p, li, base); } else { seg.length = 4; keep(seg, p, li, base); }
  } else {
    // Sliding off one part onto another behind it: start a new piece instead of a line through space.
    if (seg.length && (on || cur.wasOn) && !(cur.from && seg.length === 4 && segs.length === 1)) { const jump = p.distanceTo(cur.last), px = Math.hypot(x - cur.x, y - cur.y) * pxSize(p); if (jump > .006 && jump > px * 5) { segs.push(seg = []); ls.push(li); } }
    if (seg.length && li !== ls.at(-1)) { segs.push(seg = []); ls.push(li); keep(seg, cur.last, li, r); } // crossed onto the next link: new piece, starting where the last one stopped
    if (!seg.length) ls[ls.length - 1] = li;
    keep(seg, p, li, r);
  }
  cur.last.copy(p); cur.wasOn = on; cur.x = x; cur.y = y; cur.dirty = true;
}
function move(x, y, pr) {
  if (cur.erase) { const n = Math.ceil(Math.hypot(x - cur.x, y - cur.y) / 8); for (let i = 1; i <= n; i++) wipe(cur.x + (x - cur.x) * i / n, cur.y + (y - cur.y) * i / n); cur.x = x; cur.y = y; return; }
  if (cur.pose) { // how far does the grabbed spot travel on screen per radian? Turn the joint by pointer travel / that
    const L = links[cur.pose.i], c = sa.setFromMatrixPosition(L.spin.matrixWorld).clone(), g = L.spin.localToWorld(cur.pose.grab.clone());
    const t = L.axis.clone().transformDirection(L.spin.matrixWorld).cross(g.clone().sub(c)), px = v => { v.project(cam); return [(v.x + 1) / 2 * innerWidth, (1 - v.y) / 2 * innerHeight]; };
    const a = px(g.clone()), b = px(g.clone().addScaledVector(t, .01)), sx = (b[0] - a[0]) / .01, sy = (b[1] - a[1]) / .01, k = Math.max(sx * sx + sy * sy, 60 * 60);
    const qs = links.map(l => l.q); qs[cur.pose.i] += ((x - cur.x) * sx + (y - cur.y) * sy) / k; cur.x = x; cur.y = y; setPose(qs); hint(jointText(L)); return;
  }
  if (cur.mv) { aim(x, y); const p = ray.ray.intersectPlane(cur.mv.pl, V()); if (p && p.distanceTo(cur.mv.p0) < 3) { setPos(cur.mv.w, p.sub(cur.mv.p0).add(cur.mv.from)); draw(); } return; }
  cur.raw = [x, y, pr];
  if (tool === 'pen') { x = cur.x + (x - cur.x) * .55; y = cur.y + (y - cur.y) * .55; if (Math.hypot(x - cur.x, y - cur.y) < 1.2) return; }
  point(x, y, pr);
}
function flush() { if (cur?.dirty) { meshFor(cur.st, Math.max(0, cur.st.g.children.at(-1)?.userData.k ?? 0)); cur.dirty = false; draw(); } }
function end(cancel) {
  if (!cur) return; const k = cur;
  if (k.erase) { cur = null; if (k.erase.length) did({del: k.erase}); return; }
  if (k.pose) { cur = null; if (cancel) setPose(k.pose.from); else posed(k.pose.from); return; }
  if (k.mv) { cur = null; const w = k.mv.w; setPos(w, cancel ? k.mv.from : posOf(w).multiplyScalar(1000).round().divideScalar(1000));
    if (posOf(w).distanceTo(k.mv.from) > 1e-5) { did({mv: {w, from: k.mv.from, to: posOf(w)}}); if (w === 'model') buildAxes(); hint(posText(w), 6000); } draw(); return; }
  if (!cancel && tool === 'pen' && Math.hypot(k.raw[0] - k.x, k.raw[1] - k.y) > 1) point(...k.raw);
  if (!cancel && tool === 'pen') endSnap(k);
  cur = null; ink.remove(k.st.g);
  if (!cancel && k.st.s[0].length) { const S = k.st.s, Ls = k.st.l;
    for (let i = S.length - 2; i >= 0; i--) if (Ls[i] < 0 && Ls[i + 1] >= 0) { // began just off the arm, then ran onto it: the lead-in belongs to that part too
      tM.copy(relOf(Ls[i + 1])).invert(); for (let j = 0; j < S[i].length; j += 4) { sa.set(S[i][j], S[i][j + 1], S[i][j + 2]).applyMatrix4(tM); S[i][j] = sa.x; S[i][j + 1] = sa.y; S[i][j + 2] = sa.z; } Ls[i] = Ls[i + 1]; }
    let ids = k.st.s.map((_, i) => i).filter(i => k.st.s[i].length > 4); if (!ids.length) ids = [0]; /* drop stray dots left where a stroke changed depth or link */
    k.st.l = ids.map(i => k.st.l[i]); k.st.s = ids.map(i => k.st.s[i].map(v => +v.toFixed(5))); meshFor(k.st); show(k.st); did({add: [k.st]}); } else draw();
}
const sa = V(), sb = V(), nearAt = V(), ZERO = [0, 0, 0]; let nearK = 0; // nearK: which piece of the stroke nearAt is on
const at = (v, s, k, i) => { const g = s.s[k], o = s.o ?? ZERO; return v.set(g[i] + o[0], g[i + 1] + o[1], g[i + 2] + o[2]).applyMatrix4(relOf(s.l?.[k])); }; // a stroke point where it is now, in the model's frame
const scr = (v, s, k, i) => { at(v, s, k, i).add(off).project(cam); v.x = (v.x + 1) / 2 * innerWidth; v.y = (1 - v.y) / 2 * innerHeight; };
const tips = s => [at(V(), s, 0, 0), at(V(), s, s.s.length - 1, s.s.at(-1).length - 4)]; // its two ends
function near(s, x, y, R) { // is the stroke within R pixels of this spot on screen? Returns how close, or null. nearAt: that spot in 3D
  let best = R, hit = null;
  for (const [n, g] of s.s.entries()) for (let i = 0; i < g.length; i += 4) { const j = Math.min(i + 4, g.length - 4); scr(sa, s, n, i); scr(sb, s, n, j);
    const dx = sb.x - sa.x, dy = sb.y - sa.y, k = Math.max(0, Math.min(1, ((x - sa.x) * dx + (y - sa.y) * dy) / (dx * dx + dy * dy || 1))), d = Math.hypot(sa.x + dx * k - x, sa.y + dy * k - y);
    if (d < best) { best = d; hit = [n, i, j, k]; } }
  if (!hit) return null; const [n, i, j, k] = hit;
  nearK = n; nearAt.copy(at(sa, s, n, i)).lerp(at(sb, s, n, j), k).add(off); return best;
}
function strokeAt(x, y, R) { cam.updateMatrixWorld(); let best = null, bd = R; for (const s of strokes) { const d = near(s, x, y, bd); if (d !== null) { best = s; bd = d; } } return best; }
function wipe(x, y) { for (const s of [...strokes]) if (near(s, x, y, 12) !== null) { hide(s); cur.erase.push(s); draw(); } }

// ---------- angle between two lines ----------
const HI = '#ff9d00', hi = new THREE.MeshBasicMaterial({color: HI});
const paint = (s, m) => s.g.children.forEach(c => c.material = m);
function clearSel() { sel.forEach(s => paint(s, mat(s.c))); sel = []; }
function angles() { trash(marks); angs = angs.filter(([a, b]) => strokes.includes(a) && strokes.includes(b) && measure(a, b)); } // redraw every kept angle from where its lines are now
function measure(a, b) { // draws the angle between two lines; null if one of them is only a dot
  const ends = s => { let len = 0; for (const g of s.s) for (let i = 4; i < g.length; i += 4) len += Math.hypot(g[i] - g[i - 4], g[i + 1] - g[i - 3], g[i + 2] - g[i - 2]); return {e: tips(s), len}; };
  const A = ends(a), B = ends(b); if (A.e[0].distanceTo(A.e[1]) < 1e-4 || B.e[0].distanceTo(B.e[1]) < 1e-4) return null;
  // The two ends that sit closest together are the corner; each line is measured pointing away from it.
  let c = [0, 0], cd = Infinity; for (const i of [0, 1]) for (const j of [0, 1]) { const d = A.e[i].distanceTo(B.e[j]); if (d < cd) { cd = d; c = [i, j]; } }
  const u = A.e[1 - c[0]].clone().sub(A.e[c[0]]), v = B.e[1 - c[1]].clone().sub(B.e[c[1]]), apart = cd > .2 * Math.min(u.length(), v.length());
  showAngle(apart ? A.e[c[0]] : A.e[c[0]].clone().add(B.e[c[1]]).multiplyScalar(.5), u, v, apart);
  return {deg: u.angleTo(v) * 180 / Math.PI, bent: A.len > u.length() * 1.15 || B.len > v.length() * 1.15};
}
function selectM(w) { if (msel !== 'model') paint(msel, mat(msel.c)); msel = w; if (w !== 'model') paint(w, hi); dashUI(); draw(); }
// Dashed lines. The switch sets how new lines are drawn; with a line picked by the move tool it flips that line instead.
let dashed = false; const flipDash = s => { s.d = !s.d; meshFor(s, 0); };
function dashUI() { $('dash').setAttribute('aria-pressed', tool === 'move' && msel !== 'model' ? !!msel.d : dashed); }
$('dash').onclick = () => {
  if (tool === 'move' && msel !== 'model') { const w = msel; flipDash(w); did({dash: [w]}); hint(w.d ? 'That line is dashed now.' : 'That line is solid now.', 4000); return; }
  dashed = !dashed; dashUI(); hint(dashed ? 'New lines will be dashed. To change a line you already drew, pick it with the move tool, then tap this.' : 'New lines will be solid.', 6000);
};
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
  const [a, b] = sel, had = angs.findIndex(p => p.includes(a) && p.includes(b));
  if (had >= 0) { angs.splice(had, 1); angles(); clearSel(); draw(); save(); hint('That angle is gone. Tap two lines to measure again.', 4000); return; } // the same two lines again: take the angle away
  const m = measure(a, b); if (!m) { hint('One of those is a dot. Tap two lines.', 4000); clearSel(); draw(); return; }
  angs.push([a, b]); draw(); save();
  hint(`Angle: ${m.deg.toFixed(1)}°` + (Math.abs(m.deg - 90) > .05 ? `  (${(180 - m.deg).toFixed(1)}° the other way)` : '') + (m.bent ? '  Curved lines are measured end to end.' : ''), 0, true);
}

// ---------- posing the arm ----------
const JN = {shoulder_pan: 'Shoulder turn', shoulder_lift: 'Shoulder lift', elbow_flex: 'Elbow', wrist_flex: 'Wrist bend', wrist_roll: 'Wrist roll', gripper: 'Jaw'}, deg = r => Math.round(r * 180 / Math.PI);
const jointText = L => `${JN[L.joint] ?? L.joint}: ${deg(L.q)}°  (it goes from ${deg(L.lo)}° to ${deg(L.hi)}°)`.replaceAll('-', '−');
function setPose(qs) { // qs: one angle per link, in radians. Held inside each joint's real limits
  links.forEach((L, i) => { if (L.parent < 0) return; L.q = Math.max(L.lo, Math.min(L.hi, qs[i])); L.spin.quaternion.setFromAxisAngle(L.axis, L.q); });
  model.updateMatrixWorld(true); const inv = new THREE.Matrix4().copy(model.matrixWorld).invert();
  links.forEach((L, i) => { const now = inv.clone().multiply(L.spin.matrixWorld); L.homeInv ??= now.clone().invert(); (rel[i] ??= new THREE.Matrix4()).copy(now).multiply(L.homeInv); }); // the first call is at the file pose, and fixes "home"
  strokes.forEach(seat); if (cur?.st) seat(cur.st); if (angs.length) angles();
  for (const r of $('poseP').querySelectorAll('input')) { const L = links[+r.dataset.j]; r.value = deg(L.q); r.nextElementSibling.textContent = String(deg(L.q)).replace('-', '−') + '°'; }
  draw();
}
function posed(from) { const to = links.map(l => l.q); if (from.some((q, i) => Math.abs(q - to[i]) > 1e-6)) { did({q: {from, to}}); axesSoon(); } } // one undo step per drag
function poseUI() { // one slider per joint, in degrees, stopping at the joint's limits
  $('poseP').innerHTML = links.map((L, i) => L.parent < 0 ? '' : `<label class="jr"><span>${JN[L.joint] ?? L.joint}</span><input type="range" data-j="${i}" min="${Math.ceil(L.lo * 180 / Math.PI)}" max="${Math.floor(L.hi * 180 / Math.PI)}" step="1"><output></output></label>`).join('') + '<button id="rest">Back to the starting pose</button>';
}
let slideFrom = null;
$('poseP').addEventListener('input', e => { const i = +e.target.dataset.j; slideFrom ??= links.map(l => l.q); const qs = links.map(l => l.q); qs[i] = e.target.value * Math.PI / 180; setPose(qs); hint(jointText(links[i])); });
$('poseP').addEventListener('change', () => { if (slideFrom) { posed(slideFrom); slideFrom = null; } });
$('poseP').addEventListener('click', e => { if (e.target.id !== 'rest') return; const from = links.map(l => l.q); setPose(links.map(l => l.q0)); posed(from); hint('Arm back in its starting pose.', 4000); });

// ---------- arrow pad: nudge what the move tool has hold of along the nearest axis ----------
let axesT; const axesSoon = () => { clearTimeout(axesT); axesT = setTimeout(() => { buildAxes(); draw(); }, 350); };
function nudge(k) {
  if (tool === 'look') { // the arrows walk the camera round the arm instead
    const a = Math.PI / 12; if (k === 'l' || k === 'r') view.az += k === 'r' ? a : -a; else view.el = Math.max(-1.55, Math.min(1.55, view.el + (k === 'u' ? a : -a)));
    draw(); save(); return;
  }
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
  if (tool === 'look') { view = {t: home.t.clone().add(off), r: home.r, az: -.9, el: .4}; recentre(); draw(); save(); hint('View back to the start.', 3000); return; }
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
// How the view answers a swipe: how fast it turns, and which way. Remembered on this device, for every drawing.
let turnK = 1, flip = false; const SPEED = [[.5, 'slow'], [1, 'normal'], [2, 'fast'], [3.5, 'very fast']];
function turn(dx, dy) { const k = .007 * turnK * (flip ? -1 : 1); view.az -= dx * k; view.el = Math.max(-1.55, Math.min(1.55, view.el + dy * k)); draw(); }
function prefs(keep) { $('speed').textContent = 'Turn speed: ' + (SPEED.find(s => s[0] === turnK) ?? SPEED[1])[1]; $('flip').setAttribute('aria-pressed', flip); if (keep) db('put', 'prefs', {turnK, flip}); }
$('speed').onclick = () => { turnK = SPEED[(SPEED.findIndex(s => s[0] === turnK) + 1) % SPEED.length][0]; prefs(true); hint('Tap again for the next speed. Swipe the view to try it.', 4000); }; // menu stays open so you can tap through the speeds
$('flip').onclick = () => { flip = !flip; prefs(true); closeMenus(); hint(flip ? 'Swipes flipped: swipe left and the view turns the other way.' : 'Swipes back to normal.', 5000); };
function pan(dx, dy) {
  const k = pxSize(view.t), m = V(1, 0, 0).applyQuaternion(cam.quaternion).multiplyScalar(-dx * k).add(V(0, 1, 0).applyQuaternion(cam.quaternion).multiplyScalar(dy * k));
  view.t.add(m); anchor.add(m); draw();
}
const zoom = f => { view.r = Math.max(.08, Math.min(5, view.r * f)); draw(); };
canvas.addEventListener('pointerdown', e => {
  e.preventDefault(); try { canvas.setPointerCapture(e.pointerId); } catch {}
  if (e.pointerType === 'pen' && tool === 'look') { orbit = {id: e.pointerId}; return; }
  if (e.pointerType === 'pen') { penAt = Date.now(); if (fingerDraw) setFinger(false); touches.clear(); if (drawing !== null) end(true); drawing = e.pointerId; begin(e.clientX, e.clientY, e.pressure || .5); flush(); return; }
  if (e.pointerType === 'mouse') { if (e.button === 0 && !e.shiftKey && tool !== 'look') { drawing = e.pointerId; begin(e.clientX, e.clientY, .5); flush(); } else orbit = {id: e.pointerId, pan: e.shiftKey || e.button === 1}; return; }
  if (drawing !== null && !fingerDraw || Date.now() - penAt < 250) return; // palm
  closeMenus();
  touches.set(e.pointerId, {x: e.clientX, y: e.clientY});
  if (touches.size === 1) { tap = {t: Date.now(), moved: 0, n: 1, x: e.clientX, y: e.clientY}; if (fingerDraw && tool !== 'look') { drawing = e.pointerId; begin(e.clientX, e.clientY, .5); flush(); } }
  else { if (tap) tap.n = touches.size; if (drawing !== null) { end(true); drawing = null; } }
});
canvas.addEventListener('pointermove', e => {
  if (e.pointerId === drawing && cur) {
    if (e.pointerType === 'pen') penAt = Date.now();
    const ev = e.getCoalescedEvents?.() ?? []; for (const q of ev.length ? ev : [e]) move(q.clientX, q.clientY, e.pointerType === 'pen' ? q.pressure || .5 : .5);
    flush(); return;
  }
  if (orbit?.id === e.pointerId) { const dx = e.clientX - (orbit.x ?? e.clientX), dy = e.clientY - (orbit.y ?? e.clientY); orbit.x = e.clientX; orbit.y = e.clientY; orbit.pan ? pan(dx, dy) : turn(dx, dy); return; }
  const f = touches.get(e.pointerId); if (!f) return;
  const dx = e.clientX - f.x, dy = e.clientY - f.y; if (tap) tap.moved += Math.hypot(dx, dy);
  if (touches.size === 1) { if (!fingerDraw || tool === 'look') turn(dx, dy); }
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
  const k = {ArrowLeft: 'l', ArrowRight: 'r', ArrowUp: 'u', ArrowDown: 'd'}[e.key]; if (k && (tool === 'move' || tool === 'look')) { e.preventDefault(); nudge(k); } });

// ---------- buttons ----------
const press = (box, key, val) => $(box).querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', b.dataset[key] === val));
let hintT; function hint(s, ms, big = false) { clearTimeout(hintT); $('msg').textContent = s; $('msg').classList.toggle('big', big); if (ms) hintT = setTimeout(() => $('msg').textContent = '', ms); }
function closeMenus() { for (const m of ['view', 'more']) { $(m + 'M').hidden = true; $(m).setAttribute('aria-expanded', false); } for (const [b, m, i] of SIDE) { $(m).hidden = true; $(b).setAttribute('aria-expanded', false); $(i).blur(); } }
const SIDE = [['points', 'pointM', 'pt'], ['planes', 'planeM', 'eq']];
for (const [b, m, i] of SIDE) $(b).onclick = () => { const was = $(m).hidden; closeMenus(); $(m).hidden = !was; $(b).setAttribute('aria-expanded', was); if (was && matchMedia('(pointer:fine)').matches) $(i).focus(); };
for (const m of ['view', 'more']) $(m).onclick = () => { const was = $(m + 'M').hidden; closeMenus(); $(m + 'M').hidden = !was; $(m).setAttribute('aria-expanded', was); };
const TIP = {pen: 'Draw freehand. Start or end on a line you already drew and it joins onto it.', line: 'Drag for a straight line. Start or end on a line you already drew and it joins onto it.', angle: 'Tap two lines to get the angle between them. Angles stay on screen. Tap this button again to clear them.', move: 'Drag the model or a line, or tap one and use the arrows. The middle button puts it back.', look: 'Drag to turn the view. Hold Shift or use two fingers to slide it. The arrows step round the arm; the middle button resets.', pose: 'Drag a part of the arm to bend it at its joint, or use the sliders. Drawings stay on their part.'};
$('tools').onclick = e => { const b = e.target.closest('button'); if (b) { const again = tool === b.dataset.t; tool = b.dataset.t; press('tools', 't', tool); clearSel(); selectM('model'); fromLine = false; setMode(mode);
  if (again && tool === 'angle' && angs.length) { angs = []; angles(); save(); hint('Angles cleared.', 3000); } else hint(TIP[tool] ?? '', 7000); } };
function setMode(m) { mode = m; press('modes', 'm', m); $('dep').hidden = m !== 'air' || !inking() || !!work; $('pad').hidden = tool !== 'move' && tool !== 'look'; $('poseP').hidden = tool !== 'pose' || !links.length; draw(); }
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
  if (b.dataset.h) { const p = planes[+b.dataset.h]; vis(p, !p.hid); listPlanes(); draw(); save(); return; } // hidden: not drawn, and the pen passes through it
  const p = planes[+b.dataset.x]; hideP(p); did({pdel: [p]}); setMode(mode); };
$('lock').onclick = () => setWork(null);
$('fromLine').onclick = () => { closeMenus(); if (!strokes.length) { hint('Draw a line first, then tap it.', 5000); return; } fromLine = true; hint('Tap a line. You get the upright plane that runs through it.'); };
$('finger').onclick = () => { setFinger(!fingerDraw); closeMenus(); hint(fingerDraw ? 'One finger draws. Two fingers move the view.' : 'Fingers move the view. Pencil draws.', 5000); };

// ---------- models ----------
function addMesh(geo, col, into = model, link = -1) {
  geo = toCreasedNormals(geo, .6); geo.boundsTree = new MeshBVH(geo);
  const m = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({color: col, roughness: .6, side: THREE.DoubleSide})); m.raycast = acceleratedRaycast; m.userData.link = link; into.add(m); solid.push(m);
}
function wipeModel() { model.traverse(o => o.geometry?.dispose()); model.clear(); solid = []; links = []; rel = []; }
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
  wipeModel(); const U = armData.unitsPerMetre;
  for (const [i, L] of armData.links.entries()) { // each link: a group placed where its joint sits on the parent, holding a group that the joint turns
    const seatG = new THREE.Group(), spin = new THREE.Group(); seatG.add(spin);
    if (L.parent < 0) model.add(seatG); else { seatG.position.set(...L.xyz); seatG.quaternion.setFromEuler(new THREE.Euler(...L.rpy, 'ZYX')); links[L.parent].spin.add(seatG); }
    links.push({name: L.name, joint: L.joint, parent: L.parent, axis: V(...(L.axis ?? [0, 0, 1])).normalize(), lo: L.lo ?? 0, hi: L.hi ?? 0, q0: L.q0 ?? 0, q: L.q0 ?? 0, spin});
    for (const p of L.parts) {
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(Float32Array.from(new Int16Array(bytes(p.pos)), v => v / U), 3));
      g.setIndex(new THREE.BufferAttribute(new Uint16Array(bytes(p.idx)), 1)); addMesh(g, p.servo ? 0x33383d : 0xffc814, spin, i);
    }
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
function stuckTo(s) { // a drawing saved before the arm could bend: find which link each piece was drawn on (within 3 mm), else it stays put
  return s.s.map(g => { const votes = {}, n = g.length / 4;
    for (let k = 0; k < Math.min(n, 6); k++) { const i = Math.floor(k * (n - 1) / Math.max(1, Math.min(n, 6) - 1)) * 4, o = s.o ?? ZERO; let best = .003, l = -1;
      for (const m of solid) { if (m.userData.link < 0) continue; const c = m.geometry.boundsTree.closestPointToPoint(m.worldToLocal(sa.set(g[i] + o[0], g[i + 1] + o[1], g[i + 2] + o[2])), {}, 0, best); if (c && c.distance < best) { best = c.distance; l = m.userData.link; } }
      votes[l] = (votes[l] ?? 0) + 1; }
    return +Object.entries(votes).sort((a, b) => b[1] - a[1])[0][0]; });
}
async function use(job, resetView = true) {
  await job(); $('name').textContent = modelName; $('back').hidden = modelName === 'SO-101';
  strokes.forEach(s => ink.remove(s.g)); strokes = []; undoS = []; redoS = []; sel = []; angs = []; msel = 'model'; trash(marks);
  work = null; [...planes].forEach(hideP); planeN = 0; setOff(V(0, 0, 0));
  poseUI(); setPose(links.map(l => l.q0)); // file pose first: that is the pose saved drawings are stored in
  frame(); const d = await db('get', 'doc:' + modelName);
  if (d) { for (const s of d.strokes) show(meshFor({c: s.c, s: s.s, ...(s.o && {o: s.o}), ...(s.d && {d: true}), l: s.l ?? stuckTo(s)})); if (d.view) { view = {...d.view, t: V(...d.view.t)}; recentre(); } armMode = d.arm ?? 0; }
  if (d?.pose?.length === links.length && links.length) setPose(d.pose);
  angs = (d?.ang ?? []).map(p => p.map(i => strokes[i])).filter(p => p[0] && p[1]); angles();
  if (d?.off) setOff(V(...d.off)); axesOn = d?.axes ?? true; $('axes').setAttribute('aria-pressed', axesOn);
  buildAxes(); for (const q of d?.planes ?? []) { const p = makePlane(q); showP(p); if (q.on) setWork(p, true); if (q.hid) vis(p, true); } for (const q of d?.points ?? []) { const p = makePoint(q.slice(0, 3)); showP(p); if (q[3]) vis(p, true); }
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
const saveNow = () => { clearTimeout(saveT); if (home) return db('put', 'doc:' + modelName, {strokes: strokes.map(s => ({c: s.c, s: s.s, l: s.l, ...(s.o?.some(Boolean) && {o: s.o}), ...(s.d && {d: 1})})), ...(links.length && {pose: links.map(l => l.q)}), ...(angs.length && {ang: angs.map(p => p.map(s => strokes.indexOf(s)))}), arm: armMode, view: {...view, t: view.t.toArray()}, off: off.toArray(), axes: axesOn, planes: planes.filter(p => !p.pt).map(p => ({a: p.a, b: p.b, c: p.c, d: p.d, ...(p === work && {on: true}), ...(p.hid && {hid: true})})), points: planes.filter(p => p.pt).map(p => p.hid ? [...p.pt, 1] : p.pt)}); };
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
  const pf = await db('get', 'prefs'); if (pf) { turnK = SPEED.some(s => s[0] === pf.turnK) ? pf.turnK : 1; flip = !!pf.flip; } prefs();
  const m = await db('get', 'model');
  try { await use(m ? () => loadFile(m.name, m.buf) : loadArm); } catch (x) { if (!m) throw x; await use(loadArm); }
  $('load').remove();
  if (!strokes.length) hint(matchMedia('(hover: hover) and (pointer: fine)').matches ? 'Drag to draw. To turn the view, pick the Look tool (or right-drag). Scroll zooms.' : 'Draw with your Pencil. One finger turns the arm, two fingers move and zoom.');
} catch { $('lt').textContent = 'The arm did not load. Reload the page to try again.'; $('lp').remove(); }
