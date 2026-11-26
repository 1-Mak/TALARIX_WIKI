# -*- coding: utf-8 -*-
"""Сборка локальной вики TALARIX MES из Markdown-статей в статический сайт.

Только стандартная библиотека Python 3. Запуск: python build.py
Результат: папка site/ рядом со скриптом. Сеть не требуется.
"""
import base64
import html
import json
import os
import re
import shutil
import struct

ROOT = os.path.dirname(os.path.abspath(__file__))
CONTENT = os.path.join(ROOT, "content")
ASSETS = os.path.join(ROOT, "assets")
SITE = os.path.join(ROOT, "site")

NAV_GROUPS = [
    ("Начало", ["index", "glossariy"]),
    ("Настройки", ["tovarnye-gruppy", "shablony-kodov", "avtozakaz",
                   "granitsy-vesa", "reguliruemaya-data"]),
    ("Документы", ["zakaz-kodov", "izmenenie-statusa", "otchet-o-nanesenii",
                   "agregaciya", "vvod-v-oborot", "vyvod-iz-oborota",
                   "otmena-vyvoda", "korrektirovka-svedeniy"]),
    ("Операции на РМ", ["markirovka"]),
    ("Обмен и сервис", ["obmen-gis-mt", "servis-zaprosy"]),
    ("Практика", ["oshibki"]),
]

TRANSLIT = {
    "а": "a", "б": "b", "в": "v", "г": "g", "д": "d", "е": "e", "ж": "zh",
    "з": "z", "и": "i", "й": "y", "к": "k", "л": "l", "м": "m", "н": "n",
    "о": "o", "п": "p", "р": "r", "с": "s", "т": "t", "у": "u", "ф": "f",
    "х": "kh", "ц": "ts", "ч": "ch", "ш": "sh", "щ": "shch", "ъ": "",
    "ы": "y", "ь": "", "э": "e", "ю": "yu", "я": "ya", "ё": "e",
}


def slugify(text):
    text = text.lower().strip()
    out = []
    for ch in text:
        if ch in TRANSLIT:
            out.append(TRANSLIT[ch])
        elif ch.isascii() and ch.isalnum():
            out.append(ch)
        else:
            out.append("-")
    slug = re.sub(r"-+", "-", "".join(out)).strip("-")
    return slug or "sekciya"


def esc(text):
    return html.escape(text, quote=False)


def image_size(href):
    try:
        with open(os.path.join(ROOT, href.replace("/", os.sep)), "rb") as f:
            data = f.read()
    except OSError:
        return None
    if data[:8] == b"\x89PNG\r\n\x1a\n":
        return struct.unpack(">II", data[16:24])
    # снимки лежат как .png, но часть файлов jpeg
    if data[:2] == b"\xff\xd8":
        i = 2
        while i + 9 < len(data):
            if data[i] != 0xFF:
                i += 1
                continue
            marker = data[i + 1]
            if marker == 0xFF:
                i += 1
                continue
            if marker in (0xC0, 0xC1, 0xC2, 0xC3, 0xC5, 0xC6, 0xC7,
                          0xC9, 0xCA, 0xCB, 0xCD, 0xCE, 0xCF):
                h, w = struct.unpack(">HH", data[i + 5:i + 9])
                return w, h
            if marker == 0x01 or 0xD0 <= marker <= 0xD9:
                i += 2
                continue
            i += 2 + struct.unpack(">H", data[i + 2:i + 4])[0]
    return None


