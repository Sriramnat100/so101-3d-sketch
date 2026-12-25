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
const axes = new THREE.Group(), planes3 = new THREE.Group(), marks = new THREE.Group(), lens = new THREE.Group(); scene.add(axes, planes3, marks, lens); // lens: the length written beside each straight line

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
  // Each length sits beside the middle of its line, clear of it, on the side facing away from the middle of the drawing: the numbers of a triangle land outside it.
  let cx = 0, cy = 0, nv = 0; // A line too short on screen shows no number.
  for (const t of lens.children) { const u = t.userData, a = sa.copy(u.a).add(off).project(cam), b = sb.copy(u.b).add(off).project(cam);
    u.dx = (b.x - a.x) * innerWidth / 2; u.dy = (b.y - a.y) * innerHeight / 2; u.mx = (a.x + b.x) * innerWidth / 4; u.my = (a.y + b.y) * innerHeight / 4;
    t.visible = Math.hypot(u.dx, u.dy) > 56 && a.z < 1 && b.z < 1; if (t.visible) { cx += u.mx; cy += u.my; nv++; } }
  for (const t of lens.children) { if (!t.visible) continue; const u = t.userData, l = Math.hypot(u.dx, u.dy); let nx = -u.dy / l, ny = u.dx / l; const away = nx * (u.mx - cx / nv) + ny * (u.my - cy / nv);
    if (Math.abs(away) > 4 ? away < 0 : ny < 0 || !ny && nx < 0) { nx = -nx; ny = -ny; }
    const hw = u.px * u.ar / 2, hh = u.px / 2, k = Math.abs(nx) * hw + Math.abs(ny) * hh + 7; t.center.set(.5 - nx * k / (2 * hw), .5 - ny * k / (2 * hh)); }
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
  mats.ink?.color.copy(css('ink')); buildAxes(); lengths(true); draw();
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
function undo() { const o = undoS.pop(); if (!o) return; o.add?.forEach(hide); o.del?.forEach(show); o.padd?.forEach(hideP); o.pdel?.forEach(showP); if (o.mv) { setPos(o.mv.w, o.mv.from); buildAxes(); } if (o.q) { setPose(o.q.from); buildAxes(); } o.dash?.forEach(flipDash); o.geo?.forEach(e => { e.s.s = e.from; if (e.lf) e.s.l = e.lf; meshFor(e.s, 0); }); o.lab?.forEach(e => e.from === undefined ? delete e.s.n : e.s.n = e.from); o.adel?.forEach(p => { if (!angs.some(q => q.includes(p[0]) && q.includes(p[1]))) angs.push(p); }); redoS.push(o); sync(); }
function redo() { const o = redoS.pop(); if (!o) return; o.del?.forEach(hide); o.add?.forEach(show); o.pdel?.forEach(hideP); o.padd?.forEach(showP); if (o.mv) { setPos(o.mv.w, o.mv.to); buildAxes(); } if (o.q) { setPose(o.q.to); buildAxes(); } o.dash?.forEach(flipDash); o.geo?.forEach(e => { e.s.s = e.to; if (e.lt) e.s.l = e.lt; meshFor(e.s, 0); }); o.lab?.forEach(e => e.to === undefined ? delete e.s.n : e.s.n = e.to); o.adel?.forEach(p => { const i = angs.indexOf(p); if (i >= 0) angs.splice(i, 1); }); undoS.push(o); sync(); }
function sync() { $('undo').disabled = !undoS.length; $('redo').disabled = !redoS.length; $('clear').disabled = !strokes.length; clearSel(); angles(); lengths(); if (msel !== 'model') strokes.includes(msel) ? paint(msel, hi) : msel = 'model'; dashUI(); listPlanes(); draw(); save(); }
function setOff(v) { off.copy(v); model.position.copy(off); ink.position.copy(off); marks.position.copy(off); lens.position.copy(off); $('home0').hidden = off.lengthSq() < 1e-10; }
const posOf = w => w === 'model' ? off.clone() : V(...(w.o ?? [0, 0, 0]));
function setPos(w, v) { if (w === 'model') setOff(v); else { w.o = v.toArray(); seat(w); if (angs.length) angles(); lengths(); } }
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
  closeMenus(); hint(''); closeEd();
  cam.updateMatrixWorld();
  if (tool !== 'erase' && !fromLine) { const t = tagAt(x, y); if (t) { cur = {tag: t, x, y, x0: x, y0: y}; return; } } // on a length or an angle: a tap opens it for typing
  if (fromLine) { planeFrom(x, y, 18); return; }
  if (tool === 'erase') { cur = rub ? {rub: {orig: new Map(), born: new Set(), box: new Map(), angs: [...angs]}, x, y} : {erase: [], x, y}; wipe(x, y); return; }
  if (tool === 'angle') { pick(x, y, 18); return; }
  if (tool === 'pose') { // grab a part and swing it about its own joint
    const h = links.length ? onArm(x, y, true) : null, L = links[h?.link];
    if (!L || L.parent < 0) { hint(!links.length ? 'Posing works on the SO-101 arm, not on files you open.' : 'Grab a part that moves: an arm segment, the wrist or the jaw. Or use the sliders.', 5000); return; }
    cur = {pose: {i: h.link, grab: L.spin.worldToLocal(h.p.clone()), from: links.map(l => l.q)}, x, y}; glue = grip(); return;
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
  if (cur.tag) { cur.x = x; cur.y = y; return; }
  if (cur.erase || cur.rub) { const n = Math.ceil(Math.hypot(x - cur.x, y - cur.y) / (cur.rub ? Math.max(4, rubR() * .6) : 8)); for (let i = 1; i <= n; i++) wipe(cur.x + (x - cur.x) * i / n, cur.y + (y - cur.y) * i / n); cur.x = x; cur.y = y; return; }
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
  if (k.tag) { cur = null; if (!cancel && Math.hypot(k.x - k.x0, k.y - k.y0) < 8) openEd(k.tag); return; }
  if (k.erase) { cur = null; if (k.erase.length) did({del: k.erase, adel: angs.filter(p => k.erase.includes(p[0]) || k.erase.includes(p[1]))}); return; } // adel: the angles that go with those lines, so undo brings them back too
  if (k.rub) { cur = null; $('ring').hidden = true; const geo = [], del = [], add = [...k.rub.born].filter(s => strokes.includes(s)); // one undo step for the whole rub
    for (const [s, o] of k.rub.orig) if (strokes.includes(s)) geo.push({s, from: o.s, to: s.s, lf: o.l, lt: s.l}); else { s.s = o.s; s.l = o.l; meshFor(s, 0); del.push(s); }
    if (geo.length || del.length || add.length) did({geo, del, add, adel: k.rub.angs.filter(p => del.includes(p[0]) || del.includes(p[1]))}); return; }
  if (k.pose) { cur = null; if (cancel) { setPose(k.pose.from); if (glue) carry(glue, new Map()); glue = null; } else posed(k.pose.from); return; }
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
// The small eraser rubs out only the part of a line that is under it. The longest piece left is still that line, so it keeps its name, its length
// number and its angles; any other pieces become lines of their own. A line's points are never changed in place, so undo can put the old ones back.
let rub = false; const VP = new THREE.Matrix4(), q4 = new THREE.Vector4(), rubR = () => 5 + 1.5 * +$('size').value; // its radius on screen follows the Size slider
function rubAt(x, y) {
  const R = rubR(), K = cur.rub, ring = $('ring'); let any = false; ring.hidden = false; ring.style.cssText = `left:${x}px;top:${y}px;width:${2 * R}px;height:${2 * R}px`;
  cam.updateMatrixWorld(); VP.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
  const P = (s, k, i) => { at(sa, s, k, i).add(off); q4.set(sa.x, sa.y, sa.z, 1).applyMatrix4(VP); return [(q4.x / q4.w + 1) / 2 * innerWidth, (1 - q4.y / q4.w) / 2 * innerHeight, q4.w]; };
  const mix = (g, i, t) => [0, 1, 2, 3].map(j => g[i + j] + (g[i + 4 + j] - g[i + j]) * t), long = r => { let d = 0; for (let i = 4; i < r.length; i += 4) d += Math.hypot(r[i] - r[i - 4], r[i + 1] - r[i - 3], r[i + 2] - r[i - 2]); return d; };
  // Where each line is on screen is worked out once per rub (the view cannot turn while you rub), so most lines cost one box test per step.
  const box = s => { let b = K.box.get(s); if (!b) { b = [1e9, 1e9, -1e9, -1e9]; for (const [n, g] of s.s.entries()) for (let i = 0; i < g.length; i += 4) { const p = P(s, n, i); if (p[2] <= 0) { b = [-1e9, -1e9, 1e9, 1e9]; break; } b[0] = Math.min(b[0], p[0]); b[1] = Math.min(b[1], p[1]); b[2] = Math.max(b[2], p[0]); b[3] = Math.max(b[3], p[1]); } K.box.set(s, b); } return b; };
  for (const s of [...strokes]) { const bx = box(s); if (x < bx[0] - R || x > bx[2] + R || y < bx[1] - R || y > bx[3] + R) continue;
    const groups = []; let open = false, cut = false; // groups: runs of points that still hang together. open: the next run carries straight on from the last one
    s.s.forEach((g, n) => { if (!g.length) return; let join = open; open = false;
      const keep = run => { if (run.length < 8 && g.length > 4 || run.length >= 8 && long(run) < 8e-4) return false; join && groups.length ? groups.at(-1).push([run, s.l[n]]) : groups.push([[run, s.l[n]]]); return true; }; // crumbs under 0.8 mm go too
      let a = P(s, n, 0), run = g.slice(0, 4);
      if (g.length === 4) { if (a[2] > 0 && Math.hypot(a[0] - x, a[1] - y) < R) cut = true; else open = keep(run); return; } // a dot
      for (let i = 0; i + 4 < g.length; i += 4) { const b = P(s, n, i + 4); let t1 = 1, t2 = 0;
        if (a[2] > 0 && b[2] > 0) { const dx = b[0] - a[0], dy = b[1] - a[1], fx = a[0] - x, fy = a[1] - y, A = dx * dx + dy * dy, B = fx * dx + fy * dy, C = fx * fx + fy * fy - R * R;
          if (A < 1e-6) { if (C < 0) { t1 = 0; t2 = 1; } } // seen end on
          else { const D = B * B - A * C; if (D > 0) { const r = Math.sqrt(D), k1 = Math.max(0, (-B - r) / A), k2 = Math.min(1, (-B + r) / A), T = k => k * a[2] / ((1 - k) * b[2] + k * a[2]); // T: from a spot along the line on screen to that spot along it in 3D (far ends look squashed)
            if (k1 < k2) { t1 = T(k1); t2 = T(k2); } } } }
        if (t1 < t2) { cut = true; if (t1 > 1e-4) run.push(...mix(g, i, t1)); keep(run); join = false; run = t2 < 1 - 1e-4 ? [...mix(g, i, t2), ...g.slice(i + 4, i + 8)] : g.slice(i + 4, i + 8); }
        else run.push(...g.slice(i + 4, i + 8));
        a = b; }
      open = keep(run); });
    if (!cut) continue; any = true; K.box.delete(s); if (!K.born.has(s) && !K.orig.has(s)) K.orig.set(s, {s: s.s, l: s.l});
    if (!groups.length) { hide(s); K.born.delete(s); continue; }
    const size = G => G.reduce((d, [r]) => d + long(r), 0); let main = 0; groups.forEach((G, i) => { if (size(G) > size(groups[main])) main = i; });
    groups.forEach((G, i) => { const pieces = G.map(([r]) => r.map(v => +v.toFixed(5))), ls = G.map(([, l]) => l);
      if (i === main) { s.s = pieces; s.l = ls; meshFor(s, 0); } else { const p = meshFor({c: s.c, s: pieces, l: ls, ...(s.o && {o: [...s.o]}), ...(s.d && {d: true})}); show(p); K.born.add(p); } }); }
  if (any) { lengths(); if (angs.length) angles(); } draw();
}
function wipe(x, y) { if (cur.rub) return rubAt(x, y); for (const s of [...strokes]) if (near(s, x, y, 12) !== null) { hide(s); cur.erase.push(s); draw(); } }

// ---------- angle between two lines ----------
const HI = '#ff9d00', hi = new THREE.MeshBasicMaterial({color: HI});
const paint = (s, m) => s.g.children.forEach(c => c.material = m);
function clearSel() { sel.forEach(s => paint(s, mat(s.c))); sel = []; }
function angles() { trash(marks); angs = angs.filter(p => strokes.includes(p[0]) && strokes.includes(p[1]) && measure(p[0], p[1], p)); } // redraw every kept angle from where its lines are now
function corner(a, b) { // the corner two lines make: where it is and each line's direction away from it; null if one of them is only a dot
  const ends = s => { let len = 0; for (const g of s.s) for (let i = 4; i < g.length; i += 4) len += Math.hypot(g[i] - g[i - 4], g[i + 1] - g[i - 3], g[i + 2] - g[i - 2]); return {e: tips(s), len}; };
  const A = ends(a), B = ends(b); if (A.e[0].distanceTo(A.e[1]) < 1e-4 || B.e[0].distanceTo(B.e[1]) < 1e-4) return null;
  // The two ends that sit closest together are the corner; each line is measured pointing away from it.
  let c = [0, 0], cd = Infinity; for (const i of [0, 1]) for (const j of [0, 1]) { const d = A.e[i].distanceTo(B.e[j]); if (d < cd) { cd = d; c = [i, j]; } }
  const u = A.e[1 - c[0]].clone().sub(A.e[c[0]]), v = B.e[1 - c[1]].clone().sub(B.e[c[1]]), apart = cd > .2 * Math.min(u.length(), v.length());
  return {A, B, c, u, v, apart, th: u.angleTo(v), P: apart ? A.e[c[0]] : A.e[c[0]].clone().add(B.e[c[1]]).multiplyScalar(.5)};
}
function measure(a, b, pair) { // draws the angle between two lines. pair: the kept angle it belongs to, so its number can be tapped and typed over
  const g = corner(a, b); if (!g) return null; showAngle(g.P, g.u, g.v, g.apart, pair);
  return {deg: g.th * 180 / Math.PI, bent: g.A.len > g.u.length() * 1.15 || g.B.len > g.v.length() * 1.15};
}
function selectM(w) { if (msel !== 'model') paint(msel, mat(msel.c)); msel = w; if (w !== 'model') paint(w, hi); dashUI(); draw(); }
// Dashed lines. The switch sets how new lines are drawn; with a line picked by the move tool it flips that line instead.
let dashed = false; const flipDash = s => { s.d = !s.d; meshFor(s, 0); };
function dashUI() { $('dash').setAttribute('aria-pressed', tool === 'move' && msel !== 'model' ? !!msel.d : dashed); }
$('dash').onclick = () => {
  if (tool === 'move' && msel !== 'model') { const w = msel; flipDash(w); did({dash: [w]}); hint(w.d ? 'That line is dashed now.' : 'That line is solid now.', 4000); return; }
  dashed = !dashed; dashUI(); hint(dashed ? 'New lines will be dashed. To change a line you already drew, pick it with the move tool, then tap this.' : 'New lines will be solid.', 6000);
};
function showAngle(P, u, v, apart, pair) { // the arc, a faint wedge and the number, drawn at the corner P between directions u and v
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
  const own = pair?.n, s = own !== undefined ? label(shown(own, '°'), '#8a4b00', '#fff', 26) : label((th * 180 / Math.PI).toFixed(1) + '°', '#14171a', HI, 26); /* a label you typed in has its colours swapped */ s.position.copy(P).addScaledVector(mid.normalize(), R * 1.5); if (pair) s.userData.edit = {ang: pair}; marks.add(s);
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
  const pr = [a, b], m = measure(a, b, pr); if (!m) { hint('One of those is a dot. Tap two lines.', 4000); clearSel(); draw(); return; }
  angs.push(pr); draw(); save();
  hint(`Angle: ${m.deg.toFixed(1)}°` + (Math.abs(m.deg - 90) > .05 ? `  (${(180 - m.deg).toFixed(1)}° the other way)` : '') + (m.bent ? '  Curved lines are measured end to end.' : '') + '  Tap the number to type a new one.', 0, true);
}

// ---------- the length of every straight line, and typing a new length or angle ----------
let lensOn = true, edit = null; const mmText = d => String(+(d * 1000).toFixed(1));
// What you type into the box. A plain number gets its unit when shown; anything else (x, y, F) is a name and is shown as it is.
const typed = () => $('edv').value.trim().replace(',', '.').replace(/[−–—]/g, '-'), isNum = n => /^-?(\d+\.?\d*|\.\d+)$/.test(n), shown = (n, unit) => isNum(n) ? n + unit : n;
function lengths(fresh) { // one number per straight line, in the line's own colour. A label is redrawn only when its number or colour changes
  const keep = new Set();
  if (lensOn) for (const s of strokes) { if (!straight(s)) continue; const [a, b] = tips(s), d = a.distanceTo(b); if (d < 1e-4) continue;
    const own = s.n !== undefined, text = own ? shown(s.n, ' mm') : mmText(d) + ' mm', key = text + s.c + own; let t = s.tag; // s.n: a number or a name (x, F) you typed over the real length. It shows with its colours swapped, so you can tell
    if (!t || t.userData.key !== key || fresh) { if (t) { lens.remove(t); t.material.map.dispose(); t.material.dispose(); }
      const ink = s.c === 'ink', fg = ink ? '#' + css('bg').getHexString() : '#fff', bg = ink ? '#' + css('ink').getHexString() : s.c;
      t = s.tag = own ? label(text, ink ? '#14171a' : bg, ink ? '#9aa3ab' : '#fff', isNum(s.n) ? 19 : 23) : label(text, fg, bg, 19); /* a name is short, so it is drawn a little bigger */ Object.assign(t.userData, {key, edit: {len: s}}); }
    if (t.parent !== lens) lens.add(t); t.position.copy(a).add(b).multiplyScalar(.5); t.userData.a = a; t.userData.b = b; keep.add(t); }
  for (const t of [...lens.children]) if (!keep.has(t)) lens.remove(t);
}
function tagAt(x, y) { // the length or angle number under the pointer, if there is one
  let best = null, bd = Infinity;
  for (const t of [...marks.children, ...lens.children]) { const u = t.userData; if (!u.edit || !t.visible) continue; const p = t.getWorldPosition(sa).project(cam), hw = u.px * u.ar / 2, hh = u.px / 2;
    const cx = (p.x + 1) / 2 * innerWidth + (.5 - t.center.x) * 2 * hw, cy = (1 - p.y) / 2 * innerHeight - (.5 - t.center.y) * 2 * hh, d = Math.hypot(x - cx, y - cy);
    if (Math.abs(x - cx) <= Math.max(hw + 5, 18) && Math.abs(y - cy) <= Math.max(hh + 5, 16) && d < bd) { bd = d; best = u.edit; } } // where two numbers overlap, the one whose middle is nearer
  return best;
}
function openEd(e) { // e: {len: line} or {ang: [line, line]}. Shows the box to type the new value into, with the lines it is about lit up
  const g = e.ang && corner(...e.ang); if (e.ang && !g) return; edit = e; closeMenus();
  const real = e.len ? mmText(tips(e.len)[0].distanceTo(tips(e.len)[1])) : (g.th * 180 / Math.PI).toFixed(1), own = (e.len ?? e.ang).n, unit = e.len ? ' mm' : '°';
  $('edk').textContent = e.len ? 'Length' : 'Angle'; $('edu').textContent = unit.trim(); $('eds').textContent = e.len ? 'Resize line' : 'Set angle'; $('edr').textContent = e.len ? 'Real length' : 'Real angle'; $('edr').hidden = own === undefined; $('edd').hidden = !e.ang; $('ed').hidden = false;
  $('edv').value = own ?? real; $('edv').focus(); $('edv').select();
  clearSel(); sel = e.len ? [e.len] : [...e.ang]; sel.forEach(s => paint(s, hi)); draw();
  hint(own !== undefined ? `You typed this label in. The real ${e.len ? 'length' : 'angle'} is ${real}${unit}.` : `Type a number, or a name like x. “${e.len ? 'Resize line' : 'Set angle'}” moves the line. “Label only” just changes what it says.`);
}
function closeEd() { if (!edit) return; edit = null; $('ed').hidden = true; $('edv').blur(); clearSel(); if (msel !== 'model') paint(msel, hi); hint(''); draw(); }
$('ed').onsubmit = ev => { ev.preventDefault(); const e = edit, s = typed(), v = isNum(s) ? +s : NaN; if (!e) return;
  if (e.len ? !(v >= .5 && v <= 5000) : !(v >= 0 && v <= 180)) { hint(e.len ? 'To resize the line, type a length in mm, like 120. For a name like x, tap “Label only”.' : 'To set the angle, type a number from 0 to 180. For a name like x, tap “Label only”.', 6000); $('edv').select(); return; }
  closeEd(); e.len ? setLen(e.len, v / 1000) : setAng(e.ang, v * Math.PI / 180); };
$('edl').onclick = () => { const e = edit, s = typed(); if (!e) return; // what the label says changes; the line or angle does not
  if (!s || s.length > 16) { hint('Type a number, or a short name like x.', 4000); $('edv').select(); return; }
  closeEd(); relabel(e.len ?? e.ang, isNum(s) ? String(+(+s).toFixed(2)) : $('edv').value.trim(), !!e.len); };
$('edr').onclick = () => { const e = edit; if (e) { closeEd(); relabel(e.len ?? e.ang, undefined, !!e.len); } };
function relabel(o, n, isLen) { // o: a line, or a kept angle (its pair of lines). n: what to show in place of the real value; undefined shows the real value again
  if (!(isLen ? strokes : angs).includes(o) || o.n === n) return; const from = o.n; n === undefined ? delete o.n : o.n = n; did({lab: [{s: o, from, to: n}]});
  hint(n === undefined ? `Showing the real ${isLen ? 'length' : 'angle'} again.` : `Label set to ${shown(n, isLen ? ' mm' : '°')}. The ${isLen ? 'line' : 'angle'} itself has not changed.`, 5000);
}
$('edd').onclick = () => { const e = edit; if (!e?.ang) return; closeEd(); const i = angs.indexOf(e.ang); if (i < 0) return; angs.splice(i, 1); did({adel: [e.ang]}); hint('Angle deleted. Its lines are still there. Undo brings it back.', 5000); }; // takes one angle off the drawing
$('edx').onclick = closeEd; $('edv').onkeydown = e => { if (e.key === 'Escape') closeEd(); };
$('lenB').onclick = () => { lensOn = !lensOn; $('lenB').setAttribute('aria-pressed', lensOn); lengths(); closeMenus(); draw(); save(); };
function reshape(G, pre, msg, more) { // move the lines in pre, let every line joined to them follow, and make it one undo step (with anything in `more`)
  const X = settle(G, links.map(() => I4), links.map(() => Q0), pre); carry(G, X); const geo = bake(G);
  if (geo.length || more) did({geo, ...more}); else draw(); hint(msg + (geo.length > 1 ? ' Lines joined to it followed.' : ''), 5000);
}
function setLen(s, len) { // the end that is held more firmly stays put (the start, if it is a tie); the other end moves along the line
  if (!strokes.includes(s)) return; const G = grip(), n = G.all.find(n => n.s === s), P = n.tips[rank(n, 1) > rank(n, 0) ? 1 : 0], k = len / n.tips[0].distanceTo(n.tips[1]);
  const lab = s.n !== undefined && [{s, from: s.n, to: undefined}]; delete s.n; // a resized line shows its real length again
  reshape(G, new Map([[s, {m: new THREE.Matrix4().makeTranslation(P.x, P.y, P.z).scale(V(k, k, k)).multiply(tM.makeTranslation(-P.x, -P.y, -P.z)), q: Q0}]]), `Length set to ${mmText(len)} mm.`, lab && {lab});
}
function setAng(pair, th) { // one line swings about its end of the corner: the one whose far end is held less firmly (the second line you picked, if it is a tie)
  const [a, b] = pair; if (!strokes.includes(a) || !strokes.includes(b)) return; const g = corner(a, b); if (!g) return;
  const G = grip(), node = s => G.all.find(n => n.s === s), isA = rank(node(a), 1 - g.c[0]) < rank(node(b), 1 - g.c[1]), piv = isA ? g.A.e[g.c[0]] : g.B.e[g.c[1]];
  let n = g.u.clone().cross(g.v); if (n.length() < 1e-6 * g.u.length() * g.v.length()) { // the lines lie along each other: swing in the plane you draw on, or else the one you are looking at
    const w = (isA ? g.u : g.v).clone().normalize(); n = work ? work.n.clone() : cam.getWorldDirection(V()); n.addScaledVector(w, -n.dot(w)); if (n.length() < 1e-3) n.set(-w.y, w.x, 0); if (n.length() < 1e-3) n.set(0, -w.z, w.y); }
  const q = new THREE.Quaternion().setFromAxisAngle(n.normalize(), (th - g.th) * (isA ? -1 : 1));
  const lab = pair.n !== undefined && [{s: pair, from: pair.n, to: undefined}]; delete pair.n; // an angle you set shows its real number again
  reshape(G, new Map([[isA ? b : a, {m: I4, q: Q0}], [isA ? a : b, {m: new THREE.Matrix4().compose(piv, q, V(1, 1, 1)).multiply(tM.makeTranslation(-piv.x, -piv.y, -piv.z)), q}]]), `Angle set to ${+(th * 180 / Math.PI).toFixed(1)}°.`, lab && {lab}); // the other line is told to stay, or it would swing along with the first
}

// ---------- loose lines that touch the arm, or touch a line that does, go where it goes ----------
// A loose line is one that was not drawn on a part (it is on a plane, or in the air). Only its two ends are looked at.
// An end at a joint or on a part sticks there. An end resting on another line slides along it, so the line keeps its direction.
// With both ends held the line stretches between them; with one end held it rides along with that part.
const Q0 = new THREE.Quaternion(), tN = new THREE.Matrix4(), box = new THREE.Box3(), XYZ = [V(1, 0, 0), V(0, 1, 0), V(0, 0, 1)];
const probe = new THREE.Raycaster(); probe.firstHitOnly = true; probe.far = .03;
const straight = s => s.s.length === 1 && s.s[0].length === 8;
let glue = null; // while the arm is being bent: who touches what, as it was when the bending began
function armAll(p) { // the parts this spot is on: within 4 mm of a surface, with one part's walls on both sides of it, or on its bone. p: in the model's frame. Gives link -> how far
  const w = p.clone().add(off), out = new Map();
  links.forEach((L, i) => { let d = Infinity; const ms = [];
    for (const m of L.ms) { if (!box.copy(m.geometry.boundingBox).applyMatrix4(m.matrixWorld).expandByScalar(.03).containsPoint(w)) continue; ms.push(m);
      const c = m.geometry.boundsTree.closestPointToPoint(m.worldToLocal(sa.copy(w)), {}, 0, .004); if (c) d = Math.min(d, c.distance); }
    if (d > .004) for (const a of XYZ) { probe.set(w, a); if (!probe.intersectObjects(ms, false).length) continue; probe.set(w, sb.copy(a).negate()); if (probe.intersectObjects(ms, false).length) { d = .004; break; } }
    // A moving part's bone runs from its own joint to the next joint along. Seen along the hinge, a spot within 10 mm of it is on that part:
    // the middle of the arm is where its skeleton gets drawn, and some parts are open there.
    if (d > .004 && L.parent >= 0) for (const C of links) { if (links[C.parent] !== L) continue;
      const o = V().setFromMatrixPosition(L.spin.matrixWorld), bn = V().setFromMatrixPosition(C.spin.matrixWorld).sub(o), ax = [L, C].map(K => K.axis.clone().transformDirection(K.spin.matrixWorld));
      const a = Math.abs(ax[0].dot(bn)) <= Math.abs(ax[1].dot(bn)) ? ax[0] : ax[1], v = w.clone().sub(o), t = v.dot(a); if (Math.abs(t) > .045) continue;
      v.addScaledVector(a, -t); bn.addScaledVector(a, -bn.dot(a)); const f = Math.max(0, Math.min(1, v.dot(bn) / (bn.lengthSq() || 1))); if (v.addScaledVector(bn, -f).length() <= .01) { d = .004; break; } }
    if (d <= .004) out.set(i, d); });
  return out;
}
const armAt = p => { let l = -1, bd = Infinity; for (const [i, d] of armAll(p)) if (d < bd) { bd = d; l = i; } return l; };
function jointAt(p, dir) { // is this end at a joint, within 10 mm of the line it turns about? Gives the link that joint turns, or -1. A line running along that axis does not count
  let best = .01, j = -1;
  links.forEach((L, i) => { if (L.parent < 0) return; const a = L.axis.clone().transformDirection(L.spin.matrixWorld); if (Math.abs(a.dot(dir)) > .9) return;
    const v = p.clone().add(off).sub(sa.setFromMatrixPosition(L.spin.matrixWorld)), t = v.dot(a), d = v.addScaledVector(a, -t).length(); if (d < best && Math.abs(t) < .045) { best = d; j = i; } });
  return j;
}
function touch(P, p, tol) { // which piece of a line (P: its points as they lie now) comes within tol of the spot p; -1 if none
  let k = -1;
  for (const [n, a] of P.entries()) for (let i = 0; i < a.length; i += 3) { const j = Math.min(i + 3, a.length - 3), dx = a[j] - a[i], dy = a[j + 1] - a[i + 1], dz = a[j + 2] - a[i + 2], l = dx * dx + dy * dy + dz * dz;
    const t = l ? Math.max(0, Math.min(1, ((p.x - a[i]) * dx + (p.y - a[i + 1]) * dy + (p.z - a[i + 2]) * dz) / l)) : 0, d = Math.hypot(a[i] + dx * t - p.x, a[i + 1] + dy * t - p.y, a[i + 2] + dz * t - p.z);
    if (d <= tol) { tol = d; k = n; } }
  return k;
}
function grip() { // who touches what, as things stand now
  model.updateMatrixWorld(true);
  const all = strokes.map(s => { const n = {s, tips: tips(s), r: s.s[0][3] ?? .001, free: s.l.every(l => l < 0), str: straight(s), bb: new THREE.Box3()};
    n.P = s.s.map((g, k) => { const a = []; for (let i = 0; i < g.length; i += 4) { at(sa, s, k, i); n.bb.expandByPoint(sa); a.push(sa.x, sa.y, sa.z); } return a; }); return n; });
  for (const n of all) { if (!n.free || n.tips[0].distanceTo(n.tips[1]) < 1e-4) continue;
    const dir = n.tips[1].clone().sub(n.tips[0]).normalize();
    n.t = n.tips.map((p, e) => { const T = {j: jointAt(p, dir), arm: -1, hosts: []};
      for (const h of all) { if (h === n) continue; const tol = n.r + h.r + .0015; if (h.bb.distanceToPoint(p) > tol) continue; const k = touch(h.P, p, tol); if (k < 0) continue;
        T.hosts.push({h, k, end: h.tips.findIndex(q => q.distanceTo(p) <= tol)}); (h.by ??= []).push({n, e}); }
      if (T.j < 0) T.arm = armAt(p); return T; });
    // Worked out now, while the arm is still where the lines were drawn against it:
    n.t.forEach((T, e) => T.j >= 0 && runs(n, e, T.j)); if (n.t.every(T => T.j < 0 && T.arm < 0)) n.t.some(T => T.hosts.length) ? n.bd = -1 : body(n); }
  return {all, rel0: rel.map(m => m.clone().invert()), s0: new Map(strokes.map(s => [s, s.s]))};
}
// How firmly an end is held: 2 by the arm, 1 by another line, 0 not at all. A line drawn on a part counts as 1 at both ends.
const rank = (n, e) => { const T = n.t?.[e]; return !T ? 1 : T.j >= 0 || T.arm >= 0 || T.hosts.some(c => !c.h.free) ? 2 : T.hosts.length ? 1 : 0; };
function body(n) { // neither end touches anything: the part the middle of the line runs through, if it does (3 of 12 spots along it)
  if (n.bd !== undefined) return n.bd; const v = {}, P = n.P.flat(), N = P.length / 3 - 1;
  for (let k = 1; k <= 12; k++) { const f = k / 13 * N, i = Math.min(N - 1, Math.floor(f)), t = f - i, q = V(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]).lerp(sb.set(P[i * 3 + 3], P[i * 3 + 4], P[i * 3 + 5]), t);
    for (const l of armAll(q).keys()) v[l] = (v[l] ?? 0) + 1; }
  const top = Object.entries(v).sort((a, b) => b[1] - a[1])[0]; return n.bd = top && top[1] >= 3 ? +top[0] : -1;
}
function runs(n, e, j) { // a line that starts at a joint and ends in the air: if it runs along the part that joint turns (48 mm of it or more) it rides that part, else the part before the joint
  n.rn ??= []; if (n.rn[e] !== undefined) return n.rn[e]; const a = n.tips[e], b = n.tips[1 - e], len = a.distanceTo(b), par = links[j].parent; let c = 0, p = 0;
  for (let d = .008; d <= Math.min(len, .12); d += .008) { const m = armAll(a.clone().lerp(b, d / len)); if (m.has(j)) c++; if (m.has(par)) p++; }
  return n.rn[e] = c >= 6 && c > p ? j : par;
}
function sim(a, b, a2, b2, q0) { // the move that carries a line's ends a, b onto a2, b2: turn (starting from the turn q0), stretch, slide
  const u = b.clone().sub(a), v = b2.clone().sub(a2), q = q0.clone(), ok = u.length() > 1e-9 && v.length() > 1e-9, k = ok ? v.length() / u.length() : 1;
  if (ok) q.premultiply(new THREE.Quaternion().setFromUnitVectors(u.clone().applyQuaternion(q0).normalize(), v.normalize()));
  return {m: new THREE.Matrix4().compose(a2, q, V(k, k, k)).multiply(tM.makeTranslation(-a.x, -a.y, -a.z)), q};
}
function settle(G, Mm, Mq, pre) { // where every loose line goes. Mm, Mq: how each link has moved since the grip (matrix, turn). pre: lines already moved by hand. Gives line -> {m, q}
  const X = new Map(pre), drop = new Set(), mv = (i, p) => p.clone().applyMatrix4(Mm[i]);
  const fq = i => { while (links[i].parent >= 0 && links[links[i].parent].parent >= 0) i = links[i].parent; return links[i].parent < 0 ? Q0 : Mq[i]; }; // the swing of the whole arm about its base: a line that keeps its direction still swings round with that
  const kind = (n, e) => { const T = n.t[e]; // how this end is held: S = stuck to that link, L = resting on those lines, neither = loose
    if (T.j >= 0) return {S: links[T.j].parent, j: T.j};
    const on = T.hosts.find(c => !c.h.free && !X.has(c.h.s) && c.h.s.l[c.k] >= 0); if (on) return {S: on.h.s.l[on.k]}; // on a line that is drawn on a part
    const L = T.hosts.filter(c => c.h.free || X.has(c.h.s)); if (L.length && !drop.has(T)) return {L: L.sort((a, b) => X.has(b.h.s) - X.has(a.h.s))};
    return T.arm >= 0 ? {S: T.arm} : {}; };
  const meet = (P1, d1, P2, d2) => { const c = d1.clone().cross(d2), l = c.lengthSq(); if (l < .0025 * d1.lengthSq() * d2.lengthSq()) return null; // under 3 degrees apart: no clear crossing
    const t = P2.clone().sub(P1).cross(d2).dot(c) / l; return t < -3 || t > 6 || Math.abs(t) < .002 ? null : P1.clone().addScaledVector(d1, t); }; // not if the line would shrink to nothing or grow out of all proportion
  const lineOf = c => { const h = c.h, x = X.get(h.s); if (!h.str) return null; // the straight line a host lies along
    if (x) { const a = h.tips[0].clone().applyMatrix4(x.m); return [a, h.tips[1].clone().applyMatrix4(x.m).sub(a)]; }
    if (!h.t || c.end < 0 || !kind(h, c.end).L) return null; const o = kind(h, 1 - c.end); // not placed yet, but its far end is stuck: it will keep its direction from there
    return o.S >= 0 ? [mv(o.S, h.tips[1 - c.end]), h.tips[c.end].clone().sub(h.tips[1 - c.end]).applyQuaternion(fq(o.S))] : null; };
  const slide = (n, e, a2, d) => { let soft = null, past = null; // the end resting on another line goes to where this line, keeping its direction from a2, crosses it
    for (const c of kind(n, e).L) { const x = X.get(c.h.s), l = lineOf(c), C = l && meet(a2, d, l[0], l[1]);
      if (C) { const f = x ? C.clone().sub(l[0]).dot(l[1]) / l[1].lengthSq() : .5; if (f > -.05 && f < 1.05) return C; past ??= C; } // a crossing on the line itself beats one out beyond its end
      if (x) soft ??= n.tips[e].clone().applyMatrix4(x.m); }
    return past ?? soft; };
  const hostAt = (n, e) => { for (const c of kind(n, e).L ?? []) { const x = X.get(c.h.s); if (x) return {p: n.tips[e].clone().applyMatrix4(x.m), q: x.q}; } return null; };
  const put = (n, a2, b2, q) => X.set(n.s, sim(n.tips[0], n.tips[1], a2, b2, q));
  const ride = (n, i) => X.set(n.s, {m: Mm[i], q: Mq[i]});
  const hang = (n, p, to, q) => X.set(n.s, {m: new THREE.Matrix4().compose(to, q, V(1, 1, 1)).multiply(tM.makeTranslation(-p.x, -p.y, -p.z)), q});
  const one = n => { const k = [kind(n, 0), kind(n, 1)], S = k.map(q => q.S >= 0); // place one line if enough is known. Truthy when placed
    if (S[0] && S[1]) return put(n, mv(k[0].S, n.tips[0]), mv(k[1].S, n.tips[1]), Mq[k[0].S]);
    for (const e of [0, 1]) if (S[e]) { const f = 1 - e, p = mv(k[e].S, n.tips[e]), q = fq(k[e].S);
      if (!k[f].L) return ride(n, k[e].j >= 0 ? runs(n, e, k[e].j) : k[e].S);
      const c = slide(n, f, p, n.tips[f].clone().sub(n.tips[e]).applyQuaternion(q)); return c && (e ? put(n, c, p, q) : put(n, p, c, q)); }
    const H = [0, 1].map(e => hostAt(n, e));
    if (k[0].L && k[1].L) return H[0] && H[1] && put(n, H[0].p, H[1].p, H[0].q);
    for (const e of [0, 1]) if (k[e].L) return H[e] && hang(n, n.tips[e], H[e].p, H[e].q);
    const l = n.bd ?? -1; return l >= 0 && ride(n, l); }; // neither end is held: it rides the part its middle runs through, if any
  const todo = G.all.filter(n => n.t && !X.has(n.s));
  for (let g = 3 * todo.length + 3; g-- > 0;) {
    let any = false; for (const n of todo) if (!X.has(n.s) && one(n)) any = true; if (any) continue;
    const left = todo.filter(n => !X.has(n.s)); let hit; // stuck: loosen one thing, then go round again
    const find = f => left.some(n => [0, 1].some(e => f(n, e, kind(n, e)) && (hit = [n, e])));
    if (find((n, e, k) => k.L && n.t[e].arm >= 0)) drop.add(hit[0].t[hit[1]]); // the line it rests on leads nowhere: the part it sits on holds it instead
    else if (find((n, e, k) => k.S >= 0)) { const [n, e] = hit, k = kind(n, e); ride(n, k.j >= 0 ? runs(n, e, k.j) : k.S); }
    else if (find((n, e) => hostAt(n, e))) { const [n, e] = hit, H = hostAt(n, e); hang(n, n.tips[e], H.p, H.q); }
    else { const n = left.find(n => n.by?.some(c => X.has(c.n.s))); if (!n) break; const c = n.by.find(c => X.has(c.n.s)), x = X.get(c.n.s), p = c.n.tips[c.e]; hang(n, p, p.clone().applyMatrix4(x.m), x.q); } // a placed line rests an end on it
  }
  return X;
}
function carry(G, X) { // give each moved line its new points, worked out from how it lay when the grip was taken
  const now = new Set();
  for (const [s, x] of X) { const from = G.s0.get(s); if (!from) continue; let far = 0;
    const to = from.map((g, k) => { const R = relOf(s.l[k]), o = s.o ?? ZERO, out = []; tN.copy(R).invert();
      for (let i = 0; i < g.length; i += 4) { sa.set(g[i] + o[0], g[i + 1] + o[1], g[i + 2] + o[2]); const x0 = sa.x, y0 = sa.y, z0 = sa.z; sa.applyMatrix4(R).applyMatrix4(x.m).applyMatrix4(tN);
        far = Math.max(far, Math.abs(sa.x - x0), Math.abs(sa.y - y0), Math.abs(sa.z - z0)); out.push(sa.x - o[0], sa.y - o[1], sa.z - o[2], g[i + 3]); } return out; });
    if (far < 2e-6) continue; s.s = to; meshFor(s, 0); now.add(s); }
  for (const s of G.was ?? []) if (!now.has(s)) { s.s = G.s0.get(s); meshFor(s, 0); }
  G.was = now;
}
function bake(G) { const geo = []; for (const s of G.was ?? []) { s.s = s.s.map(g => g.map(v => +v.toFixed(5))); meshFor(s, 0); geo.push({s, from: G.s0.get(s), to: s.s}); } return geo; } // settle the new points for good; gives the undo record
const since = G => { const Mm = rel.map((r, i) => r.clone().multiply(G.rel0[i])); return [Mm, Mm.map(m => new THREE.Quaternion().setFromRotationMatrix(m))]; }; // how far each link has come since the grip

