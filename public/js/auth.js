import { login, signup } from "./api.js";
import { setMeta } from "./indexed-db.js";

const tabLoginBtn = document.getElementById("tabLoginBtn");
const tabSignupBtn = document.getElementById("tabSignupBtn");
const loginForm = document.getElementById("loginForm");
const signupForm = document.getElementById("signupForm");
const messageBox = document.getElementById("authMessageBox");

function showMessage(text, type = "error") {
    messageBox.textContent = text;
    messageBox.className = `message-box show ${type}`;
}

function setMode(mode) {
    const isLogin = mode === "login";
    loginForm.style.display = isLogin ? "block" : "none";
    signupForm.style.display = isLogin ? "none" : "block";
    tabLoginBtn.className = isLogin ? "btn btn-primary" : "btn btn-ghost";
    tabSignupBtn.className = !isLogin ? "btn btn-primary" : "btn btn-ghost";
    messageBox.className = "message-box";
}

tabLoginBtn.addEventListener("click", () => setMode("login"));
tabSignupBtn.addEventListener("click", () => setMode("signup"));

document.getElementById("loginShowPassword").addEventListener("change", (e) => {
    document.getElementById("loginPassword").type = e.target.checked ? "text" : "password";
});

document.getElementById("signupShowPassword").addEventListener("change", (e) => {
    document.getElementById("signupPassword").type = e.target.checked ? "text" : "password";
});

loginForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    try {
        const result = await login({
            email: document.getElementById("loginEmail").value,
            password: document.getElementById("loginPassword").value
        });
        await setMeta("currentUser", result.profile);
        showMessage("Signed in! Redirecting...", "success");
        setTimeout(() => { window.location.href = "/"; }, 400);
    } catch (error) {
        showMessage(error.message || "Unable to sign in.");
    }
});

signupForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    try {
        const result = await signup({
            firstName: document.getElementById("signupFirstName").value,
            lastName: document.getElementById("signupLastName").value,
            email: document.getElementById("signupEmail").value,
            gender: document.getElementById("signupGender").value,
            major: document.getElementById("signupMajor").value.trim(),
            password: document.getElementById("signupPassword").value,
            timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"
        });
        await setMeta("currentUser", result.profile);
        showMessage("Account created! Redirecting...", "success");
        setTimeout(() => { window.location.href = "/"; }, 400);
    } catch (error) {
        showMessage(error.message || "Unable to create account.");
    }
});
