"use strict";
let port;
const enabled = document.getElementById("enabled");
const portInput = document.getElementById("port");
const url = document.getElementById("url");
const server = document.getElementById("server");
const snapshot = document.getElementById("snapshot");
const status = document.getElementById("status");
const radarEnabled = document.getElementById("radarEnabled");
const radarToken = document.getElementById("radarToken");
const renewRadar = document.getElementById("renewRadar");
const forgetRadar = document.getElementById("forgetRadar");
const openPairing = document.getElementById("openPairing");
const approvePairing = document.getElementById("approvePairing");
const cancelPairing = document.getElementById("cancelPairing");
let pairingRequestId = "";
let pairingOpen = false;
let polls = 0;
let approving = false;
function send(message) { if (port) port.postMessage(JSON.stringify(message)); }
function handleResponse(response) {
  if (response.type === "state") {
    renderPairing(response);
    // Pairing polls and actions must not overwrite settings the operator is editing.
    if (polls > 0) polls -= 1;
    else render(response);
  }
  if (response.type === "validationError") {
    polls = 0;
    approving = false;
    status.textContent = String(response.message).startsWith("Pairing")
      ? "Pairing expired or changed. Start pairing again."
      : response.message || "Configuration rejected";
  }
}
function renderPairing(state) {
  pairingOpen = state.pairingOpen === true;
  pairingRequestId = state.pairingRequestId || "";
  const code = String(state.pairingCode || "");
  document.getElementById("pairingStatus").textContent = !pairingOpen
    ? "Closed"
    : state.pairingApproved
      ? "Approved · finishing on the watch"
      : code
        ? `Watch shows ${code.slice(0, 3)} ${code.slice(3)}?`
        : `Waiting for the watch · ${Math.ceil((state.pairingRemainingMs || 0) / 1000)}s left`;
  openPairing.disabled = !state.running || pairingOpen;
  approvePairing.disabled = !pairingRequestId || state.pairingApproved === true;
  cancelPairing.disabled = !pairingOpen;
  radarToken.value = state.radarToken || "";
  document.getElementById("radarUrl").textContent = state.radarUrl || "Unavailable";
  document.getElementById("radarSession").textContent = state.radarPairingPersistent
    ? (state.radarSessionActive ? "Saved · does not expire" : "Saved · reconnects when server starts")
    : (state.radarEnabled ? "Not paired · replace pairing code to pair" : "Off · enable radar to pair");
  renewRadar.disabled = !state.running || !state.radarEnabled;
  forgetRadar.disabled = !state.radarPairingPersistent;
  if (approving && state.pairingApproved === true) {
    approving = false;
    // Approval turned radar on; a stale switch would revoke the pairing on the next save.
    radarEnabled.checked = true;
    status.textContent = "Watch approved";
  }
}
function render(state) {
  enabled.checked = state.enabled === true;
  portInput.value = state.port || 29863;
  url.textContent = state.url || "Unavailable";
  server.textContent = state.bindError || (state.running ? "Listening" : "Stopped");
  snapshot.textContent = state.snapshotAgeMs < 0 ? "Unavailable" : `${Math.round(state.snapshotAgeMs / 1000)}s old`;
  radarEnabled.checked = state.radarEnabled === true;
  status.textContent = "Configuration loaded";
}
window.addEventListener("message", (event) => {
  if (event.data !== "rem-plugin-config-v1" || !event.ports[0]) return;
  port = event.ports[0];
  if (typeof port.start === "function") port.start();
  port.onmessage = (message) => {
    try { handleResponse(JSON.parse(message.data)); }
    catch { status.textContent = "Unable to read configuration response"; }
  };
  send({ type: "ready" });
  send({ type: "getState" });
});
document.getElementById("save").addEventListener("click", () => {
  status.textContent = "Saving…";
  send({ type: "update", enabled: enabled.checked, port: Number(portInput.value), radarEnabled: radarEnabled.checked });
});
renewRadar.addEventListener("click", () => {
  status.textContent = "Replacing pairing code…";
  send({ type: "action", action: "radar.renew" });
});
forgetRadar.addEventListener("click", () => {
  status.textContent = "Forgetting pairing…";
  send({ type: "action", action: "radar.forget" });
});
openPairing.addEventListener("click", () => {
  status.textContent = "Waiting for the watch…";
  polls += 1;
  send({ type: "action", action: "pair.open" });
});
approvePairing.addEventListener("click", () => {
  status.textContent = "Approving…";
  approving = true;
  polls += 1;
  send({ type: "action", action: "pair.approve", requestId: pairingRequestId });
});
cancelPairing.addEventListener("click", () => {
  status.textContent = "Pairing cancelled";
  polls += 1;
  send({ type: "action", action: "pair.cancel" });
});
setInterval(() => {
  if (!pairingOpen || polls > 0) return;
  polls += 1;
  send({ type: "getState" });
}, 1000);
document.getElementById("revealRadarToken").addEventListener("change", (event) => {
  radarToken.type = event.target.checked ? "text" : "password";
});