// ---------- posing the arm ----------
const JN = {shoulder_pan: 'Shoulder turn', shoulder_lift: 'Shoulder lift', elbow_flex: 'Elbow', wrist_flex: 'Wrist bend', wrist_roll: 'Wrist roll', gripper: 'Jaw'}, deg = r => Math.round(r * 180 / Math.PI);
const jointText = L => `${JN[L.joint] ?? L.joint}: ${deg(L.q)}°  (it goes from ${deg(L.lo)}° to ${deg(L.hi)}°)`.replaceAll('-', '−');
function setPose(qs) { // qs: one angle per link, in radians. Held inside each joint's real limits
  links.forEach((L, i) => { if (L.parent < 0) return; L.q = Math.max(L.lo, Math.min(L.hi, qs[i])); L.spin.quaternion.setFromAxisAngle(L.axis, L.q); });
  model.updateMatrixWorld(true); const inv = new THREE.Matrix4().copy(model.matrixWorld).invert();
  links.forEach((L, i) => { const now = inv.clone().multiply(L.spin.matrixWorld); L.homeInv ??= now.clone().invert(); (rel[i] ??= new THREE.Matrix4()).copy(now).multiply(L.homeInv); }); // the first call is at the file pose, and fixes "home"
  strokes.forEach(seat); if (cur?.st) seat(cur.st); if (glue) carry(glue, settle(glue, ...since(glue))); if (angs.length) angles(); lengths();
  for (const r of $('poseP').querySelectorAll('input')) { const L = links[+r.dataset.j]; r.value = deg(L.q); r.nextElementSibling.textContent = String(deg(L.q)).replace('-', '−') + '°'; }
  draw();
}
function posed(from) { const to = links.map(l => l.q), G = glue; glue = null; // one undo step per drag, with the lines that followed the arm in it
  if (from.some((q, i) => Math.abs(q - to[i]) > 1e-6)) { did({q: {from, to}, geo: G ? bake(G) : []}); axesSoon(); } else if (G) { carry(G, new Map()); draw(); } }
