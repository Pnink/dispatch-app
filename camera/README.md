# Stillwell — personal camera

A camera web app for iPhone: an AI Frame assistant that outlines the best shot in yellow, film looks, date stamp, print borders, aspect ratios, timer, selfie camera with screen flash, and a local photo roll.

Everything runs in the browser. Photos stay on the phone (IndexedDB) until you Save/Share them.

## Use on iPhone
1. Open the page over **https** in Safari (the camera won't start over plain http).
2. Share › **Add to Home Screen** so it opens full-screen like an app.
3. Allow camera access when asked.

## AI Frame
Point the camera at a landscape, nature scene or car. A few times a second the app looks at the view
(on the phone, no internet needed) and outlines the strongest composition in yellow:
- finds what stands out: colour, contrast, and detected subjects like cars, boats, birds and animals
- keeps the main subject whole and places it on a third (or centred for cars)
- finds the horizon, puts it on a third line, and tells you to level it when it's tilted
- avoids blown-out highlights and clutter cut off at the edges

Follow the hint (pan, tilt, zoom in, level) until the box turns green, or just shoot: with
"Crop to yellow box" on, the photo saves the suggested framing. "Auto-shoot" takes it once it's green and steady.
Object detection uses MediaPipe's EfficientDet-Lite0 model (Apache 2.0), stored in `vendor/`.

Tips: "Save" opens the share sheet — pick **Save Image** to put it in Photos.

## Run locally
`python3 -m http.server 8765` in this folder, then open http://localhost:8765.
