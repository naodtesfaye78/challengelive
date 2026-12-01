# DARE ME

Viewers use **Twitch Bits** to pick a dare from a fixed menu. The streamer sees it and presses **ACCEPT** or **DECLINE**.
Accepted dares become **PROMISED** and a countdown starts. The streamer presses **DONE** when finished.
If an accepted dare is not performed, the paying viewer can **REPORT** it, the streamer can explain, and an admin decides.
Nothing is ever completed automatically. The streamer's record of completed / not completed dares is shown to viewers.

Zero dependencies. Needs Node 18 or newer.

## Screens (all in `extension/`)
| File | What it is | Twitch type |
|---|---|---|
| `viewer.html` | Menu, my dares, history (streamer also gets controls) | Panel |
| `component.html` | same as viewer | Video Component |
| `mobile.html` | same as viewer | Mobile |
| `video_overlay.html` | DARE ME box on top of the video (reads only) | Video Overlay |
| `live_config.html` | streamer controls | Live Config |
| `config.html` | short help text | Config |
| `overlay.html?key=...` | the box for OBS / Streamlabs (Browser Source), shown on the streamer's own broadcast | not part of Twitch |
| `admin.html` | admin review of reports (needs `ADMIN_KEY`) | not part of Twitch |

## Run it locally with a fake Twitch
```
DEV_HARNESS=1 node server.js        # then open http://localhost:3000/dev/
DEV_HARNESS=1 DEV_TIMER_SCALE=0.05 ADMIN_KEY=some-long-admin-key node server.js   # short countdowns for testing
```
## Tests
```
node --test tests/*.test.js          # 24 server tests
python3 tests/ui_test.py             # real browser click-through (needs python playwright + chromium)
```

## Dare life cycle
`waiting` -> (ACCEPT) `promised` -> (DONE) `completed` or ("I couldn't do it") `not_completed`; `waiting` -> (DECLINE) `declined`.
Report: only the paying viewer, only while the dare is still `promised`, only after the countdown ended, once per dare.
Admin: "Confirm: NOT COMPLETED" or "Dismiss: keep COMPLETED". No automatic punishment. No refund is promised or done by this app.

## Bits products to create in the Twitch console (Monetization tab)
Same SKU, same Bits amount as `backend/catalog.js`:
`dm_dance_30` 100, `dm_sing_song` 100, `dm_accent_120` 100, `dm_pushups_10` 50, `dm_onehand_game` 200, `dm_story` 150.

## Environment variables
See `.env.example`. Main ones: `TWITCH_EXTENSION_SECRET`, `TWITCH_EXTENSION_CLIENT_ID`, `ADMIN_KEY`, `DATA_FILE`.

## Still needs real Twitch checks
- Bits receipts are verified with the extension secret, but the exact receipt layout is an assumption until one real Bits test is done.
- Real Bits only work on channels that can receive Bits; the app checks `isBitsEnabled`.
- Twitch review of the extension and developer onboarding for payouts.
- Data is a JSON file: use a disk that survives restarts.
