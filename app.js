require("dotenv").config();

const crypto = require("crypto");
const path = require("path");
const express = require("express");
const { MongoClient } = require("mongodb");

const app = express();
const port = Number(process.env.PORT) || 3000;
const mongoUri = process.env.MONGODB_URI || "mongodb://127.0.0.1:27017";
const dbName = process.env.DB_NAME || "markcog_collab";
const geminiApiKey = process.env.GEMINI_API_KEY || "";

const client = new MongoClient(mongoUri);
let db = null;
let mongoConnected = false;

// --- Security & Validation Helpers (carried forward & hardened from Activity 5) ---

function hashPassword(password, salt = crypto.randomBytes(16).toString("hex")) {
    const derived = crypto.scryptSync(password, salt, 64).toString("hex");
    return `${salt}:${derived}`;
}

function verifyPassword(password, storedHash) {
    if (typeof storedHash !== "string" || !storedHash.includes(":")) {
        return false;
    }
    const [salt, originalHex] = storedHash.split(":");
    const derivedHex = crypto.scryptSync(password, salt, 64).toString("hex");
    const a = Buffer.from(originalHex, "hex");
    const b = Buffer.from(derivedHex, "hex");
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
}

function isValidTimeZone(timeZone) {
    if (typeof timeZone !== "string" || !timeZone.trim()) return false;
    try {
        Intl.DateTimeFormat(undefined, { timeZone: timeZone.trim() });
        return true;
    } catch {
        return false;
    }
}

function normalizeEmail(raw) {
    return typeof raw === "string" ? raw.trim().toLowerCase() : "";
}

function formatUserProfile(user) {
    return {
        firstName: user.firstName || "",
        lastName: user.lastName || "",
        email: user.email,
        timezone: user.timezone || "UTC",
        bio: user.bio || "",
        location: user.location || {
            city: "",
            country: "",
            latitude: null,
            longitude: null
        },
        createdAt: user.createdAt || null,
        updatedAt: user.updatedAt || null
    };
}

function requireDb(req, res, next) {
    if (!mongoConnected || !db) {
        return res.status(503).json({
            success: false,
            offlineFallback: true,
            message: "MongoDB is currently unavailable. Changes remain queued locally in IndexedDB."
        });
    }
    next();
}

function sanitizeProject(raw, ownerEmail) {
    const now = new Date().toISOString();
    const id = typeof raw.id === "string" && raw.id.trim()
        ? raw.id.trim()
        : `proj_${crypto.randomUUID()}`;

    const columns = Array.isArray(raw.columns)
        ? raw.columns.map((col, colIdx) => ({
            id: typeof col.id === "string" && col.id.trim() ? col.id.trim() : `col_${colIdx + 1}`,
            title: typeof col.title === "string" && col.title.trim() ? col.title.trim() : `Column ${colIdx + 1}`,
            tasks: Array.isArray(col.tasks)
                ? col.tasks.map((task) => ({
                    id: typeof task.id === "string" && task.id.trim() ? task.id.trim() : `task_${crypto.randomUUID()}`,
                    title: typeof task.title === "string" ? task.title.trim() : "Untitled task",
                    done: Boolean(task.done),
                    priority: ["low", "medium", "high"].includes(task.priority) ? task.priority : "medium",
                    dueAt: task.dueAt || null,
                    createdAt: task.createdAt || now,
                    updatedAt: task.updatedAt || now
                }))
                : []
        }))
        : [
            { id: "col_todo", title: "To Do", tasks: [] },
            { id: "col_progress", title: "In Progress", tasks: [] },
            { id: "col_done", title: "Done", tasks: [] }
        ];

    return {
        id,
        ownerEmail,
        workspace: typeof raw.workspace === "string" && raw.workspace.trim() ? raw.workspace.trim() : "Personal",
        title: typeof raw.title === "string" && raw.title.trim() ? raw.title.trim() : "Untitled Project",
        description: typeof raw.description === "string" ? raw.description.trim() : "",
        collaborators: Array.isArray(raw.collaborators)
            ? raw.collaborators.filter((c) => typeof c === "string" && c.trim()).map((c) => c.trim().toLowerCase())
            : [],
        columns,
        archived: Boolean(raw.archived),
        createdAt: raw.createdAt || now,
        updatedAt: raw.updatedAt || now
    };
}

