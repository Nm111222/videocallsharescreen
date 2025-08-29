/*********************************************************
  script.js - Host-relay room using PeerJS (client-only)
  - Host acts as registry and forwards guest streams to others
  - No Node / no Firebase. Suitable for GitHub Pages.
  - Author: adapted for Nilesh Mishra
 *********************************************************/

function generateCode() {
  return Math.floor(10000000 + Math.random() * 90000000).toString();
}
const myCode = generateCode();
document.getElementById("my-code").innerText = myCode;

// PeerJS instance
const peer = new Peer(myCode, {
  host: "0.peerjs.com",
  port: 443,
  path: "/",
  secure: true,
});

let localStream;
let localVideo = null;

const calls = {}; // media calls keyed by remoteId (incoming/outgoing)
const dataConns = {}; // data connections keyed by peerId
const roomPeers = new Set(); // host-managed set of peer ids (includes host)

// Host state
let isHost = true;
let hostId = myCode;

// mapping for forwarded streams on guest/peer side:
// when host tells us "incoming forwarded stream from guest X", we enqueue it here keyed by hostId
const pendingForwardQueue = {}; // { hostId: [guestId, ...] }

const videosContainer = document.getElementById("videos");

/* ---------------- UI helpers ---------------- */
function styleLocalVideo(v) {
  v.style.position = "fixed";
  v.style.bottom = "18px";
  v.style.right = "18px";
  v.style.width = "140px";
  v.style.height = "auto";
  v.style.border = "2px solid #fff";
  v.style.borderRadius = "12px";
  v.style.zIndex = "9999";
  v.style.boxShadow = "0 6px 18px rgba(0,0,0,0.35)";
  v.style.objectFit = "cover";
}

function addVideoStream(stream, isLocal, peerId, label = "") {
  const elemId = isLocal
    ? "local-video"
    : `video-${peerId}${label ? "-" + label : ""}`;

  // avoid duplicate remote video elements for same peerId+label
  if (!isLocal && document.getElementById(elemId)) return;

  if (isLocal) {
    if (localVideo) {
      localVideo.srcObject = stream;
      return;
    }
    const v = document.createElement("video");
    v.id = elemId;
    v.autoplay = true;
    v.playsInline = true;
    v.muted = true;
    v.srcObject = stream;
    styleLocalVideo(v);
    localVideo = v;
    document.body.appendChild(v);
    return;
  }

  // remote: create a wrapper (so we can show label)
  const wrapper = document.createElement("div");
  wrapper.className = "remote-wrapper";
  wrapper.style.position = "relative";
  wrapper.style.width = "100%";
  wrapper.style.height = "100%";
  wrapper.style.overflow = "hidden";

  const video = document.createElement("video");
  video.id = elemId;
  video.srcObject = stream;
  video.autoplay = true;
  video.playsInline = true;
  video.style.width = "100%";
  video.style.height = "100%";
  video.style.objectFit = "cover";
  video.style.borderRadius = "10px";
  wrapper.appendChild(video);

  // name/label overlay
  const nameTag = document.createElement("div");
  nameTag.innerText = label || peerId || "participant";
  nameTag.style.position = "absolute";
  nameTag.style.left = "8px";
  nameTag.style.bottom = "8px";
  nameTag.style.padding = "6px 8px";
  nameTag.style.background = "rgba(0,0,0,0.45)";
  nameTag.style.borderRadius = "8px";
  nameTag.style.fontSize = "12px";
  nameTag.style.color = "#fff";
  wrapper.appendChild(nameTag);

  videosContainer.appendChild(wrapper);

  video.addEventListener("click", () => {
    if (video.requestFullscreen) video.requestFullscreen();
    else if (video.webkitRequestFullscreen) video.webkitRequestFullscreen();
  });

  updateVideoLayout();
}

