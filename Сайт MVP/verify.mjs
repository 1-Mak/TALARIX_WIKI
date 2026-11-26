// Проверка сайта вики в headless Chrome через DevTools Protocol.
// Node.js 22+ (встроенные fetch и WebSocket), зависимости не нужны.
// Запуск: node verify.mjs (сервер сайта должен быть запущен на 8765).
import { spawn } from "node:child_process";
import { writeFileSync, mkdirSync, readFileSync, existsSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

const ROOT = dirname(fileURLToPath(import.meta.url));
const SITE = join(ROOT, "site");
const SHOTS = join(ROOT, "shots");
const BASE = "http://localhost:8765/";
const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const PORT = 9222;

mkdirSync(SHOTS, { recursive: true });
const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok, detail });
  console.log((ok ? "PASS " : "FAIL ") + name + (detail ? " | " + detail : ""));
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- статическая проверка ссылок и якорей по файлам сайта ----
function staticLinkCheck() {
  const files = readdirSync(SITE).filter((f) => f.endsWith(".html"));
  const ids = {};
  for (const f of files) {
    ids[f] = new Set([...readFileSync(join(SITE, f), "utf8").matchAll(/id="([^"]+)"/g)].map((m) => m[1]));
  }
  const dup = [];
  for (const f of files) {
    const seen = new Set();
    for (const m of readFileSync(join(SITE, f), "utf8").matchAll(/id="([^"]+)"/g)) {
      if (seen.has(m[1])) dup.push(f + "#" + m[1]);
      seen.add(m[1]);
    }
  }
  check("Якоря внутри каждой страницы уникальны", dup.length === 0,
    dup.length ? dup.slice(0, 5).join("; ") : "страниц: " + files.length);
  let bad = [];
  let total = 0;
  for (const f of files) {
    const html = readFileSync(join(SITE, f), "utf8");
    for (const m of html.matchAll(/href="([^"]+)"/g)) {
      const href = m[1];
      if (href.startsWith(("http")) || href.startsWith("data:") || href.startsWith("mailto:")) continue;
      total++;
      const [file, anchor] = href.split("#");
      const target = file === "" ? f : file;
      if (!existsSync(join(SITE, target))) { bad.push(f + " -> " + href + " (нет файла)"); continue; }
      if (anchor && !ids[target].has(anchor)) bad.push(f + " -> " + href + " (нет якоря)");
    }
  }
  check("Все внутренние ссылки и якоря ведут на существующие файлы и разделы", bad.length === 0,
    bad.length ? bad.slice(0, 5).join("; ") : "проверено ссылок: " + total);

  const skip = new Set(["index", "glossariy", "oshibki", "obmen-gis-mt"]);
  const tplPages = files.filter((f) => !skip.has(f.slice(0, -5))).map((f) => f.slice(0, -5));
  const badTpl = [];
  for (const name of tplPages) {
    const html = readFileSync(join(SITE, name + ".html"), "utf8");
    const h2 = [...html.matchAll(/<h2 id="[^"]+">([^<]*)<\/h2>/g)].map((m) => m[1]);
    const okFrame = h2.length >= 4 && h2.length <= 6 && h2[0] === "Обзор" &&
      h2[h2.length - 1] === "Ограничения, вопросы и ошибки";
    if (!okFrame) badTpl.push(name + ": " + h2.join(" / "));
  }
  check("Единый каркас статей: «Обзор» первым, «Ограничения, вопросы и ошибки» последним",
    badTpl.length === 0,
    badTpl.length ? badTpl.slice(0, 3).join("; ") : "страниц проверено: " + tplPages.length);
}

// ---- CDP клиент ----
let ws, msgId = 0, sessionId = null;
const pending = new Map();
const events = [];
const waiters = [];
const requests = [];
const consoleErrors = [];

