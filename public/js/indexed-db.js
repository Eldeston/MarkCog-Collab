// Local-first IndexedDB storage for MarkCog Collab (evolved from Activity 4/5)
const DB_NAME = "MarkCogCollabDB";
const DB_VERSION = 2;

let dbPromise = null;

export function openDatabase() {
    if (dbPromise) return dbPromise;

    dbPromise = new Promise((resolve, reject) => {
        const request = indexedDB.open(DB_NAME, DB_VERSION);

        request.onupgradeneeded = (event) => {
            const db = event.target.result;
            if (!db.objectStoreNames.contains("projects")) {
                db.createObjectStore("projects", { keyPath: "id" });
            }
            if (!db.objectStoreNames.contains("syncQueue")) {
                db.createObjectStore("syncQueue", { keyPath: "queueId", autoIncrement: true });
            }
            if (!db.objectStoreNames.contains("meta")) {
                db.createObjectStore("meta", { keyPath: "key" });
            }
            if (!db.objectStoreNames.contains("profilePhotos")) {
                db.createObjectStore("profilePhotos", { keyPath: "id" });
            }
        };

        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });

    return dbPromise;
}

async function runTx(storeName, mode, operation) {
    const db = await openDatabase();
    return new Promise((resolve, reject) => {
        const tx = db.transaction([storeName], mode);
        const store = tx.objectStore(storeName);
        const result = operation(store);

        tx.oncomplete = () => resolve(result?.result);
        tx.onerror = () => reject(tx.error || result?.error);
    });
}

// --- Projects ---

export async function getAllProjects() {
    const db = await openDatabase();
    return new Promise((resolve, reject) => {
        const tx = db.transaction(["projects"], "readonly");
        const req = tx.objectStore("projects").getAll();
        req.onsuccess = () => resolve(req.result || []);
        req.onerror = () => reject(req.error);
    });
}

export async function saveProject(project) {
    await runTx("projects", "readwrite", (store) => store.put(project));
    return project;
}

export async function replaceAllProjects(projects) {
    const db = await openDatabase();
    return new Promise((resolve, reject) => {
        const tx = db.transaction(["projects"], "readwrite");
        const store = tx.objectStore("projects");
        store.clear();
        for (const project of projects) {
            store.put(project);
        }
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
    });
}

export async function deleteProjectLocal(projectId) {
    await runTx("projects", "readwrite", (store) => store.delete(projectId));
}

// --- Sync Queue ---

export async function enqueueSyncOp(op) {
    const entry = {
        ...op,
        queuedAt: new Date().toISOString()
    };
    await runTx("syncQueue", "readwrite", (store) => store.add(entry));
}

export async function getSyncQueue() {
    const db = await openDatabase();
    return new Promise((resolve, reject) => {
        const tx = db.transaction(["syncQueue"], "readonly");
        const req = tx.objectStore("syncQueue").getAll();
        req.onsuccess = () => resolve(req.result || []);
        req.onerror = () => reject(req.error);
    });
}

export async function clearSyncQueue() {
    await runTx("syncQueue", "readwrite", (store) => store.clear());
}

// --- Metadata (Session, Theme, Last Sync) ---

export async function getMeta(key, fallback = null) {
    const db = await openDatabase();
    return new Promise((resolve, reject) => {
        const tx = db.transaction(["meta"], "readonly");
        const req = tx.objectStore("meta").get(key);
        req.onsuccess = () => resolve(req.result ? req.result.value : fallback);
        req.onerror = () => reject(req.error);
    });
}

export async function setMeta(key, value) {
    await runTx("meta", "readwrite", (store) => store.put({ key, value }));
}

// --- Profile Photos (Week 7 Camera API) ---

export async function saveProfilePhoto(photo) {
    await runTx("profilePhotos", "readwrite", (store) =>
        store.put({
            id: "active-profile",
            photo,
            synced: false,
            updatedAt: new Date().toISOString()
        })
    );
}

export async function getProfilePhoto() {
    const db = await openDatabase();
    return new Promise((resolve, reject) => {
        const tx = db.transaction(["profilePhotos"], "readonly");
        const req = tx.objectStore("profilePhotos").get("active-profile");
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => reject(req.error);
    });
}

export async function markProfilePhotoSynced() {
    const existing = await getProfilePhoto();
    if (!existing) return;
    await runTx("profilePhotos", "readwrite", (store) =>
        store.put({ ...existing, synced: true })
    );
}
