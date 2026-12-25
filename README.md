# SO-101 3D sketch

A Safari app for iPad. The SO-101 robot arm is loaded in, you draw on and around it in 3D with Apple Pencil, and you move the view with your fingers. Used to sketch ideas for changing the arm.

Source artifact: https://claude.ai/artifact/W59arf6qPT6Am3Saz7BJqi

Live: https://sriramnat100.github.io/so101-3d-sketch/

## What it can do

| Tool | How |
|---|---|
| Draw | Pencil draws on the arm or in the air. One finger turns the view, two fingers move and zoom. |
| Joining lines | With the pen or the line tool, start or end on a line you already drew and the new one joins onto it (onto its end, if you are close to one). A pen stroke between two lines at different depths is eased so it meets both. |
| Dashed lines | The dashed button next to Size. On: new pen and straight lines are dashed. To change a line you already drew, pick it with the move tool, then tap the button. |
| Look around | The round-arrow tool: drag turns the view (handy with a mouse), Shift-drag slides it. The arrow pad steps the camera round the arm in 15° steps and the middle button resets the view. With a mouse, right-drag also turns and the wheel zooms. |
| Pose the arm | The jointed-arm tool: drag a part to bend it at its own joint, or use the six sliders. Joints stop at the real SO-101 limits. Lines drawn on a part stay on that part. "Back to the starting pose" undoes it all. |
| Lines that go with the arm | A line drawn on a plane or in the air follows the arm when you bend it, if it touches the arm or touches a line that does. An end at a joint or on a part sticks there; with both ends held the line stretches between them. An end resting on another line slides along it so the line keeps its direction, which keeps a forward/up triangle square. |
| Lengths | Every straight line shows its length in mm. Tap the number and type a new one. "Resize line" changes the line: the end that is held (by the arm or another line) stays put. "Label only" changes just what the label says, not the line: type a number, or a name like x or y for doing the math. That label has its colours swapped so you can tell, and "Real length" puts the true number back. Turn the numbers off with "Show line lengths" in the ⋯ menu. |
| Axes | X (red), Y (green) and Z (blue) run from the origin across the whole floor grid, with ticks and numbers in mm. Turn them off in the "..." menu. |
| Move | Pick the four-arrow tool, then drag the model or a single line. Or tap one and use the arrow pad on the right (arrow keys work too). The middle button puts it back where it started. |
| Plot point | Left side button. Type `100, 0, 150` (x, y, z in mm). |
| Plot equation | Left side button. Type `z = 50` or `2x + y - z = 100` (mm) to add a plane. Or tap "From a line I drew", then tap a line, to get the upright plane through it and its equation. |
| Draw on a plane | In the Plot equation list, tap "Draw on". Every line then lands on that plane until you tap the yellow chip to stop. |
| Swipe feel | "..." menu: "Turn speed" cycles slow, normal, fast, very fast. "Flip swipe direction" makes a swipe turn the view the opposite way. Both are remembered on the device. |
| Hide | The eye button next to each plane or point hides it. A hidden plane is not drawn and the pen passes through it. |
| Angle | Pick the angle tool and tap two lines. It draws the arc at the corner and shows the number. Angles stay on screen and follow their lines. Tap an angle's number to type a new one: "Set angle" swings the line whose far end is freer, "Label only" just renames it (a number, or a name like x or θ). "Delete" takes that one angle off; its lines stay. Tap the same two lines to remove one, or tap the angle tool again to clear them all. |
| Eraser | Pick the eraser, then "Whole line" or "Small part". Whole line removes every line you rub over. Small part removes only the bit under the eraser (the ring shows its size; the Size slider changes it). What is left of a line is still that line, so it keeps its name, its length number and its angles. Undo brings back erased lines and their angles. |
| Save | "..." menu: save a picture (PNG) or a 3D file (GLB). |

## Files

| File | What it is |
|---|---|
| `index.html` | Page, styles and toolbar |
| `app.js` | The app (three.js) |
| `arm.json` | The SO-101 as seven jointed links: meshes in each link's own frame, plus joint origins, axes and limits from the official URDF |
| `tools/build_arm.py` | Rebuilds `arm.json` from the old fixed-pose file and `Simulation/SO101` in TheRobotStudio/SO-ARM100 (needs numpy) |

## Improvement brief

Make my SO-101 3D sketch app much better: https://claude.ai/artifact/W59arf6qPT6Am3Saz7BJqi

Read all of its files first (index.html, app.js, arm.json). Update that same artifact, and keep my saved drawings working.

What it is: a Safari app for my iPad. The SO-101 robot arm is loaded in, I draw on and around it in 3D with Apple Pencil, and I move the view with my fingers. I use it to sketch ideas for changing the arm. It should feel as good as a top iPad drawing app like Procreate or Feather, but with its own look.

Improve these, in this order:
1. Pencil feel: almost no lag, smooth lines, natural pressure, solid palm rejection. Hovering shows where the line will land in 3D.
2. Drawing in the air: this is the hardest part, because it's tough to tell how deep a line is. Find a better way than the current grid and depth slider. Consider drawing on planes I place, snapping to the arm or existing lines, and shadows that show depth.
3. Editing: select lines, then move, rotate, scale, copy, recolor or delete them. Add mirror drawing, and hold at the end of a stroke to snap it to a clean line, circle or arc.
4. Solid shapes: turn a closed sketch into a solid by pulling it, so I can mock up brackets and mounts. Show sizes in mm and export those solids as STL.
5. Posing: drag the arm's joints within their real limits, with drawings staying attached to the part they're on. The joint data is in Simulation/SO101/so101_new_calib.urdf at github.com/TheRobotStudio/SO-ARM100. arm.json has one fixed pose baked in, so rebuild it from the original meshes.
6. Looks: better lighting, materials and shadows, and a clean interface that stays out of the way.

Rules:
- Keep it simple. I should be able to open it and draw right away with no tutorial.
- Keep everything that already works: undo, eraser, opening STL/OBJ/GLB files, saving, and dark mode.
- Keep it smooth on an iPad with hundreds of lines on screen.
- Get 1 and 2 feeling great before adding the rest.
- Test each feature, including two-finger gestures and exports, and look at screenshots before you finish. Tell me what you couldn't test on a real iPad.

Make the design decisions yourself. Only ask me if you're truly stuck.