function poseUI() { // one slider per joint, in degrees, stopping at the joint's limits
  $('poseP').innerHTML = links.map((L, i) => L.parent < 0 ? '' : `<label class="jr"><span>${JN[L.joint] ?? L.joint}</span><input type="range" data-j="${i}" min="${Math.ceil(L.lo * 180 / Math.PI)}" max="${Math.floor(L.hi * 180 / Math.PI)}" step="1"><output></output></label>`).join('') + '<button id="rest">Back to the starting pose</button>';
}
let slideFrom = null;
$('poseP').addEventListener('input', e => { const i = +e.target.dataset.j; if (!slideFrom) { slideFrom = links.map(l => l.q); glue = grip(); } const qs = links.map(l => l.q); qs[i] = e.target.value * Math.PI / 180; setPose(qs); hint(jointText(links[i])); });
$('poseP').addEventListener('change', () => { if (slideFrom) { posed(slideFrom); slideFrom = null; } });
$('poseP').addEventListener('click', e => { if (e.target.id !== 'rest') return; const from = links.map(l => l.q); glue = grip(); setPose(links.map(l => l.q0)); posed(from); hint('Arm back in its starting pose.', 4000); });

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
function prefs(keep) { $('speed').textContent = 'Turn speed: ' + (SPEED.find(s => s[0] === turnK) ?? SPEED[1])[1]; $('flip').setAttribute('aria-pressed', flip); press('rubs', 'r', rub ? '1' : '0'); if (keep) db('put', 'prefs', {turnK, flip, rub}); }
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
    else if (tap?.n === 1 && tap.moved < 10 && !fingerDraw && fromLine) planeFrom(tap.x, tap.y, 26); else if (tap?.n === 1 && tap.moved < 10 && !fingerDraw && tool !== 'erase' && tagAt(tap.x, tap.y)) openEd(tagAt(tap.x, tap.y)); else if (tap?.n === 1 && tap.moved < 10 && !fingerDraw && tool === 'angle') pick(tap.x, tap.y, 26);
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
const TIP = {erase: 'Rub over lines to erase them. “Whole line” takes the whole line. “Small part” takes only the bit you rub; the Size slider sets how big the eraser is.', pen: 'Draw freehand. Start or end on a line you already drew and it joins onto it.', line: 'Drag for a straight line. Start or end on a line you already drew and it joins onto it. Tap its length to resize it, or to label it with a name like x.', angle: 'Tap two lines to get the angle between them. Tap an angle’s number to set it, label it with a name like x, or delete it. Tap this button again to clear them all.', move: 'Drag the model or a line, or tap one and use the arrows. The middle button puts it back.', look: 'Drag to turn the view. Hold Shift or use two fingers to slide it. The arrows step round the arm; the middle button resets.', pose: 'Drag a part of the arm to bend it at its joint, or use the sliders. Lines that touch the arm go with it.'};
$('tools').onclick = e => { const b = e.target.closest('button'); if (b) { const again = tool === b.dataset.t; tool = b.dataset.t; press('tools', 't', tool); clearSel(); selectM('model'); fromLine = false; closeEd(); setMode(mode);
  if (again && tool === 'angle' && angs.length) { angs = []; angles(); save(); hint('Angles cleared.', 3000); } else hint(TIP[tool] ?? '', 7000); } };
