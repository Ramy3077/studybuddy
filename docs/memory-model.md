# The memory model behind exam readiness

Code: `src/quiz/memory.ts` (the model) and `src/quiz/readiness.ts` (the plan).
Tests: `test/readiness.test.ts`.

## What it answers

For each concept: *if you did no more revision, how likely are you to remember this on exam day, and how
sure can we be?* From that it derives what to revise today and why.

It does **not** predict a grade. It knows nothing about the exam's questions, weighting or marking, and the
app says so wherever a figure appears. There is deliberately no overall readiness score, because one number
would be read as a grade.

## The model

    recall after t days = C × 2^(−t / S)

- **S**, the half-life in days, grows after a right answer: `S × (1 + G × (1 − share still retained))`. So a right
  answer when you had nearly forgotten helps a lot, and one five minutes after the last helps hardly at all.
- A wrong answer halves S. Several misses within 12 hours are one lapse, not many.
- **C**, the ceiling, is how much of the concept you have got hold of at all. One right answer does not prove the
  whole topic.
- A right multiple-choice answer is weaker evidence than a right written one, because one guess in four is right.

Nobody knows a student's C, G or starting S. So the model keeps a grid of 400 plausible combinations, weights each
by how well it explains the answers so far (Bayes' rule), and forecasts with all of them. The spread is the
uncertainty: the band on screen holds the middle 80%.

| Assumption | Value | Why |
|---|---|---|
| Starting half-life | median 14 days, 80% between about 4 and 50 | 14 is what the app's confidence score already used; the width admits we do not know |
| Growth G | 1, 3, 6 or 10 | from "spacing barely helps" to "spacing helps a lot" |
| Ceiling C | 0.4, 0.6, 0.8 or 0.97 | |
| Studied before the first question | 14 days earlier | never observed, so one fixed assumption |

These are judgement calls, not values fitted to data. With few answers they largely decide the forecast; with more
answers the student's own record takes over.

## How uncertainty is shown

- **No answers:** "No data yet" and no number.
- **Fewer than 4 answers:** labelled "rough guess, little data".
- **Last answer wrong:** never labelled "Likely". The model assumes the explanation was read, which resets the
  fading, so the figure just after a miss can still be about 70%. The label waits for a right answer.
- Figures are rounded to 5% and always come with their range.
- After 8 answers, "How this is worked out" shows how many right answers the model expected, each forecast made
  before seeing the answer, against how many there were.

## What to revise today

A concept is due when its estimated recall now is below 70%, or it has never been tested. On the last day the line
is 80%. Anything answered in the last 12 hours waits until tomorrow, so the list can be finished.

Due concepts are ordered by how much one session today would raise expected recall on exam day (or two weeks from
now, if sooner). Untested ones get a small head start, because finding out where you stand is useful in itself. The
list stops at five.

## Limits

- **Not validated on real students.** There is no real answer history to test against. The calibration test simulates
  600 students who follow the model's own assumptions and checks the 80% range holds the truth about 80% of the
  time. That shows the arithmetic is right, not that people forget this way.
- Revision outside the app, sleep, stress and related topics are invisible to it.
- Forgetting is often better described by a curve with a longer tail than this one, so forecasts months ahead are
  probably too gloomy.
- All questions on a concept are treated as equally hard.

**To validate it:** once real use has built up, compare each forecast made before an answer with the result, in bands
(of the times it said about 70%, how often was the student right?), and refit the table above. Everything needed is
already in `attempts`.

The [memory landscape](memory-landscape.md) in the Atlas draws this same estimate. The "confidence" figure on the Desk is
a separate, older measure: a running average of recent answers. It still picks questions in ordinary quizzes.
