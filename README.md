# AI-Powered Offline-First Project Management PWA

Mobile Application Development (UCA / FEUC) — Final Assessment (Task 1).

## Overview
An installable Progressive Web Application (PWA) combining Kanban-style project management with AI-assisted planning, designed offline-first with IndexedDB local storage and automatic synchronization to MongoDB via a Node.js/Express REST API.

## Planned Tech Stack
- **Frontend:** Responsive HTML, CSS, JavaScript, Web App Manifest (`manifest.json`), Service Worker (`sw.js`)
- **Offline Storage:** IndexedDB (local-first queue + sync)
- **Backend:** Node.js, Express.js, MongoDB
- **AI:** Google Gemini API (user-selectable AI assistance)

## Local Setup
1. Copy `.env.example` to `.env` and fill in your local or cloud MongoDB URI and API keys.
2. Run `npm install`.
3. Run `npm start` (or `npm run dev`).