// --- Rule-Based Fallback Planner (used offline or without GEMINI_API_KEY) ---

function buildRuleBasedPlan(goal) {
    const cleanGoal = (goal || "New Project").trim();
    return {
        provider: "rule-based",
        summary: `Starter project plan generated locally for "${cleanGoal}". Configure GEMINI_API_KEY in .env to enable Google Gemini planning.`,
        columns: [
            {
                id: "col_ideation",
                title: "Ideation",
                tasks: [
                    { title: `Define scope & problem statement for ${cleanGoal}`, priority: "high", done: false },
                    { title: "Identify target users and core requirements", priority: "medium", done: false },
                    { title: "Gather references & design inspiration", priority: "low", done: false }
                ]
            },
            {
                id: "col_prototype",
                title: "Prototype",
                tasks: [
                    { title: "Create wireframes and layout system", priority: "high", done: false },
                    { title: "Build core UI and local IndexedDB storage", priority: "high", done: false },
                    { title: "Implement offline Service Worker caching", priority: "medium", done: false }
                ]
            },
            {
                id: "col_deploy",
                title: "Deployment",
                tasks: [
                    { title: "Test online/offline synchronization flow", priority: "high", done: false },
                    { title: "Run final QA & airplane-mode verification", priority: "high", done: false },
                    { title: "Document setup and record demo video", priority: "medium", done: false }
                ]
            }
        ]
    };
}

// --- Middleware & Page Routes ---

app.use(express.json({ limit: "2mb" }));
app.use(express.static(path.join(__dirname, "public")));

app.get("/", (req, res) => {
    res.sendFile(path.join(__dirname, "public", "index.html"));
});

app.get("/auth", (req, res) => {
    res.sendFile(path.join(__dirname, "public", "auth.html"));
});

// --- Health Check ---

app.get("/api/health", (req, res) => {
    res.json({
        success: true,
        status: "ok",
        database: mongoConnected ? "connected" : "disconnected",
        aiConfigured: Boolean(geminiApiKey),
        timestamp: new Date().toISOString()
    });
});

// --- Auth & Profile API ---

app.post("/api/auth/signup", requireDb, async (req, res) => {
    try {
        const firstName = typeof req.body.firstName === "string" ? req.body.firstName.trim() : "";
        const lastName = typeof req.body.lastName === "string" ? req.body.lastName.trim() : "";
        const email = normalizeEmail(req.body.email);
        const password = typeof req.body.password === "string" ? req.body.password : "";
        const timezone = typeof req.body.timezone === "string" && isValidTimeZone(req.body.timezone)
            ? req.body.timezone.trim()
            : "UTC";

        if (!firstName || !lastName || !email || password.length < 8) {
            return res.status(400).json({
                success: false,
                message: "First name, last name, email, and a password of at least 8 characters are required."
            });
        }

        const existing = await db.collection("users").findOne({ email });
        if (existing) {
            return res.status(409).json({
                success: false,
                message: "An account with this email already exists."
            });
        }

        const now = new Date();
        const userDoc = {
            firstName,
            lastName,
            email,
            passwordHash: hashPassword(password),
            timezone,
            bio: "",
            location: { city: "", country: "", latitude: null, longitude: null },
            createdAt: now,
            updatedAt: now
        };

        await db.collection("users").insertOne(userDoc);
        res.status(201).json({
            success: true,
            message: "Account created successfully.",
            profile: formatUserProfile(userDoc)
        });
    } catch (error) {
        console.error("Signup error:", error);
        res.status(500).json({ success: false, message: "Server error while creating account." });
    }
});