/* ---------------- Layout ---------------- */
function updateVideoLayout() {
  const wrappers = Array.from(videosContainer.children);
  const count = wrappers.length;

  videosContainer.style.display = "grid";
  videosContainer.style.gridTemplateColumns = `repeat(auto-fit, minmax(250px, 1fr))`;
  videosContainer.style.gap = "10px";

  wrappers.forEach((w) => {
    w.style.width = "100%";
    w.style.height = "100%";
    const v = w.querySelector("video");
    if (v) {
      v.style.width = "100%";
      v.style.height = "100%";
      v.style.objectFit = "cover";
      v.style.borderRadius = "10px";
    }
    const tag = w.querySelector(".name-tag");
    if (tag) {
      tag.style.position = "absolute";
      tag.style.left = "8px";
      tag.style.bottom = "8px";
      tag.style.padding = "6px 8px";
      tag.style.background = "rgba(0,0,0,0.45)";
      tag.style.borderRadius = "8px";
      tag.style.fontSize = "12px";
      tag.style.color = "#fff";
    }
    w.style.position = "relative";
  });
}

/* ---------------- Media setup ---------------- */
navigator.mediaDevices
  .getUserMedia({ video: true, audio: true })
  .then((stream) => {
    localStream = stream;
    addVideoStream(stream, true);
  })
  .catch((err) => {
    console.error("getUserMedia error:", err);
    alert("Camera/microphone access required.");
  });

/* ---------------- Peer open: detect host/guest ---------------- */
peer.on("open", () => {
  const params = new URLSearchParams(window.location.search);
  const code = params.get("code");
  if (code && code !== myCode) {
    // We're a guest joining code (host id)
    isHost = false;
    hostId = code;
    document.getElementById("join-code").value = hostId;
    // connect to host (both media call + dataConn) and notify join
    setTimeout(() => connectToPeer(hostId, { initiateJoin: true }), 700);
  } else {
    // we're host
    isHost = true;
    hostId = myCode;
    roomPeers.add(myCode);
  }
});

/* ---------------- Incoming media call ---------------- */
peer.on("call", (call) => {
  // Answer with localStream if available (guests answer host; host will answer guests)
  const answerWith = localStream || null;
  try {
    call.answer(answerWith);
  } catch (e) {
    // retry when localStream becomes available
    const id = setInterval(() => {
      if (localStream) {
        call.answer(localStream);
        clearInterval(id);
      }
    }, 200);
  }

  call.on("stream", (remoteStream) => {
    // Determine label: if call.caller is host and we have pending forward mapping, use that
    let label = call.peer; // default show caller id
    // If caller is host and host forwarded a guest stream, map it
    if (
      call.peer === hostId &&
      pendingForwardQueue[hostId] &&
      pendingForwardQueue[hostId].length
    ) {
      label = pendingForwardQueue[hostId].shift(); // guestId
    }
    // Add video (for host, peerId = call.peer may be guest id? for forwarded streams we label above)
    addVideoStream(remoteStream, false, call.peer, label);
  });

  call.on("close", () => {
    // remove element(s) related to this call: we used id `video-${call.peer}` optionally with label
    // best-effort: remove any element containing call.peer in its id or nameTag
    const el = document.getElementById(`video-${call.peer}`);
    if (el && el.parentElement) el.parentElement.remove();
    // Also try removing forwarded versions (if any)
    const forwarded = document.querySelectorAll(`[id^="video-${call.peer}-"]`);
    forwarded.forEach((n) => n.parentElement && n.parentElement.remove());
    delete calls[call.peer];
    updateVideoLayout();
  });

  calls[call.peer] = call;
});

/* ---------------- Data connections ---------------- */
peer.on("connection", (conn) => {
  const remoteId = conn.peer;
  dataConns[remoteId] = conn;

  conn.on("data", (data) => {
    handleDataMessage(remoteId, data);
  });

  conn.on("close", () => {
    delete dataConns[remoteId];
    if (isHost && roomPeers.has(remoteId)) {
      roomPeers.delete(remoteId);
    }
  });
});

