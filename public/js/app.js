import {
    getAllProjects,
    saveProject,
    deleteProjectLocal,
    enqueueSyncOp,
    getSyncQueue,
    getMeta,
    setMeta,
    saveProfilePhoto,
    getProfilePhoto,
    markProfilePhotoSynced
} from "./indexed-db.js";
import { syncWithServer, requestAiPlan } from "./api.js";
import {
    detectBrowserTimeZone,
    getTimeZoneOffsetLabel,
    populateTimeZoneSelect,
    formatDateTimeInTimeZone,
    formatLocationSummary,
    detectCurrentCoordinates,
    reverseGeocode,
    forwardGeocode
} from "./profile-utils.js";

let projects = [];
let activeProjectId = null;
let currentUser = null;
let localProfile = null;
let activeTimeZone = detectBrowserTimeZone();
let lastGeneratedPlan = null;
let cameraStream = null;

function uid(prefix) {
    if (window.crypto && crypto.randomUUID) {
        return `${prefix}_${crypto.randomUUID().slice(0, 8)}`;
    }
    return `${prefix}_${Date.now()}_${Math.floor(Math.random() * 1000)}`;
}

function escapeHtml(value) {
    return String(value ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
}

function formatDate(iso) {
    if (!iso) return "Unknown";
    return formatDateTimeInTimeZone(iso, activeTimeZone, {
        dateStyle: "medium",
        timeStyle: "short"
    });
}

function getActiveProfile() {
    if (currentUser) return currentUser;
    if (localProfile) return localProfile;
    return {
        firstName: "",
        lastName: "",
        email: "",
        gender: "Prefer not to say",
        major: "",
        bio: "",
        timezone: activeTimeZone || detectBrowserTimeZone(),
        location: { city: "", state: "", country: "", address: "", latitude: null, longitude: null }
    };
}

function getFormLocation() {
    const latRaw = document.getElementById("profLatitude").value.trim();
    const lonRaw = document.getElementById("profLongitude").value.trim();
    return {
        city: document.getElementById("profCity").value.trim(),
        state: document.getElementById("profState").value.trim(),
        country: document.getElementById("profCountry").value.trim(),
        address: document.getElementById("profAddress").value.trim(),
        latitude: latRaw === "" ? null : Number(latRaw),
        longitude: lonRaw === "" ? null : Number(lonRaw)
    };
}

function updateClockAndSummary() {
    const now = new Date();
    const tz = document.getElementById("profTimezone")?.value || activeTimeZone || detectBrowserTimeZone();
    const offset = getTimeZoneOffsetLabel(tz, now);
    const timeOnly = formatDateTimeInTimeZone(now, tz, { dateStyle: undefined, timeStyle: "medium" });

    const headerClock = document.getElementById("headerClockPill");
    if (headerClock) {
        headerClock.textContent = `${timeOnly} ${offset}`.trim();
    }

    const summaryTime = document.getElementById("summaryTime");
    const summaryTz = document.getElementById("summaryTimezone");
    const tzPreview = document.getElementById("timezonePreview");
    if (summaryTime) summaryTime.textContent = timeOnly;
    if (summaryTz) summaryTz.textContent = offset ? `${tz} (${offset})` : tz;
    if (tzPreview) tzPreview.textContent = `Local time: ${formatDateTimeInTimeZone(now, tz)}`;

    const first = document.getElementById("profFirstName")?.value.trim() || "";
    const last = document.getElementById("profLastName")?.value.trim() || "";
    const fullName = [first, last].filter(Boolean).join(" ") || (currentUser ? "User" : "Guest Mode");
    const summaryName = document.getElementById("summaryName");
    const summaryEmail = document.getElementById("summaryEmail");
    const summaryLocation = document.getElementById("summaryLocation");
    if (summaryName) summaryName.textContent = fullName;
    if (summaryEmail) summaryEmail.textContent = document.getElementById("profEmail")?.value.trim() || (currentUser ? currentUser.email : "Local-only IndexedDB profile");
    if (summaryLocation) summaryLocation.textContent = `Location: ${formatLocationSummary(getFormLocation())}`;
}

function updateMapPreview() {
    const container = document.getElementById("mapPreviewContainer");
    const frame = document.getElementById("mapFrame");
    const coordsText = document.getElementById("coordsText");
    const openLink = document.getElementById("openMapLink");
    const latRaw = document.getElementById("profLatitude").value.trim();
    const lonRaw = document.getElementById("profLongitude").value.trim();
    const lat = Number(latRaw);
    const lon = Number(lonRaw);

    if (
        latRaw === "" || lonRaw === "" ||
        !Number.isFinite(lat) || !Number.isFinite(lon) ||
        lat < -90 || lat > 90 || lon < -180 || lon > 180
    ) {
        container.classList.add("hidden");
        frame.removeAttribute("src");
        return;
    }

    const delta = 0.02;
    frame.src = `https://www.openstreetmap.org/export/embed.html?bbox=${(lon - delta).toFixed(6)},${(lat - delta).toFixed(6)},${(lon + delta).toFixed(6)},${(lat + delta).toFixed(6)}&layer=mapnik&marker=${lat},${lon}`;
    coordsText.textContent = `Coordinates: ${lat.toFixed(5)}, ${lon.toFixed(5)}`;
    openLink.href = `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lon}#map=14/${lat}/${lon}`;
    container.classList.remove("hidden");
}

function applyLocationFields(location = {}) {
    document.getElementById("profCity").value = location.city || "";
    document.getElementById("profState").value = location.state || "";
    document.getElementById("profCountry").value = location.country || "";
    document.getElementById("profAddress").value = location.address || "";
    document.getElementById("profLatitude").value = location.latitude !== null && location.latitude !== undefined ? location.latitude : "";
    document.getElementById("profLongitude").value = location.longitude !== null && location.longitude !== undefined ? location.longitude : "";
    updateMapPreview();
    updateClockAndSummary();
}

function populateProfileForm(profile) {
    activeTimeZone = profile.timezone || detectBrowserTimeZone();
    document.getElementById("profFirstName").value = profile.firstName || "";
    document.getElementById("profLastName").value = profile.lastName || "";
    document.getElementById("profEmail").value = profile.email || "";
    document.getElementById("profGender").value = profile.gender || "Prefer not to say";
    document.getElementById("profMajor").value = profile.major || "";
    document.getElementById("profBio").value = profile.bio || "";
    populateTimeZoneSelect(document.getElementById("profTimezone"), activeTimeZone, document.getElementById("timezoneFilter").value);
    applyLocationFields(profile.location || {});
    updateClockAndSummary();
}

function calcProgress(project) {
    const allTasks = (project.columns || []).flatMap((c) => c.tasks || []);
    if (allTasks.length === 0) return { done: 0, total: 0, pct: 0 };
    const done = allTasks.filter((t) => t.done).length;
    return { done, total: allTasks.length, pct: Math.round((done / allTasks.length) * 100) };
}

function buildDemoProjects() {
    const now = new Date().toISOString();
    return [
        {
            id: "demo_roadmap",
            workspace: "Academic",
            title: "MarkCog Collab PWA Roadmap",
            description: "Core architecture, offline sync, and final assessment demo.",
            collaborators: [],
            updatedAt: now,
            createdAt: now,
            columns: [
                {
                    id: "col_proto",
                    title: "Prototype",
                    tasks: [
                        { id: "t1", title: "Apply Figma color stylesheet", done: true, priority: "high" },
                        { id: "t2", title: "Set up IndexedDB object stores", done: true, priority: "high" },
                        { id: "t3", title: "Wire two-way MongoDB sync queue", done: false, priority: "high" },
                        { id: "t4", title: "Connect Gemini AI planning route", done: false, priority: "medium" }
                    ]
                },
                {
                    id: "col_deploy",
                    title: "Deployment",
                    tasks: [
                        { id: "t5", title: "Test Service Worker in Airplane Mode", done: false, priority: "high" },
                        { id: "t6", title: "Record video demonstration", done: false, priority: "high" },
                        { id: "t7", title: "Remove node_modules & ZIP (<512MB)", done: false, priority: "medium" }
                    ]
                }
            ]
        },
        {
            id: "demo_uca_team",
            workspace: "Team",
            title: "UCA Website Collaboration",
            description: "Shared team board demonstrating multi-column Kanban workflow.",
            collaborators: ["team@uca.example"],
            updatedAt: now,
            createdAt: now,
            columns: [
                {
                    id: "col_idea",
                    title: "Ideation",
                    tasks: [
                        { id: "u1", title: "Draft user stories", done: true, priority: "medium" },
                        { id: "u2", title: "Collect stakeholder feedback", done: false, priority: "low" }
                    ]
                },
                {
                    id: "col_design",
                    title: "Design",
                    tasks: [
                        { id: "u3", title: "Responsive desktop rail", done: true, priority: "medium" },
                        { id: "u4", title: "Mobile floating pill bar", done: true, priority: "high" }
                    ]
                }
            ]
        },
        {
            id: "demo_portfolio",
            workspace: "Personal",
            title: "Personal Web Portfolio",
            description: "Completed showcase site modeled after the Deliverable 1 prototype.",
            collaborators: [],
            updatedAt: now,
            createdAt: now,
            columns: [
                {
                    id: "col_pf_proto",
                    title: "Prototype",
                    tasks: [
                        { id: "p1", title: "Design hero & project cards", done: true, priority: "high" },
                        { id: "p2", title: "Add dark/light theme toggle", done: true, priority: "medium" },
                        { id: "p3", title: "Write project case studies", done: true, priority: "medium" }
                    ]
                },
                {
                    id: "col_pf_deploy",
                    title: "Deployment",
                    tasks: [
                        { id: "p4", title: "Optimize images & Lighthouse score", done: true, priority: "high" },
                        { id: "p5", title: "Publish to GitHub Pages", done: true, priority: "high" }
                    ]
                }
            ]
        },
        {
            id: "demo_potholegrade",
            workspace: "Academic",
            title: "PotholeGrade AI Portfolio",
            description: "AI for Creativity final submission due 9 January 2027.",
            collaborators: [],
            updatedAt: now,
            createdAt: now,
            columns: [
                {
                    id: "col_pg_research",
                    title: "Research",
                    tasks: [
                        { id: "g1", title: "Collect 12 base papers", done: true, priority: "high" },
                        { id: "g2", title: "Trim R&D doc to 2,500 ±10% words", done: false, priority: "high" },
                        { id: "g3", title: "Remove WORKING NOTES section", done: false, priority: "medium" }
                    ]
                },
                {
                    id: "col_pg_model",
                    title: "Model & Evidence",
                    tasks: [
                        { id: "g4", title: "Run & verify all 18 notebook cells", done: false, priority: "high" },
                        { id: "g5", title: "Export evidence PDF & screenshots", done: false, priority: "medium" },
                        { id: "g6", title: "Record 6–8 min video essay", done: false, priority: "high" }
                    ]
                }
            ]
        },
        {
            id: "demo_sdv",
            workspace: "Personal",
            title: "Super Duper Vanilla Roadmap",
            description: "Ongoing shader pack updates and community issue triage.",
            collaborators: ["contributors@eld.example"],
            updatedAt: now,
            createdAt: now,
            columns: [
                {
                    id: "col_sdv_proto",
                    title: "Prototype",
                    tasks: [
                        { id: "s1", title: "Tune atmospheric scattering", done: true, priority: "medium" },
                        { id: "s2", title: "Test mobile GPU compatibility", done: true, priority: "high" },
                        { id: "s3", title: "Fix water reflection artifact", done: false, priority: "high" }
                    ]
                },
                {
                    id: "col_sdv_rel",
                    title: "Release",
                    tasks: [
                        { id: "s4", title: "Update changelog & docs", done: false, priority: "low" },
                        { id: "s5", title: "Tag release build on GitHub", done: false, priority: "medium" }
                    ]
                }
            ]
        }
    ];
}

// --- UI Status & Sync ---

async function refreshStatusBar() {
    const pill = document.getElementById("connectivityPill");
    const online = navigator.onLine;
    pill.textContent = online ? "● Online" : "● Offline";
    pill.className = online ? "pill pill-online" : "pill pill-offline";

    const queue = await getSyncQueue();
    document.getElementById("syncQueuePill").textContent = `${queue.length} queued`;

    const lastSynced = await getMeta("lastSyncedAt", null);
    document.getElementById("lastSyncText").textContent = lastSynced
        ? `Last synced: ${new Date(lastSynced).toLocaleString()}`
        : "Last synced: Never (local-only mode)";
}

async function attemptSync() {
    if (!currentUser || !navigator.onLine) {
        await refreshStatusBar();
        return;
    }
    try {
        const res = await syncWithServer(currentUser.email);
        if (res.synced && res.projects.length > 0) {
            projects = res.projects;
            renderAll();
        }
    } catch (error) {
        console.warn("Background sync deferred:", error.message);
    }
    await refreshStatusBar();
}

async function persistProjectChange(project) {
    project.updatedAt = new Date().toISOString();
    await saveProject(project);
    await enqueueSyncOp({ type: "upsert_project", payload: project });
    await refreshStatusBar();
    if (navigator.onLine && currentUser) {
        attemptSync();
    }
}

// --- Navigation ---

function switchView(viewName) {
    document.querySelectorAll(".view").forEach((el) => el.classList.remove("active"));
    document.querySelectorAll(".nav-item").forEach((el) => el.classList.remove("active"));

    const targetView = document.getElementById(`view-${viewName}`);
    const targetBtn = document.querySelector(`.nav-item[data-view="${viewName}"]`);
    if (targetView) targetView.classList.add("active");
    if (targetBtn) targetBtn.classList.add("active");

    if (viewName === "dashboard") renderDashboard();
    if (viewName === "shared") renderShared();
    if (viewName === "account") renderAccount();
}

// --- Rendering ---

function renderProjectCard(project) {
    const { pct } = calcProgress(project);
    const colsHtml = (project.columns || []).slice(0, 3).map((col) => {
        const tasks = col.tasks || [];
        const itemsHtml = tasks.slice(0, 4).map((t) => `
            <div class="mini-task ${t.done ? "done" : ""}">
                <span>${escapeHtml(t.title)}</span>
                <span>${t.done ? "✅" : "◻️"}</span>
            </div>
        `).join("");
        const more = tasks.length > 4 ? `<div class="muted" style="font-size:0.75rem;">...${tasks.length - 4} more items.</div>` : "";
        return `<div class="mini-col"><h4>${escapeHtml(col.title)}</h4>${itemsHtml}${more}</div>`;
    }).join("");

    return `
        <article class="project-card" data-project-id="${escapeHtml(project.id)}">
            <div class="project-card-header">
                <h3 class="project-card-title">${escapeHtml(project.title)} ${pct === 100 && calcProgress(project).total > 0 ? "✅" : ""}</h3>
                <span class="badge badge-low">${escapeHtml(project.workspace || "Personal")}</span>
            </div>
            <p class="project-meta">Last Updated: ${formatDate(project.updatedAt)}</p>
            <div class="progress-row">
                <span>Milestone Progress: ${pct}%</span>
                <div class="progress-track"><div class="progress-fill" style="width:${pct}%"></div></div>
            </div>
            <div class="mini-columns">${colsHtml}</div>
        </article>
    `;
}

function renderProjectsGrid() {
    const query = (document.getElementById("searchInput").value || "").trim().toLowerCase();
    const workspace = document.getElementById("workspaceFilter").value;

    const filtered = projects.filter((p) => {
        const matchesWorkspace = workspace === "all" || (p.workspace || "Personal") === workspace;
        if (!matchesWorkspace) return false;
        if (!query) return true;
        const inTitle = (p.title || "").toLowerCase().includes(query);
        const inTasks = (p.columns || []).some((c) => (c.tasks || []).some((t) => (t.title || "").toLowerCase().includes(query)));
        return inTitle || inTasks;
    });

    const grid = document.getElementById("projectsGrid");
    grid.innerHTML = filtered.map(renderProjectCard).join("") + `
        <button class="create-board-card" id="gridCreateBoardCard" type="button">
            <h3>Create A New Board +</h3>
            <p>Start from a blank board or AI-generated template.</p>
        </button>
    `;

    grid.querySelectorAll(".project-card").forEach((card) => {
        card.addEventListener("click", () => openBoard(card.dataset.projectId));
    });
    document.getElementById("gridCreateBoardCard")?.addEventListener("click", openNewBoardModal);
}

function openBoard(projectId) {
    activeProjectId = projectId;
    const project = projects.find((p) => p.id === projectId);
    if (!project) return;

    document.getElementById("projectsOverview").style.display = "none";
    document.getElementById("boardDetailView").style.display = "block";
    document.getElementById("boardTitle").textContent = project.title;
    const { done, total, pct } = calcProgress(project);
    document.getElementById("boardMeta").textContent = `${project.workspace || "Personal"} · Last updated ${formatDate(project.updatedAt)} · ${done}/${total} tasks done (${pct}%)`;

    const container = document.getElementById("boardColumns");
    container.innerHTML = (project.columns || []).map((col) => `
        <div class="board-col" data-col-id="${escapeHtml(col.id)}">
            <div class="board-col-header">
                <h3>${escapeHtml(col.title)}</h3>
                <span class="muted" style="font-size:0.8rem;">${(col.tasks || []).length}</span>
            </div>
            ${(col.tasks || []).map((task) => `
                <div class="task-card ${task.done ? "done" : ""}" data-task-id="${escapeHtml(task.id)}">
                    <div class="task-card-row">
                        <input type="checkbox" id="chk_${escapeHtml(task.id)}" ${task.done ? "checked" : ""}>
                        <label for="chk_${escapeHtml(task.id)}">${escapeHtml(task.title)}</label>
                    </div>
                    <div class="task-actions">
                        <span class="badge badge-${escapeHtml(task.priority || "medium")}">${escapeHtml(task.priority || "medium")}</span>
                        <button class="btn btn-ghost btn-sm" data-delete-task="${escapeHtml(task.id)}" type="button" aria-label="Delete task">✕</button>
                    </div>
                </div>
            `).join("")}
            <form class="add-task-form" style="display:flex; gap:6px; margin-top:4px;">
                <input class="form-control" type="text" placeholder="Add a task..." required style="flex:1; padding:8px 10px;">
                <button class="btn btn-primary btn-sm" type="submit">+</button>
            </form>
        </div>
    `).join("");

    container.querySelectorAll(".board-col").forEach((colEl) => {
        const colId = colEl.dataset.colId;
        const col = project.columns.find((c) => c.id === colId);

        colEl.querySelectorAll('input[type="checkbox"]').forEach((chk) => {
            chk.addEventListener("change", async () => {
                const taskId = chk.closest(".task-card").dataset.taskId;
                const task = col.tasks.find((t) => t.id === taskId);
                if (!task) return;
                task.done = chk.checked;
                await persistProjectChange(project);
                openBoard(project.id);
            });
        });

        colEl.querySelectorAll("[data-delete-task]").forEach((btn) => {
            btn.addEventListener("click", async () => {
                col.tasks = col.tasks.filter((t) => t.id !== btn.dataset.deleteTask);
                await persistProjectChange(project);
                openBoard(project.id);
            });
        });

        colEl.querySelector(".add-task-form").addEventListener("submit", async (e) => {
            e.preventDefault();
            const input = e.target.querySelector("input");
            const title = input.value.trim();
            if (!title) return;

            const permission = await checkNotificationPermission();
            col.tasks.push({ id: uid("task"), title, done: false, priority: "medium" });
            await persistProjectChange(project);

            const taskStatus = document.getElementById("taskStatus");
            if (taskStatus) taskStatus.textContent = `Task saved successfully: "${title}"`;
            if (permission === "granted") {
                await showTaskNotification(title);
            }
            openBoard(project.id);
        });
    });
}

function renderDashboard() {
    const totalProjects = projects.length;
    const allTasks = projects.flatMap((p) => (p.columns || []).flatMap((c) => c.tasks || []));
    const doneTasks = allTasks.filter((t) => t.done).length;
    const avgPct = allTasks.length ? Math.round((doneTasks / allTasks.length) * 100) : 0;

    document.getElementById("statsGrid").innerHTML = `
        <div class="stat-card"><div class="stat-value">${totalProjects}</div><div class="stat-label">Active Boards</div></div>
        <div class="stat-card"><div class="stat-value">${allTasks.length}</div><div class="stat-label">Total Tasks</div></div>
        <div class="stat-card"><div class="stat-value">${doneTasks}</div><div class="stat-label">Completed Tasks</div></div>
        <div class="stat-card"><div class="stat-value">${avgPct}%</div><div class="stat-label">Overall Completion</div></div>
    `;

    document.getElementById("dashboardProgressList").innerHTML = projects.map((p) => {
        const { pct, done, total } = calcProgress(p);
        return `
            <div style="margin-bottom:14px;">
                <div class="progress-row" style="margin-bottom:6px;">
                    <span>${escapeHtml(p.title)}</span>
                    <span class="muted" style="margin-left:auto;">${done}/${total} (${pct}%)</span>
                </div>
                <div class="progress-track"><div class="progress-fill" style="width:${pct}%"></div></div>
            </div>
        `;
    }).join("") || `<p class="muted">No projects yet. Create your first board from Home.</p>`;
}

function renderShared() {
    const shared = projects.filter((p) => p.workspace === "Team" || (p.collaborators && p.collaborators.length > 0));
    const grid = document.getElementById("sharedGrid");
    if (shared.length === 0) {
        grid.innerHTML = `<p class="muted">No shared team boards yet. Create a board under the "Team" workspace to see it here.</p>`;
        return;
    }
    grid.innerHTML = shared.map(renderProjectCard).join("");
    grid.querySelectorAll(".project-card").forEach((card) => {
        card.addEventListener("click", () => {
            switchView("home");
            openBoard(card.dataset.projectId);
        });
    });
}

function renderAccount() {
    const greeting = document.getElementById("greetingHeading");
    const summary = document.getElementById("accountSummary");
    const authBtn = document.getElementById("authLinkBtn");
    const signOutBtn = document.getElementById("signOutBtn");
    const passwordFieldset = document.getElementById("passwordFieldset");
    const profile = getActiveProfile();

    if (currentUser) {
        greeting.textContent = `Welcome back, ${currentUser.firstName || currentUser.email}.`;
        summary.textContent = `Signed in as ${currentUser.firstName} ${currentUser.lastName} (${currentUser.email}). Boards sync automatically with MongoDB when online.`;
        authBtn.style.display = "none";
        signOutBtn.style.display = "inline-flex";
        passwordFieldset.style.display = "block";
    } else {
        const nameLabel = profile.firstName || "Guest";
        greeting.textContent = `Welcome back, ${nameLabel}.`;
        summary.textContent = "Using local-only IndexedDB mode. You can still configure your profile, timezone, and location locally — or sign in to sync with MongoDB.";
        authBtn.style.display = "inline-flex";
        signOutBtn.style.display = "none";
        passwordFieldset.style.display = "none";
    }

    populateProfileForm(profile);
}

function renderAll() {
    renderAccount();
    renderProjectsGrid();
    if (activeProjectId && projects.some((p) => p.id === activeProjectId)) {
        openBoard(activeProjectId);
    }
}

// --- Modal & Events ---

function openNewBoardModal() {
    document.getElementById("newBoardModal").classList.add("open");
    document.getElementById("newBoardTitle").focus();
}

function closeNewBoardModal() {
    document.getElementById("newBoardModal").classList.remove("open");
    document.getElementById("newBoardForm").reset();
}

document.querySelectorAll(".nav-item").forEach((btn) => {
    btn.addEventListener("click", () => switchView(btn.dataset.view));
});

document.getElementById("openNewBoardBtn").addEventListener("click", openNewBoardModal);
document.getElementById("cancelNewBoardBtn").addEventListener("click", closeNewBoardModal);
document.getElementById("searchInput").addEventListener("input", renderProjectsGrid);
document.getElementById("workspaceFilter").addEventListener("change", renderProjectsGrid);
document.getElementById("syncNowBtn").addEventListener("click", attemptSync);

document.getElementById("backToProjectsBtn").addEventListener("click", () => {
    activeProjectId = null;
    document.getElementById("boardDetailView").style.display = "none";
    document.getElementById("projectsOverview").style.display = "block";
    renderProjectsGrid();
});

document.getElementById("newBoardForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const project = {
        id: uid("proj"),
        title: document.getElementById("newBoardTitle").value.trim(),
        workspace: document.getElementById("newBoardWorkspace").value,
        description: document.getElementById("newBoardDesc").value.trim(),
        collaborators: [],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        columns: [
            { id: uid("col"), title: "To Do", tasks: [] },
            { id: uid("col"), title: "In Progress", tasks: [] },
            { id: uid("col"), title: "Done", tasks: [] }
        ]
    };
    projects.unshift(project);
    await persistProjectChange(project);
    closeNewBoardModal();
    openBoard(project.id);
});

