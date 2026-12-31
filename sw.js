"use strict";
// Service worker: keeps the app available offline. Paths are relative to this
// file, so it works at the server's root and under a GitHub Pages subpath.
// - With the laptop server, puzzle data (.../api/...) always comes from the
//   laptop and is never cached.
// - On the static site, the page and the weekly data/bundle.json are cached
//   too, so every drill works without a connection.
// Browsers only run this on https or localhost.

const CACHE = "chess-coach-v17";
const SHELL = ["static/style.css", "static/pieces.js", "static/local.js", "static/app.js",
               "static/manifest.webmanifest", "static/icon-192.png", "static/icon-512.png"];
// Only on the static site; with the server these fail (no token, no bundle) and are skipped.
const OPTIONAL = ["./", "data/bundle.json"];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) =>
    cache.addAll(SHELL).then(() => Promise.allSettled(OPTIONAL.map((u) => cache.add(u))))));
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(caches.keys().then((keys) =>
    Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))));
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== "GET" || url.origin !== self.location.origin ||
      url.pathname.includes("/api/")) return;
  // Network first, so updates show up; the cached copy is the fallback.
  event.respondWith(
    fetch(event.request)
      .then((response) => {
        if (response.ok) {
          const copy = response.clone();
          caches.open(CACHE).then((cache) => cache.put(event.request, copy));
        }
        return response;
      })
      .catch(() => caches.match(event.request, { ignoreSearch: true })));
});
