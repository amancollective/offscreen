<p align="center">
  <picture>
    <source media="(prefers-color-scheme: light)" srcset="assets/brand/offscreen-logo-on-light.svg">
    <img src="assets/brand/offscreen-logo.svg" alt="Offscreen" width="300">
  </picture>
</p>

<p align="center"><b>From script to finished video, without a camera.</b><br>Offscreen turns a script into a narrated video: an AI voice-over with your own OpenAI key (or your own recordings), stock footage from Pexels matched to each line, and captions, in 16:9 and vertical. It runs on your own computer or server.</p>

<p align="center">
  <a href="https://amancollective.github.io/offscreen/app/"><b>Try the demo</b></a> ·
  <a href="#install-it">Install it</a> ·
  <a href="#how-it-works">How it works</a>
</p>

![Offscreen with a made-up four-scene video about why cities glow: each scene with its night-time footage, words and voice-over, beside the finished frame with captions and the export buttons.](docs/example.png)

## What it does

For a faceless channel, the script takes an evening and everything after it takes three more. Offscreen drafts everything after the script, and you change anything you don't like.

- **Scenes from your script.** Paste a script. Each line, or short paragraph, becomes a scene. Edit the script later and scenes whose words didn't change keep their voice and footage.
- **Voice-over.** An AI voice made with your OpenAI key, in one of ten voices and a style such as calm narrator or upbeat explainer. Or record your own voice for any scene and upload it.
- **Footage for every line.** Offscreen searches [Pexels](https://www.pexels.com), the free stock site, with your key, and picks a different clip for each scene. Search again with other words to swap a scene, or upload your own clip or picture (pictures get a slow zoom).
- **Captions and music.** Captions burned in, in Bold, Boxed or Minimal style and your colour; your channel name in a corner; background music under the voice.
- **16:9 and vertical.** Export for YouTube, and for Shorts, Reels and TikTok, from the same project. Each export comes with its captions as an SRT file, and the project has a credits file listing who made the footage.
- **Monthly limit.** Offscreen stops at the voice-over characters you set each month (200,000 to start with), so a mistake can't run up a bill.

[Try the demo](https://amancollective.github.io/offscreen/app/) with a made-up four-scene video. Nothing is sent anywhere in the demo.

**A note on platforms.** YouTube and others look for original value, and many ask creators to say when realistic content is made or changed with AI. Check the rules where you post, and bring your own angle in the script.

## Install it

You need:

- **An OpenAI key** for the AI voice-over, from [platform.openai.com](https://platform.openai.com). Check OpenAI's site for prices; Offscreen counts each scene's characters. Without one, record your own voice.
- **A Pexels key** for footage. It's free at [pexels.com/api](https://www.pexels.com/api/). Pexels limits how many searches a key can make each hour; check its page for the numbers. Without one, upload your own footage.

**On Render:** fork this repository, then in [Render](https://render.com) choose **New**, then **Blueprint**, and pick your fork. Paste your keys when Render asks for `OFFSCREEN_OPENAI_KEY` and `OFFSCREEN_PEXELS_KEY` (or leave them empty and enter them in **Settings**). Projects are kept on a disk, which needs one of Render's paid plans. Sign in with the `OFFSCREEN_PASSWORD` that Render made for you, under **Environment**.

**With Docker:**

```bash
docker build -t offscreen .
docker run -d -p 8080:8080 -v offscreen-data:/data \
  -e OFFSCREEN_PASSWORD='choose-a-long-password' \
  offscreen
```

**On your own computer:** you need [Node.js](https://nodejs.org) 22 or newer and [ffmpeg](https://ffmpeg.org/download.html) (on a Mac with Homebrew: `brew install ffmpeg`).

```bash
git clone https://github.com/amancollective/offscreen.git
cd offscreen
npm start
```

Open [http://localhost:8080](http://localhost:8080), add your keys in **Settings**, then choose **New video**.

## How it works

1. **Script.** Each line becomes a scene, and Offscreen picks a few search words from it (you can change them).
2. **Voice-over.** Each scene's words go to OpenAI's text-to-speech (`gpt-4o-mini-tts` to start with, which follows the voice style; `tts-1` works too). Only the words are sent.
3. **Footage.** Each scene's search words go to Pexels, in the shape of your video. Offscreen downloads a clip at least 1080 pixels on its short side when there is one, and keeps who made it.
4. **Export.** ffmpeg makes each scene as long as its voice plus a short pause, loops the clip if it's shorter, fills the frame, burns in the captions, then joins the scenes and adds the music.

Captions are timed by sharing each scene's time across its words, which is close but not word-perfect. Check the export before you post it.

## Settings

| Setting | What it does |
| --- | --- |
| `OFFSCREEN_PASSWORD` | The password. Needed on any server. Without it, Offscreen only answers on the computer it runs on. |
| `OFFSCREEN_OPENAI_KEY` | Optional. Your OpenAI key, instead of entering it in the app. |
| `OFFSCREEN_PEXELS_KEY` | Optional. Your Pexels key, instead of entering it in the app. |
| `OFFSCREEN_SECRET` | Optional. Signs your sign-in cookie. Set a long random value so sign-ins survive restarts. |
| `OFFSCREEN_DATA_DIR` | Where projects and settings are kept. Default `./data`. |
| `OFFSCREEN_TRUST_PROXY` | Set to `1` behind a proxy such as Render's. |
| `PORT`, `HOST` | Where to listen. Default `127.0.0.1:8080`; use `HOST=0.0.0.0` on a server. |

Keys are kept in `config.json` in the data folder, readable only by the account running Offscreen, and are never sent to the browser. Previews of Pexels results are passed through the server, so the page itself loads nothing from other sites.

## Footage and music

Pexels footage is free to use under the [Pexels licence](https://www.pexels.com/license/). Among other things, it says not to show identifiable people in a bad light, not to suggest that the people in it endorse you, and not to sell unaltered copies. Credit isn't required but is appreciated: the credits file is ready to paste into your video's description. For music, use tracks you have the rights to.

## Making changes

```bash
npm test     # scenes, captions, voice-over and footage (pretend OpenAI and Pexels), exports and sign-in
```

The tests need ffmpeg and make their own short test clips. See [CONTRIBUTING.md](CONTRIBUTING.md).

## Want help?

Offscreen is made by **Aman Dudeja**. If you'd like it set up for your channel, or a fractional CFO to look at the numbers behind your business, get in touch at **[amandudeja.com](https://amandudeja.com)**.

## Licence

Offscreen is released under the [GNU Affero General Public Licence v3.0](LICENSE). You can use it and change it for free. If you change it and offer it to other people as a hosted service, you must share your changes under the same licence. We chose the AGPL so a video tool that others might run as a paid service stays open for the people using it.

The fonts are under the SIL Open Font Licence (see [site/fonts](site/fonts/README.md)); the caption font in `assets/fonts` is an extra-bold cut of Plus Jakarta Sans, under the same licence and renamed so it isn't mistaken for the original. The script and pictures in the demo are made up. OpenAI, Pexels, YouTube, Instagram Reels and TikTok are trademarks of their owners, and Offscreen isn't connected with them. The Offscreen name and logo identify this project; see [docs/brand.md](docs/brand.md) for how to use them.

## Contributing

Bug reports, ideas and fixes are welcome, especially from people running real channels. Start with [CONTRIBUTING.md](CONTRIBUTING.md).