def inline(text):
    codes = []
    images = []

    def keep_image(m):
        alt, href = m.group(1), m.group(2)
        url = html.escape(href, quote=True)
        # размеры до загрузки, иначе догрузка снимков сдвигает цель якоря
        size = image_size(href)
        dims = ' width="%d" height="%d"' % size if size else ""
        images.append('<a class="screen-link" href="%s" target="_blank" rel="noopener" '
                      'aria-label="Открыть снимок: %s"><img class="screen-image" '
                      'src="%s" alt="%s"%s loading="lazy">'
                      '<span class="screen-caption">%s</span></a>' %
                      (url, html.escape(alt, quote=True), url, html.escape(alt, quote=True), dims, esc(alt)))
        return "\x01%d\x01" % (len(images) - 1)

    text = re.sub(r"!\[([^\]]+)\]\(([^)\s]+)\)", keep_image, text)

    def keep_code(m):
        codes.append("<code>" + esc(m.group(1)) + "</code>")
        return "\x00%d\x00" % (len(codes) - 1)

    text = re.sub(r"`([^`]+)`", keep_code, text)
    text = esc(text)

    def link(m):
        label, href = m.group(1), m.group(2)
        if href.startswith(("http://", "https://")):
            return ('<a href="%s" class="external" rel="noopener" '
                    'title="Внешний источник, откроется при наличии сети">%s</a>'
                    % (html.escape(href, quote=True), label))
        return '<a href="%s">%s</a>' % (html.escape(href, quote=True), label)

    text = re.sub(r"\[([^\]]+)\]\(([^)\s]+)\)", link, text)
    text = re.sub(r"\*\*([^*]+)\*\*", r"<strong>\1</strong>", text)
    text = re.sub(r"(?<!\*)\*([^*]+)\*(?!\*)", r"<em>\1</em>", text)
    text = re.sub(r"==([^=]+)==", r'<strong class="hl hl-green">\1</strong>', text)
    text = re.sub(r"\+\+([^+]+)\+\+", r'<strong class="hl hl-blue">\1</strong>', text)
    text = re.sub(r"\x00(\d+)\x00", lambda m: codes[int(m.group(1))], text)
    text = re.sub(r"\x01(\d+)\x01", lambda m: images[int(m.group(1))], text)
    return text


def plain(text):
    text = re.sub(r"`([^`]+)`", r"\1", text)
    text = re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", text)
    text = text.replace("**", "").replace("*", "")
    text = text.replace("==", "").replace("++", "")
    return text


CALLOUTS = {
    "note": ("Примечание", "note"),
    "project": ("Проектный контекст", "project"),
    "unverified": ("Не подтверждено", "unverified"),
    "warning": ("Важно", "warning"),
    "source": ("Источники", "source"),
}