document.getElementById("addColumnBtn").addEventListener("click", async () => {
    const project = projects.find((p) => p.id === activeProjectId);
    if (!project) return;
    const title = prompt("New column name:");
    if (!title || !title.trim()) return;
    project.columns.push({ id: uid("col"), title: title.trim(), tasks: [] });
    await persistProjectChange(project);
    openBoard(project.id);
});

document.getElementById("deleteProjectBtn").addEventListener("click", async () => {
    if (!activeProjectId) return;
    if (!confirm("Delete this board locally (and sync deletion when online)?")) return;
    const deletedId = activeProjectId;
    projects = projects.filter((p) => p.id !== deletedId);
    await deleteProjectLocal(deletedId);
    await enqueueSyncOp({ type: "delete_project", projectId: deletedId });
    activeProjectId = null;
    document.getElementById("boardDetailView").style.display = "none";
    document.getElementById("projectsOverview").style.display = "block";
    renderProjectsGrid();
    await refreshStatusBar();
    if (navigator.onLine && currentUser) attemptSync();
});

// --- AI Planning Agents ---

document.getElementById("aiPlanForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const goal = document.getElementById("aiGoalInput").value.trim();
    const provider = document.getElementById("aiProviderSelect").value;
    const msg = document.getElementById("aiMessageBox");
    msg.className = "message-box";

    try {
        const res = await requestAiPlan(goal, provider);
        lastGeneratedPlan = { goal, ...res.plan };
        document.getElementById("aiPlanSummary").textContent = `${res.plan.summary} (Provider: ${res.plan.provider})`;
        document.getElementById("aiPlanPreview").innerHTML = res.plan.columns.map((col) => `
            <div class="board-col">
                <div class="board-col-header"><h3>${escapeHtml(col.title)}</h3></div>
                ${col.tasks.map((t) => `<div class="task-card"><span>${escapeHtml(t.title)}</span><span class="badge badge-${escapeHtml(t.priority || "medium")}">${escapeHtml(t.priority || "medium")}</span></div>`).join("")}
            </div>
        `).join("");
        document.getElementById("aiResultPanel").style.display = "block";
        if (res.warning) {
            msg.textContent = res.warning;
            msg.className = "message-box show success";
        }
    } catch (error) {
        msg.textContent = `Offline or server unavailable: ${error.message}.`;
        msg.className = "message-box show error";
    }
});

