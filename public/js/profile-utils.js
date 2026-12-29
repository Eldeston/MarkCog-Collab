const FALLBACK_TIMEZONES = [
    "UTC",
    "America/New_York",
    "America/Chicago",
    "America/Denver",
    "America/Los_Angeles",
    "America/Toronto",
    "America/Sao_Paulo",
    "Europe/London",
    "Europe/Paris",
    "Europe/Berlin",
    "Asia/Dubai",
    "Asia/Kolkata",
    "Asia/Singapore",
    "Asia/Tokyo",
    "Asia/Seoul",
    "Australia/Perth",
    "Australia/Adelaide",
    "Australia/Brisbane",
    "Australia/Sydney",
    "Australia/Melbourne",
    "Pacific/Auckland"
];

export function detectBrowserTimeZone() {
    try {
        return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    } catch {
        return "UTC";
    }
}

export function getSupportedTimeZones() {
    let zones = FALLBACK_TIMEZONES;

    if (typeof Intl.supportedValuesOf === "function") {
        try {
            const supported = Intl.supportedValuesOf("timeZone");
            if (Array.isArray(supported) && supported.length > 0) {
                zones = supported;
            }
        } catch {
            zones = FALLBACK_TIMEZONES;
        }
    }

    const detected = detectBrowserTimeZone();
    return Array.from(new Set(["UTC", detected, ...zones]));
}

export function getTimeZoneOffsetLabel(timeZone, date = new Date()) {
    try {
        const parts = new Intl.DateTimeFormat("en-US", {
            timeZone,
            timeZoneName: "shortOffset"
        }).formatToParts(date);

        const tzPart = parts.find((part) => part.type === "timeZoneName");
        return tzPart ? tzPart.value : "";
    } catch {
        return "";
    }
}

export function populateTimeZoneSelect(selectElement, selectedTimeZone, filterText = "") {
    if (!selectElement) return;

    const targetTz = selectedTimeZone || detectBrowserTimeZone();
    const allZones = getSupportedTimeZones();
    const normalized = filterText.trim().toLowerCase();
    const zones = normalized
        ? allZones.filter((tz) => tz.toLowerCase().includes(normalized))
        : allZones;

    const now = new Date();
    selectElement.innerHTML = "";

    if (zones.length === 0) {
        const emptyOpt = document.createElement("option");
        emptyOpt.value = targetTz;
        emptyOpt.textContent = `No matches — keeping ${targetTz}`;
        emptyOpt.selected = true;
        selectElement.appendChild(emptyOpt);
        return;
    }

    zones.forEach((zone) => {
        const option = document.createElement("option");
        const offset = getTimeZoneOffsetLabel(zone, now);
        option.value = zone;
        option.textContent = offset ? `${zone} (${offset})` : zone;
        if (zone === targetTz) option.selected = true;
        selectElement.appendChild(option);
    });
}

export function formatDateTimeInTimeZone(dateInput, timeZone, options = {}) {
    const date = dateInput instanceof Date ? dateInput : new Date(dateInput);
    if (Number.isNaN(date.getTime())) return "";

    const tz = timeZone || detectBrowserTimeZone();
    try {
        return new Intl.DateTimeFormat(undefined, {
            timeZone: tz,
            dateStyle: "medium",
            timeStyle: "medium",
            ...options
        }).format(date);
    } catch {
        return date.toLocaleString();
    }
}

export function formatLocationSummary(location) {
    if (!location) return "Location not set";

    const parts = [location.city, location.state, location.country]
        .map((part) => (typeof part === "string" ? part.trim() : ""))
        .filter(Boolean);

    if (parts.length > 0) return parts.join(", ");
    if (typeof location.address === "string" && location.address.trim()) return location.address.trim();

    if (
        location.latitude !== null && location.latitude !== undefined &&
        location.longitude !== null && location.longitude !== undefined
    ) {
        return `${Number(location.latitude).toFixed(4)}, ${Number(location.longitude).toFixed(4)}`;
    }

    return "Location not set";
}

export function detectCurrentCoordinates() {
    return new Promise((resolve, reject) => {
        if (!("geolocation" in navigator)) {
            reject(new Error("Geolocation is not supported by your browser."));
            return;
        }

        navigator.geolocation.getCurrentPosition(
            (position) => {
                resolve({
                    latitude: Number(position.coords.latitude.toFixed(6)),
                    longitude: Number(position.coords.longitude.toFixed(6))
                });
            },
            (error) => {
                switch (error.code) {
                    case error.PERMISSION_DENIED:
                        reject(new Error("Location permission denied. You can still enter your city and country manually."));
                        break;
                    case error.POSITION_UNAVAILABLE:
                        reject(new Error("Location information is unavailable."));
                        break;
                    case error.TIMEOUT:
                        reject(new Error("Location request timed out. Please try again."));
                        break;
                    default:
                        reject(new Error("Unable to retrieve your location."));
                }
            },
            { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 }
        );
    });
}

export async function reverseGeocode(latitude, longitude) {
    const response = await fetch(`/api/geocode/reverse?lat=${encodeURIComponent(latitude)}&lon=${encodeURIComponent(longitude)}`);
    const data = await response.json();
    if (!response.ok || !data.success) throw new Error(data.message || "Reverse geocoding failed.");
    return data.location;
}

export async function forwardGeocode(query) {
    const response = await fetch(`/api/geocode/search?q=${encodeURIComponent(query)}`);
    const data = await response.json();
    if (!response.ok || !data.success) throw new Error(data.message || "Location search failed.");
    return data.location;
}