class Page:
    def __init__(self, name, meta, body):
        self.name = name
        self.meta = meta
        self.body = body
        self.toc = []
        self.sections = []

    def render(self):
        lines = self.body.split("\n")
        out = []
        i = 0
        used_ids = set()
        cur_section = {"anchor": "", "title": self.meta.get("title", self.name),
                       "text": []}
        self.sections.append(cur_section)
        para = []
        block_open = False

        def flush_para():
            if para:
                text = " ".join(para)
                out.append("<p>" + inline(text) + "</p>")
                cur_section["text"].append(plain(text))
                para.clear()

        def new_heading(level, text):
            nonlocal cur_section, block_open
            flush_para()
            sid = slugify(text)
            base = sid
            n = 2
            while sid in used_ids:
                sid = "%s-%d" % (base, n)
                n += 1
            used_ids.add(sid)
            if level == 2:
                if block_open:
                    out.append("</section>")
                out.append('<section class="block">')
                block_open = True
            out.append('<h%d id="%s">%s</h%d>' % (level, sid, inline(text), level))
            if level in (2, 3, 4):
                self.toc.append((level, sid, plain(text)))
            cur_section = {"anchor": sid, "title": plain(text), "text": []}
            self.sections.append(cur_section)

        while i < len(lines):
            line = lines[i]
            stripped = line.strip()

            if stripped.startswith("```"):
                flush_para()
                lang = stripped[3:].strip()
                buf = []
                i += 1
                while i < len(lines) and not lines[i].strip().startswith("```"):
                    buf.append(lines[i])
                    i += 1
                i += 1
                if lang == "chain":
                    items = []
                    for row in buf:
                        parts = [p.strip() for p in row.split("|")]
                        if len(parts) < 2:
                            continue
                        title, href = parts[0], parts[1]
                        desc = parts[2] if len(parts) > 2 else ""
                        items.append('<li><a href="%s"><span class="chain-title">%s</span>'
                                     '<span class="chain-desc">%s</span></a></li>'
                                     % (html.escape(href, quote=True), inline(title), inline(desc)))
                    out.append('<ol class="chain">' + "".join(items) + "</ol>")
                    cur_section["text"].append(plain(" ".join(buf)))
                else:
                    out.append("<pre><code>" + esc("\n".join(buf)) + "</code></pre>")
                    cur_section["text"].append(plain(" ".join(buf)))
                continue

            m = re.match(r"^>\s*\[!(\w+)\]\s*(.*)$", stripped)
            if m:
                flush_para()
                kind, title = m.group(1), m.group(2)
                label, cls = CALLOUTS.get(kind, ("Примечание", "note"))
                buf = []
                i += 1
                while i < len(lines) and lines[i].strip().startswith(">"):
                    buf.append(re.sub(r"^>\s?", "", lines[i].strip()))
                    i += 1
                text = " ".join(x for x in buf if x)
                head = title if title else label
                body = []
                cpara = []
                clist = []

                def flush_cpara():
                    if cpara:
                        body.append("<p>" + inline(" ".join(cpara)) + "</p>")
                        cpara.clear()

                def flush_clist():
                    if clist:
                        body.append("<ul>" + "".join(
                            "<li>" + inline(t) + "</li>" for t in clist) + "</ul>")
                        clist.clear()

                for x in buf:
                    if not x:
                        continue
                    if x.startswith("- "):
                        flush_cpara()
                        clist.append(x[2:])
                    else:
                        flush_clist()
                        cpara.append(x)
                flush_cpara()
                flush_clist()
                out.append('<div class="callout callout-%s" role="note">'
                           '<p class="callout-label">%s</p>%s</div>'
                           % (cls, esc(head), "".join(body)))
                cur_section["text"].append(plain(head + " " + text))
                continue

            m = re.match(r"^(#{2,4})\s+(.*)$", stripped)
            if m:
                new_heading(len(m.group(1)), m.group(2))
                i += 1
                continue

            if stripped.startswith("|") and i + 1 < len(lines) and \
                    re.match(r"^\|[\s:|-]+\|$", lines[i + 1].strip()):
                flush_para()
                header = [c.strip() for c in stripped.strip("|").split("|")]
                i += 2
                rows = []
                while i < len(lines) and lines[i].strip().startswith("|"):
                    rows.append([c.strip() for c in lines[i].strip().strip("|").split("|")])
                    i += 1
                thead = "".join("<th>%s</th>" % inline(c) for c in header)
                tbody = "".join(
                    "<tr>" + "".join("<td>%s</td>" % inline(c) for c in row) + "</tr>"
                    for row in rows)
                out.append('<div class="table-wrap"><table><thead><tr>%s</tr></thead>'
                           "<tbody>%s</tbody></table></div>" % (thead, tbody))
                cur_section["text"].append(plain(" ".join(header) + " " +
                                                 " ".join(" ".join(r) for r in rows)))
                continue

            m = re.match(r"^(\s*)([-]|\d+\.)\s+(.*)$", line)
            if m and not stripped.startswith("---"):
                flush_para()
                items = []
                while i < len(lines):
                    mm = re.match(r"^(\s*)([-]|\d+\.)\s+(.*)$", lines[i])
                    if not mm:
                        break
                    items.append((len(mm.group(1)) // 2,
                                  mm.group(2) != "-", mm.group(3)))
                    i += 1

                def render_items(pos, level):
                    tag = "ol" if items[pos][1] else "ul"
                    parts = ["<%s>" % tag]
                    while pos < len(items):
                        ind, ordered, text = items[pos]
                        if ind < level:
                            break
                        if ind > level:
                            sub, pos = render_items(pos, ind)
                            parts[-1] = parts[-1][:-5] + sub + "</li>"
                            continue
                        parts.append("<li>" + inline(text) + "</li>")
                        cur_section["text"].append(plain(text))
                        pos += 1
                    parts.append("</%s>" % tag)
                    return "".join(parts), pos

                rendered, _ = render_items(0, items[0][0])
                out.append(rendered)
                continue

            if stripped == "---":
                flush_para()
                out.append("<hr>")
                i += 1
                continue

            if not stripped:
                flush_para()
                i += 1
                continue

            para.append(stripped)
            i += 1

        flush_para()
        if block_open:
            out.append("</section>")
        self.html = "\n".join(out)
        return self.html


def parse_frontmatter(raw):
    meta = {}
    body = raw
    if raw.startswith("---"):
        end = raw.find("\n---", 3)
        if end != -1:
            for line in raw[3:end].strip().split("\n"):
                if ":" in line:
                    k, v = line.split(":", 1)
                    meta[k.strip()] = v.strip()
            body = raw[end + 4:].lstrip("\n")
    return meta, body


def load_pages():
    pages = {}
    for fn in sorted(os.listdir(CONTENT)):
        if not fn.endswith(".md") or fn in ("predpechat.md", "markirovka-mes.md"):
            continue
        name = fn[:-3]
        with open(os.path.join(CONTENT, fn), encoding="utf-8") as f:
            raw = f.read()
        meta, body = parse_frontmatter(raw)
        pages[name] = Page(name, meta, body)
    return pages


