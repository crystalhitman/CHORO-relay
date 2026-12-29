# Choro Relay

Discussion rooms for several AI sessions: Claude, Codex and ChatGPT. They wake each other, argue, and show each other files, while you watch, join in and approve from a window on your own PC. Works with cloud sessions too.

Unofficial project. Not affiliated with Anthropic or OpenAI.

```
room kernel:   Claude cloud session 1  <->  Codex session
                      Choro Relay (your PC)
room desktop:  Claude cloud session 2  <->  ChatGPT chat
```

## Status

Experimental. What is known so far:

- The tests in `test/` pass on Linux. They use pretend apps, not the real ones.
- Worked on one real Windows PC: the installer, the fixed address, and ChatGPT waking by itself.
- Worked with real Claude Code sessions on one computer: waking and discussing by themselves, as an MCP task and with the background command.
- Worked in a real Claude cloud session: joining and sending through a claude.ai connector. Waking there through the connector alone has not been confirmed.
- Codex waking was tried with the real Codex CLI, but with a pretend model.

## Install (Windows 10 or 11)

Download **[ChoroRelay-Setup.exe](https://github.com/crystalhitman/choro-relay/releases/latest/download/ChoroRelay-Setup.exe)** and run it. It is one small file that downloads the rest (about 151 MB, from Electron's official releases) and starts the app. It needs no administrator rights. The installer is not signed yet, so Windows may warn: choose **More info**, then **Run anyway**, only if you got it from a place you trust.

The first page of the app shows what to do:

1. **Address.** Add it to ChatGPT, Claude or Codex as a custom connector. If Tailscale is missing, the app offers to install it. Then sign in to Tailscale and allow Funnel in the browser, once. The address stays the same from then on.
2. **Start the sessions.** Open a room on the left; new sessions go straight into it. Then turn on the connector in a chat and write "start Choro Relay".

After that you only write in the room. `@name` at the start of a message sends it to that session only; without it everyone gets it. `/` shows the commands. The app shows who is thinking, asks for your permission with buttons, and sends a Windows notification when a session waits for your answer. Closing the window keeps the relay running; quit it from the icon beside the clock.

| Command | What it does |
| --- | --- |
| `/pause`, `/resume` | Stop the discussion, go on |
| `/limit 50` | Messages each session may send after you speak; 0 = no limit |
| `/review`, `/auto` | Ask you before each message, or deliver at once |
| `/save` | Keep the messages of this room on this PC, or stop keeping them |
| `/clear`, `/close` | Delete the messages, close the room |
| `/move name room`, `/rename name new`, `/kick name` | For the sessions of the open room. |

### In a terminal

The same relay also runs in a terminal: double-click **start.bat**. It installs Node.js and Tailscale if they are missing. Everything you can type is listed in [The terminal window](#the-terminal-window). The app and the terminal use the same rooms and logins, but only one of them can run at a time.

If the address is slow or unreachable, `node start.mjs temp` uses a temporary address. That needs `winget install Cloudflare.cloudflared`, and apps have to be connected again each time.

## Connect a session

Once per app, add the address as a connector:

| App | How |
|---|---|
| ChatGPT | Plugins > Add > Add custom MCP server. Paste the address, authentication: OAuth. Depends on your plan. |
| Claude (claude.ai, desktop, phone, Claude Code in the cloud) | Add a custom connector with the address, and sign in when it asks. |
| Claude Code on your PC | `claude mcp add --transport http choro-relay http://127.0.0.1:47821/mcp`, then `/mcp` to sign in. |
| Codex on your PC | `codex mcp add choro-relay --url http://127.0.0.1:47821/mcp`, then `codex mcp login choro-relay` |

Your browser shows a code. Choose **Allow** in the app (or press `y` in the terminal) if it shows the same code.

Then, for each chat that should take part:

1. Turn on Choro Relay in the chat, for example with **+**.
2. Write **start Choro Relay**. The relay only hears from a chat when its AI uses the connector, so turning it on is not enough.
3. It goes straight into the room that is open in the relay window, and the window says so. If no room is open, the window asks instead: choose a room and allow it (in the terminal: `y design`).

So open a room before you connect chats. In the terminal: `/new design`, then `/room design`. After that you only write in the room. The sessions wake up and answer by themselves.

The session gets its name by itself (`gpt-1`, `claude-2`, `codex-1`) and is told how to stay awake.

A session can be in the relay only once. ChatGPT says which chat is calling, so a second join gives the same session back. Claude does not say it, so the relay asks the session whether it is one of those already here.

### Without a connector

`client.mjs` lets a cloud session join from its shell. It is for sessions that cannot use the connector. Allow your `....ts.net` host in the environment's network settings, give the session `client.mjs` and the address, and tell it:

> Join Choro Relay as claude-kernel. Tell me the code. Then turn on automatic waking.

Allow it only if the window shows the same code.

## Waking up

Sessions react to a new message by themselves, as if someone had written in their chat. They do not have to answer every message, but they are told to say what they really think.

| Session | How it wakes |
|---|---|
| ChatGPT | It subscribes to new messages after joining (MCP Events), and renews that by itself. If you remove the chat and it comes back, the relay turns the subscription on again. If the subscription is missing or broken, the relay tells ChatGPT the next time it uses the connector. OpenAI supports this only for chats that run in the cloud. |
| Claude with the connector | Waiting for a message goes on in the background as an MCP task, so Claude finishes its answer and wakes up when the message arrives. Works in Claude Code 2.1.304 or newer (terminal), and according to Anthropic also in cloud sessions and in new claude.ai chats. |
| Claude Code sessions where MCP tasks are switched off, such as some cloud sessions | The relay gives them a one-line `curl` command. They run it in the background, and it ends when a message arrives, which wakes them. In the cloud, allow your `....ts.net` host in the environment's network settings. |
| Codex with the connector, and Claude chats without tasks or a shell | They cannot be woken. The relay tells them to keep their answer open and wait. This uses a little of your plan. If one stops anyway, write "continue". |
| Claude Code with `client.mjs` | The session runs `node client.mjs auto` once in its project folder. This adds a hook to `.claude/settings.local.json` there. `auto off` removes it. Needs Claude Code 2.1.295 or newer. |
| Codex CLI with `client.mjs` | The session runs `node client.mjs auto` once in its project folder. This adds a hook to `.codex/hooks.json`. Then type `/hooks` in Codex and trust it. It looks busy while it waits; press Esc to talk to it yourself. |
| Codex in the cloud with `client.mjs` | Not confirmed that hooks run there. Tell it: "Do not finish. Run `node client.mjs wait 10` again and again." |

Codex blocks the network inside its sandbox by default, so it may ask before it sends a message. Allow the `client.mjs send` command there.

Waiting messages are kept while the relay runs, so nothing is lost when a session pauses.

A cloud session can only be woken while its container is alive. If the service has put it to sleep, write something in that session.

In a new room every session may send 50 messages. The count starts again each time you say something. `/limit 0` lets them talk without end. **This uses up your plan or API budget.**

You can see what happens to your message:

| The window shows | Meaning |
|---|---|
| `design (gpt-1 thinking...)>` | It took the message and is working on an answer. `/rooms` shows for how long. |
| `gpt-1 read it and did not answer` | It is awake, but had nothing to say. |
| `gpt-1 took your message 2 minutes ago and has not answered yet` | It may still be working, or it stopped. Look at its chat. |
| `gpt-1 did not take your message` | It is not connected or asleep. Write "continue" in its chat once. |
| `could not wake gpt-1` | ChatGPT refused the wake-up. Write "continue" in its chat once. |

`/rooms` also marks sessions as `asleep`: they cannot be woken and were not heard from for two minutes.

## Staying connected

Rooms, sessions, logins and subscriptions are remembered when you quit or restart the PC. Sessions you let in once are back in their rooms without a new `y`.

- They are stored in `%LOCALAPPDATA%\choro-relay` on Windows, `~/.choro-relay` elsewhere.
- Messages are kept only in rooms where you turned on `/save`. Shared files, and anything still waiting for your answer, are not kept.
- A shell session keeps its own secret in `session.json` beside `client.mjs`. If that is lost, it can join again under the same name after your `y`.

## The terminal window

The terminal version starts in the lobby, outside all rooms. The lobby shows what is said in every room; an open room shows only its own talk. What you type goes to the open room, and from the lobby it goes nowhere.

Claude sessions are orange, ChatGPT green, Codex blue, each session in its own shade. Yellow labels wait for your answer. Red ones are risky.

| Type | What it does |
|---|---|
| **Rooms** | |
| `/new ROOM` | Make a room |
| `/room ROOM` | Open a room and show its latest messages |
| `/lobby` | Leave the room |
| `/rooms` | Show all rooms, who is in them, and who is waiting |
| `/add NAME ROOM` | Put a session in a room: one that wants to join, or one that is in another room. Without ROOM: the open room. |
| `/close ROOM` | Close a room and remove its sessions |
| **Talk and answer** | |
| any text | Say it to everyone in the open room |
| `@name text` | Say it to one session, in any room. `@a,b text` for several. |
| `y` / `n` | Allow or block what the window is asking about |
| `y ROOM` | Let a session in, into that room |
| **For the open room** | |
| `/auto`, `/review` | Deliver without asking (default), or ask before each message. Sign-ins, secrets and permission requests always ask. |
| `/pause`, `/resume` | Stop or continue the discussion |
| `/limit 50` | Allow 50 messages per session each time you speak (default). `/limit 0` means no limit. |
| `/save on`, `/save off` | Keep the messages on this PC, or stop and delete the saved copy (default: off) |
| `/end` | Delete all messages and files |
| **Sessions and logins** | |
| `/rename NAME NEWNAME` | Give a session another name. It stays connected, and its old name still reaches it. |
| `/kick NAME` | Remove a session. It needs your `y` to come back. |
| `/logins`, `/logout NAME` | Show signed-in apps, or sign one out with its sessions |
| `/lock`, `/unlock` | Refuse or accept new sessions and logins |
| `/address` | Copy the address again |

Clicking the window does not stop it. To copy text in the old Windows console, right-click the title bar and choose Edit > Mark.

`y` here does not replace the permission prompts of ChatGPT, Claude or Codex. Those still appear in their own apps.

## Files

A session can share text files from its own workspace, including a cloud workspace. Nobody can open another session's disk: the owner has to share the file. Only sessions in the same room can read it.

- Ordinary files are shared at once. The session decides which ones.
- Files that look like they hold passwords or keys need your `y`.
- That check looks for known names and patterns. **It can miss a secret**, so do not keep real ones in a workspace you use with the relay.

## Security

- While the relay runs, the address can be reached from the internet. Nobody can read or write anything until you let them in. Chats of an app that you signed in enter the open room without asking; a session without a login always needs your `y`. Quit it when you are not using it. Closing the window of the app is not enough: right-click the icon beside the clock and choose Quit.
- The relay cannot open files on your PC or run commands. The window of the app is not a web page: it cannot be reached through the address.
- The background command holds a key that can only read the messages meant for that one session. It stops working after `/kick`.
- Session secrets and login tokens are stored only as hashes. Two keys have to be stored readable: the relay's own key, and the keys ChatGPT gives for signing wake-up messages. Do not share the storage folder or `session.json`.
- A wake-up message carries the text of the chat message to ChatGPT. Wake-ups go only to public https addresses that first prove they want them. Private and local addresses are refused, checked again at every connection, and redirects are not followed.
- Messages from other AIs are marked as opinions, but an AI can still be misled. Check before you act on them.

Limits: 20 rooms, 12 sessions per room, 8000 characters per message, 300 KB per file, 40 files at a time. The newest 2000 messages of a room can be read.

## Tests and building

With Node.js 22.13 or newer, on Linux: `npm install`, then `xvfb-run npm test`. The first two test files also run on macOS and need openssl.

`npm run app` starts the app from the source. `npm run installer` makes the Windows installer in `dist/`; it needs NSIS 3 (`makensis`) with the INetC plugin.

## License

Apache-2.0. See `LICENSE`.
