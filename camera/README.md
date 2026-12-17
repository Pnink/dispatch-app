# Stillwell — personal camera

A camera web app for iPhone: a guide that finds the best shot and walks you to it, film looks, date stamp, print borders, aspect ratios, timer, selfie camera with screen flash, and a local photo roll.

Everything runs in the browser. Photos stay on the phone (IndexedDB) until you Save/Share them.

## Use on iPhone
1. Open the page over **https** in Safari (the camera won't start over plain http).
2. Share › **Add to Home Screen** so it opens full-screen like an app.
3. Allow camera access when asked.

## Find the best shot (✦)
Point the camera at a landscape, nature scene or car and tap ✦. The app reads the scene once
(on the phone, in a background thread), picks the strongest spot, outlines it in yellow and labels it
(e.g. "golden-hour water and horizon"). Move your phone the way it says — the box follows the spot as
you move. When the spot is in the middle the camera zooms in until it fills the frame, the guide turns
green, and you shoot. After the shot, pick a look and a border (None, White, Paper, Info, Date) and tap Keep.
Object detection uses MediaPipe's EfficientDet-Lite0 model (Apache 2.0), stored in `vendor/`.

Tips: "Save" opens the share sheet — pick **Save Image** to put it in Photos.

## Run locally
`python3 -m http.server 8765` in this folder, then open http://localhost:8765.