def nav_html(pages, current):
    parts = ['<nav class="sidebar-nav" aria-label="Разделы вики">']
    main_open = False
    sec_n = 0
    for group, names in NAV_GROUPS:
        if group == "Начало":
            parts.append('<div class="nav-block nav-ref">')
            parts.append('<p class="nav-group">%s</p>' % esc(group))
            parts.append("<ul>")
            for name in names:
                page = pages.get(name)
                if not page:
                    continue
                cls = ' class="active" aria-current="page"' if name == current else ""
                parts.append('<li><a href="%s.html"%s>%s</a></li>'
                             % (name, cls, esc(page.meta.get("title", name))))
            parts.append("</ul></div>")
            continue
        if not main_open:
            parts.append('<div class="nav-block nav-main">')
            main_open = True
        is_open = current in names
        parts.append('<div class="nav-sec%s">' % (" open" if is_open else ""))
        parts.append('<button class="nav-toggle" type="button" aria-expanded="%s" '
                     'aria-controls="nav-sub-%d"><span class="nav-group">%s</span>%s</button>'
                     % ("true" if is_open else "false", sec_n, esc(group), CHEVRON))
        parts.append('<div class="nav-sub" id="nav-sub-%d"><ul>' % sec_n)
        for name in names:
            page = pages.get(name)
            if not page:
                continue
            cls = ' class="active" aria-current="page"' if name == current else ""
            parts.append('<li><a href="%s.html"%s>%s</a></li>'
                         % (name, cls, esc(page.meta.get("title", name))))
        parts.append("</ul></div></div>")
        sec_n += 1
    if main_open:
        parts.append("</div>")
    parts.append("</nav>")
    return "".join(parts)


CHEVRON = ('<svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">'
           '<path d="M4 2l4 4-4 4" fill="none" stroke="currentColor" '
           'stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>')


def toc_html(page):
    if not page.toc:
        return ""
    groups = []
    for level, sid, text in page.toc:
        if level == 2 or not groups:
            groups.append({"sid": sid, "text": text, "subs": []})
        elif level == 3 or not groups[-1]["subs"]:
            groups[-1]["subs"].append({"sid": sid, "text": text, "subs": []})
        else:
            groups[-1]["subs"][-1]["subs"].append((sid, text))
    parts = ['<nav class="toc" aria-label="Содержание статьи">',
             '<p class="toc-title">Содержание</p><ul class="toc-list">']
    for n, g in enumerate(groups):
        parts.append('<li class="toc-group">')
        parts.append('<div class="toc-row"><a class="toc-top" href="#%s">%s</a>'
                     % (g["sid"], esc(g["text"])))
        if g["subs"]:
            parts.append('<button class="toc-toggle" type="button" aria-expanded="false" '
                         'aria-controls="toc-sub-%d" aria-label="Показать подразделы: %s">%s</button>'
                         % (n, esc(g["text"]), CHEVRON))
        parts.append("</div>")
        if g["subs"]:
            parts.append('<div class="toc-sub" id="toc-sub-%d"><ul>' % n)
            for m, s in enumerate(g["subs"]):
                if s["subs"]:
                    parts.append('<li class="toc-subgroup">')
                    parts.append('<div class="toc-subrow"><a href="#%s">%s</a>'
                                 % (s["sid"], esc(s["text"])))
                    parts.append('<button class="toc-subtoggle" type="button" aria-expanded="false" '
                                 'aria-controls="toc-subsub-%d-%d" aria-label="Показать пункты: %s">%s</button></div>'
                                 % (n, m, esc(s["text"]), CHEVRON))
                    parts.append('<div class="toc-subsub-wrap" id="toc-subsub-%d-%d">'
                                 '<ul class="toc-subsub">' % (n, m))
                    for sid, text in s["subs"]:
                        parts.append('<li><a href="#%s">%s</a></li>' % (sid, esc(text)))
                    parts.append("</ul></div></li>")
                else:
                    parts.append('<li><a href="#%s">%s</a></li>' % (s["sid"], esc(s["text"])))
            parts.append("</ul></div>")
        parts.append("</li>")
    parts.append("</ul></nav>")
    return "".join(parts)


def section_of(name):
    for g, names in NAV_GROUPS:
        if name in names:
            return g
    return "Начало"


