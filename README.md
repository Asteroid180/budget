# Budget

A personal budgeting dashboard that reads Monzo PDF statements. It installs to your phone's home screen and opens full screen.

- **Private:** statements are read inside your browser. Nothing is uploaded anywhere. This repo holds only the app code, never your data.
- **Personal and Shared:** joint-account statements are spotted automatically and tracked separately from your personal account.
- **Learns:** tap any transaction to change its category. Tick "Always…" and it remembers for future uploads.
- **Safe to re-upload:** uploading the same statement twice won't create duplicates. Every import is checked against Monzo's running balance.

## Put it online (GitHub Pages, free)

1. On github.com, create a new repository (e.g. `budget`). Public is fine, since it contains no personal data.
2. Click **uploading an existing file**. Drag in everything from this folder (`index.html`, `app.js`, `parser.js`, `categories.js`, `sw.js`, `manifest.webmanifest`, and the `icons` and `vendor` folders). Commit.
3. Go to **Settings → Pages**. Under *Build and deployment*, choose **Deploy from a branch**, branch **main**, folder **/ (root)**. Save.
4. After about a minute your app is live at `https://<your-username>.github.io/budget/`.

## Install on your phone

- **iPhone (Safari):** open the link → Share → **Add to Home Screen**.
- **Android (Chrome):** open the link → ⋮ menu → **Install app** (or *Add to Home screen*).

Open it from the home-screen icon and upload your statements **inside the installed app**. On iPhone, the home-screen app keeps its own storage, separate from Safari.

## Each month

In the Monzo app, get the PDF statement for the month (for the personal and the joint account), then tap **Statement** in Budget and pick the file(s).

## Sync between phone and computer

Budget keeps devices in step through a second, **private** GitHub repository. Before anything leaves the device it is encrypted with a passphrase only you know (AES-256-GCM), so GitHub stores only unreadable data. Syncing happens when the app opens, after every change, and when the app comes back to the foreground. Changes made on both devices are merged, not overwritten.

One-time setup:

1. **Create a private repository** at <https://github.com/new>, named `budget-data`, visibility **Private**. Leave it empty.
2. **Create an access token** that can reach only that repository: <https://github.com/settings/personal-access-tokens/new>
   - *Repository access* → **Only select repositories** → `budget-data`
   - *Permissions* → **Contents: Read and write** (leave everything else off)
   - Choose an expiry, create it, and copy the token (`github_pat_…`).
3. **On your computer**, open Budget → Settings → *Sync between devices*. Enter `Asteroid180/budget-data`, the token and a long passphrase, then press **Connect**.
4. Still in Settings, press **Set up another device** to copy a setup code. Get it to your phone (for example in a note you delete afterwards). In the phone app, open Settings → *Have a setup code…*, paste it and press **Connect with code**.

The green dot on the settings icon means synced. When the token expires, create a new one and reconnect.

**Backups:** *Export backup* saves a snapshot file. *Export CSV for Excel* gives every transaction with its category.

## Updating the app

Replace the changed files in the repo. To make sure phones pick up the update promptly, also change `VERSION` in `sw.js` (e.g. `budget-v2`).

PDF reading uses Mozilla's pdf.js (Apache 2.0, see `vendor/PDFJS-LICENSE`).
