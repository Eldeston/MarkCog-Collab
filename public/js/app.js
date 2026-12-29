import {
    getAllProjects,
    saveProject,
    deleteProjectLocal,
    enqueueSyncOp,
    getSyncQueue,
    getMeta,
    setMeta
} from "./indexed-db.js";
import { syncWithServer, requestAiPlan } from "./api.js";

let projects = [];
let activeProjectId = null;
let currentUser = null;
let lastGeneratedPlan = null;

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
    return new Date(iso).toLocaleDateString(undefined, {
        year: "numeric",
        month: "long",
        day: "numeric"
    });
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
            col.tasks.push({ id: uid("task"), title, done: false, priority: "medium" });
            await persistProjectChange(project);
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

    if (currentUser) {
        greeting.textContent = `Welcome back, ${currentUser.firstName || currentUser.email}.`;
        summary.textContent = `Signed in as ${currentUser.firstName} ${currentUser.lastName} (${currentUser.email}). Boards sync automatically with MongoDB when online.`;
        authBtn.style.display = "none";
        signOutBtn.style.display = "inline-flex";
    } else {
        greeting.textContent = "Welcome back, Guest.";
        summary.textContent = "Using local-only IndexedDB mode. Sign in to enable cloud synchronization with MongoDB across devices.";
        authBtn.style.display = "inline-flex";
        signOutBtn.style.display = "none";
    }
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

// --- Account Actions ---

document.getElementById("signOutBtn").addEventListener("click", async () => {
    await setMeta("currentUser", null);
    currentUser = null;
    renderAccount();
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

    currentUser = await getMeta("currentUser", null);
    projects = await getAllProjects();

    if (projects.length === 0) {
        projects = buildDemoProjects();
        for (const demo of projects) {
            await saveProject(demo);
        }
    }

    renderAll();
    await refreshStatusBar();
    if (currentUser && navigator.onLine) {
        await attemptSync();
    }
}

init();
