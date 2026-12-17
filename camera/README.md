# Stillwell — personal camera

A camera web app for iPhone: pose guides on the live camera, film looks, date stamp, print borders, aspect ratios, timer, selfie camera with screen flash, and a local photo roll.

Everything runs in the browser. Photos stay on the phone (IndexedDB) until you Save/Share them.

## Use on iPhone
1. Open the page over **https** in Safari (the camera won't start over plain http).
2. Share › **Add to Home Screen** so it opens full-screen like an app.
3. Allow camera access when asked.

Tips: drag the pose guide with one finger, pinch to resize, double-tap to reset. "Save" opens the share sheet — pick **Save Image** to put it in Photos.

## Run locally
`python3 -m http.server 8765` in this folder, then open http://localhost:8765.
