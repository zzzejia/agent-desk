// Starts the program with the computer: launchd on a Mac, a systemd user unit on Linux.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";

const LABEL = "agent-desk";
// launchd and systemd start the program without the terminal's variables, so the ones it reads go into the entry
const PASS = ["AGENT_DESK_HOME", "CLAUDE_CONFIG_DIR", "CODEX_HOME"];
const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

// What would be written and run. Nothing is touched here, so tests can look at it.
export function plan({
  entry,
  node = process.execPath,
  platform = process.platform,
  home = homedir(),
  uid = process.getuid?.(),
  env = process.env,
} = {}) {
  const args = [node, entry, "run"];
  const set = PASS.filter((k) => env[k]);
  if (platform === "darwin") {
    const file = join(home, "Library", "LaunchAgents", `${LABEL}.plist`);
    const vars = set.length ? `\n  <key>EnvironmentVariables</key>\n  <dict>${set.map((k) => `<key>${k}</key><string>${esc(env[k])}</string>`).join("")}</dict>` : "";
    const text = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>${args.map((a) => `<string>${esc(a)}</string>`).join("")}</array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>${vars}
</dict>
</plist>
`;
    const domain = `gui/${uid}`;
    return {
      kind: "launchd",
      file,
      text,
      start: [
        ["launchctl", "bootout", `${domain}/${LABEL}`],
        ["launchctl", "bootstrap", domain, file],
      ],
      stop: [["launchctl", "bootout", `${domain}/${LABEL}`]],
    };
  }
  if (platform === "linux") {
    const file = join(home, ".config", "systemd", "user", `${LABEL}.service`);
    const q = (a) => `"${a.replace(/(["\\])/g, "\\$1")}"`;
    const text = `[Unit]
Description=agent-desk, a phone page for your coding agents

[Service]
ExecStart=${args.map(q).join(" ")}${set.map((k) => `\nEnvironment=${q(`${k}=${env[k]}`)}`).join("")}
Restart=always
RestartSec=10

[Install]
WantedBy=default.target
`;
    return {
      kind: "systemd",
      file,
      text,
      start: [
        ["systemctl", "--user", "daemon-reload"],
        ["systemctl", "--user", "enable", LABEL],
        ["systemctl", "--user", "restart", LABEL],
      ],
      stop: [["systemctl", "--user", "stop", LABEL]],
      remove: [["systemctl", "--user", "disable", "--now", LABEL]],
    };
  }
  return null;
}

const runAll = (cmds) => cmds.map(([c, ...a]) => spawnSync(c, a, { stdio: "ignore" }).status);

// Writes the file and starts it. Returns false when the system refused to start it.
export function install(p) {
  mkdirSync(dirname(p.file), { recursive: true });
  writeFileSync(p.file, p.text);
  let codes = runAll(p.start);
  // launchd can still be tearing the old entry down when `bootstrap` follows `bootout`: try the last step once more
  if (codes[codes.length - 1] !== 0) {
    spawnSync("sleep", ["2"]);
    codes = runAll(p.start.slice(-1));
  }
  return codes[codes.length - 1] === 0;
}
export const stop = (p) => runAll(p.stop);
export function uninstall(p) {
  runAll(p.remove ?? p.stop);
  rmSync(p.file, { force: true });
}