function send(method, params = {}, useSession = true) {
  return new Promise((resolve, reject) => {
    const id = ++msgId;
    pending.set(id, { resolve, reject });
    const msg = { id, method, params };
    if (useSession && sessionId) msg.sessionId = sessionId;
    ws.send(JSON.stringify(msg));
    setTimeout(() => { if (pending.has(id)) { pending.delete(id); reject(new Error("timeout " + method)); } }, 15000);
  });
}
function waitEvent(method, timeout = 15000) {
  return new Promise((resolve, reject) => {
    const found = events.find((e) => e.method === method);
    if (found) { events.splice(events.indexOf(found), 1); return resolve(found.params); }
    const t = setTimeout(() => reject(new Error("timeout event " + method)), timeout);
    waiters.push({ method, resolve: (p) => { clearTimeout(t); resolve(p); } });
  });
}
async function evaluate(expression) {
  const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error("evaluate: " + JSON.stringify(r.exceptionDetails.exception?.description || r.exceptionDetails));
  return r.result.value;
}
async function navigate(url) {
  const load = waitEvent("Page.loadEventFired");
  await send("Page.navigate", { url });
  await load;
  await sleep(450);
}
async function shot(name) {
  const r = await send("Page.captureScreenshot", { format: "png" });
  writeFileSync(join(SHOTS, name + ".png"), Buffer.from(r.data, "base64"));
}
async function key(k, code, vk) {
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: k, code, windowsVirtualKeyCode: vk });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, windowsVirtualKeyCode: vk });
}
async function setViewport(width, height, mobile) {
  await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile });
  await sleep(250);
}

