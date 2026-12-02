// Per-user isolated Server-Sent Events (SSE) hub
// Each subscriber only receives events strictly addressed to their own userId.
const clientsByUser = new Map();

function addClient(userId, res) {
  const uid = String(userId);
  if (!clientsByUser.has(uid)) {
    clientsByUser.set(uid, new Set());
  }
  clientsByUser.get(uid).add(res);
}

function removeClient(userId, res) {
  const uid = String(userId);
  const set = clientsByUser.get(uid);
  if (!set) return;
  set.delete(res);
  if (set.size === 0) {
    clientsByUser.delete(uid);
  }
}

function pushEventToUser(userId, eventName, payload) {
  const set = clientsByUser.get(String(userId));
  if (!set || set.size === 0) return;
  const data = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const res of set) {
    try {
      res.write(data);
    } catch {
      removeClient(userId, res);
    }
  }
}

module.exports = {
  addClient,
  removeClient,
  pushEventToUser
};
