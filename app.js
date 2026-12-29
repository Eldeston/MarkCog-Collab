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

function normalizeLocation(rawLocation) {
    if (rawLocation === undefined || rawLocation === null) {
        return {
            valid: true,
            location: {
                city: "",
                state: "",
                country: "",
                address: "",
                latitude: null,
                longitude: null,
                updatedAt: null
            }
        };
    }

    if (typeof rawLocation !== "object" || Array.isArray(rawLocation)) {
        return { valid: false, message: "Location must be an object." };
    }

    const city = typeof rawLocation.city === "string" ? rawLocation.city.trim() : "";
    const state = typeof rawLocation.state === "string" ? rawLocation.state.trim() : "";
    const country = typeof rawLocation.country === "string" ? rawLocation.country.trim() : "";
    const address = typeof rawLocation.address === "string" ? rawLocation.address.trim() : "";

    let latitude = null;
    if (rawLocation.latitude !== undefined && rawLocation.latitude !== null && rawLocation.latitude !== "") {
        const parsedLat = Number(rawLocation.latitude);
        if (!Number.isFinite(parsedLat) || parsedLat < -90 || parsedLat > 90) {
            return { valid: false, message: "Latitude must be a number between -90 and 90." };
        }
        latitude = Number(parsedLat.toFixed(6));
    }

    let longitude = null;
    if (rawLocation.longitude !== undefined && rawLocation.longitude !== null && rawLocation.longitude !== "") {
        const parsedLon = Number(rawLocation.longitude);
        if (!Number.isFinite(parsedLon) || parsedLon < -180 || parsedLon > 180) {
            return { valid: false, message: "Longitude must be a number between -180 and 180." };
        }
        longitude = Number(parsedLon.toFixed(6));
    }

    if ((latitude === null) !== (longitude === null)) {
        return {
            valid: false,
            message: "Both latitude and longitude are required when providing coordinates."
        };
    }

    const hasAnyValue = Boolean(city || state || country || address || latitude !== null);

    return {
        valid: true,
        location: {
            city,
            state,
            country,
            address,
            latitude,
            longitude,
            updatedAt: hasAnyValue ? new Date().toISOString() : null
        }
    };
}

