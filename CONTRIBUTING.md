# Contributing to Offscreen

Thanks for helping. Offscreen makes videos that go out under someone's name. Changes that keep the person in charge of every scene, and keep credit for footage clear, are the easiest to accept.

## Before you start

- **Bugs:** open an issue with the "Something's broken" form. Say what you did, what you expected and what you saw.
- **Ideas:** open an issue with the "Idea" form before writing code, so we can agree on the shape first.
- **Small fixes** (typos, docs, a clear bug) can go straight to a pull request.

## Working on the code

You need [Node.js](https://nodejs.org) 22 or newer. There's nothing to install from npm: Offscreen uses only what comes with Node. It needs ffmpeg on the same computer to build the videos.

```bash
npm run dev     # the app at http://localhost:8080
npm test        # run the tests (they use a pretend OpenAI and Pexels)
```

How it fits together:

| Path | What it does |
| --- | --- |
| `server.mjs` | The HTTP routes: the app, its API, previews and downloads. |
| `src/script.js` | Splits a script into scenes and picks search words for each. |
| `src/openai.js` | Makes the voice-over with your OpenAI key. |
| `src/pexels.js` | Searches Pexels for footage with your Pexels key and downloads it. |
| `src/captions.js` | Times captions to the voice-over and writes the burned-in captions. |
| `src/video.js` | Builds each scene and the finished video with ffmpeg. |
| `src/store.js` | Projects, scenes, files and settings, kept in the data folder. |
| `site/app/` | The app: script, voice, visuals and export. Also the demo. |
| `test/` | Tests using Node's built-in test runner, ffmpeg and pretend services. |

## Guidelines

- **The person decides.** Every scene, voice and clip of footage can be seen and changed before export.
- **Credit the footage.** Keep where each clip came from and who made it, and put it in the credits file.
- **Your keys, your limits.** Calls use the owner's keys and stop at the monthly limit.
- **No dependencies.** The server uses only Node, plus ffmpeg for video; the pages use only the browser.
- **Plain language.** Messages and docs are read by people who aren't developers. Say what to do, not what went wrong inside.
- Add or update tests with your change, and run `npm test` before opening a pull request.

## Pull requests

Keep each one to a single change, describe what someone would see before and after, and add a screenshot for anything visual.

By contributing, you agree that your contribution is licensed under the [GNU Affero General Public Licence, version 3](LICENSE).

## Be kind

Assume good intent, keep feedback about the work, and help newcomers. Harassment of any kind isn't welcome here.