async function main() {
  staticLinkCheck();

  const chrome = spawn(CHROME, [
    "--headless=new", "--remote-debugging-port=" + PORT, "--no-first-run",
    "--no-default-browser-check", "--disable-gpu", "--hide-scrollbars",
    "--user-data-dir=" + join(tmpdir(), "wiki-mvp-chrome-profile"), "about:blank",
  ], { stdio: "ignore" });
  await sleep(1500);

  let version = null;
  for (let i = 0; i < 10 && !version; i++) {
    try { version = await (await fetch("http://127.0.0.1:" + PORT + "/json/version")).json(); }
    catch { await sleep(700); }
  }
  if (!version) { console.log("FAIL Chrome не поднялся"); process.exit(1); }

  ws = new WebSocket(version.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener("open", r, { once: true }));
  ws.addEventListener("message", (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) {
      const p = pending.get(m.id); pending.delete(m.id);
      m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result);
    } else if (m.method) {
      if (m.method === "Network.requestWillBeSent") requests.push(m.params.request.url);
      if (m.method === "Runtime.exceptionThrown") consoleErrors.push(JSON.stringify(m.params.exceptionDetails).slice(0, 300));
      if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error") consoleErrors.push(m.params.args.map((a) => a.value || a.description).join(" ").slice(0, 300));
      const w = waiters.findIndex((x) => x.method === m.method);
      if (w >= 0) { const x = waiters.splice(w, 1)[0]; x.resolve(m.params); }
      else events.push(m);
    }
  });

  const { targetId } = await send("Target.createTarget", { url: "about:blank" }, false);
  const att = await send("Target.attachToTarget", { targetId, flatten: true }, false);
  sessionId = att.sessionId;
  await send("Page.enable"); await send("Network.enable"); await send("Runtime.enable");

  // 1. Загрузка главной, внешние запросы
  await navigate(BASE + "index.html");
  const external = requests.filter((u) => !u.startsWith(BASE) && !u.startsWith("data:"));
  check("Главная загружается, внешних сетевых запросов нет", external.length === 0,
    external.length ? external.slice(0, 5).join("; ") : "запросов: " + requests.length);
  const home = await evaluate(`({title: document.title, h1: document.querySelector('h1').textContent, nav: document.querySelectorAll('.sidebar-nav a').length, chain: document.querySelectorAll('.chain li').length})`);
  check("Главная: заголовок, навигация и схема цепочки на месте", home.nav >= 19 && home.chain === 5, JSON.stringify(home));

  // 2. Поиск
  const queries = [
    ["отчет о нанесении", "otchet-o-nanesenii.html"],
    ["ввод в оборот", "vvod-v-oborot.html"],
    ["вес", "granitsy-vesa.html"],
    ["ГТИН", "#gtin"],
  ];
  for (const [q, expect] of queries) {
    await evaluate(`(() => { const i = document.getElementById('search-input'); i.value = ${JSON.stringify(q)}; i.dispatchEvent(new Event('input', {bubbles:true})); return true; })()`);
    await sleep(350);
    const st = await evaluate(`(() => { const p = document.getElementById('search-results'); const links = [...p.querySelectorAll('a')].map(a => a.getAttribute('href')); return {hidden: p.hidden, n: links.length, links: links.slice(0,6)}; })()`);
    check("Поиск «" + q + "» находит материал", !st.hidden && st.n > 0 && st.links.some((h) => h.startsWith(expect) || h.includes(expect)), JSON.stringify(st.links.slice(0, 3)));
  }
  await evaluate(`(() => { const i = document.getElementById('search-input'); i.value = 'абракадабра123'; i.dispatchEvent(new Event('input', {bubbles:true})); return true; })()`);
  await sleep(350);
  const empty = await evaluate(`!!document.querySelector('#search-results .sr-empty')`);
  check("Пустой результат поиска понятен пользователю", empty === true);
  await key("Escape", "Escape", 27);
  const closed = await evaluate(`document.getElementById('search-results').hidden`);
  check("Esc закрывает панель поиска", closed === true);

  // 3. Переход из поиска и перезагрузка вложенной страницы
  await evaluate(`(() => { const i = document.getElementById('search-input'); i.value = 'отчет о нанесении'; i.dispatchEvent(new Event('input', {bubbles:true})); return true; })()`);
  await sleep(350);
  await evaluate(`document.querySelector('#search-results a').click()`);
  await sleep(700);
  const url1 = await evaluate(`location.pathname`);
  check("Переход из результата поиска ведет на статью", url1.includes("otchet-o-nanesenii.html"), url1);
  const reload = waitEvent("Page.loadEventFired");
  await send("Page.reload");
  await reload; await sleep(400);
  const after = await evaluate(`({h1: document.querySelector('h1').textContent, len: document.querySelector('article').textContent.length, toc: document.querySelectorAll('.toc a').length})`);
  check("Перезагрузка вложенной страницы сохраняет содержимое и оглавление", after.len > 2000 && after.toc > 3, JSON.stringify(after));

  // 4. Якорь раздела
  const anchor = await evaluate(`document.querySelector('.toc a').getAttribute('href')`);
  await navigate(BASE + "otchet-o-nanesenii.html" + anchor);
  const scrolled = await evaluate(`(() => { const el = document.getElementById(${JSON.stringify(anchor.slice(1))}); return Math.abs(el.getBoundingClientRect().top) < 200; })()`);
  check("Прямая ссылка на раздел открывает статью у нужного заголовка", scrolled === true, anchor);

  // 5. Широкая ширина
  await setViewport(1440, 900, false);
  await navigate(BASE + "markirovka.html");
  const wide = await evaluate(`(() => { const s = document.querySelector('.sidebar').getBoundingClientRect(); const t = document.querySelector('.toc'); const tw = t ? t.getBoundingClientRect() : null; return {sidebar: s.width > 100 && s.left >= 0, toc: !!tw && tw.width > 100, pageOverflow: document.documentElement.scrollWidth <= window.innerWidth + 1}; })()`);
  check("Широкий экран: навигация и содержание одновременно, нет горизонтального переполнения", wide.sidebar && wide.toc && wide.pageOverflow, JSON.stringify(wide));
  const tocState = await evaluate(`(() => { const g = document.querySelectorAll('.toc-group')[1]; const sub = g.querySelector('.toc-sub ul'); const btn = g.querySelector('.toc-toggle'); return { groups: document.querySelectorAll('.toc-group').length, collapsed: !g.classList.contains('open'), hidden: getComputedStyle(sub).visibility === 'hidden', aria: btn.getAttribute('aria-expanded') }; })()`);
  check("Оглавление: верхний уровень виден, подразделы скрыты до раскрытия", tocState.groups >= 5 && tocState.collapsed && tocState.hidden && tocState.aria === "false", JSON.stringify(tocState));
  await evaluate(`document.querySelectorAll('.toc-group')[1].querySelector('.toc-toggle').click()`);
  await sleep(320);
  const openedToc = await evaluate(`(() => { const g = document.querySelectorAll('.toc-group')[1]; return { open: g.classList.contains('open'), vis: getComputedStyle(g.querySelector('.toc-sub ul')).visibility, aria: g.querySelector('.toc-toggle').getAttribute('aria-expanded'), links: g.querySelectorAll('.toc-sub a').length }; })()`);
  check("Клик по стрелке раскрывает подразделы блока", openedToc.open && openedToc.vis === "visible" && openedToc.aria === "true" && openedToc.links > 0, JSON.stringify(openedToc));
  const nestedBefore = await evaluate(`(() => { const sg = document.querySelector('.toc-subgroup'); if (!sg) return null; const g = sg.closest('.toc-group'); if (!g.classList.contains('open')) g.querySelector('.toc-toggle').click(); return true; })()`);
  await sleep(320);
  const nestedClosed = await evaluate(`(() => { const sg = document.querySelector('.toc-subgroup'); const ul = sg.querySelector('.toc-subsub-wrap > ul'); return { hidden: getComputedStyle(ul).visibility === 'hidden', aria: sg.querySelector('.toc-subtoggle').getAttribute('aria-expanded') }; })()`);
  await evaluate(`document.querySelector('.toc-subgroup .toc-subtoggle').click()`);
  await sleep(320);
  const nestedOpen = await evaluate(`(() => { const sg = document.querySelector('.toc-subgroup'); const ul = sg.querySelector('.toc-subsub-wrap > ul'); return { vis: getComputedStyle(ul).visibility, aria: sg.querySelector('.toc-subtoggle').getAttribute('aria-expanded'), links: sg.querySelectorAll('.toc-subsub a').length }; })()`);
  check("Третий уровень оглавления вложен в подраздел и раскрывается по клику", !!nestedBefore && nestedClosed.hidden && nestedClosed.aria === "false" && nestedOpen.vis === "visible" && nestedOpen.aria === "true" && nestedOpen.links > 0, JSON.stringify({ closed: nestedClosed, open: nestedOpen }));
  const subHref = await evaluate(`(() => { const a = document.querySelector('.toc-subsub a'); a.click(); return a.getAttribute('href'); })()`);
  await sleep(1300);
  const scrollPos = await evaluate(`(() => { const el = document.getElementById(${JSON.stringify(subHref.slice(1))}); const r = el.getBoundingClientRect(); return { top: Math.round(r.top), text: el.textContent }; })()`);
  check("Клик по пункту оглавления приводит точно к его заголовку", scrollPos.top >= 60 && scrollPos.top <= 140, JSON.stringify(scrollPos));
  await evaluate(`window.scrollTo({ top: 0, behavior: 'instant' })`);
  await sleep(300);
  const hlink = await evaluate(`document.querySelectorAll('.hlink').length`);
  check("Символ ссылки у заголовков не выводится", hlink === 0, "элементов .hlink: " + hlink);
  const deep = await evaluate(`({subsub: document.querySelectorAll('.toc-subsub a').length, hl: document.querySelectorAll('article .hl').length})`);
  check("Оглавление третьего уровня и цветовые акценты на месте", deep.subsub > 0 && deep.hl > 0, JSON.stringify(deep));
  const navState = await evaluate(`(() => { const secs = [...document.querySelectorAll('.nav-sec')]; const act = secs.find(s => s.querySelector('a.active')); const closed = secs.find(s => !s.classList.contains('open')); return { secs: secs.length, activeOpen: !!act && act.classList.contains('open'), closedHidden: closed ? getComputedStyle(closed.querySelector('.nav-sub > ul')).visibility === 'hidden' : false, closedAria: closed ? closed.querySelector('.nav-toggle').getAttribute('aria-expanded') : null }; })()`);
  check("Навигация: разделы модуля сворачиваются, активный раскрыт", navState.secs >= 5 && navState.activeOpen && navState.closedHidden && navState.closedAria === "false", JSON.stringify(navState));
  await evaluate(`(() => { const s = [...document.querySelectorAll('.nav-sec')].find(s => !s.classList.contains('open')); s.querySelector('.nav-toggle').click(); return true; })()`);
  await sleep(320);
  const navOpened = await evaluate(`(() => { const s = [...document.querySelectorAll('.nav-sec')].find(s => s.classList.contains('open') && !s.querySelector('a.active')); return s ? getComputedStyle(s.querySelector('.nav-sub > ul')).visibility : 'none'; })()`);
  check("Клик по разделу навигации раскрывает его страницы", navOpened === "visible", navOpened);
  await shot("wide-article");
  await navigate(BASE + "index.html");
  await shot("wide-home");

  // 6. Клавиатура на широком экране
  await key("/", "Slash", 191);
  const focused = await evaluate(`document.activeElement.id`);
  check("Клавиша / ставит фокус в поиск", focused === "search-input", focused);
  await key("Escape", "Escape", 27);
  const outline = await evaluate(`(() => { const a = document.querySelector('.sidebar-nav a'); a.focus(); const st = getComputedStyle(a); return st.outlineStyle + ' ' + st.outlineWidth; })()`);
  check("Видимый фокус на элементах навигации", !outline.startsWith("none") && outline !== "0px", outline);

  // 7. Узкая ширина и меню
  await setViewport(390, 844, true);
  await navigate(BASE + "granitsy-vesa.html");
  const narrow = await evaluate(`(() => { const b = document.getElementById('menu-btn'); const s = document.querySelector('.sidebar').getBoundingClientRect(); const tw = document.querySelector('.table-wrap'); return {btn: getComputedStyle(b).display !== 'none', sidebarHidden: s.right <= 1, tableScroll: tw ? tw.scrollWidth >= tw.clientWidth : true, pageOverflow: document.documentElement.scrollWidth <= window.innerWidth + 1}; })()`);
  check("Узкий экран: меню скрыто, кнопка видна, таблицы скроллятся внутри, страница не ломается", narrow.btn && narrow.sidebarHidden && narrow.tableScroll && narrow.pageOverflow, JSON.stringify(narrow));
  await shot("narrow-article");
  await evaluate(`document.getElementById('menu-btn').click()`);
  await sleep(350);
  const opened = await evaluate(`(() => ({open: document.querySelector('.sidebar').classList.contains('open'), overlay: !document.getElementById('overlay').hidden, focusInSidebar: document.querySelector('.sidebar').contains(document.activeElement)}))()`);
  check("Мобильное меню открывается, фокус внутри меню", opened.open && opened.overlay && opened.focusInSidebar, JSON.stringify(opened));
  await shot("narrow-menu");
  await key("Escape", "Escape", 27);
  await sleep(250);
  const closedMenu = await evaluate(`(() => ({open: document.querySelector('.sidebar').classList.contains('open'), focusOnBtn: document.activeElement.id === 'menu-btn'}))()`);
  check("Esc закрывает меню и возвращает фокус на кнопку", !closedMenu.open && closedMenu.focusOnBtn, JSON.stringify(closedMenu));
  await evaluate(`document.getElementById('menu-btn').click()`);
  await sleep(300);
  await evaluate(`(() => { const btn = [...document.querySelectorAll('.nav-toggle')].find(b => b.textContent.includes('Практика')); if (btn && btn.getAttribute('aria-expanded') === 'false') btn.click(); return true; })()`);
  await sleep(320);
  await evaluate(`document.querySelector('.sidebar-nav a[href="oshibki.html"]').click()`);
  await sleep(700);
  const navNarrow = await evaluate(`(() => ({url: location.pathname, open: document.querySelector('.sidebar').classList.contains('open')}))()`);
  check("Переход из мобильного меню закрывает меню и открывает статью", navNarrow.url.includes("oshibki.html") && !navNarrow.open, JSON.stringify(navNarrow));

  // 8. Ошибки консоли
  check("Нет ошибок JavaScript в консоли за все переходы", consoleErrors.length === 0, consoleErrors.slice(0, 3).join("; "));

  const failed = results.filter((r) => !r.ok);
  console.log("\nИтог: " + (results.length - failed.length) + "/" + results.length + " проверок пройдено");
  console.log("Скриншоты: " + SHOTS);
  ws.close();
  chrome.kill();
  process.exit(failed.length ? 1 : 0);
}

main().catch((e) => { console.error("VERIFY ERROR:", e.message); process.exit(1); });