document.getElementById("saveAiPlanBtn").addEventListener("click", async () => {
    if (!lastGeneratedPlan) return;
    const project = {
        id: uid("proj"),
        title: lastGeneratedPlan.goal,
        workspace: "Personal",
        description: lastGeneratedPlan.summary,
        collaborators: [],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        columns: lastGeneratedPlan.columns.map((col) => ({
            id: uid("col"),
            title: col.title,
            tasks: (col.tasks || []).map((t) => ({
                id: uid("task"),
                title: t.title,
                done: false,
                priority: t.priority || "medium"
            }))
        }))
    };
    projects.unshift(project);
    await persistProjectChange(project);
    switchView("home");
    openBoard(project.id);
});

// --- Account, Timezone, Geolocation & Password Events ---

document.getElementById("timezoneFilter").addEventListener("input", (e) => {
    const tzSelect = document.getElementById("profTimezone");
    populateTimeZoneSelect(tzSelect, tzSelect.value || activeTimeZone, e.target.value);
    updateClockAndSummary();
});

document.getElementById("profTimezone").addEventListener("change", (e) => {
    activeTimeZone = e.target.value || detectBrowserTimeZone();
    updateClockAndSummary();
});

document.getElementById("detectTimezoneBtn").addEventListener("click", () => {
    const detected = detectBrowserTimeZone();
    activeTimeZone = detected;
    document.getElementById("timezoneFilter").value = "";
    populateTimeZoneSelect(document.getElementById("profTimezone"), detected);
    updateClockAndSummary();
});

