# Fonts

The app's lettering uses two typefaces made for Excalidraw. Both files are the
Latin subsets shipped in the npm package `@excalidraw/excalidraw` (version
0.18.1, `dist/prod/fonts`), copied here unchanged so the app loads nothing from
the network.

| File | Typeface | Used for | Licence |
|---|---|---|---|
| `Excalifont-Regular.woff2` | Excalifont | all text | SIL Open Font License 1.1, see `Excalifont-OFL.txt` |
| `ComicShanns-Regular.woff2` | Comic Shanns | clock times, model names, code | MIT, see `ComicShanns-LICENSE.txt` |

Things to know when styling:

- Excalifont has one weight. Bold is switched off in `styles.css` rather than
  faked, so emphasis comes from size, colour or the highlighter.
- Excalifont has no arrows, ticks or crosses. Those are drawn as icons
  (`components/Sketch.tsx`), not typed as characters.
- Comic Shanns has no middle dot "·".

The licence texts travel with the packaged app (`electron-builder.yml`).
