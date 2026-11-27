/* Клиентский поиск, мобильное меню и подсветка содержания. Без внешних запросов. */
(function () {
  "use strict";

  function norm(s) {
    return s.toLowerCase().replace(/ё/g, "е")
      .replace(/гтин/g, "gtin")
      .replace(/еан-?13/g, "ean-13")
      .replace(/датаматрикс/g, "datamatrix");
  }

  // Синонимы добавляются к поисковому тексту, исходный текст остается для выдачи.
  var aliases = [
    { pattern: /очеред[ьи]\s+задач[аи]?/g, token: "zzqueue" },
    { pattern: /(?:^|[^a-zа-я0-9])(?:рм|рабоч(?:ее|ем|его|их)\s+мест(?:о|е|а|ах))(?=$|[^a-zа-я0-9])/g, token: "zzworkplace" },
    { pattern: /(?:^|[^a-zа-я0-9])(?:км|код(?:а|ов|ы)?\s+маркировки)(?=$|[^a-zа-я0-9])/g, token: "zzmarkcode" },
    { pattern: /(?:предпечать|предварительн(?:ая|ой|ую)\s+печать)/g, token: "zzpreprint" }
  ];
  function searchText(s) {
    var value = norm(s), extra = [];
    aliases.forEach(function (a) {
      a.pattern.lastIndex = 0;
      if (a.pattern.test(value)) extra.push(a.token);
    });
    return value + " " + extra.join(" ");
  }
  function searchTokens(q) {
    var value = norm(q);
    if (/^очеред[ьи]$/.test(value.trim())) return ["zzqueue"];
    aliases.forEach(function (a) {
      a.pattern.lastIndex = 0;
      value = value.replace(a.pattern, " " + a.token + " ");
    });
    return value.split(/[^a-zа-я0-9]+/i).filter(Boolean);
  }

  // Связанные темы не заменяют запрос и идут после прямых совпадений.
  function relatedTerms(q) {
    var value = norm(q).trim();
    if (/^типографи[яию]$/.test(value)) return ["zzpreprint"];
    if (/^(предпечать|предварительная печать)$/.test(value)) return ["типограф"];
    if (value === "datamatrix") return ["zzmarkcode"];
    if (/^(км|код маркировки)$/.test(value)) return ["datamatrix"];
    if (value === "нанесение кодов") return ["отчет о нанесении"];
    if (value === "отчет о нанесении") return ["нанесение кодов"];
    return [];
  }

  /* ---------- Поиск ---------- */
  var input = document.getElementById("search-input");
  var panel = document.getElementById("search-results");
  var index = window.SEARCH_INDEX || [];
  var activeIdx = -1;
  var currentLinks = [];

  function buildEntries() {
    var entries = [];
    index.forEach(function (page) {
      entries.push({
        url: page.url,
        title: page.title,
        path: page.title,
        text: searchText(page.title + " " + page.summary),
        full: page.title + " " + page.summary,
        weight: 3
      });
      page.sections.forEach(function (s) {
        if (!s.text && !s.title) return;
        entries.push({
          url: page.url + (s.anchor ? "#" + s.anchor : ""),
          title: s.title || page.title,
          path: page.title,
          text: searchText(s.title + " " + s.text),
          full: s.title + " " + s.text,
          weight: s.anchor ? 2 : 1
        });
      });
    });
    return entries;
  }
  var entries = buildEntries();

  function snippet(full, tokens) {
    var low = norm(full);
    var pos = -1;
    for (var i = 0; i < tokens.length; i++) {
      pos = low.indexOf(tokens[i]);
      if (pos >= 0) break;
    }
    if (pos < 0) pos = 0;
    var start = Math.max(0, pos - 60);
    var end = Math.min(full.length, pos + 140);
    var text = (start > 0 ? "..." : "") + full.slice(start, end) + (end < full.length ? "..." : "");
    var safe = text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    tokens.forEach(function (t) {
      if (!t) return;
      var re = new RegExp("(" + t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + ")", "ig");
      safe = safe.replace(re, "<mark>$1</mark>");
    });
    return safe;
  }

  function search(q) {
    var tokens = searchTokens(q);
    if (!tokens.length) return [];
    var results = [];
    entries.forEach(function (e) {
      var all = tokens.every(function (t) { return e.text.indexOf(t) >= 0; });
      if (!all) return;
      var score = e.weight;
      var titleLow = searchText(e.title);
      var directQuery = norm(q).trim();
      if (directQuery && norm(e.title).indexOf(directQuery) >= 0) score += 8;
      if (directQuery && norm(e.full).indexOf(directQuery) >= 0) score += 3;
      tokens.forEach(function (t) {
        if (titleLow.indexOf(t) >= 0) score += 4;
        if (searchText(e.path).indexOf(t) >= 0) score += 1;
      });
      if (tokens.length > 1 && norm(e.full).indexOf(tokens.join(" ")) >= 0) score += 3;
      results.push({ e: e, score: score });
    });
    results.sort(function (a, b) { return b.score - a.score; });
    var related = [];
    var relatedKeys = relatedTerms(q);
    var directUrls = {};
    results.forEach(function (r) { directUrls[r.e.url] = true; });
    if (relatedKeys.length) {
      entries.forEach(function (e) {
        if (!directUrls[e.url] && relatedKeys.some(function (t) { return e.text.indexOf(t) >= 0; })) {
          related.push({ e: e, score: e.weight, related: true });
        }
      });
      related.sort(function (a, b) { return b.score - a.score; });
    }
    var seen = {};
    var out = [];
    var directLimit = related.length ? 9 : 12;
    results.concat(related).forEach(function (r) {
      if (!r.related && out.length >= directLimit) return;
      if (out.length >= 12) return;
      var key = r.e.url;
      if (seen[key]) return;
      seen[key] = true;
      out.push(Object.assign({}, r.e, { related: !!r.related }));
    });
    return out;
  }

  function closePanel() {
    panel.hidden = true;
    input.setAttribute("aria-expanded", "false");
    activeIdx = -1;
    currentLinks = [];
  }

  panel.addEventListener("click", function (event) {
    if (event.target.closest("a")) closePanel();
  });

  function render(q) {
    var res = search(q);
    activeIdx = -1;
    if (!q.trim()) { closePanel(); return; }
    var html = "";
    if (!res.length) {
      html = '<p class="sr-empty">Ничего не найдено по запросу «' +
        q.replace(/&/g, "&amp;").replace(/</g, "&lt;") +
        '». Проверьте формулировку или попробуйте более короткое слово, например «вес», «отчет», «ввод».</p>';
    } else {
      var tokens = norm(q).split(/[^a-zа-я0-9]+/i).filter(Boolean);
      html = "<ul>";
      res.forEach(function (e, i) {
        html += '<li role="option" id="sr-opt-' + i + '"><a href="' + e.url + '">' +
          '<span class="sr-title">' + e.title.replace(/&/g, "&amp;").replace(/</g, "&lt;") + "</span> " +
          (e.related ? '<span class="sr-related">Связанная тема</span> ' : '') +
          '<span class="sr-path">' + e.path.replace(/&/g, "&amp;").replace(/</g, "&lt;") + "</span>" +
          '<span class="sr-snippet">' + snippet(e.full, tokens) + "</span></a></li>";
      });
      html += "</ul>";
      html += '<p class="sr-hint">Стрелки вверх и вниз - выбор, Enter - переход, Esc - закрыть.</p>';
    }
    panel.innerHTML = html;
    panel.hidden = false;
    input.setAttribute("aria-expanded", "true");
    currentLinks = Array.prototype.slice.call(panel.querySelectorAll("a"));
  }

  var timer = null;
  input.addEventListener("input", function () {
    clearTimeout(timer);
    timer = setTimeout(function () { render(input.value); }, 120);
  });
  input.addEventListener("focus", function () {
    if (input.value.trim()) render(input.value);
  });
  input.addEventListener("keydown", function (ev) {
    if (ev.key === "Escape") { closePanel(); ev.stopPropagation(); return; }
    if (panel.hidden || !currentLinks.length) {
      if (ev.key === "Enter") { var r = search(input.value); if (r.length) { closePanel(); window.location.href = r[0].url; } }
      return;
    }
    if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
      ev.preventDefault();
      var delta = ev.key === "ArrowDown" ? 1 : -1;
      activeIdx = (activeIdx + delta + currentLinks.length) % currentLinks.length;
      currentLinks.forEach(function (a, i) { a.classList.toggle("active", i === activeIdx); });
      currentLinks[activeIdx].scrollIntoView({ block: "nearest" });
      input.setAttribute("aria-activedescendant", "sr-opt-" + activeIdx);
    } else if (ev.key === "Enter") {
      ev.preventDefault();
      var target = currentLinks[activeIdx >= 0 ? activeIdx : 0];
      if (target) { var href = target.getAttribute("href"); closePanel(); window.location.href = href; }
    }
  });
  document.addEventListener("click", function (ev) {
    if (!panel.contains(ev.target) && ev.target !== input) closePanel();
  });
  document.addEventListener("keydown", function (ev) {
    var tag = (document.activeElement && document.activeElement.tagName) || "";
    if (ev.key === "/" && tag !== "INPUT" && tag !== "TEXTAREA") {
      ev.preventDefault();
      input.focus();
    }
    if (ev.key === "Escape" && !panel.hidden && !menuOpen()) closePanel();
  });

  /* ---------- Мобильное меню ---------- */
  var menuBtn = document.getElementById("menu-btn");
  var sidebar = document.getElementById("sidebar");
  var overlay = document.getElementById("overlay");

  function menuOpen() { return sidebar.classList.contains("open"); }

  function openMenu() {
    sidebar.classList.add("open");
    overlay.hidden = false;
    menuBtn.setAttribute("aria-expanded", "true");
    var first = sidebar.querySelector("a");
    if (first) first.focus();
  }

  function closeMenu() {
    if (!menuOpen()) return;
    sidebar.classList.remove("open");
    overlay.hidden = true;
    menuBtn.setAttribute("aria-expanded", "false");
    menuBtn.focus();
  }

  menuBtn.addEventListener("click", function () { menuOpen() ? closeMenu() : openMenu(); });
  overlay.addEventListener("click", closeMenu);
  sidebar.addEventListener("click", function (ev) {
    if (ev.target.closest("a")) closeMenu();
  });
  document.addEventListener("keydown", function (ev) {
    if (ev.key === "Escape" && menuOpen()) { closeMenu(); return; }
    if (ev.key === "Tab" && menuOpen()) {
      var focusables = [menuBtn].concat(Array.prototype.slice.call(sidebar.querySelectorAll("a, button")));
      var first = focusables[0], last = focusables[focusables.length - 1];
      if (ev.shiftKey && document.activeElement === first) { ev.preventDefault(); last.focus(); }
      else if (!ev.shiftKey && document.activeElement === last) { ev.preventDefault(); first.focus(); }
    }
  });
  window.addEventListener("resize", function () {
    if (window.innerWidth > 900 && menuOpen()) {
      sidebar.classList.remove("open");
      overlay.hidden = true;
      menuBtn.setAttribute("aria-expanded", "false");
    }
  });

  /* ---------- Содержание: раскрытие подразделов и подсветка ---------- */
  var groups = Array.prototype.slice.call(document.querySelectorAll(".toc-group"));

  function setGroupOpen(group, open) {
    group.classList.toggle("open", open);
    var btn = group.querySelector(".toc-toggle");
    if (btn) btn.setAttribute("aria-expanded", open ? "true" : "false");
  }

  groups.forEach(function (group) {
    var btn = group.querySelector(".toc-toggle");
    var top = group.querySelector(".toc-top");
    if (btn) btn.addEventListener("click", function () {
      setGroupOpen(group, !group.classList.contains("open"));
    });
    if (top) top.addEventListener("click", function () { setGroupOpen(group, true); });
  });

  function setSubOpen(item, open) {
    item.classList.toggle("open", open);
    var btn = item.querySelector(".toc-subtoggle");
    if (btn) btn.setAttribute("aria-expanded", open ? "true" : "false");
  }

  Array.prototype.slice.call(document.querySelectorAll(".toc-subgroup")).forEach(function (item) {
    var btn = item.querySelector(".toc-subtoggle");
    var link = item.querySelector(".toc-subrow > a");
    if (btn) btn.addEventListener("click", function () {
      setSubOpen(item, !item.classList.contains("open"));
    });
    if (link) link.addEventListener("click", function () { setSubOpen(item, true); });
  });

  if (location.hash) {
    var hashLink = document.querySelector('.toc a[href="' + location.hash + '"]');
    if (hashLink) {
      var hashGroup = hashLink.closest(".toc-group");
      if (hashGroup) setGroupOpen(hashGroup, true);
      var hashItem = hashLink.closest(".toc-subgroup");
      if (hashItem) setSubOpen(hashItem, true);
    }
  }

  var tocLinks = Array.prototype.slice.call(document.querySelectorAll(".toc a"));
  tocLinks.forEach(function (a) {
    a.addEventListener("click", function () {
      var g = a.closest(".toc-group");
      if (g) setGroupOpen(g, true);
      var sg = a.closest(".toc-subgroup");
      if (sg) setSubOpen(sg, true);
    });
  });
  if (tocLinks.length && "IntersectionObserver" in window) {
    var map = {};
    tocLinks.forEach(function (a) { map[a.getAttribute("href").slice(1)] = a; });
    var visible = {};
    var observer = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) { visible[en.target.id] = en.isIntersecting; });
      var current = null;
      document.querySelectorAll("article h2[id], article h3[id], article h4[id]").forEach(function (h) {
        if (visible[h.id] && !current) current = h.id;
      });
      if (!current) {
        var best = null;
        document.querySelectorAll("article h2[id], article h3[id], article h4[id]").forEach(function (h) {
          if (h.getBoundingClientRect().top < 120) best = h.id;
        });
        current = best;
      }
      var active = current !== null ? map[current] : null;
      if (active) {
        var subItem = active.closest(".toc-subgroup");
        if (subItem && !subItem.classList.contains("open")) {
          active = subItem.querySelector(".toc-subrow > a");
        }
      }
      if (active && active.closest(".toc-sub")) {
        var group = active.closest(".toc-group");
        if (group && !group.classList.contains("open")) {
          active = group.querySelector(".toc-top");
        }
      }
      tocLinks.forEach(function (a) {
        a.classList.toggle("current", a === active);
      });
    }, { rootMargin: "-80px 0px -60% 0px" });
    document.querySelectorAll("article h2[id], article h3[id], article h4[id]").forEach(function (h) {
      observer.observe(h);
    });
  }

  /* ---------- Навигация: сворачиваемые разделы модуля ---------- */
  Array.prototype.slice.call(document.querySelectorAll(".nav-toggle")).forEach(function (btn) {
    btn.addEventListener("click", function () {
      var sec = btn.closest(".nav-sec");
      var open = sec.classList.toggle("open");
      btn.setAttribute("aria-expanded", open ? "true" : "false");
    });
  });

  /* ---------- Плавное появление блоков при прокрутке ---------- */
  var blocks = Array.prototype.slice.call(document.querySelectorAll("article .block"));
  if (blocks.length && "IntersectionObserver" in window &&
      !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    var reveal = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) {
        if (en.isIntersecting) {
          en.target.classList.add("in");
          reveal.unobserve(en.target);
        }
      });
    }, { rootMargin: "0px 0px -8% 0px", threshold: 0.02 });
    blocks.forEach(function (b, i) {
      b.classList.add("pre");
      b.style.transitionDelay = Math.min(i, 4) * 60 + "ms";
      reveal.observe(b);
    });
  }
})();