def breadcrumb(pages, page):
    group = ""
    for g, names in NAV_GROUPS:
        if page.name in names:
            group = g
    crumbs = ['<nav class="crumbs" aria-label="Хлебные крошки"><ol>',
              '<li><a href="index.html">Главная</a></li>']
    if group and page.name != "index":
        crumbs.append("<li>%s</li>" % esc(group))
    if page.name != "index":
        crumbs.append('<li aria-current="page">%s</li>' % esc(page.meta.get("title", page.name)))
    crumbs.append("</ol></nav>")
    return "".join(crumbs)


TEMPLATE = """<!DOCTYPE html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{title} - Вики TALARIX MES</title>
<link rel="icon" href="data:image/png;base64,{logo_b64}">
<link rel="stylesheet" href="assets/style.css">
</head>
<body>
<a class="skip-link" href="#main">Перейти к содержимому</a>
<header class="topbar">
<button id="menu-btn" class="menu-btn" aria-expanded="false" aria-controls="sidebar">
<span class="menu-icon" aria-hidden="true"></span>Меню</button>
<a class="brand" href="index.html"><img src="data:image/png;base64,{logo_b64}" alt="" width="40" height="40">
<span class="brand-text">TALARIX MES <span class="brand-sub">База знаний</span></span></a>
<span class="section-label">{section}</span>
<div class="search-box" role="search">
<svg class="search-icon" viewBox="0 0 20 20" width="18" height="18" aria-hidden="true">
<circle cx="8.5" cy="8.5" r="5.5" fill="none" stroke="currentColor" stroke-width="1.6"/>
<path d="M12.8 12.8L17 17" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>
</svg>
<label class="visually-hidden" for="search-input">Поиск по базе знаний</label>
<input id="search-input" type="search" placeholder="Поиск по базе знаний"
 autocomplete="off" aria-controls="search-results" aria-expanded="false" role="combobox">
<div id="search-results" class="search-results" role="listbox" aria-label="Результаты поиска" hidden></div>
</div>
</header>
<div class="layout">
<nav class="module-rail" aria-label="Подсистемы">
<span class="module-label" aria-current="true">Маркировка</span>
</nav>
<div id="sidebar" class="sidebar">{nav}</div>
<div id="overlay" class="overlay" hidden></div>
<main id="main" class="main">
{crumbs}
<article>
<header class="intro">
<h1>{title}</h1>
<p class="lead">{summary}</p>
</header>
{content}
</article>
<footer class="page-footer">
<p>Внутренняя демонстрация для аналитиков и внедренцев.
Не является официальной документацией продукта.</p>
<p>Собрано {build_date}.</p>
</footer>
</main>
<aside class="toc-col">{toc}</aside>
</div>
<script src="search-index.js"></script>
<script src="assets/app.js"></script>
</body>
</html>
"""


def build():
    pages = load_pages()
    for page in pages.values():
        page.render()
    if os.path.exists(SITE):
        shutil.rmtree(SITE)
    os.makedirs(os.path.join(SITE, "assets"))
    with open(os.path.join(ASSETS, "logo.png"), "rb") as f:
        logo_b64 = base64.b64encode(f.read()).decode("ascii")
    for asset in ("style.css", "app.js"):
        shutil.copy(os.path.join(ASSETS, asset), os.path.join(SITE, "assets", asset))
    shutil.copytree(os.path.join(ASSETS, "screens"), os.path.join(SITE, "assets", "screens"))

    import datetime
    build_date = datetime.date.today().strftime("%d.%m.%Y")

    index = []
    for name, page in pages.items():
        summary = page.meta.get("summary", "")
        html_out = TEMPLATE.format(
            title=esc(page.meta.get("title", name)),
            logo_b64=logo_b64,
            nav=nav_html(pages, name),
            section=esc(section_of(name)),
            crumbs=breadcrumb(pages, page),
            summary=inline(summary),
            content=page.html,
            toc=toc_html(page),
            build_date=build_date,
        )
        with open(os.path.join(SITE, name + ".html"), "w", encoding="utf-8") as f:
            f.write(html_out)
        index.append({
            "page": name,
            "url": name + ".html",
            "title": page.meta.get("title", name),
            "summary": summary,
            "sections": [
                {"anchor": s["anchor"], "title": s["title"],
                 "text": " ".join(s["text"])}
                for s in page.sections
            ],
        })
    with open(os.path.join(SITE, "search-index.js"), "w", encoding="utf-8") as f:
        f.write("window.SEARCH_INDEX = ")
        json.dump(index, f, ensure_ascii=False)
        f.write(";\n")
    print("Собрано страниц: %d" % len(pages))
    print("Каталог: %s" % SITE)


if __name__ == "__main__":
    build()
