This folder plays Hozuki Night in a web browser (HyperZebra web player).

How to use it
- Put the whole folder on a web server and open index.html there.
  Opened from the disk (file://), it does not run: browsers do not run web workers and WebAssembly from files.
  To try it on your own computer: open a terminal in this folder, run  python3 -m http.server 8000
  and open http://localhost:8000/ in the browser.
- No server settings are needed: sw.js gives the page the isolation it needs (it reloads once the first time).
- Needs a recent browser with WebAssembly GC: Chrome or Edge 119, Firefox 120, Safari 18.2 or later.

What it does
- Clicks, typing (also Japanese input), the message box, the menus, answer and ask, wait, idle, visual effects,
  play (the stack's sounds and notes), beep, colour (AddColor), PICT pictures, shapes, paint layers,
  the other stacks this one goes to.
- Command-period (Ctrl-period) stops a running handler.
- A stack with translations (Languages/<tag>.po) has a language button (a globe at the right of the menu bar):
  Original shows it as it is, the others in that language (HyperZebra's menus and dialogs too). The choice is kept
  for the page; index.html?lang=en or ?lang=original chooses in a link; <html data-langmenu="off"> leaves it out.
- Changes are kept in the browser, for this page, as HyperCard keeps a stack's changes: the stack opens again
  as it was left (a stack that can't be modified keeps only what its scripts save with "save stack").
  File > Save a Copy... downloads the stack with its changes. index.html?reset forgets them; a new export of
  the stack starts afresh; <html data-save="off"> in index.html keeps nothing.
- A page without the menu bar (left out at export, or hidden by the stack) has a + button at its top right:
  it shows the menus over the card (File > Save a Copy... and the tools too) until it is pressed again.
- The stack's scripts were compiled into the player when it was exported (player.wasm): the same
  results as the interpreter, faster. A script changed while it plays (set the script) runs interpreted.
- The stack reads keys as they are held (a game): on a touch screen (a phone, a tablet) the page shows a game pad
  under or beside the card, its keys those chosen at the export (data-gamepad in index.html lists them: up, down,
  left, right, space, return, shift, option, command, a letter...; change it to choose others). index.html?gamepad=1 shows
  it on any screen, ?gamepad=0 never; its small button hides it and shows it again.

Not yet
- Speech, the paint tools, shapes' SVG filters, PowerPC external commands, 68K external commands, movies.

Files
- index.html, player.js, worker.js, sw.js: the page and its scripts
- player.wasm: HyperZebraTalk core, built with TeaVM
- wasm-gc-runtime.min.js: TeaVM's runtime (Apache License 2.0, see TeaVM-LICENSE.txt)
- Hozuki Night.hzb: the stack
- An app for phones and tablets (manifest.webmanifest, icons/, sw.js): opened in Safari or Chrome, Add to Home Screen
  (Share > Add to Home Screen on an iPhone) puts it there with its icon; from there it opens full screen, held landscape.
  Once opened it works without the network (sw.js keeps every file of this folder: after the first visit it downloads
  what the stack has not used yet in the background). Other exports in other folders of the same site keep their own
  files. Put a new export of the stack on
  the server in place of this one: the page offers it ("A new version is ready" - Reload) the next time it opens.
  The page must come from https:// (or this computer's localhost). The stack's orientation and webDisplay say how it
  holds the screen and opens (set them in HyperZebra before the export).
- The Animation & Timelines extension, which the stack does not use, is left out of the player
- The Pixel Editing extension, which the stack does not use, is left out of the player
- scene3d.js: the card's 3D drawn with the graphics card (WebGPU; without it, in the player)
- xr.js, scene3d-gl.js: VR (WebXR, drawn with WebGL) - in a headset's browser (Meta Quest, Apple Vision Pro) the page has a VR button (and AR on Quest 3):
  the card's 3D all round you from its camera's place; a controller, a hand or a look-and-pinch clicks what it points at,
  a thumbstick gives the arrow keys. The page must come from https:// (or this computer's localhost).
