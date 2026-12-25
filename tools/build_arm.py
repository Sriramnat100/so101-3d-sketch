"""Rebuild arm.json as a jointed arm.

The old arm.json held the 17 SO-101 visual meshes with one pose baked into the
vertices. This script works out which joint angles that pose was (by fitting the
official URDF against the baked parts), moves every part back into its own link's
frame, and writes the joint tree (origins, axes, limits) next to the geometry.
The fitted pose is kept as "pose0": drawings saved before this change are stored
in that pose, so they still line up.

Usage:  python tools/build_arm.py OLD_ARM_JSON SO101_DIR OUT_JSON
        SO101_DIR is Simulation/SO101 from github.com/TheRobotStudio/SO-ARM100
"""
import base64, json, sys, xml.etree.ElementTree as ET
import numpy as np
np.seterr(all='ignore')  # macOS numpy prints false matmul warnings

old_path, so101, out_path = sys.argv[1:4]
Q = 20000  # vertex units per metre, same as before

def rpy(r, p, y):
    cr, sr, cp, sp, cy, sy = np.cos(r), np.sin(r), np.cos(p), np.sin(p), np.cos(y), np.sin(y)
    return np.array([[cy*cp, cy*sp*sr - sy*cr, cy*sp*cr + sy*sr], [sy*cp, sy*sp*sr + cy*cr, sy*sp*cr - cy*sr], [-sp, cp*sr, cp*cr]])
def T(xyz, r):
    m = np.eye(4); m[:3, :3] = rpy(*r); m[:3, 3] = xyz; return m
def rot(axis, q):
    a = np.asarray(axis, float); a /= np.linalg.norm(a); K = np.array([[0, -a[2], a[1]], [a[2], 0, -a[0]], [-a[1], a[0], 0]])
    m = np.eye(4); m[:3, :3] = np.eye(3) + np.sin(q)*K + (1 - np.cos(q))*K@K; return m
def nums(s): return [float(v) for v in s.split()]
def stl(path):  # binary STL -> unique-ish vertex cloud
    raw = np.fromfile(path, dtype=np.uint8)[84:]
    tri = raw.reshape(-1, 50)[:, 12:48].copy().view('<f4').reshape(-1, 3)
    return tri.astype(float)

root = ET.parse(f'{so101}/so101_new_calib.urdf').getroot()
links = {}
for l in root.findall('link'):
    vis = []
    for v in l.findall('visual'):
        o = v.find('origin'); mesh = v.find('geometry/mesh').get('filename')
        vis.append((mesh.split('/')[-1][:-4], T(nums(o.get('xyz')), nums(o.get('rpy')))))
    links[l.get('name')] = {'vis': vis, 'parent': None}
for j in root.findall('joint'):
    if j.get('type') != 'revolute': continue
    o, lim = j.find('origin'), j.find('limit')
    links[j.find('child').get('link')].update(parent=j.find('parent').get('link'), joint=j.get('name'), xyz=nums(o.get('xyz')), rpy=nums(o.get('rpy')),
                                              axis=nums(j.find('axis').get('xyz')), lo=float(lim.get('lower')), hi=float(lim.get('upper')))
order = ['base_link']
while True:
    nxt = [n for n, l in links.items() if l['parent'] in order and n not in order]
    if not nxt: break
    order += nxt
order = [n for n in order if links[n]['vis']]
print('links:', order)

old = json.load(open(old_path)); parts = []
for p in old:
    parts.append({'name': p['name'], 'servo': p['servo'], 'idx': p['idx'], 'v': np.frombuffer(base64.b64decode(p['pos']), dtype='<i2').reshape(-1, 3) / Q})
assert len(parts) == sum(len(links[n]['vis']) for n in order)
k = 0
for n in order:
    links[n]['parts'] = parts[k:k + len(links[n]['vis'])]; k += len(links[n]['vis'])
    for (mesh, _), p in zip(links[n]['vis'], links[n]['parts']): assert mesh == p['name'], (mesh, p['name'])

clouds = {}
def miss(n, W):  # how far the baked parts sit from the URDF meshes placed by W (mean distance to the nearest original vertex, metres)
    e = []
    for (mesh, Tv), p in zip(links[n]['vis'], links[n]['parts']):
        if mesh not in clouds: c = np.unique(np.round(stl(f'{so101}/assets/{mesh}.stl'), 5), axis=0); clouds[mesh] = c[::max(1, len(c) // 30000)]
        inv = np.linalg.inv(W @ Tv); v = p['v'][::max(1, len(p['v']) // 250)] @ inv[:3, :3].T + inv[:3, 3]  # baked points, taken into the mesh's own frame
        e.append(np.sqrt(((v[:, None, :] - clouds[mesh][None, :, :]) ** 2).sum(-1).min(1)))
    return float(np.mean(np.concatenate(e)))

world = {'base_link': np.eye(4)}; pose0 = {}
print(f"base_link: baked points sit {miss('base_link', np.eye(4))*1000:.2f} mm from the URDF meshes")
for n in order[1:]:
    l = links[n]; J = world[l['parent']] @ T(l['xyz'], l['rpy'])
    lo, hi = l['lo'] - .3, l['hi'] + .3
    for _ in range(6):  # coarse-to-fine search for the joint angle
        qs = np.linspace(lo, hi, 61); es = [miss(n, J @ rot(l['axis'], q)) for q in qs]; i = int(np.argmin(es)); lo, hi = qs[max(i - 1, 0)], qs[min(i + 1, 60)]
    q = qs[i]
    if abs(q - round(q * 20) / 20) < .003: q = round(q * 20) / 20  # the pose was typed in round numbers; use them exactly
    pose0[l['joint']] = q; world[n] = J @ rot(l['axis'], q)
    print(f"{l['joint']:14s} q0 = {q:+.4f} rad ({np.degrees(q):+7.2f} deg)  limits [{np.degrees(l['lo']):.0f}, {np.degrees(l['hi']):.0f}]  fit {miss(n, world[n])*1000:.2f} mm")

out = {'unitsPerMetre': Q, 'links': []}; worst = 0
for n in order:
    l = links[n]; inv = np.linalg.inv(world[n]); ps = []
    for p in l['parts']:
        loc = p['v'] @ inv[:3, :3].T + inv[:3, 3]; q = np.round(loc * Q).astype('<i2')
        back = (q / Q) @ world[n][:3, :3].T + world[n][:3, 3]; worst = max(worst, np.abs(back - p['v']).max())
        ps.append({'name': p['name'], 'servo': p['servo'], 'pos': base64.b64encode(q.tobytes()).decode(), 'idx': p['idx']})
    e = {'name': n, 'parent': order.index(l['parent']) if l['parent'] else -1, 'parts': ps}
    if l['parent']: e.update(joint=l['joint'], xyz=l['xyz'], rpy=l['rpy'], axis=l['axis'], lo=l['lo'], hi=l['hi'], q0=round(float(pose0[l['joint']]), 5))
    out['links'].append(e)
json.dump(out, open(out_path, 'w'), separators=(',', ':'))
print(f'round trip: parts land within {worst*1000:.3f} mm of where they were baked')