/* ---------------- Data message handler ---------------- */
function handleDataMessage(fromId, data) {
  if (!data || !data.type) return;

  // Host responsibilities
  if (isHost) {
    if (data.type === "join") {
      const joiningId = data.id;
      // send existing peer list to the joining peer
      if (dataConns[joiningId]) {
        const existing = Array.from(roomPeers);
        dataConns[joiningId].send({ type: "peer-list", peers: existing });
      }
      // notify existing peers about new peer via their dataConns (so they can connect to host if needed)
      roomPeers.forEach((pid) => {
        if (pid !== joiningId && dataConns[pid]) {
          dataConns[pid].send({ type: "new-peer", id: joiningId });
        }
      });
      // add to room
      roomPeers.add(joiningId);
      console.log("Host: added", joiningId, "room:", Array.from(roomPeers));
    }
  } else {
    // Guest responsibilities: react to host messages
    if (data.type === "peer-list") {
      const list = data.peers || [];
      // For each existing peer (other guests), request we call them via host? We'll call them directly if possible.
      list.forEach((p) => {
        if (p && p !== myCode && !calls[p]) {
          // connect to existing guest via host? We'll call p directly
          connectToPeer(p, { asGuestConnect: true });
        }
      });
    } else if (data.type === "new-peer") {
      // Host told us a new peer joined -> connect to them
      const newId = data.id;
      if (newId && newId !== myCode && !calls[newId]) {
        connectToPeer(newId, { asGuestConnect: true });
      }
    } else if (data.type === "forward-mapping") {
      // Host told us host will forward a stream from guestId; enqueue for labeling
      const guestId = data.guestId;
      const h = fromId; // should be hostId
      if (!pendingForwardQueue[h]) pendingForwardQueue[h] = [];
      pendingForwardQueue[h].push(guestId);
    }
  }
}

/* ---------------- Connect to peer (media call + data conn) ----------------
   options: { initiateJoin: true } -> when guest connects to host to announce itself
            { asGuestConnect: true } -> when guest connects to another guest
*/
function connectToPeer(remoteId, options = {}) {
  if (!localStream) {
    const id = setInterval(() => {
      if (localStream) {
        clearInterval(id);
        connectToPeer(remoteId, options);
      }
    }, 200);
    return;
  }

  if (calls[remoteId]) return; // already have a call

  // Create data connection if missing
  if (!dataConns[remoteId]) {
    try {
      const conn = peer.connect(remoteId);
      dataConns[remoteId] = conn;
      conn.on("open", () => {
        // If we just connected to the host as a guest, announce join
        if (options.initiateJoin && remoteId === hostId && !isHost) {
          try {
            conn.send({ type: "join", id: myCode });
          } catch (e) {}
        }
      });
      conn.on("data", (d) => handleDataMessage(remoteId, d));
      conn.on("close", () => delete dataConns[remoteId]);
    } catch (e) {
      console.warn("dataConn error to", remoteId, e);
    }
  } else {
    // already connected: if this is initial guest->host, ensure join is sent
    if (options.initiateJoin && dataConns[remoteId] && !isHost) {
      try {
        dataConns[remoteId].send({ type: "join", id: myCode });
      } catch (e) {}
    }
  }

  // Make media call: note - guests call host and send their stream; host also may call guests to send its own camera to them
  try {
    const outgoingStream = localStream;
    const call = peer.call(remoteId, outgoingStream);
    calls[remoteId] = call;

    call.on("stream", (remoteStream) => {
      // When we receive a remote stream from remoteId, show it. Labeling will be applied by pendingForwardQueue if host forwarded.
      let label = remoteId;
      if (
        remoteId === hostId &&
        pendingForwardQueue[hostId] &&
        pendingForwardQueue[hostId].length
      ) {
        label = pendingForwardQueue[hostId].shift();
      }
      addVideoStream(remoteStream, false, remoteId, label);
    });

    call.on("close", () => {
      const el = document.getElementById(`video-${remoteId}`);
      if (el && el.parentElement) el.parentElement.remove();
      delete calls[remoteId];
      updateVideoLayout();
    });
  } catch (err) {
    console.warn("call error to", remoteId, err);
  }
}