document.getElementById("detectLocationBtn").addEventListener("click", async () => {
    const btn = document.getElementById("detectLocationBtn");
    const status = document.getElementById("locationStatus");
    btn.disabled = true;
    status.textContent = "Detecting your current location...";

    try {
        const coords = await detectCurrentCoordinates();
        document.getElementById("profLatitude").value = coords.latitude;
        document.getElementById("profLongitude").value = coords.longitude;
        updateMapPreview();

        try {
            const geocoded = await reverseGeocode(coords.latitude, coords.longitude);
            applyLocationFields(geocoded);
            status.textContent = "Location detected and address filled in. Save profile changes to persist.";
        } catch (geoErr) {
            updateClockAndSummary();
            status.textContent = geoErr.message;
        }
    } catch (error) {
        status.textContent = error.message;
    } finally {
        btn.disabled = false;
    }
});

document.getElementById("searchLocationBtn").addEventListener("click", async () => {
    const query = document.getElementById("locationSearchInput").value.trim();
    const status = document.getElementById("locationStatus");
    const btn = document.getElementById("searchLocationBtn");
    if (!query) {
        status.textContent = "Enter a city, campus, or address to search.";
        return;
    }

    btn.disabled = true;
    status.textContent = "Searching location...";
    try {
        const found = await forwardGeocode(query);
        applyLocationFields(found);
        status.textContent = `Found: ${found.address || formatLocationSummary(found)}. Save profile changes to persist.`;
    } catch (error) {
        status.textContent = error.message;
    } finally {
        btn.disabled = false;
    }
});

