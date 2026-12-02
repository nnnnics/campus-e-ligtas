
(() => {
    "use strict";

    // Django backend address
    const API_BASE = "https://campus-eligtas-api.onrender.com";

    // API endpoints
    const API = {
        buildings: `${API_BASE}/api/buildings/`,
        nodes: `${API_BASE}/api/nodes/`,
        incidents: `${API_BASE}/api/incidents/`,
        responderLocations: `${API_BASE}/api/responder-location/`
    };

    // Dashboard pages by role
    const rolePages = {
        university_admin: "university-dashboard.html",
        drrm_admin: "drrm-dashboard.html",
        safety_admin: "safety-dashboard.html",
        responder: "responder-dashboard.html",
        student: "student-dashboard.html"
    };

    const requiredRole = document.body.dataset.requiredRole;
    const token = localStorage.getItem("accessToken");
    const userRole = localStorage.getItem("userRole");

    // Check login
    if (!token) {
        window.location.replace("index.html");
        return;
    }

    // Check dashboard role
    if (userRole && userRole !== requiredRole) {
        if (rolePages[userRole]) {
            window.location.replace(rolePages[userRole]);
        } else {
            showMessage("You do not have access to this dashboard.");
        }
        return;
    }

    // Display messages safely
    function showMessage(message) {
        const element = document.getElementById("page-message");

        if (element) {
            element.textContent = message;
        }
    }

    // Real Philippine date and time
    function updateClock() {
        const now = new Date();

        const timeElement = document.getElementById("live-time");
        const dateElement = document.getElementById("live-date");

        if (timeElement) {
            timeElement.textContent =
                new Intl.DateTimeFormat("en-PH", {
                    timeZone: "Asia/Manila",
                    hour: "2-digit",
                    minute: "2-digit",
                    second: "2-digit",
                    hour12: true
                }).format(now);
        }

        if (dateElement) {
            dateElement.textContent =
                new Intl.DateTimeFormat("en-PH", {
                    timeZone: "Asia/Manila",
                    weekday: "long",
                    year: "numeric",
                    month: "long",
                    day: "numeric"
                }).format(now);
        }
    }

    updateClock();
    setInterval(updateClock, 1000);

    // Fetch authenticated Django API data
    async function apiGet(url) {
        const response = await fetch(url, {
            headers: {
                "Authorization": `Bearer ${token}`,
                "Accept": "application/json"
            }
        });

        if (response.status === 401) {
            localStorage.removeItem("accessToken");
            localStorage.removeItem("refreshToken");
            localStorage.removeItem("userRole");
            localStorage.removeItem("username");

            window.location.replace("index.html");

            throw new Error("Session expired. Please log in again.");
        }

        if (!response.ok) {
            throw new Error(`API request failed: ${response.status}`);
        }

        return await response.json();
    }

    // Support regular and paginated Django REST responses
    function asArray(data) {
        if (Array.isArray(data)) {
            return data;
        }

        if (data && Array.isArray(data.results)) {
            return data.results;
        }

        return [];
    }

    // Update dashboard statistics
    function setText(id, value) {
        const element = document.getElementById(id);

        if (element) {
            element.textContent = value;
        }
    }

    // Format dates from the database
    function formatDate(value) {
        if (!value) return "—";

        const date = new Date(value);

        if (Number.isNaN(date.getTime())) {
            return "—";
        }

        return new Intl.DateTimeFormat("en-PH", {
            timeZone: "Asia/Manila",
            dateStyle: "medium",
            timeStyle: "short"
        }).format(date);
    }

    // Prevent HTML injection in map popup content
    function escapeHtml(value) {
        return String(value).replace(/[&<>"']/g, character => ({
            "&": "&amp;",
            "<": "&lt;",
            ">": "&gt;",
            '"': "&quot;",
            "'": "&#39;"
        })[character]);
    }

    // Render incident table
    function renderIncidents(incidents) {
        const tableBody = document.getElementById("incident-rows");

        if (!tableBody) return;

        tableBody.replaceChildren();

        if (incidents.length === 0) {
            const row = document.createElement("tr");
            const cell = document.createElement("td");

            cell.colSpan = 4;
            cell.textContent = "No incident records found.";

            row.appendChild(cell);
            tableBody.appendChild(row);
            return;
        }

        incidents.slice(0, 10).forEach(incident => {
            const row = document.createElement("tr");

            const buildingName =
                incident.building_name ||
                (incident.building && incident.building.name) ||
                incident.building ||
                "—";

            const values = [
                incident.trigger_type || "Incident",
                buildingName,
                incident.status || "—",
                formatDate(incident.created_at)
            ];

            values.forEach(value => {
                const cell = document.createElement("td");
                cell.textContent = String(value);
                row.appendChild(cell);
            });

            tableBody.appendChild(row);
        });
    }

    // Initialize Leaflet map
    let map;
    let buildingLayer;
    let nodeLayer;
    let responderLayer;

    function initializeMap() {
        const mapElement = document.getElementById("campus-map");

        if (!mapElement || !window.L) {
            showMessage("Map library could not be loaded.");
            return;
        }

        map = L.map(mapElement).setView(
            [8.485, 124.656],
            16
        );

        L.tileLayer(
            "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png",
            {
                maxZoom: 20,
                attribution:
                    '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
            }
        ).addTo(map);

        buildingLayer = L.layerGroup().addTo(map);
        nodeLayer = L.layerGroup().addTo(map);
        responderLayer = L.layerGroup().addTo(map);
    }

    // Validate actual database coordinates
    function validCoordinate(latitude, longitude) {
        const lat = Number(latitude);
        const lng = Number(longitude);

        return Number.isFinite(lat) &&
            Number.isFinite(lng) &&
            lat >= -90 &&
            lat <= 90 &&
            lng >= -180 &&
            lng <= 180;
    }

    // Display actual buildings and IoT nodes
    function renderMap(buildings, nodes) {
        if (!map || !buildingLayer || !nodeLayer) return;

        buildingLayer.clearLayers();
        nodeLayer.clearLayers();

        const bounds = [];

        // Building markers
        buildings.forEach(building => {
            if (!validCoordinate(
                building.latitude,
                building.longitude
            )) return;

            const point = [
                Number(building.latitude),
                Number(building.longitude)
            ];

            L.marker(point)
                .bindPopup(`
                    <div>
                        <strong>${escapeHtml(building.name || "Building")}</strong>
                        <br>
                        <span>Campus Building</span>
                    </div>
                `)
                .addTo(buildingLayer);

            bounds.push(point);
        });

        // IoT node markers
        nodes.forEach(node => {
            if (!validCoordinate(
                node.latitude,
                node.longitude
            )) return;

            const point = [
                Number(node.latitude),
                Number(node.longitude)
            ];

            L.circleMarker(point, {
                radius: 8,
                color: "#991B1B",
                weight: 2,
                fillColor: "#DC2626",
                fillOpacity: 0.9
            })
            .bindPopup(`
                <div>
                    <strong>IoT Node ${escapeHtml(node.node_id || "")}</strong>
                    <br>
                    Building: ${escapeHtml(node.building_name || "Unknown")}
                    <br>
                    Connection: ${escapeHtml(node.connection || "Unknown")}
                    <br>
                    Status: ${escapeHtml(node.status || "Unknown")}
                    <br>
                    Last Update: ${escapeHtml(formatDate(node.last_update))}
                </div>
            `)
            .addTo(nodeLayer);

            bounds.push(point);
        });

        // Fit map only on the first successful data load
        if (bounds.length > 0 && !map.hasLoadedData) {
            map.fitBounds(bounds, {
                padding: [25, 25],
                maxZoom: 18
            });

            map.hasLoadedData = true;
        }

        const message = document.getElementById("map-message");

        if (message) {
            message.textContent = bounds.length > 0
                ? `Showing ${buildings.length} building records and ${nodes.length} node records.`
                : "No valid building or node coordinates found in the database.";
        }
    }

    // Display live Safety Office GPS locations
    function renderResponderLocations(locations) {
        if (!map || !responderLayer) return;

        responderLayer.clearLayers();

        locations.forEach(person => {
            if (!person.is_tracking) return;

            if (!validCoordinate(person.latitude, person.longitude)) {
                return;
            }

            const point = [
                Number(person.latitude),
                Number(person.longitude)
            ];

            L.marker(point)
                .bindPopup(`
                    <strong>Safety Office: ${escapeHtml(person.username)}</strong>
                    <br>
                    Last updated: ${escapeHtml(formatDate(person.last_updated))}
                `)
                .addTo(responderLayer);
        });
    }

    // Load dashboard data
    async function loadDashboard() {
        if (!map) {
            initializeMap();
        }

        if (!map) return;

        const dashboard = document.body.dataset.dashboard;

        const needsIncidents = [
            "university",
            "drrm",
            "safety"
        ].includes(dashboard);

        const needsNodes = [
            "university",
            "drrm",
            "safety",
            "responder"
        ].includes(dashboard);

        try {
            const requests = [
                apiGet(API.buildings)
            ];

            if (needsNodes) {
                requests.push(apiGet(API.nodes));
            }

            if (needsIncidents) {
                requests.push(apiGet(API.incidents));
                requests.push(apiGet(API.responderLocations));
            }

            const results = await Promise.all(requests);

            let index = 0;

            const buildings = asArray(results[index++]);

            const nodes = needsNodes
                ? asArray(results[index++])
                : [];

            const incidents = needsIncidents
                ? asArray(results[index++])
                : [];

            const responderLocations = needsIncidents
                ? asArray(results[index++])
                : [];

            setText("building-count", buildings.length);

            if (needsNodes) {
                setText("node-count", nodes.length);

                setText(
                    "online-count",
                    nodes.filter(node =>
                        String(node.connection).toLowerCase() === "online"
                    ).length
                );
            }

            if (needsIncidents) {
                setText("incident-count", incidents.length);

                setText(
                    "pending-count",
                    incidents.filter(i => i.status === "pending").length
                );

                setText(
                    "verified-count",
                    incidents.filter(i => i.status === "verified").length
                );

                setText(
                    "resolved-count",
                    incidents.filter(i => i.status === "resolved").length
                );

                setText(
                    "false-alarm-count",
                    incidents.filter(i => i.status === "false_alarm").length
                );

                renderIncidents(incidents);
                renderResponderLocations(responderLocations);
            }

            renderMap(buildings, nodes);

            showMessage("");

        } catch (error) {
            showMessage(
                error.message +
                " Check that Django is running and API permissions are configured."
            );

            const mapMessage =
                document.getElementById("map-message");

            if (mapMessage) {
                mapMessage.textContent =
                    "Unable to retrieve map data from Django.";
            }
        }
    }

    // Logout
    document.querySelectorAll("[data-logout]").forEach(button => {
        button.addEventListener("click", () => {
            localStorage.removeItem("accessToken");
            localStorage.removeItem("refreshToken");
            localStorage.removeItem("userRole");
            localStorage.removeItem("username");

            window.location.replace("index.html");
        });
    });

    // SAFETY OFFICE LIVE GPS TRACKING
    let gpsWatchId = null;

    function setupGPSTracking() {
        const gpsButton = document.getElementById("start-gps-tracking");
        const gpsStatus = document.getElementById("gps-status");

        if (!gpsButton || !gpsStatus) return;

        async function sendGPSLocation(latitude, longitude) {
            try {
                const response = await fetch(API.responderLocations, {
                    method: "POST",
                    headers: {
                        "Authorization": `Bearer ${token}`,
                        "Content-Type": "application/json",
                        "Accept": "application/json"
                    },
                    body: JSON.stringify({
                        latitude: latitude,
                        longitude: longitude
                    })
                });

                if (!response.ok) {
                    throw new Error("Unable to send GPS location.");
                }

                gpsStatus.textContent =
                    "GPS tracking is active. Location updated.";

            } catch (error) {
                gpsStatus.textContent = error.message;
            }
        }

        gpsButton.addEventListener("click", async () => {

            // Stop GPS tracking
            if (gpsWatchId !== null) {
                navigator.geolocation.clearWatch(gpsWatchId);
                gpsWatchId = null;

                try {
                    await fetch(API.responderLocations, {
                        method: "POST",
                        headers: {
                            "Authorization": `Bearer ${token}`,
                            "Content-Type": "application/json"
                        },
                        body: JSON.stringify({
                            is_tracking: false
                        })
                    });
                } catch (error) {
                    gpsStatus.textContent =
                        "Unable to stop GPS sharing on the server.";
                }

                gpsButton.innerHTML =
                    '<i class="fa-solid fa-location-dot"></i> Start GPS Tracking';

                gpsStatus.textContent =
                    "GPS tracking is currently off.";

                return;
            }

            // Check browser GPS support
            if (!navigator.geolocation) {
                gpsStatus.textContent =
                    "GPS is not supported by this browser.";
                return;
            }

            gpsStatus.textContent =
                "Waiting for GPS permission...";

            gpsWatchId = navigator.geolocation.watchPosition(
                (position) => {
                    sendGPSLocation(
                        position.coords.latitude,
                        position.coords.longitude
                    );
                },
                (error) => {
                    gpsStatus.textContent =
                        "GPS error: " + error.message;

                    if (gpsWatchId !== null) {
                        navigator.geolocation.clearWatch(gpsWatchId);
                    }

                    gpsWatchId = null;

                    gpsButton.innerHTML =
                        '<i class="fa-solid fa-location-dot"></i> Start GPS Tracking';
                },
                {
                    enableHighAccuracy: true,
                    maximumAge: 5000,
                    timeout: 15000
                }
            );

            gpsButton.innerHTML =
                '<i class="fa-solid fa-stop-circle"></i> Stop GPS Tracking';

            gpsStatus.textContent =
                "GPS tracking is starting...";
        });
    }

    setupGPSTracking();

    // Initial loading
    loadDashboard();

    // Refresh actual API data every 15 seconds
    setInterval(loadDashboard, 15000);

})();
