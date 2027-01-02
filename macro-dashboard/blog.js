/* NEO Blog: writing, review and reading pages. Loaded only when a blog page is opened.
   Posts are kept in the database (neo_posts); what each account may do is decided there, not here.
   Text is written in Markdown with LaTeX equations. It is turned into HTML in the reader's browser and cleaned
   (DOMPurify) before it is shown, so a post cannot carry scripts. */
(function () {
  "use strict";
  let ctx = null, libsReady = null;
  const BASE = "vendor/";
  const STATUS = { draft: "Draft", submitted: "Waiting for review", changes: "Changes asked for", published: "Published", withdrawn: "Withdrawn" };

  const addScript = (src) => new Promise((done, fail) => {
    const s = document.createElement("script"); s.src = src + "?v=1"; s.onload = done;
    s.onerror = () => fail(new Error("A part of this page could not be loaded. Check the connection and load the page again."));
    document.head.append(s);
  });
  function libs() {
    if (!libsReady) {
      const sheet = document.createElement("link"); sheet.rel = "stylesheet"; sheet.href = BASE + "katex/katex.min.css"; document.head.append(sheet);
      libsReady = Promise.all([addScript(BASE + "markdown-it.min.js"), addScript(BASE + "purify.min.js"), addScript(BASE + "katex/katex.min.js")])
        .then(() => addScript(BASE + "markdown-it-footnote.min.js")).catch((err) => { libsReady = null; throw err; });
    }
    return libsReady;
  }

  // ---------------------------------------------------------------- Markdown with equations, made safe
  const YOUTUBE = /^(?:https?:\/\/)?(?:www\.|m\.)?(?:youtube\.com\/(?:watch\?(?:[^ ]*&)?v=|embed\/|shorts\/|live\/)|youtu\.be\/)([A-Za-z0-9_-]{6,20})(?:[?&#][^ ]*)?$/;
  const videoId = (text) => { const t = String(text || "").trim(); const m = t.match(YOUTUBE); return m ? m[1] : /^[A-Za-z0-9_-]{11}$/.test(t) ? t : ""; };
  function toHTML(markdown, problems) {
    const kept = [];
    const keep = (kind, text) => { kept.push([kind, text]); return `\u0000K${kept.length - 1}\u0000`; };
    let text = String(markdown || "").replace(/\r\n?/g, "\n").replace(/\u0000/g, "");
    // code is set aside first, so that a $ inside code is not read as an equation
    text = text.replace(/(^|\n)(```|~~~)[^\n]*\n[\s\S]*?\n\2[ \t]*(?=\n|$)/g, (all) => keep("code", all)).replace(/`[^`\n]+`/g, (all) => keep("code", all));
    text = text.replace(/\$\$([\s\S]+?)\$\$/g, (all, tex) => keep("display", tex)).replace(/\\\[([\s\S]+?)\\\]/g, (all, tex) => keep("display", tex))
      .replace(/\\\(([\s\S]+?)\\\)/g, (all, tex) => keep("inline", tex))
      // $ … $ in a sentence: an equation if it has no space just inside the signs, or if it reads as one (a command, ^, _, =); "$5 and $10" stays money
      .replace(/(^|[^\\$\w])\$((?:\\.|[^$\\\n])+?)\$(?![\d$])/g, (all, before, tex) =>
        (tex.trim() && ((!/^\s|\s$/.test(tex)) || /[\\^_{}=<>+]/.test(tex)) ? before + keep("inline", tex) : all));
    // code goes back as Markdown; an equation becomes a word Markdown leaves alone
    text = text.replace(/\u0000K(\d+)\u0000/g, (all, n) => (kept[n][0] === "code" ? kept[n][1] : `NEOEQ${n}X`));
    const md = window.markdownit({ html: false, linkify: true, typographer: true, breaks: true }).use(window.markdownitFootnote);
    const dirty = md.render(text);
    const clean = window.DOMPurify.sanitize(dirty, {
      ALLOWED_TAGS: ["p", "br", "hr", "h2", "h3", "h4", "h5", "strong", "em", "s", "del", "sub", "sup", "blockquote", "ul", "ol", "li", "a", "img", "code", "pre", "table", "thead", "tbody", "tr", "th", "td", "section", "span", "div"],
      ALLOWED_ATTR: ["href", "src", "alt", "title", "id", "class", "colspan", "rowspan", "start", "style"],
      ALLOWED_URI_REGEXP: /^(?:https?:|mailto:|#)/i, FORBID_ATTR: ["srcset"],
    });
    const box = document.createElement("div");
    box.innerHTML = clean;
    for (const node of box.querySelectorAll("[style]")) { const align = /text-align:\s*(left|right|center)/.exec(node.getAttribute("style") || ""); node.removeAttribute("style"); if (align) node.classList.add("ta-" + align[1]); }
    for (const h of box.querySelectorAll("h1")) h.outerHTML = `<h2>${h.innerHTML}</h2>`;
    for (const a of box.querySelectorAll("a[href]")) if (/^https?:/i.test(a.getAttribute("href"))) { a.target = "_blank"; a.rel = "noopener nofollow"; }
    for (const img of box.querySelectorAll("img")) {
      if (!/^https:\/\//i.test(img.getAttribute("src") || "")) { img.remove(); continue; }
      img.loading = "lazy"; img.decoding = "async";
      const caption = img.getAttribute("title"), holder = img.parentElement;
      if (holder && holder.tagName === "P" && holder.childNodes.length === 1) {
        const figure = document.createElement("figure"); img.removeAttribute("title"); figure.append(img);
        if (caption) { const cap = document.createElement("figcaption"); cap.textContent = caption; figure.append(cap); }
        holder.replaceWith(figure);
      }
    }
    for (const p of box.querySelectorAll("p")) {                   // a paragraph that is only a YouTube address becomes the video
      const id = p.children.length <= 1 && videoId(p.textContent);
      if (id && YOUTUBE.test(p.textContent.trim())) p.replaceWith(video(id));
    }
    const walk = document.createTreeWalker(box, NodeFilter.SHOW_TEXT), texts = [];
    while (walk.nextNode()) if (/NEOEQ\d+X/.test(walk.currentNode.nodeValue) && !walk.currentNode.parentElement.closest("code, pre")) texts.push(walk.currentNode);
    for (const node of texts) {
      const frag = document.createDocumentFragment();
      node.nodeValue.split(/(NEOEQ\d+X)/).forEach((part) => {
        const m = /^NEOEQ(\d+)X$/.exec(part);
        if (!m || !kept[m[1]]) { if (part) frag.append(part); return; }
        const [kind, tex] = kept[m[1]], span = document.createElement(kind === "display" ? "div" : "span");
        span.className = kind === "display" ? "eq" : "eq-in";
        const options = { displayMode: kind === "display", strict: "ignore", trust: false, maxExpand: 300, maxSize: 20, output: "htmlAndMathml" };
        try { window.katex.render(tex.trim(), span, { ...options, throwOnError: true }); }
        catch (e) {                                              // drawn as far as it can be, in red, and named under the preview
          if (problems) problems.push(`${tex.trim().slice(0, 40)}: ${String(e.message || e).replace(/^KaTeX parse error:\s*/, "").replace(/\s+at position[\s\S]*$/, "")}`);
          try { window.katex.render(tex.trim(), span, { ...options, throwOnError: false }); } catch (e2) { span.textContent = tex; }
          span.classList.add("eq-bad");
        }
        frag.append(span);
      });
      node.replaceWith(frag);
    }
    for (const eq of box.querySelectorAll("p > div.eq:only-child")) eq.parentElement.replaceWith(eq);
    return box;
  }
  function video(id) {
    const { el } = ctx;
    const frame = el("div", { class: "video" }, el("button", { type: "button", class: "video-play", "aria-label": "Play the video (it is shown from YouTube)" },
      el("img", { src: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`, alt: "", loading: "lazy" }), el("span", { text: "Play the video" }), el("small", { text: "Shown from YouTube" })));
    frame.firstChild.addEventListener("click", () => {
      const player = document.createElement("iframe");
      player.src = `https://www.youtube-nocookie.com/embed/${id}?autoplay=1&rel=0`; player.title = "Video"; player.allow = "accelerometer; autoplay; encrypted-media; picture-in-picture; fullscreen"; player.allowFullscreen = true;
      frame.replaceChildren(player);
    });
    return frame;
  }
  const words = (text) => (String(text || "").replace(/\$\$[\s\S]*?\$\$|`[^`]*`/g, " ").match(/[\p{L}\p{N}]+/gu) || []).length;
  const minutes = (text) => Math.max(1, Math.round(words(text) / 220));
  const slugOf = (title) => String(title || "").toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80);

  // ---------------------------------------------------------------- the database
  const table = (query, options) => ctx.rest(`/rest/v1/neo_posts${query}`, options);
  const FIELDS = "id,slug,kind,title,summary,body,cover_url,tags,lang,series,episode,video_id,status,author_id,author_name,review_note,submitted_at,published_at,updated_at,created_at";
  const LIST = "id,slug,kind,title,summary,status,author_name,author_id,series,episode,submitted_at,published_at,updated_at";
  async function state() {
    const { store, rpc } = ctx;
    if (!store.session) return { role: null };
    if (!store.blog || store.blogFor !== store.session.user.id) { store.blog = await rpc("neo_blog_state"); store.blogFor = store.session.user.id; }
    return store.blog || { role: null };
  }
  async function upload(file) {
    const { API, KEY, store } = ctx;
    if (!/^image\/(png|jpeg|webp|gif)$/.test(file.type)) throw new Error("The image must be a PNG, JPEG, WebP or GIF file.");
    if (file.size > 5 * 1024 * 1024) throw new Error("The image is larger than 5 MB. Save it smaller and try again.");
    const now = new Date(), name = file.name.toLowerCase().replace(/\.[a-z0-9]+$/, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "image";
    const ext = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif" }[file.type];
    const path = `${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, "0")}/${Math.random().toString(36).slice(2, 10)}-${name}.${ext}`;
    const answer = await fetch(`${API}/storage/v1/object/neo-blog/${path}`, { method: "POST", headers: { apikey: KEY, Authorization: `Bearer ${store.session.access_token}`, "Content-Type": file.type, "x-upsert": "false" }, body: file });
    if (!answer.ok) { let said = ""; try { said = (await answer.json()).message || ""; } catch (e) { /* no message */ } throw new Error(`The image was not stored. ${said || `The store answered ${answer.status}.`}`); }
    return `${API}/storage/v1/object/public/neo-blog/${path}`;
  }

  // ---------------------------------------------------------------- pages
  const head = (title, lead, ...actions) => ctx.el("div", { class: "page-head blog-head" }, ctx.el("div", {}, ctx.el("h1", { text: title }), lead ? ctx.el("p", { class: "lead", text: lead }) : null), actions.length ? ctx.el("div", { class: "blog-actions" }, actions) : null);
  const chip = (status) => ctx.el("span", { class: `post-status s-${status}`, text: STATUS[status] || status });
  const go = (hash) => { location.hash = hash; };
  const byline = (p) => [p.author_name, p.published_at ? ctx.fullDay(p.published_at.slice(0, 10)) : "", p.kind === "vlog" && p.series ? `${p.series}${p.episode ? `, episode ${p.episode}` : ""}` : ""].filter(Boolean).join(" · ");

  function card(p) {
    const { el } = ctx;
    return el("a", { class: "post-card", href: `#/blog/${p.slug}` },
      p.cover_url ? el("img", { src: p.cover_url, alt: "", loading: "lazy" }) : p.kind === "vlog" && p.video_id ? el("img", { src: `https://i.ytimg.com/vi/${p.video_id}/hqdefault.jpg`, alt: "", loading: "lazy" }) : null,
      el("div", {}, el("span", { class: "post-kind", text: p.kind === "vlog" ? "Vlog" : "Article" }), el("h2", { text: p.title }), p.summary ? el("p", { text: p.summary }) : null,
        el("small", { text: byline(p) })));
  }

  async function home(host, me) {
    const { el, put, rpc, fmt, reason } = ctx;
    const staff = !!me.role, editor = me.role === "admin" || me.role === "editor";
    const list = el("div", {}), desk = el("div", {});
    put(host, head("NEO Blog", "Articles and the vlog series of the Nepal Economic Observatory.", staff ? el("a", { class: "btn primary", href: "#/blog/write", text: "Write a post" }) : null),
      staff ? el("div", { class: "msg warn", text: me.public_open ? "NEO Blog is open to readers." : "NEO Blog is being tested: only its staff can see these pages. Visitors are shown nothing." }) : null,
      desk, el("h2", { class: "blog-sub", text: "Published" }), list);
    put(list, el("div", { class: "empty", text: "Reading the posts…" }));
    rpc("neo_blog_published", {}).then((posts) => {
      if (!host.isConnected) return;
      const series = [...new Set(posts.filter((p) => p.kind === "vlog" && p.series).map((p) => p.series))];
      put(list, posts.length ? el("div", { class: "post-grid" }, posts.map(card)) : el("div", { class: "empty", text: "Nothing is published yet." }),
        series.length ? el("p", { class: "note", text: `Vlog series: ${series.join(", ")}.` }) : null);
    }).catch((err) => put(list, el("div", { class: "msg error", text: `The posts could not be read. ${reason(err)}` })));
    if (!staff) return;
    put(desk, el("div", { class: "empty", text: "Reading your desk…" }));
    try {
      const rows = await table(`?select=${LIST}&status=neq.published&order=updated_at.desc&limit=200`);
      if (!host.isConnected) return;
      const mine = ctx.store.session.user.id, queue = rows.filter((r) => r.status === "submitted"), rest = rows.filter((r) => r.status !== "submitted");
      const line = (r) => el("tr", {}, el("td", {}, el("a", { href: `#/blog/write/${r.id}`, text: r.title }), el("div", { class: "sub", text: `${r.kind === "vlog" ? "Vlog" : "Article"} by ${r.author_name}` })), el("td", {}, chip(r.status)),
        el("td", { class: "when", text: ctx.nepalStamp(r.updated_at).replace(" Nepal time", "") }));
      const block = (title, items, empty) => el("div", { class: "card flush blog-desk" }, el("h3", { text: `${title} (${fmt(items.length, 0)})` }),
        items.length ? el("div", { class: "table-wrap", style: "max-height:none" }, el("table", { class: "flat" }, el("tbody", {}, items.map(line)))) : el("div", { class: "empty", text: empty }));
      put(desk, editor ? block("Waiting for review", queue, "Nothing is waiting for review.") : null,
        block(editor ? "Drafts and other posts" : "Your posts", editor ? rest : rows.filter((r) => r.author_id === mine), "No drafts yet. “Write a post” starts one."),
        me.role === "admin" ? settings(me) : null);
    } catch (err) { put(desk, el("div", { class: "msg error", text: `Your desk could not be read. ${reason(err)}` })); }
  }

  function settings(me) {
    const { el, put, rpc, rest, reason, store } = ctx;
    const box = el("details", { class: "card method" }, el("summary", { text: "Who can use NEO Blog" })), inner = el("div", {});
    box.append(inner);
    const draw = async () => {
      put(inner, el("div", { class: "empty", text: "Reading…" }));
      try {
        const members = await rest("/rest/v1/observatory_members?select=user_id,name,email,active,blog_role&order=name");
        const open = el("button", { type: "button", class: "btn", text: me.staff_open ? "Close it to authors and editors" : "Open it to authors and editors" });
        open.onclick = async () => { open.disabled = true; try { store.blog = await rpc("neo_blog_set_open", { p_staff: !me.staff_open, p_public: null }); Object.assign(me, store.blog); draw(); } catch (err) { open.disabled = false; alert(reason(err)); } };
        put(inner, el("p", { class: "note", text: me.staff_open ? "Authors and editors named below can sign in and use NEO Blog. Readers still cannot see it." : "Only administrators can use NEO Blog now. Name the authors and editors below, then open it to them when you are ready. Opening it to readers is a separate step, made at release." }),
          open,
          members.length ? el("div", { class: "table-wrap", style: "max-height:none;margin-top:10px" }, el("table", { class: "flat" }, el("thead", {}, el("tr", {}, el("th", { text: "Contributor" }), el("th", { text: "Part in NEO Blog" }))),
            el("tbody", {}, members.map((m) => {
              const pick = el("select", { class: "input", "aria-label": `Part of ${m.name || m.email}` }, [["", "None"], ["author", "Author: writes and submits"], ["editor", "Editor: reviews and publishes"]].map(([v, t]) => el("option", { value: v, text: t, selected: (m.blog_role || "") === v ? "" : null })));
              pick.onchange = async () => { pick.disabled = true; try { await rpc("neo_blog_set_role", { p_user: m.user_id, p_role: pick.value || null }); } catch (err) { alert(reason(err)); } pick.disabled = false; };
              return el("tr", {}, el("td", {}, m.name || m.email, el("div", { class: "sub", text: m.email + (m.active ? "" : " (not active)") })), el("td", {}, pick));
            })))) : el("p", { class: "note", text: "There are no contributors yet. Add a person on the Administrator page, under Contributors, and then give them a part here." }));
      } catch (err) { put(inner, el("div", { class: "msg error", text: reason(err) })); }
    };
    box.addEventListener("toggle", () => { if (box.open && !inner.childElementCount) draw(); });
    return box;
  }

  async function post(host, slug) {
    const { el, put, rpc, reason } = ctx;
    put(host, el("div", { class: "empty", text: "Reading the post…" }));
    try {
      const [found] = await Promise.all([rpc("neo_blog_published", { p_slug: slug }), libs()]);
      if (!host.isConnected) return;
      const p = (found || [])[0];
      if (!p) { put(host, head("NEO Blog"), el("div", { class: "empty", text: "There is no published post at this address." }), el("p", {}, el("a", { href: "#/blog", text: "All posts" }))); return; }
      document.title = `${p.title} | NEO Blog`;
      put(host, article(p), el("p", { class: "blog-back" }, el("a", { href: "#/blog", text: "All posts" })));
    } catch (err) { put(host, el("div", { class: "msg error", text: `The post could not be read. ${reason(err)}` })); }
  }
  function article(p, problems) {
    const { el } = ctx;
    const body = toHTML(p.body, problems); body.className = "post-body";
    return el("article", { class: "post", lang: p.lang === "ne" ? "ne" : "en" },
      el("header", {}, el("span", { class: "post-kind", text: p.kind === "vlog" ? "Vlog" : "Article" }), el("h1", { text: p.title || "Untitled" }), p.summary ? el("p", { class: "post-summary", text: p.summary }) : null,
        el("p", { class: "post-by", text: [byline(p), p.body ? `${minutes(p.body)} min read` : ""].filter(Boolean).join(" · ") })),
      p.kind === "vlog" && p.video_id ? video(p.video_id) : p.cover_url ? el("img", { class: "post-cover", src: p.cover_url, alt: "" }) : null,
      body,
      (p.tags || []).length ? el("p", { class: "post-tags" }, p.tags.map((t) => el("span", { text: t }))) : null);
  }

  async function write(host, id, me) {
    const { el, put, reason, store } = ctx;
    if (!me.role) { put(host, head("NEO Blog"), el("div", { class: "msg warn", text: "Writing is for the blog's authors and editors." })); return; }
    put(host, el("div", { class: "empty", text: "Opening the editor…" }));
    let p;
    try {
      const [rows] = await Promise.all([id ? table(`?select=${FIELDS}&id=eq.${encodeURIComponent(id)}`) : Promise.resolve([null]), libs()]);
      p = rows[0] || (id ? null : { kind: "article", title: "", summary: "", body: "", tags: [], lang: "en", status: "draft", slug: "", author_name: "" });
    } catch (err) { put(host, el("div", { class: "msg error", text: `The editor could not be opened. ${reason(err)}` })); return; }
    if (!host.isConnected) return;
    if (!p) { put(host, head("NEO Blog"), el("div", { class: "empty", text: "This post was not found, or it is not yours to open." })); return; }
    const editor = me.role === "admin" || me.role === "editor", own = !p.id || p.author_id === store.session.user.id;
    const locked = !editor && !["draft", "changes"].includes(p.status);
    let dirty = false, saving = false, slugTyped = !!p.slug, timer = null;

    const field = (label, control, hint) => el("label", { class: "field" }, el("span", { text: label }), control, hint ? el("small", { text: hint }) : null);
    const input = (value, attrs = {}) => el("input", { class: "input", type: "text", value: value || "", ...attrs });
    const title = input(p.title, { maxlength: "200", placeholder: "Title of the post" }), slug = input(p.slug, { maxlength: "90", placeholder: "address-of-the-post" });
    const summary = el("textarea", { class: "input", rows: "2", maxlength: "500", placeholder: "One or two sentences shown under the title and in lists" }); summary.value = p.summary || "";
    const kind = el("select", { class: "input" }, [["article", "Article"], ["vlog", "Vlog episode"]].map(([v, t]) => el("option", { value: v, text: t, selected: p.kind === v ? "" : null })));
    const lang = el("select", { class: "input" }, [["en", "English"], ["ne", "Nepali"]].map(([v, t]) => el("option", { value: v, text: t, selected: p.lang === v ? "" : null })));
    const tags = input((p.tags || []).join(", "), { placeholder: "inflation, monetary policy" }), author = input(p.author_name, { maxlength: "120" });
    const cover = input(p.cover_url, { placeholder: "https://… or upload", inputmode: "url" }), series = input(p.series, { maxlength: "120", placeholder: "Name of the series" });
    const episode = input(p.episode, { type: "number", min: "1", max: "9999" }), clip = input(p.video_id, { placeholder: "YouTube address or video id" });
    const body = el("textarea", { class: "input post-source", spellcheck: "true", placeholder: "Write here in Markdown. Equations go between $ signs: $\\pi_t = \\alpha + \\beta \\pi^{IN}_t$" }); body.value = p.body || "";
    const preview = el("div", { class: "post-preview" }), note = el("span", { class: "note", "aria-live": "polite" }), count = el("span", { class: "note" });
    const trouble = el("div", { class: "eq-trouble", "aria-live": "polite" });
    const vlogFields = el("div", { class: "field-row" }, field("Series", series), field("Episode", episode), field("Video", clip, "The video stays on YouTube; only its address is kept."));
    const picker = el("input", { type: "file", accept: "image/png,image/jpeg,image/webp,image/gif", hidden: "" });

    const read = () => ({ title: title.value.trim(), slug: slug.value.trim(), summary: summary.value.trim(), body: body.value, kind: kind.value, lang: lang.value,
      tags: tags.value.split(",").map((t) => t.trim()).filter(Boolean).slice(0, 12), cover_url: cover.value.trim() || null,
      series: kind.value === "vlog" ? series.value.trim() || null : null, episode: kind.value === "vlog" && episode.value ? Number(episode.value) : null,
      video_id: kind.value === "vlog" ? videoId(clip.value) || null : null, ...(editor && author.value.trim() ? { author_name: author.value.trim() } : {}) });
    const show = () => {
      const now = read();
      vlogFields.hidden = now.kind !== "vlog";
      const problems = [];
      preview.replaceChildren(article({ ...p, ...now, author_name: author.value.trim() || p.author_name || "You", published_at: p.published_at }, problems));
      if (!now.body.trim() && !(now.kind === "vlog" && now.video_id)) preview.append(el("p", { class: "preview-hint", text: "Your post appears here as you write. Use the buttons above the text for headings, links, images, tables and equations." }));
      put(trouble, problems.length ? el("div", { class: "msg warn" }, problems.length === 1 ? "An equation has a mistake: " : `${problems.length} equations have mistakes: `,
        problems.slice(0, 3).map((t, i) => el("code", { text: (i ? "  ·  " : "") + t }))) : null);
      count.textContent = `${ctx.fmt(words(now.body), 0)} words, about ${minutes(now.body)} min to read`;
    };
    let waitShow = null;
    const changed = () => { dirty = true; note.textContent = "Not saved yet"; clearTimeout(waitShow); waitShow = setTimeout(show, 250); clearTimeout(timer); if (p.id && !locked) timer = setTimeout(() => save(true), 20000); };
    const check = (now) => (now.title.length < 3 ? "Give the post a title." : !/^[a-z0-9][a-z0-9-]{2,90}$/.test(now.slug) ? "The address needs at least three small letters, figures or hyphens." : clip.value.trim() && now.kind === "vlog" && !now.video_id ? "The video address is not a YouTube address." : "");
    async function save(quiet, extra) {
      if (saving) return false;
      const now = { ...read(), ...(extra || {}) }, wrong = check(now);
      if (wrong) { if (!quiet) note.textContent = wrong; return false; }
      saving = true; note.textContent = "Saving…";
      try {
        const sent = p.id ? await table(`?id=eq.${p.id}&select=${FIELDS}`, { method: "PATCH", headers: { Prefer: "return=representation" }, body: JSON.stringify(now) })
          : await table(`?select=${FIELDS}`, { method: "POST", headers: { Prefer: "return=representation" }, body: JSON.stringify(now) });
        if (!sent || !sent[0]) throw new Error("The post was not saved: the database did not accept the change.");
        const fresh = !p.id; p = sent[0]; dirty = false; if (!author.value) author.value = p.author_name || ""; note.textContent = `Saved ${new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
        if (fresh) history.replaceState(null, "", `#/blog/write/${p.id}`);
        return true;
      } catch (err) {
        const said = reason(err);
        note.textContent = /duplicate|unique/i.test(said) ? "Another post already has this address. Change the address and save again." : `Not saved. ${said}`;
        return false;
      } finally { saving = false; }
    }
    const move = async (status, extra, done) => { if (await save(false, { status, ...(extra || {}) })) { ctx.store.blogDesk = null; if (done) done(); else draw(); } };

    const wrap = (before, after, sample) => {
      const a = body.selectionStart, b = body.selectionEnd, picked = body.value.slice(a, b) || sample || "";
      body.setRangeText(before + picked + after, a, b, "select"); body.selectionStart = a + before.length; body.selectionEnd = a + before.length + picked.length; body.focus(); changed();
    };
    const line = (prefix, sample) => { const a = body.value.lastIndexOf("\n", body.selectionStart - 1) + 1; body.setRangeText(prefix, a, a, "end"); if (!body.value.slice(a + prefix.length).trim() && sample) body.setRangeText(sample, a + prefix.length, a + prefix.length, "select"); body.focus(); changed(); };
    const block = (text) => { const a = body.selectionStart, lead = a && body.value[a - 1] !== "\n" ? "\n\n" : a && body.value[a - 2] !== "\n" ? "\n" : ""; body.setRangeText(`${lead}${text}\n\n`, a, body.selectionEnd, "end"); body.focus(); changed(); };
    const tools = [["B", "Bold", () => wrap("**", "**", "bold text")], ["I", "Italic", () => wrap("*", "*", "italic text")], ["H2", "Heading", () => line("## ", "Heading")], ["H3", "Smaller heading", () => line("### ", "Heading")],
      ["Link", "Link", () => { const url = prompt("Address of the page to link to", "https://"); if (url && /^https?:\/\//i.test(url)) wrap("[", `](${url})`, "link text"); }],
      ["Image", "Upload an image", () => { picker.dataset.to = "body"; picker.click(); }], ["Quote", "Quotation", () => line("> ", "Quoted text")], ["List", "Bulleted list", () => line("- ", "First point")],
      ["1.", "Numbered list", () => line("1. ", "First step")], ["Table", "Table", () => block("| Indicator | 2082/83 | 2083/84 |\n| --- | ---: | ---: |\n| Inflation (%) | 4.1 | 3.9 |")],
      ["Code", "Code", () => wrap("`", "`", "code")], ["x²", "Equation inside a sentence", () => wrap("$", "$", "\\beta_1")], ["∑", "Equation on its own line", () => block("$$\ny_t = \\alpha + \\beta x_t + \\varepsilon_t\n$$")],
      ["Note", "Footnote", () => { const n = (body.value.match(/\[\^\d+\]:/g) || []).length + 1; wrap("", `[^${n}]`, ""); body.value = `${body.value.replace(/\s+$/, "")}\n\n[^${n}]: Text of the note.\n`; changed(); }],
      ["Video", "YouTube video", () => { const url = prompt("Address of the YouTube video", "https://www.youtube.com/watch?v="); if (videoId(url)) block(`https://www.youtube.com/watch?v=${videoId(url)}`); }]];
    // Symbols: put into the equation the cursor is in, or wrapped in $ … $ when it is in plain text
    const inEquation = () => { const a = body.selectionStart, from = Math.max(body.value.lastIndexOf("\n\n", a - 1), 0); return ((body.value.slice(from, a).match(/(?<!\\)\$/g) || []).length % 2) === 1; };
    const symbol = (tex) => { const a = body.selectionStart, b = body.selectionEnd, inside = inEquation(), text = inside ? tex : `$${tex}$`;
      body.setRangeText(text, a, b, "end"); const hole = text.indexOf("{}"); if (hole >= 0) body.selectionStart = body.selectionEnd = a + hole + 1; body.focus(); changed(); };
    const SYMBOLS = [["α", "\\alpha"], ["β", "\\beta"], ["γ", "\\gamma"], ["δ", "\\delta"], ["ε", "\\varepsilon"], ["θ", "\\theta"], ["λ", "\\lambda"], ["μ", "\\mu"], ["π", "\\pi"], ["ρ", "\\rho"], ["σ", "\\sigma"], ["τ", "\\tau"], ["φ", "\\phi"], ["ω", "\\omega"],
      ["Δ", "\\Delta"], ["Σ", "\\Sigma"], ["Ω", "\\Omega"], ["≤", "\\le"], ["≥", "\\ge"], ["≠", "\\ne"], ["≈", "\\approx"], ["×", "\\times"], ["±", "\\pm"], ["∞", "\\infty"], ["→", "\\to"], ["∂", "\\partial"],
      ["xₜ", "_{}", "Subscript"], ["x²", "^{}", "Superscript"], ["a/b", "\\frac{}{}", "Fraction"], ["√", "\\sqrt{}", "Square root"], ["∑", "\\sum_{i=1}^{n}", "Sum"], ["∫", "\\int_{a}^{b}", "Integral"], ["x̂", "\\hat{}", "Hat"], ["x̄", "\\bar{}", "Bar"], ["log", "\\log", "Logarithm"], ["E[·]", "\\mathbb{E}[]", "Expectation"]];
    const symbols = el("div", { class: "blog-tools symbols", hidden: "", role: "toolbar", "aria-label": "Symbols for equations" }, SYMBOLS.map(([label, tex, name_]) => el("button", { type: "button", class: "tool", title: name_ || tex.replace(/\\\\/g, "\\"), "aria-label": name_ || label, text: label, onclick: () => symbol(tex.replace(/\\\\/g, "\\")) })));
    tools.push(["Symbols ▾", "Greek letters and other symbols for equations", () => { symbols.hidden = !symbols.hidden; }]);
    const storeImage = async (file, to) => {
      note.textContent = "Storing the image…";
      try {
        const url = await upload(file);
        if (to === "cover") { cover.value = url; changed(); }
        else { const caption = prompt("Caption under the image (may be left empty)", "") || ""; block(`![${file.name.replace(/\.[a-z0-9]+$/i, "").replace(/[\[\]]/g, "")}](${url}${caption ? ` "${caption.replace(/"/g, "'")}"` : ""})`); }
        note.textContent = "Image stored";
      } catch (err) { note.textContent = err.message; }
    };
    picker.onchange = () => { const file = picker.files[0]; picker.value = ""; if (file) storeImage(file, picker.dataset.to); };
    // an image pasted or dropped on the text is stored and placed where the cursor is
    const pictureIn = (list) => [...(list || [])].find((f) => /^image\//.test(f.type));
    body.addEventListener("paste", (e) => { const file = pictureIn(e.clipboardData && e.clipboardData.files); if (file && !locked) { e.preventDefault(); storeImage(file, "body"); } });
    body.addEventListener("dragover", (e) => { if (e.dataTransfer && [...e.dataTransfer.types].includes("Files")) e.preventDefault(); });
    body.addEventListener("drop", (e) => { const file = pictureIn(e.dataTransfer && e.dataTransfer.files); if (file && !locked) { e.preventDefault(); storeImage(file, "body"); } });
    // Enter in a list or a quotation starts the next item; Enter on an empty item ends the list
    body.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey || e.isComposing || body.selectionStart !== body.selectionEnd) return;
      const at = body.selectionStart, start = body.value.lastIndexOf("\n", at - 1) + 1, m = /^(\s*)(?:([-*+])|(\d+)\.|(>))\s?(.*)$/.exec(body.value.slice(start, at));
      if (!m) return;
      e.preventDefault();
      if (!m[5].trim()) { body.setRangeText("", start, at, "end"); changed(); return; }
      body.setRangeText(`\n${m[1]}${m[2] ? m[2] + " " : m[3] ? `${+m[3] + 1}. ` : "> "}`, at, at, "end"); changed();
    });
    // the preview follows the place being written
    body.addEventListener("scroll", () => { const room = body.scrollHeight - body.clientHeight; if (room > 0) preview.scrollTop = (body.scrollTop / room) * (preview.scrollHeight - preview.clientHeight); });
    let view = window.matchMedia("(max-width: 900px)").matches ? "write" : "both";
    const panes = el("div", { class: "blog-write" });
    const views = el("div", { class: "seg blog-views", role: "group", "aria-label": "What the editor shows" }, [["write", "Write"], ["both", "Side by side"], ["preview", "Preview"]].map(([key, label]) =>
      el("button", { type: "button", "data-view": key, text: label, onclick: () => { view = key; setView(); } })));
    const setView = () => { panes.dataset.view = view; for (const b of views.children) b.setAttribute("aria-pressed", String(b.dataset.view === view)); if (view !== "write") show(); };

    const draw = () => {
      const st = p.status, canEdit = !locked;
      const buttons = [];
      if (canEdit) buttons.push(el("button", { type: "button", class: "btn", text: p.id ? "Save" : "Save draft", onclick: () => save(false) }));
      if (p.id && ["draft", "changes"].includes(st) && !editor) buttons.push(el("button", { type: "button", class: "btn primary", text: "Submit for review", onclick: () => move("submitted") }));
      if (p.id && st === "submitted" && !editor && own) buttons.push(el("button", { type: "button", class: "btn", text: "Take back to draft", onclick: () => move("draft") }));
      if (editor && st !== "published") buttons.push(el("button", { type: "button", class: "btn primary", text: "Publish", onclick: () => { if (confirm(me.public_open ? "Publish this post for readers?" : "Publish this post? While NEO Blog is being tested only its staff will see it.")) move("published"); } }));
      if (editor && st === "submitted") buttons.push(el("button", { type: "button", class: "btn", text: "Ask for changes", onclick: () => { const why = prompt("What should the author change?", p.review_note || ""); if (why !== null) move("changes", { review_note: why.trim().slice(0, 2000) || null }); } }));
      if (editor && st === "published") buttons.push(el("button", { type: "button", class: "btn", text: "Withdraw", onclick: () => { if (confirm("Take this post off the blog? It can be published again.")) move("withdrawn"); } }));
      if (p.id && st === "published") buttons.push(el("a", { class: "btn", href: `#/blog/${p.slug}`, text: "Open the post" }));
      if (p.id && (me.role === "admin" || (own && st === "draft"))) buttons.push(el("button", { type: "button", class: "btn quiet", text: "Delete", onclick: async () => {
        if (!confirm("Delete this post and its saved versions? This cannot be undone.")) return;
        try { await table(`?id=eq.${p.id}`, { method: "DELETE" }); dirty = false; go("#/blog"); } catch (err) { note.textContent = reason(err); } } }));
      for (const control of [title, slug, summary, kind, lang, tags, cover, series, episode, clip, body]) control.disabled = !canEdit;
      author.disabled = !editor;
      put(host, head(p.id ? "Edit the post" : "Write a post", null, el("a", { class: "btn quiet", href: "#/blog", text: "Back to NEO Blog" })),
        el("div", { class: "blog-bar" }, chip(st), ...buttons, note),
        p.review_note && st === "changes" ? el("div", { class: "msg warn", text: `The editor asks: ${p.review_note}` }) : null,
        locked ? el("div", { class: "msg info", text: st === "submitted" ? "This post is with the editors. Take it back to draft to change it." : "This post is published; an editor can change or withdraw it." }) : null,
        el("div", { class: "card blog-form" }, field("Title", title), el("div", { class: "field-row" }, field("Address", slug, "Becomes the post's link: …/#/blog/address"), field("Kind", kind), field("Language", lang)),
          field("Summary", summary), el("div", { class: "field-row" }, field("Tags", tags, "Separated by commas"), field("Author line", author, editor ? "As it is shown to readers" : "Set by the editors"),
            field("Cover image", el("div", { class: "cover-pick" }, cover, el("button", { type: "button", class: "btn", text: "Upload", disabled: canEdit ? null : "", onclick: () => { picker.dataset.to = "cover"; picker.click(); } })))),
          vlogFields),
        views,
        (put(panes, el("div", { class: "blog-pane source" }, el("div", { class: "blog-tools", role: "toolbar", "aria-label": "Formatting" }, tools.map(([label, title_, run]) => el("button", { type: "button", class: "tool", title: title_, "aria-label": title_, text: label, disabled: canEdit ? null : "", onclick: run }))), symbols, body, count),
          el("div", { class: "blog-pane shown" }, el("div", { class: "blog-tools plain", text: "Preview: what a reader will see" }), trouble, preview)), panes),
        p.id ? versions() : null, picker);
      setView();
      show();
    };
    const versions = () => {
      const box = el("details", { class: "card method" }, el("summary", { text: "Saved versions" })), inner = el("div", {});
      box.append(inner);
      box.addEventListener("toggle", async () => {
        if (!box.open) return;
        put(inner, el("div", { class: "empty", text: "Reading…" }));
        try {
          const rows = await ctx.rest(`/rest/v1/neo_post_versions?select=id,saved_at,saved_by_email,status,title,body&post_id=eq.${p.id}&order=saved_at.desc&limit=30`);
          put(inner, rows.length ? el("div", { class: "table-wrap", style: "max-height:none" }, el("table", { class: "flat" }, el("tbody", {}, rows.map((v) => el("tr", {}, el("td", { class: "when", text: ctx.nepalStamp(v.saved_at).replace(" Nepal time", "") }), el("td", {}, v.saved_by_email || ""), el("td", {}, chip(v.status)),
            el("td", { class: "num", text: `${ctx.fmt(words(v.body), 0)} words` }), el("td", {}, locked ? null : el("button", { type: "button", class: "btn quiet", text: "Put this text back", onclick: () => { if (confirm("Replace the text in the editor with this version? Nothing is saved until you press Save.")) { title.value = v.title; body.value = v.body; changed(); window.scrollTo(0, 0); } } }))))))) : el("div", { class: "empty", text: "No versions yet." }));
        } catch (err) { put(inner, el("div", { class: "msg error", text: reason(err) })); }
      });
      return box;
    };
    title.addEventListener("input", () => { if (!slugTyped && !p.id) slug.value = slugOf(title.value); changed(); });
    slug.addEventListener("input", () => { slugTyped = true; slug.value = slug.value.toLowerCase().replace(/[^a-z0-9-]+/g, "-"); changed(); });
    for (const control of [summary, kind, lang, tags, cover, series, episode, clip, author, body]) control.addEventListener("input", changed);
    body.addEventListener("keydown", (e) => { if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey) { const k = e.key.toLowerCase(); if (k === "b") { e.preventDefault(); tools[0][2](); } else if (k === "i") { e.preventDefault(); tools[1][2](); } else if (k === "s") { e.preventDefault(); save(false); } } });
    const leaving = (e) => { if (dirty && host.isConnected) { e.preventDefault(); e.returnValue = ""; } };
    window.addEventListener("beforeunload", leaving);
    const watch = new MutationObserver(() => { if (!body.isConnected) { watch.disconnect(); clearTimeout(timer); window.removeEventListener("beforeunload", leaving); } });
    watch.observe(host, { childList: true });
    draw();
  }

  window.NEOBlog = {
    /** path: "blog", "blog/write", "blog/write/<id>" or "blog/<slug>". */
    async render(path, context) {
      ctx = context;
      const { el, put, store } = ctx, host = document.querySelector("#page"), parts = path.split("/").slice(1);
      document.title = "NEO Blog | Nepal Economic Observatory";
      put(host, el("div", { class: "empty", text: "Opening NEO Blog…" }));
      let me = { role: null, public_open: false };
      try { me = await state(); } catch (err) { /* signed out, or the database did not answer: treated as a visitor */ }
      if (!host.isConnected || location.hash.replace(/^#\/?/, "").split("?")[0] !== path) return;
      if (!me.role && !me.public_open) {
        put(host, head("NEO Blog"), el("div", { class: "msg info", text: store.session ? "NEO Blog is being tested and is not open to this account yet." : "NEO Blog is being tested and is not open yet." }));
        return;
      }
      if (parts[0] === "write") return write(host, parts[1] || "", me);
      if (parts[0]) return post(host, decodeURIComponent(parts[0]));
      return home(host, me);
    },
    toHTML, slugOf, videoId,
  };
})();
