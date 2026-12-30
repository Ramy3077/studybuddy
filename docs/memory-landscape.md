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
| Lines on the slopes | Every 10% | |
| Mist | Uncertainty | Width of the 80% range: none at 25 points, full at 85, and full where there are no answers |
| Gullies | What has gone since the topic was last answered | 1 − estimate now ÷ estimate at that answer |
| Closeness | Likeness of the notes behind two topics | TF-IDF cosine over names, key facts and linked passages |
| Ridge between two hills | They are among each other's closest relations | At most three each, and only between near ones |
| Warm light / moonlight | What happened / what is estimated | The scrubber line is solid, then dashed, and a badge says which |
| Dashed shoreline | The other state being compared | Today's when looking ahead, without the plan when the plan is on, last visit's on return |
| Numbered lamps | The best fifteen minutes, in order | Hidden for past dates, where they would mean nothing |

The fine texture is only there so that a place can be recognised. It can cut into a slope but never raises land and
never touches a summit. `test/landscape.test.ts` holds it to that. Waves and drifting mist carry no information.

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
| Hand-written WebGL2, no library | No build step here, and one screen does not justify a 3D engine | About 440 lines of rendering code to look after |
| It stops drawing when nothing moves, and lowers resolution, not frame rate, on slow devices | Battery. Once still, it redraws once at full sharpness | A slow device looks softer while moving |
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

Trying the whole loop also found a bug older than this work: starting a set on chosen topics was replaced by an ordinary
ten-question set if its first question was still loading. That affected "Revise these topics" on the Exam page too.

## Evidence

- 138 tests pass, 30 of them new: own answers only, places cannot be written by students, access rules, no answers
  leaked, same figures as the Exam page, stable layout, best plan checked by brute force, summit height equals estimate.
- Driven in headless Chromium at 390 and 1440 px, dark and light: scrub, play, tap, drag, revise and return, reduced
  motion, list, no WebGL, no answers, no exam date, exam today, 1 topic, 40 topics, lost graphics context.
- Idle: the frame counter stops and no frame is scheduled. With reduced motion it draws 3 frames in all.
- Script time per frame at 390 px while the land is moving, with the processor slowed 4 times: about 5 ms. Working out
  the ground plan is a one-off of about 0.4 to 0.5 s at the same setting, then kept.
- Demo module: `/api/landscape` answers in about 80 ms with 21 KB.

## Limits

- **Never run on a real phone or a real graphics chip.** The test machine draws in software, so the speed of the drawing
  itself is unmeasured.
- The memory model is unvalidated, so the landscape is only as true as it is.
- A miss followed by the explanation counts as relearning, so land can rise after a wrong answer. The screen says so.
- "Since last time" is remembered in the browser, so it does not follow you to another device.
- Checked with substitute fonts, because the test machine cannot reach the font service.
- The shared demo login starts with no answers, so it opens on mist. The guest button has the full history.

## Next

Open it on a mid-range phone and watch the first few seconds and "Play it from the start".
