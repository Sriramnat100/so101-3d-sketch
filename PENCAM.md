# Pen in the air (experiment)

Hold your hand (or a pen) up in front of the camera. A 3D cursor follows it in the scene, and you can draw a line there.

It is off until you pick **⋯ → Pen in the air (experiment)**. The camera only turns on then, and **Turn camera off** stops it.

## How to use it

| Do this | What happens |
|---|---|
| Show your hand to the camera | An orange cursor appears. A thin line drops from it to the floor so you can see where it sits |
| Move left/right, up/down | The cursor moves the same way on screen |
| Push your hand towards the screen | The cursor goes deeper into the scene. Pull back and it comes towards you |
| Pinch thumb and index finger | Draws while pinched |
| Hold **Space**, or hold the **Hold to draw** button | Also draws. Use this when you are holding a real pen |
| **Set centre** (or press **C**) | Your hand's spot right now becomes the middle of the view |
| **Pinch draws** off | Stops pinch from drawing. A hand gripping a pen always looks pinched, so turn this off with a real pen |
| **Plot equation → Draw on** a plane first | The air pen stays exactly on that plane, so the depth wobble goes away |

Lines made this way are normal lines: undo, save, the eraser and the move tool all work on them.

## How it works

| Part | Choice |
|---|---|
| Tracking | Google's MediaPipe Hand Landmarker (21 points on the hand), running in the page |
| Tracked point | Halfway between thumb tip and index tip, where you grip a pen. It is the grip, not the pen's tip |
| Left/right, up/down | Where that point is in the camera picture |
| Depth | How big the hand looks. Half the size means twice as far |
| Smoothing | A One Euro filter: steady when still, quick when moving. Depth is smoothed harder |
| Scale | About 50 cm of hand travel crosses the height of the view, so zooming in gives finer control |

## Why hand tracking, and not the others

| Approach | Extra props | Depth | Why not first |
|---|---|---|---|
| **Hand tracking (chosen)** | None | Coarse, from hand size | – |
| Coloured cap on the pen tip | Bright cap or tape | Coarse, from blob size | Breaks when the room light changes; needs a colour set-up step each time |
| Printed marker on the pen (ArUco / AprilTag) | Printed 2–3 cm tag | Real distance | Estimated to work only to about half a metre; vanishes when the pen turns |
| Apple Pencil hover | – | None | Safari gives no hover height, and hover only reaches 12 mm |
| iPad depth sensors (TrueDepth, LiDAR) | – | – | Web pages cannot use them |

## What to expect

- **Depth is coarse.** It comes from one camera, so expect a centimetre or two of wobble, more when the hand tilts.
- **It tracks the grip, not the pen tip.** The pen's point is 2–3 cm away from the cursor's spot.
- **Made for a camera facing you** (a laptop webcam, or an iPad standing up). An iPad lying flat looks at the ceiling, and the directions will feel wrong.
- **First start downloads roughly 10–20 MB** (the tracker and its 8 MB model; not measured exactly), then the browser keeps them.

## Tested, and not tested

Tested in a desktop browser with a fake camera feed (a photo of a hand, moved and resized by a script): the tracker finds the hand, the cursor moves the right way in all three directions, Space and the hold button draw, undo and redo work, a plane lock keeps the line exactly on the plane, losing the hand ends the line, and turning off stops the camera.

Not tested: a real camera, a real moving hand, a hand holding a pen, pinch on and off in real use, any iPad, and Safari.

## Notes for whoever merges this

- `pencam.js` holds everything. `app.js` gains one line (`window.sketch = …`) and `index.html` one script tag.
- The tracker is pinned to `@mediapipe/tasks-vision@0.10.35`. Versions 1.0 and later send usage metrics to Google with no off switch; 0.10.35 does not.
- `index.html` loads `app.js?v=5`. `app.js` changed on this branch, so bump that number when merging.

## What would make it better

- A second camera, or a printed marker of known size, for real depth.
- Moving the tracked point from the grip to the pen tip (the pen's direction can be guessed from the finger bones).
- Running the tracker in a worker so drawing stays smooth on slower iPads.
- A "tablet lying flat" setting that swaps the directions.