document.getElementById("clearLocationBtn").addEventListener("click", () => {
    document.getElementById("locationSearchInput").value = "";
    applyLocationFields({});
    document.getElementById("locationStatus").textContent = "Location cleared. Save profile changes to persist.";
});

["profFirstName", "profLastName", "profEmail", "profCity", "profState", "profCountry", "profAddress"].forEach((id) => {
    document.getElementById(id).addEventListener("input", updateClockAndSummary);
});

["profLatitude", "profLongitude"].forEach((id) => {
    document.getElementById(id).addEventListener("input", () => {
        updateMapPreview();
        updateClockAndSummary();
    });
});

document.getElementById("profShowPassword").addEventListener("change", (e) => {
    const type = e.target.checked ? "text" : "password";
    ["profCurrentPassword", "profNewPassword", "profConfirmNewPassword"].forEach((id) => {
        document.getElementById(id).type = type;
    });
});

document.getElementById("profileForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const msg = document.getElementById("profileMessageBox");
    msg.className = "message-box";

    const currentPassword = document.getElementById("profCurrentPassword").value;
    const newPassword = document.getElementById("profNewPassword").value;
    const confirmNewPassword = document.getElementById("profConfirmNewPassword").value;

    if (currentUser && (currentPassword || newPassword || confirmNewPassword)) {
        if (!currentPassword) {
            msg.textContent = "Enter your current password to set a new password.";
            msg.className = "message-box show error";
            return;
        }
        if (newPassword.length < 8) {
            msg.textContent = "New password must be at least 8 characters.";
            msg.className = "message-box show error";
            return;
        }
        if (newPassword !== confirmNewPassword) {
            msg.textContent = "New passwords do not match.";
            msg.className = "message-box show error";
            return;
        }
    }

    const payload = {
        firstName: document.getElementById("profFirstName").value.trim(),
        lastName: document.getElementById("profLastName").value.trim(),
        email: document.getElementById("profEmail").value.trim(),
        gender: document.getElementById("profGender").value,
        major: document.getElementById("profMajor").value.trim(),
        bio: document.getElementById("profBio").value.trim(),
        timezone: document.getElementById("profTimezone").value || detectBrowserTimeZone(),
        location: getFormLocation()
    };

    activeTimeZone = payload.timezone;

    if (!currentUser) {
        localProfile = payload;
        await setMeta("localProfile", localProfile);
        renderAccount();
        msg.textContent = "Profile saved locally to IndexedDB!";
        msg.className = "message-box show success";
        return;
    }

    if (newPassword) {
        payload.currentPassword = currentPassword;
        payload.newPassword = newPassword;
    }

    try {
        const res = await fetch(`/api/profile/${encodeURIComponent(currentUser.email)}`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload)
        });
        const data = await res.json();
        if (!res.ok || !data.success) throw new Error(data.message || "Failed to update profile.");

        currentUser = data.profile;
        await setMeta("currentUser", currentUser);
        document.getElementById("profCurrentPassword").value = "";
        document.getElementById("profNewPassword").value = "";
        document.getElementById("profConfirmNewPassword").value = "";
        renderAccount();
        msg.textContent = "Profile saved to MongoDB & cached locally!";
        msg.className = "message-box show success";
    } catch (error) {
        currentUser = { ...currentUser, ...payload };
        await setMeta("currentUser", currentUser);
        renderAccount();
        msg.textContent = `Saved locally (server unavailable: ${error.message}).`;
        msg.className = "message-box show error";
    }
});

