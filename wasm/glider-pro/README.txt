This folder runs Glider PRO (a classic Macintosh application) in a web browser: HyperZebra's classic player.

Putting it on the web
- Upload the whole folder to a web server (HTTPS) and open index.html there. Any static host works, in a
  subfolder too (GitHub Pages, Netlify, Cloudflare Pages, a plain web server).
- Opened from the disk (file://) it does not run: browsers do not run its worker and WebAssembly from files.
  To try it on your own computer: open a terminal in this folder, run  python3 -m http.server 8000
  and open http://localhost:8000/ in the browser (or use "Try in Browser" in HyperZebra).
- The player needs cross-origin isolation (SharedArrayBuffer). Where you can set headers, send
    Cross-Origin-Opener-Policy: same-origin
    Cross-Origin-Embedder-Policy: require-corp
  for the folder's files. Without them sw.js gives the page that isolation: the page reloads once the first time.
  The page must be opened directly (not inside another site's frame).
- Needs a recent desktop browser with WebAssembly GC: Chrome or Edge 119, Firefox 120, Safari 18.2 or later.
- Everything in app.zip can be downloaded by anyone who opens the page: the application and every file chosen
  with it. Put only what you may give away there.

What visitors can do
- Start, Stop (ends the application even when it hangs) and Restart. The application's windows, menus and dialogs
  are drawn on the page; mouse, keyboard and sound work.
- The documents, preferences and folders the application saves are kept in that browser for this site
  (IndexedDB), and are there again on the next visit. A second tab with the same application runs without saving.
- The "…" menu: "Download changed files" gives those files as a ZIP (resource forks as __MACOSX/…/._name,
  which the Mac's Archive Utility puts back); "Bring in a file…" puts a file from the computer into the
  application's folder (its data only) for the next start; "Erase what this browser saved" starts afresh.
- Exporting the same application again keeps what visitors saved (manifest.json "id"; change it to start afresh).
- index.html?figures shows start-up times and frames a second; ?keep=0 saves nothing; ?reset forgets what was saved.

- The application's PowerPC code (30000 instructions in 1 code sections) was compiled
  into player-classic.wasm when it was exported: it runs at about the speed of HyperZebra's own compiler. Code
  the application loads or makes later runs on the player's interpreter.

Not yet
- CarbonLib's HTML rendering and URL Access, disk images, several applications together, networking from the
  application, printing.

Files
- index.html, player.js, worker.js, sw.js: the page and its scripts
- player-classic.wasm: the player (HyperZebra's 68K Macintosh, built with TeaVM); wasm-gc-runtime.min.js: TeaVM's
  runtime (Apache License 2.0, TeaVM-LICENSE.txt)
- app.zip: the disk "HyperZebra HD" with the application; manifest.json: what to run and the screen size