function formatUserProfile(user) {
    return {
        firstName: user.firstName || "",
        lastName: user.lastName || "",
        email: user.email,
        gender: user.gender || "Prefer not to say",
        major: user.major || "",
        timezone: user.timezone || "UTC",
        bio: user.bio || "",
        location: user.location || {
            city: "",
            state: "",
            country: "",
            address: "",
            latitude: null,
            longitude: null,
            updatedAt: null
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

app.use(express.json({ limit: "5mb" }));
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
        const locationCheck = normalizeLocation(req.body.location);
        if (!locationCheck.valid) {
            return res.status(400).json({ success: false, message: locationCheck.message });
        }

        const userDoc = {
            firstName,
            lastName,
            email,
            gender: typeof req.body.gender === "string" && req.body.gender.trim() ? req.body.gender.trim() : "Prefer not to say",
            major: typeof req.body.major === "string" ? req.body.major.trim() : "",
            passwordHash: hashPassword(password),
            timezone,
            bio: typeof req.body.bio === "string" ? req.body.bio.trim() : "",
            location: locationCheck.location,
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
        const currentEmail = normalizeEmail(decodeURIComponent(req.params.email));
        const user = await db.collection("users").findOne({ email: currentEmail });
        if (!user) {
            return res.status(404).json({ success: false, message: "User profile not found." });
        }

        const nextEmail = normalizeEmail(req.body.email) || currentEmail;
        if (nextEmail !== currentEmail) {
            const owner = await db.collection("users").findOne({ email: nextEmail });
            if (owner) {
                return res.status(409).json({ success: false, message: "Another account already uses that email." });
            }
        }

        const chosenTimezone = typeof req.body.timezone === "string" && req.body.timezone.trim()
            ? req.body.timezone.trim()
            : (user.timezone || "UTC");

        if (!isValidTimeZone(chosenTimezone)) {
            return res.status(400).json({ success: false, message: "Please select a valid IANA timezone." });
        }

        const locationCheck = req.body.location !== undefined
            ? normalizeLocation(req.body.location)
            : normalizeLocation(user.location);
        if (!locationCheck.valid) {
            return res.status(400).json({ success: false, message: locationCheck.message });
        }

        const update = {
            firstName: typeof req.body.firstName === "string" ? req.body.firstName.trim() : user.firstName,
            lastName: typeof req.body.lastName === "string" ? req.body.lastName.trim() : user.lastName,
            email: nextEmail,
            gender: typeof req.body.gender === "string" && req.body.gender.trim() ? req.body.gender.trim() : (user.gender || "Prefer not to say"),
            major: typeof req.body.major === "string" ? req.body.major.trim() : (user.major || ""),
            bio: typeof req.body.bio === "string" ? req.body.bio.trim() : (user.bio || ""),
            timezone: chosenTimezone,
            location: locationCheck.location,
            updatedAt: new Date()
        };

        if (typeof req.body.newPassword === "string" && req.body.newPassword.length > 0) {
            if (!req.body.currentPassword || !verifyPassword(req.body.currentPassword, user.passwordHash)) {
                return res.status(401).json({ success: false, message: "Current password is incorrect." });
            }
            if (req.body.newPassword.length < 8) {
                return res.status(400).json({ success: false, message: "New password must be at least 8 characters." });
            }
            update.passwordHash = hashPassword(req.body.newPassword);
        }

        await db.collection("users").updateOne({ _id: user._id }, { $set: update });

        if (nextEmail !== currentEmail) {
            await db.collection("projects").updateMany(
                { ownerEmail: currentEmail },
                { $set: { ownerEmail: nextEmail } }
            );
        }

        const updated = await db.collection("users").findOne({ _id: user._id }, { projection: { passwordHash: 0 } });
        res.json({ success: true, message: "Profile updated successfully.", profile: formatUserProfile(updated) });
    } catch (error) {
        console.error("Update profile error:", error);
        res.status(500).json({ success: false, message: "Failed to update profile." });
    }
});

app.put("/api/profile/:email/location", requireDb, async (req, res) => {
    try {
        const email = normalizeEmail(decodeURIComponent(req.params.email));
        const user = await db.collection("users").findOne({ email });
        if (!user) {
            return res.status(404).json({ success: false, message: "User profile not found." });
        }

        const locationCheck = normalizeLocation(req.body.location || req.body);
        if (!locationCheck.valid) {
            return res.status(400).json({ success: false, message: locationCheck.message });
        }

        const update = {
            location: locationCheck.location,
            updatedAt: new Date()
        };

        if (typeof req.body.timezone === "string" && req.body.timezone.trim()) {
            if (!isValidTimeZone(req.body.timezone.trim())) {
                return res.status(400).json({ success: false, message: "Invalid IANA timezone." });
            }
            update.timezone = req.body.timezone.trim();
        }

        await db.collection("users").updateOne({ _id: user._id }, { $set: update });
        const updated = await db.collection("users").findOne({ _id: user._id }, { projection: { passwordHash: 0 } });
        res.json({ success: true, message: "Location updated successfully.", profile: formatUserProfile(updated) });
    } catch (error) {
        console.error("Update location error:", error);
        res.status(500).json({ success: false, message: "Failed to update location." });
    }
});

// --- Profile Photo API (Week 7 Camera API — stored in MongoDB) ---

app.get("/api/profile-photo/:email", requireDb, async (req, res) => {
    try {
        const email = normalizeEmail(decodeURIComponent(req.params.email));
        const user = await db.collection("users").findOne(
            { email },
            { projection: { photo: 1, photoUpdatedAt: 1 } }
        );
        if (!user) {
            return res.status(404).json({ success: false, message: "User profile not found." });
        }
        res.json({ success: true, photo: user.photo || null, updatedAt: user.photoUpdatedAt || null });
    } catch (error) {
        console.error("Get profile photo error:", error);
        res.status(500).json({ success: false, message: "Failed to load profile photo." });
    }
});

app.put("/api/profile-photo/:email", requireDb, async (req, res) => {
    try {
        const email = normalizeEmail(decodeURIComponent(req.params.email));
        const { photo } = req.body;

        if (typeof photo !== "string" || !photo.startsWith("data:image/jpeg;base64,")) {
            return res.status(400).json({ success: false, message: "Valid JPEG photo data URL is required." });
        }

        const result = await db.collection("users").updateOne(
            { email },
            { $set: { photo, photoUpdatedAt: new Date(), updatedAt: new Date() } }
        );

        if (result.matchedCount === 0) {
            return res.status(404).json({ success: false, message: "User profile not found." });
        }

        res.json({ success: true, message: "Profile photo saved to MongoDB." });
    } catch (error) {
        console.error("Save profile photo error:", error);
        res.status(500).json({ success: false, message: "Failed to save profile photo." });
    }
});

// --- Geocoding Proxy (OpenStreetMap Nominatim — carried forward from Activity 5) ---

app.get("/api/geocode/reverse", async (req, res) => {
    const lat = Number(req.query.lat);
    const lon = Number(req.query.lon);

    if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
        return res.status(400).json({ success: false, message: "Valid lat and lon query parameters are required." });
    }

    try {
        const url = new URL("https://nominatim.openstreetmap.org/reverse");
        url.searchParams.set("format", "jsonv2");
        url.searchParams.set("lat", String(lat));
        url.searchParams.set("lon", String(lon));
        url.searchParams.set("addressdetails", "1");

        const response = await fetch(url, {
            headers: { "User-Agent": "MarkCogCollab/1.0", Accept: "application/json" },
            signal: AbortSignal.timeout(7000)
        });

        if (!response.ok) throw new Error(`Nominatim responded with status ${response.status}`);

        const data = await response.json();
        const addr = data.address || {};

        res.json({
            success: true,
            location: {
                city: addr.city || addr.town || addr.village || addr.suburb || addr.county || "",
                state: addr.state || addr.region || "",
                country: addr.country || "",
                address: data.display_name || "",
                latitude: Number(lat.toFixed(6)),
                longitude: Number(lon.toFixed(6))
            }
        });
    } catch (error) {
        console.error("Reverse geocode error:", error.message);
        res.status(502).json({
            success: false,
            message: "Could not look up address automatically. Coordinates are kept; please enter city/country manually."
        });
    }
});

