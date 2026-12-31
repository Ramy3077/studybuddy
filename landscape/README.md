# Memory Landscape

What you remember, as islands. The sea takes back what you forget; going back to it brings it up again.

It is for anything worth keeping: people's names, a language, chess openings, how a system at work fits together, ideas from
books. No account, no server. What you write stays in your browser.

![Today, in the example](docs/today.jpg)

## Run it

```bash
cd landscape && npm install && npm start
```

It opens in your browser. Needs Node 20.19 or newer.

For a version with nothing to run, `npm run build` writes one file, `dist/index.html` (about 450 KB, fonts included). Open it with a
double click, or put it on any static host. The same file is kept ready at `publish/memory-landscape.html`; `npm run publish:file` renews
it and the checks fail if it is not what the source builds. It also works as a Claude artifact: declare the `downloads` capability there,
and without it a copy of the atlas is taken as text. An atlas belongs to the address it was opened from, so if you move the file,
save a copy first and bring it in at the new place.

## Two minutes a day

1. The line under the title says what has gone under and what is wearing down.
2. **Visit** takes you to what is under water and what is wearing down, six at most, and the button says how many of each. Say what you
   remember, then look, then say whether you had it. After six the rest can wait, also when you have been away.
3. The land rises to its new height. The outline is where the coast was.

**Add something** takes a name and a line. You can also paste a whole list into the name field, one thing to a line.
Drag along the ruled border at the foot to see what three months without visits would do.

| Three months of nothing | A visit, at night | On a phone |
|---|---|---|
| ![](docs/three-months.jpg) | ![](docs/visit-night.jpg) | ![](docs/phone-risen.jpg) |

Height is an estimate, not a measurement: see [what the height means](docs/model.md).

## Your data

It is in this browser's local storage and nowhere else; the page makes no requests. **Your copy** takes it out as a file or as text, and brings
either back in. Bringing one in only ever adds: the same thing in both copies ends up with the visits of both, so that is also how to use
two devices. Browsers can clear storage (Safari does after a week without a visit), so take a copy now and then; the app reminds you once a week.

Lists can be `.txt` (`name = what to remember`; tabs, dashes and colons also work) or `.csv`. An atlas holds up to 500 things. Six visits a day keep far fewer than that above
water, so start with what matters. **Change it** renames a thing or moves it to another island; its visits go with it.

## For whoever works on it

```bash
npm run check
```

runs the type check, the unit tests and a browser run of the built page. It then runs the published file the way a Claude
artifact is shown, in a sandboxed frame, also in WebKit if `webkit2gtk-driver` is installed (Ubuntu 24.04). The browser run uses an installed Chrome, or the one named
in `CHROME`. `npm run pictures` takes the pictures again.

| Folder | What is in it |
|---|---|
| `src/model` | The memory model, and what it is asked |
| `src/world` | Things, where they stand, storage, import and export, the example |
| `src/land` | Heights, light, and the WebGL2 drawing. No library |
| `src/ui` | The screen |

`?hour=23` fixes the light, for pictures. The type is Alegreya and Alegreya Sans by Juan Pablo del Peral, Huerta Tipográfica, under the
SIL Open Font Licence, from `@fontsource`.