function setMode(m) { mode = m; press('modes', 'm', m); $('modes').hidden = tool === 'erase'; $('rubs').hidden = tool !== 'erase'; $('dep').hidden = m !== 'air' || !inking() || !!work; $('pad').hidden = tool !== 'move' && tool !== 'look'; $('poseP').hidden = tool !== 'pose' || !links.length; draw(); }
function recentre() { anchor.copy(view.t); $('depth').value = 0; dv = 0; }
$('rubs').onclick = e => { const b = e.target.closest('button'); if (!b) return; rub = b.dataset.r === '1'; prefs(true); hint(rub ? 'Rub out just part of a line. The Size slider sets how big the eraser is.' : 'Rub over a line to erase all of it.', 5000); };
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
  const m = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({color: col, roughness: .6, side: THREE.DoubleSide})); m.raycast = acceleratedRaycast; m.userData.link = link; into.add(m); solid.push(m); geo.computeBoundingBox(); links[link]?.ms.push(m);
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
    for (;;) { const {done, value} = await rd.read(); if (done) break; parts.push(value); n += value.length; if ($('lp')) $('lp').value = Math.min(1, n / 1562460); } // the loading bar is gone if the page opened on a file of yours
    armData = JSON.parse(await new Blob(parts).text());
  }
  wipeModel(); const U = armData.unitsPerMetre;
  for (const [i, L] of armData.links.entries()) { // each link: a group placed where its joint sits on the parent, holding a group that the joint turns
    const seatG = new THREE.Group(), spin = new THREE.Group(); seatG.add(spin);
    if (L.parent < 0) model.add(seatG); else { seatG.position.set(...L.xyz); seatG.quaternion.setFromEuler(new THREE.Euler(...L.rpy, 'ZYX')); links[L.parent].spin.add(seatG); }
    links.push({name: L.name, joint: L.joint, parent: L.parent, axis: V(...(L.axis ?? [0, 0, 1])).normalize(), lo: L.lo ?? 0, hi: L.hi ?? 0, q0: L.q0 ?? 0, q: L.q0 ?? 0, spin, ms: []});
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
  if (d) { for (const s of d.strokes) show(meshFor({c: s.c, s: s.s, ...(s.o && {o: s.o}), ...(s.d && {d: true}), ...(s.n !== undefined && {n: s.n}), l: s.l ?? stuckTo(s)})); if (d.view) { view = {...d.view, t: V(...d.view.t)}; recentre(); } armMode = d.arm ?? 0; }
  if (d?.pose?.length === links.length && links.length) setPose(d.pose);
  angs = (d?.ang ?? []).map(p => { const pr = [strokes[p[0]], strokes[p[1]]]; if (p[2] !== undefined) pr.n = p[2]; return pr; }).filter(p => p[0] && p[1]); angles(); // a third entry is the label typed over that angle
  if (d?.off) setOff(V(...d.off)); axesOn = d?.axes ?? true; $('axes').setAttribute('aria-pressed', axesOn); lensOn = d?.len ?? true; $('lenB').setAttribute('aria-pressed', lensOn); closeEd(); glue = null;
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
let saveT, dirty = false; const save = () => { dirty = true; clearTimeout(saveT); saveT = setTimeout(saveNow, 400); };
// Only a tab where something changed saves: a second tab left open in the background must not write its old drawing over a newer one.
const saveNow = () => { clearTimeout(saveT); if (!dirty) return; dirty = false; if (home) return db('put', 'doc:' + modelName, {strokes: strokes.map(s => ({c: s.c, s: s.s, l: s.l, ...(s.o?.some(Boolean) && {o: s.o}), ...(s.d && {d: 1}), ...(s.n !== undefined && {n: s.n})})), ...(links.length && {pose: links.map(l => l.q)}), ...(angs.length && {ang: angs.map(p => [strokes.indexOf(p[0]), strokes.indexOf(p[1]), ...(p.n !== undefined ? [p.n] : [])])}), arm: armMode, view: {...view, t: view.t.toArray()}, off: off.toArray(), axes: axesOn, ...(!lensOn && {len: false}), planes: planes.filter(p => !p.pt).map(p => ({a: p.a, b: p.b, c: p.c, d: p.d, ...(p === work && {on: true}), ...(p.hid && {hid: true})})), points: planes.filter(p => p.pt).map(p => p.hid ? [...p.pt, 1] : p.pt)}); };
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
  const pf = await db('get', 'prefs'); if (pf) { turnK = SPEED.some(s => s[0] === pf.turnK) ? pf.turnK : 1; flip = !!pf.flip; rub = !!pf.rub; } prefs();
  const m = await db('get', 'model');
  try { await use(m ? () => loadFile(m.name, m.buf) : loadArm); } catch (x) { if (!m) throw x; await use(loadArm); }
  $('load').remove();
  if (!strokes.length) hint(matchMedia('(hover: hover) and (pointer: fine)').matches ? 'Drag to draw. To turn the view, pick the Look tool (or right-drag). Scroll zooms.' : 'Draw with your Pencil. One finger turns the arm, two fingers move and zoom.');
} catch { $('lt').textContent = 'The arm did not load. Reload the page to try again.'; $('lp').remove(); }
