# ToyDex — working rules

- Every change to the app MUST also:
  1. Update the in-app help (`HELP` in app.js) so it matches the new behaviour.
  2. Add a line to `CHANGELOG` in app.js.
  3. Bump `APP_VERSION` in app.js, `version.json`, and the `?v=` query on app.js/styles.css in index.html (drives the update bar).
- UI language: Thai. Years: ค.ศ.
- Stack: static files on GitHub Pages (toydexhome.github.io) + Firebase project toydex-f6a0b (Firestore, Google sign-in). Editors: rerk.th@gmail.com, sasiporn.yanil@gmail.com (also in firestore.rules — rules are pasted manually in Firebase console).
