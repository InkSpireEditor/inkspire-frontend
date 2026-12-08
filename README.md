<p align="center">
  <img src="public/logo.png" alt="InkSpire Logo" width="200"/>
</p>

# InkSpire Frontend

## ⚠️ WARNING: Under Heavy Development ⚠️

**This project is currently under active and heavy development. It is NOT ready for general use and may contain bugs, incomplete features, or breaking changes. Use at your own risk.**

![CI](https://github.com/InkSpireEditor/inkspire-frontend/actions/workflows/ci.yml/badge.svg?branch=main)

InkSpire is a web-based text editor for writing novels, with a language model available in the
editor. It organises a novel as stories and chapters, generates text on request, and records which
words came from a model and which are yours. This repository is the browser application; it needs
the [InkSpire API](https://github.com/InkSpireEditor/inkspire-api) running.

---

## ✨ Features

- **Text from a language model.** Continue from the end of a chapter, fill in at the caret, or
  rewrite a selected passage, streamed as the model writes it, with a one-off instruction if you
  want one. Reroll or discard what was generated. While you pause at the end of a chapter, the
  editor can propose a completion, accepted with Tab.
- **What you wrote and what a model wrote.** A model's text is tinted green, and the parts of it
  you have since corrected are amber. The record is kept in the chapter file beside the prose,
  and Ctrl+Z undoes the colours with the text.
- **Stories and notes.** Two tabs in the sidebar: the stories with their chapters and one-shots,
  and notes, at the root or in a folder. Files carry tags, and the sidebar filters by them.
- **Saving on its own.** The editor saves a second after you stop typing.
- **Git, in the editor.** The stories are a git working tree. The sidebar marks changed files, a
  file's menu stages, resets or commits it, and the homepage's panel commits what is staged,
  pushes and pulls. A small model proposes the commit message.
- **A homepage** with counts, the files edited last, the words committed per day, and the words in
  each story.
- **Reading, timeline and lorebook views** for a story: the chapters as one document, the events
  per character, and the lorebook as a graph.
- **A phone layout** below 640 pixels wide.

---

## 🧠 Technology Stack

- [Vue.js](https://vuejs.org/) 3, with [Vue Router](https://router.vuejs.org/)
- [Vite](https://vitejs.dev/) and [TypeScript](https://www.typescriptlang.org/)
- [Vitest](https://vitest.dev/) for the tests
- [@noble/hashes](https://github.com/paulmillr/noble-hashes) for the paragraph hash the provenance
  record is keyed by, which has to match the API's byte for byte

---

## 🚀 Getting Started

Requires [Node.js](https://nodejs.org/) 20.19 or later, or 22.12 or later.

```bash
git clone https://github.com/InkSpireEditor/inkspire-frontend.git
cd inkspire-frontend
npm install
npm run dev
```

Then open [http://localhost:5173](http://localhost:5173). The app reloads when a source file
changes. It calls the API at `http://localhost:8000/api`; set `VITE_API_URL` to use another
address.

---

## 📖 Docs

| | |
|---|---|
| [`docs/routes.md`](docs/routes.md) | the app's URLs and what each page reads from them |
| [`docs/icons.md`](docs/icons.md) | every icon, where it is used, and how to add one |
| [`docs/colors.md`](docs/colors.md) | the colour tokens |

---

## 🧪 Quality and Testing

InkSpire uses **AI-assisted development** tools to accelerate coding, followed by **human validation** and **automated tests** for correctness.

```bash
npm run test:unit      # the tests, in watch mode
npx vitest run         # the tests, once
npm run type-check
npm run build
```

The type check, the tests and the build run on every push to `main` and on every pull request.

---

## 📜 License

This project is released under the [PolyForm Noncommercial License 1.0.0](LICENSE). Any
noncommercial purpose is permitted, which the licence spells out as including personal
study, hobby projects and use by charities, schools, public research organisations and
government bodies. It grants no licence for commercial use. The `LICENSE` file is the
terms; this paragraph is not.

It is provided *as is*, without warranty.

---

## 💬 Acknowledgments

InkSpire is based on code developed by:

- [Evann Abrial](https://www.linkedin.com/in/evann-abrial-26b446297/)
- [Lola Chalmin](https://www.linkedin.com/in/lola-chalmin-112ab9290/)
- [Roxane Rossetto](https://www.linkedin.com/in/roxane-rossetto-3b9158211/)

---

*© 2025-2027 InkSpire. Built with care, code, and a bit of inkSpiration.*