// --- Week 9 System Notifications ---

function updateNotificationStatusUI() {
    const label = document.getElementById("notificationStatusText");
    if (!label) return;
    if (!("Notification" in window) || !("serviceWorker" in navigator)) {
        label.textContent = "Permission: unsupported in this browser";
        return;
    }
    label.textContent = `Permission: ${Notification.permission}`;
}

async function checkNotificationPermission() {
    if (!("Notification" in window) || !("serviceWorker" in navigator)) {
        return "unsupported";
    }
    if (Notification.permission === "default") {
        try {
            const permission = await Notification.requestPermission();
            updateNotificationStatusUI();
            return permission;
        } catch {
            return "denied";
        }
    }
    updateNotificationStatusUI();
    return Notification.permission;
}

async function showTaskNotification(taskTitle) {
    if (!("Notification" in window) || Notification.permission !== "granted") {
        return;
    }
    try {
        const registration = await navigator.serviceWorker.ready;
        await registration.showNotification("MarkCog Collab", {
            body: `New task added: ${taskTitle}`,
            icon: "/icons/icon.svg",
            tag: "task-added",
            data: { url: "/" }
        });
    } catch (error) {
        console.warn("Notification error:", error);
    }
}

document.getElementById("enableNotificationsBtn")?.addEventListener("click", async () => {
    await checkNotificationPermission();
});

