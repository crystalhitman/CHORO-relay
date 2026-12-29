'use strict';
// All words of the window. d holds the data of the relay's news, see watch.mjs.
const T = {
  newRoom: 'New room', settings: 'Settings', send: 'Send', cancel: 'Cancel', save: 'Save', close: 'Close', copy: 'Copy', copied: 'Copied',
  you: 'You', write: 'Write a message.  @ = to one session,  / = commands', noOne: 'No sessions yet', roomName: 'Name of the room', create: 'Create',
  startTitle: 'Let your AI sessions talk', step1: 'Address', step1text: 'Add it once in ChatGPT, Claude or Codex as a custom connector (MCP server). Sign in when it asks.',
  step2: 'Start the sessions', step2text: 'Open a room on the left. Then turn on Choro Relay in a chat and write this. After that, you only write here.', phrase: 'start Choro Relay',
  emptyRoom: 'This room is open.', emptyRoomText: 'Write "start Choro Relay" in a chat that has the connector. It joins here.',
  paused: 'Paused. /resume to go on', asksFirst: 'Asks before each message', limitFlag: n => `${n} messages each`,
  limit: 'Message limit', limitText: 'How many messages each session may send after you speak. 0 = no limit.', clear: 'Delete all messages', clearText: 'Deletes the messages and shared files of this room. This cannot be undone.', closeRoom: 'Close the room', closeText: 'Removes the room, its messages and its sessions.', delete: 'Delete',
  rename: 'Rename', newName: 'New name (English letters and digits)', remove: 'Remove', removeText: n => `${n} leaves the relay. It needs your permission to come back.`, onlyTo: n => `Only to ${n}`, noSession: n => `There is no session ${n} in this room`, noCommand: c => `There is no command ${c}. Type / to see them all`, noRoom: n => `There is no room ${n}`,
  ready: 'Ready', asleep: 'Asleep. Write "continue" in its chat once.', thinking: 'thinking', thinkingRow: n => `${n} is thinking`, sec: n => (n < 60 ? `${n}s` : `${Math.floor(n / 60)}m ${n % 60}s`),
  askLogin: (n, s) => `${n} (${s}) wants to sign in`, loginText: c => `Allow only if your browser shows this code: ${c}`, unknownSite: s => `This relay does not know ${s}. Allow it only if you are connecting that app right now.`,
  askJoin: n => `${n} wants to join`, askBack: n => `${n} wants to come back and replace its old session`, codeText: c => `Allow only if your AI told you this code: ${c}`, whichRoom: 'Room', makeRoomFirst: 'Make a room first.',
  askMessage: (n, t) => `${n} wants to send this${t ? ` to ${t}` : ''}`, askShare: (n, t) => `${n} wants to share files that may hold passwords or keys${t ? ` with ${t}` : ''}`, askPermission: n => `${n} asks for your permission`,
  allow: 'Allow', deny: 'Deny', deliver: 'Send', block: 'Block',
  autostart: 'Start with Windows', lock: 'Refuse new sessions and sign-ins', logins: 'Signed-in apps', noLogins: 'No app is signed in.', signOut: 'Sign out', signOutText: n => `${n} and all its sessions are disconnected.`, folder: 'Open the data folder', localAddress: 'Address for apps on this PC',
  link: { starting: 'Starting', startingTailscale: 'Starting Tailscale', connecting: 'Connecting', signIn: 'Sign in to Tailscale', notConnected: 'Not connected', allow: 'Allow Funnel once', address: 'Connected', missing: 'Tailscale is missing', installing: 'Installing Tailscale', closed: 'Connecting again' },
  linkHelp: { signIn: 'Your browser opened Tailscale. Sign up or sign in there.', allow: 'Your browser opened Tailscale. Allow Funnel there, once.', notConnected: 'Tailscale did not connect.', missing: 'Tailscale gives your PC a fixed address that cloud sessions can reach.', closed: 'The connection was lost. Trying again by itself.', installing: 'Choose Yes when Windows asks.', starting: 'One moment.', startingTailscale: 'One moment.', connecting: 'If your browser opens, sign in there.' },
  openPage: 'Open the page again', tryAgain: 'Try again', install: 'Install Tailscale',
  busy: 'Choro Relay is already running in another window. Close it, then open this one again.',
  commands: { move: 'Move a session to another room', rename: 'Rename a session', kick: 'Remove a session', pause: 'Pause the discussion', resume: 'Go on', limit: 'Messages each session may send', review: 'Ask me before each message', auto: 'Deliver without asking', save: 'Keep the messages on this PC, or stop', clear: 'Delete all messages', close: 'Close this room' },
  note: {
    silent: d => `${d.name} read it and did not answer`, late: d => `${d.name} took your message ${d.minutes} minutes ago and has not answered yet. If nothing comes, look at its chat.`,
    notTaken: d => `${d.names.join(', ')} did not take your message. If nothing comes, write "continue" in that chat once.`, cannotWake: d => `Could not wake ${d.name} (${d.why}). Write "continue" in its chat once.`,
    woken: d => `${d.name} can be woken now`, left: d => `${d.name} left`, joined: d => `${d.name} joined`, limit: d => `${d.name} has used its ${d.limit} messages. Write something and it can go on.`,
    saveError: d => `Could not save: ${d.text}`, damaged: () => 'The saved state was damaged, so sessions have to join again.',
  },
};
