const INK = "#0b0f18";
const LEASE_MS = 5 * 60 * 1000;
// Rows per page in the full lists, handoffs shown per room on the bridge, and
// the dispatcher's limit of open issues read per repo.
const BROWSE_PAGE = 15, HANDOFFS_PER_ROOM = 5, ISSUES_CAP = 100;
const STALE_MS = 10 * 60 * 1000;
const CLOSED_VISIBLE_MS = 3 * 60 * 60 * 1000;
const NEW_AGENT_MS = 7 * 24 * 60 * 60 * 1000;

// ---------- language ----------
// The page is written in English and speaks Spanish when the station's config
// sets language "es": tr() gives each text in Spanish from ES, and a text
// missing there stays in English rather than break. {name} placeholders take
// the values passed. LANG starts as the language the HTML is written in.
let LANG = "en";
const LANGUAGES = { es: "Español", en: "English" };
function tr(text, vars) {
  let out = LANG === "es" && Object.hasOwn(ES, text) ? ES[text] : text;
  if (vars) out = out.replace(/\{(\w+)\}/g, (m, k) => Object.hasOwn(vars, k) ? String(vars[k]) : m);
  return out;
}
// A table of labels whose texts come out in the station's language when read.
function trTable(table) {
  return new Proxy(table, { get: (o, k) => { const v = o[k]; return typeof v === "string" ? tr(v) : isPlainObject(v) ? trTable(v) : v; } });
}
const locale = () => LANG === "en" ? "en-GB" : "es-ES";
// The texts written in the page's HTML follow the language too.
function applyLanguage() {
  document.documentElement.lang = LANG;
  document.querySelectorAll("[data-tr]").forEach(n => { n.textContent = tr(n.dataset.tr); });
  document.querySelectorAll("[data-tr-title]").forEach(n => { n.title = tr(n.dataset.trTitle); });
  document.querySelectorAll("[data-tr-aria]").forEach(n => { n.setAttribute("aria-label", tr(n.dataset.trAria)); });
  const bridge = document.getElementById("bridge-btn");
  bridge.textContent = bridge.getAttribute("aria-pressed") === "true" ? tr("BRIDGE: ON") : tr("BRIDGE: OFF");
  setMotion(!document.body.classList.contains("no-motion"), false);
  setSound(soundOn, false);
  document.getElementById("legend").replaceChildren();
}

// The station's departments, layout, title and handoff senders live in its own
// database (config/departments), so the same page serves any station. These
// are the empty defaults until that document loads.
let DEPARTMENTS = {};
let LAYOUT = [];
// The shared rooms are on every station: on the deck the layout puts them on,
// or after the decks when it names none. Only offStation takes one away.
const SHARED_ROOMS = ["#canteen", "#hangar"];
let OFF_STATION = new Set();
let COORDINATION = "";
let SENDERS = {};
let REPOS = [];
let rawDepartments = {};
// Whatever the stored document holds, the page only takes what has the right
// shape, so a broken config still draws a station and can be repaired from
// CONFIGURE.
const isPlainObject = v => !!v && typeof v === "object" && !Array.isArray(v);
function applyDepartments(cfg) {
  cfg = isPlainObject(cfg) ? cfg : {};
  rawDepartments = cfg;
  DEPARTMENTS = isPlainObject(cfg.departments) ? Object.fromEntries(Object.entries(cfg.departments).filter(([, room]) => isPlainObject(room))) : {};
  // Stations set up before the canteen took its English key store it under the old one.
  const legacyKey = key => key === "#cantina" ? "#canteen" : key;
  if (Array.isArray(cfg.layout)) cfg = { ...cfg, layout: cfg.layout.map(g => isPlainObject(g) && Array.isArray(g.items) ? { ...g, items: g.items.map(legacyKey) } : g) };
  rawDepartments = cfg;
  OFF_STATION = new Set(Array.isArray(cfg.offStation) ? cfg.offStation.filter(k => SHARED_ROOMS.includes(k)) : []);
  LAYOUT = Array.isArray(cfg.layout)
    ? cfg.layout.filter(g => isPlainObject(g) && Array.isArray(g.items)).map(g => ({ label: String(g.label ?? ""), items: g.items.filter(i => typeof i === "string" && i) }))
    : [];
  COORDINATION = typeof cfg.coordination === "string" ? cfg.coordination : "";
  SENDERS = isPlainObject(cfg.senders) ? cfg.senders : {};
  REPOS = validRepos(cfg.repos);
  const language = cfg.language === "es" ? "es" : "en";
  if (language !== LANG) { LANG = language; applyLanguage(); }
  document.querySelector(".brand h1").textContent = typeof cfg.title === "string" && cfg.title.trim() ? cfg.title : tr("STATION");
  applyTheme();
}
// A folder room (a room whose agents work in a folder with no repo) is stored
// as an entry with `local`, its id, and no remote; the page keeps it in the
// list as a row with an empty remote, so it is a room like any other here.
const FOLDER_ROOM_ID = /^[0-9a-f]{32}$/, FOLDER_ROOM_NAME = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}$/;
const isFolderRoomEntry = r => isPlainObject(r) && typeof r.remote !== "string" && FOLDER_ROOM_ID.test(String(r.local ?? "").toLowerCase()) && typeof r.folder === "string" && FOLDER_ROOM_NAME.test(r.folder);
const validRepos = repos => Array.isArray(repos) ? repos.flatMap(r => isPlainObject(r) && typeof r.remote === "string" && r.remote.trim() ? [r]
  : isFolderRoomEntry(r) ? [{ remote: "", folder: r.folder, local: String(r.local).toLowerCase(), issues: false }] : []) : [];
// A new folder room's id: drawn at random, so only the folder that carries it
// in its mark is that room.
const newFolderRoomId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, "0")).join("");
// The mark a folder room's folder carries, as the plugin reads it. The page
// cannot tell its own address, so its mark names the room alone: its random
// id is enough. The coordination session's mark adds the station's URL.
const MARK_FILE = ".agent-station";
const folderMarkText = id => JSON.stringify({ room: id }, null, 2);
const FLOORS = {
  metal: "repeating-linear-gradient(90deg,#3a4356 0 30px,#141924 30px 32px)",
  clinic: "repeating-linear-gradient(90deg,#8b97a3 0 14px,#6f7b86 14px 16px)",
  carpet: "repeating-linear-gradient(90deg,#3d3f6b 0 3px,#4a4d80 3px 4px)",
  carpet2: "repeating-linear-gradient(90deg,#4b3d5c 0 3px,#5b4a70 3px 4px)",
  darkwood: "repeating-linear-gradient(90deg,#5a3f2c 0 26px,#43301f 26px 28px)",
  planks: "repeating-linear-gradient(90deg,#7a5a3c 0 26px,#5e432c 26px 28px)",
  grate: "repeating-linear-gradient(90deg,#3c4046 0 4px,#2a2d32 4px 6px)",
};

// ---------- sprites (pixel maps from the Claude Design proposal) ----------
const STAND = ["......AA......", "......GG......", "...KKKKKKKK...", "...KLLLLLLK...", "...KCVVVVCK...", "...KCVVVVCK...", "...KCCCCCCK...", "....KKKKKK....", ".....KGGK.....", "..KKKKKKKKKK..", ".KCKLLLLLLKCK.", ".KCKCCCCCCKCK.", ".KCKCCSSCCKCK.", ".KCKDCCCCDKCK.", ".KGKKKKKKKKGK.", "....KGK.KGK...", "....KGK.KGK...", "...KKKK.KKKK.."];
const RAISE = ["......AA...KKK", "......GG...KGK", "...KKKKKKKKKCK", "...KLLLLLLKKCK", "...KCVVVVCKKCK", "...KCVVVVCKKCK", "...KCCCCCCKKCK", "....KKKKKK.KCK", ".....KGGK..KCK", "..KKKKKKKKKKCK", ".KCKLLLLLLKKK.", ".KCKCCCCCCK...", ".KCKCCSSCCK...", ".KCKDCCCCDK...", ".KGKKKKKKKK...", "....KGK.KGK...", "....KGK.KGK...", "...KKKK.KKKK.."];
// Waiting, the raised arm waves: the same arm two rows lower.
const waveOf = rows => rows.map((r, i) => i > 10 ? r : r.slice(0, 11) + (i < 2 ? "..." : rows[i - 2].slice(11)));
const ENVELOPE = ["KKKKKKKKK", "KWWWWWWWK", "KWKWWWKWK", "KWWKWKWWK", "KWWWKWWWK", "KKKKKKKKK"];
const STEP = STAND.slice(0, 15).concat(["...KGK...KGK..", "..KGK.....KGK.", "..KKK.....KKK."]);
const POD = (() => { const r = ["K".repeat(18), "K" + "H".repeat(16) + "K"]; for (let i = 0; i < 18; i++) r.push("KH" + "I".repeat(14) + "HK"); r.push("K" + "H".repeat(16) + "K", "KHH" + "E".repeat(12) + "HHK", "K".repeat(18)); return r; })();
const STOOL = ["KKKKKKKK", "KGGGGGGK", "KKKKKKKK", "...KK...", "...KK...", "..KKKK.."];
const DRONE = ["...KKK...", ".KKCCCKK.", "KCCVVVCCK", ".KKCCCKK.", "..K...K.."];
const CAPV = [".KKK.", "KGGGK", "KCCCK", "KCCCK", "KCCCK", "KCCCK", "KCCCK", "KGGGK", ".KKK."];
const CAPH = CAPV[0].split("").map((_, x) => CAPV.map(r => r[x]).join(""));
// The coordinator's support robot: a dome head with two eyes, a chest light,
// arms (a wrench in one hand) and a thruster beneath, so it reads as a helper.
const HELPER = [
  ".....KK.......",
  "....KAAK......",
  "...KKKKKK.....",
  "..KLLLLLLK....",
  ".KLVVLLVVLK...",
  ".KCVVCCVVCK...",
  ".KCCCCCCCCK...",
  "KKKKKKKKKKKK..",
  "KGKCCCCCCKGK..",
  "KGKCCSSCCKGKYY",
  "KGKCCSSCCKGYKY",
  "KGKDDDDDDKGKYY",
  ".K.KDDDDK.K...",
  "...KKGGKK.....",
  "....KGGK......",
];
const pad = (rows, w) => rows.map(r => r.padEnd(w, "."));
// Seated, the head is as wide as standing (columns 3 to 10), so a robot looks
// the same size at its desk and on its feet.
const TYPE = pad(["......AA", "......GG", "...KKKKKKKK", "...KLLLLLLK", "...KCCCVVVK", "...KCCCVVVK", "...KCCCCCCK", "....KKKKKK", ".....KGGK", "..KKKKKKKK", ".KCLLLLLLCK", ".KCCCCCCKKKKK", ".KCCSCCKCCCCCK", ".KDCCCCCKKKKGK", ".KKKKKKKKK", ".KGGGGGGGGGK", ".KKKKKKKKGGK", ".........KKK"], 14);
const TYPE_B = TYPE.slice(0, 12).concat([".KCCSCCKCCCCK.", ".KDCCCCCKKKGK."], TYPE.slice(14));
// Typing is three frames: hand on the keys, pulled back, lifted.
const TYPE_C = TYPE.slice(0, 11).concat([".KCCCCCCKKKKKK", ".KCCSCCKCCCCGK", ".KDCCCCCKKKK.."], TYPE.slice(14));
// Thinking, the robot now and then turns its head from the screen to the room.
const GLANCE = TYPE.map((r, i) => i === 4 || i === 5 ? "...KCVVVVCK".padEnd(14, ".") : r);
const SLUMP_P = [".............."].concat(TYPE.slice(0, 8), TYPE.slice(9));
const MON = ["KKKKKKKKKKKK", "KSSSSSSSSSSK", "KSWWSSWSSSSK", "KSSSSSSSSSSK", "KSWSSWWWSSSK", "KSSSSSSSSSSK", "KSWWWSSSSSSK", "KKKKKKKKKKKK", ".....KK.....", "...KKKKKK..."];
const DESK = ["K".repeat(20), "K" + "T".repeat(18) + "K", "K" + "D".repeat(18) + "K", ".KD" + ".".repeat(14) + "DK.", ".KD" + ".".repeat(14) + "DK."];
const KB = ["KWKWKWK"];
// Reading: the visor sweeps left and right over the screen.
const READ_B = TYPE.map((r, i) => i === 4 || i === 5 ? "...KCCVVVCK".padEnd(14, ".") : r);
const TERM = ["GG.GGGG...", "..........", "GGG.GG....", "..........", "G.GGGGG...", "GG........"];
const GLOBE = ["..BB..", ".BGGB.", "BGGBBB", "BBBGGB", ".BGGB.", "..BB.."];
const GLOBE_B = ["..BB..", ".BBGG.", "BBGGBB", "BGGBBB", ".BBGB.", "..BB.."];
const LENS = [".WWW...", "WGGGW..", "WGGGW..", "WGGGW..", ".WWWW..", "....WW.", ".....WW"];
// Which kind of work a tool is: it sets the robot's pose and the label over it.
const TOOL_FAMILY = { Read: "read", Grep: "read", Glob: "read", LS: "read", Edit: "edit", Write: "edit", MultiEdit: "edit", NotebookEdit: "edit",
  Bash: "shell", PowerShell: "shell", Monitor: "shell", WebFetch: "web", WebSearch: "web", Agent: "delegate", Task: "delegate", SendMessage: "delegate", Workflow: "delegate" };
const FAMILY_LABEL = trTable({ think: "Thinking…", read: "Reading", edit: "Editing", shell: "Terminal", web: "Browsing", delegate: "Delegating", work: "Working" });
function toolFamily(tool) {
  if (!tool) return "think";
  if (Object.hasOwn(TOOL_FAMILY, tool)) return TOOL_FAMILY[tool];
  return /^mcp__(Claude_Browser|claude-in-chrome)__/.test(tool) ? "web" : "work";
}
const SLEEP_AFTER_MS = 5 * 60 * 1000;
const zzz = () => el("span", { class: "zzz", "aria-hidden": "true" }, el("i", { text: "z" }), el("i", { text: "z" }), el("i", { text: "Z" }));
const DRONE_PAL = { K: INK, C: "#b7c0ce", V: "#7fe9fb", G: "#5d6679" };
const POD_PAL = { K: INK, H: "#3a4458", I: "#141a26", E: "#245a40" };
const STOOL_PAL = { K: INK, G: "#3a4256" };
const capPal = c => ({ K: INK, G: "#8b95a8", C: c });
const consPal = m => Object.assign({ K: INK, G: "#5d6679", T: "#5a647b", D: "#363e51" },
  m === "work" ? { S: "#1f8ea3", W: "#bff6ff" } : m === "wait" ? { S: "#2a2010", W: "#ffb43a" } : { S: "#10151f", W: "#161c28" });

// Furniture: built from repeated rows so each map stays short and exact.
const box = (w, h, edge, fill) => [edge.repeat(w)].concat(Array.from({ length: h - 2 }, () => edge + fill.repeat(w - 2) + edge), [edge.repeat(w)]);
const FURN = {
  rack: { rows: (() => { const r = ["K".repeat(12)]; for (let i = 0; i < 6; i++) r.push("KHHHHHHH" + (i % 3 === 1 ? "Y" : "G") + "HHK", "K" + "B".repeat(10) + "K"); r.push("K".repeat(12)); return r; })(), pal: { K: INK, H: "#2c3447", B: "#141922", G: "#5fd69a", Y: "#ffb43a" } },
  shelf: { rows: (() => { const books = ["RRBBGGWWYYPP", "BBWWRRCCGGYY", "GGYYPPBBRRWW"]; const r = ["F".repeat(14)]; books.forEach(b => { for (let i = 0; i < 5; i++) r.push("F" + b + "F"); r.push("F".repeat(14)); }); return r; })(), pal: { F: "#5e432c", R: "#993C1D", B: "#185FA5", G: "#3B6D11", W: "#e9e3d3", Y: "#854F0B", P: "#534AB7", C: "#993556" } },
  filing: { rows: (() => { const r = ["K".repeat(12)]; for (let i = 0; i < 3; i++) r.push("K" + "M".repeat(10) + "K", "KMMMMHHMMMMK", "K" + "M".repeat(10) + "K", "K" + "D".repeat(10) + "K"); r.push("K".repeat(12)); return r; })(), pal: { K: INK, M: "#5a6888", H: "#c9ced8", D: "#46526f" } },
  plant: { rows: ["...GG.....", "..GLLG.G..", ".GLGGLGLG.", "GLGGLGGLG.", ".GGLGGLG..", "..GGGGG...", "..KPPPPK..", "..KPPPPK..", "...KPPK...", "...KKKK..."], pal: { G: "#3B6D11", L: "#639922", K: INK, P: "#8a6446" } },
  board: { rows: (() => { const r = ["K".repeat(24), "KTTTTTTTTTTTTTTTTTTTTTTK"]; for (let i = 0; i < 3; i++) { r.push("KPPPPPPPPPPPPPPPPPPPPPPK"); r.push("KP" + (i === 1 ? "cccPcccPAAAPcccPcccPP" : "cccPcccPcccPcccPcccPP") + "K"); r.push("KP" + (i === 1 ? "cccPcccPAAAPcccPcccPP" : "cccPcccPcccPcccPcccPP") + "K"); } r.push("KPPPPPPPPPPPPPPPPPPPPPPK", "K".repeat(24)); return r; })(), pal: { K: INK, T: "#0F6E56", P: "#e9e3d3", c: "#9FE1CB", A: "#ffb43a" } },
  chart: { rows: (() => { const H = 16, cols = [5, 9, 13, 7, 11, 14]; const r = ["K".repeat(28)]; for (let y = 0; y < H; y++) { let row = "K"; cols.forEach((c, i) => { const on = H - y <= c; row += (on ? (i % 2 ? "G" : "B") : "S").repeat(3) + "S"; }); r.push(row.padEnd(27, "S") + "K"); } r.push("K".repeat(28), "...........KKKKKK..........."); return r; })(), pal: { K: INK, S: "#0b1018", B: "#378ADD", G: "#5DCAA5" } },
  mailbox: { rows: (() => { const r = ["KKKKKKKKKKKK", "KMMMMMMMMMMK", "KMKKKKKKKKMK", "KMKWWWWWWKMK", "KMKWLLLLWKMK", "KMKKKKKKKKMK", "KMMMMMMMMMMK"]; for (let i = 0; i < 12; i++) r.push("KMMMMMMMMMMK"); r.push("KKKKKKKKKKKK"); return r; })(), pal: { K: INK, M: "#2c3447", W: "#e9e3d3", L: "#c9c3b4" } },
  whiteboard: { rows: (() => { const r = ["K".repeat(28)]; const lines = ["", "WLLLLLLLLLLLLLLLLW", "", "WLLLLLLLLLLLLLLLLLLLLLW", "", "WLLLLLLLLLLW", ""]; for (let i = 0; i < 12; i++) { const t = lines[i % lines.length]; r.push("K" + (t ? ("WW" + t.slice(1)).padEnd(26, "W") : "W".repeat(26)) + "K"); } r.push("K".repeat(28), "...KK..................KK...", "...KK..................KK..."); return r; })(), pal: { K: INK, W: "#e9e3d3", L: "#5f6b80" } },
  easel: { rows: ["KKKKKKKKKKKK", "KWWWWWWWWWWK", "KWOOOWWWWWWK", "KWOOOWWBBBWK", "KWWWWWWBBBWK", "KWWWWWWWWWWK", "KKKKKKKKKKKK", "...K....K...", "..K......K..", "..K......K..", ".K........K.", ".K........K.", "K..........K"], pal: { K: "#5e432c", W: "#e9e3d3", O: "#D85A30", B: "#378ADD" } },
  sofa: { rows: ["..PPPPPPPPPPPPPPPPPP..", "..PPPPPPPPPPPPPPPPPP..", "QQPPPPPPPPPPPPPPPPPPQQ", "QQLLLLLLLLLPLLLLLLLLQQ", "QQLLLLLLLLLPLLLLLLLLQQ", "QQQQQQQQQQQQQQQQQQQQQQ", ".KK................KK."], pal: { P: "#7F77DD", Q: "#534AB7", L: "#AFA9EC", K: "#26215C" } },
  vending: { rows: (() => { const r = ["R".repeat(12), "RKKKKKKKKKKR"]; ["YYCCBB", "GGPPYY", "BBGGCC"].forEach(p => { r.push("RK" + p.split("").join("") + "KKR".slice(0, 0) + "KKR".slice(1)); r.push("RK" + p + "KKR".slice(1)); r.push("RKKKKKKKKKKR"); }); r.push("RKSSSSSSSSKR", "RKKKKKKKKKKR"); for (let i = 0; i < 3; i++) r.push("RRRDDDDDDRRR"); r.push("R".repeat(12)); return r.map(x => x.padEnd(12, "R").slice(0, 12)); })(), pal: { R: "#A32D2D", K: INK, Y: "#EF9F27", C: "#5DCAA5", B: "#85B7EB", G: "#97C459", P: "#ED93B1", S: "#232c3d", D: "#501313" } },
  crate: { rows: box(12, 10, "W", "w").map((r, y) => y === 4 || y === 5 ? "W" + "W".repeat(10) + "W" : r), pal: { W: "#8a6446", w: "#6b4c35" } },
  ladder: { rows: Array.from({ length: 30 }, (_, y) => y % 6 === 2 ? "LLLLLLL" : "L.....L"), pal: { L: "#8a93a8" } },
  table: { rows: [".....WW.......", "....WWWW......", "KKKKKKKKKKKKKK", "KTTTTTTTTTTTTK", ".KD........DK.", ".KD........DK.", ".KD........DK."], pal: { W: "#e9e3d3", K: INK, T: "#8a6446", D: "#5e432c" } },
  pad: { rows: ["..KKKKKKKKKKKKKK..", ".KMMMMMMMMMMMMMMK.", "KMCCCCCCCCCCCCCCMK", "KKKKKKKKKKKKKKKKKK"], pal: { K: INK, M: "#5a6888", C: "#5DCAA5" } },
  // A bar counter with a coffee machine, cups and a mug on top.
  counter: { rows: ["..KKKKKK", "..KMMMMK", "..KMRRMK..WW", "..KMMMMK..WW...CC", "..KMSSMK..WW...CC", "KKKKKKKKKKKKKKKKKKKKKK", "KTTTTTTTTTTTTTTTTTTTTK", "KDDDDDDDDDDDDDDDDDDDDK", "KDPPPPPDDDPPPPPDDDPPDK", "KDPPPPPDDDPPPPPDDDPPDK", "KDDDDDDDDDDDDDDDDDDDDK", "KDDDDDDDDDDDDDDDDDDDDK", "KKKKKKKKKKKKKKKKKKKKKK"].map(r => r.padEnd(22, ".")), pal: { K: INK, M: "#5a6888", R: "#e0564f", S: "#c9ced8", W: "#e9e3d3", C: "#ffb43a", T: "#a8774f", D: "#6b4c35", P: "#5e432c" } },
  barstool: { rows: ["KKKKKK", "KRRRRK", "KKKKKK", "..KK..", "..KK..", "..KK..", ".KKKK."], pal: { K: INK, R: "#993C1D" } },
  menu: { rows: ["KKKKKKKKKKKK", "KGGGGGGGGGGK", "KGWWWGGWWGGK", "KGGGGGGGGGGK", "KGWWGWWWWGGK", "KGGGGGGGGGGK", "KGWWWWGWWGGK", "KGGGGGGGGGGK", "KKKKKKKKKKKK", "..K......K..", "..K......K..", ".K........K."], pal: { K: "#5e432c", G: "#1f3a2c", W: "#e9e3d3" } },
};

const MODEL_FAMILY_COLORS = { Opus: "#d6cfbd", Fable: "#9581c2", Sonnet: "#c27b5d", Haiku: "#7fae8c" };
const hex2 = x => { const n = parseInt(x.slice(1), 16); return [n >> 16, (n >> 8) & 255, n & 255]; };
const hexOf = (r, g, b) => "#" + [r, g, b].map(v => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0")).join("");
const shade = (c, f) => { const [r, g, b] = hex2(c), t = f < 0 ? 0 : 255, p = Math.abs(f); return hexOf(r + (t - r) * p, g + (t - g) * p, b + (t - b) * p); };
const hsl = (H, s, l) => { s /= 100; l /= 100; const k = n => (n + H / 30) % 12, a = s * Math.min(l, 1 - l), f = n => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1))); return hexOf(255 * f(0), 255 * f(8), 255 * f(4)); };
function modelFamily(id) { const m = String(id || "").match(/^claude-([a-z]+)/); return m ? m[1][0].toUpperCase() + m[1].slice(1) : (id ? String(id) : "—"); }
function modelLabel(id) {
  const m = String(id || "").match(/^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/);
  if (!m) return id ? String(id) : "—";
  const fam = m[1][0].toUpperCase() + m[1].slice(1);
  return m[3] ? `${fam} ${m[2]}.${m[3]}` : `${fam} ${m[2]}`;
}
// A family not in the table gets a color derived from its name, so a new model needs no change.
function modelColor(id) { const fam = modelFamily(id); if (MODEL_FAMILY_COLORS[fam]) return MODEL_FAMILY_COLORS[fam]; let x = 7; for (const ch of fam) x = (x * 31 + ch.charCodeAt(0)) % 360; return hsl(x, 32, 62); }
const robotPal = (c, st) => {
  const off = st === "offline";
  return { K: INK, C: off ? shade(c, -.3) : c, L: off ? shade(c, -.1) : shade(c, .35), D: shade(c, off ? -.5 : -.32), G: "#5d6679",
    V: off ? "#05070b" : st === "standby" ? "#2f5a66" : "#7fe9fb", A: st === "waiting" ? "#ffb43a" : "#5d6679",
    S: { working: "#7fe9fb", waiting: "#ffb43a", standby: "#6fcf97" }[st] || "#1a1f2b",
    W: off ? "#3a4256" : "#9aa6b8", F: off ? "#3a2a10" : "#ffb43a" };
};

const SVGNS = "http://www.w3.org/2000/svg";
function spr(rows, pal, u, style) {
  const w = rows[0].length, H = rows.length;
  const svg = document.createElementNS(SVGNS, "svg");
  svg.setAttribute("width", w * u); svg.setAttribute("height", H * u);
  svg.setAttribute("viewBox", `0 0 ${w} ${H}`); svg.setAttribute("shape-rendering", "crispEdges"); svg.setAttribute("aria-hidden", "true");
  svg.style.display = "block"; Object.assign(svg.style, style || {});
  rows.forEach((row, y) => { let x = 0; while (x < w) { const c = row[x]; if (!pal[c]) { x++; continue; } let e = x; while (e < w && row[e] === c) e++; const r = document.createElementNS(SVGNS, "rect"); r.setAttribute("x", x); r.setAttribute("y", y); r.setAttribute("width", e - x); r.setAttribute("height", 1); r.setAttribute("fill", pal[c]); svg.appendChild(r); x = e; } });
  return svg;
}
function el(tag, props, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === "style") for (const [prop, value] of Object.entries(v)) { if (prop.startsWith("--")) n.style.setProperty(prop, value); else n.style[prop] = value; }
    else if (k === "text") n.textContent = v;
    else if (k.startsWith("on")) n.addEventListener(k.slice(2).toLowerCase(), v);
    else n.setAttribute(k, v === true ? "" : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) n.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  // Anything that acts as a button without being one answers Enter and Space too.
  if (props?.role === "button" && tag !== "button" && props.onclick) {
    n.addEventListener("keydown", e => { if ((e.key === "Enter" || e.key === " ") && e.target === n) { e.preventDefault(); n.click(); } });
  }
  return n;
}
const at = (x, y, u, child, extra) => el("div", { style: Object.assign({ position: "absolute", left: x * u + "px", top: y * u + "px" }, extra) }, child);
const bar = (x, y, w, hh, c, u, anim) => at(x, y, u, el("div", { style: { width: w * u + "px", height: hh * u + "px", background: c, animation: anim || "none" } }));

function station(s, u) {
  const st = s.vstate, k = [], bot = [];
  const parts = (kind, rows, x, y, dy) => robotParts(s, st, kind, rows, x, y, u, dy);
  // An extra frame drawn over the robot, shown for its share of a loop.
  const frame = (kind, rows, x, y, anim) => at(x, y, u, el("div", { style: { animation: anim } }, robotParts(s, st, kind, rows, 0, 0, u)));
  const blinkAt = (x, y, w) => bar(x, y, w, 2, "#0b1018", u, "visorblink 5s steps(1) infinite");
  const cons = m => [at(13, 25, u, spr(DESK, consPal(m), u)), at(13, 24, u, spr(KB, { K: INK, W: m === "work" ? "#8b95a8" : "#3a4256" }, u)), at(21, 14, u, spr(MON, consPal(m), u))];
  const deskShadow = () => [shadow(1.5, 29.6, 10, u), shadow(13, 29.6, 20, u)];
  if (st === "standby" && s.away) {
    k.push(shadow(.5, 30.4, 17, u), at(0, 7, u, spr(POD, POD_PAL, u)), bar(3, 28, 12, 1, "#5fd69a", u, "blink 2.4s steps(2) infinite"),
      shadow(18, 29.6, 15, u), at(18, 25, u, spr(DESK.map(r => r.slice(0, 15)), consPal("off"), u)), at(21, 14, u, spr(MON, consPal("off"), u)));
  } else if (st === "standby") {
    k.push(shadow(.5, 30.4, 17, u), at(0, 7, u, spr(POD, POD_PAL, u)), bar(3, 28, 12, 1, "#5fd69a", u, "blink 2.4s steps(2) infinite"),
      shadow(18, 29.6, 15, u), at(18, 25, u, spr(DESK.map(r => r.slice(0, 15)), consPal("off"), u)), at(21, 14, u, spr(MON, consPal("off"), u)));
    bot.push(...parts("front", STAND, 2, 9), scanner(7, 13, u, (-hashOf(s.sessionId || "") * 4.5).toFixed(2) + "s"),
      at(2, 9, u, el("div", { style: { width: 14 * u + "px", height: 18 * u + "px", background: `linear-gradient(90deg,rgba(160,210,235,.16) 0 ${2 * u}px,rgba(140,200,230,.06) ${2 * u}px)` } })));
    if (s.lastEventAt && Date.now() - s.lastEventAt > SLEEP_AFTER_MS) k.push(at(12, 8, u, zzz()));
  } else if (st === "closed") {
    k.push(shadow(2.5, 29.6, 9, u), shadow(13, 29.6, 20, u), at(3, 25, u, spr(STOOL, STOOL_PAL, u)), ...cons("off"));
  } else if (st === "waiting") {
    // A permission prompt is an amber "!"; a question to you, a softer lilac "?".
    const isQuestion = s.waitKind === "question", c = isQuestion ? "201,167,255" : "255,180,58", beat = isQuestion ? "pulse 1.4s steps(2) infinite" : "pulse .9s steps(2) infinite";
    k.push(shadow(13, 29.6, 20, u), ...cons("wait"));
    bot.push(shadow(2, 29.6, 11, u), frame("front", RAISE, 1, 12, "flip2 .6s steps(1) infinite"), frame("front", waveOf(RAISE), 1, 12, "flip2 .6s steps(1) -.3s infinite"), blinkAt(6, 16, 4),
      at(10, 2, u, el("div", { style: { width: 5 * u + "px", height: 6 * u + "px", background: `rgb(${c})`, color: "#1a1205", font: `${5 * u}px/1 Silkscreen,monospace`, display: "flex", alignItems: "center", justifyContent: "center", boxShadow: `0 0 0 ${Math.max(1, u / 2)}px ${INK}`, animation: beat }, text: isQuestion ? "?" : "!" })),
      at(6, 9.5, u, el("div", { style: { width: 6 * u + "px", height: 6 * u + "px", borderRadius: "50%", background: `radial-gradient(circle,rgba(${c},.9) 0,rgba(${c},.3) 40%,rgba(${c},0) 70%)`, animation: beat } })));
  } else if (st === "offline") {
    k.push(...deskShadow(), at(2, 25, u, spr(STOOL, STOOL_PAL, u)), ...cons("off"), bar(1, 17, 1, 9, "#3a4256", u), bar(0, 26, 2, 1, "#3a4256", u),
      ...parts("side", SLUMP_P, 2, 11, 1),
      at(9, 6, u, el("div", { style: { color: "#e0564f", font: `${4 * u}px/1 Silkscreen,monospace` }, text: "z" })),
      at(12, 2, u, el("div", { style: { color: "#e0564f", font: `${5 * u}px/1 Silkscreen,monospace`, animation: "blink 2s steps(2) infinite" }, text: "z" })));
  } else {
    const fam = toolFamily(s.tool), isTyping = fam === "edit" || fam === "shell" || fam === "work";
    k.push(...deskShadow(), at(2, 25, u, spr(STOOL, STOOL_PAL, u)), ...cons("work"),
      bar(1, 16, 2, 1, "#2a8fa3", u), bar(1, 16, 1, 13, "#2a8fa3", u), bar(1, 29, 14, 1, "#2a8fa3", u), bar(1, 18, 1, 2, "#bff6ff", u, "blink .6s steps(2) infinite"));
    // Typing is three whole frames taking turns, a third of the loop each; the other poses
    // draw the base and only the changed frame on top (it covers every pixel that differs).
    if (isTyping) {
      bot.push(frame("side", TYPE, 2, 11, "frame3 .45s steps(1) infinite"), frame("side", TYPE_B, 2, 11, "frame3 .45s steps(1) -.3s infinite"), frame("side", TYPE_C, 2, 11, "frame3 .45s steps(1) -.15s infinite"));
      k.push(bar(15, 24, 1, 1, "#e9fdff", u, "blink .3s steps(2) infinite"), bar(17, 24, 1, 1, "#e9fdff", u, "blink .45s steps(2) infinite"));
    } else bot.push(...parts("side", TYPE, 2, 11));
    if (fam === "read") bot.push(frame("side", READ_B, 2, 11, "flip2 1.4s steps(1) infinite"));
    if (fam === "think") bot.push(frame("side", GLANCE, 2, 11, "glance 4s steps(1) infinite"));
    if (fam !== "read") bot.push(blinkAt(9, 15, 3));
    k.push(...workFx(fam, u));
    bot.push(...robotFx(fam, u));
  }
  // Each drone is a subagent the session launched; it carries the subagent's name.
  (s.drones || []).forEach((d, i) => k.push(at(16 + i * 9, 1 + (i % 2) * 4, u, el("div", { class: "drone", title: tr("Subagent {name}, launched by this session", { name: d }), style: { animation: `bob ${1.6 + i * .4}s steps(3) infinite` } }, spr(DRONE, DRONE_PAL, u), u >= 2 ? el("span", { class: "drone-tag", text: d }) : null))));
  // The robot itself is one layer, hidden while it walks in to its desk.
  if (bot.length) k.push(el("div", { class: "bot", style: { "--u": u + "px" } }, bot));
  const root = el("div", { style: { position: "relative", width: 34 * u + "px", height: 30 * u + "px", flex: "none" } }, k);
  // Each robot runs its loops out of step with the others, so a room never blinks in unison.
  if (s.sessionId) desync(root, hashOf(s.sessionId) * 3);
  return root;
}
// Shifts every loop under a node by the same amount, keeping each loop's own offset.
function desync(node, seconds) {
  node.querySelectorAll("*").forEach(n => {
    if (!n.style?.animationName && !n.style?.animation) return;
    n.style.animationDelay = `${((parseFloat(n.style.animationDelay) || 0) - seconds).toFixed(2)}s`;
  });
}
// A light that sweeps a standing robot's visor (4 pixels wide) and back, then rests.
const scanner = (x, y, u, delay) => at(x, y, u, el("div", { class: "scan", style: { "--u": u + "px", width: u + "px", height: 2 * u + "px", background: "#e9fdff", animationDelay: delay || "0s" } }));
// A soft pixel shadow on the floor.
const shadow = (x, y, w, u) => at(x, y, u, el("div", { class: "shadow", style: { width: w * u + "px", height: Math.max(2, Math.round(1.2 * u)) + "px" } }));
// What floats on the robot itself: a thought, or the signal it sends a subagent.
function robotFx(fam, u) {
  const ring = delay => at(6.5, 11, u, el("div", { class: "ping", style: { width: 6 * u + "px", height: 6 * u + "px", borderWidth: Math.max(1, Math.round(u / 2)) + "px", animationDelay: delay } }));
  if (fam === "delegate") return [ring("0s"), ring("-.6s")];
  const dot = delay => el("i", { style: { width: u + "px", height: u + "px", animationDelay: delay } });
  if (fam === "think") return [at(7, 4, u, el("div", { class: "think", style: { gap: u + "px", padding: `${u}px ${u}px` } }, dot("0s"), dot("-.8s"), dot("-.4s")))];
  return [];
}
// The screen and what floats around a working robot, by the kind of work.
function workFx(fam, u) {
  const screen = (child, bg) => at(22, 15, u, el("div", { style: { position: "relative", width: 10 * u + "px", height: 6 * u + "px", background: bg || "transparent", overflow: "hidden" } }, child));
  if (fam === "read") return [
    screen(el("div", { style: { "--u": u + "px", position: "absolute", inset: 0, background: `repeating-linear-gradient(180deg,#bff6ff 0 ${u}px,transparent ${u}px ${3 * u}px)`, backgroundSize: `${7 * u}px ${3 * u}px`, backgroundRepeat: "repeat-y", backgroundPositionX: `${u}px`, animation: "scrollscreen .9s steps(3) infinite" } }), "#1f8ea3"),
    at(27, 8, u, el("div", { style: { animation: "bob 1.6s steps(3) infinite" } }, spr(LENS, { W: "#e9fdff", G: "#2a8fa3" }, u)))];
  if (fam === "shell") return [
    screen(spr(TERM, { G: "#5fd69a" }, u), "#0b1018"),
    bar(24, 20, 2, 1, "#5fd69a", u, "blink .5s steps(2) infinite")];
  if (fam === "web") return [
    screen(at(2, 0, u, el("div", {}, spr(GLOBE, { B: "#378ADD", G: "#5DCAA5" }, u), at(0, 0, u, el("div", { style: { animation: "blink .8s steps(2) infinite" } }, spr(GLOBE_B, { B: "#378ADD", G: "#5DCAA5" }, u))))), "#10151f"),
    bar(33, 12, 1, 1, "#e9fdff", u, "blink .7s steps(2) infinite"), bar(19, 11, 1, 1, "#e9fdff", u, "blink 1.1s steps(2) infinite")];
  if (fam === "delegate" || fam === "think") return [];
  const fx = [bar(29, 20, 2, 1, "#e9fdff", u, "blink .9s steps(2) infinite")];
  if (fam === "edit") [-4, 1, 5].forEach((dx, i) => fx.push(at(15 + i * 2, 23, u, el("i", { class: "fx-spark", style: { width: u + "px", height: u + "px", "--dx": dx * u / 3 + "px", animationDelay: `${i * .2}s` } }))));
  return fx;
}
const furn = (name, u) => Object.hasOwn(FURN, name) ? spr(FURN[name].rows, FURN[name].pal, u) : null;
function starsSvg(w, h, seed, n) {
  let x = seed; const rnd = () => (x = (x * 16807) % 2147483647) / 2147483647;
  const svg = document.createElementNS(SVGNS, "svg");
  svg.setAttribute("viewBox", `0 0 ${w} ${h}`); svg.setAttribute("preserveAspectRatio", "xMidYMid slice"); svg.setAttribute("aria-hidden", "true");
  Object.assign(svg.style, { position: "absolute", inset: 0, width: "100%", height: "100%" });
  for (let i = 0; i < n; i++) { const big = rnd() < .1, r = document.createElementNS(SVGNS, "rect"); r.setAttribute("x", Math.floor(rnd() * w)); r.setAttribute("y", Math.floor(rnd() * h)); r.setAttribute("width", big ? 2 : 1); r.setAttribute("height", big ? 2 : 1); r.setAttribute("fill", rnd() < .2 ? "#9fb4d6" : "#c9d3e3"); r.setAttribute("opacity", (.3 + rnd() * .6).toFixed(2)); if (big) r.style.animation = `blink ${(1.5 + rnd() * 3).toFixed(1)}s steps(2) ${(-rnd() * 3).toFixed(1)}s infinite`; svg.appendChild(r); }
  return svg;
}

// ---------- personality ----------
// Every robot gets a name, a look and a character derived from its session, so
// they stay the same for the life of the session and need no storage. Chassis
// color (model), pose and visor (state) keep their meaning: personality only
// adds an antenna, a paint stripe and the department's accessory.
const ROBOT_NAMES = ["Daneel", "Giskard", "Robbie", "Speedy", "Cutie", "Herbie", "Andrew", "Elvex", "Jander", "Lenny", "Tony", "Dave", "Sammy", "Jane", "Emma", "Al", "Brackenridge", "Zee"];
const STRIPES = ["#e0564f", "#ffb43a", "#6fe3f5", "#7fd6a0", "#c792ea", "#f28fb1", "#f2c14e", "#8ea2ff"];
const accessoryOf = folder => deptOf(folder).accessory || null;
const HATS = new Set(["cap", "mortar", "beret"]);
function personality(s) {
  if (!s || !s.sessionId) return null;
  const pick = (salt, n) => Math.floor(hashOf(s.sessionId + salt) * n) % n;
  const accessory = accessoryOf(s.folder);
  return {
    name: `${ROBOT_NAMES[pick("n", ROBOT_NAMES.length)]}-${10 + pick("s", 89)}`,
    antenna: HATS.has(accessory) ? 3 : ANTENNA_INDEX[deptOf(s.folder).antenna] ?? pick("a", 3),
    body: deptOf(s.folder).body,
    stripe: STRIPES[pick("c", STRIPES.length)],
    accessory,
    accent: deptOf(s.folder).accent || "#9aa6b8",
    speedMul: 0.6 + hashOf(s.sessionId + "v") * 0.8,
    pauseMul: 0.5 + hashOf(s.sessionId + "p") * 1.3,
    social: hashOf(s.sessionId + "o"),
  };
}
const robotName = s => personality(s)?.name || "";
// Antenna variants for the two rows above the head: 0 single, 1 double, 2 ball, 3 none.
const ANTENNAS = {
  front: [null, ["....A..A...", "....G..G..."], [".....AAA...", "......G...."], ["...........", "..........."]],
  side: [null, [".....A.A...", ".....G.G..."], [".....AAA...", "......G...."], ["...........", "..........."]],
};
// How a room's robots look as a whole: their silhouette, the colour of their
// chassis and their antenna. A silhouette reshapes every pose of the robot: a
// round head trims the corners of the head; tracks and a thruster take the
// place of the legs, which are the last three rows of every pose.
const BODY_LABELS = trTable({ classic: "Classic", round: "Round head", tracks: "Tracks", hover: "Hovering" });
const ANTENNA_LABELS = trTable({ random: "Random", single: "Single", double: "Double", ball: "Ball", none: "No antenna" });
const ANTENNA_INDEX = { single: 0, double: 1, ball: 2, none: 3 };
const CHASSIS_LABELS = trTable({ model: "By model", room: "Room colour" });
const LEGS = {
  tracks: {
    front: [["..KKKKKKKKKK..", ".KWGWGWGWGWGK.", "..KKKKKKKKKK.."], ["..KKKKKKKKKK..", ".KGWGWGWGWGWK.", "..KKKKKKKKKK.."]],
    side: [[".KKKKKKKKKK...", "KWGWGWGWGWK...", ".KKKKKKKKKK..."], [".KKKKKKKKKK...", "KGWGWGWGWGK...", ".KKKKKKKKKK..."]],
  },
  hover: {
    front: [[".....KGGK.....", "....FFFFFF....", ".....FFFF....."], [".....KGGK.....", ".....FFFF.....", "......FF......"]],
    side: [["...KGGK.......", "..FFFFFF......", "...FFFF......."], ["...KGGK.......", "...FFFF.......", "....FF........"]],
  },
};
// Moves the outline of a row one pixel inwards on each side, rounding the head.
// The head never reaches past column 10; a raised arm beside it is left alone.
const HEAD_RIGHT = 10;
const insetRow = row => {
  const a = row.indexOf("K"), b = row.lastIndexOf("K", HEAD_RIGHT);
  if (a < 0 || b - a < 5) return row;
  const c = row.split("");
  c[a] = "."; c[a + 1] = "K"; c[b] = "."; c[b - 1] = "K";
  return c.join("");
};
function reshape(rows, body, kind, tip) {
  if (body === "classic" || tip < 0) return rows;
  const out = rows.slice();
  if (body === "round") {
    out[tip + 2] = insetRow(insetRow(out[tip + 2]));
    out[tip + 3] = insetRow(out[tip + 3]);
    out[tip + 6] = insetRow(out[tip + 6]);
    out[tip + 7] = insetRow(out[tip + 7]);
    return out;
  }
  const legs = LEGS[body]?.[kind];
  if (!legs) return rows;
  // The walking frame (legs apart) rolls the tracks or flickers the flame.
  const isStep = rows[rows.length - 2] === STEP[STEP.length - 2];
  const set = legs[isStep ? 1 : 0], w = out[0].length;
  for (let i = 0; i < 3; i++) out[out.length - 3 + i] = set[i].padEnd(w, ".").slice(0, w);
  return out;
}
function personalize(rows, p, kind) {
  if (!p) return rows;
  const out = reshape(rows, p.body, kind, rows.findIndex(r => r.includes("A"))).slice();
  const tip = out.findIndex(r => r.includes("A"));
  const variant = ANTENNAS[kind][p.antenna];
  if (variant && tip >= 0) for (let i = 0; i < 2; i++) out[tip + i] = variant[i] + out[tip + i].slice(variant[i].length);
  const body = tip + 11;
  if (out[body]) out[body] = out[body].replace(/C/g, (m, i) => (i >= 2 && i <= 9 ? "P" : m));
  return out;
}
const ACCESSORIES = {
  front: {
    tie: { at: [6, 9], rows: ["KK", "RR", "RR", "RR"] },
    headset: { at: [2, 2], rows: ["KKKKKKKKKK", "K........K", "M........M", "M........MKK"] },
    cap: { at: [3, 1], rows: ["..XXXXXX..", ".XXXXXXXXXX"] },
    badge: { at: [8, 10], rows: ["WRW", "RRR", "WRW"] },
    mortar: { at: [2, 0], rows: ["KKKKKKKKKK", "..KKKKKK.Y", "........Y."] },
    beret: { at: [3, 1], rows: ["...XX...", ".XXXXXX.", "XXXXXXXX"] },
    belt: { at: [1, 13], rows: ["BBBBBYBBBBBB"] },
  },
  side: {
    tie: { at: [9, 10], rows: ["R", "R", "R"] },
    headset: { at: [3, 2], rows: ["KKKKKKKK", "M.......", "M......."] },
    cap: { at: [1, 1], rows: ["..XXXXXX..", "..XXXXXXXXX"] },
    badge: { at: [3, 11], rows: ["WRW", "RRR", "WRW"] },
    mortar: { at: [2, 0], rows: ["KKKKKKKKKK", "..KKKKKK.Y", "........Y."] },
    beret: { at: [3, 1], rows: ["...XX...", ".XXXXXX.", "XXXXXXXX"] },
    belt: { at: [1, 13], rows: ["BBBBBBBYBB"] },
  },
};
function accessoryAt(p, kind, x, y, u, dy) {
  const acc = p && p.accessory && ACCESSORIES[kind][p.accessory];
  if (!acc) return null;
  const pal = { K: INK, R: "#c0392b", M: "#3a4256", X: p.accent, W: "#f4f1ea", Y: "#ffb43a", B: "#6b4c35" };
  const width = Math.max(...acc.rows.map(r => r.length));
  return at(x + acc.at[0], y + acc.at[1] + (dy || 0), u, spr(acc.rows.map(r => r.padEnd(width, ".")), pal, u));
}
function robotParts(s, st, kind, rows, x, y, u, dy) {
  const p = personality(s);
  // With the chassis in the room's colour, the stripe on the chest carries the model's.
  const byRoom = !s.color && deptOf(s.folder).chassis === "room";
  const stripe = p ? (byRoom ? modelColor(s.model) : p.stripe) : "#5d6679";
  const pal = Object.assign(robotPal(s.color || (byRoom ? deptOf(s.folder).accent : modelColor(s.model)), st), { P: st === "offline" ? shade(stripe, -.45) : stripe });
  return [at(x, y, u, spr(personalize(rows, p, kind), pal, u)), accessoryAt(p, kind, x, y, u, dy)];
}

// Stable per-session numbers, so a robot keeps its route across re-renders.
function hashOf(text) { let x = 2166136261; for (const ch of String(text)) x = Math.imul(x ^ ch.charCodeAt(0), 16777619); return (x >>> 0) / 4294967295; }
const CANTINA_AFTER_MS = 15 * 60 * 1000;
const MAX_VISITORS = 2;

// ---------- data ----------
const ST = trTable({ working: { label: "Working", color: "#6fe3f5" }, waiting: { label: "Waiting for your OK", color: "#ffb43a" }, standby: { label: "Standing by", color: "#9fb0cf" }, offline: { label: "No signal", color: "#e0564f" }, closed: { label: "Closed", color: "#6b7487" } });
const OST = trTable({ proposed: { label: "Proposed", color: "#c9a7ff" }, rejected: { label: "Rejected", color: "#6b7487" }, pending: { label: "Pending", color: "#c9cfd9" }, claimed: { label: "In progress", color: "#6fe3f5" }, delivered: { label: "Delivered", color: "#7fd6a0" }, needs_click: { label: "Needs your click", color: "#ffb43a" }, failed: { label: "Not delivered", color: "#e0564f" } });
const MAPC = { waiting: ["#3a2a0e", "#ffb43a", "#ffd27a"], working: ["#0f3a44", "#6fe3f5", "#bff6ff"], standby: ["#1b2538", "#7f93b8", "#b9c6de"], offline: ["#2a1517", "#e0564f", "#f0a19c"], dark: ["#0b1016", "#1d2433", "#4a5366"] };
let dispatchersRead = false;
let isRecentFolded = (() => { try { return localStorage.getItem("office-recent") === "folded"; } catch { return false; } })();
let db = null, sessions = [], orders = [], dispatchers = [], configModels = {}, agentsCatalog = {}, handoffs = {}, departmentsVersion = 0;
let view = "station";

function vstate(s, now) {
  if (s.state === "ended") return "closed";
  if ((s.state === "working" || s.state === "waiting") && now - (s.lastEventAt || 0) > STALE_MS) return "offline";
  return s.state === "working" ? "working" : s.state === "waiting" ? "waiting" : "standby";
}
function ago(ms, now) {
  if (!ms) return "—";
  const m = Math.round((now - ms) / 60000);
  if (m < 1) return tr("now"); if (m < 60) return tr("{n} min ago", { n: m });
  const h = Math.round(m / 60); return h < 24 ? tr("{n} h ago", { n: h }) : tr("{n} d ago", { n: Math.round(h / 24) });
}
const pl = (n, a, b) => `${n} ${n === 1 ? tr(a) : tr(b)}`;
// A department's room, with defaults for whatever its config leaves out (a
// room without a name shows its department's).
// Every field is checked, so a value of the wrong type falls back to its default.
const ROOM_DEFAULTS = { place: "", accent: "#9aa6b8", wall: ["#232b3c", "#1b2231"], floor: "metal", furniture: ["plant"], weight: 1.2 };
// From this width up a room takes a whole line of its deck, alone.
const FULL_LINE_WEIGHT = 1.6;
// A room's flex off the grid: a basis that grows with its width, or the whole line.
const roomFlex = weight => weight >= FULL_LINE_WEIGHT ? "1 1 100%" : `${weight} 1 ${Math.round(260 * weight)}px`;
// Colours as #rrggbb (a #rgb value is widened), or null.
const toHex6 = c => {
  const t = String(c ?? "").trim();
  if (/^#[0-9a-f]{6}$/i.test(t)) return t;
  const m = t.match(/^#([0-9a-f])([0-9a-f])([0-9a-f])$/i);
  return m ? `#${m[1]}${m[1]}${m[2]}${m[2]}${m[3]}${m[3]}` : null;
};
const deptOf = folder => {
  const room = Object.hasOwn(DEPARTMENTS, folder) ? DEPARTMENTS[folder] : {};
  const wall = Array.isArray(room.wall) && room.wall.length === 2 && room.wall.every(toHex6) ? room.wall.map(toHex6) : ROOM_DEFAULTS.wall;
  return {
    ...room,
    name: typeof room.name === "string" && room.name.trim() ? room.name : (folder || tr("No folder")),
    place: typeof room.place === "string" ? room.place : "",
    // What the room's agent does, as every session of the station is told in its map.
    description: typeof room.description === "string" ? room.description : "",
    accent: toHex6(room.accent) || ROOM_DEFAULTS.accent,
    wall,
    floor: Object.hasOwn(FLOORS, room.floor) ? room.floor : ROOM_DEFAULTS.floor,
    furniture: Array.isArray(room.furniture) ? room.furniture.filter(f => Object.hasOwn(FURN, f)) : ROOM_DEFAULTS.furniture,
    weight: Number.isFinite(room.weight) && room.weight > 0 ? room.weight : ROOM_DEFAULTS.weight,
    accessory: Object.hasOwn(ACCESSORIES.front, room.accessory) ? room.accessory : undefined,
    body: Object.hasOwn(BODY_LABELS, room.body) ? room.body : "classic",
    chassis: room.chassis === "room" ? "room" : "model",
    antenna: Object.hasOwn(ANTENNA_LABELS, room.antenna) ? room.antenna : "random",
    agents: Array.isArray(room.agents) ? room.agents.filter(a => typeof a === "string") : [],
  };
};
function agentsOf(folder) {
  const cat = agentsCatalog.byFolder?.[folder];
  if (cat && cat.length) return cat.map(a => ({ name: a.name, model: a.model, description: a.description, isNew: Date.now() - (agentsCatalog.firstSeen?.[`${folder}/${a.name}`] || 0) < NEW_AGENT_MS }));
  return deptOf(folder).agents.map(name => ({ name }));
}
function knownModels() {
  const main = [...new Set(configModels.models || [])];
  const others = new Set(configModels.pickerModels || []);
  for (const s of sessions) if (s.model) others.add(s.model);
  for (const id of main) others.delete(id);
  return { main, others: [...others].sort() };
}
// Test mode adds sessions, orders and a forced hour that live only in this view.
const demo = { sessions: [], orders: [], phase: null, sleepy: false, n: 0 };
// This page's version, the engine's: the sync refuses a page whose version is
// not the engine's, so the header always says which one is published.
const PAGE_VERSION = "1.2.114";
// How this viewer wants the page drawn (CONFIGURE, VIEW), kept in their
// browser, since each screen wants its own: the bridge's and the station's
// sizes ("auto" or a fixed zoom, texts included), the dialogs' size, the
// legend and the light.
const LOOK_DEFAULTS = { bridge: "auto", station: "auto", dialog: 1, legend: true, map: true, recent: true, light: "clock" };
const DIALOG_SIZES = [0.8, 0.9, 1, 1.1, 1.2, 1.3, 1.4, 1.5];
const BRIDGE_SIZES = [0.7, 0.8, 0.9, 1, 1.1, 1.2, 1.3];
const STATION_SIZES = [0.5, 0.6, 0.7, 0.8, 0.9, 1, 1.1, 1.2, 1.3, 1.4, 1.5];
let LOOK = (() => {
  try {
    const v = JSON.parse(localStorage.getItem("office-look") || "{}");
    return {
      bridge: BRIDGE_SIZES.includes(v.bridge) ? v.bridge : "auto",
      station: STATION_SIZES.includes(v.station) ? v.station : "auto",
      dialog: DIALOG_SIZES.includes(v.dialog) ? v.dialog : 1,
      legend: v.legend !== false,
      map: v.map !== false,
      recent: v.recent !== false,
      light: v.light === "day" ? "day" : "clock",
    };
  } catch { return { ...LOOK_DEFAULTS }; }
})();
const applyDialogSize = () => document.documentElement.style.setProperty("--dialog-zoom", String(LOOK.dialog));
applyDialogSize();
function setLook(patch) {
  LOOK = { ...LOOK, ...patch };
  try { localStorage.setItem("office-look", JSON.stringify(LOOK)); } catch {}
  applyDialogSize();
  fitCache = { width: 0, u: 0, fewer: 0 }; fitZoom = 1; fitZoomFor = ""; bridgeZoom = 1; lastStationRender = 0;
  render();
}
function viewSessions(now) {
  return sessions.concat(demo.sessions).filter(s => isStationFolder(s.folder) && !isGoneFromApp(s)).map(s => ({ ...s, vstate: vstate(s, now), color: modelColor(s.model) }))
    .filter(s => s.vstate !== "closed" || now - (s.endedAt || 0) < CLOSED_VISIBLE_MS);
}
// A session the desktop app deleted or archived (the dispatcher records why it
// ended), or one disconnected from the station, leaves the station at once: no
// desk, no row in the list. One that ended on its own keeps its empty desk for
// CLOSED_VISIBLE_MS.
function isGoneFromApp(s) {
  return s.state === "ended" && (s.endReason === "deleted" || s.endReason === "archived" || s.endReason === "disconnected");
}
// A session counts only while its folder is one of the station's: a repo
// removed in CONFIGURE loses its room and its robots even though a session
// opened before the change still reports. With a group pattern (…/*) any
// folder may be one of its repos, so none is left out.
// Rooms on the decks whose repo is not in the station's list: the page draws
// them (the layout names them), but the sessions' map and propose_order go by
// the repo list alone, so nobody can ask them for work. Only a config written
// outside CONFIGURE leaves one, since saving drops them from the decks. None
// while a group pattern (…/*) may bring repos in.
function orphanRooms() {
  if (REPOS.some(r => isGroupRemote(r.remote))) return [];
  const listed = new Set(REPOS.map(repoFolder).filter(Boolean));
  const keys = LAYOUT.flatMap(g => g.items).filter(key => !key.startsWith("#"));
  return [...new Set(keys.filter(key => !key.split("|").some(f => f === COORDINATION || listed.has(f))).map(key => key.split("|")[0]))];
}
function isStationFolder(folder) {
  if (!folder) return false;
  if (folder === COORDINATION || REPOS.some(r => isGroupRemote(r.remote) || repoFolder(r) === folder)) return true;
  return LAYOUT.some(g => g.items.some(key => key.split("|").includes(folder)));
}
function folderGroups() {
  const seen = new Set();
  const groups = LAYOUT.map(g => ({ label: g.label, items: g.items.map(key => {
    if (key.startsWith("#")) return key;
    const options = key.split("|");
    const found = options.find(f => sessions.some(s => s.folder === f)) || options[0];
    options.forEach(f => seen.add(f));
    return found;
  }) }));
  // Repos listed one by one get a room even before their first session; a
  // group pattern (…/*) only shows the repos that have sessions.
  const configured = REPOS.filter(r => !isGroupRemote(r.remote)).map(r => repoFolder(r));
  const placedShared = new Set(LAYOUT.flatMap(g => g.items.filter(key => key.startsWith("#"))));
  const extra = [...new Set(configured.concat(sessions.map(s => s.folder).filter(isStationFolder)).filter(f => f && f !== COORDINATION && !seen.has(f)))]
    .concat(SHARED_ROOMS.filter(k => !placedShared.has(k) && !OFF_STATION.has(k)));
  if (extra.length) groups.push({ label: LAYOUT.length ? tr("OTHERS") : tr("ROOMS"), items: extra });
  return inRepoOrder(groups, configured);
}
// The decks are drawn in the layout's order (moved up and down in CONFIGURE),
// and within a deck its rooms follow the station's repo list, the canteen and
// the hangar keeping their place.
function inRepoOrder(groups, configured) {
  const rank = folder => { const i = configured.indexOf(folder); return i < 0 ? Infinity : i; };
  return groups.map(g => {
    const rooms = g.items.filter(k => !k.startsWith("#")).sort((a, b) => rank(a) - rank(b));
    let next = 0;
    return { ...g, items: g.items.map(k => k.startsWith("#") ? k : rooms[next++]) };
  });
}
const folderList = () => folderGroups().flatMap(g => g.items);

// ---------- rendering ----------
function renderHeader(now, vs) {
  // Transitions count from the first read of the sessions on (test robots need no database).
  if (!db || sessionsRead) noteTransitions(vs);
  if (db && sessions.length) listenForEvents(vs);
  const open = vs.filter(s => s.vstate !== "closed" && s.folder !== COORDINATION);
  const waiting = open.filter(s => s.vstate === "waiting"), working = open.filter(s => s.vstate === "working");
  document.getElementById("open-text").textContent = `${pl(open.length, "open session", "open sessions")}`;
  // The plugins of the open sessions running a newer version than this page mean the page was not republished.
  const ver = document.getElementById("page-version"), newest = latestModVersion();
  const isStalePage = !!newest && newest.localeCompare(PAGE_VERSION, undefined, { numeric: true }) > 0;
  ver.textContent = `v${PAGE_VERSION}`;
  ver.classList.toggle("stale", isStalePage);
  ver.title = isStalePage ? tr("This page is version {page} and the sessions' plugin {plugin}: republish the page from the coordination session.", { page: PAGE_VERSION, plugin: newest }) : tr("Version of the station");
  document.getElementById("ship-clock").textContent = new Date(now).toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" });
  document.getElementById("ship-shift").textContent = ` · ${PHASE_LABEL[shiftPhase()].toUpperCase()}`;
  const btn = document.getElementById("wait-btn");
  btn.hidden = waiting.length === 0;
  document.getElementById("wait-text").textContent = waiting.length === 1 ? tr("1 session waits for your OK") : tr("{n} sessions wait for your OK", { n: waiting.length });
  btn.onclick = () => waiting[0] && openSheet(waiting[0].sessionId);
  document.getElementById("work-text").textContent = tr("{n} working", { n: working.length });
  // Approved orders that no dispatcher is picking up: the coordination session
  // is closed or its process was stopped.
  const stuck = orders.filter(o => o.status === "pending" && !hasDispatcher(o, now));
  const nb = document.getElementById("nodisp-btn");
  nb.hidden = !db || !dispatchersRead || stuck.length === 0;
  document.getElementById("nodisp-text").textContent = stuck.length === 1 ? tr("NO DISPATCHER: 1 ORDER WAITS") : tr("NO DISPATCHER: {n} ORDERS WAIT", { n: stuck.length });
  nb.title = tr("Nobody is delivering the approved orders. Write any message to the coordination session ({repo}) to wake it up.", { repo: COORDINATION || "—" });
  nb.onclick = () => { if (view !== "station") setView("station"); document.getElementById("bridge").scrollIntoView({ behavior: "smooth", block: "start" }); };
  const proposals = orders.filter(o => o.status === "proposed");
  const pb = document.getElementById("prop-btn");
  pb.hidden = proposals.length === 0;
  pb.textContent = proposals.length === 1 ? tr("1 PROPOSED ORDER") : tr("{n} PROPOSED ORDERS", { n: proposals.length });
  pb.onclick = () => { if (view !== "station") setView("station"); document.getElementById("bridge").scrollIntoView({ behavior: "smooth", block: "start" }); };
}

// Whether a dispatcher with a fresh lease can pick up an order: the one of the
// order's machine, when the order names one.
function hasDispatcher(o, now) {
  return dispatchers.some(d => now - (d.heartbeatAt || 0) < LEASE_MS && (!o.machine || d.machine === o.machine));
}
// KEEP AWAKE's command starts only in a session with permissions bypassed:
// the mode of the session that dispatches, when it is another and known.
function keepAwakeBlockedBy(now) {
  if (rawDepartments.keepAwake !== true) return null;
  const lease = dispatchers.find(d => now - (d.heartbeatAt || 0) < LEASE_MS);
  const holder = lease && sessions.find(s => s.sessionId === lease.sessionId);
  return holder?.permissionMode && holder.permissionMode !== "bypassPermissions" ? { mode: holder.permissionMode, machine: lease.machine } : null;
}
function dispatcherNote(o, now) {
  if (o.status !== "pending" || !dispatchersRead || hasDispatcher(o, now)) return null;
  return o.machine
    ? tr("None on {machine}: write any message to the coordination session there to wake it up", { machine: o.machine })
    : tr("None running: write any message to the coordination session to wake it up");
}

function deptState(folder, vs) {
  const op = vs.filter(s => s.folder === folder && s.vstate !== "closed");
  const has = st => op.some(s => s.vstate === st);
  return has("waiting") ? "waiting" : has("working") ? "working" : has("standby") ? "standby" : has("offline") ? "offline" : "dark";
}

// The newest mod version any open session reports; older ones run a stale installed copy.
function latestModVersion() {
  return sessions.filter(s => s.state !== "ended" && s.modVersion).map(s => s.modVersion)
    .sort((a, c) => c.localeCompare(a, undefined, { numeric: true }))[0] || "";
}
function isOldMod(s) {
  const latest = latestModVersion();
  return !!latest && (s.modVersion || "") !== latest && (s.modVersion || "0").localeCompare(latest, undefined, { numeric: true }) < 0;
}

function renderBridge(now, vs) {
  const b = document.getElementById("bridge"); b.replaceChildren();
  const lease = dispatchers.find(d => now - (d.heartbeatAt || 0) < LEASE_MS);
  const pending = orders.filter(o => o.status === "pending");
  const head = el("div", { style: { flex: "1 1 100%", display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" } },
    el("span", { class: "plate" }, tr("COORDINATION")),
    el("span", { class: "sub" }, (lease ? tr("Bridge · dispatcher running on {machine}", { machine: lease.machine })
        : COORDINATION ? tr("Bridge · no dispatcher, orders wait: open a Claude Code session in {repo} and send it any message", { repo: COORDINATION })
        : tr("Bridge · no coordination repo: choose one in CONFIGURE")) + ` · ${PHASE_LABEL[shiftPhase()]}`),
    (() => { const blocked = keepAwakeBlockedBy(now); return blocked ? el("span", { class: "sub", style: { color: "#ffb43a" }, text: tr("KEEP AWAKE does not work on {machine}: its coordination session is in the {mode} permission mode, and it needs permissions bypassed", blocked) }) : null; })(),
    (() => { const orphans = orphanRooms(); return orphans.length ? el("span", { class: "sub", style: { color: "#ffb43a" }, title: tr("Their repo is not in CONFIGURE, REPOS: the sessions cannot ask them for work. Add the repo there, or save the configuration to take them off the decks."), text: tr("Rooms with no repo in the list: {rooms}", { rooms: orphans.map(f => deptOf(f).name).join(", ") }) }) : null; })(),
    (() => { const old = vs.filter(s => s.vstate !== "closed" && isOldMod(s)); return old.length ? el("span", { class: "sub", style: { color: "#ffb43a" }, title: old.map(s => s.title || s.sessionId).join("\n"), text: tr("{sessions} on the old mod ({version} is the current one)", { sessions: pl(old.length, "session", "sessions"), version: latestModVersion() }) }) : null; })());
  // The dispatch console: a lamp for how the dispatcher is (green waiting for
  // orders, amber delivering, red stopped), the capsules waiting, and its
  // robot, at its desk while the dispatcher runs: watching its screen while it
  // waits for orders, typing while there is something to deliver.
  const consoleState = !lease ? "off" : pending.length ? "busy" : "on";
  const queue = el("div", { class: "queue" }, el("span", { class: "box-title" }, tr("QUEUE")),
    el("div", { class: "shelf", "data-empty": tr("empty") }, pending.map(o => el("div", { title: o.text }, spr(CAPH, capPal("#c9cfd9"), 2)))));
  const disp = el("div", { class: "disp-bot", title: tr("Dispatcher") }, station({ vstate: consoleState === "off" ? "offline" : "working", tool: consoleState === "busy" ? "Bash" : null, color: "#9aa6b8", drones: [] }, 3));
  const helperPal = consoleState === "off"
    ? { K: INK, A: "#3a4256", L: "#6b5a3a", C: "#4f4330", D: "#33291c", V: "#05070b", S: "#1a1f2b", G: "#3a4256", Y: "#3a4256" }
    : { K: INK, A: consoleState === "busy" ? "#ffb43a" : "#7fd6a0", L: "#f6cf8a", C: "#e0a84a", D: "#9a6a24", V: "#7fe9fb", S: "#6fe3f5", G: "#8b95a8", Y: "#c9cfd9" };
  const alertFor = helperAlert && Date.now() - helperAlert.at < HELPER_ALERT_MS ? Date.now() - helperAlert.at : -1;
  // While it tells of new handoffs, a click (or Enter) on it ends the alert.
  const isAlerting = alertFor >= 0;
  const helper = el("div", { class: `helper ${consoleState}${isAlerting ? " alert" : ""}`, title: isAlerting ? tr("Click to dismiss the notice") : tr("Support robot"), style: isAlerting ? { "--alert-at": `-${alertFor}ms` } : null,
    ...(isAlerting ? { role: "button", tabindex: "0", "aria-label": tr("Dismiss the notice of new handoffs"), onclick: () => { helperAlert = null; render(true); } } : {}) },
    alertFor >= 0 ? el("span", { class: "helper-sign pixel", title: helperAlert.n === 1 ? tr("A new handoff") : tr("{n} new handoffs", { n: helperAlert.n }), text: `+${helperAlert.n}` }) : null,
    el("div", { class: "hb" },
      consoleState === "busy" ? el("span", { class: "load" }, spr(CAPV, capPal("#c9cfd9"), 2)) : null,
      spr(HELPER, helperPal, 2.5),
      el("i", { class: "jet", "aria-hidden": "true" })));
  const dispatch = el("div", { class: "dispatch" },
    el("div", { class: "dispatch-head" },
      el("i", { class: `disp-lamp ${consoleState}`, "aria-hidden": "true" }),
      el("span", { class: "box-title" }, tr("DISPATCHER")),
      el("span", { class: "sub", text: tr(({ on: "waiting for orders", busy: "delivering", off: "stopped" })[consoleState]) }),
      el("span", { class: "counter" + (pending.length ? "" : " zero"), title: tr("Capsules in the queue"), text: String(Math.min(pending.length, 99)).padStart(2, "0") })),
    queue, helper, disp);
  const map = el("div", { class: "map" }, el("span", { class: "box-title", style: { color: "var(--cyan)" } }, tr("STATION MAP")),
    el("div", { class: "map-grid" }, folderList().filter(k => !k.startsWith("#")).map(f => {
      const key = deptState(f, vs), [bg, bd, fg] = MAPC[key];
      return el("div", { class: "map-cell", style: { background: bg, borderColor: bd, color: fg, boxShadow: `inset 4px 0 0 ${deptOf(f).accent || "#5a647b"}` } }, el("span", { text: deptOf(f).name, style: { paddingLeft: "4px" } }), key === "waiting" ? el("span", { class: "pixel", text: "!" }) : null);
    })));
  const recent = [...orders].sort((a, c) => (c.createdAt || 0) - (a.createdAt || 0)).slice(0, 6);
  // Folded, the box keeps only its title and SEE ALL; each viewer's choice is kept in their browser.
  const ob = el("div", { class: "orders-box" + (isRecentFolded ? " folded" : "") },
    el("div", { class: "box-head" },
      el("span", { class: "box-title" }, tr("RECENT ORDERS")),
      el("button", { class: "btn btn-ghost box-fold", type: "button", "aria-expanded": String(!isRecentFolded), title: tr(isRecentFolded ? "Show the recent orders" : "Fold the recent orders"),
        onclick: () => { isRecentFolded = !isRecentFolded; try { localStorage.setItem("office-recent", isRecentFolded ? "folded" : "open"); } catch {} render(true); } }, isRecentFolded ? "▸" : "▾")),
    orders.length > (isRecentFolded ? 0 : recent.length) ? el("button", { class: "btn btn-ghost box-more", type: "button", onclick: () => openBrowse({ kind: "orders" }) }, tr("SEE ALL · {n}", { n: orders.length })) : null,
    isRecentFolded ? null : recent.length ? recent.map(o => orderRow(o, now)) : el("span", { class: "sub", text: tr("You have not given any order yet. Use + GIVE ORDER.") }));
  const proposals = orders.filter(o => o.status === "proposed").sort((a, c) => (c.createdAt || 0) - (a.createdAt || 0));
  const pbox = proposals.length ? el("div", { class: "proposals" },
    el("span", { class: "box-title", style: { color: "#c9a7ff" } }, tr("AGENTS' PROPOSALS · {n} · delivered only if you approve them", { n: proposals.length })),
    // Each proposal leads with why it is asked, the line that decides it; then
    // who asks whom, the start of the order as a quote, and how it would be
    // delivered. The whole order opens in its own window (VER COMPLETA).
    proposals.map(o => el("div", { class: "proposal" },
      el("span", { class: "why", text: o.reason || o.text || "" }),
      el("span", { class: "who" },
        el("b", { class: "to-chip", text: `${tr("TO")} ${deptOf(o.folder).name.toUpperCase()}${o.agent ? " · " + o.agent : ""}` }),
        el("span", { class: "when", text: ago(o.createdAt, now) }),
        el("span", { text: `${tr("asked by \"{title}\" ({room})", { title: o.proposedBy?.title || tr("a session"), room: deptOf(o.proposedBy?.folder).name })}${o.replyTo ? " · " + tr("answers \"{title}\"", { title: o.replyTo.title || tr("a session") }) : o.replyGone ? " · " + tr("answers \"{title}\", which no longer exists", { title: o.replyGone.title || tr("a session") }) : ""}` })),
      o.reason ? el("span", { class: "txt", text: o.text || "" }) : null,
      el("span", { class: "meta", text: o.replyTo ? tr("Goes to \"{title}\", the session that asked for it", { title: o.replyTo.title || tr("the session") }) + (o.mode === "existing" ? "" : tr("; if it is gone, to a free one or a new one")) : o.replyGone ? destinationOf(o) : tr("Goes to {target}", { target: tr(({ any: "a free session or, if there is none, a new one", existing: "a free session", new: "a new session" })[o.mode] || "a session") }) }),
      el("span", { class: "ops" },
        el("button", { class: "btn btn-cyan", type: "button", onclick: () => decideProposal(o.id, true) }, tr("APPROVE")),
        el("button", { class: "btn btn-ghost", type: "button", onclick: () => decideProposal(o.id, false) }, tr("REJECT")),
        // Reading and editing sit at the other end of the row, away from APROBAR.
        el("span", { class: "view" },
          el("button", { class: "btn btn-dark", type: "button", onclick: () => openOrderDetail(o.id) }, tr("SEE AND EDIT"))))))) : null;
  const todo = pendingBox(now), mail = handoffBox(now);
  b.append(head, ...(pbox ? [pbox] : []), ...(todo ? [todo] : []), dispatch, ...(LOOK.map ? [map] : []), ...(LOOK.recent ? [ob] : []), ...(mail ? [mail] : []));
}

// A window on the room's wall. The theme draws what is seen through it (the
// built-in space theme: stars and a planet drifting past); with no theme it is
// dark glass behind its frame.
function porthole(folder) {
  const custom = currentTheme().window;
  if (typeof custom === "function") return custom(folder);
  return el("div", { class: `porthole ${dayPhase()}`, "aria-hidden": "true" }, el("div", { class: "mullion" }));
}
// Two ceiling lamps; how much light they cast follows the room's state (lit-*).
const lamps = () => [22, 78].map(x => el("div", { class: "lamp", style: { left: `${x}%` }, "aria-hidden": "true" }));
function renderRoom(folder, now, vs, u, isFirst) {
  const d = deptOf(folder), key = deptState(folder, vs), dark = key === "dark";
  const inRoom = vs.filter(s => s.folder === folder);
  const open = inRoom.filter(s => s.vstate !== "closed");
  const out = open.flatMap(s => s.drones || []);
  const agents = agentsOf(folder);
  const room = el("section", { class: "room" + (key === "waiting" ? " wait" : ""), "data-folder": folder, style: Object.assign({ flex: roomFlex(d.weight) }, key === "waiting" ? {} : { borderColor: shade(d.accent, -.45) }), "aria-label": d.name });
  room.classList.add(`lit-${key}`);
  room.append(
    el("div", { class: "room-bg", style: { background: `linear-gradient(180deg,${d.wall[0]} 0,${d.wall[1]} 100%)` } }),
    el("div", { class: "room-bg", style: { background: "repeating-linear-gradient(90deg,rgba(0,0,0,0) 0 62px,rgba(0,0,0,.18) 62px 64px)" } }),
    ...(agents.length <= 5 ? [porthole(folder)] : []),
    el("div", { class: "room-lights", style: { background: dark ? "#2c3548" : shade(d.accent, -.55) } }),
    ...lamps(),
    el("div", { class: "room-floor", style: { background: FLOORS[d.floor] || FLOORS.metal } }));
  const parts = open.length ? [pl(open.length, "session", "sessions")] : [tr("No sessions")];
  if (agents.length) parts.push(pl(agents.length, "agent", "agents"));
  if (out.length) parts.push(pl(out.length, "drone out", "drones out"));
  const inner = el("div", { class: "room-in" },
    el("div", { class: "room-head" },
      // The sign glows in the room's colour while someone is in; an empty room's sign is off.
      el("span", { class: "plate" + (key === "waiting" ? " wait" : "") + (dark ? "" : " neon"), style: Object.assign({ "--acc": d.accent }, key === "waiting" ? {} : { borderColor: d.accent, boxShadow: `inset 1px 1px 0 #4a5570, inset -1px -1px 0 #1d2433, inset 0 -3px 0 ${shade(d.accent, -.35)}${dark ? "" : `, 0 0 10px ${d.accent}55`}` }) }, d.name.toUpperCase()),
      key === "waiting" ? el("span", { class: "bang", text: "!" }) : null,
      el("span", { class: "sub", text: (d.place ? d.place + " · " : "") + parts.join(" · ") }),
      board(folder)),
    agents.length ? el("div", { class: "niche-label pixel", text: out.length ? tr("SUBAGENTS · {n} OUT, BY DRONE", { n: out.length }) : `${tr("SUBAGENTS")} · ${agents.length}` }) : null,
    agents.length ? droneCabinet(folder, agents, open, u) : null);
  const order = { waiting: 0, working: 1, offline: 2, standby: 3, closed: 4 };
  const slots = inRoom.sort((a, c) => order[a.vstate] - order[c.vstate] || (c.lastEventAt || 0) - (a.lastEventAt || 0)).slice(0, 5);
  const floor = el("div", { class: "floorline" });
  if (slots.length === 0) floor.append(station({ vstate: "closed", drones: [] }, u));
  slots.forEach(s => {
    if (s.vstate === "standby" && !document.body.classList.contains("no-motion")) s = { ...s, away: true };
    const slot = el("button", { class: "slot" + (s.vstate === "working" ? " busy" : "") + (commuters.has(s.sessionId) ? " arriving" : ""), type: "button", "data-session": s.sessionId, title: `${robotName(s)} · ${s.title || tr("Session")} · ${ST[s.vstate].label}${s.vstate === "working" && s.tool ? ` · ${toolLine(s)}` : ""} · ${modelLabel(s.model)}`, "aria-label": `${robotName(s)}, ${s.title || tr("Session")}, ${ST[s.vstate].label}`, onclick: () => openSheet(s.sessionId), style: { position: "relative" } },
      station(s, u), speech(s));
    floor.append(slot);
  });
  floor.append(el("div", { class: "furniture" }, d.furniture.map(f => furn(f, u))));
  inner.append(floor);
  if (isFirst) room.append(el("div", { class: "shaft-door", "aria-hidden": "true" }));
  room.append(...(dark ? [el("div", { class: "room-dark" })] : []), inner);
  return room;
}

// The dialog box over a working or waiting robot: what it is doing and, below,
// what it touches (a file, a command, a site). It pops when that changes; a
// redraw that changes nothing leaves it still.
const toolLine = s => s.detail ? `${s.tool} · ${s.detail}` : String(s.tool || "");
const saidLast = new Map();
function speech(s) {
  let title, color, line = null;
  if (s.vstate === "waiting") {
    [title, color] = s.waitKind === "question" ? [tr("Asks you"), "#c9a7ff"] : s.waitKind === "permission" ? [tr("Asks permission"), "#ffb43a"] : [tr("Your turn"), "#ffb43a"];
  } else if (s.vstate === "working") {
    title = FAMILY_LABEL[toolFamily(s.tool)]; color = "#7fd6a0"; line = s.detail || null;
  } else return null;
  const key = `${s.vstate}|${title}|${line}`;
  const isNew = saidLast.has(s.sessionId) && saidLast.get(s.sessionId) !== key;
  saidLast.set(s.sessionId, key);
  return el("span", { class: "speech" + (isNew ? " pop" : ""), "aria-hidden": "true", style: { "--c": color } },
    el("b", { text: title }), line ? el("small", { text: line }) : null);
}

// A room keeps its subagents in a drone cabinet on the wall: one small slot
// each, lit while the drone is docked and empty while it is out with a session.
// The slot's tooltip names it; the cabinet opens the full list, with each one's
// description and a shortcut to give it an order.
function droneCabinet(folder, agents, open, u) {
  const ownerOf = name => open.find(s => (s.drones || []).includes(name));
  const slotW = 4 * u + 2, slotH = 3 * u + 2;
  return el("button", { class: "drone-cabinet", type: "button", title: tr("See all subagents"), "aria-label": tr("Subagents of {room}: {n}", { room: deptOf(folder).name, n: agents.length }), onclick: () => openSubagents(folder), style: { "--slot-w": slotW + "px", "--slot-h": slotH + "px" } },
    agents.map(a => {
      const owner = ownerOf(a.name);
      return el("i", { class: "cab-slot" + (owner ? " out" : "") + (a.isNew ? " new" : ""), title: owner ? `${a.name} · ${tr("out with \"{title}\"", { title: owner.title || tr("session") })}` : `${a.name} · ${tr("docked in the cabinet")}${a.description ? " · " + a.description : ""}` });
    }));
}
// The order form for one subagent of a room.
function orderTo(folder, agent) {
  openSheet(null);
  form.proj = folder; form.role = agent;
  renderModal();
}
// The full list of a room's subagents: each one's model and description, where
// it is, and a shortcut to give it an order.
function openSubagents(folder) {
  const open = viewSessions(Date.now()).filter(s => s.folder === folder && s.vstate !== "closed");
  const rows = agentsOf(folder).map(a => {
    const owner = open.find(s => (s.drones || []).includes(a.name));
    return el("div", { class: "sub-row" },
      el("div", {}, el("b", { text: a.name }), a.isNew ? el("span", { class: "new-tag", text: tr("NEW") }) : null, a.description ? el("small", { text: a.description }) : null),
      el("span", { class: "sub-meta", text: a.model ? modelLabel(a.model) : "" }),
      el("span", { class: "sub-meta", style: { color: owner ? "var(--cyan)" : "var(--muted)" }, text: owner ? tr("Out with \"{title}\"", { title: owner.title || tr("session") }) : tr("In its niche") }),
      el("button", { class: "btn btn-ghost", type: "button", onclick: () => orderTo(folder, a.name) }, tr("GIVE ORDER")));
  });
  openInfo(el("div", { class: "card wide", role: "dialog", "aria-label": tr("Subagents") },
    el("div", { class: "card-head" }, el("span", { class: "box-title" }, `${tr("SUBAGENTS")} · ${deptOf(folder).name.toUpperCase()} · ${rows.length}`), el("button", { class: "btn btn-ghost", type: "button", onclick: closeModal }, tr("CLOSE"))),
    el("div", { class: "sub-list" }, rows)));
}

// The full list of orders or of open handoffs, newest first: a text search,
// a filter (an order's state, a handoff's room) and pages of BROWSE_PAGE rows.
// Opening an item from it leaves a way back to the same page.
let browse = null, browseBack = null;
function openBrowse(next) {
  browse = { kind: next.kind, q: next.q || "", filter: next.filter || "", state: next.state || "", page: next.page || 0 };
  renderBrowse();
}
const foldText = t => String(t || "").toLocaleLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
function browseItems() {
  if (browse.kind === "orders") {
    return [...orders].sort((a, c) => (c.createdAt || 0) - (a.createdAt || 0))
      .filter(o => !browse.filter || o.status === browse.filter)
      .map(o => ({ o, text: [o.text, o.reason, o.note, o.deliveredTitle, o.agent, o.base, deptOf(o.folder).name, o.folder, o.proposedBy?.title, orderMeta(o).label, o.handoff?.number ? "#" + o.handoff.number : ""].join(" ") }));
  }
  const byFolder = handoffs.byFolder || {};
  return folderList().filter(f => !f.startsWith("#") && showsIssues(f) && (!browse.filter || f === browse.filter))
    .flatMap(f => (byFolder[f] || []).map(i => ({ f, i, state: handoffState(f, i) })))
    .filter(x => !browse.state || browse.state === x.state)
    .map(x => ({ ...x, text: ["#" + x.i.number, x.i.title, x.i.excerpt, x.i.from, deptOf(x.f).name, x.f, STATE_NAMES[x.state], ...(x.i.assignees || []), ...handoffLabels(x.i)].join(" ") }))
    .sort((a, c) => (Date.parse(c.i.createdAt) || 0) - (Date.parse(a.i.createdAt) || 0));
}
function renderBrowse() {
  const now = Date.now(), isOrders = browse.kind === "orders";
  const words = foldText(browse.q).split(/\s+/).filter(Boolean);
  const all = browseItems(), found = words.length ? all.filter(x => { const t = foldText(x.text); return words.every(w => t.includes(w)); }) : all;
  const pages = Math.max(1, Math.ceil(found.length / BROWSE_PAGE));
  browse.page = Math.min(Math.max(0, browse.page), pages - 1);
  const shown = found.slice(browse.page * BROWSE_PAGE, (browse.page + 1) * BROWSE_PAGE);
  const goTo = page => { browse.page = page; renderBrowse(); };
  const back = { ...browse };
  const rows = shown.map(x => isOrders
    ? orderRow(x.o, now, () => { browseBack = () => openBrowse(back); openOrderDetail(x.o.id); })
    : handoffRow(x.f, x.i, now, () => { browseBack = () => openBrowse(back); openHandoffDetail(x.f, x.i); }));
  const search = el("input", { type: "search", id: "browse-q", placeholder: tr(isOrders ? "Search in the orders" : "Search in the handoffs"), "aria-label": tr("Search"), spellcheck: "false",
    oninput: e => { browse.q = e.target.value; browse.page = 0; renderBrowse(); } });
  search.value = browse.q;
  const options = isOrders
    ? [["", tr("All states")]].concat(Object.entries(OST).map(([k, m]) => [k, m.label]))
    : [["", tr("All rooms")]].concat(folderList().filter(f => !f.startsWith("#") && showsIssues(f) && (handoffs.byFolder?.[f] || []).length).map(f => [f, deptOf(f).name]));
  const filter = el("select", { id: "browse-filter", "aria-label": tr(isOrders ? "State" : "Room"), onchange: e => { browse.filter = e.target.value; browse.page = 0; renderBrowse(); } },
    options.map(([v, label]) => { const o = el("option", { value: v, text: label }); if (v === browse.filter) o.selected = true; return o; }));
  const from = found.length ? browse.page * BROWSE_PAGE + 1 : 0, to = browse.page * BROWSE_PAGE + shown.length;
  const prev = el("button", { class: "btn btn-ghost", type: "button", onclick: () => goTo(browse.page - 1) }, tr("‹ PREVIOUS"));
  const next = el("button", { class: "btn btn-ghost", type: "button", onclick: () => goTo(browse.page + 1) }, tr("NEXT ›"));
  prev.disabled = browse.page === 0;
  next.disabled = browse.page >= pages - 1;
  openInfo(el("div", { class: "card wide", role: "dialog", "aria-label": tr(isOrders ? "All orders" : "All open handoffs") },
    el("div", { class: "card-head" }, el("span", { class: "box-title" }, `${tr(isOrders ? "ALL ORDERS" : "ALL OPEN HANDOFFS")} · ${all.length}`), el("button", { class: "btn btn-ghost", type: "button", onclick: closeModal }, tr("CLOSE"))),
    el("div", { class: "browse-tools" }, search, filter, isOrders ? null : stateFilter(), isOrders ? null : handoffsRefreshButton(now)),
    el("div", { class: "browse-list" }, rows.length ? rows : el("span", { class: "sub", text: tr(words.length || browse.filter || browse.state ? "Nothing matches." : isOrders ? "There are no orders." : "There are no open handoffs.") })),
    el("div", { class: "browse-pager" },
      el("span", { text: found.length ? tr("{from}–{to} of {n} · page {page} of {pages}", { from, to, n: found.length, page: browse.page + 1, pages }) : "" }),
      el("span", { class: "btns" }, prev, next))));
  // The search keeps the focus while typing, since each keystroke draws the window again.
  const box = document.getElementById("browse-q");
  if (box && browse.q && document.activeElement !== box) { box.focus({ preventScroll: true }); box.setSelectionRange(box.value.length, box.value.length); }
}
function stateFilter() {
  return el("select", { id: "browse-state", "aria-label": tr("State"), onchange: e => { browse.state = e.target.value; browse.page = 0; renderBrowse(); } },
    [["", tr("Every state")], ["todo", tr("To Do only")], ["doing", tr("Doing only")], ["hold", tr("On Hold only")]].map(([v, label]) => { const o = el("option", { value: v, text: label }); if (v === browse.state) o.selected = true; return o; }));
}
// A delivered order whose session ended the turn it started (finishedAt, set by the dispatcher).
function orderMeta(o) {
  if (o.status === "delivered" && o.finishedAt) return { label: tr("Finished"), color: "#4fb07a" };
  return OST[o.status] || { label: o.status, color: "#c9cfd9" };
}
function orderRow(o, now, onOpen) {
  const meta = orderMeta(o);
  const to = `${deptOf(o.folder).name} · ${o.deliveredTitle || tr(({ any: "a free one", existing: "free only", new: "new session" })[o.mode] || "") || ""}${o.approvedVia === "auto" ? ` · ${tr("on its own")}` : ""}`;
  return el("div", { class: "order-row clickable", role: "button", tabindex: "0", title: tr("See the whole order"), onclick: onOpen || (() => openOrderDetail(o.id)) },
    el("span", { class: "dotlbl", style: { color: meta.color } }, el("i", { style: { background: meta.color } }), meta.label),
    el("span", { class: "txt", style: { color: "#e6ebf2" }, text: o.text || "" }),
    el("span", { class: "to", style: { color: "var(--muted)" }, text: to }),
    el("span", { class: "when", style: { color: "#6b7487", textAlign: "right" }, text: ago(o.createdAt, now) }));
}
// Back to the list an order or a handoff was opened from.
function browseBackButton() {
  return browseBack ? el("button", { class: "btn btn-ghost", type: "button", onclick: () => { const go = browseBack; browseBack = null; go(); } }, tr("‹ LIST")) : null;
}

// Orders still open: first those that need you, then those on their way.
function pendingBox(now) {
  const RANK = { needs_click: 0, failed: 1, pending: 2, claimed: 3 };
  const live = orders.filter(o => Object.hasOwn(RANK, o.status) &&(o.status !== "failed" || now - (o.updatedAt || o.createdAt || 0) < 86400000))
    .sort((a, c) => RANK[a.status] - RANK[c.status] || (a.createdAt || 0) - (c.createdAt || 0));
  if (!live.length) return null;
  const box = el("div", { class: "todo" }, el("span", { class: "box-title", style: { color: "#ffcf6e" } }, `${tr("PENDING ORDERS")} · ${live.length}`));
  for (const o of live) {
    const meta = OST[o.status];
    box.append(el("div", { class: "todo-item clickable", role: "button", tabindex: "0", title: tr("See the whole order"), onclick: () => openOrderDetail(o.id) },
      el("span", { class: "t" }, el("b", { style: { color: meta.color }, text: meta.label + " · " }), o.text || ""),
      el("span", { class: "a", text: ago(o.createdAt, now) }),
      el("span", { class: "m", text: `${tr("To")} ${deptOf(o.folder).name}${o.agent ? ` · ${tr("agent")} ${o.agent}` : ""}${o.note ? " · " + o.note : ""}` }),
      o.status === "claimed" ? null : el("button", { class: "btn btn-ghost discard", type: "button", onclick: ev => { ev.stopPropagation(); discardOrder(o.id); } }, tr("DISCARD"))));
  }
  return box;
}

// Whether the station shows a room's issues: its repo's row turns them off
// with issues: false, and the page leaves them out at once. A room of a /*
// group cannot be told apart from another group's here, so it follows the
// dispatcher, which stops listing it when its session reloads.
function showsIssues(folder) {
  const own = REPOS.find(r => !isGroupRemote(r.remote) && repoFolder(r) === folder);
  return !own || own.issues !== false;
}
// Open issues of every department, grouped by department, and why the issues
// of a room could not be read, as the dispatcher noted it.
function handoffBox(now) {
  const byFolder = handoffs.byFolder || {};
  const problems = handoffs.problems || {};
  const folders = folderList().filter(f => !f.startsWith("#") && showsIssues(f) && (byFolder[f] || []).length);
  const issueCount = folders.reduce((n, f) => n + byFolder[f].length, 0);
  const unread = folderList().filter(f => !f.startsWith("#") && showsIssues(f) && typeof problems[f] === "string");
  if (!issueCount && !unread.length) return null;
  const box = el("div", { class: "todo" }, el("span", { class: "box-title", style: { color: "#ffcf6e" } }, `${tr("OPEN HANDOFFS")} · ${issueCount}`),
    el("div", { class: "box-actions" },
      issueCount > HANDOFFS_PER_ROOM ? el("button", { class: "btn btn-ghost box-more", type: "button", onclick: () => openBrowse({ kind: "handoffs" }) }, tr("SEE THEM ALL · {n}", { n: issueCount })) : null,
      handoffsRefreshButton(now)));
  for (const f of unread) box.append(el("div", { class: "todo-item" }, el("span", { class: "t", text: deptOf(f).name }), el("span", { class: "m", text: problems[f] })));
  // One block per department, in its accent colour, so each heading clearly
  // owns the issues under it.
  for (const f of folders) {
    const d = deptOf(f), list = byFolder[f];
    box.append(el("div", { class: "todo-dept", style: { "--acc": d.accent } },
      el("div", { class: "todo-dept-head" }, el("span", { text: d.name.toUpperCase() }), el("span", { text: handoffCount(list, f) })),
      urgentFirst(list).slice(0, HANDOFFS_PER_ROOM).map(i => handoffRow(f, i, now)),
      list.length > HANDOFFS_PER_ROOM ? el("button", { class: "btn btn-ghost box-more", type: "button", onclick: () => openBrowse({ kind: "handoffs", filter: f }) }, tr("{n} MORE IN {room}", { n: list.length - HANDOFFS_PER_ROOM, room: d.name.toUpperCase() })) : null));
  }
  return box;
}

// The open issues are read by the dispatcher, every fifteen minutes; UPDATE
// asks it to read them now (config/refresh handoffsAskedAt), which it does
// within a minute. The button says when they were last read, and waits while
// they are being read again.
let handoffsAskedAt = 0;
const HANDOFFS_ASK_WAIT_MS = 3 * 60 * 1000;
function isReadingHandoffs(now) {
  return handoffsAskedAt > 0 && (handoffs.scannedAt || 0) < handoffsAskedAt && now - handoffsAskedAt < HANDOFFS_ASK_WAIT_MS;
}
function handoffsRefreshButton(now) {
  const isReading = isReadingHandoffs(now);
  const read = handoffs.scannedAt ? tr("Read {when}", { when: ago(handoffs.scannedAt, now) }) : "";
  const b = el("button", { class: "btn btn-ghost box-more", type: "button", title: read, onclick: askHandoffs }, isReading ? tr("UPDATING…") : tr("↻ UPDATE"));
  b.disabled = isReading;
  return b;
}
async function askHandoffs() {
  if (!db) return;
  const now = Date.now();
  if (!dispatchers.some(d => now - (d.heartbeatAt || 0) < LEASE_MS)) toast(tr("No dispatcher is running: the handoffs will be read when the coordination session wakes up."));
  handoffsAskedAt = now;
  render(true);
  if (browse?.kind === "handoffs") renderBrowse();
  try {
    await db.doc("config/refresh").set({ handoffsAskedAt: now });
  } catch (error) {
    handoffsAskedAt = 0;
    toast(tr("The handoffs could not be asked for ({code}). Try again.", { code: error?.code || "error" }));
    render(true);
  }
}

// A handoff's state: On Hold when its issue has On Hold (or a name teams give
// it), which nobody should take; else Doing when the station gave an order for
// it that is on its way or delivered, when its issue has Doing (or a name teams
// give it), or when it is assigned to someone; else To Do. The reasons say why
// it is Doing. What comes after (a label of the team's own, or closing it) is
// the project's, and shows as one more of its labels.
const STATE_NAMES = { todo: "To Do", doing: "Doing", hold: "On Hold" };
const handoffState = (folder, i) => i.holdLabel ? "hold" : handoffProgress(folder, i).length ? "doing" : "todo";
const ORDER_AT_WORK = ["pending", "needs_click", "claimed", "delivered"];
function handoffProgress(folder, i) {
  const reasons = [];
  const order = orders.filter(o => o.folder === folder && o.handoff?.number === i.number && ORDER_AT_WORK.includes(o.status))
    .sort((a, c) => (c.createdAt || 0) - (a.createdAt || 0))[0];
  if (order) reasons.push(order.status === "delivered" ? tr("order delivered to \"{title}\"", { title: order.deliveredTitle || tr("a session") }) : tr("order {state}", { state: (OST[order.status] || {}).label || order.status }));
  if (i.progressLabel) reasons.push(tr("label \"{label}\"", { label: i.progressLabel }));
  if (Array.isArray(i.assignees) && i.assignees.length) reasons.push(tr("assigned to {who}", { who: i.assignees.join(", ") }));
  return reasons;
}
function handoffStateChip(folder, i) {
  const state = handoffState(folder, i);
  if (state === "hold") return el("b", { class: "hstate hold", title: tr("On Hold: it cannot be started now"), text: "ON HOLD" });
  return state === "doing"
    ? el("b", { class: "hstate progress", title: handoffProgress(folder, i).join(" · "), text: "DOING" })
    : el("b", { class: "hstate open", text: "TO DO" });
}

// The repo's own labels of a handoff (an area, a component), as the dispatcher kept them.
const handoffLabels = i => Array.isArray(i.labels) ? i.labels.filter(l => typeof l === "string" && l) : [];
// A label that says the handoff is urgent, as teams name it: drawn in red,
// and its handoffs go first in their room's list on the bridge.
const URGENT_LABEL = /^(priority[:/ ]*)?(urgent|urgente|critical|cr[ií]tico|blocker|p0)$/i;
const isUrgentHandoff = i => handoffLabels(i).some(l => URGENT_LABEL.test(l));
// Urgent ones first, and held ones last, since nobody can take them.
const handoffRank = i => (isUrgentHandoff(i) ? 0 : 1) + (i.holdLabel ? 2 : 0);
const urgentFirst = list => [...list].sort((a, c) => handoffRank(a) - handoffRank(c));
function handoffRow(folder, i, now, onOpen) {
  return el("div", { class: "todo-item clickable", role: "button", tabindex: "0", title: tr("See the handoff"), onclick: onOpen || (() => openHandoffDetail(folder, i)) },
    el("span", { class: "t" }, handoffStateChip(folder, i), ...handoffLabels(i).map(l => el("b", { class: URGENT_LABEL.test(l) ? "hlabel urgent" : "hlabel", text: l })), `#${i.number} ${i.title}`),
    el("span", { class: "a", text: i.createdAt ? ago(Date.parse(i.createdAt), now) : "" }),
    i.from ? el("span", { class: "m", text: tr("Asked by {who}", { who: i.from }) }) : null);
}
// The dispatcher reads at most ISSUES_CAP open issues per repo, the newest; a
// room that reaches it may have more.
function handoffCount(list, folder) {
  const count = list.length >= ISSUES_CAP ? tr("{n}+ handoffs (the newest)", { n: ISSUES_CAP }) : pl(list.length, "handoff", "handoffs");
  const working = folder ? list.filter(i => handoffState(folder, i) === "doing").length : 0;
  return working ? `${count} · ${tr("{n} in progress", { n: working })}` : count;
}

// How many issues of this department are open, read by the dispatcher from
// GitHub or GitLab; a click opens the full list filtered by the room, so a long
// backlog never crowds the room.
function board(folder) {
  const list = showsIssues(folder) ? handoffs.byFolder?.[folder] || [] : [];
  if (!list.length) return null;
  const working = list.filter(i => handoffState(folder, i) === "doing").length;
  const urgent = list.filter(isUrgentHandoff).length;
  const count = list.length + (list.length >= ISSUES_CAP ? "+" : "");
  return el("button", { class: "board", type: "button",
    title: `${pl(list.length, "open handoff", "open handoffs")}${working ? " · " + tr("{n} in progress", { n: working }) : ""}; ${tr("See all the handoffs of {room}", { room: deptOf(folder).name })}`,
    onclick: ev => { ev.stopPropagation(); openBrowse({ kind: "handoffs", filter: folder }); } },
    el("span", { class: "board-title pixel", text: `${tr("HANDOFFS")} ${count}` }),
    working ? el("span", { class: "board-progress pixel", text: tr("{n} in progress", { n: working }) }) : null,
    urgent ? el("span", { class: "board-urgent pixel", text: tr("{n} urgent", { n: urgent }) }) : null);
}

// Orders an agent proposed travel by pneumatic tube from its room to the target
// room: parked halfway while they wait for approval, moving once approved.
function drawTubes(box, now, gen) {
  const travelling = orders.concat(demo.orders).filter(o => o.proposedBy?.folder && o.proposedBy.folder !== o.folder
    && (o.status === "proposed" || (o.status === "pending" && now - (o.approvedAt || o.createdAt || 0) < IN_TRANSIT_MS)));
  for (const key of rideStarts.keys()) if (key.startsWith("tube:") && !travelling.some(o => o.status === "pending" && key === `tube:${o.id}`)) rideStarts.delete(key);
  if (!travelling.length || window.matchMedia("(max-width: 720px)").matches) return;
  whenSettled(() => {
    if (gen !== stationGen) return;
    const base = box.getBoundingClientRect();
    const svg = document.createElementNS(SVGNS, "svg");
    svg.setAttribute("class", "tubes"); svg.setAttribute("width", String(box.scrollWidth)); svg.setAttribute("height", String(box.scrollHeight));
    box.append(svg);
    // Pipes run outside the rooms: up from the source room's ceiling to its
    // group's label line, along it to a channel on the station's right edge,
    // down that channel to the target group's line, and into the target room.
    const gutter = box.clientWidth - 18;
    travelling.forEach((o, lane) => {
      const from = box.querySelector(`.room[data-folder="${CSS.escape(o.proposedBy.folder)}"]`), to = box.querySelector(`.room[data-folder="${CSS.escape(o.folder)}"]`);
      if (!from || !to) return;
      const a = rectIn(from), b = rectIn(to);
      const band = room => { const label = room.closest(".group")?.querySelector(".group-label"); const l = label && rectIn(label); return l ? l.top + l.height / 2 - base.top : rectIn(room).top - base.top - 8; };
      const off = lane * 9;
      const sx = Math.round(a.right - base.left - 46 - off), sy = Math.round(a.top - base.top + 3), sb = Math.round(band(from) + (lane % 3) * 3);
      const tx = Math.round(b.right - base.left - 46 - off), ty = Math.round(b.top - base.top + 3), tb = Math.round(band(to) + (lane % 3) * 3);
      const gx = Math.round(gutter - off);
      const pts = from.closest(".group") === to.closest(".group")
        ? [[sx, sy], [sx, sb], [tx, sb], [tx, ty]]
        : [[sx, sy], [sx, sb], [gx, sb], [gx, tb], [tx, tb], [tx, ty]];
      const d = "M " + pts.map(([x, y]) => `${x} ${y}`).join(" L ");
      [["#141924", 9], ["#5a647b", 5], ["rgba(200,235,255,.35)", 1.5]].forEach(([c, w]) => {
        const path = document.createElementNS(SVGNS, "path");
        path.setAttribute("d", d); path.setAttribute("fill", "none"); path.setAttribute("stroke", c); path.setAttribute("stroke-width", String(w)); path.setAttribute("stroke-linejoin", "round");
        svg.append(path);
      });
      // A coupling at each bend and a flange where the pipe meets a ceiling.
      pts.forEach(([x, y], k) => {
        const end = k === 0 || k === pts.length - 1;
        const r = document.createElementNS(SVGNS, "rect");
        const w = end ? 15 : 11, h = end ? 5 : 11;
        r.setAttribute("x", String(x - w / 2)); r.setAttribute("y", String(y - h / 2)); r.setAttribute("width", String(w)); r.setAttribute("height", String(h));
        r.setAttribute("fill", "#3a4356"); r.setAttribute("stroke", "#141924"); r.setAttribute("stroke-width", "2");
        svg.append(r);
      });
      const waiting = o.status === "proposed";
      const cap = el("button", { class: "tube-cap " + (waiting ? "waiting" : "moving"), type: "button",
        title: `${waiting ? tr("Waiting for your approval") : tr("On its way")} · ${deptOf(o.proposedBy.folder).name} → ${deptOf(o.folder).name}: ${o.text || ""}`,
        style: { offsetPath: `path("${d}")`, ...(waiting ? {} : { animationDelay: rideDelay(`tube:${o.id}`) }) }, onclick: () => { if (!String(o.id).startsWith("demo-")) openOrderDetail(o.id); } },
        spr(CAPH, capPal(waiting ? "#ffb43a" : "#7fd6a0"), 3));
      box.append(cap);
    });
  });
}

// The shared rooms. The canteen is where idle robots rest (and sleep in the
// small hours); the hangar is where they recharge, standing on its pads. Both
// are always lit, and the pads come first on the hangar floor so robots can
// stand on them (see seatX).
const AMBIENT = trTable({
  "#canteen": { name: "CANTEEN", sub: "Rest and coffee", wall: ["#3a2c22", "#2a2019"], lights: "#7a5634", floor: "planks", accent: "#ffb43a", light: "working",
    items: ["counter", "barstool", "barstool", "menu", "table", "sofa", "vending", "plant"] },
  "#hangar": { name: "HANGAR", sub: "Battery recharge", wall: ["#262b33", "#1b1f25"], lights: "#2c3548", floor: "grate", accent: "#5fd69a", light: "standby",
    items: ["pad", "pad", "crate", "crate", "ladder"] },
});

// ---------- themes ----------
// The station's scenery, chosen in its configuration (theme in
// config/departments). The page draws the station itself (the lift shaft, the
// beams, the hull, the window frames, the rooms and the robots); a theme draws
// what lies around it. Every theme is a script that calls registerTheme(name,
// spec): the engine's own space theme in themes/space.js, the default, and a
// station's own themes in a theme.js published next to the page. A theme gives
// its label, its styles (under body[data-theme="<name>"]), the backdrop behind
// the decks, the rooms' windows, what the shared rooms are called and hold, its
// furniture, and the Spanish of its texts. It never changes the robots, the
// rooms' own looks or any behaviour, so every station runs the same engine.
// Without any theme loaded the station is drawn on a plain background.
const DEFAULT_THEME = "space";
const THEMES = trTable({});
const NO_THEME = { label: "", ambient: {} };
let THEME = "";
const currentTheme = () => THEMES[THEME] || NO_THEME;
// A shared room's look: the engine's, then the theme's, then the station's own
// (config/departments, under the room's key: name, place, accent, wall, floor).
const ambientSpec = (kind, fields) => {
  const spec = { ...(AMBIENT[kind] || AMBIENT["#hangar"]), ...(currentTheme().ambient?.[kind] || {}) };
  const own = sharedRoomOwn(kind, fields);
  return { ...spec, ...own, ...(own.place ? { sub: own.place } : {}) };
};
// What the station's configuration sets for a shared room, checked field by field.
function sharedRoomOwn(kind, fields) {
  const raw = isPlainObject(fields) ? fields : isPlainObject(rawDepartments?.departments?.[kind]) ? rawDepartments.departments[kind] : {};
  const own = {};
  if (typeof raw.name === "string" && raw.name.trim()) own.name = raw.name.trim().slice(0, 40);
  if (typeof raw.place === "string" && raw.place.trim()) own.place = raw.place.trim().slice(0, 80);
  if (toHex6(raw.accent)) own.accent = toHex6(raw.accent);
  if (Array.isArray(raw.wall) && toHex6(raw.wall[0])) own.wall = [toHex6(raw.wall[0]), toHex6(raw.wall[1]) || shade(toHex6(raw.wall[0]), -.25)];
  if (typeof raw.floor === "string" && Object.hasOwn(FLOORS, raw.floor)) own.floor = raw.floor;
  return own;
}
// The theme the station's config asks for once it is registered, else the
// default one, else none.
function applyTheme() {
  THEME = Object.hasOwn(THEMES, rawDepartments.theme) ? rawDepartments.theme : Object.hasOwn(THEMES, DEFAULT_THEME) ? DEFAULT_THEME : "";
  document.body.dataset.theme = THEME;
}
// Called by every theme script. spec: { label, css, es, ambient, furniture:
// { name: { rows, pal, label } }, backdrop(), window(folder) }. A theme script
// may use the page's helpers: el, spr, hashOf, starsSvg, dayPhase and INK.
function registerTheme(name, spec) {
  if (!name || Object.hasOwn(THEMES, name) || !isPlainObject(spec)) return;
  for (const [key, f] of Object.entries(spec.furniture || {})) {
    FURN[key] = { rows: f.rows, pal: f.pal };
    if (f.label) FURNITURE_LABELS[key] = f.label;
  }
  Object.assign(ES, spec.es || {});
  if (spec.css) document.head.append(el("style", { text: spec.css }));
  THEMES[name] = { label: spec.label || name, ambient: spec.ambient || {}, backdrop: spec.backdrop, window: spec.window };
  const before = THEME;
  applyTheme();
  if (THEME !== before) { fitCache = { width: 0, u: 0, fewer: 0 }; lastStationRender = 0; render(); }
}
// The engine's space theme and the station's own themes in theme.js, both
// published next to the page, fetched side by side; settles once both are in.
// A missing file is skipped (the browser logs a 404 for it, harmlessly).
function loadStationThemes() {
  const load = src => new Promise(done => {
    const script = el("script", { src });
    script.onload = done;
    script.onerror = () => { script.remove(); done(); };
    document.head.append(script);
  });
  return Promise.all([load("themes/space.js"), load("theme.js")]);
}
// What lies behind the decks: the theme's backdrop, or nothing but the
// station's background colour.
function backdrop() {
  const custom = currentTheme().backdrop;
  return typeof custom === "function" ? custom() : el("div", { "aria-hidden": "true" });
}
function renderAmbient(kind, u, isFirst) {
  const spec = ambientSpec(kind);
  const room = el("section", { class: `room ambient lit-${spec.light}`, "data-folder": kind, style: { flexGrow: 1.3, borderColor: shade(spec.accent, -.45) }, "aria-label": spec.name });
  if (isFirst) room.append(el("div", { class: "shaft-door", "aria-hidden": "true" }));
  room.append(
    el("div", { class: "room-bg", style: { background: `linear-gradient(180deg,${spec.wall[0]} 0,${spec.wall[1]} 100%)` } }),
    porthole(kind),
    el("div", { class: "room-lights", style: { background: spec.lights } }),
    ...lamps(),
    ...(kind === "#canteen" ? [el("div", { class: "string-lights", "aria-hidden": "true" })] : []),
    el("div", { class: "room-floor", style: { background: FLOORS[spec.floor] } }));
  const visitors = [...actors.values()].filter(a => a.room === kind && !a.hidden).length;
  room.append(el("div", { class: "room-in" },
    el("div", { class: "room-head" },
      el("span", { class: "plate neon", style: { "--acc": spec.accent, borderColor: spec.accent } }, spec.name),
      el("span", { class: "sub", text: visitors ? `${spec.sub} · ${pl(visitors, "robot", "robots")}` : spec.sub })),
    el("div", { class: "floorline", style: { gap: "12px" } }, spec.items.map(i => i === "table"
      ? el("div", { class: "steamy" }, furn(i, u), el("span", { class: "steam", "aria-hidden": "true" }), el("span", { class: "steam s2", "aria-hidden": "true" }))
      : furn(i, u)))));
  return room;
}

const IN_TRANSIT_MS = 2 * 60 * 1000;
// Light follows the viewer's clock: warm at dawn, plain by day, amber at
// dusk, dim at night. In the small hours idle robots go to sleep in the canteen.
function dayPhase(date) {
  if (!date && demo.phase) return demo.phase;
  if (!date && LOOK.light === "day") return "day";
  const h = (date || new Date()).getHours();
  return h >= 6 && h < 9 ? "dawn" : h >= 9 && h < 18 ? "day" : h >= 18 && h < 21 ? "dusk" : "night";
}
const isSmallHours = () => demo.sleepy || new Date().getHours() < 6;
// The shift the clock and the bridge name: the real one, or the tests' forced hour.
const shiftPhase = () => demo.phase || dayPhase(new Date());
const PHASE_LABEL = trTable({ dawn: "morning shift", day: "day shift", dusk: "dusk", night: "night shift" });

// A cleaning drone sweeps along the floor of one deck now and then.
const CLEANER = ["...KKKKKK...", ".KKGGGGGGKK.", "KGGCCCCCCGGK", "KKKKKKKKKKKK", ".KYK....KYK."];
function addCleaner(box) {
  const rows = [...box.querySelectorAll(".row")];
  if (!rows.length) return;
  const base = box.getBoundingClientRect(), row = rectIn(rows[Math.floor(Math.random() * rows.length)]);
  box.append(el("div", { class: "cleaner", "aria-hidden": "true", style: { top: `${row.bottom - base.top - 24}px`, "--from": `${row.left - base.left + 8}px`, "--to": `${row.right - base.left - 40}px`, animationDelay: `${-Math.floor(Math.random() * 20)}s` } },
    spr(CLEANER, { K: INK, G: "#5d6679", C: "#7fe9fb", Y: "#ffb43a" }, 2)));
}

// The station may be drawn smaller or larger than its own size (FIT_ZOOMS) so that it
// fits a short screen while the bridge keeps its size. The rect of an element
// inside the station, as the station's own units see it: measured from the
// station's corner and undone from its zoom, so robots, capsules and tubes are
// placed where they are drawn.
function rectIn(target) {
  const box = document.getElementById("station");
  const r = target.getBoundingClientRect(), z = Number(box.style.zoom) || 1;
  if (z === 1) return r;
  const b = box.getBoundingClientRect();
  const left = b.left + (r.left - b.left) / z, top = b.top + (r.top - b.top) / z;
  return { left, top, width: r.width / z, height: r.height / z, right: left + r.width / z, bottom: top + r.height / z };
}
// Several redraws can land in one frame; only the latest one places robots, capsules and tubes.
let stationGen = 0;

// ---------- fitting the station to the screen ----------
// On a desktop screen the rooms sit on a grid of equal columns, as many as the
// screen is wide for, each half the narrowest a room is worth at the robots'
// scale. A room takes two columns, or as many more as its robots and furniture
// need side by side, so a room is never much wider than what is in it.
// It is as tall as its contents, and the rooms of a line share their height;
// nothing is stretched to fill the window. The lines fill up in order; a deck
// that does not fit at the end of a line goes on in the next one, under its
// label again, so the decks keep their order. The robots get the largest scale at which the
// whole station fits the window's height; when none does, the station flows as
// tall as it needs and the page scrolls. Scale 3 is the robots' own size: a
// screen with room to spare leaves the rooms roomier, never the sprites larger,
// since pixel art enlarged past it looks coarse.
const FIT_MIN_WIDTH = 1100;
const FIT_SCALES = [3, 2.5, 2];
// The narrowest room worth drawing, at pixel scale 3: its sign, a line of
// subagents and a robot at its desk side by side. A grid column is half of it.
const CELL_MIN_W = 280, ROOM_MIN_COLS = 2;
// A grid that does not fit may fit with wider cells (less wraps inside each
// room); this many grids with one column fewer are tried at each scale.
const FEWER_COLS_TRIES = 2;
const DOOR_W = 14, STATION_PAD_X = 110, FIT_BOTTOM = 12;
// The decks in the order they are drawn. A viewer's own arrangement of the
// rooms, moved by hand and kept in their browser, is meant to be applied here.
function arrangedDecks() {
  return folderGroups().map((g, i) => ({ label: `${tr("DECK")} ${i + 1} · ${g.label}`, items: g.items })).filter(d => d.items.length);
}
// The width a room needs at scale u: its robots and its furniture side by side
// on the floor, never less than the narrowest room. An ambient room needs its
// furniture in one line, as renderAmbient lays it out.
const furnW = (f, u) => Object.hasOwn(FURN, f) ? Math.max(...FURN[f].rows.map(r => r.length)) * u : 0;
function roomNeed(folder, u, vs) {
  const cell = CELL_MIN_W * u / 3;
  if (folder.startsWith("#")) {
    const items = ambientSpec(folder).items;
    return Math.max(cell, items.reduce((n, f) => n + furnW(f, u) + 12, 0) + 30);
  }
  const robots = Math.min(5, vs.filter(s => s.folder === folder).length);
  const furniture = deptOf(folder).furniture.reduce((n, f) => n + (Object.hasOwn(FURN, f) ? furnW(f, u) + 6 : 0), 0);
  return Math.max(cell, Math.max(1, robots) * (34 * u + 8) + furniture + 30);
}
// The grid for scale u on this screen: its columns, their width, and each room's span.
// A room's width (its weight) multiplies what its contents need; a very wide
// room takes a whole line, alone.
function gridFor(decks, u, width, vs, fewer = 0) {
  const inner = width - STATION_PAD_X;
  const cols = Math.max(ROOM_MIN_COLS, Math.floor((inner + DOOR_W) / (CELL_MIN_W / ROOM_MIN_COLS * u / 3 + DOOR_W)) - fewer);
  const cellW = (inner - (cols - 1) * DOOR_W) / cols;
  const span = {};
  for (const f of decks.flatMap(d => d.items)) {
    const weight = f.startsWith("#") ? 1 : deptOf(f).weight;
    span[f] = weight >= FULL_LINE_WEIGHT ? cols : Math.min(cols, Math.max(ROOM_MIN_COLS, Math.ceil((roomNeed(f, u, vs) * weight + DOOR_W) / (cellW + DOOR_W))));
  }
  return { u, cols, cellW, span, lines: packLines(decks, cols, span) };
}
function packLines(decks, cols, span) {
  const lines = [];
  let line = null;
  for (const d of decks) {
    for (const f of d.items) {
      if (!line || line.used + span[f] > cols) { line = { segs: [], used: 0 }; lines.push(line); }
      let seg = line.segs[line.segs.length - 1];
      if (!seg || seg.label !== d.label) { seg = { label: d.label, items: [] }; line.segs.push(seg); }
      seg.items.push(f);
      line.used += span[f];
    }
  }
  return lines;
}
// The width of a room spanning n cells, doors between the cells included.
const spanWidth = (grid, n) => n * grid.cellW + (n - 1) * DOOR_W;
// How tall the station may be without the page scrolling, or null when it should just flow.
function fitHeight(box) {
  if (view !== "station" || window.innerWidth < FIT_MIN_WIDTH) return null;
  return Math.floor(window.innerHeight - (box.getBoundingClientRect().top + window.scrollY) - FIT_BOTTOM);
}
// The grid for this screen. The last one is kept while it still fits and the
// station's width is the same, so opening or closing a session does not move
// every room. When it no longer fits at that width, the search goes on from its
// scale down (a larger scale could not fit either); a new width searches from
// the largest scale.
let fitCache = { width: 0, u: 0, fewer: 0 };
// The station is drawn at one of its scales (the size of its robots and
// rooms) under one of these zooms (everything, texts, signs and boards too):
// smaller when it does not fit, larger when it fits with room to spare, so a
// short screen shows it all and a large one is filled, while the bridge beside
// it keeps its size. Fine steps, so that a room spilling into one more line
// does not throw the station back by a whole step.
const FIT_ZOOMS = Array.from({ length: 21 }, (_, i) => Math.round((1.5 - i * 0.05) * 100) / 100);
// When the station has to shrink a lot, the bridge beside it gives way too,
// down to the last of these, so the station is never much smaller than the
// bridge: its drawn size (its scale out of 3, times its zoom) stays at least
// STATION_TO_BRIDGE of the bridge's. The bridge's column narrows with it,
// which leaves the station more room.
const BRIDGE_ZOOMS = [1, 0.9, 0.85, 0.8], STATION_TO_BRIDGE = 0.6;
let fitZoom = 1, fitZoomFor = "", bridgeZoom = 1;
function setBridgeZoom(zoom) {
  const side = document.querySelector("#view-station .side"), layout = document.querySelector("#view-station .layout");
  side.style.zoom = zoom === 1 ? "" : String(zoom);
  layout.style.setProperty("--bridge-zoom", String(zoom));
}
function fitWithBridge(box, decks, vs, draw) {
  const size = `${window.innerWidth}x${window.innerHeight}`;
  const isBeside = window.matchMedia("(min-width: 1101px)").matches && !document.querySelector("#view-station .layout").classList.contains("no-bridge");
  const isBridgeFixed = LOOK.bridge !== "auto";
  const zooms = isBridgeFixed ? [LOOK.bridge] : isBeside ? (size === fitZoomFor && bridgeZoom !== 1 ? [bridgeZoom, ...BRIDGE_ZOOMS] : BRIDGE_ZOOMS) : [1];
  let last = null, b = zooms[0];
  for (let k = 0; ; k++) {
    // Only the first try may start from the station's last zoom: with the
    // bridge at another size, the station's best zoom is looked for afresh.
    if (k > 0) fitZoom = 1;
    setBridgeZoom(b);
    const maxH = fitHeight(box);
    const plan = maxH ? fitStation(box, decks, maxH, vs, draw) : null;
    last = plan;
    if (!plan) break;
    const size = plan.u / 3 * fitZoom, smallest = BRIDGE_ZOOMS[BRIDGE_ZOOMS.length - 1];
    // A size the viewer chose, for either side, is kept as it is.
    if (size >= STATION_TO_BRIDGE * b || b === smallest || isBridgeFixed || LOOK.station !== "auto") { bridgeZoom = b; return plan; }
    // The bridge goes straight to the size the station's asks for (a narrower
    // bridge barely changes the station's), instead of trying every size in
    // between: each try searches the station's fit anew.
    b = BRIDGE_ZOOMS.find(z => z < b && size >= STATION_TO_BRIDGE * z) ?? smallest;
  }
  if (!last) { bridgeZoom = 1; setBridgeZoom(1); }
  return last;
}
function fitStation(box, decks, maxH, vs, draw) {
  // A window of another size looks for its zoom afresh, from full size.
  const size = `${window.innerWidth}x${window.innerHeight}`;
  const isNewWindow = size !== fitZoomFor;
  if (isNewWindow) { fitZoom = 1; fitZoomFor = size; }
  // A size the viewer chose: robots at their full scale under that zoom, as
  // wide as the station; when it is taller than the window, the page scrolls.
  if (LOOK.station !== "auto") {
    const z = LOOK.station;
    box.style.zoom = z === 1 ? "" : String(z);
    const width = box.clientWidth;
    let grid = null, fewer = 0;
    for (; fewer < FEWER_COLS_TRIES; fewer++) {
      grid = gridFor(decks, 3, width, vs, fewer);
      draw(grid);
      if (![...box.querySelectorAll(".station .deck-line")].some(l => l.scrollWidth > l.clientWidth + 1)) break;
    }
    fitZoom = z;
    fitCache = { width, u: 3, fewer: Math.min(fewer, FEWER_COLS_TRIES - 1) };
    return grid;
  }
  const atZoomWith = (z, scales) => {
    box.style.zoom = z === 1 ? "" : String(z);
    return choosePlan(box, decks, Math.floor(maxH / z), vs, draw, scales);
  };
  // The plan in use is kept while it fits in the same window, so opening a
  // session moves nothing.
  if (!isNewWindow && fitCache.u) {
    const plan = atZoomWith(fitZoom, [fitCache.u]);
    if (plan) return plan;
  }
  // Otherwise the plan that draws the station largest (its scale times its
  // zoom); at the same size, the larger scale, whose robots are larger for the
  // texts. A scale that fits at a zoom fits at every smaller one (the station
  // only gets wider in its own units), so each scale's largest zoom is found by
  // halving, and only among the zooms that would beat the best so far: every
  // try draws and measures the station. When not even the smallest of those
  // zooms fits, none does, and the scale is passed over after one try.
  let best = null;
  for (const u of FIT_SCALES) {
    const zooms = FIT_ZOOMS.filter(z => !best || u * z > best.u * best.z + 1e-9);
    if (!zooms.length || (best && !atZoomWith(zooms[zooms.length - 1], [u]))) continue;
    let found = best ? zooms[zooms.length - 1] : 0;
    for (let lo = 0, hi = zooms.length - (best ? 2 : 1); lo <= hi;) {
      const mid = (lo + hi) >> 1;
      if (atZoomWith(zooms[mid], [u])) { found = zooms[mid]; hi = mid - 1; } else lo = mid + 1;
    }
    if (found) best = { u, z: found };
  }
  if (best) {
    // The station shows the last try, so the best one is drawn again.
    const plan = atZoomWith(best.z, [best.u]);
    if (plan) { fitZoom = best.z; return plan; }
  }
  fitZoom = 1;
  box.style.zoom = "";
  return null;
}
// Only `scales` are tried when given; otherwise every scale, from the one in use down.
function choosePlan(box, decks, maxH, vs, draw, scales) {
  const width = box.clientWidth;
  const fits = grid => { draw(grid); return box.offsetHeight <= maxH && ![...box.querySelectorAll(".station .deck-line")].some(l => l.scrollWidth > l.clientWidth + 1); };
  const sameWidth = fitCache.width === width && fitCache.u;
  if (sameWidth && (!scales || scales.includes(fitCache.u))) {
    const grid = gridFor(decks, fitCache.u, width, vs, fitCache.fewer);
    if (fits(grid)) return grid;
  }
  for (const u of scales || FIT_SCALES.filter(scale => !sameWidth || scale <= fitCache.u)) {
    let last = 0;
    for (let fewer = 0; fewer < FEWER_COLS_TRIES; fewer++) {
      const grid = gridFor(decks, u, width, vs, fewer);
      if (grid.cols === last) break;
      last = grid.cols;
      if (fits(grid)) { fitCache = { width, u, fewer }; return grid; }
    }
  }
  fitCache = { width, u: 0, fewer: 0 };
  return null;
}
// On the grid the legend goes to the foot of the bridge; with the bridge folded
// it is left out. Beside the station the bridge is as tall as the station, or
// down to the window's foot when the station is shorter, and what does not fit
// scrolls inside the bridge, never the page.
function placeLegend(isFitted) {
  const legend = document.getElementById("legend"), side = document.querySelector("#view-station .side"), main = document.querySelector("#view-station .main");
  const home = isFitted ? side : main;
  if (legend.parentElement !== home) home.append(legend);
  legend.classList.toggle("in-bridge", isFitted);
  legend.hidden = !LOOK.legend;
  fitBridge();
  // The station keeps settling after it is drawn, so the bridge follows its size.
  if (!bridgeWatch) (bridgeWatch = new ResizeObserver(fitBridge)).observe(main);
}
let bridgeWatch = null;
function fitBridge() {
  const side = document.querySelector("#view-station .side"), main = document.querySelector("#view-station .main");
  const isBeside = window.matchMedia("(min-width: 1101px)").matches;
  const toWindowFoot = Math.floor(window.innerHeight - (side.getBoundingClientRect().top + window.scrollY) - FIT_BOTTOM);
  const zoom = Number(side.style.zoom) || 1;
  const height = isBeside ? `${Math.floor(Math.max(main.offsetHeight, toWindowFoot) / zoom)}px` : "";
  if (side.style.height !== height) side.style.height = height;
}
// Every try of the search draws the whole station and measures it, so the fit
// found for this window, theme and decks is kept in the viewer's browser: a
// reload tries it first and draws once while it still fits.
const FIT_MEMORY = "office-fit";
const fitMemoryKey = decks => `${PAGE_VERSION}|${window.innerWidth}x${window.innerHeight}|${THEME}|${LOOK.bridge}/${LOOK.station}|${decks.map(d => d.items.join(",")).join(";")}`;
let isFitRecalled = false;
function recallFit(decks) {
  if (isFitRecalled) return;
  isFitRecalled = true;
  try {
    const m = JSON.parse(localStorage.getItem(FIT_MEMORY) || "null");
    if (!isPlainObject(m) || m.key !== fitMemoryKey(decks) || !FIT_SCALES.includes(m.u) || !FIT_ZOOMS.includes(m.z) || !BRIDGE_ZOOMS.includes(m.b) || !(m.width > 0)) return;
    bridgeZoom = m.b; fitZoom = m.z; fitZoomFor = `${window.innerWidth}x${window.innerHeight}`;
    fitCache = { width: m.width, u: m.u, fewer: Number(m.fewer) || 0 };
  } catch {}
}
function rememberFit(decks) {
  try { localStorage.setItem(FIT_MEMORY, JSON.stringify({ key: fitMemoryKey(decks), b: bridgeZoom, z: fitZoom, ...fitCache })); } catch {}
}
// A fitted station is as tall as the room down to the window's foot, its decks
// on top as they are and the ground at the bottom. min-height leaves the
// padding out and is in the station's own units, under its zoom.
function reachWindowFoot(box) {
  const maxH = fitHeight(box);
  if (!maxH) return;
  const zoom = Number(box.style.zoom) || 1, css = getComputedStyle(box);
  const padding = parseFloat(css.paddingTop) + parseFloat(css.paddingBottom);
  box.style.minHeight = `${Math.max(0, Math.floor(maxH / zoom - padding))}px`;
}
// Draws the station: on the grid, or, with none, deck under deck as tall as needed.
function drawRooms(box, decks, grid, now, vs, small) {
  const u = grid ? grid.u : small ? 2 : 3;
  box.replaceChildren();
  box.classList.toggle("fit", !!grid);
  box.style.setProperty("--scale", String(u));
  const shaft = el("div", { class: "shaft" }, el("div", { class: "car", id: "car", "aria-hidden": "true" }));
  box.append(backdrop(), shaft);
  const room = (k, isFirst) => {
    const r = k.startsWith("#") ? renderAmbient(k, u, isFirst) : renderRoom(k, now, vs, u, isFirst);
    if (grid) Object.assign(r.style, { flex: "none", width: `${spanWidth(grid, grid.span[k])}px` });
    return r;
  };
  // A deck's rooms in a row, with a door between neighbours; the first room of a line opens on the shaft.
  const roomRow = (items, opensOnShaft) => el("div", { class: "row" }, items.flatMap((k, i) => i === 0 ? [room(k, opensOnShaft)] : [el("div", { class: "door", "aria-hidden": "true" }), room(k, false)]));
  // Each deck is numbered, under a riveted beam with position lights.
  const deckLabel = label => el("div", { class: "group-label pixel" }, el("span", { text: label }), el("span", { class: "beam" }), el("span", { class: "deck-light" }), el("span", { class: "deck-light green" }));
  const rows = grid
    ? el("div", { class: "rows" }, grid.lines.map(line => el("div", { class: "deck-line" }, line.segs.flatMap((seg, i) => {
        const part = el("div", { class: "group deck-part" }, deckLabel(seg.label), roomRow(seg.items, i === 0));
        return i === 0 ? [part] : [el("div", { class: "door deck-door", "aria-hidden": "true" }), part];
      }))))
    : el("div", { class: "rows" }, decks.map(d => el("div", { class: "group" }, deckLabel(d.label), roomRow(d.items, true))));
  box.append(rows);
  box.append(el("div", { class: `daylight ${dayPhase()}`, "aria-hidden": "true" }));
}
// ---------- rooms that move or grow ----------
// A redraw rebuilds every room, so a room that grows (a new session, a longer
// sign) or moves to another place would jump. Each room is first drawn where
// and how big it was, then glides to its new place and size (FLIP). Whatever
// measures the rooms (robots, tubes, capsules) waits until they have settled.
const ROOM_GLIDE_MS = 350;
let roomsSettleAt = 0;
function roomRects(box) {
  const base = box.getBoundingClientRect();
  return new Map([...box.querySelectorAll(".room[data-folder]")].map(r => {
    const b = rectIn(r);
    return [r.dataset.folder, { left: b.left - base.left, top: b.top - base.top, width: b.width, height: b.height }];
  }));
}
function glideRooms(box, before) {
  if (!before.size || document.body.classList.contains("no-motion")) return;
  const after = roomRects(box);
  let moved = false;
  box.querySelectorAll(".room[data-folder]").forEach(r => {
    const was = before.get(r.dataset.folder), now = after.get(r.dataset.folder);
    if (!was || !now || !now.width || !now.height) return;
    const dx = was.left - now.left, dy = was.top - now.top, sx = was.width / now.width, sy = was.height / now.height;
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1 && Math.abs(sx - 1) < .01 && Math.abs(sy - 1) < .01) return;
    moved = true;
    r.style.transformOrigin = "0 0";
    r.style.transform = `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`;
    r.getBoundingClientRect();
    r.style.transition = `transform ${ROOM_GLIDE_MS}ms cubic-bezier(.2, .7, .2, 1)`;
    r.style.transform = "";
    setTimeout(() => { r.style.transition = ""; r.style.transformOrigin = ""; }, ROOM_GLIDE_MS + 50);
  });
  if (moved) roomsSettleAt = performance.now() + ROOM_GLIDE_MS + 30;
}
// Runs fn on the next frame, or once the rooms have stopped gliding.
function whenSettled(fn) {
  requestAnimationFrame(() => {
    const wait = roomsSettleAt - performance.now();
    if (wait > 0) setTimeout(fn, wait); else fn();
  });
}

function renderStation(now, vs) {
  const gen = ++stationGen;
  const box = document.getElementById("station");
  const before = roomRects(box);
  const small = window.matchMedia("(max-width: 720px)").matches;
  const motion = !document.body.classList.contains("no-motion");
  const decks = arrangedDecks();
  const draw = plan => drawRooms(box, decks, plan, now, vs, small);
  // On a desktop screen the station fills the window (choosePlan); when no
  // plan fits, it flows as tall as it needs and the page scrolls.
  if (view === "station" && window.innerWidth >= FIT_MIN_WIDTH) document.body.classList.add("fit");
  // The station is measured at its own height, then reaches down to the
  // window's foot, so its ground lies at the bottom of the screen.
  box.style.minHeight = "";
  recallFit(decks);
  const plan = fitHeight(box) ? fitWithBridge(box, decks, vs, draw) : (setBridgeZoom(1), null);
  if (!plan) { box.style.zoom = ""; draw(null); }
  else { reachWindowFoot(box); rememberFit(decks); }
  document.body.classList.toggle("fit", !!plan);
  placeLegend(!!plan);
  glideRooms(box, before);
  const u = plan ? plan.u : small ? 2 : 3;
  whenSettled(() => {
    if (gen !== stationGen) return;
    mountActors(box, motion ? vs.filter(s => s.vstate === "standby") : [], u, small, motion ? vs.filter(s => s.vstate === "working" || s.vstate === "waiting") : []);
    celebrate(box, now);
    if (motion) playFx(box); else pendingFx.length = 0;
    if (motion && !small) addCleaner(box);
  });
  // Orders in the shaft: one being handed over waits at the top of the shaft;
  // once delivered it rides down to its room once, and is gone. A redraw never
  // drops the same capsule twice (droppedCapsules), and one in mid-fall goes
  // on from where it was (rideDelay).
  drawTubes(box, now, gen);
  const waiting = orders.concat(demo.orders).filter(o => o.status === "claimed");
  const arriving = orders.concat(demo.orders).filter(o => o.status === "delivered" && now - (o.deliveredAt || o.updatedAt || 0) < IN_TRANSIT_MS && !droppedCapsules.has(o.id));
  // A ride whose order no longer arrives (it landed while the station was not
  // shown, or went out of transit) is forgotten.
  for (const key of rideStarts.keys()) if (key.startsWith("drop:") && !arriving.some(o => key === `drop:${o.id}`)) rideStarts.delete(key);
  if (small || (!waiting.length && !arriving.length)) return;
  whenSettled(() => {
    if (gen !== stationGen) return;
    waiting.forEach((o, i) => box.append(el("div", { class: "capsule waiting", title: `En cola: ${o.text} → ${deptOf(o.folder).name}`, style: { top: `${10 + i * 26}px` } }, spr(CAPV, capPal("#6fe3f5"), 3))));
    for (const o of arriving) {
      // Each new capsule starts its fall a moment after the one before.
      if (!rideStarts.has(`drop:${o.id}`)) { lastDropAt = Math.max(performance.now(), lastDropAt + DROP_GAP_MS); rideStarts.set(`drop:${o.id}`, lastDropAt); }
      if (performance.now() - rideStarts.get(`drop:${o.id}`) >= DROP_MS) { landCapsule(o.id); continue; }
      const room = box.querySelector(`[data-folder="${CSS.escape(o.folder || "")}"]`);
      const depth = room ? rectIn(room).bottom - box.getBoundingClientRect().top - 40 : box.clientHeight - 40;
      const capsule = el("div", { class: "capsule dropping", title: `${o.text} → ${deptOf(o.folder).name}`, style: { animationDelay: rideDelay(`drop:${o.id}`), "--d": `${Math.max(40, depth)}px` } }, spr(CAPV, capPal("#7fd6a0"), 3));
      capsule.addEventListener("animationend", () => { landCapsule(o.id); capsule.remove(); });
      box.append(capsule);
    }
  });
}
const droppedCapsules = new Set();
// When each capsule's ride began, in performance.now() time, so a redraw (any
// change on the station, such as a new order) carries a moving capsule on from
// where it was instead of starting its ride over: its animation starts that
// long ago, with a negative delay. DROP_MS is the fall's length in the CSS.
const rideStarts = new Map();
const DROP_MS = 3200, DROP_GAP_MS = 1200;
let lastDropAt = 0;
function rideDelay(key) {
  if (!rideStarts.has(key)) rideStarts.set(key, performance.now());
  return `${(rideStarts.get(key) - performance.now()) / 1000}s`;
}
function landCapsule(id) {
  droppedCapsules.add(id);
  rideStarts.delete(`drop:${id}`);
}

// ---------- celebrations ----------
// A handoff issue that closed, or an order whose session finished its turn
// after receiving it, gets a short burst of sparks once, on the room or desk.
const CELEBRATE_WINDOW_MS = 15 * 60 * 1000;
let celebrated = new Set();
try { celebrated = new Set(JSON.parse(localStorage.getItem("office-celebrated") || "[]")); } catch {}
function celebrate(box, now) {
  const events = [];
  for (const c of handoffs.closedRecently || []) {
    if (now - (c.closedAt || 0) < CELEBRATE_WINDOW_MS) events.push({ key: `issue:${c.folder}#${c.number}`, target: `[data-folder="${CSS.escape(c.folder)}"]`, label: `#${c.number} cerrada` });
  }
  for (const o of orders) {
    if (o.status !== "delivered" || !o.deliveredTo || !o.deliveredAt) continue;
    const s = sessions.find(x => x.sessionId === o.deliveredTo);
    if (!s || s.state !== "idle" || (s.lastEventAt || 0) < o.deliveredAt + 15000 || now - (s.lastEventAt || 0) > CELEBRATE_WINDOW_MS) continue;
    events.push({ key: `order:${o.id}`, target: `[data-session="${CSS.escape(s.sessionId)}"]`, fallback: `[data-folder="${CSS.escape(s.folder || "")}"]`, label: tr("Done!") });
  }
  const fresh = events.filter(e => !celebrated.has(e.key));
  if (!fresh.length) return;
  const base = box.getBoundingClientRect();
  fresh.forEach((e, i) => {
    celebrated.add(e.key);
    const target = box.querySelector(e.target) || (e.fallback && box.querySelector(e.fallback));
    if (!target || document.body.classList.contains("no-motion")) return;
    spark(box, target, e.label, i);
  });
  try { localStorage.setItem("office-celebrated", JSON.stringify([...celebrated].slice(-200))); } catch {}
}
function spark(box, target, label, i = 0) {
    const base = box.getBoundingClientRect();
    const r = rectIn(target);
    // Several bursts at once go off one after another (i).
    const delay = `${i * .4}s`;
    const burst = el("div", { class: "burst", style: { left: `${r.left - base.left + Math.min(r.width / 2, 60)}px`, top: `${r.top - base.top + 20}px` } },
      el("span", { class: "burst-label pixel", text: label, style: { animationDelay: delay } }),
      Array.from({ length: 12 }, (_, k) => { const ang = (k / 12) * Math.PI * 2; return el("i", { style: { "--dx": `${Math.round(Math.cos(ang) * 34)}px`, "--dy": `${Math.round(Math.sin(ang) * 26)}px`, "--c": ["#ffb43a", "#6fe3f5", "#7fd6a0", "#f28fb1"][k % 4], animationDelay: delay } }); }));
    box.append(burst);
    setTimeout(() => burst.remove(), 3200);
    setTimeout(() => sfx("celebrate"), i * 400);
}

// ---------- sounds (off by default) ----------
let soundOn = false, audio = null;
function ensureAudio() { if (!audio) { try { audio = new (window.AudioContext || window.webkitAudioContext)(); } catch { audio = null; } } if (audio && audio.state === "suspended") audio.resume(); return audio; }
function tone(freq, start, dur, type, gain, toFreq) {
  const ctx = audio, t0 = ctx.currentTime + start;
  const osc = ctx.createOscillator(), amp = ctx.createGain();
  osc.type = type; osc.frequency.setValueAtTime(freq, t0);
  if (toFreq) osc.frequency.linearRampToValueAtTime(toFreq, t0 + dur);
  amp.gain.setValueAtTime(gain, t0); amp.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  osc.connect(amp).connect(ctx.destination); osc.start(t0); osc.stop(t0 + dur + .02);
}
// Only what happens for real sounds: a robot waiting for your OK (ding), one
// starting to work, one arriving, a new order, a new handoff, a delivered
// order (capsule) and finished work (celebrate). The robots' walks and lift
// rides are silent.
function sfx(name) {
  if (!soundOn || !ensureAudio()) return;
  if (name === "ding") { tone(880, 0, .14, "sine", .12); tone(1320, .14, .22, "sine", .1); }
  else if (name === "work") { tone(440, 0, .08, "square", .035); tone(660, .08, .1, "square", .035); }
  else if (name === "arrive") { [523, 659, 784].forEach((f, i) => tone(f, i * .06, .1, "sine", .07)); }
  else if (name === "order") { tone(600, 0, .18, "triangle", .07, 900); tone(900, .2, .12, "sine", .05); }
  else if (name === "handoff") { tone(988, 0, .08, "sine", .08); tone(740, .1, .16, "sine", .08); }
  else if (name === "handoffs") { tone(740, 0, .08, "sine", .08); tone(988, .09, .08, "sine", .08); tone(1175, .18, .1, "sine", .08); tone(988, .3, .18, "sine", .07); }
  else if (name === "capsule") { tone(520, 0, .06, "square", .04); tone(780, .07, .08, "square", .04); }
  else if (name === "celebrate") { [660, 880, 1100, 1320].forEach((f, i) => tone(f, i * .08, .12, "triangle", .07)); }
}
function setSound(isOn, isSaved) {
  soundOn = isOn;
  const b = document.getElementById("sound-btn");
  b.setAttribute("aria-pressed", String(isOn));
  b.textContent = isOn ? tr("SOUND: ON") : tr("SOUND: OFF");
  if (isSaved) try { localStorage.setItem("office-sound", isOn ? "on" : "off"); } catch {}
}
// New waiting sessions ring; newly delivered orders pop. The first data load is silent.
// Changes the station shows with a short effect wait in pendingFx until it is drawn.
let heardWaiting = null, heardDelivered = null, seenSessions = null, sessionsRead = false;
const pendingFx = [];
function noteTransitions(vs) {
  const next = new Map(vs.map(s => [s.sessionId, { v: s.vstate, drones: (s.drones || []).length }]));
  if (seenSessions) for (const s of vs) {
    const before = seenSessions.get(s.sessionId), after = next.get(s.sessionId);
    if (!before) { if (s.vstate !== "closed") pendingFx.push({ kind: "in", id: s.sessionId }); continue; }
    if (before.v === "working" && after.v === "standby") pendingFx.push({ kind: "done", id: s.sessionId });
    if (before.v !== "closed" && after.v === "closed") pendingFx.push({ kind: "out", id: s.sessionId });
    if (after.drones > before.drones) pendingFx.push({ kind: "drone", id: s.sessionId });
  }
  seenSessions = next;
  if (pendingFx.length > 30) pendingFx.splice(0, pendingFx.length - 30);
}
function playFx(box) {
  pendingFx.splice(0).forEach((f, i) => {
    const id = CSS.escape(f.id);
    const target = box.querySelector(`.actor[data-session="${id}"]:not([hidden])`) || box.querySelector(`.slot[data-session="${id}"]`);
    if (!target) return;
    if (f.kind === "done") return confetti(box, target, i);
    if (f.kind === "drone") { const drones = target.querySelectorAll(".drone"); if (drones.length) teleport(box, drones[drones.length - 1], "in"); return; }
    teleport(box, target, f.kind);
  });
}
function confetti(box, target, i) {
  const base = box.getBoundingClientRect(), r = rectIn(target);
  const burst = el("div", { class: "confetti", style: { left: `${r.left - base.left + Math.min(r.width / 2, 40)}px`, top: `${r.top - base.top + 6}px` } },
    Array.from({ length: 16 }, (_, k) => el("i", { style: { "--dx": `${Math.round((Math.random() - .5) * 70)}px`, "--up": `${-Math.round(14 + Math.random() * 22)}px`, "--c": ["#ffb43a", "#6fe3f5", "#7fd6a0", "#f28fb1", "#c9a7ff"][k % 5], animationDelay: `${i * .3}s` } })));
  box.append(burst);
  setTimeout(() => burst.remove(), 2200);
}
function teleport(box, target, kind) {
  const base = box.getBoundingClientRect(), r = rectIn(target);
  const b = el("div", { class: `teleport ${kind}`, style: { left: `${r.left - base.left}px`, top: `${r.top - base.top}px`, width: `${r.width}px`, height: `${r.height}px` } },
    Array.from({ length: 10 }, (_, k) => el("i", { style: { animationDelay: `${(hashOf(kind + k) * .25).toFixed(2)}s` } })));
  box.append(b);
  setTimeout(() => b.remove(), 1300);
}
let heardWorking = null, heardRobots = null, heardOrders = null, heardHandoffs = null;
// A robot's "starts working" sounds once in a while at most, so a session that
// goes in and out of work many times in a row does not keep sounding.
const WORK_SOUND_EVERY_MS = 2 * 60 * 1000;
const workSoundedAt = new Map();
// When new handoffs arrived, and how many: the coordinator's helper shows it for a moment.
let helperAlert = null;
const HELPER_ALERT_MS = 12000;
function listenForEvents(vs) {
  const isNew = (now, before) => !!before && [...now].some(id => !before.has(id));
  const robots = new Set(vs.filter(s => s.vstate !== "closed" && s.folder !== COORDINATION).map(s => s.sessionId));
  // A robot that arrives working sounds as arriving only.
  const working = new Set(vs.filter(s => s.vstate === "working" && heardRobots?.has(s.sessionId)).map(s => s.sessionId));
  const waiting = new Set(vs.filter(s => s.vstate === "waiting").map(s => s.sessionId));
  const delivered = new Set(orders.filter(o => o.status === "delivered").map(o => o.id));
  const all = new Set(orders.map(o => o.id));
  // The handoffs count from their first catalog on, so the one the page opens with is silent.
  const issues = handoffs.scannedAt ? new Set(Object.entries(handoffs.byFolder || {}).flatMap(([f, list]) => (Array.isArray(list) ? list : []).map(i => `${f}#${i.number}`))) : null;
  const nowMs = Date.now();
  const startedWork = heardWorking ? [...working].filter(id => !heardWorking.has(id) && nowMs - (workSoundedAt.get(id) || 0) >= WORK_SOUND_EVERY_MS) : [];
  startedWork.forEach(id => workSoundedAt.set(id, nowMs));
  // However many handoffs one catalog brings, they sound once: one sound for one, another for several.
  const newHandoffs = issues && heardHandoffs ? [...issues].filter(id => !heardHandoffs.has(id)).length : 0;
  const heard = [
    isNew(waiting, heardWaiting) && "ding",
    isNew(robots, heardRobots) && "arrive",
    startedWork.length && "work",
    isNew(all, heardOrders) && "order",
    isNew(delivered, heardDelivered) && "capsule",
    newHandoffs > 1 ? "handoffs" : newHandoffs === 1 && "handoff",
  ].filter(Boolean);
  if (newHandoffs) helperAlert = { at: Date.now(), n: newHandoffs };
  heard.forEach((name, i) => setTimeout(() => sfx(name), i * 350));
  heardWaiting = waiting; heardDelivered = delivered; heardRobots = robots; heardOrders = all;
  // Working is kept for the robots already known, so the next read hears only real starts.
  heardWorking = new Set(vs.filter(s => s.vstate === "working").map(s => s.sessionId));
  if (issues) heardHandoffs = issues;
}

// ---------- idle robots: a small state machine per robot ----------
// Each idle robot decides on its own when to stop, where to walk and how fast.
// A robot idle for a while sometimes calls the elevator, rides to the canteen,
// rests and rides back. Turning is instant: the sprite never squeezes through
// a zero-width frame. State survives re-renders, keyed by session.
const TICK_MS = 1000 / 12;
const actors = new Map();
const lift = { y: 0, queue: [], phase: "idle", until: 0, rider: null };
let world = null, liftCar = null, actorLoop = 0;
const rand = (a, b) => a + Math.random() * (b - a);

// A standing robot that can walk: two frames (standing, legs apart), a visor
// scanner, and a shadow under it. Shared by the robots that
// wander and by those walking in to their desk.
function walker(s, u) {
  const size = { width: `${14 * u}px`, height: `${18 * u}px` };
  const frames = [STAND, STEP].map((rows, i) => el("div", { style: Object.assign({ position: i ? "absolute" : "relative", left: 0, top: 0, visibility: i ? "hidden" : "visible" }, size) }, robotParts(s, "standby", "front", rows, 0, 0, u)));
  const scan = scanner(5, 4, u, (-hashOf(s.sessionId) * 4.5).toFixed(2) + "s");
  const flip = el("div", { class: "actor-flip", style: { "--u": u + "px" } }, frames, scan);
  return { flip, frames, shadow: shadow(3, 17.3, 8, u) };
}
// Walking swaps the two frames every three ticks; standing, it shows the first.
function stepWalker(w, walking) {
  w.step = walking ? ((w.step || 0) + 1) % 6 : 0;
  const shown = walking && w.step >= 3 ? 1 : 0;
  w.frames.forEach((f, i) => { f.style.visibility = i === shown ? "visible" : "hidden"; });
}

// A robot that starts working walks from where it was in its room to its desk;
// the desk shows no robot until it gets there. State survives redraws.
const commuters = new Map();
const COMMUTE_SPEED = 34, COMMUTE_MAX_MS = 8000;
function mountCommuters(box, layer, base, busy, u) {
  for (const [id, c] of commuters) {
    const slot = box.querySelector(`.slot[data-session="${CSS.escape(id)}"]`);
    const s = busy.find(x => x.sessionId === id);
    if (!slot || !s || !world.rooms[c.room] || performance.now() - c.startedAt > COMMUTE_MAX_MS) { commuters.delete(id); continue; }
    c.target = rectIn(slot).left - base.left + 2 * u;
    const w = walker(s, u);
    Object.assign(c, w, { slot });
    c.el = el("div", { class: "actor commuter", "aria-hidden": "true" }, w.shadow, w.flip);
    slot.classList.add("arriving");
    layer.append(c.el);
    drawCommuter(c);
  }
}
function drawCommuter(c) {
  c.el.style.transform = `translate(${Math.round(c.x)}px, ${Math.round(floorY(c.room))}px)`;
  c.flip.style.transform = c.dir < 0 ? "scaleX(-1)" : "none";
  stepWalker(c, true);
}
function tickCommuters(dt) {
  for (const [id, c] of commuters) {
    if (!c.el || !c.el.isConnected) continue;
    const delta = c.target - c.x, move = COMMUTE_SPEED * dt;
    if (Math.abs(delta) <= move || performance.now() - c.startedAt > COMMUTE_MAX_MS) {
      c.el.remove(); c.slot.classList.remove("arriving"); commuters.delete(id);
      continue;
    }
    c.dir = delta > 0 ? 1 : -1; c.x += Math.sign(delta) * move;
    drawCommuter(c);
  }
}

function mountActors(box, idle, u, small, busy = []) {
  liftCar = box.querySelector("#car");
  const base = box.getBoundingClientRect(), shaftEl = box.querySelector(".shaft");
  const rooms = {};
  box.querySelectorAll(".room[data-folder]").forEach(r => {
    const b = rectIn(r);
    rooms[r.dataset.folder] = { left: b.left - base.left, right: b.right - base.left, floor: b.bottom - base.top - 17 };
  });
  const shaftBox = rectIn(shaftEl);
  // Robots wait for the lift inside their room, at the shaft door, never in the shaft itself.
  world = { rooms, u, small, spriteH: 18 * u, spriteW: 14 * u, shaftX: shaftBox.left - base.left + 6, shaftTop: shaftBox.top - base.top, liftDoorX: shaftBox.right - base.left + 14 };
  const layer = el("div", { class: "actor-layer" });
  box.append(layer);
  const keep = new Set(idle.map(s => s.sessionId));
  for (const [id, a] of [...actors]) {
    if (keep.has(id)) continue;
    // A robot that went to work walks to its desk, if it is in its own room and in sight.
    if (busy.some(s => s.sessionId === id) && a.room === a.home && !a.hidden && rooms[a.room]) commuters.set(id, { room: a.room, x: a.x, dir: a.dir, startedAt: performance.now() });
    actors.delete(id);
  }
  lift.queue = lift.queue.filter(a => keep.has(a.id));
  idle.forEach(s => {
    const home = rooms[s.folder];
    if (!home) return;
    let a = actors.get(s.sessionId);
    if (!a) {
      const pod = box.querySelector(`.slot[data-session="${CSS.escape(s.sessionId)}"]`); const podRect = pod && rectIn(pod);
      const startX = podRect ? podRect.left - base.left : rand(home.left + 30, Math.max(home.left + 40, home.right - 60));
      a = { id: s.sessionId, home: s.folder, room: s.folder, x: startX, dir: Math.random() < .5 ? 1 : -1, state: "pause", until: performance.now() + rand(500, 6000), target: 0, speed: 20, step: 0, nextVisitAt: Date.now() + rand(4, 12) * 60000 };
      actors.set(s.sessionId, a);
    }
    a.session = s;
    if (!rooms[a.room]) { a.room = a.home; a.state = "pause"; a.hidden = false; }
    const r = rooms[a.room];
    // Rooms can move or resize between redraws; the robot keeps its place within its room.
    // Robots on their way to or from the lift keep their position across a redraw.
    const inRoom = a.state !== "toShaft" && a.state !== "waitLift" && a.state !== "fromShaft";
    if (inRoom && typeof a.rel === "number") a.x = r.left + a.rel * (r.right - r.left);
    if (inRoom) a.x = Math.min(Math.max(a.x, r.left + 12), r.right - world.spriteW - 12);
    a.traits = personality(s);
    const w = walker(s, u);
    a.flip = w.flip; a.frames = w.frames;
    a.zz = zzz();
    a.zz.style.right = "-4px"; a.zz.style.top = "-4px"; a.zz.hidden = true;
    a.el = el("button", { class: "actor", type: "button", "data-session": s.sessionId, title: `${robotName(s)} · ${s.title || tr("Session")} · ${tr("Standing by")}`, "aria-label": `${robotName(s)}, ${s.title || tr("Session")}, ${tr("standing by")}`, onclick: () => openSheet(s.sessionId) }, w.shadow, a.flip, a.zz);
    layer.append(a.el);
    drawActor(a);
  });
  mountCommuters(box, layer, base, busy, u);
  if (liftCar) liftCar.style.top = `${Math.round(lift.y)}px`;
  // A redraw builds a new car: put back the robot that was riding it.
  if ((lift.phase === "carry" || lift.phase === "alight") && lift.rider) showRider(lift.rider);
  if (!actorLoop) actorLoop = setInterval(tickActors, TICK_MS);
}

function floorY(room) { return world.rooms[room].floor - world.spriteH; }
// Robots in, or on their way to, a shared room.
function seatsTaken(kind) { return [...actors.values()].filter(a => a.room === kind || a.goal === kind).length; }
// Where the n-th visitor stands: on the hangar's pads (the first items on its
// floor), or along the canteen's bar.
function seatX(kind, seat) {
  const r = world.rooms[kind], u = world.u;
  if (kind === "#hangar") return r.left + 15 + Math.min(seat, 1) * (18 * u + 12) + 2 * u;
  return r.left + 30 + Math.min(seat, MAX_VISITORS - 1) * 36;
}

// A robot idle for a while sometimes leaves its room: to the hangar to
// recharge, or to the canteen to rest (in the small hours, to sleep there).
function decide(a, now) {
  const r = world.rooms[a.room];
  const idleFor = Date.now() - (a.session.lastEventAt || Date.now());
  const sleepy = isSmallHours();
  if (a.room.startsWith("#")) { a.sleeping = false; a.goal = a.home; a.state = "toShaft"; return; }
  const t = a.traits || { speedMul: 1, pauseMul: 1, social: .5 };
  // A robot idle for a while sometimes stops where it is for a long nap.
  a.napping = false;
  if (a.room === a.home && idleFor > SLEEP_AFTER_MS && Math.random() < .35) { a.napping = true; a.state = "pause"; a.until = now + rand(60000, 180000); return; }
  const isIdleEnough = sleepy ? idleFor > 5 * 60000 : idleFor > CANTINA_AFTER_MS && Date.now() > a.nextVisitAt;
  if (!world.small && a.room === a.home && isIdleEnough && Math.random() < (sleepy ? .5 : .05 + t.social * .3)) {
    const order = sleepy ? ["#canteen"] : Math.random() < .45 ? ["#hangar", "#canteen"] : ["#canteen", "#hangar"];
    const dest = order.find(k => world.rooms[k] && seatsTaken(k) < (k === "#canteen" ? (sleepy ? 4 : MAX_VISITORS) : 2));
    if (dest) { a.goal = dest; a.state = "toShaft"; return; }
  }
  const span = r.right - r.left - world.spriteW - 24;
  let target = r.left + 12 + Math.random() * span;
  if (Math.abs(target - a.x) < 30) target = Math.min(r.right - world.spriteW - 12, a.x + 60);
  a.target = target; a.speed = rand(12, 30) * t.speedMul; a.state = "walk";
}

function tickActors() {
  if (!world || document.hidden || view !== "station") return;
  const now = performance.now(), dt = TICK_MS / 1000;
  updateLift(now, dt);
  tickCommuters(dt);
  for (const a of actors.values()) {
    if (!a.el || !a.el.isConnected) continue;
    if (a.state === "pause" && now >= a.until) decide(a, now);
    if (a.state === "walk" || a.state === "toShaft" || a.state === "fromShaft") {
      const goalX = a.state === "toShaft" ? world.liftDoorX : a.target;
      const delta = goalX - a.x, move = a.speed * dt;
      if (Math.abs(delta) <= move) {
        a.x = goalX;
        if (a.state === "toShaft") { a.state = "waitLift"; lift.queue.push(a); }
        else if (a.state === "fromShaft" && a.room.startsWith("#")) {
          // Rest (or sleep) in the canteen; charge for a while on a hangar pad.
          a.sleeping = a.room === "#canteen" && isSmallHours();
          a.state = "pause"; a.dir = 1;
          a.until = now + (a.sleeping ? rand(3, 10) * 60000 : a.room === "#hangar" ? rand(30000, 70000) : rand(20000, 60000));
        }
        else { a.state = "pause"; a.until = now + (Math.random() < .2 ? rand(10000, 20000) : rand(2000, 9000)) * (a.traits?.pauseMul || 1); }
      } else if (a.state === "walk" && meetNeighbour(a, now)) {
        // stopped for a chat; meetNeighbour already turned both robots
      } else {
        a.dir = delta > 0 ? 1 : -1;
        a.x += Math.sign(delta) * move;
        if (a.state === "toShaft") a.speed = a.speed || 22;
      }
    }
    drawActor(a);
  }
}

// Two sociable robots that cross in a room stop facing each other for a moment.
function meetNeighbour(a, now) {
  if ((a.traits?.social || 0) < .55 || now < (a.chatCooldown || 0)) return false;
  for (const b of actors.values()) {
    if (b === a || b.room !== a.room || b.hidden || !b.el || !b.el.isConnected) continue;
    if ((b.traits?.social || 0) < .4 || now < (b.chatCooldown || 0) || Math.abs(b.x - a.x) > 26) continue;
    const stay = rand(3000, 7000);
    for (const [r, other] of [[a, b], [b, a]]) {
      r.dir = other.x >= r.x ? 1 : -1;
      r.state = "pause"; r.until = now + stay; r.chatCooldown = now + stay + 45000;
    }
    return true;
  }
  return false;
}

// The robot riding the lift is drawn inside the car for the whole trip.
function showRider(a) {
  if (!liftCar) return;
  if (!a || !a.session) { liftCar.replaceChildren(); return; }
  const u = world.u;
  liftCar.replaceChildren(el("div", { class: "rider", style: { width: `${14 * u}px`, height: `${18 * u}px` } }, robotParts(a.session, "standby", "front", STAND, 0, 0, u)));
}
// A rider whose robot or rooms are gone (a closed session, a room removed
// from the config) is dropped instead of stopping the lift for good.
function isRideValid(a) {
  return !!a && actors.get(a.id) === a && !!world.rooms[a.room] && !!world.rooms[a.goal];
}
function updateLift(now, dt) {
  if (lift.phase === "idle") lift.queue = lift.queue.filter(isRideValid);
  if (lift.phase === "idle" && lift.queue.length) { lift.rider = lift.queue.shift(); lift.phase = "fetch"; }
  if (lift.phase === "idle") return;
  const a = lift.rider, speed = 70 * dt;
  if (!isRideValid(a)) {
    if (a) { a.hidden = false; a.goal = null; if (world.rooms[a.room]) a.state = "pause"; }
    showRider(null); lift.phase = "idle"; lift.rider = null;
    return;
  }
  // The car's floor stops level with the room's floor.
  const carHeight = liftCar ? liftCar.offsetHeight : 66;
  const stopY = room => floorY(room) - world.shaftTop + world.spriteH - carHeight + 8;
  const moveTo = y => { const d = y - lift.y; if (Math.abs(d) <= speed) { lift.y = y; return true; } lift.y += Math.sign(d) * speed; return false; };
  if (lift.phase === "fetch" && moveTo(stopY(a.room))) { lift.phase = "board"; lift.until = now + 800; }
  else if (lift.phase === "board" && now >= lift.until) { a.hidden = true; showRider(a); lift.phase = "carry"; }
  else if (lift.phase === "carry" && moveTo(stopY(a.goal))) { lift.phase = "alight"; lift.until = now + 800; }
  else if (lift.phase === "alight" && now >= lift.until) {
    showRider(null);
    a.room = a.goal; a.goal = null; a.hidden = false; a.x = world.liftDoorX;
    const r = world.rooms[a.room];
    if (a.room.startsWith("#")) a.target = seatX(a.room, seatsTaken(a.room) - 1);
    else { a.target = rand(r.left + 30, Math.max(r.left + 40, r.right - 80)); a.nextVisitAt = Date.now() + rand(6, 15) * 60000; }
    a.speed = rand(16, 26); a.state = "fromShaft";
    lift.phase = "idle"; lift.rider = null;
  }
  if (liftCar) liftCar.style.top = `${Math.round(lift.y)}px`;
}

function drawActor(a) {
  if (!a.el) return;
  a.el.hidden = !!a.hidden;
  if (a.zz) a.zz.hidden = !(a.state === "pause" && (a.napping || (a.sleeping && a.room === "#canteen")));
  a.el.classList.toggle("charging", a.room === "#hangar" && a.state === "pause");
  // A robot charging in the hangar stands on top of its pad (4 pixels high).
  const isOnPad = a.room === "#hangar" && a.state === "pause";
  const y = floorY(a.room) - (isOnPad ? 3 * world.u : 0);
  const r = world.rooms[a.room];
  if (r && r.right > r.left) a.rel = (a.x - r.left) / (r.right - r.left);
  a.el.style.transform = `translate(${Math.round(a.x)}px, ${Math.round(y)}px)`;
  a.flip.style.transform = a.dir < 0 ? "scaleX(-1)" : "none";
  stepWalker(a, a.state === "walk" || a.state === "toShaft" || a.state === "fromShaft");
}

function withZ(art, color) {
  return el("div", { style: { position: "relative" } }, art, el("span", { style: { position: "absolute", right: "-8px", top: "-8px", color, font: "11px/1 Silkscreen,monospace" }, text: "zZ" }));
}

function renderLegend() {
  const l = document.getElementById("legend"); if (l.childElementCount) return;
  const opus = MODEL_FAMILY_COLORS.Opus;
  // Every cell has the same shape: its drawing in a box of one height, sitting
  // on its bottom, then its name and at most a few words under it.
  const item = (art, label, color, sub, isNarrow) => el("div", { class: "legend-item" + (isNarrow ? " narrow" : "") },
    el("div", { class: "legend-art" }, art),
    el("span", { class: "legend-name", style: { color: color || "#c9d2e0" }, text: label }),
    el("small", { text: sub || "" }));
  const block = (title, ...items) => el("div", { class: "legend-block" }, el("span", { class: "legend-title", text: tr(title) }), el("div", { class: "legend-grid" }, ...items));
  l.append(el("span", { class: "box-title" }, tr("LEGEND")),
    block("STATES",
      item(spr(TYPE, robotPal(opus, "working"), 2), tr("Working"), ST.working.color),
      item(spr(RAISE, robotPal(opus, "waiting"), 2), tr("Waiting"), ST.waiting.color, tr("for your OK")),
      item(spr(STAND, robotPal(opus, "standby"), 2), tr("Standing by"), ST.standby.color, tr("idle")),
      item(withZ(spr(STAND, robotPal(opus, "standby"), 2), "#9fb0cf"), tr("Sleeping"), ST.standby.color, tr("0 to 6 h")),
      item(withZ(spr(SLUMP_P, robotPal(opus, "offline"), 2), "#e0564f"), tr("No signal"), ST.offline.color, tr("10 min silent")),
      item(spr(STOOL, STOOL_PAL, 3), tr("Closed"), ST.closed.color)),
    block("MODEL",
      ...["Opus", "Fable", "Sonnet", "Haiku", "Other"].map(f => item(spr(STAND, robotPal(MODEL_FAMILY_COLORS[f] || modelColor("claude-new"), "working"), 2), f === "Other" ? tr("Other") : f, null, f === "Other" ? tr("auto colour") : "", true))),
    block("SUBAGENTS AND ORDERS",
      item(el("div", { class: "drone" }, spr(DRONE, DRONE_PAL, 3), el("span", { class: "drone-tag", text: "agent" })), tr("Drone"), "var(--cyan)", tr("a subagent at work")),
      item(el("span", { class: "drone-cabinet", style: { "--slot-w": "14px", "--slot-h": "11px", gridTemplateColumns: "repeat(2, var(--slot-w))", cursor: "default" } }, el("i", { class: "cab-slot" }), el("i", { class: "cab-slot out" })), tr("Drone cabinet"), "var(--muted)", tr("lit: docked; empty: out")),
      item(spr(CAPH, capPal("#c9cfd9"), 3), tr("Capsule"), "var(--muted)", tr("order on its way"))));
}

let listShowClosed = false;
function renderList(now, vs) {
  const box = document.getElementById("list"); box.replaceChildren();
  const ORDER = { waiting: 0, working: 1, offline: 2, standby: 3, closed: 4 };
  const rows = vs.filter(s => listShowClosed || s.vstate !== "closed");
  const toggle = el("button", { class: "tab", type: "button", "aria-pressed": String(listShowClosed), onclick: () => { listShowClosed = !listShowClosed; renderList(Date.now(), viewSessions(Date.now())); } }, listShowClosed ? tr("HIDE CLOSED") : tr("SHOW CLOSED"));
  const inactive = vs.filter(s => isInactive(s, now));
  const disconnectAll = inactive.length ? el("button", { class: "btn btn-ghost", type: "button", title: tr("Removes from the station the sessions with no activity for more than 24 hours. One that is still open comes back as soon as it does something."), onclick: () => disconnectSessions(inactive.map(s => s.sessionId)) }, `${tr("DISCONNECT INACTIVE")} (${inactive.length})`) : null;
  box.append(el("div", { class: "list-tools" }, el("span", { class: "sub", text: `${pl(rows.length, "session", "sessions")} · ${tr("click a row to see its card")}` }), disconnectAll, toggle));
  if (!rows.length) { box.append(el("p", { class: "sub", text: tr("No sessions to show.") })); return; }
  const byDept = new Map();
  rows.forEach(s => { const k = s.folder || ""; if (!byDept.has(k)) byDept.set(k, []); byDept.get(k).push(s); });
  const depts = [...byDept.keys()].sort((a, c) => Math.min(...byDept.get(a).map(s => ORDER[s.vstate])) - Math.min(...byDept.get(c).map(s => ORDER[s.vstate])) || deptOf(a).name.localeCompare(deptOf(c).name, LANG));
  const tbody = el("tbody");
  depts.forEach(f => {
    const d = deptOf(f);
    tbody.append(el("tr", { class: "dept" }, el("td", { colspan: "6" }, el("span", { class: "plate", style: { borderColor: d.accent || "var(--ink)" } }, d.name.toUpperCase()))));
    byDept.get(f).sort((a, c) => ORDER[a.vstate] - ORDER[c.vstate] || (c.lastEventAt || 0) - (a.lastEventAt || 0)).forEach(s => {
      const st = ST[s.vstate];
      tbody.append(el("tr", { class: "row-s", tabindex: "0", onclick: () => openSheet(s.sessionId), onkeydown: e => { if (e.key === "Enter") openSheet(s.sessionId); } },
        el("td", {}, el("span", { class: "dotlbl", style: { color: st.color } }, el("i", { style: { background: st.color } }), st.label)),
        el("td", { class: "ttl", text: s.title || s.sessionId }),
        el("td", {}, el("span", { class: "dotlbl" }, el("i", { class: "swatch", style: { background: modelColor(s.model) } }), modelLabel(s.model))),
        el("td", { style: { color: isOldMod(s) ? "#ffb43a" : "var(--muted)" }, text: s.modVersion || "antiguo" }),
        el("td", { style: { color: "var(--muted)", whiteSpace: "nowrap" }, text: ago(s.vstate === "closed" ? s.endedAt : s.lastEventAt, now) }),
        el("td", { style: { color: "var(--cyan)" }, text: (s.drones || []).join(", ") })));
    });
  });
  box.append(el("table", {}, el("thead", {}, el("tr", {}, ["STATE", "SESSION", "MODEL", "MOD", "ACTIVITY", "DRONES"].map(h => el("th", { text: tr(h) })))), tbody));
}

// The periodic refresh keeps "X min ago" current but redraws the station at
// most every five minutes, so walking robots are not reset mid-route.
const STATION_REFRESH_MS = 5 * 60 * 1000;
// Something the station shows changed while a dialog held it still, or while
// the tab was hidden: it is redrawn once it can be seen again.
let isStationStale = false;
// How long the first draw waits for a snapshot that does not come, and how
// long later snapshots are gathered into one redraw.
const FIRST_DRAW_WAIT_MS = 2500, DRAW_BURST_MS = 120;
let lastStationRender = 0;
// The station waits for its first data before it is drawn (see start), so
// it is laid out once instead of once per snapshot that arrives.
let isStationReady = false;
function render(isPeriodic) {
  const now = Date.now(), vs = viewSessions(now);
  if (document.hidden && isStationReady) {
    renderHeader(now, vs);
    if (!isPeriodic) isStationStale = true;
    return;
  }
  renderHeader(now, vs);
  renderBridge(now, vs);
  if (view === "station" && !isStationReady) return;
  if (view === "station") {
    if (!isPeriodic || now - lastStationRender >= STATION_REFRESH_MS) { renderStation(now, vs); lastStationRender = now; }
    renderLegend();
  } else { pendingFx.length = 0; renderList(now, vs); }
}

// ---------- sheet and order form ----------
let form = null;
function openSheet(sessionId) {
  const s = sessions.find(x => x.sessionId === sessionId);
  form = { sessionId: s ? s.sessionId : null, proj: s ? s.folder : (Object.keys(DEPARTMENTS).find(k => !k.startsWith("#"))), role: "main", dest: s ? "chosen" : "any", target: s ? s.sessionId : "", modelMode: "session", model: "", text: "", msg: "", err: "", showForm: !s };
  renderModal();
}
// Every dialog goes through showModal: focus moves into it and comes back on
// close, and a click on the backdrop closes it only if the press also started
// there (dragging a text selection out of a field never closes it).
let modalReturnFocus = null, modalPressedBackdrop = false, modalOnClose = null;
function showModal(content, onClose) {
  const m = document.getElementById("modal");
  if (m.hidden) modalReturnFocus = document.activeElement;
  const hadFocusInside = m.contains(document.activeElement);
  m.hidden = false;
  m.setAttribute("role", "presentation");
  m.replaceChildren(content);
  modalOnClose = onClose || closeModal;
  m.onmousedown = e => { modalPressedBackdrop = e.target === m; };
  m.onclick = e => { if (e.target === m && modalPressedBackdrop) modalOnClose(); };
  content.querySelectorAll("[role=dialog]").forEach(d => d.setAttribute("aria-modal", "true"));
  if (!hadFocusInside) content.querySelector("input:not([disabled]), textarea, select, button")?.focus({ preventScroll: true });
}
function closeModal() {
  form = null; cfgForm = null; modalOnClose = null; browse = null; browseBack = null;
  const m = document.getElementById("modal");
  m.hidden = true; m.replaceChildren();
  if (modalReturnFocus?.isConnected) modalReturnFocus.focus({ preventScroll: true });
  modalReturnFocus = null;
  render(!isStationStale);
  isStationStale = false;
}
function renderModal() {
  if (!form) return closeModal();
  const now = Date.now(), s = sessions.find(x => x.sessionId === form.sessionId);
  const sheet = el("div", { class: "sheet", onclick: e => e.stopPropagation() });
  if (s) {
    const v = { ...s, vstate: vstate(s, now) };
    sheet.append(el("div", { class: "card", role: "dialog", "aria-label": tr("Session card") },
      el("div", { class: "card-head" }, el("span", { class: "box-title" }, tr("SESSION CARD")), el("button", { class: "btn btn-ghost", type: "button", onclick: closeModal }, tr("CLOSE"))),
      el("div", { style: { display: "flex", gap: "14px", alignItems: "flex-end" } },
        el("div", { style: { flex: "none", width: "114px", height: "100px", display: "flex", alignItems: "flex-end", justifyContent: "center", background: "linear-gradient(180deg,#232b3c,#1b2231)", border: "2px solid var(--ink)", boxShadow: "inset 0 -6px 0 #3a4356" } }, station(v, 3)),
        el("div", { style: { minWidth: 0, display: "grid", gap: "6px" } }, el("div", { class: "pixel", style: { fontSize: "11px", color: personality(s)?.stripe || "var(--cyan)" }, text: robotName(s) }), el("div", { class: "pixel sheet-title", title: s.title || "", style: { fontSize: "14px", color: "var(--fg-strong)" }, text: s.title || tr("Untitled session") }), el("div", { class: "sub", text: deptOf(s.folder).name + (s.machine ? " · " + s.machine : "") }))),
      el("dl", { class: "facts" },
        el("dt", { text: tr("State") }), el("dd", { class: "dotlbl", style: { color: ST[v.vstate].color } }, el("i", { style: { background: ST[v.vstate].color } }), ST[v.vstate].label),
        el("dt", { text: tr("Tool") }), el("dd", { text: s.tool ? toolLine(s) : "—" }),
        el("dt", { text: tr("Model") }), el("dd", { class: "dotlbl" }, el("i", { class: "swatch", style: { background: modelColor(s.model) } }), modelLabel(s.model)),
        el("dt", { text: "Mod" }), el("dd", { style: { color: isOldMod(s) ? "#ffb43a" : "#c9d2e0" }, text: isOldMod(s) ? `${s.modVersion || tr("older than 0.5.0")} · ${tr("old: /reload-plugins or restart the app")}` : s.modVersion }),
        el("dt", { text: tr("Last activity") }), el("dd", { text: ago(v.vstate === "closed" ? s.endedAt : s.lastEventAt, now) }),
        el("dt", { text: tr("Active drones") }), el("dd", {}, (s.drones || []).length ? s.drones.map(d => el("div", { class: "dotlbl", style: { color: "var(--cyan)" } }, spr(DRONE, DRONE_PAL, 2), d)) : el("span", { style: { color: "#6b7487" }, text: tr("None") }))),
      el("div", { style: { display: "flex", flexWrap: "wrap", gap: "10px" } },
        el("button", { class: "btn btn-cyan", type: "button", onclick: () => { form.showForm = true; renderModal(); document.getElementById("order-text")?.focus(); } }, tr("GIVE ORDER")),
        v.vstate !== "closed" ? el("button", { class: "btn btn-ghost", type: "button", title: tr("Removes this robot from the station. If its session is still open, it comes back as soon as the session does something."), onclick: () => { closeModal(); disconnectSessions([s.sessionId]); } }, tr("DISCONNECT")) : null,
        typeof s.link === "string" && s.link.startsWith("claude://") ? linkBtn(s.link, tr("OPEN SESSION"), { marginLeft: "auto" }) : null)));
  }
  if (form.showForm) sheet.append(renderForm(now));
  showModal(sheet);
}
function renderForm(now) {
  // The station's rooms (including repos with no session yet) plus any folder
  // a session reports, never the coordination department; what is sent is
  // always the department the select shows.
  const folders = [...new Set(folderList().filter(f => !f.startsWith("#")).concat(sessions.map(s => s.folder).filter(Boolean)))]
    .filter(f => f !== COORDINATION);
  if (!folders.includes(form.proj)) { form.proj = folders[0] || ""; form.target = ""; if (form.dest === "chosen") form.dest = "any"; }
  const targets = sessions.filter(s => s.folder === form.proj && s.state !== "ended");
  const agents = agentsOf(form.proj);
  const set = (k, v) => { form[k] = v; form.msg = ""; form.err = ""; renderModal(); };
  const tgt = targets.find(x => x.sessionId === form.target);
  const card = el("div", { class: "card", role: "dialog", "aria-label": tr("Give order") },
    el("div", { class: "card-head" }, el("span", { class: "pixel", style: { fontSize: "13px", color: "var(--fg-strong)" } }, form.handoff ? `${tr("ASSIGN HANDOFF")} #${form.handoff.number}` : tr("GIVE ORDER")), form.sessionId ? null : el("button", { class: "btn btn-ghost", type: "button", onclick: closeModal }, tr("CLOSE"))),
    form.handoff ? el("div", { class: "sub", text: form.handoff.title }) : null);
  const proj = el("select", { id: "f-proj", onchange: e => { form.proj = e.target.value; form.target = ""; form.role = "main"; if (form.dest === "chosen") form.dest = "any"; renderModal(); } },
    folders.map(f => { const o = el("option", { value: f, text: deptOf(f).name }); if (f === form.proj) o.selected = true; return o; }));
  const roleSelect = el("select", { id: "f-role", onchange: e => set("role", e.target.value) },
    [{ name: "main", label: tr("Main session") }].concat(agents.map(a => ({ name: a.name, label: a.name }))).map(a => { const o = el("option", { value: a.name, text: a.label }); if (a.name === form.role) o.selected = true; return o; }));
  card.append(el("div", { style: { display: "grid", gridTemplateColumns: "minmax(0,1fr) minmax(0,1fr)", gap: "10px" } },
    el("label", { class: "field", for: "f-proj" }, el("span", {}, tr("MODULE")), proj),
    el("label", { class: "field", for: "f-role" }, el("span", {}, tr("ROLE")), roleSelect)));
  card.append(el("div", { class: "field" }, el("span", {}, tr("DESTINATION")),
    destinationChoices(form.proj, form.dest, form.target, (key, target) => { form.dest = key; form.target = target; form.msg = ""; form.err = ""; renderModal(); })));
  const { main, others } = knownModels();
  const modelBox = el("div", { class: "field" }, el("span", {}, tr("MODEL")),
    el("div", { class: "seg" },
      el("button", { type: "button", "aria-pressed": String(form.modelMode === "session"), onclick: () => set("modelMode", "session") }, tgt ? `${tr("The session's own")} · ${modelLabel(tgt.model)}` : tr("The session's own")),
      el("button", { type: "button", "aria-pressed": String(form.modelMode === "other"), onclick: () => set("modelMode", "other") }, tr("Choose another"))));
  if (form.modelMode === "other") {
    const chip = id => el("button", { class: "chip", type: "button", title: id, "aria-pressed": String(form.model === id), onclick: () => set("model", id) }, el("i", { style: { background: modelColor(id) } }), modelLabel(id));
    modelBox.append(el("div", { class: "chips" }, main.map(chip)));
    if (others.length) modelBox.append(el("details", {}, el("summary", { class: "sub", style: { cursor: "pointer" } }, tr("Other models")), el("div", { class: "chips", style: { marginTop: "6px" } }, others.map(chip))));
  }
  card.append(modelBox);
  const ta = el("textarea", { id: "order-text", rows: "4", placeholder: tr("Write the order…"), oninput: e => { form.text = e.target.value; } });
  ta.value = form.text;
  card.append(el("label", { class: "field", for: "order-text" }, el("span", {}, tr("ORDER")), ta),
    el("div", { style: { display: "flex", flexWrap: "wrap", gap: "6px", alignItems: "center" } }, el("span", { class: "sub" }, tr("Shortcuts")),
      el("button", { class: "quick", type: "button", onclick: () => set("text", tr("Check your pending handoffs (the open issues of your repo) and take the most urgent one.")) }, tr("Check your handoffs")),
      el("button", { class: "quick", type: "button", onclick: () => set("text", tr("End of shift: leave in the issue you are on what you did, what is left and the next step, and tell me when it is done.")) }, tr("End of shift"))),
    el("div", { style: { display: "flex", justifyContent: "space-between", alignItems: "center", gap: "10px" } },
      el("span", { class: form.err ? "err" : "ok", "aria-live": "polite", text: form.err || form.msg }),
      el("button", { class: "btn btn-cyan", type: "button", onclick: sendOrder }, tr("SEND CAPSULE"))));
  return card;
}
async function sendOrder() {
  const text = (document.getElementById("order-text")?.value || form.text || "").trim();
  if (!db) { form.err = tr("The station is not connected in this view."); return renderModal(); }
  if (!form.proj) { form.err = tr("The station has no room to give orders to: add repos in CONFIGURE."); form.text = text; return renderModal(); }
  if (!text) { form.err = tr("Write what the agent has to do."); form.text = ""; return renderModal(); }
  if (text.length > ORDER_TEXT_MAX) { form.err = tr("The order has {n} characters and {max} fit. Shorten it or split it into several.", { n: text.length, max: ORDER_TEXT_MAX }); form.text = text; return renderModal(); }
  const destPatch = destinationPatch(form.dest, form.target);
  if (!destPatch) { form.err = tr("Choose the session that must receive the order."); form.text = text; return renderModal(); }
  if (form.modelMode === "other" && !form.model) { form.err = tr("Choose a model or keep the session's own."); form.text = text; return renderModal(); }
  const { replyTo, replyGone, ...where } = destPatch;
  const order = {
    text, folder: form.proj, agent: form.role === "main" ? null : form.role,
    ...where,
    model: form.modelMode === "other" ? form.model : null,
    ...(form.handoff ? { handoff: { number: form.handoff.number, url: form.handoff.url } } : {}),
    status: "pending", createdAt: Date.now(),
  };
  try {
    await db.collection("orders").add(order);
    closeModal();
    toast(tr("Capsule queued. The dispatcher picks it up in less than a minute."));
    return;
  } catch (error) {
    form.text = text; form.err = tr("The order could not be saved ({code}). Try again.", { code: error?.code || "error" });
  }
  renderModal();
}

// Full view of one order or one handoff issue, in the same modal as the robot sheet.
function openInfo(card) {
  form = null; cfgForm = null;
  showModal(el("div", { class: "sheet", onclick: e => e.stopPropagation() }, card));
}
const when = ms => ms ? new Date(ms).toLocaleString(locale(), { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : null;
// A proposal's text can be edited before it is approved: only the user ever
// changes it, and nothing has been delivered yet.
// A proposed order opens ready to edit, since that is what it is opened for;
// any other order only to read.
// The coordination session marks the orders it decided: from its chat
// (review_orders) or from its orders pane.
const VIA_LABELS = { chat: "from the chat of the coordination session", panel: "from the orders pane of the coordination session", auto: "on its own: it answers an order you approved" };
const decidedVia = (time, via) => time && VIA_LABELS[via] ? `${time} · ${tr(VIA_LABELS[via])}` : time;
function openOrderDetail(id) {
  const o = orders.find(x => x.id === id); if (!o) return;
  const isEditing = o.status === "proposed";
  const meta = orderMeta(o);
  const rows = [
    [tr("State"), el("span", { class: "dotlbl", style: { color: meta.color } }, el("i", { style: { background: meta.color } }), meta.label)],
    ["To", deptOf(o.folder).name + (o.agent ? ` · ${tr("agent")} ${o.agent}` : "")],
    ["Proposed by", o.proposedBy ? `${o.proposedBy.title || deptOf(o.proposedBy.folder).name} (${deptOf(o.proposedBy.folder).name})` : null],
    ["Reason", o.reason || null],
    ["Destination", destinationOf(o)],
    ["Model", o.model ? modelLabel(o.model) : tr("The session's own")],
    ["Starts from", baseOf(o)],
    ["Dispatcher", dispatcherNote(o, Date.now())],
    ["Delivered to", o.deliveredTitle || null],
    ["Handoff", o.handoff?.number ? `#${o.handoff.number}` : null],
    ["Resent", o.attempt > 1 ? tr(o.attempt === 2 ? "Once, on {when}" : "{n} times, the last on {when}", { n: o.attempt - 1, when: when(o.resentAt) || "?" }) : null],
    ["Created", when(o.createdAt)], ["Edited", when(o.editedAt)], ["Approved", decidedVia(when(o.approvedAt), o.approvedVia)], ["Picked up", when(o.claimedAt)], ["Delivered", when(o.deliveredAt)],
    ["Finished", o.status === "delivered" && when(o.finishedAt) ? `${when(o.finishedAt)} · ${tr("the session ended the turn the order started")}` : null],
    ["Rejected", o.status === "rejected" && o.rejectedVia === "chat" ? tr("From the chat of the coordination session") : o.status === "rejected" && o.rejectedVia === "panel" ? tr("From the orders pane of the coordination session") : null],
    ["Note", o.note || null],
  ].filter(([, v]) => v);
  const canDiscard = ["pending", "needs_click", "failed"].includes(o.status);
  const canResend = RESENDABLE.includes(o.status);
  // Where the order is now: the session that received it; while it waits for
  // your click, the coordination session holding its card; before that, the
  // session it is meant for. And the session that proposed it.
  const holder = o.status === "needs_click" ? dispatchers.find(d => d.machine === o.claimedBy)?.sessionId : o.deliveredTo || o.sessionId;
  const openAt = sessionLink(holder), openAsker = o.proposedBy?.sessionId !== holder ? sessionLink(o.proposedBy?.sessionId) : null;
  // A link to the app's new-session screen, with the room and the order filled in.
  const openNew = o.status === "needs_click" && typeof o.openLink === "string" && o.openLink.startsWith("claude://code/new?") ? o.openLink : null;
  const editor = isEditing ? el("textarea", { id: "order-edit", class: "order-edit", "aria-label": tr("Order text"), spellcheck: "true" }) : null;
  if (editor) editor.value = o.text || "";
  // The branch the work starts from; left empty, the branch the room's repo is
  // on when the order is delivered.
  // Left empty, the work starts from the branch the room's repo is on when the
  // order is delivered; a branch written here is the one it starts from instead.
  const now = currentBranchOf(o.folder);
  const baseInput = isEditing ? el("input", { type: "text", id: "order-base", list: "order-base-branches", spellcheck: "false", autocomplete: "off",
    placeholder: now ? tr("Empty: the repo's current branch ({branch})", { branch: now }) : tr("Empty: the repo's current branch") }) : null;
  const baseList = isEditing ? el("datalist", { id: "order-base-branches" }, branchesOf(o.folder).map(b => el("option", { value: b }))) : null;
  if (baseInput) baseInput.value = typeof o.base === "string" && !o.baseIsDefault ? o.base : "";
  // Where a proposal goes, as on the order form: as it was proposed (the
  // default), or another destination, a particular session included.
  // Folded, it is one line with the choice; a click on it shows the options,
  // and picking one folds it again.
  const editDest = { key: "same", target: "", isOpen: false };
  const destField = isEditing ? el("div", { class: "field", id: "order-dest" }) : null;
  const drawDest = () => {
    if (!destField) return;
    const keep = ["same", `${tr("As it was proposed")}: ${destinationOf(o)}`];
    const pick = (key, target) => { editDest.key = key; editDest.target = target; editDest.isOpen = false; drawDest(); };
    const parts = [el("span", {}, tr("DESTINATION"))];
    if (editDest.isOpen) parts.push(...destinationChoices(o.folder, editDest.key, editDest.target, pick, keep));
    else {
      const label = editDest.key === "same" ? keep[1] : tr(DESTINATIONS[editDest.key].label);
      parts.push(el("button", { class: "dest dest-folded", type: "button", "aria-expanded": "false", title: tr("Change where the order goes"), onclick: () => { editDest.isOpen = true; drawDest(); } }, el("span", { text: label }), el("span", { class: "dest-more", text: tr("CHANGE ▾") })));
      if (editDest.key === "chosen") parts.push(sessionPicker(o.folder, editDest.target, target => pick("chosen", target)));
    }
    destField.replaceChildren(...parts);
  };
  drawDest();
  const card = el("div", { class: "card wide", role: "dialog", "aria-label": tr("Order") },
    el("div", { class: "card-head" }, el("span", { class: "box-title" }, isEditing ? tr("EDIT ORDER") : tr("ORDER")), el("span", { style: { display: "flex", gap: "8px" } }, browseBackButton(), el("button", { class: "btn btn-ghost", type: "button", onclick: closeModal }, tr("CLOSE")))),
    editor || el("div", { class: "detail-text", text: o.text || "" }),
    baseInput ? el("label", { class: "field", for: "order-base", title: tr("The git branch the agent starts working from. Leave it empty and it starts from the branch the room's repo is on when the order is delivered, which is what you usually want. Write another one (for example feature/translation-hub) only for the work to be done on that branch.") }, el("span", {}, tr("STARTING BRANCH (OPTIONAL)")), baseInput, baseList,
      el("small", { class: "hint", text: tr("Write a branch only for the work to be done on it; empty is the usual.") })) : null,
    destField,
    isEditing ? el("div", { style: { display: "flex", flexWrap: "wrap", gap: "10px" } },
      el("button", { class: "btn btn-cyan", type: "button", onclick: () => saveOrderText(o.id, editor.value, true, baseInput.value, editDest) }, tr("SAVE AND APPROVE")),
      el("button", { class: "btn btn-dark", type: "button", onclick: () => saveOrderText(o.id, editor.value, false, baseInput.value, editDest) }, tr("SAVE")),
      el("button", { class: "btn btn-ghost", type: "button", onclick: () => { decideProposal(o.id, false); closeModal(); } }, tr("REJECT")),
      openAt || openAsker ? el("span", { style: { display: "flex", flexWrap: "wrap", gap: "10px", marginLeft: "auto" } },
        openAt ? linkBtn(openAt, tr("OPEN SESSION")) : null,
        openAsker ? linkBtn(openAsker, tr("OPEN THE ONE ASKING")) : null) : null) : null,
    el("dl", { class: "facts" + (isEditing ? " compact" : "") }, rows.flatMap(([k, v]) => [el("dt", { text: tr(k) }), typeof v === "string" ? el("dd", { text: v }) : el("dd", {}, v)])),
    !isEditing && (canDiscard || canResend || openAt || openAsker || openNew) ? el("div", { style: { display: "flex", flexWrap: "wrap", gap: "10px" } },
      canResend ? el("button", { class: "btn btn-dark", type: "button", onclick: () => openResend(o.id) }, tr("RESEND")) : null,
      canDiscard ? el("button", { class: "btn btn-ghost", type: "button", onclick: () => { discardOrder(o.id); closeModal(); } }, tr("DISCARD")) : null,
      // The sessions open at the other end of the row, away from the decisions.
      openAt || openAsker || openNew ? el("span", { style: { display: "flex", flexWrap: "wrap", gap: "10px", marginLeft: "auto" } },
        openNew ? linkBtn(openNew, tr("OPEN NEW SESSION")) : null,
        openAt ? linkBtn(openAt, o.status !== "needs_click" ? tr("OPEN SESSION") : o.awaitsOpen ? tr("OPEN COORDINATION") : tr("OPEN SESSION (CARD)")) : null,
        openAsker ? linkBtn(openAsker, tr("OPEN THE ONE ASKING")) : null) : null) : null);
  openInfo(card);
  // The order is read from its start, the cursor ready there.
  if (editor) { editor.focus({ preventScroll: true }); editor.setSelectionRange(0, 0); editor.scrollTop = 0; }
}
// Where an order can go. Giving an order, from the form, a robot's card or a
// handoff, editing a proposal and resending one all offer exactly these, with
// the same picker; editing and resending add only keeping the order's own.
const DESTINATIONS = {
  any: { mode: "any", label: "A free one or, if there is none, a new one" },
  free: { mode: "existing", label: "Only an open free one" },
  new: { mode: "new", label: "A new session" },
  chosen: { mode: "existing", label: "A particular session" },
};
// The fields an order takes for a destination, or null for a particular
// session that is not open any more.
function destinationPatch(key, target) {
  if (key !== "chosen") return { mode: DESTINATIONS[key]?.mode || "any", sessionId: null, machine: null, replyTo: null, replyGone: null };
  const chosen = sessions.find(x => x.sessionId === target && x.state !== "ended");
  return chosen ? { mode: "existing", sessionId: chosen.sessionId, machine: chosen.machine || null, replyTo: null, replyGone: null } : null;
}
function sessionPicker(folder, target, pick) {
  const targets = sessions.filter(x => x.folder === folder && x.state !== "ended");
  return el("select", { "aria-label": tr("Particular session"), onchange: e => pick(e.target.value) },
    [el("option", { value: "", text: targets.length ? tr("Choose a session…") : tr("No open sessions in this module") })].concat(targets.map(t => { const op = el("option", { value: t.sessionId, text: `${t.title || t.sessionId} · ${modelLabel(t.model)}` }); if (t.sessionId === target) op.selected = true; return op; })));
}
// keep: [key, label] of an extra first option, the order's own destination.
function destinationChoices(folder, key, target, pick, keep = null) {
  const options = (keep ? [keep] : []).concat(Object.entries(DESTINATIONS).map(([id, d]) => [id, tr(d.label)]));
  const buttons = options.map(([id, label]) => el("button", { class: "dest", type: "button", "aria-pressed": String(key === id), onclick: () => pick(id, id === "chosen" ? target : "") }, el("span", { class: "radio" }), label));
  return key === "chosen" ? buttons.concat(sessionPicker(folder, target, picked => pick("chosen", picked))) : buttons;
}
function destinationOf(o) {
  if (o.replyTo) return tr("The session that asked for it (\"{title}\")", { title: o.replyTo.title || o.replyTo.sessionId }) + (o.mode === "existing" ? "" : tr("; if it is gone, a free one or a new one"));
  const MODE = { any: tr("A free one or, if there is none, a new one"), existing: o.sessionId ? tr("A particular session") : tr("Only an open free one"), new: tr("A new session") };
  // A reply whose asker no longer exists says so, with where it goes instead.
  if (o.replyGone) return tr("It answers \"{title}\", which no longer exists: {where}", { title: o.replyGone.title || o.replyGone.sessionId, where: (MODE[o.mode] || o.mode).toLowerCase() });
  return MODE[o.mode] || o.mode;
}
// An order that got stuck or went wrong goes back to the queue as it was, or
// with another destination, and the dispatcher handles it as a new one. Its
// attempt number goes into a new-session card's mark, so the card of an
// earlier attempt never takes it. A delivered order may have been done, so the
// dialog says where it went before it is sent again.
const RESENDABLE = ["needs_click", "failed", "delivered"];
// "The same" is offered only for an order tied to a session; any other one
// starts on the option that matches its mode.
function openResend(id, dest, target = "") {
  const o = orders.find(x => x.id === id); if (!o) return;
  const isTied = !!(o.sessionId || o.replyTo);
  dest ??= isTied ? "same" : Object.keys(DESTINATIONS).find(key => key !== "chosen" && DESTINATIONS[key].mode === o.mode) || "any";
  openInfo(el("div", { class: "card wide", role: "dialog", "aria-label": tr("Resend order") },
    el("div", { class: "card-head" }, el("span", { class: "box-title" }, tr("RESEND ORDER")), el("button", { class: "btn btn-ghost", type: "button", onclick: () => openOrderDetail(id) }, tr("CANCEL"))),
    el("div", { class: "detail-text", text: o.text || "" }),
    o.status === "delivered" ? el("div", { class: "err", text: tr("It was delivered to \"{title}\" on {when}. It may already be done: if you resend it, it will be done twice.", { title: o.deliveredTitle || o.deliveredTo || "?", when: when(o.deliveredAt) || "?" }) }) : null,
    el("div", { class: "field" }, el("span", {}, tr("DESTINATION")),
      destinationChoices(o.folder, dest, target, (key, picked) => openResend(id, key, picked), isTied ? ["same", `${tr("The same")}: ${destinationOf(o)}`] : null)),
    el("div", { style: { display: "flex", flexWrap: "wrap", gap: "10px" } },
      el("button", { class: "btn btn-cyan", type: "button", onclick: () => resendOrder(id, dest, target) }, tr(o.status === "delivered" ? "RESEND ANYWAY" : "RESEND")))));
}
async function resendOrder(id, dest, target) {
  const o = orders.find(x => x.id === id);
  if (!db || !o) return;
  if (!RESENDABLE.includes(o.status)) { toast(tr("This order can no longer be resent.")); return openOrderDetail(id); }
  const destPatch = dest === "same" ? {} : destinationPatch(dest, target);
  if (!destPatch) { toast(tr("Choose the session that must receive the order.")); return; }
  const now = Date.now();
  try {
    await db.doc(`orders/${id}`).update({
      status: "pending", attempt: (Number(o.attempt) || 1) + 1, resentAt: now, updatedAt: now,
      deliveredTo: null, deliveredTitle: null, deliveredAt: null, finishedAt: null, spawnedAt: null, awaitsOpen: null, openLink: null, openText: null, claimedBy: null, claimedAt: null, note: null,
      // A branch taken from the repo is read again; one the order named stays.
      ...(o.baseIsDefault ? { base: null, baseCommit: null, baseIsDefault: null } : {}),
      // Another destination drops the session the order was meant for.
      ...destPatch,
    });
    closeModal();
    toast(tr("Order back in the queue. The dispatcher picks it up in less than a minute."));
  } catch (error) {
    toast(tr("The order could not be resent ({code}). Try again.", { code: error?.code || "error" }));
  }
}
// The longest text an order takes, the same as propose_order's: an order is
// never cut, a longer one is refused whole.
const ORDER_TEXT_MAX = 20000;
// Saves the user's edit of a proposal, and approves it in the same write when asked.
async function saveOrderText(id, text, approve, base, dest = { key: "same" }) {
  const o = orders.find(x => x.id === id);
  if (!db || !o) return;
  if (o.status !== "proposed") { toast(tr("This order is no longer proposed, so it cannot be edited.")); return openOrderDetail(id); }
  const clean = String(text || "").trim();
  if (!clean) { toast(tr("The order cannot be empty.")); return; }
  if (clean.length > ORDER_TEXT_MAX) { toast(tr("The order has {n} characters and {max} fit. Shorten it: nothing was saved.", { n: clean.length, max: ORDER_TEXT_MAX })); return; }
  const branch = String(base || "").trim();
  if (branch && !isBranchName(branch)) { toast(tr("\"{branch}\" is not a branch name: write it as git shows it, or leave it empty. Nothing was saved.", { branch: branch.slice(0, 80) })); return; }
  // Another destination drops the session the proposal was meant for.
  const destPatch = dest.key === "same" ? {} : destinationPatch(dest.key, dest.target);
  if (!destPatch) { toast(tr("Choose the session that must receive the order.")); return; }
  const now = Date.now();
  try {
    await db.doc(`orders/${id}`).update({ text: clean, base: branch || null, baseCommit: null, baseIsDefault: null, ...destPatch, editedAt: now, updatedAt: now, ...(approve ? { status: "pending", approvedAt: now } : {}) });
    closeModal();
    toast(approve ? tr("Order edited and approved.") : tr("Order edited. It still waits for your approval."));
  } catch (error) {
    toast(tr("The order could not be saved ({code}). Try again.", { code: error?.code || "error" }));
  }
}
// A branch name an order may start from, as the plugin accepts it.
const isBranchName = name => typeof name === "string" && /^[A-Za-z0-9._][A-Za-z0-9._/-]{0,199}$/.test(name) && !name.includes("..") && !name.endsWith("/") && !name.endsWith(".lock");
// Where an order's work starts: the branch it names, or the one its room's
// repo was on when the card was prepared, with its commit.
function baseOf(o) {
  if (typeof o.base !== "string" || !o.base) {
    if (!["proposed", "pending", "claimed"].includes(o.status)) return null;
    const now = currentBranchOf(o.folder);
    return now ? tr("The repo's current branch ({branch} now), fixed when it is delivered", { branch: now }) : tr("The repo's current branch, fixed when it is delivered");
  }
  return `${o.base}${o.baseCommit ? ` · ${o.baseCommit}` : ""}${o.baseIsDefault ? ` (${tr("the branch the repo was on")})` : ""}`;
}
// The branches the station has seen a room's sessions on, newest first; the
// app's own worktree branches (claude/...) are left out. The first is the
// branch the repo's own folder is on now, when a session there reports it.
function branchesOf(folder) {
  const seen = sessions.filter(s => s.folder === folder && typeof s.branch === "string" && s.branch && !s.branch.startsWith("claude/"))
    .sort((a, c) => (c.inWorktree ? 0 : 1) - (a.inWorktree ? 0 : 1) || (c.lastEventAt || 0) - (a.lastEventAt || 0));
  return [...new Set(seen.map(s => s.branch))];
}
function currentBranchOf(folder) {
  const own = sessions.filter(s => s.folder === folder && s.inWorktree === false && typeof s.branch === "string" && s.branch && s.state !== "ended")
    .sort((a, c) => (c.lastEventAt || 0) - (a.lastEventAt || 0))[0];
  return own ? own.branch : "";
}
// The app link of a session the station knows, when it reported one.
// A link that looks and sits like the buttons beside it.
const linkBtn = (href, label, style = {}) => el("a", { class: "btn btn-dark", href, target: "_blank", rel: "noopener", style: { display: "inline-flex", alignItems: "center", justifyContent: "center", boxSizing: "border-box", textDecoration: "none", ...style } }, label);
function sessionLink(id) {
  const s = id && sessions.find(x => x.sessionId === id);
  return s && typeof s.link === "string" && s.link.startsWith("claude://") ? s.link : null;
}
function openHandoffDetail(folder, i) {
  const progress = handoffProgress(folder, i), state = handoffState(folder, i);
  const stateText = state === "hold" ? tr("On Hold: it cannot be started now") : state === "doing" ? `Doing: ${progress.join(" · ")}` : tr("To Do: nobody on it yet");
  const rows = [["State", stateText], ["Room", deptOf(folder).name], ["Asked by", i.from || null], ["Labels", handoffLabels(i).join(", ") || null], ["Opened", i.createdAt ? when(Date.parse(i.createdAt)) : null], ["Issue", `#${i.number}`]].filter(([, v]) => v);
  openInfo(el("div", { class: "card wide", role: "dialog", "aria-label": tr("Handoff") },
    el("div", { class: "card-head" }, el("span", { class: "box-title" }, tr("HANDOFF")), el("span", { style: { display: "flex", gap: "8px" } }, browseBackButton(), el("button", { class: "btn btn-ghost", type: "button", onclick: closeModal }, tr("CLOSE")))),
    el("div", { class: "detail-text", text: i.title || "" }),
    i.excerpt ? el("p", { class: "handoff-excerpt", text: i.excerpt }) : null,
    el("dl", { class: "facts" }, rows.flatMap(([k, v]) => [el("dt", { text: tr(k) }), el("dd", { text: v })])),
    el("div", { style: { display: "flex", flexWrap: "wrap", gap: "10px" } },
      state === "hold" ? null : el("button", { class: "btn btn-cyan", type: "button", onclick: () => assignHandoff(folder, i) }, tr("ASSIGN TO AN AGENT")),
      typeof i.url === "string" && i.url.startsWith("https://") ? linkBtn(i.url, issueHostLabel(i.url), { marginLeft: "auto" }) : null)));
}
// The link to an issue, named after where it lives.
function issueHostLabel(url) {
  const host = (() => { try { return new URL(url).hostname; } catch { return ""; } })();
  return host === "github.com" ? tr("OPEN ON GITHUB") : /(^|[.-])gitlab([.-]|$)/.test(host) ? tr("OPEN ON GITLAB") : tr("OPEN THE ISSUE");
}
// An open handoff issue becomes an order for its own department: the order
// form opens filled in, and the user picks the agent, the session and the
// model before sending it. The order remembers which issue it came from.
// The command that moves an issue to Doing goes into an order only in the
// exact form the dispatcher writes it; anything else gives the plain words.
const REPO_PATH = "[A-Za-z0-9._-]+(?:/[A-Za-z0-9._-]+)+";
const GITLAB_REPO = `https://[a-z0-9.-]+(?::\\d+)?/${REPO_PATH}`;
const MARK_FORMS = [
  new RegExp(`^gh issue edit <n> --repo ${REPO_PATH} --add-label "Doing" --remove-label "To Do"$`),
  new RegExp(`^glab issue update <n> -R ${GITLAB_REPO} --label "Doing" --unlabel "To Do"$`, "i"),
];
const isMarkCommand = command => typeof command === "string" && MARK_FORMS.some(form => form.test(command));
// The command that reads an issue is held to its exact forms the same way.
const VIEW_FORMS = [
  new RegExp(`^gh issue view <n> --repo ${REPO_PATH}$`),
  new RegExp(`^glab issue view <n> -R https://[a-z0-9.-]+(?::\\d+)?/${REPO_PATH}$`, "i"),
];
const isViewCommand = command => typeof command === "string" && VIEW_FORMS.some(form => form.test(command));
function assignHandoff(folder, i) {
  const link = typeof i.url === "string" && i.url.startsWith("https://") ? ` (${i.url})` : "";
  form = {
    sessionId: null, proj: folder, role: "main", dest: "any", target: "", modelMode: "session", model: "", msg: "", err: "", showForm: true,
    handoff: { number: i.number, url: link ? i.url : null, title: i.title || "" },
    // The agent marks the issue Doing first, so it shows so on its host too,
    // not only on the station, and stays so while the work lasts.
    text: tr("Take the handoff #{n} \"{title}\" of this repo{link}. Before anything else, mark it Doing: {mark}. Then read it with {view} and do what it asks. {finish} If you leave it unfinished, put it back to To Do and remove Doing. If anything is unclear, ask me before you start.", {
      n: i.number, title: i.title || tr("untitled"), link,
      mark: isMarkCommand(handoffs.marks?.[folder]) ? String(handoffs.marks[folder]).replaceAll("<n>", String(i.number)) : tr("add the label \"Doing\" to the issue and remove \"To Do\""),
      view: isViewCommand(handoffs.views?.[folder]) ? String(handoffs.views[folder]).replace("<n>", String(Number(i.number))) : `gh issue view ${Number(i.number)}`,
      finish: tr("When its work is done, finish it as this project's instructions say: they may keep Doing alongside a label of their own for work that waits to reach production. If they say nothing, remove Doing and close it with the commit or the pull or merge request that solves it."),
    }),
  };
  renderModal();
  document.getElementById("order-text")?.focus();
}

function toast(text) {
  const t = el("div", { class: "toast", role: "status", text });
  document.body.append(t);
  setTimeout(() => t.remove(), 4000);
}

// An order the dispatcher has not taken yet (in the queue, waiting for your click, or not delivered) can be dropped.
async function discardOrder(id) {
  if (!db) return;
  try {
    await db.doc(`orders/${id}`).update({ status: "rejected", note: tr("Discarded from the station."), updatedAt: Date.now() });
  } catch (error) {
    document.getElementById("status").textContent = tr("The order could not be discarded ({code}). Try again.", { code: error?.code || "error" });
  }
}

// A session with no activity for this long can be disconnected all at once
// from the list: most likely its process is gone and it never said so.
const INACTIVE_MS = 24 * 60 * 60 * 1000;
const isInactive = (s, now) => s.vstate !== "closed" && now - (s.lastEventAt || 0) > INACTIVE_MS;
// Disconnecting ends a session's row with its reason, so it leaves the station
// at once and gets no orders. Nothing else is needed for one still open: its
// next report writes its whole row again, with its own state and no reason.
async function disconnectSessions(ids) {
  const own = ids.filter(id => !String(id).startsWith("demo-"));
  demo.sessions = demo.sessions.filter(s => !ids.includes(s.sessionId));
  const now = Date.now();
  const results = db ? await Promise.allSettled(own.map(id => db.doc(`sessions/${id}`).update({ state: "ended", tool: null, drones: [], waitKind: null, endedAt: now, endReason: "disconnected" }))) : [];
  const failed = results.filter(r => r.status === "rejected");
  if (failed.length) document.getElementById("status").textContent = tr("{n} of the sessions could not be disconnected ({code}). Try again.", { n: failed.length, code: failed[0].reason?.code || "error" });
  else toast(ids.length === 1 ? tr("Robot disconnected. It comes back if its session does something.") : tr("{n} robots disconnected. Any that is still open comes back when it does something.", { n: ids.length }));
  render();
}

async function decideProposal(id, approve) {
  if (!db) return;
  try {
    await db.doc(`orders/${id}`).update(approve ? { status: "pending", approvedAt: Date.now(), updatedAt: Date.now() } : { status: "rejected", updatedAt: Date.now() });
  } catch (error) {
    document.getElementById("status").textContent = tr(approve ? "The order could not be approved ({code}). Try again." : "The order could not be rejected ({code}). Try again.", { code: error?.code || "error" });
  }
}

// ---------- configuration: the station's title, coordination and repos ----------
// The page writes config/departments as its owner, so a station can be set up
// and changed here without any Claude session. The rest of the document
// (rooms, layout, senders) is kept as it is.
const FOLDER_PATTERN = /^[A-Za-z0-9._-]{1,100}$/;
function normalizeRemote(remote) {
  let text = String(remote || "").trim().toLowerCase();
  const scp = text.match(/^[^@/]+@([^:/]+):(.+)$/);
  if (scp) text = `${scp[1]}/${scp[2]}`;
  return text.replace(/^[a-z+]+:\/\//, "").replace(/^[^@/]+@/, "").replace(/^([^/:]+):\d+\//, "$1/").replace(/\/+$/, "").replace(/\.git$/, "");
}
const isGroupRemote = remote => normalizeRemote(remote).endsWith("/*");
const repoFolder = r => r.folder || normalizeRemote(r.remote).split("/").pop() || "";
// The station's template, seed.json, is published next to the page: a new
// station starts from it, and repos left out can be added from it later.
// Nothing changes in a station until its owner saves. A template never brings
// aliases: those belong to the station that wrote them.
let seed = null;
async function loadSeed() {
  try {
    const reply = await fetch("seed.json", { cache: "no-store" });
    const data = reply.ok ? await reply.json() : null;
    if (isPlainObject(data) && Array.isArray(data.repos)) {
      const { aliases, ...template } = data;
      seed = template;
    } else seed = null;
  } catch { seed = null; }
}
// The station's own config with the template's gaps filled in: its rooms,
// layout and senders are kept, and the template only adds what is missing.
function withTemplate(live, template) {
  return {
    ...template, ...live,
    departments: { ...(isPlainObject(template.departments) ? template.departments : {}), ...(isPlainObject(live.departments) ? live.departments : {}) },
    layout: Array.isArray(live.layout) && live.layout.length ? live.layout : (Array.isArray(template.layout) ? template.layout : []),
    senders: { ...(isPlainObject(template.senders) ? template.senders : {}), ...(isPlainObject(live.senders) ? live.senders : {}) },
  };
}
// Each row carries its room (style) and which of its fields the user changed
// (touched): only those are written over the station's current room. A row
// that comes from the template brings its whole room.
const rowsFrom = (cfg, isTemplate = false) => validRepos(cfg.repos).map(r => {
  const room = isPlainObject(cfg.departments) && isPlainObject(cfg.departments[repoFolder(r)]) ? cfg.departments[repoFolder(r)] : {};
  const style = isGroupRemote(r.remote) ? {} : { ...room };
  delete style.name;
  // A folder room taken from a template gets an id of its own, so two
  // stations made from one template never share a room's mark.
  return { remote: r.remote, local: r.local ? (isTemplate ? newFolderRoomId() : r.local) : "", paths: r.local && !isTemplate ? folderPathsOf(r.folder) : {}, folder: isGroupRemote(r.remote) ? "" : (typeof r.folder === "string" ? r.folder : ""), issues: r.issues !== false, name: typeof room.name === "string" ? room.name : "", style, touched: new Set(isTemplate ? Object.keys(style) : []) };
});
// A folder room's folder on each computer, as config/places keeps it
// (folderRooms, by computer and room).
function folderPathsOf(folder) {
  const byMachine = isPlainObject(placesDoc.folderRooms) ? placesDoc.folderRooms : {};
  return Object.fromEntries(Object.entries(byMachine).filter(([, rooms]) => isPlainObject(rooms) && typeof rooms[folder] === "string").map(([machine, rooms]) => [machine, rooms[folder]]));
}
// A repo added in CONFIGURE starts with a look of its own, so new rooms do not
// all come out alike: one of a few kinds of room (its floor, furniture and the
// accessory its robots wear) in one of the accent colours, with a wall tinted
// by it. Only a new room takes it; a repo whose room the station already has
// keeps that room's look, since none of these fields counts as touched.
const ROOM_KITS = [
  { floor: "carpet", furniture: ["filing", "board", "plant"], accessory: "tie" },
  { floor: "clinic", furniture: ["rack", "chart", "whiteboard"], accessory: "headset" },
  { floor: "carpet2", furniture: ["easel", "shelf", "plant"], accessory: "beret" },
  { floor: "darkwood", furniture: ["shelf", "board", "plant"], accessory: "mortar" },
  { floor: "metal", furniture: ["rack", "chart", "mailbox"], accessory: "badge" },
  { floor: "planks", furniture: ["crate", "rack", "ladder"], accessory: "belt" },
];
function randomRoomStyle() {
  const pick = list => list[Math.floor(Math.random() * list.length)];
  const kit = pick(ROOM_KITS), accent = pick(STRIPES);
  return { accent, wall: [shade(accent, -.78), shade(accent, -.85)], floor: kit.floor, furniture: [...kit.furniture], accessory: kit.accessory };
}
const emptyRow = () => ({ remote: "", local: "", folder: "", issues: true, name: "", style: randomRoomStyle(), touched: new Set() });
const emptyFolderRow = () => ({ ...emptyRow(), local: newFolderRoomId(), issues: false, paths: {} });
const rowKey = r => r.folder.trim() || repoFolder(r);
// A room the agents cannot place a task in: no description of what its agent
// does. The map they get shows it as not described.
const needsDescription = r => !isGroupRemote(r.remote) && !!rowKey(r) && !isCoordinationRow(r) && !String(r.style.description ?? "").trim();
const isCoordinationRow = r => !isGroupRemote(r.remote) && !!rowKey(r) && rowKey(r) === cfgForm.coordination.trim();
// The coordination is one of the station's repos: a select of their
// departments, keeping a value that names none of them so saving never drops it.
// The recommended coordination: a clone of the engine's own repo (or a fork
// that keeps its name), which holds the page and theme the coordination
// session publishes. While no coordination is chosen, it is chosen for you.
// Its former name, claude-agent-station, still counts, so older clones keep working.
const ENGINE_REPOS = ["agent-station", "claude-agent-station"];
const recommendedCoordination = () => {
  const row = cfgForm.repos.find(r => !isGroupRemote(r.remote) && ENGINE_REPOS.includes(normalizeRemote(r.remote).split("/").pop()));
  return row ? rowKey(row) : "";
};
function suggestCoordination() {
  const recommended = recommendedCoordination();
  if (!cfgForm.coordination.trim() && recommended) { cfgForm.coordination = recommended; markDirty(); }
}
function coordinationSelect() {
  const keys = [...new Set(cfgForm.repos.filter(r => !r.local && !isGroupRemote(r.remote) && rowKey(r)).map(rowKey))];
  const current = cfgForm.coordination.trim(), recommended = recommendedCoordination();
  if (current && !keys.includes(current)) keys.push(current);
  return el("select", { id: "cfg-coordination", onchange: e => { cfgForm.coordination = e.target.value; markDirty(); renderConfig(); } },
    [["", tr("(choose a repo)")], ...keys.map(k => [k, k === recommended ? tr("{repo} (recommended)", { repo: k }) : k])].map(([value, text]) => {
      const o = el("option", { value, text });
      if (value === current) o.selected = true;
      return o;
    }));
}
const ACCESSORY_LABELS = trTable({ "": "None", tie: "Tie", headset: "Headset", cap: "Cap", badge: "Badge", mortar: "Mortarboard", beret: "Beret", belt: "Tool belt" });
const FLOOR_LABELS = trTable({ metal: "Metal", clinic: "Tiles", carpet: "Blue carpet", carpet2: "Purple carpet", darkwood: "Dark wood", planks: "Planks", grate: "Grating" });
const FURNITURE_LABELS = trTable({ rack: "Rack", shelf: "Bookcase", filing: "Filing cabinet", plant: "Plant", board: "Notice board", chart: "Chart", mailbox: "Mailbox", whiteboard: "Whiteboard", easel: "Easel", sofa: "Sofa", vending: "Vending machine", crate: "Crate", ladder: "Ladder", table: "Table", pad: "Pad", counter: "Counter", barstool: "Stool", menu: "Menu board" });
const WIDTHS = [[1, "Narrow"], [1.2, "Normal"], [1.4, "Wide"], [1.6, "Very wide: a line of its own"]];
// A row's room as it would look with the form's values: drawn with the same
// code as the station, by lending the department those values for a moment.
function roomPreview(r) {
  const key = rowKey(r) || "new";
  const saved = Object.hasOwn(DEPARTMENTS, key) ? DEPARTMENTS[key] : undefined;
  DEPARTMENTS = { ...DEPARTMENTS, [key]: { ...(saved || {}), ...r.style, name: r.name.trim() || key } };
  try {
    const d = deptOf(key);
    const robot = station({ sessionId: `preview-${key}`, folder: key, vstate: "working", model: "claude-opus-5-5", drones: [] }, 2);
    return el("div", { class: "room-preview", style: { borderColor: shade(d.accent, -.45) } },
      el("div", { class: "room-bg", style: { background: `linear-gradient(180deg,${d.wall[0]} 0,${d.wall[1]} 100%)` } }),
      el("div", { class: "room-lights", style: { background: shade(d.accent, -.55) } }),
      el("div", { class: "room-floor", style: { background: FLOORS[d.floor] } }),
      el("span", { class: "plate", style: { position: "absolute", left: "10px", top: "14px", borderColor: d.accent } }, d.name.toUpperCase()),
      el("div", { class: "preview-floorline" }, robot, el("div", { class: "furniture" }, d.furniture.slice(0, 4).map(f => furn(f, 2)))));
  } finally {
    const restored = { ...DEPARTMENTS };
    if (saved === undefined) delete restored[key]; else restored[key] = saved;
    DEPARTMENTS = restored;
  }
}
function refreshRoomPreview() {
  const box = document.getElementById("room-preview-box"), r = cfgForm?.repos[cfgForm.room];
  if (box && r) box.replaceChildren(roomPreview(r));
}
// Moves a repo row up or down the list; the panel open on it follows it.
// A row moves past the next row of its own list (repos, or folder rooms, each
// in its own tab), so a move never seems to do nothing.
const neighbourOf = (k, step) => {
  const list = cfgForm.repos, isFolder = !!list[k]?.local;
  for (let to = k + step; to >= 0 && to < list.length; to += step) if (!!list[to].local === isFolder) return to;
  return -1;
};
function moveRepo(k, step) {
  const to = neighbourOf(k, step), list = cfgForm.repos;
  if (to < 0) return;
  [list[k], list[to]] = [list[to], list[k]];
  if (cfgForm.room === k) cfgForm.room = to; else if (cfgForm.room === to) cfgForm.room = k;
  markDirty(); renderConfig();
  document.getElementById(`cfg-remote-${to}`)?.closest(".repo-row")?.querySelector(".move button:not([disabled])")?.focus();
}
function moveDeck(k, step) {
  const to = k + step, list = cfgForm.decks;
  if (to < 0 || to >= list.length) return;
  [list[k], list[to]] = [list[to], list[k]];
  markDirty(); renderConfig();
  document.querySelectorAll(".deck-row")[to]?.querySelector(".move button:not([disabled])")?.focus();
}
// The room panel next to the configuration: everything that makes a
// department's room and its robots look their own, with a live preview.
function roomCard(r, k) {
  const s = r.style, d = deptOf(rowKey(r));
  const change = (field, value) => { if (value === undefined) delete s[field]; else s[field] = value; r.touched.add(field); markDirty(); };
  const select = (id, label, options, value, onChange) => el("label", { class: "field", for: id }, el("span", {}, tr(label)),
    el("select", { id, onchange: e => { onChange(e.target.value); refreshRoomPreview(); } }, options.map(([v, text]) => { const o = el("option", { value: String(v), text: tr(text) }); if (String(v) === String(value)) o.selected = true; return o; })));
  const color = (id, label, value, onChange) => el("label", { class: "field", for: id }, el("span", {}, tr(label)),
    (() => { const i = el("input", { type: "color", id, oninput: e => { onChange(e.target.value); refreshRoomPreview(); } }); i.value = value; return i; })());
  const furniture = Array.isArray(s.furniture) ? s.furniture : d.furniture;
  const width = Number.isFinite(s.weight) ? s.weight : d.weight;
  const widths = WIDTHS.some(([v]) => v === width) ? WIDTHS : WIDTHS.concat([[width, tr("Custom ({n})", { n: width })]]);
  const placeInput = el("input", { type: "text", id: `cfg-place-${k}`, placeholder: tr("lab, classroom…"), spellcheck: "false", oninput: e => change("place", e.target.value) });
  placeInput.value = typeof s.place === "string" ? s.place : d.place;
  const nameInput = el("input", { type: "text", id: `cfg-name-${k}`, placeholder: rowKey(r) || tr("Room name"), spellcheck: "false", oninput: e => {
    r.name = e.target.value; markDirty(); refreshRoomPreview();
    const row = document.getElementById(`cfg-room-name-${k}`);
    if (row && row.value !== r.name) row.value = r.name;
  } });
  nameInput.value = r.name;
  const folderInput = el("input", { type: "text", id: `cfg-folder-${k}`, placeholder: repoFolder({ remote: r.remote }) || tr("(repo name)"), spellcheck: "false", oninput: e => { r.folder = e.target.value; markDirty(); } });
  folderInput.value = r.folder;
  // The folder names the room everywhere (decks, coordination, the agents' map):
  // the rest of the form follows it once the field is left.
  folderInput.addEventListener("change", () => renderConfig());
  const doesInput = el("textarea", { id: `cfg-does-${k}`, rows: "2", maxlength: "400", placeholder: tr("Builds the app, drafts support answers…"), oninput: e => change("description", e.target.value) });
  // The repo rows mark a room without a description; they follow it once the field is left.
  doesInput.addEventListener("change", () => renderConfig());
  doesInput.value = typeof s.description === "string" ? s.description : d.description;
  return el("div", { class: "card room-card", id: "room-card", role: "dialog", "aria-label": tr("Room") },
    el("div", { class: "card-head" }, el("span", { class: "pixel", style: { fontSize: "13px", color: "var(--fg-strong)" } }, tr("ROOM SETTINGS")), el("button", { class: "btn btn-ghost", type: "button", onclick: () => { cfgForm.room = null; renderConfig(); } }, tr("CLOSE"))),
    el("div", { class: "sub", text: `${r.name.trim() || d.name} · ${r.local ? tr("folder room, with no repo") : normalizeRemote(r.remote) || tr("repo without a remote")}` }),
    el("div", { id: "room-preview-box" }, roomPreview(r)),
    el("div", { class: "room-editor" },
      el("label", { class: "field", for: `cfg-name-${k}` }, el("span", {}, tr("VISIBLE NAME")), nameInput),
      el("label", { class: "field", for: `cfg-folder-${k}`, title: tr("The room's identifier, which the agents use. Left empty, it is the repo's name; change it only if two repos share a name.") }, el("span", {}, tr("FOLDER (optional)")), folderInput),
      el("label", { class: "field", for: `cfg-place-${k}` }, el("span", {}, tr("PLACE")), placeInput),
      el("label", { class: "field", for: `cfg-does-${k}`, style: { gridColumn: "1 / -1" } }, el("span", {}, tr("WHAT ITS AGENT DOES (the station's agents read it)")), doesInput),
      // Only an answer to an order this room's session sent, which the user approved, ever goes alone.
      el("label", { class: "field", for: `cfg-answers-${k}`, style: { gridColumn: "1 / -1" }, title: tr("An answer to an order a session of this room sent, and you approved, reaches that session without your approval. Every other order still waits for you.") }, el("span", {}, tr("ANSWERS TO ITS ORDERS")),
        el("select", { id: `cfg-answers-${k}`, onchange: e => change("autoAnswers", e.target.value === "auto" ? true : undefined) },
          [["ask", "Wait for my approval"], ["auto", "Delivered on their own"]].map(([v, text]) => { const o = el("option", { value: v, text: tr(text) }); if ((v === "auto") === ((s.autoAnswers ?? d.autoAnswers) === true)) o.selected = true; return o; }))),
      select(`cfg-body-${k}`, "ROBOT SILHOUETTE", Object.entries(BODY_LABELS), s.body ?? d.body, v => change("body", v)),
      select(`cfg-chassis-${k}`, "CHASSIS COLOUR", Object.entries(CHASSIS_LABELS), s.chassis ?? d.chassis, v => change("chassis", v)),
      select(`cfg-antenna-${k}`, "ANTENNA", Object.entries(ANTENNA_LABELS), s.antenna ?? d.antenna, v => change("antenna", v)),
      select(`cfg-acc-${k}`, "ROBOT ACCESSORY", Object.entries(ACCESSORY_LABELS), s.accessory ?? d.accessory ?? "", v => change("accessory", v || undefined)),
      color(`cfg-accent-${k}`, "ACCENT COLOUR", toHex6(s.accent) || d.accent, v => change("accent", v)),
      color(`cfg-wall-${k}`, "WALL", (Array.isArray(s.wall) && toHex6(s.wall[0])) || d.wall[0], v => change("wall", [v, shade(v, -.25)])),
      select(`cfg-floor-${k}`, "FLOOR", Object.keys(FLOORS).map(f => [f, FLOOR_LABELS[f] || f]), Object.hasOwn(FLOORS, s.floor) ? s.floor : d.floor, v => change("floor", v)),
      select(`cfg-width-${k}`, "WIDTH", widths, width, v => change("weight", Number(v))),
      el("div", { class: "field wide" }, el("span", {}, tr("FURNITURE")),
        el("div", { class: "chips" }, Object.keys(FURN).map(f => el("button", { class: "chip", type: "button", "aria-pressed": String(furniture.includes(f)),
          onclick: () => { change("furniture", furniture.includes(f) ? furniture.filter(x => x !== f) : furniture.concat(f)); renderConfig(); } }, FURNITURE_LABELS[f] || f))))),
    el("p", { class: "hint", text: tr("It is saved with the configuration's SAVE button.") }));
}
let cfgForm = null;
// The decks as the form edits them, in the layout's own form: a label and the
// rooms on it (a department's key, "a|b" alternatives, or a shared room such
// as "#canteen"). The form edits this list, and saving writes it as the layout.
const decksFrom = layout => (Array.isArray(layout) ? layout : []).filter(g => isPlainObject(g) && Array.isArray(g.items))
  .map(g => ({ label: String(g.label ?? ""), items: g.items.filter(i => typeof i === "string" && i) }));
// The deck a room is on, by its index in the form, or -1 when it is on none.
const deckOf = key => cfgForm.decks.findIndex(d => d.items.some(i => i.split("|").includes(key)));
// Puts a room on a deck (by index), or on none (-1): out of every deck first.
function moveToDeck(key, index) {
  for (const d of cfgForm.decks) d.items = d.items.map(i => i.split("|").filter(o => o !== key).join("|")).filter(Boolean);
  if (cfgForm.decks[index]) cfgForm.decks[index].items.push(key);
  markDirty();
  renderConfig();
}
function openConfig() {
  form = null;
  cfgForm = { fromTemplate: false, title: typeof rawDepartments.title === "string" ? rawDepartments.title : "", theme: typeof rawDepartments.theme === "string" && rawDepartments.theme ? rawDepartments.theme : THEME || DEFAULT_THEME, language: LANG, coordination: COORDINATION, keepAwake: rawDepartments.keepAwake === true,
    ambient: Object.fromEntries(["#canteen", "#hangar"].map(kind => [kind, isPlainObject(rawDepartments.departments?.[kind]) ? Object.fromEntries(Object.entries(rawDepartments.departments[kind]).filter(([f]) => SHARED_ROOM_FIELDS.includes(f))) : {}])), repos: rowsFrom(rawDepartments), decks: decksFrom(rawDepartments.layout), offStation: new Set(OFF_STATION), room: null, err: "", isDirty: false, isClosing: false };
  if (!cfgForm.repos.length) cfgForm.repos.push(emptyRow());
  renderConfig();
}
function loadSeedIntoForm() {
  cfgForm = { ...cfgForm, fromTemplate: true, title: cfgForm.title || seed.title || "", theme: Object.hasOwn(THEMES, seed.theme) ? seed.theme : cfgForm.theme, language: Object.hasOwn(LANGUAGES, seed.language) ? seed.language : cfgForm.language, coordination: cfgForm.coordination || seed.coordination || "", repos: rowsFrom(seed, true), decks: decksFrom(withTemplate(rawDepartments, seed).layout), room: null, err: "", isDirty: true };
  renderConfig();
}
function seedRowsMissing() {
  if (!seed) return [];
  const present = new Set(cfgForm.repos.map(r => normalizeRemote(r.remote)).filter(Boolean));
  const folders = new Set(cfgForm.repos.filter(r => r.local).map(r => r.folder.trim()));
  return rowsFrom(seed, true).filter(r => r.local ? !folders.has(r.folder) : !present.has(normalizeRemote(r.remote)));
}
function markDirty() { if (cfgForm) { cfgForm.isDirty = true; cfgForm.isClosing = false; } }
// Closing with unsaved changes takes a second press, so nothing is lost by accident.
function requestCloseConfig() {
  if (!cfgForm || !cfgForm.isDirty || cfgForm.isClosing) return closeModal();
  cfgForm.isClosing = true;
  cfgForm.err = tr("There are unsaved changes. Press CLOSE again to discard them, or SAVE.");
  renderConfig();
}
// The canteen and the hangar: their name, the line under it, their accent and
// wall colours and their floor. Empty fields keep the theme's.
const SHARED_ROOM_FIELDS = ["name", "place", "accent", "wall", "floor"];
function sharedRoomRows() {
  const deckLabel = (d, k) => d.label.trim() || `${tr("DECK")} ${k + 1}`;
  return el("div", { class: "field" }, el("span", {}, tr("SHARED ROOMS")),
    el("p", { class: "hint", text: tr("Where the canteen and the hangar go, or whether they are on the station at all. SETTINGS changes how they look.") }),
    el("div", { class: "shared-rows" }, ["#canteen", "#hangar"].map(kind => el("div", { class: "shared-row" + (cfgForm.sharedRoom === kind ? " editing" : "") },
      el("span", { class: "pixel shared-name", text: ambientSpec(kind, cfgForm.ambient[kind]).name }),
      el("select", { id: `cfg-deck-of-${kind.slice(1)}`, "aria-label": tr("Where {room} goes", { room: ambientSpec(kind, cfgForm.ambient[kind]).name }), onchange: e => {
        if (e.target.value === "off") cfgForm.offStation.add(kind); else cfgForm.offStation.delete(kind);
        moveToDeck(kind, e.target.value === "off" ? -1 : Number(e.target.value));
      } },
        [["off", tr("(not on the station)")], [-1, tr("(no deck)")]].concat(cfgForm.decks.map((d, k) => [k, deckLabel(d, k)])).map(([v, text]) => {
          const o = el("option", { value: String(v), text });
          if (cfgForm.offStation.has(kind) ? v === "off" : v === deckOf(kind)) o.selected = true;
          return o;
        })),
      el("button", { class: "btn btn-ghost room-btn", type: "button", "aria-pressed": String(cfgForm.sharedRoom === kind), onclick: () => { cfgForm.sharedRoom = cfgForm.sharedRoom === kind ? null : kind; cfgForm.room = null; renderConfig(); } }, tr("SETTINGS"))))));
}
// The panel of a shared room, beside the configuration as a repo's room has
// it: a preview and its name, the line under it, colours and floor. Empty
// fields keep the theme's.
function sharedRoomCard(kind) {
  const own = cfgForm.ambient[kind];
  const base = { ...(AMBIENT[kind] || {}), ...(currentTheme().ambient?.[kind] || {}) };
  const id = field => `cfg-${kind.slice(1)}-${field}`;
  const set = (field, value) => { if (value === "" || value === undefined) delete own[field]; else own[field] = value; markDirty(); refreshSharedPreview(kind); };
  const text = (field, label, placeholder, max) => {
    const i = el("input", { type: "text", id: id(field), placeholder, maxlength: String(max), spellcheck: "false", oninput: e => set(field, e.target.value.trim()) });
    i.value = own[field] || "";
    return el("label", { class: "field", for: id(field) }, el("span", {}, tr(label)), i);
  };
  const color = (field, label, value) => {
    const i = el("input", { type: "color", id: id(field), oninput: e => set(field, field === "wall" ? [e.target.value, shade(e.target.value, -.25)] : e.target.value) });
    i.value = value;
    return el("label", { class: "field", for: id(field) }, el("span", {}, tr(label)), i);
  };
  const floor = el("select", { id: id("floor"), onchange: e => set("floor", e.target.value) },
    [["", tr("(the theme's)")]].concat(Object.keys(FLOORS).map(f => [f, FLOOR_LABELS[f] || f])).map(([v, label]) => { const o = el("option", { value: v, text: label }); if (v === (own.floor || "")) o.selected = true; return o; }));
  const spec = ambientSpec(kind, own);
  return el("div", { class: "card room-card", id: "room-card", role: "dialog", "aria-label": tr("Room") },
    el("div", { class: "card-head" }, el("span", { class: "pixel", style: { fontSize: "13px", color: "var(--fg-strong)" } }, tr("ROOM SETTINGS")), el("button", { class: "btn btn-ghost", type: "button", onclick: () => { cfgForm.sharedRoom = null; renderConfig(); } }, tr("CLOSE"))),
    el("div", { class: "sub", text: `${spec.name} · ${tr("shared room")}` }),
    el("div", { id: "room-preview-box" }, sharedPreview(kind)),
    el("div", { class: "room-editor" },
      text("name", "VISIBLE NAME", base.name || "", 40),
      text("place", "LINE UNDER THE NAME", base.sub || "", 80),
      color("accent", "ACCENT COLOUR", toHex6(own.accent) || toHex6(base.accent) || "#ffb43a"),
      color("wall", "WALL", (Array.isArray(own.wall) && toHex6(own.wall[0])) || (Array.isArray(base.wall) && toHex6(base.wall[0])) || "#262b33"),
      el("label", { class: "field", for: id("floor") }, el("span", {}, tr("FLOOR")), floor)),
    Object.keys(own).length ? el("button", { class: "btn btn-ghost", type: "button", style: { justifySelf: "start" }, onclick: () => { cfgForm.ambient[kind] = {}; markDirty(); renderConfig(); } }, tr("BACK TO THE THEME'S")) : null,
    el("p", { class: "hint", text: tr("It is saved with the configuration's SAVE button.") }));
}
// The shared room as it is being edited, drawn as the station draws it.
function sharedPreview(kind) {
  const spec = ambientSpec(kind, cfgForm.ambient[kind]);
  return el("div", { class: "room-preview", style: { borderColor: shade(spec.accent, -.45) } },
    el("div", { class: "room-bg", style: { background: `linear-gradient(180deg,${spec.wall[0]} 0,${spec.wall[1]} 100%)` } }),
    el("div", { class: "room-lights", style: { background: spec.lights } }),
    el("div", { class: "room-floor", style: { background: FLOORS[spec.floor] } }),
    el("span", { class: "plate", style: { position: "absolute", left: "10px", top: "14px", borderColor: spec.accent } }, spec.name),
    el("span", { class: "sub", style: { position: "absolute", left: "10px", top: "44px" }, text: spec.sub }),
    el("div", { class: "preview-floorline" }, el("div", { class: "furniture" }, spec.items.slice(0, 5).map(f => furn(f, 2)))));
}
function refreshSharedPreview(kind) {
  const box = document.getElementById("room-preview-box");
  if (box && cfgForm?.sharedRoom === kind) box.replaceChildren(sharedPreview(kind));
  const name = [...document.querySelectorAll(".shared-row")].find(r => r.querySelector(`#cfg-deck-of-${kind.slice(1)}`))?.querySelector(".shared-name");
  if (name) name.textContent = ambientSpec(kind, cfgForm.ambient[kind]).name;
}

// CONFIGURE in three tabs: the station itself, its repos and rooms, and its decks.
const CONFIG_TABS = [["general", "GENERAL"], ["repos", "REPOS"], ["folders", "FOLDERS"], ["decks", "DECKS"], ["look", "VIEW"]];
const cfgTab = () => CONFIG_TABS.some(([key]) => key === cfgForm?.tab) ? cfgForm.tab : "general";
function renderConfig() {
  const m = document.getElementById("modal");
  if (!cfgForm) return closeModal();
  const input = (id, value, label, placeholder, onInput, disabled) => {
    const i = el("input", { type: "text", id, "aria-label": label, placeholder, spellcheck: "false", autocomplete: "off", disabled, oninput: e => { onInput(e.target.value); markDirty(); } });
    i.value = value;
    return i;
  };
  const deckLabel = (d, k) => d.label.trim() || `${tr("DECK")} ${k + 1}`;
  // A select of the decks a room can be on, plus none.
  const deckSelect = (id, label, key) => el("select", { id, "aria-label": label, onchange: e => moveToDeck(key, Number(e.target.value)) },
    [[-1, tr("(no deck)")]].concat(cfgForm.decks.map((d, k) => [k, deckLabel(d, k)])).map(([v, text]) => {
      const o = el("option", { value: String(v), text });
      if (v === deckOf(key)) o.selected = true;
      return o;
    }));
  const withRefresh = field => { field.addEventListener("change", () => renderConfig()); return field; };
  suggestCoordination();
  const rows = cfgForm.repos.map((r, k) => {
    const isGroup = isGroupRemote(r.remote);
    // The room's visible name, here too, so a room is found and renamed in the
    // list; the SETTINGS panel shows the same name and both follow each other.
    const nameField = isGroup || isCoordinationRow(r) ? el("span") : input(`cfg-room-name-${k}`, r.name, tr("Room name"), rowKey(r) || tr("Room name"), v => {
      r.name = v;
      const other = document.getElementById(`cfg-name-${k}`);
      if (other && other.value !== v) { other.value = v; refreshRoomPreview(); }
    });
    return el("div", { class: "repo-row" + (cfgForm.room === k ? " selected" : "") },
      r.local ? withRefresh(input(`cfg-remote-${k}`, r.folder, tr("Folder of the room"), tr("folder name"), v => { r.folder = v; }))
        : withRefresh(input(`cfg-remote-${k}`, r.remote, tr("Repo remote"), tr("server/group/repo"), v => { r.remote = v; })),
      nameField,
      // The coordination's sessions have no room on the station, so no deck either.
      isCoordinationRow(r) ? el("span", { class: "coord-tag", title: tr("This repo's session delivers the orders; it has no room") }, tr("COORDINATION"))
        : isGroup || !rowKey(r) ? el("span") : deckSelect(`cfg-deck-of-${k}`, tr("The room's deck"), rowKey(r)),
      isGroup || isCoordinationRow(r) ? el("span") : el("button", { class: "btn btn-ghost room-btn" + (needsDescription(r) ? " needs-desc" : ""), type: "button", "aria-pressed": String(cfgForm.room === k), title: needsDescription(r) ? tr("Describe what its agent does: the station's agents read it") : tr("The room's name, what its agent does and its look"), onclick: () => {
        cfgForm.room = cfgForm.room === k ? null : k; renderConfig();
        if (cfgForm.room != null && window.matchMedia("(max-width: 720px)").matches) document.getElementById("room-card")?.scrollIntoView({ behavior: "smooth", block: "start" });
      } }, tr("SETTINGS")),
      isCoordinationRow(r) || r.local ? el("span")
        : el("button", { class: "btn btn-ghost issues-btn", type: "button", "data-label": tr("ISSUES") + ":", "aria-pressed": String(r.issues !== false), title: tr(isGroup ? "Show the open issues of this group's repos on the station" : "Show this repo's open issues on the station"), onclick: () => { r.issues = r.issues === false; markDirty(); renderConfig(); } }, r.issues === false ? tr("NO") : tr("YES")),
      el("span", { class: "move" },
        el("button", { class: "btn btn-ghost", type: "button", title: tr("Up: its room is drawn earlier"), "aria-label": tr("Move this repo up"), disabled: neighbourOf(k, -1) < 0, onclick: () => moveRepo(k, -1) }, "▲"),
        el("button", { class: "btn btn-ghost", type: "button", title: tr("Down: its room is drawn later"), "aria-label": tr("Move this repo down"), disabled: neighbourOf(k, 1) < 0, onclick: () => moveRepo(k, 1) }, "▼")),
      el("button", { class: "btn btn-ghost del", type: "button", title: tr("Remove this repo"), "aria-label": tr("Remove this repo"), onclick: () => {
        cfgForm.repos.splice(k, 1); cfgForm.err = ""; markDirty();
        if (cfgForm.room === k) cfgForm.room = null; else if (cfgForm.room > k) cfgForm.room--;
        renderConfig();
      } }, "✕"));
  });
  const repoRows = rows.filter((_, k) => !cfgForm.repos[k].local);
  const folderRows = rows.flatMap((row, k) => cfgForm.repos[k].local ? [el("div", { class: "folder-room" }, row, folderPathsLine(cfgForm.repos[k], k))] : []);
  const roomRow = cfgForm.room != null ? cfgForm.repos[cfgForm.room] : null;
  const missing = seedRowsMissing();
  const card = el("div", { class: "card config", role: "dialog", "aria-label": tr("Station configuration") },
    el("div", { class: "card-head" }, el("span", { class: "pixel", style: { fontSize: "13px", color: "var(--fg-strong)" } }, tr("CONFIGURATION")), el("button", { class: "btn btn-ghost", type: "button", onclick: requestCloseConfig }, tr("CLOSE"))),
    el("div", { class: "cfg-tabs", role: "tablist" }, CONFIG_TABS.map(([key, label]) => el("button", { class: "tab", role: "tab", type: "button", "aria-selected": String(cfgTab() === key), onclick: () => { cfgForm.tab = key; if (key !== "repos" && key !== "folders") cfgForm.room = null; if (key !== "decks") cfgForm.sharedRoom = null; renderConfig(); } }, tr(label)))),
    cfgTab() === "repos" ? el("div", { class: "cfg-pane", role: "tabpanel", "aria-label": tr("Repos") },
    seed && !REPOS.length && !cfgForm.fromTemplate ? el("div", { class: "field" }, el("span", {}, tr("TEMPLATE")),
      el("p", { class: "hint", text: tr("This station has no repos yet. You can start from the template, which brings the repos, the rooms and their layout, and then remove or add what you want before saving. Whatever the station already has is kept.") }),
      el("button", { class: "btn btn-cyan", type: "button", style: { justifySelf: "start" }, onclick: loadSeedIntoForm }, tr("START FROM THE TEMPLATE"))) : null,
    el("div", { class: "field" }, el("span", {}, tr("STATION REPOS")),
      el("p", { class: "hint", text: tr("One row per repo, with the remote of its origin (for example github.com/organization/repo). A remote ending in /* takes every repo of that group, each with its own room. The rooms are drawn in the order of this list: move them with ▲ and ▼. ROOM is the room's visible name, which SETTINGS also edits with what its agent does and its look. ISSUES says whether the station shows the repo's open issues.") }),
      el("div", { class: "repo-head" }, el("span", { text: tr("REMOTE") }), el("span", { text: tr("ROOM") }), el("span", { text: tr("DECK") }), el("span"), el("span", { text: tr("ISSUES") }), el("span", { text: tr("ORDER") }), el("span")),
      el("div", { class: "repo-rows" }, repoRows),
      el("div", { style: { display: "flex", flexWrap: "wrap", gap: "8px", alignItems: "center" } },
        el("button", { class: "quick", type: "button", onclick: () => { cfgForm.repos.push(emptyRow()); markDirty(); renderConfig(); document.getElementById(`cfg-remote-${cfgForm.repos.length - 1}`)?.focus(); } }, tr("+ ADD REPO")),
        missing.length ? el("select", { id: "cfg-from-seed", "aria-label": tr("Add a repo from the template"), style: { width: "auto", maxWidth: "100%" }, onchange: e => {
          const row = missing[Number(e.target.value)];
          if (!row) return;
          cfgForm.repos = cfgForm.repos.filter(r => r.remote.trim() || r.local);
          cfgForm.repos.push(row);
          cfgForm.room = null;
          markDirty();
          renderConfig();
        } },
          [el("option", { value: "", text: `${tr("+ ADD FROM THE TEMPLATE")} (${missing.length})` })].concat(missing.map((r, k) => el("option", { value: String(k), text: r.name ? `${r.name} · ${r.remote || r.folder}` : r.remote || r.folder })))) : null)),
    (() => { const bare = cfgForm.repos.map(r => normalizeRemote(r.remote)).filter(r => r && r.split("/").length < 3); return bare.length ? el("p", { class: "hint warn", text: tr("{remotes}: no server in the remote, so no clone matches it and its room shows as not cloned. Write the server in front, such as github.com/.", { remotes: bare.join(", ") }) }) : null; })(),
    orphanRooms().length ? el("p", { class: "hint warn", text: tr("The rooms {rooms} are on the decks but their repo is not in this list, so the station draws them and the sessions cannot ask them for work. Add their repo here, or save: saving takes them off the decks.", { rooms: orphanRooms().map(f => `${deptOf(f).name} (${f})`).join(", ") }) }) : null,
    describeWarning(r => !r.local),
    repoScanBox(),
    el("p", { class: "hint", text: tr("The rooms change on saving. Removing a repo removes its room too. A new repo only shows in the sessions opened afterwards, or after /reload-plugins in those already open.") }))
    : cfgTab() === "folders" ? el("div", { class: "cfg-pane", role: "tabpanel", "aria-label": tr("Folders") },
    el("div", { class: "field" }, el("span", {}, tr("FOLDER ROOMS")),
      el("p", { class: "hint", text: tr("A folder room is a room whose agents work in a folder that is no git repo. One row per room, with the name of its folder and, under it, the folder's full path on each computer (empty when it is next to the coordination repo). It has no issues, so no handoffs: ask it for work with orders. Move the rows with ▲ and ▼; SETTINGS edits its name, what its agent does and its look.") }),
      folderRows.length ? el("div", { class: "repo-head" }, el("span", { text: tr("FOLDER") }), el("span", { text: tr("ROOM") }), el("span", { text: tr("DECK") }), el("span"), el("span"), el("span", { text: tr("ORDER") }), el("span")) : null,
      folderRows.length ? el("div", { class: "repo-rows" }, folderRows) : el("p", { class: "hint", text: tr("This station has no folder rooms yet.") }),
      el("div", { style: { display: "flex", flexWrap: "wrap", gap: "8px", alignItems: "center" } },
        el("button", { class: "quick", type: "button", onclick: () => { cfgForm.repos.push(emptyFolderRow()); markDirty(); renderConfig(); document.getElementById(`cfg-remote-${cfgForm.repos.length - 1}`)?.focus(); } }, tr("+ ADD FOLDER ROOM")))),
    describeWarning(r => !!r.local),
    folderRoomsBox(),
    el("p", { class: "hint", text: tr("The rooms and their folders change on saving; the dispatchers look for them again at once. Sessions already open in a folder join its room once they are opened again.") }))
    : cfgTab() === "decks" ? el("div", { class: "cfg-pane", role: "tabpanel", "aria-label": tr("Decks") },
    el("div", { class: "field" }, el("span", {}, tr("DECKS")),
      el("p", { class: "hint", text: tr("Each deck is a named row of rooms. Choose each room's deck in its row, under REPOS. The decks are drawn in this order (▲ ▼), the rooms of a deck in the order of the repo list, and a room on no deck shows at the end, under OTHERS. A deck with no rooms yet is kept, and shows on the station once a room is on it.") }),
      el("div", { class: "deck-rows" }, cfgForm.decks.map((d, k) => {
        const name = input(`cfg-deck-${k}`, d.label, tr("Deck name"), tr("DECK NAME"), v => { d.label = v; });
        // The rooms' selects show the new name once the field is left.
        name.addEventListener("change", () => renderConfig());
        return el("div", { class: "deck-row" }, name,
          el("span", { class: "sub", text: pl(d.items.length, "room", "rooms") }),
          el("span", { class: "move" },
            el("button", { class: "btn btn-ghost", type: "button", title: tr("Up: the deck is drawn earlier"), "aria-label": tr("Move this deck up"), disabled: k === 0, onclick: () => moveDeck(k, -1) }, "▲"),
            el("button", { class: "btn btn-ghost", type: "button", title: tr("Down: the deck is drawn later"), "aria-label": tr("Move this deck down"), disabled: k === cfgForm.decks.length - 1, onclick: () => moveDeck(k, 1) }, "▼")),
          el("button", { class: "btn btn-ghost del", type: "button", title: tr("Remove this deck: its rooms are left on no deck"), "aria-label": tr("Remove this deck"), onclick: () => { cfgForm.decks.splice(k, 1); markDirty(); renderConfig(); } }, "✕"));
      })),
      el("div", { style: { display: "flex", flexWrap: "wrap", gap: "8px", alignItems: "center" } },
        el("button", { class: "quick", type: "button", onclick: () => { cfgForm.decks.push({ label: "", items: [] }); markDirty(); renderConfig(); document.getElementById(`cfg-deck-${cfgForm.decks.length - 1}`)?.focus(); } }, tr("+ ADD DECK")))),
    sharedRoomRows())
    : cfgTab() === "look" ? lookPane()
    : el("div", { class: "cfg-pane", role: "tabpanel", "aria-label": tr("General") },
    el("div", { style: { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: "10px" } },
      el("label", { class: "field", for: "cfg-title" }, el("span", {}, tr("TITLE")), input("cfg-title", cfgForm.title, tr("Title"), tr("STATION"), v => { cfgForm.title = v; })),
      el("label", { class: "field", for: "cfg-theme" }, el("span", {}, tr("THEME")),
        // A theme the config names but whose script did not load stays on offer,
        // so saving never swaps it for another.
        el("select", { id: "cfg-theme", onchange: e => { cfgForm.theme = e.target.value; markDirty(); } }, Object.entries(THEMES).map(([key, th]) => [key, th.label]).concat(
          cfgForm.theme && !Object.hasOwn(THEMES, cfgForm.theme) ? [[cfgForm.theme, tr("{theme} (not loaded)", { theme: cfgForm.theme })]] : []).map(([key, label]) => {
          const o = el("option", { value: key, text: label });
          if (key === cfgForm.theme) o.selected = true;
          return o;
        }))),
      el("label", { class: "field", for: "cfg-language" }, el("span", {}, tr("LANGUAGE")),
        el("select", { id: "cfg-language", onchange: e => { cfgForm.language = e.target.value; markDirty(); } }, Object.entries(LANGUAGES).map(([key, name]) => {
          const o = el("option", { value: key, text: name });
          if (key === cfgForm.language) o.selected = true;
          return o;
        }))),
      el("label", { class: "field", for: "cfg-coordination" }, el("span", {}, tr("COORDINATION")), coordinationSelect()),
      el("div", { class: "field" }, el("span", {}, tr("KEEP AWAKE")),
        el("button", { class: "btn btn-ghost", id: "cfg-keep-awake", type: "button", "aria-pressed": String(cfgForm.keepAwake), style: { minHeight: "0", height: "34px", color: cfgForm.keepAwake ? "var(--cyan)" : "" }, onclick: () => { cfgForm.keepAwake = !cfgForm.keepAwake; markDirty(); renderConfig(); } }, cfgForm.keepAwake ? tr("YES") : tr("NO")))),
    el("p", { class: "hint", text: tr("The coordination is the repo whose Claude Code session delivers the orders you approve; it has no room on the station. A clone of agent-station, which holds this page, is the recommended one, and it is chosen for you once you add it. Keep a session open in it: after restarting Claude Code, or opening that session again, send it any message to wake it up, and the bridge shows the dispatcher running.") }),
    cfgForm.keepAwake && keepAwakeBlockedBy(Date.now()) ? el("p", { class: "hint warn", text: tr("KEEP AWAKE does not work on {machine}: its coordination session is in the {mode} permission mode, and it needs permissions bypassed", keepAwakeBlockedBy(Date.now())) }) : null,
    el("p", { class: "hint", text: tr("KEEP AWAKE: the app stops a session's process after a while without activity, and with the coordination session's goes the dispatcher, so approved orders wait until someone writes to it. Switched on, the session that dispatches keeps a command running in the background, which costs no tokens, so the app leaves it running and orders are delivered at any hour. While it runs, the app may count the session as busy, and then its setting to keep the computer awake while Claude works keeps the computer from going to sleep on its own. It needs the coordination session with permissions bypassed: in any other mode, Claude Code refuses the command.") })),
    el("div", { style: { display: "flex", justifyContent: "space-between", alignItems: "center", gap: "10px" } },
      el("span", { class: "err", "aria-live": "polite", text: cfgForm.err }),
      el("button", { class: "btn btn-cyan", type: "button", onclick: saveConfig }, tr("SAVE"))));
  showModal(el("div", { class: "sheet sheet-config", onclick: e => e.stopPropagation() }, card, roomRow && !isGroupRemote(roomRow.remote) ? roomCard(roomRow, cfgForm.room) : cfgForm.sharedRoom ? sharedRoomCard(cfgForm.sharedRoom) : null), requestCloseConfig);
}
// The rooms of a tab with no description of what their agent does.
function describeWarning(isOfTab) {
  const rows = cfgForm.repos.filter(r => isOfTab(r) && needsDescription(r));
  return rows.length ? el("p", { class: "hint warn", text: tr("Rooms without a description: {rooms}. The station's agents read what each room's agent does to know where a task belongs; write it under SETTINGS.", { rooms: rows.map(rowKey).join(", ") }) }) : null;
}
// CONFIGURE, FOLDERS: where a folder room's folder is on each computer that
// runs a dispatcher. Left empty, it is looked for next to the coordination
// repo. Saved with SAVE; the dispatcher of that computer marks the folder and
// says here what it found.
const FOLDER_PATH_STATES = {
  found: ["ok", "found"],
  missing: ["warn", "not found on this computer"],
  repo: ["warn", "a git repo with a remote: add it in REPOS by its remote"],
  taken: ["warn", "it has the mark of another room"],
};
function folderPathsLine(r, k) {
  const machines = [...dispatchers].filter(d => d.machine).sort((a, c) => String(a.machine).localeCompare(String(c.machine)));
  if (!machines.length) return el("p", { class: "hint", text: tr("Its folder on each computer can be set once a dispatcher has run there.") });
  return el("div", { class: "folder-paths" }, machines.map(d => {
    const machine = String(d.machine), path = String(r.paths?.[machine] ?? ""), room = rowKey(r);
    const scan = (Array.isArray(d.folderPaths) ? d.folderPaths : []).find(f => isPlainObject(f) && f.room === room && f.path === path.trim());
    const isNear = !path.trim() && Array.isArray(d.rooms) && d.rooms.includes(room);
    const [cls, text] = scan && FOLDER_PATH_STATES[scan.state] ? FOLDER_PATH_STATES[scan.state] : path.trim() ? ["", "not looked at yet"] : isNear ? ["ok", "found next to the coordination repo"] : ["", ""];
    const field = el("input", { type: "text", id: `cfg-fpath-${k}-${machine}`, spellcheck: "false", placeholder: tr("full path, or empty if it is next to the coordination repo"), "aria-label": tr("Folder of {room} on {machine}", { room: room || tr("the room"), machine }), oninput: e => { r.paths = { ...(r.paths || {}), [machine]: e.target.value }; markDirty(); } });
    field.value = path;
    return el("label", { class: "folder-path", for: field.id }, el("span", { class: "sub", text: tr("On {machine}", { machine }) }), field, text ? el("span", { class: cls, text: tr(text) }) : el("span"));
  }));
}
// CONFIGURE, FOLDERS: how a folder room's folder is marked by hand. The mark holds the
// station's URL and the room's id; once the room is saved, the coordination
// session writes it when the user asks, or the user creates the file.
function folderRoomsBox() {
  const rows = cfgForm.repos.filter(r => r.local && r.folder.trim());
  if (!rows.length) return null;
  return el("details", { class: "field marks" },
    el("summary", { class: "sub", text: tr("The marks, to create them by hand") }),
    el("p", { class: "hint", text: tr("A folder becomes its room by a mark, the file {file} inside it. The dispatcher of each computer writes it in the folder set for that computer once you save; with no folder set there, it looks next to the coordination repo for a folder already marked. To mark one by hand, create the file with the text below.", { file: MARK_FILE }) }),
    rows.map(r => el("div", { style: { display: "grid", gap: "4px" } },
      el("span", { class: "sub", text: `${r.folder.trim()}/${MARK_FILE}` }),
      el("pre", { style: { margin: "0", padding: "8px", background: "var(--bg-deep, #0b0f17)", border: "1px solid var(--line, #2a3242)", fontSize: "12px", whiteSpace: "pre-wrap", wordBreak: "break-all", userSelect: "all" } }, folderMarkText(r.local)))));
}
// CONFIGURE, REPOS: the station's repos each computer's dispatcher found next
// to its coordination repo, and the rooms with no clone there. FIND REPOS asks
// the dispatchers to look again (config/refresh reposAskedAt), for a repo cloned
// while the coordination session runs; they answer on their lease.
let reposAskedAt = 0;
const REPOS_ASK_WAIT_MS = 2 * 60 * 1000;
function repoScanBox() {
  return el("div", { class: "field", id: "cfg-repo-scan" }, ...repoScanParts());
}
function repoScanParts() {
  const now = Date.now();
  const configured = REPOS.filter(r => !isGroupRemote(r.remote)).map(repoFolder).filter(f => f && f !== COORDINATION);
  const isSearching = reposAskedAt > 0 && now - reposAskedAt < REPOS_ASK_WAIT_MS && !dispatchers.some(d => (d.roomsScannedAt || 0) >= reposAskedAt);
  const machines = [...dispatchers].sort((a, c) => String(a.machine).localeCompare(String(c.machine)));
  return [
    el("span", {}, tr("REPOS ON EACH COMPUTER")),
    el("p", { class: "hint", text: tr("The dispatcher of each computer finds the station's repos in the folders next to the coordination repo: when it starts, before failing an order for a room it does not find, and when you press FIND REPOS. After cloning a repo there, press it so the room takes orders without restarting the coordination session. You can also ask the coordination session to look for them.") }),
    el("p", { class: "hint", text: tr("A repo or a folder room elsewhere on a computer: write its path under that computer, or its parent ending in \\* to take every folder inside. The paths are that computer's alone, and only say where to look: each folder is still known by its remote or its mark.") }),
    machines.length ? el("div", { class: "repo-scan" }, machines.map(d => {
      const rooms = Array.isArray(d.rooms) ? d.rooms : null;
      const missing = rooms ? configured.filter(f => !rooms.includes(f)) : [];
      return el("div", { class: "repo-scan-machine" },
        el("div", { class: "repo-scan-row" },
          el("b", { class: "pixel", text: d.machine || "?" }),
          el("span", { text: rooms ? `${pl(rooms.length, "room", "rooms")}${d.roomsScannedAt ? " · " + ago(d.roomsScannedAt, now) : ""}` : tr("has not looked for them yet") }),
          missing.length ? el("span", { class: "warn", text: tr("no clone here: {rooms}", { rooms: missing.map(f => deptOf(f).name).join(", ") }) }) : rooms ? el("span", { class: "ok", text: tr("every room is here") }) : null),
        d.machine ? placesEditor(d) : null);
    })) : el("p", { class: "hint", text: tr("No dispatcher has run on any computer yet.") }),
    el("button", { class: "btn btn-ghost", type: "button", style: { justifySelf: "start" }, disabled: isSearching, onclick: askRepos }, isSearching ? tr("LOOKING…") : tr("↻ FIND REPOS")),
  ];
}
// CONFIGURE, REPOS: the places each computer looks in besides the coordination
// repo's neighbours (config/places, byMachine), with what each gave on its last
// scan. The paths belong to that computer alone: its dispatcher reads only its
// own. A place says where to look; what each folder is, its remote or its mark
// says. A list being typed is kept across redraws (placesDraft).
let placesDoc = {}, placesDraft = {}, placesErr = {};
// A drive path or a Unix one, never a network path (\\server\share), as the plugin takes them.
const PLACE_PATH = /^([A-Za-z]:[\\/]|\/(?![\\/]))/;
const placesOf = machine => {
  const listed = isPlainObject(placesDoc.byMachine) ? placesDoc.byMachine[machine] : null;
  return Array.isArray(listed) ? listed.filter(p => typeof p === "string") : [];
};
function placesEditor(d) {
  const machine = String(d.machine), saved = placesOf(machine);
  const scanned = new Map((Array.isArray(d.places) ? d.places : []).filter(isPlainObject).map(p => [p.path, p]));
  const text = placesDraft[machine] ?? saved.join("\n");
  const isChanged = text.split("\n").map(l => l.trim()).filter(Boolean).join("\n") !== saved.join("\n");
  const area = el("textarea", { id: `cfg-places-${machine}`, rows: String(Math.max(2, Math.min(6, text.split("\n").length + 1))), spellcheck: "false", placeholder: tr("D:\\Clients\\*   (each folder inside)\nD:\\Projects\\notes   (this folder)"), "aria-label": tr("Places where {machine} also looks", { machine }), oninput: e => { placesDraft[machine] = e.target.value; placesErr[machine] = ""; } });
  area.value = text;
  area.addEventListener("change", refreshRepoScan);
  return el("div", { class: "places" },
    el("span", { class: "sub", text: tr("Also looks in (one path per line, of this computer; ending in \\* takes each folder inside):") }),
    area,
    saved.length ? el("div", { class: "repo-scan-row" }, saved.map(path => {
      const p = scanned.get(path);
      return el("span", { class: p?.isMissing ? "warn" : p ? (p.rooms ? "ok" : "") : "", text: `${path}: ${!p ? tr("not looked at yet") : p.isMissing ? tr("not found") : pl(p.rooms, "room", "rooms")}` });
    })) : null,
    placesErr[machine] ? el("span", { class: "warn", text: placesErr[machine] }) : null,
    isChanged || placesDraft[machine] !== undefined ? el("button", { class: "btn btn-ghost", type: "button", style: { justifySelf: "start" }, onclick: () => savePlaces(machine) }, tr("SAVE PLACES")) : null);
}
async function savePlaces(machine) {
  if (!db) return;
  const lines = String(placesDraft[machine] ?? placesOf(machine).join("\n")).split("\n").map(l => l.trim()).filter(Boolean);
  const bad = lines.filter(l => !PLACE_PATH.test(l));
  if (bad.length) { placesErr[machine] = tr("Not a full path: {paths}. Write it from the drive, such as D:\\Clients.", { paths: bad.join(", ") }); return refreshRepoScan(); }
  const byMachine = { ...(isPlainObject(placesDoc.byMachine) ? placesDoc.byMachine : {}) };
  if (lines.length) byMachine[machine] = [...new Set(lines)]; else delete byMachine[machine];
  try {
    await db.doc("config/places").set({ ...placesDoc, byMachine });
    delete placesDraft[machine];
    placesErr[machine] = "";
    toast(tr("Places of {machine} saved: its dispatcher looks in them now.", { machine }));
    await askRepos();
  } catch (error) {
    placesErr[machine] = tr("They could not be saved ({code}). Try again.", { code: error?.code || "error" });
    refreshRepoScan();
  }
}
// Redrawn in place when the dispatchers answer, so typing elsewhere in the form is not disturbed.
function refreshRepoScan() {
  const box = document.getElementById("cfg-repo-scan");
  if (!box) return;
  const focused = document.activeElement?.id?.startsWith("cfg-places-") ? document.activeElement : null;
  const id = focused?.id, at = focused ? [focused.selectionStart, focused.selectionEnd] : null;
  box.replaceChildren(...repoScanParts());
  const again = id ? document.getElementById(id) : null;
  if (again) { again.focus(); again.setSelectionRange(at[0], at[1]); }
}
async function askRepos() {
  if (!db) return;
  const now = Date.now();
  if (!dispatchers.some(d => now - (d.heartbeatAt || 0) < LEASE_MS)) toast(tr("No dispatcher is running: the repos will be looked for when the coordination session wakes up."));
  reposAskedAt = now;
  refreshRepoScan();
  try {
    await db.doc("config/refresh").set({ reposAskedAt: now });
  } catch (error) {
    reposAskedAt = 0;
    toast(tr("The repos could not be asked for ({code}). Try again.", { code: error?.code || "error" }));
    refreshRepoScan();
  }
}
// CONFIGURE, VIEW: this browser's sizes, legend and light. Each change shows at
// once and is kept here alone, so SAVE has nothing to do with it.
function lookPane() {
  const pct = z => `${Math.round(z * 100)}%`;
  const choice = (id, label, hint, value, options, onPick) => el("label", { class: "field", for: id }, el("span", {}, tr(label)),
    el("select", { id, onchange: e => { onPick(e.target.value); renderConfig(); } }, options.map(([v, text]) => {
      const o = el("option", { value: String(v), text });
      if (String(v) === String(value)) o.selected = true;
      return o;
    })),
    el("p", { class: "hint", text: tr(hint) }));
  const toNumberOrAuto = v => v === "auto" ? "auto" : Number(v);
  const isDefault = Object.entries(LOOK_DEFAULTS).every(([k, v]) => LOOK[k] === v);
  return el("div", { class: "cfg-pane", role: "tabpanel", "aria-label": tr("View") },
    el("p", { class: "hint", text: tr("How this browser draws the station. Each change shows at once and is kept in this browser only, so every screen can have its own; SAVE is not needed.") }),
    el("div", { style: { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: "10px" } },
      choice("look-station", "STATION SIZE", "Rooms, robots and their texts. Automatic takes the largest size that fits the window; a fixed size keeps it, and the page scrolls if it does not fit. 100% is the robots' full size.",
        LOOK.station, [["auto", tr("Automatic")], ...STATION_SIZES.map(z => [z, pct(z)])], v => setLook({ station: toNumberOrAuto(v) })),
      choice("look-bridge", "BRIDGE SIZE", "The bridge beside the station, its texts included. Automatic shrinks it a little when the station has to shrink a lot.",
        LOOK.bridge, [["auto", tr("Automatic")], ...BRIDGE_SIZES.map(z => [z, pct(z)])], v => setLook({ bridge: toNumberOrAuto(v) })),
      choice("look-dialog", "DIALOG SIZE", "The windows that open over the station: an order, a robot's card, the lists and this configuration, with their texts.",
        LOOK.dialog, DIALOG_SIZES.map(z => [z, pct(z)]), v => setLook({ dialog: Number(v) })),
      choice("look-light", "LIGHT", "The station's light follows your clock (morning, day, dusk and night), or stays as by day.",
        LOOK.light, [["clock", tr("By the clock")], ["day", tr("Always day")]], v => setLook({ light: v })),
      choice("look-map", "STATION MAP", "The bridge's map of the rooms, coloured by what their robots do.",
        LOOK.map ? "yes" : "no", [["yes", tr("YES")], ["no", tr("NO")]], v => setLook({ map: v === "yes" })),
      choice("look-recent", "RECENT ORDERS", "The bridge's last orders. Hidden, every order is still in LIST and in the header's buttons.",
        LOOK.recent ? "yes" : "no", [["yes", tr("YES")], ["no", tr("NO")]], v => setLook({ recent: v === "yes" })),
      choice("look-legend", "LEGEND", "The key to the robots' states and colours, at the foot of the bridge.",
        LOOK.legend ? "yes" : "no", [["yes", tr("YES")], ["no", tr("NO")]], v => setLook({ legend: v === "yes" }))),
    isDefault ? null : el("button", { class: "btn btn-ghost", type: "button", style: { justifySelf: "start" }, onclick: () => { setLook({ ...LOOK_DEFAULTS }); renderConfig(); } }, tr("BACK TO AUTOMATIC")));
}
// Saving starts from the station's config as it is now, not as it was when the
// dialog opened, so a change made meanwhile elsewhere is kept; only what the
// form changed is written over it. Rooms and layout entries of repos that are
// no longer in the station are dropped (all of them are kept while a /* row
// may still bring repos in); shared rooms such as #canteen always stay.
async function saveConfig() {
  if (!db) { cfgForm.err = tr("The station is not connected in this view."); return renderConfig(); }
  const title = cfgForm.title.trim(), coordination = cfgForm.coordination.trim();
  const folderRooms = {};
  for (const row of cfgForm.repos.filter(r => r.local && r.folder.trim())) {
    for (const [machine, raw] of Object.entries(row.paths || {})) {
      const path = String(raw ?? "").trim().replace(/[\\/]+$/, "");
      if (!path) continue;
      if (!PLACE_PATH.test(path) || /[\\/]\*$/.test(path)) { cfgForm.err = tr("The folder of {room} on {machine} is not a full path of a folder: write it from the drive, such as D:\\Work\\{room}.", { room: row.folder.trim(), machine }); return renderConfig(); }
      (folderRooms[machine] ||= {})[row.folder.trim()] = path;
    }
  }
  if (coordination && !FOLDER_PATTERN.test(coordination)) { cfgForm.err = tr("The coordination takes only letters, digits, dot, hyphen and underscore."); return renderConfig(); }
  const base = cfgForm.fromTemplate && seed ? withTemplate(rawDepartments, seed) : rawDepartments;
  const current = isPlainObject(base.departments) ? base.departments : {};
  const repos = [], seenRemotes = new Set(), keys = new Map(), departments = {};
  let hasGroup = false;
  for (const row of cfgForm.repos) {
    const remote = normalizeRemote(row.remote), name = row.name.trim();
    let key;
    if (row.local) {
      key = row.folder.trim();
      if (!key) continue;
      if (!FOLDER_ROOM_NAME.test(key)) { cfgForm.err = tr("The folder \"{folder}\" takes only letters, digits, dot, hyphen and underscore.", { folder: key }); return renderConfig(); }
      if (key === coordination) { cfgForm.err = tr("The coordination has to be a repo, not a folder room."); return renderConfig(); }
      if (keys.has(key)) { cfgForm.err = tr("{a} and {b} would go to the same room, \"{room}\": give one of them another department.", { a: keys.get(key), b: key, room: key }); return renderConfig(); }
      keys.set(key, key);
      repos.push({ folder: key, local: row.local });
    } else {
    if (!remote) continue;
    const isGroup = remote.endsWith("/*"), folder = isGroup ? "" : row.folder.trim();
    if (!/^[^/\s]+\/\S+$/.test(remote)) { cfgForm.err = tr("\"{remote}\" does not look like a remote: write server/group/repo.", { remote: row.remote.trim() }); return renderConfig(); }
    // owner/repo without its server matches no clone's origin, so its room would never find one.
    if (remote.split("/").length < 3) { cfgForm.err = tr("\"{remote}\" is missing its server: write it as github.com/{remote}, or with the server it lives on.", { remote }); return renderConfig(); }
    if (seenRemotes.has(remote)) { cfgForm.err = tr("{remote} is repeated.", { remote }); return renderConfig(); }
    if (folder && !FOLDER_PATTERN.test(folder)) { cfgForm.err = tr("The folder \"{folder}\" takes only letters, digits, dot, hyphen and underscore.", { folder }); return renderConfig(); }
    seenRemotes.add(remote);
    repos.push({ remote, ...(folder ? { folder } : {}), ...(row.issues === false ? { issues: false } : {}) });
    if (isGroup) { hasGroup = true; continue; }
    key = folder || remote.split("/").pop();
    if (keys.has(key)) { cfgForm.err = tr("{a} and {b} would go to the same room, \"{room}\": give one of them another department.", { a: keys.get(key), b: remote, room: key }); return renderConfig(); }
    keys.set(key, remote);
    }
    // An existing room keeps what nobody touched; a new one (or one renamed)
    // takes the row's whole room, or the template's.
    const existing = isPlainObject(current[key]) ? current[key] : null;
    const fromTemplate = isPlainObject(seed?.departments?.[key]) ? seed.departments[key] : {};
    const room = existing
      ? { ...existing, ...Object.fromEntries([...row.touched].filter(f => f in row.style).map(f => [f, row.style[f]])) }
      : { ...fromTemplate, ...row.style };
    for (const f of row.touched) if (!(f in row.style)) delete room[f];
    if (name) room.name = name; else delete room.name;
    if (!room.accessory) delete room.accessory;
    if (typeof room.place === "string" && !room.place.trim()) delete room.place;
    if (Object.keys(room).length) departments[key] = room;
  }
  // Rooms of repos that left the station go with them, unless a /* row may still need them.
  const isInStation = key => keys.has(key) || key === coordination || hasGroup;
  for (const [key, room] of Object.entries(current)) if (!keys.has(key) && isInStation(key)) departments[key] = room;
  const layout = cfgForm.decks.map(g => ({
    ...g,
    items: (Array.isArray(g.items) ? g.items : []).map(item => {
      if (typeof item !== "string") return null;
      if (item.startsWith("#")) return item;
      const options = item.split("|").filter(isInStation);
      return options.length ? options.join("|") : null;
    }).filter(Boolean),
  // A named deck is kept with no rooms yet, so it can be saved first and its
  // rooms chosen after; the station draws it once a room is on it. A row left
  // with neither a name nor rooms is dropped.
  })).filter(g => g.items.length || String(g.label ?? "").trim());
  // The shared rooms keep only what was set for them; with nothing set, the theme's look.
  for (const kind of ["#canteen", "#hangar"]) {
    const own = Object.fromEntries(Object.entries(cfgForm.ambient?.[kind] || {}).filter(([f, v]) => SHARED_ROOM_FIELDS.includes(f) && v !== "" && v !== undefined));
    if (Object.keys(own).length) departments[kind] = own; else delete departments[kind];
  }
  const doc = { ...base, title, theme: cfgForm.theme, language: cfgForm.language, coordination, repos, departments, layout, offStation: [...cfgForm.offStation] };
  if (cfgForm.keepAwake) doc.keepAwake = true; else delete doc.keepAwake;
  delete doc.doneLabel;
  if (Array.isArray(rawDepartments.aliases)) doc.aliases = rawDepartments.aliases; else delete doc.aliases;
  try {
    await db.doc("config/departments").set(doc);
    // The folder rooms' folders, kept apart from the configuration since they
    // belong to each computer; written only when they change.
    if (JSON.stringify(folderRooms) !== JSON.stringify(isPlainObject(placesDoc.folderRooms) ? placesDoc.folderRooms : {})) {
      await db.doc("config/places").set({ ...placesDoc, folderRooms });
      await askRepos();
    }
    closeModal();
    toast(tr("Configuration saved."));
  } catch (error) {
    cfgForm.err = tr("It could not be saved ({code}). Try again.", { code: error?.code || "error" });
    renderConfig();
  }
}

// ---------- test panel: tries every animation with data that never leaves this view ----------
function demoFolders() { return [...document.querySelectorAll("#station .room[data-folder]")].map(r => r.dataset.folder).filter(f => !f.startsWith("#")); }
const pick = list => list[Math.floor(Math.random() * list.length)];
function redrawStation() { lastStationRender = 0; if (view !== "station") setView("station"); else render(); }
function demoSession(state, ageMin, extra) {
  const f = pick(demoFolders()); if (!f) return;
  demo.sessions.push({ sessionId: `demo-${++demo.n}`, folder: f, title: `${tr("Test robot")} ${demo.n}`, state, model: pick(["claude-opus-5-5", "claude-fable-5-2", "claude-sonnet-5-5", "claude-haiku-5-5"]), lastEventAt: Date.now() - ageMin * 60000, startedAt: Date.now(), machine: "TEST", modVersion: latestModVersion() || "0", drones: !extra && state === "working" && Math.random() < .5 ? ["general-purpose"] : [], ...extra });
  redrawStation();
}
// Moves the newest test robot in a given state to another one, as its session would.
function demoChange(from, patch, missing) {
  const s = [...demo.sessions].reverse().find(x => x.state === from);
  if (!s) return toast(tr(missing));
  Object.assign(s, patch, { lastEventAt: Date.now() });
  redrawStation();
}
// A working robot that has launched one of its room's subagents, so its niche
// empties and the drone flies next to it with the subagent's name.
function demoDrone() {
  const withAgents = demoFolders().filter(f => agentsOf(f).length);
  const f = pick(withAgents.length ? withAgents : demoFolders()); if (!f) return;
  const agent = agentsOf(f)[0]?.name || "general-purpose";
  demo.sessions.push({ sessionId: `demo-${++demo.n}`, folder: f, title: `${tr("Test robot")} ${demo.n}`, state: "working", model: "claude-opus-5-5", lastEventAt: Date.now(), startedAt: Date.now(), machine: "TEST", modVersion: latestModVersion() || "0", drones: [agent] });
  redrawStation();
}
function sendDemoVisit(kind, label) {
  if (!world?.rooms[kind]) return toast(tr("This station has no {room}: add it to a row of the layout.", { room: tr(label) }));
  const a = [...actors.values()].find(x => x.room === x.home && x.state !== "toShaft");
  if (!a) return toast(tr("First add a strolling robot."));
  a.goal = kind; a.state = "toShaft";
}
function demoOrder(extra) {
  const folders = demoFolders(); if (folders.length < 2) return;
  const to = pick(folders), from = pick(folders.filter(f => f !== to));
  const o = { id: `demo-${++demo.n}`, folder: to, text: tr("Test order"), createdAt: Date.now(), ...extra(from) };
  demo.orders.push(o);
  setTimeout(() => { demo.orders = demo.orders.filter(x => x !== o); redrawStation(); }, 30000);
  redrawStation();
}
const TESTS = [
  ["ROBOTS", [
    ["Strolling", () => demoSession("idle", 20)],
    ["Working", () => demoSession("working", 0)],
    ["Waiting for your OK", () => demoSession("waiting", 0)],
    ["No signal", () => demoSession("working", 11)],
    ["With a subagent (drone)", () => demoDrone()],
    ["One to the canteen", () => sendDemoVisit("#canteen", "canteen")],
    ["One to recharge", () => sendDemoVisit("#hangar", "hangar")],
    ["Dozing", () => demoSession("idle", 8)],
  ]],
  ["WORK", [
    ["Thinking", () => demoSession("working", 0, { tool: null })],
    ["Reading", () => demoSession("working", 0, { tool: "Read", detail: "feature-paywall.md" })],
    ["Editing", () => demoSession("working", 0, { tool: "Edit", detail: "register.ts" })],
    ["Terminal", () => demoSession("working", 0, { tool: "Bash", detail: "npm test" })],
    ["Browsing", () => demoSession("working", 0, { tool: "WebSearch", detail: "pixel art robots" })],
    ["Delegating", () => demoSession("working", 0, { tool: "Agent", detail: "Review the diff", drones: ["general-purpose"] })],
    ["Asks permission", () => demoSession("waiting", 0, { tool: "Bash", waitKind: "permission" })],
    ["Asks you", () => demoSession("waiting", 0, { tool: "AskUserQuestion", waitKind: "question" })],
    ["Starts working", () => demoChange("idle", { state: "working", tool: "Edit", detail: "register.ts" }, "First add a strolling robot.")],
    ["Ends a turn", () => demoChange("working", { state: "idle", tool: null, detail: null }, "First add a working robot.")],
    ["A session closes", () => demoChange("idle", { state: "ended", endedAt: Date.now() }, "First add a strolling robot.")],
    ["A session is deleted", () => demoChange("idle", { state: "ended", endedAt: Date.now(), endReason: "deleted" }, "First add a strolling robot.")],
  ]],
  ["ORDERS", [
    ["Queued capsule", () => demoOrder(() => ({ status: "claimed" }))],
    ["Delivered capsule", () => demoOrder(() => ({ status: "delivered", deliveredAt: Date.now() }))],
    ["Proposal in the tube", () => demoOrder(from => ({ status: "proposed", proposedBy: { folder: from, title: "Test" } }))],
    ["Approved, on its way", () => demoOrder(from => ({ status: "pending", approvedAt: Date.now(), proposedBy: { folder: from, title: "Test" } }))],
    ["Celebration", () => { const box = document.getElementById("station"), r = box.querySelector(`.room[data-folder="${CSS.escape(pick(demoFolders()) || "")}"]`); if (r) spark(box, r, tr("Done!")); }],
  ]],
  ["TIME", [
    ["Dawn", () => { demo.phase = "dawn"; redrawStation(); }],
    ["Day", () => { demo.phase = "day"; redrawStation(); }],
    ["Dusk", () => { demo.phase = "dusk"; redrawStation(); }],
    ["Night", () => { demo.phase = "night"; redrawStation(); }],
    ["Small hours (they sleep)", () => { demo.phase = "night"; demo.sleepy = true; redrawStation(); }],
    ["Real time", () => { demo.phase = null; demo.sleepy = false; redrawStation(); }],
  ]],
  ["SOUND", [
    ["Notice", () => { if (!soundOn) return toast(tr("Turn SOUND on to hear it.")); sfx("ding"); }],
    ["Starts working", () => { if (!soundOn) return toast(tr("Turn SOUND on to hear it.")); sfx("work"); }],
    ["New robot", () => { if (!soundOn) return toast(tr("Turn SOUND on to hear it.")); sfx("arrive"); }],
    ["New order", () => { if (!soundOn) return toast(tr("Turn SOUND on to hear it.")); sfx("order"); }],
    ["New handoff", () => { if (!soundOn) return toast(tr("Turn SOUND on to hear it.")); sfx("handoff"); }],
    ["Several new handoffs", () => { if (!soundOn) return toast(tr("Turn SOUND on to hear it.")); sfx("handoffs"); }],
    ["Capsule", () => { if (!soundOn) return toast(tr("Turn SOUND on to hear it.")); sfx("capsule"); }],
    ["Celebration", () => { if (!soundOn) return toast(tr("Turn SOUND on to hear it.")); sfx("celebrate"); }],
  ]],
];
function renderTestPanel() {
  const p = document.getElementById("test-panel");
  p.replaceChildren(el("div", { class: "row-btns" }, el("span", { text: tr("TESTS") }),
    el("span", { class: "sub", style: { fontFamily: "inherit", fontSize: "11px", color: "var(--muted)" }, text: tr("What you add here exists only on this screen: it is not saved and never reaches the agents.") }),
    el("button", { class: "btn btn-ghost", type: "button", onclick: () => { demo.sessions = []; demo.orders = []; demo.phase = null; demo.sleepy = false; redrawStation(); } }, tr("CLEAR TESTS"))),
    ...TESTS.map(([group, items]) => el("div", { class: "row-btns" }, el("span", { text: tr(group) }), items.map(([label, run]) => el("button", { class: "quick", type: "button", onclick: run }, tr(label))))));
}

// ---------- wiring ----------
function setView(v) {
  view = v;
  document.getElementById("tab-station").setAttribute("aria-selected", String(v === "station"));
  document.getElementById("tab-list").setAttribute("aria-selected", String(v === "list"));
  document.getElementById("view-station").hidden = v !== "station";
  document.getElementById("view-list").hidden = v !== "list";
  try { localStorage.setItem("office-view", v); } catch {}
  render();
}
function setMotion(isOn, isSaved) {
  document.body.classList.toggle("no-motion", !isOn);
  const b = document.getElementById("motion-btn");
  b.setAttribute("aria-pressed", String(isOn));
  b.textContent = isOn ? tr("ANIMATION: ON") : tr("ANIMATION: OFF");
  if (isSaved) try { localStorage.setItem("office-motion", isOn ? "on" : "off"); } catch {}
}
// The station's emblem: a ring with its reactor, next to the title.
const EMBLEM = ["....KKKKK....", "..KKCCCCCKK..", ".KCCKKKKKCCK.", ".KCKAAAAAKCK.", "KCKAAWWWAAKCK", "KCKAWWYWWAKCK", "KCKAWYYYWAKCK", "KCKAWWYWWAKCK", "KCKAAWWWAAKCK", ".KCKAAAAAKCK.", ".KCCKKKKKCCK.", "..KKCCCCCKK..", "....KKKKK...."];
// ---------- Spanish ----------
// The Spanish of each text the page shows, keyed by its English as written in
// the code. A station whose config sets language "es" shows these.
const ES = {
  "HANDOFFS": "ENCARGOS",
  "STATION": "ESTACIÓN",
  "Station": "Estación",
  "LIST": "LISTA",
  "+ GIVE ORDER": "+ DAR ORDEN",
  "TESTS": "PRUEBAS",
  "CONFIGURE": "CONFIGURAR",
  "BRIDGE: ON": "PUENTE: SÍ",
  "BRIDGE: OFF": "PUENTE: NO",
  "ANIMATION: ON": "ANIMACIÓN: SÍ",
  "ANIMATION: OFF": "ANIMACIÓN: NO",
  "SOUND: ON": "SONIDO: SÍ",
  "SOUND: OFF": "SONIDO: NO",
  "Marks the robots at work in the station": "Señala en la estación los robots que están trabajando",
  "1 session waits for your OK": "1 sesión espera tu OK",
  "{n} sessions wait for your OK": "{n} sesiones esperan tu OK",
  "{n} working": "{n} trabajando",
  "1 PROPOSED ORDER": "1 ORDEN PROPUESTA",
  "{n} PROPOSED ORDERS": "{n} ÓRDENES PROPUESTAS",
  "Coordination": "Coordinación",
  "Session list": "Lista de sesiones",
  "Updates on its own. Last signal: {time}.": "Se actualiza sola. Última señal: {time}.",
  "The station is not available in this view. Open it with the account that published it.": "La oficina no está disponible en esta vista. Ábrela con la cuenta que la publicó.",
  "The station could not be read{code}. Reload the page to try again.": "No se pudo leer la oficina{code}. Recarga la página para reintentar.",
  "now": "ahora",
  "{n} min ago": "hace {n} min",
  "{n} h ago": "hace {n} h",
  "{n} d ago": "hace {n} d",
  "session": "sesión",
  "sessions": "sesiones",
  "open session": "sesión abierta",
  "open sessions": "sesiones abiertas",
  "capsule": "cápsula",
  "capsules": "cápsulas",
  "agent": "agente",
  "agents": "agentes",
  "handoff": "encargo",
  "handoffs": "encargos",
  "open handoff": "encargo abierto",
  "open handoffs": "encargos abiertos",
  "drone out": "dron fuera",
  "drones out": "drones fuera",
  "Working": "Trabajando",
  "Waiting for your OK": "Esperando tu OK",
  "Standing by": "En espera",
  "standing by": "en espera",
  "No signal": "Sin señal",
  "Closed": "Cerrada",
  "Proposed": "Propuesta",
  "Rejected": "Rechazada",
  "Pending": "Pendiente",
  "In progress": "En curso",
  "Delivered": "Entregada",
  "Needs your click": "Falta tu clic",
  "Not delivered": "No entregada",
  "Thinking…": "Pensando…",
  "Reading": "Leyendo",
  "Editing": "Editando",
  "Browsing": "Navegando",
  "Delegating": "Delegando",
  "Asks you": "Te pregunta",
  "Asks permission": "Pide permiso",
  "Your turn": "Te toca",
  "morning shift": "turno de mañana",
  "day shift": "turno de día",
  "dusk": "atardecer",
  "night shift": "turno de noche",
  "DECK": "CUBIERTA",
  "OTHERS": "OTROS",
  "ROOMS": "SALAS",
  "No sessions": "Sin sesiones",
  "No folder": "Sin carpeta",
  "Session": "Sesión",
  "SUBAGENTS": "SUBAGENTES",
  "SUBAGENTS · {n} OUT, BY DRONE": "SUBAGENTES · {n} FUERA, EN DRON",
  "out with \"{title}\"": "fuera con «{title}»",
  "Out with \"{title}\"": "Fuera con «{title}»",
  "docked in the cabinet": "en el armario",
  "In its niche": "En su nicho",
  "NEW": "NUEVO",
  "Subagent {name}, launched by this session": "Subagente {name}, lanzado por esta sesión",
  "See all subagents": "Ver todos los subagentes",
  "Subagents of {room}: {n}": "Subagentes de {room}: {n}",
  "Subagents": "Subagentes",
  "Asked by {who}": "Lo pide {who}",
  "Labels": "Etiquetas",
  "Waiting for your approval": "Esperando tu aprobación",
  "On its way": "En camino",
  "Done!": "¡Hecho!",
  "CANTEEN": "CANTINA",
  "Rest and coffee": "Descanso y café",
  "Battery recharge": "Recarga de baterías",
  "COORDINATION": "COORDINACIÓN",
  "KEEP AWAKE": "MANTENER DESPIERTO",
  "KEEP AWAKE does not work on {machine}: its coordination session is in the {mode} permission mode, and it needs permissions bypassed": "MANTENER DESPIERTO no funciona en {machine}: su sesión de coordinación está en el modo de permisos {mode}, y necesita omitir permisos",
  "GENERAL": "GENERAL",
  "General": "General",
  "Repos": "Repos",
  "Decks": "Cubiertas",
  "SHARED ROOMS": "SALAS COMUNES",
  "Where the canteen and the hangar go, or whether they are on the station at all. SETTINGS changes how they look.": "En qué cubierta van la cantina y la esclusa, o si están en la estación. AJUSTES cambia cómo se ven.",
  "Where {room} goes": "Dónde va {room}",
  "shared room": "sala común",
  "LINE UNDER THE NAME": "LÍNEA BAJO EL NOMBRE",
  "(the theme's)": "(la del tema)",
  "BACK TO THE THEME'S": "VOLVER A LO DEL TEMA",
  "SEE ALL · {n}": "VER TODAS · {n}",
  "Show the recent orders": "Mostrar las órdenes recientes",
  "Fold the recent orders": "Plegar las órdenes recientes",
  "SEE THEM ALL · {n}": "VER TODOS · {n}",
  "↻ UPDATE": "↻ ACTUALIZAR",
  "IN PROGRESS": "EN CURSO",
  "Every state": "Todos los estados",
  "To Do only": "Solo To Do",
  "Doing only": "Solo Doing",
  "On Hold only": "Solo On Hold",
  "On Hold: it cannot be started now": "On Hold: no se puede empezar ahora",
  "To Do: nobody on it yet": "To Do: nadie lo lleva todavía",
  "When its work is done, finish it as this project's instructions say: they may keep Doing alongside a label of their own for work that waits to reach production. If they say nothing, remove Doing and close it with the commit or the pull or merge request that solves it.": "Cuando su trabajo esté terminado, termínalo como digan las instrucciones de este proyecto, que pueden mantener Doing junto a una etiqueta propia para el trabajo que espera a llegar a producción. Si no dicen nada, quita Doing y ciérralo con el commit o la pull o merge request que lo resuelve.",
  "Take the handoff #{n} \"{title}\" of this repo{link}. Before anything else, mark it Doing: {mark}. Then read it with {view} and do what it asks. {finish} If you leave it unfinished, put it back to To Do and remove Doing. If anything is unclear, ask me before you start.": "Coge el encargo #{n} «{title}» de este repo{link}. Antes de nada, márcalo Doing: {mark}. Después léelo con {view} y haz lo que pide. {finish} Si lo dejas a medias, vuelve a ponerlo en To Do y quita Doing. Si algo no está claro, pregúntame antes de empezar.",
  "add the label \"Doing\" to the issue and remove \"To Do\"": "añade a la issue la etiqueta «Doing» y quita «To Do»",
  "OPEN": "ABIERTO",
  "In progress": "En curso",
  "Open, nobody on it yet": "Abierto, nadie trabaja en él todavía",
  "{n} in progress": "{n} en curso",
  "{n} urgent": "{n} urgentes",
  "order delivered to \"{title}\"": "orden entregada a «{title}»",
  "order {state}": "orden {state}",
  "label \"{label}\"": "etiqueta «{label}»",
  "assigned to {who}": "asignado a {who}",
  "Open and in progress": "Abiertos y en curso",
  "Open only": "Solo abiertos",
  "In progress only": "Solo en curso",
  "UPDATING…": "ACTUALIZANDO…",
  "Read {when}": "Leídos {when}",
  "No dispatcher is running: the handoffs will be read when the coordination session wakes up.": "No hay ningún despachador activo: los encargos se leerán cuando se despierte la sesión de coordinación.",
  "The handoffs could not be asked for ({code}). Try again.": "No se pudieron pedir los encargos ({code}). Vuelve a intentarlo.",
  "{n} MORE IN {room}": "{n} MÁS EN {room}",
  "{n}+ handoffs (the newest)": "{n}+ encargos (los más nuevos)",
  "See all the handoffs of {room}": "Ver todos los encargos de {room}",
  "Search in the orders": "Buscar en las órdenes",
  "Search in the handoffs": "Buscar en los encargos",
  "Search": "Buscar",
  "All states": "Todos los estados",
  "All rooms": "Todas las salas",
  "All orders": "Todas las órdenes",
  "All open handoffs": "Todos los encargos abiertos",
  "ALL ORDERS": "TODAS LAS ÓRDENES",
  "ALL OPEN HANDOFFS": "TODOS LOS ENCARGOS ABIERTOS",
  "Nothing matches.": "No hay resultados.",
  "There are no orders.": "No hay órdenes.",
  "There are no open handoffs.": "No hay encargos abiertos.",
  "{from}–{to} of {n} · page {page} of {pages}": "{from}–{to} de {n} · página {page} de {pages}",
  "‹ PREVIOUS": "‹ ANTERIOR",
  "NEXT ›": "SIGUIENTE ›",
  "‹ LIST": "‹ LISTA",
  "KEEP AWAKE: the app stops a session's process after a while without activity, and with the coordination session's goes the dispatcher, so approved orders wait until someone writes to it. Switched on, the session that dispatches keeps a command running in the background, which costs no tokens, so the app leaves it running and orders are delivered at any hour. While it runs, the app may count the session as busy, and then its setting to keep the computer awake while Claude works keeps the computer from going to sleep on its own. It needs the coordination session with permissions bypassed: in any other mode, Claude Code refuses the command.": "MANTENER DESPIERTO: la app detiene el proceso de una sesión tras un rato sin actividad, y con el de la sesión de coordinación se para el despachador, así que las órdenes aprobadas esperan hasta que alguien le escribe. Si lo activas, la sesión que despacha mantiene un comando en segundo plano, que no gasta tokens, para que la app no la detenga y las órdenes se entreguen a cualquier hora. Mientras corre, puede que la app cuente la sesión como ocupada, y entonces su ajuste de no suspender el ordenador mientras Claude trabaja impide que el ordenador se suspenda solo. Necesita la sesión de coordinación en omitir permisos: en cualquier otro modo, Claude Code rechaza el comando.",
  "NO DISPATCHER: 1 ORDER WAITS": "SIN DESPACHADOR: 1 ORDEN ESPERA",
  "NO DISPATCHER: {n} ORDERS WAIT": "SIN DESPACHADOR: {n} ÓRDENES ESPERAN",
  "Nobody is delivering the approved orders. Write any message to the coordination session ({repo}) to wake it up.": "Nadie está entregando las órdenes aprobadas. Escribe cualquier cosa a la sesión de coordinación ({repo}) para despertarla.",
  "None on {machine}: write any message to the coordination session there to wake it up": "Ninguno en {machine}: escribe cualquier cosa a la sesión de coordinación de ese ordenador para despertarla",
  "None running: write any message to the coordination session to wake it up": "Ninguno activo: escribe cualquier cosa a la sesión de coordinación para despertarla",
  "Dispatcher": "Despachador",
  "Bridge · dispatcher running on {machine}": "Puente de mando · despachador activo en {machine}",
  "Bridge · no dispatcher, orders wait": "Puente de mando · sin despachador, las órdenes esperan",
  "{sessions} on the old mod ({version} is the current one)": "{sessions} con el mod antiguo ({version} es el actual)",
  "QUEUE": "COLA",
  "STATION MAP": "MAPA DE LA ESTACIÓN",
  "RECENT ORDERS": "ÓRDENES RECIENTES",
  "PENDING ORDERS": "ÓRDENES PENDIENTES",
  "OPEN HANDOFFS": "ENCARGOS ABIERTOS",
  "a free one": "una libre",
  "free only": "solo libre",
  "new session": "sesión nueva",
  "See the whole order": "Ver la orden completa",
  "See the handoff": "Ver el encargo",
  "You have not given any order yet. Use + GIVE ORDER.": "Todavía no has dado ninguna orden. Usa + DAR ORDEN.",
  "AGENTS' PROPOSALS · {n} · delivered only if you approve them": "PROPUESTAS DE LOS AGENTES · {n} · solo se entregan si las apruebas",
  "asked by \"{title}\" ({room})": "la pide «{title}» ({room})",
  "a session": "una sesión",
  "answers \"{title}\"": "responde a «{title}»",
  "Goes to \"{title}\", the session that asked for it": "Se entrega a «{title}», la sesión que lo pidió",
  "the session": "la sesión",
  "; if it is gone, to a free one or a new one": "; si ya no está, a una libre o a una nueva",
  "Goes to {target}": "Se entrega a {target}",
  "a free session or, if there is none, a new one": "una sesión libre o, si no hay, una nueva",
  "a free session": "una sesión libre",
  "a new session": "una sesión nueva",
  "APPROVE": "APROBAR",
  "REJECT": "RECHAZAR",
  "SEE ALL": "VER COMPLETA",
  "EDIT": "EDITAR",
  "SEE AND EDIT": "VER Y EDITAR",
  "As it was proposed": "Como la propuso",
  "It answers \"{title}\", which no longer exists: {where}": "Responde a «{title}», que ya no existe: {where}",
  "answers \"{title}\", which no longer exists": "responde a «{title}», que ya no existe",
  "Change where the order goes": "Cambiar a dónde va la orden",
  "CHANGE ▾": "CAMBIAR ▾",
  "Write a branch only for the work to be done on it; empty is the usual.": "Escribe una rama solo si el trabajo tiene que hacerse sobre ella; vacía es lo normal.",
  "DISCARD": "DESCARTAR",
  "RESEND": "REENVIAR",
  "RESEND ANYWAY": "REENVIAR DE TODOS MODOS",
  "RESEND ORDER": "REENVIAR ORDEN",
  "Resend order": "Reenviar orden",
  "Resent": "Reenviada",
  "Once, on {when}": "Una vez, el {when}",
  "{n} times, the last on {when}": "{n} veces, la última el {when}",
  "The same": "El mismo",
  "It was delivered to \"{title}\" on {when}. It may already be done: if you resend it, it will be done twice.": "Se entregó a «{title}» el {when}. Puede que ya esté hecha: si la reenvías, se hará dos veces.",
  "This order can no longer be resent.": "Esta orden ya no se puede reenviar.",
  "Order back in the queue. The dispatcher picks it up in less than a minute.": "Orden de vuelta en la cola. El despachador la recoge en menos de un minuto.",
  "The order could not be resent ({code}). Try again.": "No se pudo reenviar la orden ({code}). Inténtalo de nuevo.",
  "CLOSE": "CERRAR",
  "STATES": "ESTADOS",
  "MODEL": "MODELO",
  "SUBAGENTS AND ORDERS": "SUBAGENTES Y ÓRDENES",
  "Waiting": "Esperando",
  "for your OK": "tu OK",
  "idle": "sin tarea",
  "0 to 6 h": "de 0 a 6 h",
  "10 min silent": "10 min callado",
  "auto colour": "color auto",
  "a subagent at work": "subagente activo",
  "order on its way": "orden en camino",
  "Sleeping": "Durmiendo",
  "Other": "Otro",
  "Give order": "Dar orden",
  "Choose another": "Elegir otro",
  "lab, classroom…": "laboratorio, aula…",
  "Drone cabinet": "Armario de drones",
  "lit: docked; empty: out": "encendido: en su sitio; vacío: fuera",
  "Drone": "Dron",
  "Capsule": "Cápsula",
  "HIDE CLOSED": "OCULTAR CERRADAS",
  "SHOW CLOSED": "MOSTRAR CERRADAS",
  "VIEW": "VISTA",
  "View": "Vista",
  "How this browser draws the station. Each change shows at once and is kept in this browser only, so every screen can have its own; SAVE is not needed.": "Cómo dibuja la estación este navegador. Cada cambio se ve al momento y se guarda solo en este navegador, así que cada pantalla puede tener el suyo; no hace falta GUARDAR.",
  "STATION SIZE": "TAMAÑO DE LA ESTACIÓN",
  "Rooms, robots and their texts. Automatic takes the largest size that fits the window; a fixed size keeps it, and the page scrolls if it does not fit. 100% is the robots' full size.": "Salas, robots y sus textos. Automático usa el tamaño más grande que cabe en la ventana; un tamaño fijo se mantiene, y si no cabe la página hace scroll. 100% es el tamaño completo de los robots.",
  "BRIDGE SIZE": "TAMAÑO DEL PUENTE",
  "The bridge beside the station, its texts included. Automatic shrinks it a little when the station has to shrink a lot.": "El puente junto a la estación, con sus textos. Automático lo reduce un poco cuando la estación tiene que encogerse mucho.",
  "LIGHT": "LUZ",
  "The bridge's map of the rooms, coloured by what their robots do.": "El mapa de las salas en el puente, coloreado según lo que hacen sus robots.",
  "The bridge's last orders. Hidden, every order is still in LIST and in the header's buttons.": "Las últimas órdenes en el puente. Ocultas, todas siguen en LISTA y en los botones de la cabecera.",
  "DISPATCHER": "DESPACHADOR",
  "Support robot": "Robot de soporte",
  "waiting for orders": "esperando órdenes",
  "delivering": "entregando",
  "stopped": "parado",
  "empty": "vacía",
  "Capsules in the queue": "Cápsulas en la cola",
  "Version of the station": "Versión de la estación",
  "This page is version {page} and the sessions' plugin {plugin}: republish the page from the coordination session.": "Esta página es la versión {page} y el plugin de las sesiones la {plugin}: republica la página desde la sesión de coordinación.",
  "DIALOG SIZE": "TAMAÑO DE LAS VENTANAS",
  "The windows that open over the station: an order, a robot's card, the lists and this configuration, with their texts.": "Las ventanas que se abren sobre la estación: una orden, la ficha de un robot, los listados y esta configuración, con sus textos.",
  "The station's light follows your clock (morning, day, dusk and night), or stays as by day.": "La luz de la estación sigue tu reloj (mañana, día, atardecer y noche) o se queda como de día.",
  "By the clock": "Según la hora",
  "Always day": "Siempre de día",
  "LEGEND": "LEYENDA",
  "The key to the robots' states and colours, at the foot of the bridge.": "La explicación de los estados y colores de los robots, al pie del puente.",
  "Automatic": "Automático",
  "BACK TO AUTOMATIC": "VOLVER A LO AUTOMÁTICO",
  "DISCONNECT": "DESCONECTAR",
  "DISCONNECT INACTIVE": "DESCONECTAR INACTIVOS",
  "Removes from the station the sessions with no activity for more than 24 hours. One that is still open comes back as soon as it does something.": "Quita de la estación las sesiones sin actividad desde hace más de 24 horas. Si alguna sigue abierta, vuelve en cuanto haga algo.",
  "Removes this robot from the station. If its session is still open, it comes back as soon as the session does something.": "Quita este robot de la estación. Si su sesión sigue abierta, vuelve en cuanto la sesión haga algo.",
  "{n} of the sessions could not be disconnected ({code}). Try again.": "No se pudieron desconectar {n} de las sesiones ({code}). Inténtalo de nuevo.",
  "Robot disconnected. It comes back if its session does something.": "Robot desconectado. Vuelve si su sesión hace algo.",
  "{n} robots disconnected. Any that is still open comes back when it does something.": "{n} robots desconectados. Los que sigan abiertos vuelven cuando hagan algo.",
  "click a row to see its card": "pulsa una fila para ver su ficha",
  "No sessions to show.": "No hay sesiones que mostrar.",
  "STATE": "ESTADO",
  "SESSION": "SESIÓN",
  "MODEL": "MODELO",
  "ACTIVITY": "ACTIVIDAD",
  "Session card": "Ficha de sesión",
  "SESSION CARD": "FICHA DE SESIÓN",
  "Untitled session": "Sesión sin título",
  "State": "Estado",
  "Tool": "Herramienta",
  "Model": "Modelo",
  "Last activity": "Última actividad",
  "Active drones": "Drones activos",
  "None": "Ninguno",
  "older than 0.5.0": "anterior a 0.5.0",
  "old: /reload-plugins or restart the app": "antiguo: /reload-plugins o reinicia la app",
  "GIVE ORDER": "DAR ORDEN",
  "OPEN SESSION": "ABRIR SESIÓN",
  "OPEN SESSION (CARD)": "ABRIR SESIÓN (TARJETA)",
  "OPEN NEW SESSION": "ABRIR SESIÓN NUEVA",
  "OPEN COORDINATION": "ABRIR COORDINACIÓN",
  "OPEN THE ONE ASKING": "ABRIR LA QUE LA PIDE",
  "ASSIGN HANDOFF": "ASIGNAR ENCARGO",
  "Main session": "Sesión principal",
  "MODULE": "MÓDULO",
  "ROLE": "ROL",
  "DESTINATION": "DESTINO",
  "A free one or, if there is none, a new one": "Una libre o, si no hay, una nueva",
  "Only an open free one": "Solo una abierta libre",
  "A new session": "Una sesión nueva",
  "A particular session": "Una sesión concreta",
  "Particular session": "Sesión concreta",
  "Choose a session…": "Elige una sesión…",
  "No open sessions in this module": "No hay sesiones abiertas en este módulo",
  "The session's own": "El de la sesión",
  "Other models": "Otros modelos",
  "Write the order…": "Escribe la orden…",
  "ORDER": "ORDEN",
  "Order": "Orden",
  "Shortcuts": "Atajos",
  "Check your handoffs": "Revisa tus encargos",
  "Check your pending handoffs (the open issues of your repo) and take the most urgent one.": "Revisa tus encargos pendientes (las issues abiertas de tu repo) y atiende el más prioritario.",
  "ISSUES": "ISSUES",
  "ANSWERS TO ITS ORDERS": "RESPUESTAS A SUS ÓRDENES",
  "Wait for my approval": "Esperan mi aprobación",
  "Delivered on their own": "Se entregan solas",
  "An answer to an order a session of this room sent, and you approved, reaches that session without your approval. Every other order still waits for you.": "Una respuesta a una orden que envió una sesión de esta sala, y que tú aprobaste, llega a esa sesión sin tu aprobación. Las demás órdenes siguen esperándote.",
  "on its own: it answers an order you approved": "sola: responde a una orden que aprobaste",
  "on its own": "sola",
  "YES": "SÍ",
  "NO": "NO",
  "Show this repo's open issues on the station": "Mostrar en la estación las issues abiertas de este repo",
  "Show the open issues of this group's repos on the station": "Mostrar en la estación las issues abiertas de los repos de este grupo",
  "End of shift": "Cierra turno",
  "End of shift: leave in the issue you are on what you did, what is left and the next step, and tell me when it is done.": "Cierra turno: deja en la issue que llevas qué has hecho, qué falta y el siguiente paso, y avísame cuando esté.",
  "SEND CAPSULE": "ENVIAR CÁPSULA",
  "The station is not connected in this view.": "La oficina no está conectada en esta vista.",
  "The station has no room to give orders to: add repos in CONFIGURE.": "La estación no tiene ninguna sala a la que dar órdenes: añade repos en CONFIGURAR.",
  "Write what the agent has to do.": "Escribe qué tiene que hacer el agente.",
  "The order has {n} characters and {max} fit. Shorten it or split it into several.": "La orden tiene {n} caracteres y caben {max}. Acórtala o divídela en varias.",
  "Choose the session that must receive the order.": "Elige la sesión que debe recibir la orden.",
  "Choose a model or keep the session's own.": "Elige un modelo o deja el de la sesión.",
  "Capsule queued. The dispatcher picks it up in less than a minute.": "Cápsula en cola. El despachador la recoge en menos de un minuto.",
  "The order could not be saved ({code}). Try again.": "No se pudo guardar la orden ({code}). Inténtalo de nuevo.",
  "To": "Para",
  "TO": "PARA",
  "Destination": "Destino",
  "Delivered to": "Entregada a",
  "Proposed by": "La propone",
  "Reason": "Motivo",
  "Handoff": "Encargo",
  "Created": "Creada",
  "Edited": "Editada",
  "Approved": "Aprobada",
  "Picked up": "Recogida",
  "from the chat of the coordination session": "desde el chat de la sesión de coordinación",
  "Finished": "Terminada",
  "the session ended the turn the order started": "la sesión terminó el turno que empezó con la orden",
  "From the chat of the coordination session": "Desde el chat de la sesión de coordinación",
  "from the orders pane of the coordination session": "desde el panel de órdenes de la sesión de coordinación",
  "From the orders pane of the coordination session": "Desde el panel de órdenes de la sesión de coordinación",
  "Note": "Nota",
  "The session that asked for it (\"{title}\")": "La sesión que lo pidió («{title}»)",
  "; if it is gone, a free one or a new one": "; si ya no está, una libre o una nueva",
  "Order text": "Texto de la orden",
  "EDIT ORDER": "EDITAR ORDEN",
  "SAVE AND APPROVE": "GUARDAR Y APROBAR",
  "SAVE": "GUARDAR",
  "CANCEL": "CANCELAR",
  "This order is no longer proposed, so it cannot be edited.": "Esta orden ya no está propuesta, así que no se puede editar.",
  "The order cannot be empty.": "La orden no puede quedar vacía.",
  "The order has {n} characters and {max} fit. Shorten it: nothing was saved.": "La orden tiene {n} caracteres y caben {max}. Acórtala: no se ha guardado nada.",
  "Order edited and approved.": "Orden editada y aprobada.",
  "Order edited. It still waits for your approval.": "Orden editada. Sigue pendiente de tu aprobación.",
  "Discarded from the station.": "Descartada desde la oficina.",
  "The order could not be discarded ({code}). Try again.": "No se pudo descartar la orden ({code}). Inténtalo de nuevo.",
  "The order could not be approved ({code}). Try again.": "No se pudo aprobar la orden ({code}). Inténtalo de nuevo.",
  "The order could not be rejected ({code}). Try again.": "No se pudo rechazar la orden ({code}). Inténtalo de nuevo.",
  "HANDOFF": "ENCARGO",
  "Asked by": "Lo pide",
  "Opened": "Abierta",
  "ASSIGN TO AN AGENT": "ASIGNAR A UN AGENTE",
  "OPEN ON GITHUB": "ABRIR EN GITHUB",
  "OPEN ON GITLAB": "ABRIR EN GITLAB",
  "OPEN THE ISSUE": "ABRIR LA ISSUE",
  "Starts from": "Rama de partida",
  "STARTING BRANCH (OPTIONAL)": "RAMA DE PARTIDA (OPCIONAL)",
  "The repo's current branch ({branch} now), fixed when it is delivered": "La rama actual del repo (ahora {branch}), que se fija al entregarla",
  "The repo's current branch, fixed when it is delivered": "La rama actual del repo, que se fija al entregarla",
  "Empty: the repo's current branch ({branch})": "Vacío: la rama actual del repo ({branch})",
  "Empty: the repo's current branch": "Vacío: la rama actual del repo",
  "The git branch the agent starts working from. Leave it empty and it starts from the branch the room's repo is on when the order is delivered, which is what you usually want. Write another one (for example feature/translation-hub) only for the work to be done on that branch.": "La rama de git desde la que empieza a trabajar el agente. Si la dejas vacía, parte de la rama en la que esté el repo de la sala cuando se entregue la orden, que es lo normal. Escribe otra (por ejemplo feature/translation-hub) solo si el trabajo tiene que hacerse sobre esa rama.",
  "the branch the repo was on": "la rama en la que estaba el repo",
  "\"{branch}\" is not a branch name: write it as git shows it, or leave it empty. Nothing was saved.": "«{branch}» no es un nombre de rama: escríbela como la muestra git, o déjala vacía. No se ha guardado nada.",
  "untitled": "sin título",
  "Take the handoff #{n} \"{title}\" of this repo{link}. Before anything else, mark it in progress: {mark}. Then read it with {view}, do what it asks and close it with the commit or the pull or merge request that solves it. If you leave it unfinished, remove the label \"in progress\". If anything is unclear, ask me before you start.": "Atiende el encargo #{n} «{title}» de este repo{link}. Antes de nada, márcalo en curso: {mark}. Después léelo con {view}, haz lo que pide y ciérralo con el commit o la pull o merge request que lo resuelva. Si lo dejas sin terminar, quita la etiqueta «in progress». Si algo no está claro, pregúntame antes de empezar.",
  "add the label \"in progress\" to the issue": "añade a la issue la etiqueta «in progress»",
  "ROOM SETTINGS": "AJUSTES DE LA SALA",
  "SETTINGS": "AJUSTES",
  "FOLDER (optional)": "CARPETA (opcional)",
  "The room's identifier, which the agents use. Left empty, it is the repo's name; change it only if two repos share a name.": "El identificador de la sala, el que usan los agentes. Si se deja vacío, es el nombre del repo; cámbialo solo si dos repos se llaman igual.",
  "Room": "Sala",
  "repo without a remote": "repo sin remote",
  "PLACE": "LUGAR",
  "WHAT ITS AGENT DOES (the station's agents read it)": "QUÉ HACE SU AGENTE (lo leen los agentes de la estación)",
  "Describe what its agent does: the station's agents read it": "Describe qué hace su agente: lo leen los agentes de la estación",
  "Rooms without a description: {rooms}. The station's agents read what each room's agent does to know where a task belongs; write it under SETTINGS.": "Salas sin descripción: {rooms}. Los agentes de la estación leen qué hace el agente de cada sala para saber adónde va cada tarea; escríbelo en AJUSTES.",
  "Builds the app, drafts support answers…": "Programa la app, redacta respuestas de soporte…",
  "ROBOT SILHOUETTE": "SILUETA DEL ROBOT",
  "CHASSIS COLOUR": "COLOR DEL CHASIS",
  "ANTENNA": "ANTENA",
  "ROBOT ACCESSORY": "ACCESORIO DEL ROBOT",
  "ACCENT COLOUR": "COLOR DE ACENTO",
  "WALL": "PARED",
  "FLOOR": "SUELO",
  "WIDTH": "ANCHO",
  "FURNITURE": "MUEBLES",
  "It is saved with the configuration's SAVE button.": "Se guarda con el botón GUARDAR de la configuración.",
  "Classic": "Clásico",
  "Round head": "Cabeza redonda",
  "Tracks": "Orugas",
  "Hovering": "Flotante",
  "Random": "Al azar",
  "Single": "Simple",
  "Double": "Doble",
  "Ball": "Bola",
  "No antenna": "Ninguna",
  "By model": "Según el modelo",
  "Room colour": "Color de la sala",
  "Tie": "Corbata",
  "Headset": "Cascos",
  "Cap": "Gorra",
  "Badge": "Placa",
  "Mortarboard": "Birrete",
  "Beret": "Boina",
  "Tool belt": "Cinturón de herramientas",
  "Tiles": "Baldosa",
  "Blue carpet": "Moqueta azul",
  "Purple carpet": "Moqueta violeta",
  "Dark wood": "Madera oscura",
  "Planks": "Tablones",
  "Grating": "Rejilla",
  "Bookcase": "Estantería",
  "Filing cabinet": "Archivador",
  "Plant": "Planta",
  "Notice board": "Tablón",
  "Chart": "Gráfica",
  "Mailbox": "Buzón",
  "Whiteboard": "Pizarra",
  "Easel": "Caballete",
  "Sofa": "Sofá",
  "Vending machine": "Máquina",
  "Crate": "Caja",
  "Ladder": "Escalera",
  "Table": "Mesa",
  "Pad": "Plataforma",
  "Counter": "Barra",
  "Stool": "Taburete",
  "Menu board": "Pizarra de menú",
  "Narrow": "Estrecha",
  "Wide": "Ancha",
  "Very wide: a line of its own": "Muy ancha: una fila para ella sola",
  "Custom ({n})": "Personalizado ({n})",
  "Station configuration": "Configuración de la estación",
  "CONFIGURATION": "CONFIGURACIÓN",
  "TITLE": "TÍTULO",
  "Title": "Título",
  "THEME": "TEMA",
  "{theme} (not loaded)": "{theme} (sin cargar)",
  "LANGUAGE": "IDIOMA",
  "DECKS": "CUBIERTAS",
  "(no deck)": "(sin cubierta)",
  "The room's deck": "Cubierta de la sala",
  "Each deck is a named row of rooms. Choose each room's deck in its row, under REPOS. The decks are drawn in this order (▲ ▼), the rooms of a deck in the order of the repo list, and a room on no deck shows at the end, under OTHERS. A deck with no rooms yet is kept, and shows on the station once a room is on it.": "Cada cubierta es una fila de salas con su nombre. Elige la cubierta de cada sala en su fila, en REPOS. Las cubiertas se pintan en este orden (▲ ▼), las salas de una cubierta en el orden de la lista de repos, y una sala sin cubierta sale al final, en OTROS. Una cubierta todavía sin salas se guarda igual y aparece en la estación cuando tenga alguna.",
  "Deck name": "Nombre de la cubierta",
  "DECK NAME": "NOMBRE DE LA CUBIERTA",
  "room": "sala",
  "rooms": "salas",
  "Remove this deck: its rooms are left on no deck": "Quitar esta cubierta: sus salas quedan sin cubierta",
  "Remove this deck": "Quitar esta cubierta",
  "+ ADD DECK": "+ AÑADIR CUBIERTA",
  "(not on the station)": "(no está)",
  "Coordination department": "Departamento de coordinación",
  "(none)": "(ninguno)",
  "(choose a repo)": "(elige un repo)",
  "{repo} (recommended)": "{repo} (recomendado)",
  "The coordination is the repo whose Claude Code session delivers the orders you approve; it has no room on the station. A clone of agent-station, which holds this page, is the recommended one, and it is chosen for you once you add it. Keep a session open in it: after restarting Claude Code, or opening that session again, send it any message to wake it up, and the bridge shows the dispatcher running.": "La coordinación es el repo cuya sesión de Claude Code entrega las órdenes que apruebas; no tiene sala en la estación. Se recomienda un clon de agent-station, que contiene esta página, y se elige solo al añadirlo. Mantén una sesión abierta en él: tras reiniciar Claude Code, o al volver a abrir esa sesión, escríbele cualquier cosa para despertarla, y el puente mostrará el despachador activo.",
  "This repo's session delivers the orders; it has no room": "La sesión de este repo entrega las órdenes; no tiene sala",
  "Bridge · no dispatcher, orders wait: open a Claude Code session in {repo} and send it any message": "Puente de mando · sin despachador, las órdenes esperan: abre una sesión de Claude Code en {repo} y escríbele cualquier cosa",
  "Bridge · no coordination repo: choose one in CONFIGURE": "Puente de mando · sin repo de coordinación: elige uno en CONFIGURAR",
  "STATION REPOS": "REPOS DE LA ESTACIÓN",
  "One row per repo, with the remote of its origin (for example github.com/organization/repo). A remote ending in /* takes every repo of that group, each with its own room. The rooms are drawn in the order of this list: move them with ▲ and ▼. ROOM is the room's visible name, which SETTINGS also edits with what its agent does and its look. ISSUES says whether the station shows the repo's open issues.": "Una fila por repo, con el remote de su origin (por ejemplo github.com/organizacion/repo). Un remote acabado en /* toma todos los repos de ese grupo, cada uno con su propia sala. Las salas se pintan en el orden de esta lista: muévelas con ▲ y ▼. SALA es el nombre visible de la sala, que también se edita en AJUSTES junto con qué hace su agente y su aspecto. ISSUES dice si la estación muestra las issues abiertas del repo.",
  "VISIBLE NAME": "NOMBRE VISIBLE",
  "Repo remote": "Remote del repo",
  "server/group/repo": "servidor/grupo/repo",
  "(repo name)": "(nombre del repo)",
  "Room name": "Nombre de la sala",
  "ROOM": "SALA",
  "The room's name, what its agent does and its look": "El nombre de la sala, qué hace su agente y su aspecto",
  "Up: its room is drawn earlier": "Subir: su sala se pinta antes",
  "Up: the deck is drawn earlier": "Subir: la cubierta se pinta antes",
  "Down: the deck is drawn later": "Bajar: la cubierta se pinta después",
  "Move this deck up": "Subir esta cubierta",
  "Move this deck down": "Bajar esta cubierta",
  "Move this repo up": "Subir este repo",
  "Down: its room is drawn later": "Bajar: su sala se pinta después",
  "Move this repo down": "Bajar este repo",
  "Remove this repo": "Quitar este repo",
  "+ ADD REPO": "+ AÑADIR REPO",
  "+ ADD FOLDER ROOM": "+ AÑADIR SALA DE CARPETA",
  "FOLDERS": "CARPETAS",
  "Folders": "Carpetas",
  "The marks, to create them by hand": "Las marcas, para crearlas a mano",
  "A folder becomes its room by a mark, the file {file} inside it. The dispatcher of each computer writes it in the folder set for that computer once you save; with no folder set there, it looks next to the coordination repo for a folder already marked. To mark one by hand, create the file with the text below.": "Una carpeta pasa a ser su sala por una marca, el fichero {file} dentro de ella. El despachador de cada ordenador la escribe en la carpeta apuntada para ese ordenador al guardar; sin carpeta apuntada, busca junto al repo de coordinación una carpeta ya marcada. Para marcar una a mano, crea el fichero con el texto de abajo.",
  "A folder room is a room whose agents work in a folder that is no git repo. One row per room, with the name of its folder and, under it, the folder's full path on each computer (empty when it is next to the coordination repo). It has no issues, so no handoffs: ask it for work with orders. Move the rows with ▲ and ▼; SETTINGS edits its name, what its agent does and its look.": "Una sala de carpeta es una sala cuyos agentes trabajan en una carpeta que no es un repo de git. Una fila por sala, con el nombre de su carpeta y, debajo, la ruta completa de la carpeta en cada ordenador (vacía si está junto al repo de coordinación). No tiene issues, así que tampoco encargos: pídele trabajo con órdenes. Mueve las filas con ▲ y ▼; AJUSTES edita su nombre, qué hace su agente y su aspecto.",
  "The rooms and their folders change on saving; the dispatchers look for them again at once. Sessions already open in a folder join its room once they are opened again.": "Las salas y sus carpetas cambian al guardar; los despachadores las vuelven a buscar en ese momento. Las sesiones ya abiertas en una carpeta se unen a su sala cuando se vuelven a abrir.",
  "Its folder on each computer can be set once a dispatcher has run there.": "Su carpeta en cada ordenador se puede apuntar en cuanto un despachador haya funcionado en él.",
  "full path, or empty if it is next to the coordination repo": "ruta completa, o vacía si está junto al repo de coordinación",
  "Folder of {room} on {machine}": "Carpeta de {room} en {machine}",
  "On {machine}": "En {machine}",
  "found": "encontrada",
  "not found on this computer": "no existe en este ordenador",
  "a git repo with a remote: add it in REPOS by its remote": "es un repo con remote: añádelo en REPOS por su remote",
  "it has the mark of another room": "tiene la marca de otra sala",
  "found next to the coordination repo": "encontrada junto al repo de coordinación",
  "The folder of {room} on {machine} is not a full path of a folder: write it from the drive, such as D:\\Work\\{room}.": "La carpeta de {room} en {machine} no es la ruta completa de una carpeta: escríbela desde la unidad, por ejemplo D:\\Trabajo\\{room}.",
  "This station has no folder rooms yet.": "Esta estación todavía no tiene salas de carpeta.",
  "A room whose agents work in a folder that is no git repo": "Una sala cuyos agentes trabajan en una carpeta que no es un repo de git",
  "Folder of the room": "Carpeta de la sala",
  "folder name": "nombre de la carpeta",
  "FOLDER": "CARPETA",
  "folder room, with no repo": "sala de carpeta, sin repo",
  "The coordination has to be a repo, not a folder room.": "La coordinación tiene que ser un repo, no una sala de carpeta.",
  "FOLDER ROOMS": "SALAS DE CARPETA",
  "{remotes}: no server in the remote, so no clone matches it and its room shows as not cloned. Write the server in front, such as github.com/.": "{remotes}: el remote no lleva servidor, así que ningún clon coincide con él y su sala sale sin clonar. Escribe delante el servidor, por ejemplo github.com/.",
  "\"{remote}\" is missing its server: write it as github.com/{remote}, or with the server it lives on.": "A «{remote}» le falta el servidor: escríbelo como github.com/{remote}, o con el servidor en el que esté.",
  "Rooms with no repo in the list: {rooms}": "Salas sin repo en la lista: {rooms}",
  "Their repo is not in CONFIGURE, REPOS: the sessions cannot ask them for work. Add the repo there, or save the configuration to take them off the decks.": "Su repo no está en CONFIGURAR → REPOS: las sesiones no pueden pedirles trabajo. Añade el repo ahí, o guarda la configuración para quitarlas de las cubiertas.",
  "The rooms {rooms} are on the decks but their repo is not in this list, so the station draws them and the sessions cannot ask them for work. Add their repo here, or save: saving takes them off the decks.": "Las salas {rooms} están en las cubiertas pero su repo no está en esta lista: la estación las pinta y las sesiones no pueden pedirles trabajo. Añade su repo aquí o guarda: al guardar salen de las cubiertas.",
  "REPOS ON EACH COMPUTER": "REPOS EN CADA ORDENADOR",
  "The dispatcher of each computer finds the station's repos in the folders next to the coordination repo: when it starts, before failing an order for a room it does not find, and when you press FIND REPOS. After cloning a repo there, press it so the room takes orders without restarting the coordination session. You can also ask the coordination session to look for them.": "El despachador de cada ordenador busca los repos de la estación en las carpetas vecinas al repo de coordinación: al arrancar, antes de dar por fallida una orden para una sala que no encuentra y cuando pulsas BUSCAR REPOS. Después de clonar un repo ahí, púlsalo para que la sala reciba órdenes sin reiniciar la sesión de coordinación. También puedes pedírselo a la sesión de coordinación.",
  "has not looked for them yet": "todavía no los ha buscado",
  "no clone here: {rooms}": "sin clonar aquí: {rooms}",
  "every room is here": "están todas las salas",
  "No dispatcher has run on any computer yet.": "Todavía no ha funcionado ningún despachador en ningún ordenador.",
  "LOOKING…": "BUSCANDO…",
  "↻ FIND REPOS": "↻ BUSCAR REPOS",
  "A repo or a folder room elsewhere on a computer: write its path under that computer, or its parent ending in \\* to take every folder inside. The paths are that computer's alone, and only say where to look: each folder is still known by its remote or its mark.": "Un repo o una sala de carpeta en otro sitio de un ordenador: escribe su ruta bajo ese ordenador, o la de su carpeta padre acabada en \\* para tomar todas las carpetas de dentro. Las rutas son solo de ese ordenador, y solo dicen dónde mirar: cada carpeta se sigue reconociendo por su remote o por su marca.",
  "Also looks in (one path per line, of this computer; ending in \\* takes each folder inside):": "Busca también en (una ruta por línea, de este ordenador; acabada en \\* toma cada carpeta de dentro):",
  "D:\\Clients\\*   (each folder inside)\nD:\\Projects\\notes   (this folder)": "D:\\Clientes\\*   (cada carpeta de dentro)\nD:\\Proyectos\\notas   (esta carpeta)",
  "Places where {machine} also looks": "Sitios donde {machine} también busca",
  "not looked at yet": "aún sin mirar",
  "not found": "no encontrada",
  "SAVE PLACES": "GUARDAR SITIOS",
  "Not a full path: {paths}. Write it from the drive, such as D:\\Clients.": "No es una ruta completa: {paths}. Escríbela desde la unidad, por ejemplo D:\\Clientes.",
  "Places of {machine} saved: its dispatcher looks in them now.": "Sitios de {machine} guardados: su despachador ya busca en ellos.",
  "They could not be saved ({code}). Try again.": "No se pudieron guardar ({code}). Inténtalo de nuevo.",
  "No dispatcher is running: the repos will be looked for when the coordination session wakes up.": "No hay ningún despachador funcionando: los repos se buscarán cuando despierte la sesión de coordinación.",
  "The repos could not be asked for ({code}). Try again.": "No se pudo pedir la búsqueda de repos ({code}). Inténtalo de nuevo.",
  "Add a repo from the template": "Añadir un repo de la plantilla",
  "+ ADD FROM THE TEMPLATE": "+ AÑADIR DESDE LA PLANTILLA",
  "TEMPLATE": "PLANTILLA",
  "This station has no repos yet. You can start from the template, which brings the repos, the rooms and their layout, and then remove or add what you want before saving. Whatever the station already has is kept.": "Esta estación aún no tiene repos. Puedes empezar con la plantilla, que trae los repos, las salas y su distribución, y luego quitar o añadir lo que quieras antes de guardar. Lo que la estación ya tenga se conserva.",
  "START FROM THE TEMPLATE": "EMPEZAR CON LA PLANTILLA",
  "The rooms change on saving. Removing a repo removes its room too. A new repo only shows in the sessions opened afterwards, or after /reload-plugins in those already open.": "Las salas cambian al guardar. Quitar un repo quita también su sala. Un repo nuevo solo empieza a aparecer en las sesiones que se abran después, o tras /reload-plugins en las que ya están abiertas.",
  "There are unsaved changes. Press CLOSE again to discard them, or SAVE.": "Hay cambios sin guardar. Pulsa CERRAR otra vez para descartarlos, o GUARDAR.",
  "The coordination takes only letters, digits, dot, hyphen and underscore.": "La coordinación solo admite letras, números, punto, guion y guion bajo.",
  "\"{remote}\" does not look like a remote: write server/group/repo.": "«{remote}» no parece un remote: escribe servidor/grupo/repo.",
  "{remote} is repeated.": "{remote} está repetido.",
  "The folder \"{folder}\" takes only letters, digits, dot, hyphen and underscore.": "La carpeta «{folder}» solo admite letras, números, punto, guion y guion bajo.",
  "{a} and {b} would go to the same room, \"{room}\": give one of them another department.": "{a} y {b} irían a la misma sala, «{room}»: dale a uno otro departamento.",
  "Configuration saved.": "Configuración guardada.",
  "It could not be saved ({code}). Try again.": "No se pudo guardar ({code}). Inténtalo de nuevo.",
  "What you add here exists only on this screen: it is not saved and never reaches the agents.": "Lo que añadas aquí solo existe en esta pantalla: no se guarda ni llega a los agentes.",
  "CLEAR TESTS": "LIMPIAR PRUEBAS",
  "WORK": "TRABAJO",
  "ORDERS": "ÓRDENES",
  "TIME": "HORA",
  "SOUND": "SONIDO",
  "Strolling": "Paseando",
  "With a subagent (drone)": "Con un subagente (dron)",
  "One to the canteen": "Uno a la cantina",
  "One to recharge": "Uno a recargar",
  "Dozing": "Dormitando",
  "Thinking": "Pensando",
  "Starts working": "Se pone a trabajar",
  "Ends a turn": "Termina un turno",
  "A session closes": "Se cierra una sesión",
  "A session is deleted": "Se borra una sesión",
  "First add a strolling robot.": "Primero añade un robot paseando.",
  "First add a working robot.": "Primero añade un robot trabajando.",
  "Queued capsule": "Cápsula en cola",
  "Delivered capsule": "Cápsula entregada",
  "Proposal in the tube": "Propuesta en el tubo",
  "Approved, on its way": "Aprobada en camino",
  "Celebration": "Celebración",
  "Dawn": "Amanecer",
  "Day": "Día",
  "Dusk": "Atardecer",
  "Night": "Noche",
  "Small hours (they sleep)": "Madrugada (duermen)",
  "Real time": "Hora real",
  "Notice": "Aviso",
  "Starts working": "Empieza a trabajar",
  "New robot": "Robot nuevo",
  "New order": "Orden nueva",
  "New handoff": "Encargo nuevo",
  "Several new handoffs": "Varios encargos nuevos",
  "{n} new handoffs": "{n} encargos nuevos",
  "A new handoff": "Un encargo nuevo",
  "Click to dismiss the notice": "Pulsa para quitar el aviso",
  "Dismiss the notice of new handoffs": "Quitar el aviso de encargos nuevos",
  "Turn SOUND on to hear it.": "Activa SONIDO para oírlo.",
  "Test robot": "Robot de prueba",
  "Test order": "Orden de prueba",
  "canteen": "cantina",
  "This station has no {room}: add it to a row of the layout.": "Esta estación no tiene {room}: añádelo a una fila de la distribución.",
  "Connecting…": "Conectando…",
  "Connecting to the station…": "Conectando con la oficina…",
};
async function start() {
  const themesLoaded = loadStationThemes();
  document.getElementById("emblem").append(spr(EMBLEM, { K: INK, C: "#6fe3f5", A: "#2c5560", W: "#121826", Y: "#ffb43a" }, 2));
  try { view = localStorage.getItem("office-view") === "list" ? "list" : "station"; } catch {}
  let savedMotion = null;
  try { savedMotion = localStorage.getItem("office-motion"); } catch {}
  setMotion(savedMotion ? savedMotion === "on" : true, false);
  let savedSound = null;
  try { savedSound = localStorage.getItem("office-sound"); } catch {}
  setSound(savedSound === "on", false);
  document.getElementById("sound-btn").onclick = () => { setSound(!soundOn, true); if (soundOn) { ensureAudio(); sfx("ding"); } };
  // Browsers only start audio after a click: wake it on the first one.
  document.addEventListener("pointerdown", () => { if (soundOn) ensureAudio(); }, { once: true });
  // The bridge is shown unless this viewer folded it away.
  let bridgeShown = true;
  try { bridgeShown = localStorage.getItem("office-bridge") !== "off"; } catch {}
  const setBridge = (isShown, isSaved) => {
    document.querySelector("#view-station .layout").classList.toggle("no-bridge", !isShown);
    const b = document.getElementById("bridge-btn");
    b.setAttribute("aria-pressed", String(isShown)); b.textContent = isShown ? tr("BRIDGE: ON") : tr("BRIDGE: OFF");
    if (isSaved) try { localStorage.setItem("office-bridge", isShown ? "on" : "off"); } catch {}
  };
  setBridge(bridgeShown, false);
  document.fonts?.ready?.then(() => { fitCache = { width: 0, u: 0, fewer: 0 }; lastStationRender = 0; render(); });
  document.getElementById("bridge-btn").onclick = () => { bridgeShown = !bridgeShown; setBridge(bridgeShown, true); lastStationRender = 0; render(); };
  // The working pill marks the robots at work, and brings the first one into view.
  document.getElementById("work-pill").onclick = () => {
    const isOn = !document.body.classList.contains("spot-working");
    document.body.classList.toggle("spot-working", isOn);
    document.getElementById("work-pill").setAttribute("aria-pressed", String(isOn));
    if (!isOn) return;
    if (view !== "station") setView("station");
    const first = document.querySelector("#station .slot.busy"), box = first?.getBoundingClientRect();
    if (box && (box.top < 0 || box.bottom > window.innerHeight)) first.scrollIntoView({ block: "center" });
  };
  document.getElementById("motion-btn").onclick = () => { setMotion(document.body.classList.contains("no-motion"), true); render(); };
  document.getElementById("test-btn").onclick = () => {
    const p = document.getElementById("test-panel"), b = document.getElementById("test-btn");
    p.hidden = !p.hidden; b.setAttribute("aria-pressed", String(!p.hidden));
    if (!p.hidden) renderTestPanel();
  };
  document.getElementById("tab-station").onclick = () => setView("station");
  document.getElementById("tab-list").onclick = () => setView("list");
  document.getElementById("new-order").onclick = () => openSheet(null);
  document.getElementById("config-btn").onclick = openConfig;
  document.addEventListener("keydown", e => { if (e.key === "Escape" && !document.getElementById("modal").hidden) (modalOnClose || closeModal)(); });
  setView(view);
  setInterval(() => { if (!form) render(true); }, 30000);
  // Back on the tab, what changed while it was hidden is drawn at once.
  document.addEventListener("visibilitychange", () => { if (!document.hidden && !form) { render(!isStationStale); isStationStale = false; } });
  let resizeTimer; window.addEventListener("resize", () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(render, 200); });
  const status = document.getElementById("status");
  const SIGNAL_LAMP_MS = 5 * 60_000;
  try { db = window.claude?.use ? await window.claude.use("db") : null; } catch { db = null; }
  // Without a database there is nothing to wait for: the station is drawn as it is (TESTS works there).
  if (!db) { isStationReady = true; render(); status.textContent = tr("The station is not available in this view. Open it with the account that published it."); return; }
  const onError = err => { status.textContent = tr("The station could not be read{code}. Reload the page to try again.", { code: err?.code ? ` (${err.code})` : "" }); };
  // Re-render only when the data changed, so running animations are not restarted by no-op snapshots.
  // The first snapshots arrive one by one: the station is drawn once all of
  // them have (or after FIRST_DRAW_WAIT_MS, if one never comes), and the
  // snapshots of a burst are drawn together, so it never flickers through
  // several layouts in a row.
  let lastSignature = "", lastStationSignature = "", drawTimer = 0;
  // What the station draws, and nothing else: a session's event times, the
  // dispatcher's heartbeat or the text of an order change none of it, and
  // redrawing for them would rebuild and measure every room and restart the
  // animations. Those refresh the header and the bridge only.
  const stationSignature = () => JSON.stringify([
    viewSessions(Date.now()).map(s => [s.sessionId, s.folder, s.vstate, s.tool || "", s.detail || "", s.title || "", s.model || "", s.waitKind || "", (s.drones || []).join("|"), s.endReason || ""]),
    orders.map(o => [o.id, o.status, o.folder, o.mode, o.proposedBy?.folder || "", o.approvedAt || 0, o.deliveredTo || "", o.handoff?.number || 0]),
    dispatchers.map(d => [d.machine, Date.now() - (d.heartbeatAt || 0) < LEASE_MS]),
    Object.entries(handoffs.byFolder || {}).map(([f, list]) => [f, (Array.isArray(list) ? list : []).map(i => [i.number, i.progressLabel || "", i.holdLabel || "", (i.assignees || []).length, isUrgentHandoff(i)])]),
    agentsCatalog.scannedAt || 0, departmentsVersion,
  ]);
  // A robot that stays where it is still learns when its session last did
  // something, which tells it how long it has been idle.
  const refreshActorSessions = () => {
    for (const [id, a] of actors) {
      const s = sessions.find(x => x.sessionId === id);
      if (s && a.session) a.session = { ...a.session, lastEventAt: s.lastEventAt };
    }
  };
  const firstReads = new Set(["sessions", "orders", "dispatchers", "agents", "departments", "handoffs", "themes"]);
  const drawSoon = delay => {
    clearTimeout(drawTimer);
    drawTimer = setTimeout(() => {
      const signature = JSON.stringify([sessions, orders, dispatchers, agentsCatalog.scannedAt || 0, handoffs.scannedAt || 0, departmentsVersion]);
      const stationSig = stationSignature();
      // With the order form open the station stays as it is; it is redrawn
      // when the form closes, if anything it shows changed meanwhile.
      if (isStationReady && form) { if (stationSig !== lastStationSignature) isStationStale = true; return; }
      if (isStationReady && signature === lastSignature) return;
      lastSignature = signature;
      if (!isStationReady) { isStationReady = true; lastStationRender = 0; }
      else if (stationSig === lastStationSignature) { refreshActorSessions(); return render(true); }
      lastStationSignature = stationSig;
      render();
    }, delay);
  };
  setTimeout(() => { if (!isStationReady) drawSoon(0); }, FIRST_DRAW_WAIT_MS);
  // The last signal goes to the clock's lamp, so the status line only shows up
  // to connect and to say what went wrong.
  const lamp = document.getElementById("signal");
  let lampTimer = 0;
  const touch = name => {
    status.textContent = "";
    document.getElementById("ship-clock-box").title = tr("Updates on its own. Last signal: {time}.", { time: new Date().toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit", second: "2-digit" }) });
    lamp.classList.add("on", "flash");
    requestAnimationFrame(() => requestAnimationFrame(() => lamp.classList.remove("flash")));
    clearTimeout(lampTimer);
    lampTimer = setTimeout(() => lamp.classList.remove("on"), SIGNAL_LAMP_MS);
    if (!isStationReady) {
      firstReads.delete(name);
      if (!firstReads.size) drawSoon(0);
      return;
    }
    drawSoon(DRAW_BURST_MS);
  };
  db.collection("sessions").onSnapshot(snap => { sessions = snap.docs.map(d => ({ sessionId: d.id, ...d.data() })); sessionsRead = true; touch("sessions"); }, onError);
  db.collection("orders").onSnapshot(snap => { orders = snap.docs.map(d => ({ id: d.id, ...d.data() })); touch("orders"); }, onError);
  db.collection("dispatchers").onSnapshot(snap => { dispatchers = snap.docs.map(d => d.data()); dispatchersRead = true; touch("dispatchers"); refreshRepoScan(); }, onError);
  db.doc("config/models").onSnapshot(snap => { configModels = snap.exists ? snap.data() : {}; }, onError);
  db.doc("config/agents").onSnapshot(snap => { agentsCatalog = snap.exists ? snap.data() : {}; touch("agents"); }, onError);
  // The station is drawn with its theme from the start, never redrawn in another.
  themesLoaded.then(() => touch("themes"));
  // The template is only needed by CONFIGURE, so it loads beside the rest.
  const seedLoaded = loadSeed();
  // A station without repos opens its configuration once, so a new station
  // starts by choosing them (from the template, when there is one).
  let hasOfferedSetup = false;
  db.doc("config/departments").onSnapshot(snap => {
    applyDepartments(snap.exists ? snap.data() : {}); departmentsVersion++; touch("departments");
    if (!hasOfferedSetup && !snap.metadata?.fromCache) {
      hasOfferedSetup = true;
      if (!REPOS.length) seedLoaded.then(() => { if (!REPOS.length && document.getElementById("modal").hidden) openConfig(); });
    }
  }, onError);
  db.doc("config/places").onSnapshot(snap => { placesDoc = snap.exists && isPlainObject(snap.data()) ? snap.data() : {}; refreshRepoScan(); }, onError);
  db.doc("config/handoffs").onSnapshot(snap => { handoffs = snap.exists ? snap.data() : {}; touch("handoffs"); if (browse?.kind === "handoffs") renderBrowse(); }, onError);
}
start();