app.post("/api/auth/login", requireDb, async (req, res) => {
    try {
        const email = normalizeEmail(req.body.email);
        const password = typeof req.body.password === "string" ? req.body.password : "";

        const user = await db.collection("users").findOne({ email });
        if (!user || !verifyPassword(password, user.passwordHash)) {
            return res.status(401).json({
                success: false,
                message: "Invalid email or password."
            });
        }

        res.json({
            success: true,
            profile: formatUserProfile(user)
        });
    } catch (error) {
        console.error("Login error:", error);
        res.status(500).json({ success: false, message: "Server error during login." });
    }
});

app.get("/api/profile/:email", requireDb, async (req, res) => {
    try {
        const email = normalizeEmail(decodeURIComponent(req.params.email));
        const user = await db.collection("users").findOne({ email }, { projection: { passwordHash: 0 } });
        if (!user) {
            return res.status(404).json({ success: false, message: "User profile not found." });
        }
        res.json({ success: true, profile: formatUserProfile(user) });
    } catch (error) {
        console.error("Get profile error:", error);
        res.status(500).json({ success: false, message: "Failed to load profile." });
    }
});

app.put("/api/profile/:email", requireDb, async (req, res) => {
    try {
        const email = normalizeEmail(decodeURIComponent(req.params.email));
        const user = await db.collection("users").findOne({ email });
        if (!user) {
            return res.status(404).json({ success: false, message: "User profile not found." });
        }

        const update = {
            firstName: typeof req.body.firstName === "string" ? req.body.firstName.trim() : user.firstName,
            lastName: typeof req.body.lastName === "string" ? req.body.lastName.trim() : user.lastName,
            bio: typeof req.body.bio === "string" ? req.body.bio.trim() : (user.bio || ""),
            timezone: typeof req.body.timezone === "string" && isValidTimeZone(req.body.timezone)
                ? req.body.timezone.trim()
                : (user.timezone || "UTC"),
            updatedAt: new Date()
        };

        if (req.body.location && typeof req.body.location === "object") {
            update.location = {
                city: typeof req.body.location.city === "string" ? req.body.location.city.trim() : "",
                country: typeof req.body.location.country === "string" ? req.body.location.country.trim() : "",
                latitude: Number.isFinite(Number(req.body.location.latitude)) ? Number(req.body.location.latitude) : null,
                longitude: Number.isFinite(Number(req.body.location.longitude)) ? Number(req.body.location.longitude) : null
            };
        }

        await db.collection("users").updateOne({ _id: user._id }, { $set: update });
        const updated = await db.collection("users").findOne({ _id: user._id }, { projection: { passwordHash: 0 } });
        res.json({ success: true, profile: formatUserProfile(updated) });
    } catch (error) {
        console.error("Update profile error:", error);
        res.status(500).json({ success: false, message: "Failed to update profile." });
    }
});

// --- Projects & Kanban Boards REST API ---

app.get("/api/projects/:email", requireDb, async (req, res) => {
    try {
        const email = normalizeEmail(decodeURIComponent(req.params.email));
        const projects = await db.collection("projects")
            .find({
                $or: [
                    { ownerEmail: email },
                    { collaborators: email }
                ]
            })
            .sort({ updatedAt: -1 })
            .toArray();

        res.json({ success: true, projects });
    } catch (error) {
        console.error("Get projects error:", error);
        res.status(500).json({ success: false, message: "Failed to load projects." });
    }
});

app.post("/api/projects/:email", requireDb, async (req, res) => {
    try {
        const email = normalizeEmail(decodeURIComponent(req.params.email));
        const project = sanitizeProject(req.body, email);

        await db.collection("projects").updateOne(
            { id: project.id, ownerEmail: email },
            { $set: project },
            { upsert: true }
        );

        res.status(201).json({ success: true, project });
    } catch (error) {
        console.error("Save project error:", error);
        res.status(500).json({ success: false, message: "Failed to save project." });
    }
});

app.delete("/api/projects/:email/:id", requireDb, async (req, res) => {
    try {
        const email = normalizeEmail(decodeURIComponent(req.params.email));
        const projectId = req.params.id;
        await db.collection("projects").deleteOne({ id: projectId, ownerEmail: email });
        res.json({ success: true });
    } catch (error) {
        console.error("Delete project error:", error);
        res.status(500).json({ success: false, message: "Failed to delete project." });
    }
});

