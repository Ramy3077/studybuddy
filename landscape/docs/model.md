# What the height means

Height is the estimated chance that a thing would come to you if you were asked right now. It is an estimate, and it
has never been checked against real people.

## The model

Copied from StudyBuddy (`src/quiz/memory.ts` at `7cb103f`) without changing its arithmetic. `test/model.test.ts` compares it with
figures the original produced, to twelve decimals.

    recall after t days = C × 2^(−t / S)

- **S**, the half-life, grows after a success, more when the thing was nearly forgotten, and halves after a miss.
- **C**, the ceiling, is how much of it you ever got hold of.
- Nobody knows your S, C or how fast S grows, so the model keeps a grid of 400 plausible combinations and weighs each by
  how well it explains your visits so far. The height is their average. Their spread is the uncertainty.

These are judgement calls, not values fitted to data: half-lives start around 14 days (80% between about 4 and 50).

## What this version decides on top of it

| Decision | Why |
|---|---|
| Writing something down is given to the model as an answer that could not have been wrong (a guess chance of 1) | It starts the clock without claiming that you remember. No belief about your memory changes; a test holds this |
| A visit is given as free recall (a guess chance of 0) | You say what you remember before you look. There is nothing to guess from |
| The sea is at 37.5%, the firm line at 67.5% | Where the rounded figure turns to 40 and to 70 |
| A thing is worth a visit below the firm line, unless you saw it in the last 12 hours | Recalling again at once proves little |
| Six visits are a day's round; half-done, the rest of it is offered, and once done nothing presses | About two minutes. A backlog after some days away is met six at a time |
| A visit dated later than now is kept but not counted until then | It means a clock was wrong. Deleting it would lose what you did |
| After a miss the land still rises | You have just read it again. The screen says so, and says it will wear down quickly |

## Which things a visit goes to

The button says how many of each kind, and the round takes them in this order:

1. **Under water**: four of the six places, or more if little is wearing down. It is what you can see you have lost. The one you
   have not looked at for longest goes first, so each gets its turn however many there are.
2. **Wearing down**: the other places, first where a visit raises expected recall two weeks from now the most. That is seldom the
   lowest: what you missed yesterday is low, and likely to be missed again. If little is under water, these fill the round.
3. **About to wear down**: only if the next three days would ask for more than six a day. A list written down at once would all
   fall due on its second day; this starts a day early, six at a time.

Visits first went by that gain alone. A thing you missed gains least, so what had sunk was hardly ever offered. Filling the other places
with the lowest things instead cost recall, because the same few hard things came back day after day. The mix was compared with that in
simulations of 20 things over two weeks with four days away, 300 invented learners each:

| | Lowest first | Now |
|---|---|---|
| Still recalled a week later | 41% | 44% |
| Misses in the first round back, of six | 4.2 | 4.0 |
| First rounds back with nothing right | 12% | 7% |
| Under water at the end | 0.1 | 0.5 |

If a third of the things never stick, recall goes from 24% to 28% and empty rounds from 39% to 15%, but five things are under water at the end
instead of one. They are still offered, four a day. The first round after some days away remains mostly misses. These are simulations, not people.

The order only chooses what to ask; the memory model is the same.

## What each thing on the map means

| You see | It is |
|---|---|
| Height of a summit, and the number beside it | The estimate, on a straight-line scale. The slopes only lead to it |
| Brown lines | Every 10 points; the heavier one is 70 |
| Magenta mark | Below 70: worth a visit |
| Italic name and a cross | Under water. Italics for water and a cross for a sunken rock are chart conventions |
| Pale ground, broken coast | The 80% range is wide: little to go on |
| Dashed magenta outline (a thin whole one from far off) | The coast being compared with: today's when you look ahead, the old one after a visit |

Texture, waves, light and how near islands are to each other carry no information. The texture may cut into a slope but never
raises land and never touches a summit; tests hold it to that.

## Limits

- You mark yourself, so the map is as honest as you are.
- Things you meet outside the map are invisible to it.
- Real forgetting often has a longer tail than this curve, so three months ahead is probably too gloomy.
- Everything is treated as equally hard.
