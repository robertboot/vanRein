# Van Rein Farms · Label Studio

React app for designing and printing meat & fish packaging labels.

## Stack

- **React 18** with hooks
- **Vite 6** as the build tool
- **Tailwind CSS 3** for styling (utility-first)
- **react-icons** (Game Icons set) for the protein silhouettes

## Quick install (one line)

Clones the repo, creates `.env.local`, and installs dependencies:

```bash
curl -fsSL https://raw.githubusercontent.com/robertboot/vanrein/main/install.sh | sh
```

Run it from inside an existing checkout to set that directory up instead.
Overrides: `VANREIN_DIR` (target dir), `VANREIN_BRANCH`, `VANREIN_REPO`,
`VANREIN_NO_DEV=1` (skip the "start dev server?" prompt). See `install.sh`.

## Getting started in Claude Code (or any local environment)

```bash
npm install        # install dependencies
npm run dev        # dev server with hot reload at http://localhost:5173
npm run build      # production build to ./dist
npm run preview    # preview the production build locally
```

## Project structure

```
.
├── index.html              # HTML entry; mounts React into #root
├── package.json            # deps + scripts
├── vite.config.js          # Vite + React plugin
├── tailwind.config.js      # Tailwind content paths
├── postcss.config.js       # PostCSS plugins (Tailwind, autoprefixer)
└── src/
    ├── main.jsx            # React entry; renders <App />
    ├── index.css           # Tailwind directives + global resets
    └── App.jsx             # the entire app (single file by design)
```

`App.jsx` is intentionally one file. Inside it:

- **MEATS** constant — five protein definitions (BEEF, PORK, LAMB, CHICKEN, FISH), each with cuts, accent color, shelf life days, and lot prefix. Add/edit cuts here.
- **DEFAULT_BRAND** — Van Rein Farms defaults plus the embedded logo (base64 PNG, ~47KB).
- **AutoFitText** — measurement-based component that shrinks font size until text fits its container. Used for meat name and cut name.
- **ProteinSilhouette** — switch over `kind` rendering Game Icons (`GiCow`, `GiPig`, `GiSheep`, `GiChicken`, `GiSalmon`).
- **App** — main component. Brand profile state persists to `localStorage` under key `brand-profile-v2`. Three control tabs (Label / Branding / Output), label preview with print-only CSS, and a printer recommendations modal.

## Common edits

**Add a new protein:** add an entry to `MEATS`, give it a color and lot code, set `shelfLifeDays`, and add a matching case in `ProteinSilhouette` (import another icon from `react-icons/gi`).

**Change shelf life defaults:** edit `shelfLifeDays` per protein in `MEATS`. The helper text under the controls is dynamic — it derives months from the current protein.

**Tweak default brand:** edit `DEFAULT_BRAND`. To force existing users to see the new defaults rather than their saved version, bump the storage key (currently `brand-profile-v2` → `brand-profile-v3`).

**Adjust label sizes:** edit the `SIZES` object near the top of `App.jsx`. Both label sizes use the same vertical-stack layout — sizing differences are handled by the `isCompact` flag throughout.

## Deploying

`npm run build` produces a static site in `./dist`. Drop that folder onto:

- [Netlify Drop](https://app.netlify.com/drop) — fastest, no account needed
- [Vercel](https://vercel.com) — `npx vercel` from project root
- GitHub Pages (set `base: '/repo-name/'` in `vite.config.js` first)

## Storage

Brand customizations save to `localStorage` under `brand-profile-v2`. Data is per-browser; no backend, no sync. The `Reset all branding` button in the Branding tab clears it.

## Print

The print button calls `window.print()`. Print-specific CSS in the `<style>` block hides everything except the `.print-area` and constrains `.label-card` to physical inches based on the selected size (4×6 or 2×4). Set the browser print dialog to no margins, 100% scale, no headers/footers.

## Attribution

Protein silhouettes are from [Game Icons](https://game-icons.net) by Delapouite (cow, sheep, chicken), Skoll (pig), and Various Artists (salmon), licensed CC BY 3.0.

## License

Private — Van Rein Farms.