// --- Week 7 Camera API (getUserMedia + Canvas + IndexedDB + MongoDB) ---

const cameraVideo = document.getElementById("camera");
const profilePreview = document.getElementById("profilePreview");
const photoStatus = document.getElementById("photoStatus");

async function loadSavedProfilePhoto() {
    try {
        const saved = await getProfilePhoto();
        if (saved && saved.photo && profilePreview) {
            profilePreview.src = saved.photo;
            photoStatus.textContent = saved.synced
                ? "Saved profile photo loaded (synced)."
                : "Saved profile photo loaded (local IndexedDB).";
        }
    } catch (error) {
        console.warn("Failed to load saved photo:", error);
    }
}

document.getElementById("startCameraBtn")?.addEventListener("click", async () => {
    try {
        if (!navigator.mediaDevices?.getUserMedia) {
            throw new Error("Camera API is not supported in this browser.");
        }
        cameraStream = await navigator.mediaDevices.getUserMedia({ video: true });
        cameraVideo.srcObject = cameraStream;
        cameraVideo.classList.remove("hidden");
        photoStatus.textContent = "Camera started successfully.";
    } catch (error) {
        console.error(error);
        photoStatus.textContent = error.message || "Unable to access camera.";
    }
});

document.getElementById("takePhotoBtn")?.addEventListener("click", async () => {
    if (!cameraStream || cameraVideo.videoWidth === 0) {
        photoStatus.textContent = "Start the camera first.";
        return;
    }
    const canvas = document.createElement("canvas");
    canvas.width = cameraVideo.videoWidth;
    canvas.height = cameraVideo.videoHeight;
    canvas.getContext("2d").drawImage(cameraVideo, 0, 0, canvas.width, canvas.height);

    const capturedPhoto = canvas.toDataURL("image/jpeg", 0.7);
    profilePreview.src = capturedPhoto;

    try {
        await saveProfilePhoto(capturedPhoto);
        photoStatus.textContent = "Photo captured and saved in IndexedDB.";
    } catch (error) {
        console.error(error);
        photoStatus.textContent = "Unable to save photo locally.";
    }
});

