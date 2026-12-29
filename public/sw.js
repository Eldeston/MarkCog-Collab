const CACHE_NAME = "markcog-collab-v7";

const PRECACHE_ASSETS = [
    "/",
    "/auth",
    "/index.html",
    "/auth.html",
    "/manifest.json",
    "/css/style.css",
    "/icons/icon.svg",
    "/js/register-sw.js",
    "/js/indexed-db.js",
    "/js/profile-utils.js",
    "/js/api.js",
    "/js/auth.js",
    "/js/app.js"
];

self.addEventListener("install", (event) => {
    event.waitUntil(
        caches.open(CACHE_NAME)
            .then((cache) => cache.addAll(PRECACHE_ASSETS))
            .then(() => self.skipWaiting())
    );
});

self.addEventListener("activate", (event) => {
    event.waitUntil(
        caches.keys()
            .then((keys) => Promise.all(
                keys
                    .filter((key) => key !== CACHE_NAME)
                    .map((key) => caches.delete(key))
            ))
            .then(() => self.clients.claim())
    );
});

self.addEventListener("fetch", (event) => {
    if (event.request.method !== "GET") return;

    const url = new URL(event.request.url);
    if (url.origin !== self.location.origin) return;
    if (url.pathname.startsWith("/api/")) return;

    // Network-first for HTML navigations with cached fallback (works cleanly in Airplane Mode)
    if (event.request.mode === "navigate") {
        event.respondWith(
            fetch(event.request)
                .then((response) => {
                    const copy = response.clone();
                    caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
                    return response;
                })
                .catch(async () => {
                    return (await caches.match(event.request)) || (await caches.match("/"));
                })
        );
        return;
    }

    // Cache-first for static app shell assets
    event.respondWith(
        caches.match(event.request).then((cached) => {
            if (cached) return cached;
            return fetch(event.request).then((response) => {
                if (response && response.ok) {
                    const copy = response.clone();
                    caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
                }
                return response;
            });
        })
    );
});

// Handle system notification clicks (Week 9 Practical Guide)
self.addEventListener("notificationclick", (event) => {
    const targetUrl = event.notification.data?.url || "/";
    event.notification.close();

    event.waitUntil(
        clients.matchAll({ type: "window", includeUncontrolled: true }).then((windowClients) => {
            for (const client of windowClients) {
                if ("focus" in client) {
                    return client.focus();
                }
            }
            return clients.openWindow(targetUrl);
        })
    );
});
