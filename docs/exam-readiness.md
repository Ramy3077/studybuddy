# Exam readiness work: decisions, evidence, next step

Branch `claude/exam-readiness`. The model has its own page: [memory-model.md](memory-model.md).

## Decisions

| Decision | Why | Cost |
|---|---|---|
| Every token names a row in `auth_sessions`; signing out deletes it | Revocation is immediate and there is no flag to forget to check | One primary-key lookup per request. **Tokens issued before this deploy stop working, so everyone signs in once more** |
| Device list and "sign out others" are off for the shared demo account | Its password is public, so visitors could sign each other out | |
| Cleanup is an hourly timer in the server | The deletes are idempotent, so several instances can run it safely. No job queue needed | Does not run while the server is down; it catches up on start |
| BM25 index cached in memory per module, checked against the module's sources on each request | Any ingest or deletion is picked up on the next request, with no message between instances | Memory per module, at most 16 modules; the first request after an ingest pays for the build |
| No Redis | Sessions are in Postgres and the index checks itself. Only rate-limit counters are per instance, and the app runs as one | Limits multiply with instances and reset on restart. Revisit when running more than one |
| Mock papers are written only by the server, like `attempts` | A client cannot move its deadline or its marks | |
| The mock covers all concepts evenly, not the weak ones | An exam would not favour your weak topics | |
| Blank mock answers score nothing but are not recorded as attempts | Running out of time says nothing about memory | |
| Practice will not serve or explain questions on a paper being sat | It showed the answer, which could be copied into the paper | A small module may have nothing to practise until the paper is handed in or time runs out |
| Marking happens before the paper is claimed | If a model call fails, nothing is recorded and the student can hand in again | A simultaneous double hand-in may pay for marking twice; it is still recorded once |
| The exam date moved from the browser to the database, per module | Forecasts need it and it follows the student. An old browser-only date is copied across once | |

## Evidence

- 108 tests pass, on a seeded database and on a freshly migrated empty one.
- `test/migrations.test.ts` runs all migrations from empty, and upgrades a 0008 database holding user data; both end
  at the same schema. It also fails if any table with a `user_id` lacks forced row-level security.
- By hand: booted the code from `main`, created a guest, then booted this branch on the same database. All 18
  attempts, 6 knowledge rows and 32 questions were unchanged.
- `test/exam.test.ts` and `test/sessions.test.ts` try cross-user reads and writes on each new table, in SQL and over HTTP.
- BM25 on 5,000 chunks: 217 ms per query scanning everything, 2 ms with the cached index (204 ms for the first).
- Driven in headless Chromium at 375 and 1280 px, dark and light: guest, plan, paper, reload mid-paper, hand in,
  debrief, focused revision, sign out. At 375 px also: dropped connection, time running out, new account, second module,
  session revoked elsewhere. No console errors or sideways scrolling.

Using it turned up faults that are now tests: revising could lower a distant forecast, untested topics did not decay,
and several misses in one sitting pushed a forecast to a certain zero.

## Limits

- The memory model is not validated on real students.
- Marking written answers in the offline demo is word overlap, so a good paraphrase can be marked wrong, in mock
  exams too.
- Re-importing a changed question bank deletes the old questions along with attempts and mock answers on them.
- Fonts and maths come from CDNs that were unreachable in the test environment, so the screens were checked with
  fallback fonts.

## Next

1. Review and merge. Deploying needs no new settings; migrations 0009 and 0010 only add tables and an index.
2. After a few weeks of real use, run the validation described in memory-model.md.
