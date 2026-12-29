import {
    getSyncQueue,
    clearSyncQueue,
    replaceAllProjects,
    setMeta
} from "./indexed-db.js";

async function requestJson(url, options = {}) {
    const response = await fetch(url, {
        headers: {
            "Content-Type": "application/json",
            ...(options.headers || {})
        },
        ...options
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
        const error = new Error(data.message || `Request failed (${response.status})`);
        error.status = response.status;
        error.offlineFallback = Boolean(data.offlineFallback);
        throw error;
    }
    return data;
}

export async function signup(payload) {
    return requestJson("/api/auth/signup", {
        method: "POST",
        body: JSON.stringify(payload)
    });
}

export async function login(payload) {
    return requestJson("/api/auth/login", {
        method: "POST",
        body: JSON.stringify(payload)
    });
}

export async function syncWithServer(email) {
    if (!email || !navigator.onLine) {
        return { synced: false, reason: "offline" };
    }

    const operations = await getSyncQueue();
    const result = await requestJson(`/api/sync/${encodeURIComponent(email)}`, {
        method: "POST",
        body: JSON.stringify({ operations })
    });

    await clearSyncQueue();
    if (Array.isArray(result.projects) && result.projects.length > 0) {
        await replaceAllProjects(result.projects);
    }
    await setMeta("lastSyncedAt", result.syncedAt);

    return {
        synced: true,
        applied: result.applied,
        syncedAt: result.syncedAt,
        projects: result.projects || []
    };
}

export async function requestAiPlan(goal, provider) {
    return requestJson("/api/ai/plan", {
        method: "POST",
        body: JSON.stringify({ goal, provider })
    });
}