// --- Two-Way Batch Sync Endpoint (IndexedDB <-> MongoDB) ---

app.post("/api/sync/:email", requireDb, async (req, res) => {
    try {
        const email = normalizeEmail(decodeURIComponent(req.params.email));
        const operations = Array.isArray(req.body.operations) ? req.body.operations : [];
        let applied = 0;

        for (const op of operations) {
            if (op.type === "upsert_project" && op.payload) {
                const project = sanitizeProject(op.payload, email);
                await db.collection("projects").updateOne(
                    { id: project.id, ownerEmail: email },
                    { $set: project },
                    { upsert: true }
                );
                applied++;
            } else if (op.type === "delete_project" && op.projectId) {
                await db.collection("projects").deleteOne({ id: op.projectId, ownerEmail: email });
                applied++;
            }
        }

        const serverProjects = await db.collection("projects")
            .find({
                $or: [
                    { ownerEmail: email },
                    { collaborators: email }
                ]
            })
            .sort({ updatedAt: -1 })
            .toArray();

        res.json({
            success: true,
            applied,
            syncedAt: new Date().toISOString(),
            projects: serverProjects
        });
    } catch (error) {
        console.error("Sync error:", error);
        res.status(500).json({ success: false, message: "Synchronization failed." });
    }
});

// --- AI Planning Endpoint (Google Gemini API + local rule-based fallback) ---

app.post("/api/ai/plan", async (req, res) => {
    const goal = typeof req.body.goal === "string" ? req.body.goal.trim() : "";
    const provider = req.body.provider === "rule-based" ? "rule-based" : "gemini";

    if (!goal) {
        return res.status(400).json({ success: false, message: "Please provide a project goal or prompt." });
    }

    if (provider === "rule-based" || !geminiApiKey) {
        return res.json({
            success: true,
            plan: buildRuleBasedPlan(goal)
        });
    }

    try {
        const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(geminiApiKey)}`;
        const prompt = [
            "You are a project planning assistant for MarkCog Collab.",
            `Create a concise Kanban plan for the project goal: "${goal}".`,
            "Respond ONLY with valid JSON matching this schema:",
            '{"summary":"string","columns":[{"id":"string","title":"string","tasks":[{"title":"string","priority":"low|medium|high","done":false}]}]}',
            "Include 3 columns and 3 tasks per column."
        ].join("\n");

        const apiRes = await fetch(endpoint, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                contents: [{ parts: [{ text: prompt }] }],
                generationConfig: { responseMimeType: "application/json" }
            }),
            signal: AbortSignal.timeout(15000)
        });

        if (!apiRes.ok) {
            throw new Error(`Gemini API returned status ${apiRes.status}`);
        }

        const data = await apiRes.json();
        const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text || "{}";
        const parsed = JSON.parse(rawText);

        res.json({
            success: true,
            plan: {
                provider: "gemini",
                summary: parsed.summary || `AI plan generated for "${goal}".`,
                columns: Array.isArray(parsed.columns) ? parsed.columns : buildRuleBasedPlan(goal).columns
            }
        });
    } catch (error) {
        console.error("AI plan error (falling back to rule-based):", error.message);
        res.json({
            success: true,
            plan: buildRuleBasedPlan(goal),
            warning: "Cloud AI was unavailable; generated plan with the local rule-based engine."
        });
    }
});

// --- Server Startup ---

async function startServer() {
    try {
        await client.connect();
        db = client.db(dbName);
        mongoConnected = true;
        console.log(`Connected to MongoDB (${dbName}).`);
    } catch (error) {
        mongoConnected = false;
        console.warn("MongoDB connection unavailable — running in offline-capable mode:", error.message);
    }

    app.listen(port, () => {
        console.log(`MarkCog Collab running at http://localhost:${port}`);
    });
}

startServer();