document.getElementById("stopCameraBtn")?.addEventListener("click", () => {
    if (cameraStream) {
        cameraStream.getTracks().forEach((track) => track.stop());
        cameraVideo.srcObject = null;
        cameraVideo.classList.add("hidden");
        cameraStream = null;
        photoStatus.textContent = "Camera stopped.";
    }
});

document.getElementById("syncPhotoBtn")?.addEventListener("click", async () => {
    try {
        const saved = await getProfilePhoto();
        if (!saved) {
            photoStatus.textContent = "No local profile photo found.";
            return;
        }
        if (!currentUser) {
            photoStatus.textContent = "Sign in to sync your photo with MongoDB (photo stays saved locally).";
            return;
        }
        if (saved.synced) {
            photoStatus.textContent = "Photo already synchronized with MongoDB.";
            return;
        }
        const res = await fetch(`/api/profile-photo/${encodeURIComponent(currentUser.email)}`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ photo: saved.photo })
        });
        if (!res.ok) {
            const errData = await res.json().catch(() => ({}));
            throw new Error(errData.message || "Photo sync failed.");
        }
        await markProfilePhotoSynced();
        photoStatus.textContent = "Photo synchronized with MongoDB.";
    } catch (error) {
        console.error(error);
        photoStatus.textContent = error.message || "Could not sync photo.";
    }
});

// --- Account Actions ---

document.getElementById("signOutBtn").addEventListener("click", async () => {
    await setMeta("currentUser", null);
    currentUser = null;
    renderAccount();
});

function applyAccentTheme(accent) {
    const valid = ["green", "blue", "purple", "orange", "red"].includes(accent) ? accent : "green";
    document.body.dataset.accent = valid;
    document.querySelectorAll(".accent-swatch").forEach((btn) => {
        btn.classList.toggle("active", btn.dataset.accent === valid);
    });
}

document.querySelectorAll(".accent-swatch").forEach((btn) => {
    btn.addEventListener("click", async () => {
        applyAccentTheme(btn.dataset.accent);
        await setMeta("accent", btn.dataset.accent);
    });
});

document.getElementById("toggleThemeBtn").addEventListener("click", async () => {
    const isDark = document.body.classList.toggle("theme-dark");
    await setMeta("theme", isDark ? "dark" : "light");
});

document.getElementById("resetDemoBtn").addEventListener("click", async () => {
    const demos = buildDemoProjects();
    for (const demo of demos) {
        if (!projects.some((p) => p.id === demo.id)) {
            projects.push(demo);
            await saveProject(demo);
        }
    }
    renderAll();
});

window.addEventListener("online", attemptSync);
window.addEventListener("offline", refreshStatusBar);

// --- Initialization ---

async function init() {
    const theme = await getMeta("theme", "light");
    if (theme === "dark") document.body.classList.add("theme-dark");

    const accent = await getMeta("accent", "green");
    applyAccentTheme(accent);

    currentUser = await getMeta("currentUser", null);
    localProfile = await getMeta("localProfile", null);
    activeTimeZone = (currentUser?.timezone || localProfile?.timezone || detectBrowserTimeZone());

    projects = await getAllProjects();

    const seededDemoV2 = await getMeta("seededDemoV2", false);
    if (projects.length === 0 || !seededDemoV2) {
        for (const demo of buildDemoProjects()) {
            if (!projects.some((p) => p.id === demo.id)) {
                projects.push(demo);
                await saveProject(demo);
            }
        }
        await setMeta("seededDemoV2", true);
    }

    renderAll();
    updateClockAndSummary();
    setInterval(updateClockAndSummary, 1000);
    updateNotificationStatusUI();
    await loadSavedProfilePhoto();
    await refreshStatusBar();
    if (currentUser && navigator.onLine) {
        await attemptSync();
    }
}

init();
