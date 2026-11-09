# Learnbox 2.0 (build 0.3.8): macOS, Intel

The first downloadable build of Learnbox, a fork of [LearnHarness](https://github.com/amosblomqvist/learnharness) by Amos Blomqvist.

## Download

`Learnbox 2.0-0.3.8.dmg` is for Intel Macs. It also runs on Apple-silicon Macs through Rosetta.

## Install

1. Open the DMG and drag **Learnbox 2.0** into **Applications**.
2. The app is **not signed by Apple** (ad-hoc signature, not notarized), so macOS blocks the first start. Do one of these:
   - Right-click the app in Applications, choose **Open**, then **Open** again.
   - Or run this in Terminal: `xattr -dr com.apple.quarantine "/Applications/Learnbox 2.0.app"`
3. macOS asks for microphone access again after every new build.

## What you need

- Your own AI access: API keys of your providers, or the local Claude CLI. Nothing is included.
- For the phone app: Tailscale on the Mac and on the phone.
- Your data stays on your Mac, in `~/Library/Application Support/Learnbox`. Removing the app does not remove it.

## Source code and license

- Learnbox is free software under the **GNU AGPL-3.0-only**. The program comes with no warranty.
- The complete source of this build is the tag of this release: <https://github.com/goddanix/LearnBox-2.0/tree/learnbox-2.0-0.3.8>
- It is a modified version of LearnHarness by Amos Blomqvist, and it is not affiliated with or endorsed by him. Credits and the statement of what was changed are in [NOTICE.md](../../NOTICE.md). The licence text and `NOTICE.md` are also inside the app (`Contents/Resources`).
- The app contains Electron and Chromium and other open-source packages under their own licences (`LICENSES.chromium.html` and `LICENSE.electron.txt` in `Contents/Resources`).