app.get("/api/geocode/search", async (req, res) => {
    const q = typeof req.query.q === "string" ? req.query.q.trim() : "";
    if (!q) {
        return res.status(400).json({ success: false, message: "Search query 'q' is required." });
    }

    try {
        const url = new URL("https://nominatim.openstreetmap.org/search");
        url.searchParams.set("format", "jsonv2");
        url.searchParams.set("q", q);
        url.searchParams.set("addressdetails", "1");
        url.searchParams.set("limit", "1");

        const response = await fetch(url, {
            headers: { "User-Agent": "MarkCogCollab/1.0", Accept: "application/json" },
            signal: AbortSignal.timeout(7000)
        });

        if (!response.ok) throw new Error(`Nominatim responded with status ${response.status}`);

        const results = await response.json();
        if (!Array.isArray(results) || results.length === 0) {
            return res.status(404).json({ success: false, message: "No matching location found." });
        }

        const match = results[0];
        const addr = match.address || {};

        res.json({
            success: true,
            location: {
                city: addr.city || addr.town || addr.village || addr.suburb || addr.county || "",
                state: addr.state || addr.region || "",
                country: addr.country || "",
                address: match.display_name || q,
                latitude: Number(Number(match.lat).toFixed(6)),
                longitude: Number(Number(match.lon).toFixed(6))
            }
        });
    } catch (error) {
        console.error("Geocode search error:", error.message);
        res.status(502).json({ success: false, message: "Location search service is unavailable right now." });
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
