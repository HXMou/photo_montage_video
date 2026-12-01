# photo_montage_video

Turning the selected pictures into a montage style edited video ready to save.

**Zoom Montage** is a browser app for the zoom-photo-montage effect: each photo shrinks into a spot on the next one, giving one continuous zoom-out. All processing runs in the browser and nothing is uploaded.

## Run

The site lives in `public/`. ES modules don't load from `file://`, so serve that folder:

```sh
python3 -m http.server 8000 -d public
# open http://localhost:8000
```

## Deploy

Live at **https://photo-montage-video.pages.dev**. It's a plain static site with no build step, hosted on Cloudflare Pages (framework None, no build command, output `public`), and every push to `main` redeploys it. See [DEPLOY.md](DEPLOY.md) for the verification record and the post-deployment test plan.

## Flow

1. **Select images.** Use the button or drop files anywhere on the page.
2. **Arrange order.** Drag the thumbnails in the filmstrip. *Random order* shuffles the sequence; turning it off brings back your own order. You can also pick the frame shape (6:5, 4:5, 1:1, 9:16).
3. **Add position anchor.** Click or drag on a photo to place the tag. The previous photo zooms out and disappears into that spot. Arrow keys nudge the tag (Shift moves it further). *Play this transition* previews that one second.
4. **Apply filter.** Choose Original, Film (Kodak Gold 200 decode, in Light, Gold 200 or Strong) or B/W (neutral black and white with matte blacks and soft highlights, in Soft, Classic or Contrast). Drag the split line on the photo to compare before and after. Switching filters keeps your order, frame shape, timing and tags.
5. **Make the video.** Preview it with the player. Seconds per photo, zoom depth and loop can be adjusted. *Export MP4* encodes with WebCodecs (H.264, 30 fps).

## Files

- `public/js/engine.js`: the motion and film-grade math, ported from the `zoom-photo-montage` skill (8 fps stepped zoom, `ln(1/s) = ln(R)·u²`, the next photo magnified R× behind the card, film curves and halation, B/W channel mix, tone curve and midtone local contrast). The centre inset is generalised to a per-photo anchor: the card scales about the fixed point that carries it onto the tag.
- `public/js/app.js`: UI state, filmstrip, tag editor, preview player and export.
- `public/vendor/`: `mp4-muxer` 5.1.3 and SortableJS 1.15.2 (licences in `LICENSES.md`), stored locally so the app runs offline. Only the Google Fonts need a network connection, and the page falls back to system fonts without them.

If WebCodecs has no H.264 encoder, or the encoder fails during export, the app falls back to recording in real time with MediaRecorder. That produces MP4 where the browser supports it, otherwise WebM, and the file extension always matches the real format.
