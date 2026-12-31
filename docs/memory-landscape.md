# The memory landscape

The Atlas draws a module as land. What you remember stands high; what you are forgetting wears down into the sea.
The numbers come from the [memory model](memory-model.md), which this work does not change.

![The demo student's landscape today](landscape-today.jpg)
![The same land on exam day if nothing more is done](landscape-exam-day.jpg)

## What each thing means

| You see | It is | Exactly |
|---|---|---|
| Height | Estimated chance of recalling the topic | Straight-line scale. The summit is the estimate; the slopes only lead to it |
| Waterline | About 40% | 0.375, where the rounded figure turns to 40% |
| Green | About 70% and up | 0.675, where the app starts to say "likely" |
| Trees and birds | The same line as green | They stand only on ground above 0.675. Birds fly only in warm light, never over an estimate |
| Lines on the slopes | Every 10% | |
| Mist | Uncertainty | Width of the 80% range: none at 25 points, full at 85, and full where there are no answers |
| Gullies | What has gone since the topic was last answered | 1 − estimate now ÷ estimate at that answer |
| Closeness | Likeness of the notes behind two topics | TF-IDF cosine over names, key facts and linked passages |
| Ridge between two hills | They are among each other's closest relations | At most three each, and only between near ones |
| Sun and warm light / moon and cold light | What happened / what is estimated | The scrubber line is solid, then dashed, and a badge says which. On a phone the sun and moon sit at or just under the horizon, so that nothing shines behind the words |
| Dashed shoreline | The other state being compared | Today's when looking ahead, without the plan when the plan is on, last visit's on return |
| Numbered lamps | The best fifteen minutes, in order | Hidden for past dates, where they would mean nothing |

The fine texture is only there so that a place can be recognised. It can cut into a slope but never raises land and
never touches a summit. `test/landscape.test.ts` holds it to that. Waves, foam, wet sand, clouds, stars, trees swaying and drifting mist
carry no information. Silt in the water shows only while the land is wearing down.

## The best fifteen minutes

For each topic: expected recall on exam day after one question today, minus expected recall if left alone, both from the
model. A multiple-choice question is taken as 3 minutes with reading, a written one as 4½. An exact search picks the
combination that fits and adds up to the most (one question per topic; gains under one point are ignored). Topics answered in the last 12 hours rest, and one whose remaining questions are all on an open mock exam is left out. The test compares it with
every possible combination.

It is often not the weakest topic: one nearly gone may need several visits, one about to slip can be caught in one.

## Decisions

| Decision | Why | Cost |
|---|---|---|
| Places are worked out once and stored in `concept_places`, per module and topic key | A map that rearranges itself never becomes familiar. New topics find a free spot; nobody moves, even after a re-import | The layout slowly becomes less than ideal as a module grows |
| Places are shared by everyone on a module | They come from the notes only, never from answers, so the table has no user in it. Students can read it, not write it | |
| The past is recomputed with only the answers given by then | It shows what the model would have said that day, not hindsight | Up to 40 snapshots per topic, all taken in one pass over the answers |
| Hand-written WebGL2, no library | No build step here, and one screen does not justify a 3D engine | About 540 lines of rendering code to look after |
| It stops drawing when nothing moves, and lowers resolution, not frame rate, on slow devices | Battery. Once still, it redraws once at full sharpness | A slow device looks softer while moving |
| A set started from the landscape ends on the landscape, not on a score page | Revising and seeing the land rise are one event. The score is in the sentence above the land | Other sets still end on the score page, with the landscape one button away |
| The land arrives at its true height; only the camera moves | A map that grows on every visit would say something changed when nothing had | |
| The fonts are served by the app | The page looks right at once, and no request goes to a font service | About 180 KB in `web/fonts`, under the Open Font Licence. IBM reserves the name "Plex", so its two files are IBM's own Latin files, unmodified, from `@ibm/plex-mono` 2.5.0; do not subset or convert them. The other two families reserve no name |
| The list has everything the picture has | For screen readers, for preference, and where WebGL is missing | |
| The old "confidence" bars left the Atlas | Two different measures of the same thing on one screen would mislead | It is still on the Desk and still picks ordinary questions |
| Notes stay shut while a topic, or the passage it rests on, is part of an open mock exam | Same rule as practice. Two topics can share a passage | |
| The demo has six invented weeks, and says so | The landscape should be there at first sight | One topic is left unanswered on purpose, to show mist |
| The demo question bank was not enlarged | Importing it again would delete attempts on hosted accounts | |

## Rounds of looking and fixing

1. Data area showed as a dark box in the sea; hills looked like clay; the estimated night was too dark to see what had
   drowned. Fixed the shadow start height, added gullies and a front sun, brightened the moon.
2. Blurry when still; labels hid the hills; the land was small on a phone. One sharp redraw at rest, labels keep off the
   hills, tighter framing.
3. The horizon was a flat brown band; plan numbers showed on past dates; 40 topics were a thin strip on a phone. Softer
   haze, numbers only for today onward, and big modules are seen from above on narrow screens.

### Second pass: finish

What stopped it feeling premium, worst first, and what was done:

| | Problem | Now |
|---|---|---|
| 1 | Same orange clay on every hill, a grey scratch for a shore, dull water | Sand, straw, bracken, grass and rock by height; wet sand, broken foam, shallows; reflections and a path of light on the water |
| 2 | Horizon cropped, no sun or moon | Sky, clouds, stars, and a sun or moon where the light comes from |
| 3 | Mist like brown smoke | Seven lit layers, and no glitter beneath it, so it stays easy to see |
| 4 | Front hill cut off by black | The stage fades into the page |
| 5 | Camera slid; the time line was a plain slider | Sprung camera, a flight to each topic, "Whole map" to return; a bead that glides on when let go and catches at Today |
| 6 | Coming back went through a score page and a blank | One movement: close on the topic, the land rises, step back |
| 7 | The rest of the app: false bold, typewriter buttons, the land as a strip | One set of type, spacing, colours and movement; the Desk opens on the land |

Looking again removed several things: foam that read as painted trim, glitter that hid the mist, a ring round the
chosen topic that read as another shoreline, and hills that sprang past their estimate. It also found "Today" printed
over the end date when no exam date is set, a page that scrolled 6 px sideways on a phone, and "Not quite" said twice.

![Before and after, desktop](before-after/landscape-desktop.jpg)
![Before and after, phone](before-after/landscape-phone.jpg)
![Coming back from revising](before-after/return-from-revising.jpg)
![The rest of the app, phone](before-after/app-phone.jpg)
![The rest of the app, desktop](before-after/app-desktop.jpg)

Trying the whole loop also found a bug older than this work: starting a set on chosen topics was replaced by an ordinary
ten-question set if its first question was still loading. That affected "Revise these topics" on the Exam page too.

## Evidence

- 143 tests pass, 35 of them for this feature: own answers only, places cannot be written by students, access rules, no answers
  leaked, same figures as the Exam page, stable layout, best plan checked by brute force, summit height equals estimate,
  the return from revising never passes the new estimate, trees and birds only above the green line.
- Driven in headless Chromium at 390 and 1440 px, dark and light: scrub, play, tap, drag, revise and return, reduced
  motion, list, no WebGL, no answers, no exam date, exam today, 1 topic, 40 topics, lost graphics context.
- Idle: the frame counter stops and no frame is scheduled. With reduced motion it draws 3 frames in all.
- Drawing in software at 390 px: 219 ms a frame against 194 for the version before, on the same machine, for a stage 20% larger. It was 252 before nearer ground was drawn first and clear air skipped. Phones start at
  0.8 of full resolution while moving; when frames are very late (over 60 ms) it steps down to 0.41 within about a dozen of them, and the next visit starts there. At rest it is always sharp. This compares versions; it does not predict a phone.
- Before the second pass: script time per frame at 390 px while the land is moving, with the processor slowed 4 times: about 5 ms. Working out
  the ground plan is a one-off of about 0.4 to 0.5 s at the same setting, then kept.
- Demo module: `/api/landscape` answers in about 80 ms with 21 KB.

## Limits

- **Never run on a real phone or a real graphics chip.** The test machine draws in software, so the speed of the drawing
  itself is unmeasured.
- The memory model is unvalidated, so the landscape is only as true as it is.
- A miss followed by the explanation counts as relearning, so land can rise after a wrong answer. The screen says so.
- "Since last time" is remembered in the browser, so it does not follow you to another device.
- At 40 topics on a phone the buttons cover no pins at first, but most names stay hidden until a pin is tapped or the map is brought closer.
- The bead's vibration and its feel under a thumb could not be tried without a phone.
- The shared demo login starts with no answers, so it opens on mist. The guest button has the full history.

## Next

Open it on a mid-range phone and watch the first few seconds and "Play from the start".
