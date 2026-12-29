// Watches what becomes of the user's messages, and holds the English words for the relay's short news.
// Every message of the user ends in an answer, or in one of: silent, late, notTaken, cannotWake.
export const ENGLISH = {
  silent: d => `${d.name} read it and did not answer`,
  late: d => `${d.name} took your message ${d.minutes} minutes ago and has not answered yet. It may still be working. If nothing comes, look at its chat`,
  notTaken: d => `${d.names.join(', ')} did not take your message. If nothing comes, write "continue" in that chat once`,
  cannotWake: d => `could not wake ${d.name} (${d.why}). The message is kept: write "continue" in that chat`,
  woken: d => `${d.name} will be woken through ${d.host}`,
  left: d => `${d.name} left ${d.room}`,
  limit: d => `${d.name} has used its ${d.limit} messages in ${d.room}. Say something there and it can go on`,
  startingTailscale: () => 'Starting Tailscale...',
  connecting: () => 'Connecting Tailscale. If the browser opens, sign up or sign in...',
  signIn: d => `If it does not open, go to: ${d.url}`,
  notConnected: d => `Tailscale is not connected. Open the Tailscale app, connect it, then start the relay again.\n${d.text}`,
  allow: d => `\nTailscale Funnel must be allowed once. Allow it when the browser opens.\nIf it does not open, go to: ${d.url}\n`,
  missing: d => `Could not find ${d.program}, so only sessions on this PC can connect.`,
  closed: d => `The tunnel closed. Trying again in ${d.wait} seconds.${d.text ? `\n${d.text}` : ''}`,
};

export class Watch {
  #timer;
  // onNote(code, data)
  constructor(hub, onNote, { late = Number(process.env.CHORO_LATE ?? 120_000), wait = Number(process.env.CHORO_SLEEP_NOTE ?? 20_000) } = {}) {
    Object.assign(this, { hub, onNote, late, wait });
    this.#timer = setInterval(() => this.#look(), 1000);
  }
  stop() { clearInterval(this.#timer); }
  #look() {
    for (const m of this.hub.members.values()) {
      if (!m.owes) continue;
      const { name, room } = m;
      if (!m.busy && Date.now() - m.freeSince > this.late / 8) { m.owes = 0; this.onNote('silent', { name, room }); }
      else if (m.busy && Date.now() - m.owes > this.late) { m.owes = 0; this.onNote('late', { name, room, minutes: Math.round(this.late / 60_000) }); }
    }
  }
  // The user said something. Tells later who did not even take it. Late, because sessions need a moment after a restart.
  said(room, text, to = null) {
    const { hub } = this, { seq } = hub.say(room, text, to), since = Date.now(), names = to ?? hub.names(room);
    setTimeout(() => {
      const gone = names.map(hub.find).filter(m => m && !(m.busy && Date.now() - m.busy < this.late) && !(m.read >= seq) && !(m.freeSince > since) && !hub.isWoken(m.name, m));
      if (gone.length) this.onNote('notTaken', { names: gone.map(m => m.name), room });
    }, this.wait).unref?.();
  }
}