/* ---------------- Host-specific: when host receives a guest stream, forward it to others ----------------
   We intercept host's incoming calls (peer.on('call') above) — after the host answers and obtains remoteStream,
   we need to forward that remoteStream to all other peers by calling them and passing remoteStream as outgoing.
   We'll implement that by listening to when host receives a stream from a caller and, if isHost, iterating roomPeers.
*/

// To capture host's incoming guest stream forwarding, we wrap calls in peer.on('call') earlier.
// We'll implement forwarding inside the 'stream' handler for calls from guests (but only when isHost).
// To do this reliably, patch the peer.on('call') handler above to call forwardGuestStream when isHost after we receive stream.
//
// forwardGuestStream(remoteId, guestStream) -> call each peer in roomPeers (except guest and host) with guestStream,
// send mapping message to each peer (so they can label the incoming stream).

function forwardGuestStream(fromId, incomingStream) {
  if (!isHost) return;

  Object.keys(dataConns).forEach((peerId) => {
    if (peerId !== fromId && peerId !== myCode) {
      try {
        // ✅ Always forward the latest stream (camera or screen)
        const call = peer.call(peerId, incomingStream);

        calls[peerId + "_fwd_" + fromId] = call;

        call.on("stream", (remoteStream) => {
          addVideoStream(remoteStream, false, fromId, fromId);
        });

        call.on("close", () => {
          const el = document.getElementById(`video-${fromId}`);
          if (el && el.parentElement) el.parentElement.remove();
          delete calls[peerId + "_fwd_" + fromId];
          updateVideoLayout();
        });
      } catch (e) {
        console.warn("forward error", e);
      }
    }
  });
}

/* ---------------- Adjust peer.on('call') above to call forwardGuestStream for host.
   We will re-attach a wrapper after peer.on('call') existing code executed earlier.
   Since peer.on('call') already answers and sets call.on('stream', ...), we must intercept host's stream events:
   The earlier handler added remote stream and stored calls[call.peer] = call. We'll leverage that.
   To avoid duplicate handlers, we'll add a global watcher: whenever a call.on('stream') fires and the current client is host
   and the call.peer is a guest (not host), we'll forward the guestStream.
*/

// We'll monkey-patch by listening for new calls in the 'calls' map: but simpler — re-listen to peer.on('call') by adding an additional handler
// because PeerJS supports multiple 'call' listeners? No, to keep simple, add a small interval checker: when isHost, scan calls and if a call object has received
// a stream that we haven't forwarded yet, forward it. We'll tag forwardedCalls map.

const forwardedSet = new Set(); // set of guestIds already forwarded

// Periodically check calls to find incoming guest streams on host
setInterval(() => {
  if (!isHost) return;
  // for each call in calls whose key is guestId (incoming call), check if it's been forwarded
  Object.keys(calls).forEach((k) => {
    // incoming calls to host have key equal to callerId (PeerJS sets calls[call.peer] in incoming handler)
    // we only want to forward streams from incoming callers (guests) — skip keys that are forwarded composite keys
    if (k.includes("->")) return;
    const callObj = calls[k];
    if (!callObj) return;
    // try to get remote stream via callObj.remoteStream? PeerJS doesn't expose, but callObj has listeners that set stream.
    // We'll rely on DOM: host's UI will have element id `video-${guestId}` when stream arrived.
    const vidEl = document.getElementById(`video-${k}`);
    if (vidEl && !forwardedSet.has(k)) {
      // get the MediaStream object
      const stream = vidEl.srcObject;
      if (stream) {
        // forward to others
        forwardGuestStream(k, stream);
        forwardedSet.add(k);
      }
    }
  });
}, 700);

/* ---------------- Join button behaviour (manual join) ---------------- */
document.getElementById("join-btn").addEventListener("click", () => {
  const joinCode = document.getElementById("join-code").value.trim();
  if (!joinCode) return alert("Enter code");
  hostId = joinCode;
  if (hostId === myCode) {
    isHost = true;
    roomPeers.add(myCode);
    return;
  }
  isHost = false;
  setTimeout(() => connectToPeer(hostId, { initiateJoin: true }), 500);
});

/* ---------------- Copy invite link ---------------- */
document.getElementById("copy-link").addEventListener("click", () => {
  const inviteUrl = `${window.location.origin}${window.location.pathname}?code=${myCode}`;
  navigator.clipboard
    .writeText(inviteUrl)
    .then(() => {
      alert("Invite link copied! Share it with your friend.");
    })
    .catch(() => {
      prompt("Copy this link:", inviteUrl);
    });
});

/* ---------------- Mute / toggle / screen-share / disconnect (as before) ---------------- */
document.getElementById("mute-audio").addEventListener("click", () => {
  if (!localStream) return;
  localStream.getAudioTracks().forEach((t) => (t.enabled = !t.enabled));
  const isMuted = !localStream.getAudioTracks()[0].enabled;
  document.getElementById("mute-audio").innerText = isMuted
    ? "Unmute Audio"
    : "Mute Audio";
});

document.getElementById("toggle-video").addEventListener("click", () => {
  if (!localStream) return;
  localStream.getVideoTracks().forEach((t) => (t.enabled = !t.enabled));
  const hidden = !localStream.getVideoTracks()[0].enabled;
  document.getElementById("toggle-video").innerText = hidden
    ? "Show Video"
    : "Hide Video";
});

let screenTrackLocal = null;
document.getElementById("share-screen").addEventListener("click", async () => {
  if (!localStream) return;
  try {
    const screenStream = await navigator.mediaDevices.getDisplayMedia({
      video: true,
    });
    screenTrackLocal = screenStream.getVideoTracks()[0];
    if (localVideo) localVideo.srcObject = screenStream;

    // replace outgoing track in calls where we send our own video (not forwarded)
    Object.keys(calls).forEach((k) => {
      try {
        const callObj = calls[k];
        const sender = callObj.peerConnection
          .getSenders()
          .find((s) => s.track && s.track.kind === "video");
        if (sender) sender.replaceTrack(screenTrackLocal);
      } catch (e) {}
    });

    document.getElementById("share-screen").style.display = "none";
    document.getElementById("stop-share").style.display = "inline";
    document.getElementById("switch-camera").style.display = "inline";

    screenTrackLocal.onended = stopScreenShare;
  } catch (err) {
    console.error("Screen share error", err);
  }
});

function stopScreenShare() {
  if (!screenTrackLocal) return;
  const cameraTrack = localStream.getVideoTracks()[0];
  Object.keys(calls).forEach((k) => {
    try {
      const callObj = calls[k];
      const sender = callObj.peerConnection
        .getSenders()
        .find((s) => s.track && s.track.kind === "video");
      if (sender && cameraTrack) sender.replaceTrack(cameraTrack);
    } catch (e) {}
  });

  if (localVideo) localVideo.srcObject = localStream;
  try {
    screenTrackLocal.stop();
  } catch (e) {}
  screenTrackLocal = null;

  document.getElementById("share-screen").style.display = "inline";
  document.getElementById("stop-share").style.display = "none";
  document.getElementById("switch-camera").style.display = "none";
}
document
  .getElementById("stop-share")
  .addEventListener("click", stopScreenShare);
document
  .getElementById("switch-camera")
  .addEventListener("click", stopScreenShare);

/* ---------------- Disconnect ---------------- */
document.getElementById("disconnect").addEventListener("click", () => {
  Object.values(calls).forEach((c) => {
    try {
      c.close();
    } catch (e) {}
  });
  Object.values(dataConns).forEach((d) => {
    try {
      d.close();
    } catch (e) {}
  });
  Object.keys(calls).forEach((k) => delete calls[k]);
  Object.keys(dataConns).forEach((k) => delete dataConns[k]);
  roomPeers.clear();
  if (localStream) localStream.getTracks().forEach((t) => t.stop());
  if (localVideo) localVideo.remove();
  videosContainer.innerHTML = "";
  alert("Disconnected from call.");
});
