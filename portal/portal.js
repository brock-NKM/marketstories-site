/* Market Stories client portal v2.0. No build step, no framework: one static page that talks to Supabase.
   - Sign-in: email magic link or the code from the same email (6 to 10 digits; the project sets the length) (supabase-js, implicit flow so the
     link works even if the email app opens it in a different browser).
   - First sign-in: "Confirm your details" (name, title, brokerage, licence line) before anything else.
   - Home: what needs you, as a queue. Review: every item this month. Brand: send us files. Account: details, billing.
   - One approval per post. Notes are pinned to a part (a slide, the caption, the script). Approved posts lock;
     "Ask for a change" reopens them. There is no Undo.
   - Files: the kit-file Edge Function hands out short-lived links. Uploads go through the uploads function to a
     private inbox. This page never sees Google Drive.
   Text is always written with textContent, never innerHTML. */
(function () {
  "use strict";
  var cfg = window.PORTAL_CONFIG || {};
  var main = document.getElementById("main"), live = document.getElementById("live");
  var tabsEl = document.getElementById("tabs"), topTabsEl = document.getElementById("toptabs");
  var wide = window.matchMedia("(min-width: 960px)");
  var standalone = window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true;
  var S = { session: null, data: null, links: {}, linksExp: 0, email: "", blobs: {}, installEvt: null };
  var sb = null;
  var RIGHTS = "I took these myself, or I have permission from whoever did (for example the photographer) to use them in my marketing.";

  // ---------- tiny DOM helpers ----------
  function h(tag, attrs) {
    var el = document.createElement(tag), i, k, c;
    for (k in attrs || {}) {
      if (attrs[k] == null || attrs[k] === false) continue;
      if (k === "class") el.className = attrs[k];
      else if (k === "text") el.textContent = attrs[k];
      else if (k.slice(0, 2) === "on") el.addEventListener(k.slice(2), attrs[k]);
      else el.setAttribute(k, attrs[k] === true ? "" : attrs[k]);
    }
    for (i = 2; i < arguments.length; i++) {
      c = arguments[i];
      if (c == null || c === false) continue;
      if (Array.isArray(c)) c.forEach(function (x) { if (x) el.appendChild(x); });
      else el.appendChild(typeof c === "string" ? document.createTextNode(c) : c);
    }
    return el;
  }
  var ICONS = {
    check: "M4 12.5l5 5L20 6.5", right: "M9 5l7 7-7 7", left: "M15 5l-7 7 7 7", down: "M12 4v12m0 0l-5-5m5 5l5-5M5 20h14",
    home: "M4 11l8-7 8 7v9h-5v-6H9v6H4z", review: "M5 4h14v16H5zM9 9h6M9 13h6M9 17h3", brand: "M12 16V4m0 0L7 9m5-5l5 5M4 15v5h16v-5",
    account: "M12 12a4 4 0 100-8 4 4 0 000 8zM4 21c1-4 4.5-6 8-6s7 2 8 6", lock: "M7 11V8a5 5 0 0110 0v3M5 11h14v10H5z", pin: "M12 21s-6-5.5-6-11a6 6 0 0112 0c0 5.5-6 11-6 11zM12 12.5a2.5 2.5 0 100-5 2.5 2.5 0 000 5z"
  };
  function icon(name, cls) {
    var ns = "http://www.w3.org/2000/svg", s = document.createElementNS(ns, "svg"), p = document.createElementNS(ns, "path");
    s.setAttribute("viewBox", "0 0 24 24"); s.setAttribute("aria-hidden", "true"); if (cls) s.setAttribute("class", cls);
    p.setAttribute("d", ICONS[name]); s.appendChild(p);
    return s;
  }
  // The approve bar and the tab bar are pinned over the page on phones. Tell the stylesheet how tall they really are.
  function fitBar() {
    var b = document.getElementById("bar"), r = document.documentElement.style;
    r.setProperty("--bar", (b && getComputedStyle(b).position === "fixed" ? b.offsetHeight : 0) + "px");
    r.setProperty("--tabs", (!tabsEl.hidden && getComputedStyle(tabsEl).display !== "none" ? tabsEl.offsetHeight : 0) + "px");
  }
  window.addEventListener("resize", fitBar);
  function show(node) { main.replaceChildren(node); fitBar(); }
  function say(msg) { live.textContent = ""; setTimeout(function () { live.textContent = msg; }, 30); }
  var toastTimer;
  function toast(msg) {
    var old = document.querySelector(".toast"); if (old) old.remove();
    document.body.appendChild(h("p", { class: "toast", text: msg })); say(msg);
    clearTimeout(toastTimer); toastTimer = setTimeout(function () { var t = document.querySelector(".toast"); if (t) t.remove(); }, 2600);
  }
  var MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  function monthName(iso) { return MONTHS[Number(String(iso).slice(5, 7)) - 1] || ""; }
  function shortDate(iso) { var d = new Date(iso); return isNaN(d) ? "" : MONTHS[d.getMonth()].slice(0, 3) + " " + d.getDate(); }
  function mb(bytes) { return bytes >= 1048576 ? (bytes / 1048576).toFixed(1) + " MB" : Math.max(1, Math.round(bytes / 1024)) + " KB"; }
  function formatLine(p) {
    var n = p.files.length;
    if (p.format === "carousel") return "Carousel, " + n + (n === 1 ? " slide" : " slides");
    if (p.format === "reel") return "Reel";
    if (p.format === "story") return "Story";
    if (p.format === "message") return "Text or DM";
    return "Single post";
  }
  var STATUS = { pending: "To review", approved: "Approved", changes: "Change asked", updated: "We updated this" };
  function pill(status) {
    return h("span", { class: "pill pill--" + status }, status === "approved" ? icon("lock") : null, STATUS[status] || status);
  }
  function busy(btn, on, label) {
    if (on) { btn.dataset.label = btn.textContent; btn.disabled = true; btn.textContent = label || "One moment…"; }
    else { btn.disabled = false; if (btn.dataset.label) btn.textContent = btn.dataset.label; }
  }
  function helpLine(lead) {
    return h("p", { class: "micro" }, lead, h("a", { href: "mailto:" + cfg.helpEmail, text: cfg.helpEmail }), ".");
  }
  function fnUrl(name) { return cfg.supabaseUrl + "/functions/v1/" + name; }
  function fnPost(name, body) {
    return fetch(fnUrl(name), { method: "POST", headers: { "content-type": "application/json", apikey: cfg.anonKey, authorization: "Bearer " + S.session.access_token },
      body: JSON.stringify(body) }).then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { j._status = r.status; return j; }); });
  }

  // ---------- sign in ----------
  function renderSignin(notice) {
    setTabs(null);
    var err = h("p", { class: "form__err", role: "alert", hidden: true });
    var email = h("input", { class: "input", id: "email", type: "email", name: "email", autocomplete: "email", inputmode: "email", required: true, placeholder: "you@yourbrokerage.ca", value: S.email || null });
    var send = h("button", { class: "btn btn--signal btn--block", type: "submit", text: "Email my link and code" });
    var form = h("form", { class: "form", novalidate: true, onsubmit: function (e) {
      e.preventDefault(); err.hidden = true;
      var v = email.value.trim().toLowerCase();
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v)) { err.textContent = "Enter the email you signed up with."; err.hidden = false; email.focus(); return; }
      busy(send, true, "Sending…");
      sb.auth.signInWithOtp({ email: v, options: { shouldCreateUser: false, emailRedirectTo: location.origin + location.pathname } }).then(function (r) {
        busy(send, false);
        if (r.error && (r.error.status === 429 || /rate|seconds/i.test(r.error.message || ""))) {
          err.textContent = "Too many tries. Wait a minute, then try again."; err.hidden = false; return;
        }
        // Same screen whether or not the address is a client, so the form can't be used to look people up.
        S.email = v; renderSent();
      });
    } }, h("label", { for: "email", text: "Email" }), email, err, send);
    show(h("section", { class: "signin" },
      h("p", { class: "kick", text: "Client portal" }),
      h("h1", { text: "Sign in to see your posts." }),
      h("p", { class: "signin__lede", text: "We’ll email you a sign-in link and a code." }),
      notice ? h("p", { class: "form__err", role: "alert", text: notice }) : null,
      form,
      helpLine("Trouble signing in? Email ")));
  }
  function renderSent() {
    var err = h("p", { class: "form__err", role: "alert", hidden: true });
    var code = h("input", { class: "input input--code", id: "code", name: "code", inputmode: "numeric", autocomplete: "one-time-code", pattern: "[0-9]*", maxlength: "10", required: true, "aria-describedby": "codehelp" });
    var go = h("button", { class: "btn btn--signal btn--block", type: "submit", text: "Sign in" });
    var form = h("form", { class: "form", novalidate: true, onsubmit: function (e) {
      e.preventDefault(); err.hidden = true;
      var v = code.value.replace(/\D/g, "");
      if (v.length < 6 || v.length > 10) { err.textContent = "Type the code from the email (numbers only)."; err.hidden = false; code.focus(); return; }
      busy(go, true, "Signing in…");
      sb.auth.verifyOtp({ email: S.email, token: v, type: "email" }).then(function (r) {
        if (r.error) { busy(go, false); err.textContent = "That code didn’t work. Check it, or ask for a new email."; err.hidden = false; code.select(); }
      });
    } }, h("label", { for: "code", text: "Code from the email" }), code, err, go);
    show(h("section", { class: "signin" },
      h("p", { class: "kick", text: "Client portal" }),
      h("h1", { text: "Check your inbox." }),
      h("p", { class: "signin__lede" }, "If ", h("b", { text: S.email }), " is a client email, your link and code are coming."),
      form,
      h("p", { class: "micro", id: "codehelp", text: "Tap the link in that email, or type its code here. Nothing after a minute? Check spam, then try again." }),
      h("p", { class: "micro" }, h("a", { href: "./", text: "Use a different email", onclick: function (e) { e.preventDefault(); renderSignin(); } }))));
    code.focus();
  }

  // ---------- data ----------
  function load() {
    return sb.rpc("my_kit").then(function (r) {
      if (r.error) throw r.error;
      S.data = r.data || {};
      sb.rpc("touch_last_seen").then(function () {}, function () {});
      return S.data.kit ? refreshLinks() : null;
    });
  }
  function refreshLinks() {
    return fetch(fnUrl("kit-file/links"), { method: "POST",
      headers: { "content-type": "application/json", apikey: cfg.anonKey, authorization: "Bearer " + S.session.access_token },
      body: JSON.stringify({ kit_id: S.data.kit.id }) }).then(function (r) {
      if (!r.ok) throw new Error("links " + r.status);
      return r.json();
    }).then(function (j) { S.links = j.files || {}; S.linksExp = j.expires_at || 0; });
  }
  function linksFresh() { return S.linksExp - Date.now() / 1000 > 300; }
  function link(f, kind) { var l = S.links[f.id]; return l ? l[kind || "url"] + (f.v ? "&v2=" + f.v : "") : ""; }
  function posts() { return (S.data && S.data.kit && S.data.kit.posts) || []; }
  function postById(id) { return posts().filter(function (p) { return p.id === id; })[0]; }
  function needsYou(p) { return p.status === "pending" || p.status === "updated"; }
  function queue() { return posts().filter(needsYou); }
  function nextInQueue(after) {
    var list = posts(), i = after ? list.indexOf(after) : -1, n, p;
    for (n = 1; n <= list.length; n++) { p = list[(i + n) % list.length]; if (needsYou(p) && p !== after) return p; }
    return null;
  }
  function client() { return (S.data && S.data.client) || {}; }
  function firstName() { return (client().full_name || "").split(" ")[0]; }

  // ---------- routes ----------
  // #/ home, #/review list, #/post/<id> one item, #/brand uploads, #/account, #/details edit details
  function parseRoute() {
    var m = /^#\/(post)\/([0-9a-f-]{36})$/.exec(location.hash);
    if (m) return { name: "post", id: m[2] };
    var n = (/^#\/([a-z]+)$/.exec(location.hash) || [])[1];
    return { name: ["review", "brand", "account", "details"].indexOf(n) >= 0 ? n : "home" };
  }
  var TABS = [["home", "Home", "#/"], ["review", "Review", "#/review"], ["brand", "Brand", "#/brand"], ["account", "Account", "#/account"]];
  function setTabs(current) {
    if (!current) { tabsEl.hidden = true; topTabsEl.hidden = true; fitBar(); return; }
    var count = queue().length;
    function items(top) {
      return TABS.map(function (t) {
        var on = t[0] === current;
        return h("a", { class: (top ? "toptab" : "tab") + (on ? " is-on" : ""), href: t[2], "aria-current": on ? "page" : null },
          top ? null : icon(t[0]),
          h("span", { class: top ? null : "tab__label", text: t[1] }),
          t[0] === "review" && count ? h("span", { class: "badge fig", text: String(count), "aria-label": count + " to review" }) : null);
      });
    }
    tabsEl.replaceChildren.apply(tabsEl, items(false)); topTabsEl.replaceChildren.apply(topTabsEl, items(true));
    tabsEl.hidden = false; topTabsEl.hidden = false; fitBar();
  }

  // ---------- confirm your details ----------
  function renderDetails(firstTime) {
    var c = client(), mortgage = c.kind === "mortgage";
    var fields = {}, errs = {};
    function field(key, label, hint, value, attrs) {
      var id = "d-" + key;
      errs[key] = h("p", { class: "form__err", id: id + "-err", role: "alert", hidden: true });
      fields[key] = h("input", Object.assign({ class: "input", id: id, name: key, value: value || null, "aria-describedby": id + "-hint " + id + "-err", maxlength: "160" }, attrs || {}));
      fields[key].addEventListener("input", paint);
      return h("div", { class: "field" }, h("label", { for: id, text: label }), h("p", { class: "micro", id: id + "-hint", text: hint }), fields[key], errs[key]);
    }
    var titles = h("datalist", { id: "titles" }, (mortgage ? ["Mortgage Agent Level 1", "Mortgage Agent Level 2", "Mortgage Broker", "Principal Broker"]
      : ["Sales Representative", "Broker", "Broker of Record"]).map(function (t) { return h("option", { value: t }); }));
    var preview = h("div", { class: "agentbar", "aria-hidden": "true" });
    function paint() {
      var n = fields.name.value.trim() || "Your name", t = fields.title.value.trim() || "Your title", b = fields.brokerage.value.trim() || "Your brokerage", l = fields.licence.value.trim();
      preview.replaceChildren.apply(preview, [h("p", { class: "agentbar__name" }, n + ", ", h("span", { text: t })), h("p", { text: b }), l ? h("p", { class: "agentbar__small", text: l }) : null].filter(Boolean));
    }
    var ok = h("input", { type: "checkbox", id: "d-ok", required: true });
    var okErr = h("p", { class: "form__err", role: "alert", hidden: true });
    var go = h("button", { class: "btn btn--signal btn--block", type: "submit", text: firstTime ? "Confirm and see my posts" : "Save my details" });
    var form = h("form", { class: "form", novalidate: true, onsubmit: function (e) {
      e.preventDefault();
      Object.keys(errs).forEach(function (k) { errs[k].hidden = true; fields[k].removeAttribute("aria-invalid"); }); okErr.hidden = true;
      if (!ok.checked) { okErr.textContent = "Tick the box to confirm these match your registration."; okErr.hidden = false; ok.focus(); return; }
      busy(go, true, "Saving…");
      sb.rpc("confirm_details", { p_name: fields.name.value, p_title: fields.title.value, p_brokerage: fields.brokerage.value, p_licence: fields.licence.value }).then(function (r) {
        busy(go, false);
        if (r.error) {
          var m = /^(name|title|brokerage|licence): (.*)$/.exec(r.error.message || "");
          var k = m ? m[1] : "name";
          errs[k].textContent = m ? m[2] : "That didn’t save. Try again."; errs[k].hidden = false; fields[k].setAttribute("aria-invalid", "true"); fields[k].focus();
          return;
        }
        Object.assign(c, r.data); toast(firstTime ? "Thanks. Your details are saved." : "Details saved.");
        location.hash = firstTime ? "#/" : "#/account"; route();
      });
    } },
      field("name", "Your name", "As it appears on your registration.", c.full_name, { autocomplete: "name" }),
      field("title", "Registered title", mortgage ? "For example Mortgage Agent Level 2." : "For example Sales Representative or Broker.", c.title, { list: "titles" }), titles,
      field("brokerage", "Brokerage name", mortgage ? "The brokerage’s full registered name." : "The full registered name. It ends in “Brokerage”.", c.brokerage, { autocomplete: "organization" }),
      field("licence", mortgage ? "Brokerage licence line" : "Licence line (if you show one)",
        mortgage ? "For example “FSRA Brokerage Licence #12345”. It goes on every post." : "Leave it blank unless your brokerage asks you to show a number.", c.licence_line),
      h("div", { class: "preview" }, h("p", { class: "preview__label", text: "How it shows on your posts" }), preview),
      h("label", { class: "check", for: "d-ok" }, ok, h("span", { text: "These match my registration exactly." })), okErr,
      go);
    paint();
    setTabs(firstTime ? null : "account");
    show(h("section", { class: "details" },
      firstTime ? h("p", { class: "kick", text: "One step first" }) : h("a", { class: "back", href: "#/account" }, icon("left"), "Account"),
      h("h1", { text: firstTime ? "Confirm your details." : "Your details." }),
      h("p", { class: "details__lede", text: "These go on every post exactly as written, so match your registration." }),
      form,
      helpLine("Not sure what to put? Email ")));
    if (firstTime) document.title = "Confirm your details | Market Stories";
  }

  // ---------- home: what needs you ----------
  function renderProgress() {
    var list = posts(), done = list.filter(function (p) { return p.status === "approved"; }).length;
    var label = done === list.length ? "All " + list.length + " approved." : done + " of " + list.length + " approved";
    return h("div", { class: "prog", id: "prog" },
      h("p", { class: "prog__label" }, h("span", { text: label })),
      h("div", { class: "prog__bar", "aria-hidden": "true" }, list.map(function (p) { return h("i", { class: "is-" + p.status }); })));
  }
  function renderHome() {
    var k = S.data.kit, month = monthName(k.month), q = queue(), first = firstName();
    var asked = posts().filter(function (p) { return p.status === "changes"; }).length;
    var head = q.length
      ? (first ? first + ", " : "") + (q.length === 1 ? "one thing needs you." : q.length + " things need you.")
      : (asked ? "You’re all caught up." : "You’re done for " + month + ".");
    var sub = q.length
      ? "Your " + month + " posts are ready. Approve each one, or ask for a change."
      : (asked ? "We’re working on the " + (asked === 1 ? "change" : asked + " changes") + " you asked for. We’ll email you when " + (asked === 1 ? "it’s" : "they’re") + " ready." : "Everything is approved. Save each post from Review when you’re ready to post.");
    var note = h("textarea", { class: "input", id: "kitnote", name: "note", maxlength: "2000", rows: "3", placeholder: "A listing to feature, an event, a topic, anything to avoid." });
    var send = h("button", { class: "btn btn--line btn--sm", type: "submit", text: "Send note" });
    var thread = renderThread(k.notes);
    return h("section", { class: "home" },
      h("div", { class: "home__main" },
        h("p", { class: "kick" }, month + " ", h("span", { class: "fig", text: String(k.month).slice(0, 4) })),
        h("h1", { text: head }),
        h("p", { class: "home__sub", text: sub }),
        q.length ? h("a", { class: "btn btn--signal btn--block home__go", href: "#/post/" + q[0].id }, q.length === 1 ? "Review it" : "Start review", icon("right")) : null,
        renderProgress(),
        q.length ? h("ol", { class: "posts posts--queue" }, q.map(function (p) { return renderPostRow(p, false); })) : null,
        !q.length ? h("a", { class: "btn btn--ink home__go", href: "#/review" }, "See all " + posts().length + " items", icon("right")) : null),
      h("div", { class: "home__side" },
        installCard(),
        h("div", { class: "block" },
          h("h2", { text: "Something for next month?" }),
          h("p", { class: "micro", text: "A listing to feature, an event, a topic. We read every note before we build your kit." }),
          thread,
          h("form", { class: "form", onsubmit: function (e) {
            e.preventDefault();
            if (!note.value.trim()) { note.focus(); return; }
            busy(send, true, "Sending…");
            sb.rpc("add_note", { p_kit: k.id, p_post: null, p_body: note.value }).then(function (r) {
              busy(send, false);
              if (r.error) return toast("That didn’t send. Try again.");
              k.notes.push(r.data); thread.replaceWith(thread = renderThread(k.notes)); note.value = ""; toast("Note sent.");
            });
          } }, h("label", { class: "sr", for: "kitnote", text: "Note for next month" }), note, h("div", {}, send)))));
  }
  function installCard() {
    if (standalone || wide.matches) return null;
    try { if (localStorage.getItem("ms-install-hidden")) return null; } catch (e) { /* private mode */ }
    var ios = /iphone|ipad|ipod/i.test(navigator.userAgent);
    var card = h("div", { class: "install" },
      h("img", { src: "assets/apple-touch-icon.png", alt: "", width: "44", height: "44" }),
      h("div", {},
        h("p", { class: "install__title", text: "Open it like an app" }),
        h("p", { class: "micro", text: ios ? "In Safari, tap Share, then “Add to Home Screen”." : "Add Market Stories to your home screen, so your posts are one tap away." }),
        h("div", { class: "install__row" },
          !ios && S.installEvt ? h("button", { class: "btn btn--ink btn--sm", type: "button", text: "Add to home screen", onclick: function () {
            S.installEvt.prompt(); S.installEvt.userChoice.then(function () { S.installEvt = null; card.remove(); });
          } }) : null,
          h("button", { class: "textbtn", type: "button", text: "Not now", onclick: function () { try { localStorage.setItem("ms-install-hidden", "1"); } catch (e) { /* fine */ } card.remove(); } }))));
    return card;
  }

  // ---------- review: every item this month ----------
  function renderPostRow(p, current) {
    var f = p.files[0];
    return h("li", { class: "post", "data-post": p.id },
      h("a", { class: "post__link", href: "#/post/" + p.id, "aria-current": current ? "true" : null },
        h("span", { class: "post__thumb" + (f && f.media === "video" ? " post__thumb--video" : "") + (p.format === "message" ? " post__thumb--msg" : "") },
          f ? h("img", { src: link(f, "thumb"), alt: "", loading: "lazy", width: "76", height: "95" }) : (p.format === "message" ? h("span", { class: "post__quote", "aria-hidden": "true", text: "“" }) : null)),
        h("span", {},
          h("span", { class: "post__title", text: p.title }), h("br"),
          h("span", { class: "post__meta", text: formatLine(p) }), h("br"),
          pill(p.status)),
        icon("right", "post__go")));
  }
  function renderReview(currentId) {
    var k = S.data.kit, month = monthName(k.month), q = queue().length;
    return h("section", { class: "kit" },
      h("div", { class: "kit__head" },
        h("p", { class: "kick" }, month + " ", h("span", { class: "fig", text: String(k.month).slice(0, 4) })),
        h("h1", { text: "Your " + month + " posts." }),
        h("p", { class: "kit__sub", text: q ? q + (q === 1 ? " needs" : " need") + " you. Tap one to approve it or ask for a change." : "Nothing needs you right now. Tap any post to save it." })),
      renderProgress(),
      h("ol", { class: "posts", id: "posts" }, k.posts.map(function (p) { return renderPostRow(p, p.id === currentId); })),
      h("div", { class: "foot" }, helpLine("Questions? Email ")));
  }
  function renderThread(notes, p) {
    return h("ul", { class: "thread", hidden: !notes.length }, notes.map(function (n) {
      return h("li", { class: n.author_role === "team" ? "is-team" : (n.resolved_at ? "is-done" : "") },
        h("p", { class: "thread__who" }, (n.author_role === "team" ? "Market Stories" : "You") + ", " + shortDate(n.created_at),
          n.part && n.part !== "post" && n.author_role !== "team" ? h("span", { class: "chip chip--sm" }, icon("pin"), partLabel(n, p)) : null),
        h("p", { class: "thread__body", text: n.body }),
        n.author_role !== "team" && n.resolved_at ? h("p", { class: "thread__done" }, icon("check"), h("span", { text: "Fixed " + shortDate(n.resolved_at) })) : null);
    }));
  }
  function partLabel(n, p) {
    if (n.part === "slide" && p && p.files.length === 1) return "The image";
    return { slide: "Slide " + n.slide, caption: "Caption", script: "Script", video: "Video", message: "Message", post: "Whole post" }[n.part] || "";
  }

  // ---------- one item ----------
  function copyButton(label, getText) {
    var b = h("button", { class: "btn btn--line btn--sm", type: "button", text: label, onclick: function () {
      var t = getText();
      (navigator.clipboard && navigator.clipboard.writeText ? navigator.clipboard.writeText(t) : Promise.reject()).catch(function () {
        var ta = h("textarea", { class: "sr" }); ta.value = t; document.body.appendChild(ta); ta.select(); document.execCommand("copy"); ta.remove();
      }).then(function () { b.textContent = "Copied"; say("Copied"); setTimeout(function () { b.textContent = label; }, 1800); });
    } });
    return b;
  }
  function copyBlock(title, text, hint, label) {
    return h("div", { class: "copy" },
      h("div", { class: "copy__head" }, h("h2", { text: title })),
      hint ? h("p", { class: "micro", text: hint }) : null,
      h("p", { class: "copy__text", text: text }),
      copyButton(label, function () { return text; }));
  }
  function captionBlock(p) {
    var which = "caption", text = h("p", { class: "copy__text", text: p.caption });
    var full = h("button", { type: "button", "aria-pressed": "true", text: "Full" }), short = h("button", { type: "button", "aria-pressed": "false", text: "Short" });
    function pick(w) { which = w; text.textContent = p[w]; full.setAttribute("aria-pressed", String(w === "caption")); short.setAttribute("aria-pressed", String(w !== "caption")); }
    full.addEventListener("click", function () { pick("caption"); }); short.addEventListener("click", function () { pick("caption_short"); });
    return h("div", { class: "copy" },
      h("div", { class: "copy__head" }, h("h2", { text: "Caption" }), p.caption_short ? h("div", { class: "seg", role: "group", "aria-label": "Caption length" }, full, short) : null),
      text, copyButton("Copy caption", function () { return p[which]; }));
  }
  function mediaBlock(p) {
    var count = h("span", { class: "media__count fig" }), body;
    if (p.files.length && p.files[0].media === "video") {
      var f = p.files[0];
      body = h("video", { controls: true, playsinline: true, preload: "metadata", poster: link(f, "thumb"), src: link(f), "aria-label": p.title + ", Reel video" });
      body.addEventListener("error", onMediaError);
    } else {
      body = h("ul", { class: "slides" + (p.files.length === 1 ? " slides--one" : ""), tabindex: "0", "aria-label": p.title + ", " + p.files.length + (p.files.length === 1 ? " slide" : " slides") },
        p.files.map(function (f, i) {
          var img = h("img", { src: link(f), alt: p.title + ", slide " + (i + 1) + " of " + p.files.length, loading: i < 2 ? "eager" : "lazy", width: "1080", height: "1350" });
          img.addEventListener("error", onMediaError);
          var pinned = p.notes.filter(function (n) { return n.part === "slide" && n.slide === i + 1 && !n.resolved_at && n.author_role === "client"; }).length;
          return h("li", {}, img, p.files.length > 1 || pinned ? h("p", { class: "slide__no" + (pinned ? " is-pinned" : "") }, pinned ? icon("pin") : null,
            "Slide ", h("span", { class: "fig", text: String(i + 1) }), pinned ? " has your note" : null) : null);
        }));
      if (p.files.length > 1) {
        var paint = function () {
          var w = body.firstElementChild ? body.firstElementChild.getBoundingClientRect().width + 12 : 1;
          count.textContent = Math.min(p.files.length, Math.round(body.scrollLeft / w) + 1) + " / " + p.files.length;
        };
        body.addEventListener("scroll", function () { requestAnimationFrame(paint); }, { passive: true });
        count.textContent = "1 / " + p.files.length;
      }
    }
    var canShare = !!(navigator.canShare && window.File);
    var save = h("button", { class: "btn btn--ink btn--sm", type: "button", onclick: function () { savePost(p, save); } }, icon("down"), canShare && !wide.matches ? "Save to phone" : (p.files.length > 1 ? "Download all " + p.files.length : "Download"));
    return h("div", { class: "media" }, body, h("div", { class: "media__row" }, count, save));
  }
  var retried = false;
  function onMediaError() {
    if (retried) return; retried = true;   // most likely an expired link: get fresh ones once
    refreshLinks().then(function () { route(); setTimeout(function () { retried = false; }, 10000); }, function () {});
  }
  function savePost(p, btn) {
    // Phones: hand the files to the share sheet, which offers "Save Image" / "Save Video" straight to Photos.
    // Everything else: plain downloads through the function's download links.
    var plain = function () { p.files.forEach(function (f, i) { setTimeout(function () { var a = h("a", { href: link(f, "download"), download: f.file_name }); document.body.appendChild(a); a.click(); a.remove(); }, i * 400); }); };
    if (!(navigator.canShare && window.File) || wide.matches) return plain();
    var share = function (files) {
      if (!navigator.canShare({ files: files })) return plain();
      return navigator.share({ files: files }).catch(function (e) {
        if (e && e.name === "AbortError") return;
        if (e && e.name === "NotAllowedError") { btn.lastChild.textContent = "Tap again to save"; return; }   // the tap "expired" while files loaded
        plain();
      });
    };
    if (S.blobs[p.id]) return share(S.blobs[p.id]);
    busy(btn, true, "Getting files…");
    Promise.all(p.files.map(function (f) { return fetch(link(f)).then(function (r) { if (!r.ok) throw new Error(); return r.blob(); }).then(function (b) { return new File([b], f.file_name, { type: f.mime }); }); }))
      .then(function (files) { S.blobs[p.id] = files; busy(btn, false); btn.replaceChildren(icon("down"), "Save to phone"); return share(files); },
            function () { busy(btn, false); plain(); });
  }
  function renderBar(p) {
    var bar = h("div", { class: "bar", id: "bar" }), inner = h("div", { class: "bar__in" }); bar.appendChild(inner);
    var next = nextInQueue(p);
    if (p.status === "approved") {
      inner.append(h("p", { class: "bar__state" }, icon("lock"), h("span", {}, "Approved", h("small", { text: (p.decided_at ? shortDate(p.decided_at) + ". " : "") + "Locked." }))));
      inner.append(next ? h("a", { class: "btn btn--ink btn--sm", href: "#/post/" + next.id }, "Next", icon("right")) : h("a", { class: "btn btn--line btn--sm", href: "#/" }, "Done"));
      return bar;
    }
    var ok = h("button", { class: "btn " + (p.status === "changes" ? "btn--line" : "btn--signal"), type: "button",
      text: p.status === "changes" ? "Approve it as it is" : "Approve", onclick: function () {
        busy(ok, true);
        sb.rpc("approve_post", { p: p.id }).then(function (r) {
          if (r.error) {
            busy(ok, false);
            if (/Confirm your details/.test(r.error.message || "")) { location.hash = "#/"; return route(); }
            return toast("That didn’t save. Try again.");
          }
          p.status = "approved"; p.decided_at = new Date().toISOString(); p.recheck_reason = null;
          var n = nextInQueue(p);
          toast(n ? "Approved. Here’s the next one." : "Approved. That’s everything for now.");
          if (n) { location.hash = "#/post/" + n.id; } else { location.hash = "#/"; }
        });
      } });
    if (p.status === "changes") {
      inner.classList.add("bar__in--stack");
      inner.append(h("p", { class: "bar__state" }, h("span", {}, "Change asked. We’re on it.", h("small", { text: "Changed your mind? You can approve it as it is." }))));
    } else if (queue().length > 1 && needsYou(p)) {
      inner.append(h("p", { class: "bar__count fig", text: (queue().indexOf(p) + 1) + " of " + queue().length }));
    }
    inner.append(ok);
    return bar;
  }
  function recheckLine(p) {
    if (p.status !== "updated") return null;
    var why = { note: "We made the change you asked for.", text: "We changed the words after you approved it.", file: "We changed the design after you approved it." }[p.recheck_reason] || "We updated this after you approved it.";
    return h("p", { class: "recheck", id: "recheck", text: why + " Take another look, then approve." });
  }
  // "Ask for a change": the note is pinned to one part, so we know exactly what to fix.
  function changeForm(p) {
    var parts = [["post", "Whole post"]];
    if (p.format === "message") parts = [["message", "The message"]];
    else {
      if (p.files.length && p.files[0].media === "video") parts.push(["video", "Video"]);
      else if (p.files.length > 1) p.files.forEach(function (f, i) { parts.push(["slide:" + (i + 1), "Slide " + (i + 1)]); });
      else if (p.files.length === 1) parts.push(["slide:1", "The image"]);
      if (p.caption) parts.push(["caption", "Caption"]);
      if (p.reel_script) parts.push(["script", "Script"]);
      if (p.past_client_message) parts.push(["message", "Message"]);
    }
    var chosen = parts[0][0];
    var chips = h("div", { class: "chips", role: "radiogroup", "aria-label": "Which part?" }, parts.map(function (pt, i) {
      var b = h("button", { type: "button", class: "chip", role: "radio", "aria-checked": String(i === 0), text: pt[1], onclick: function () {
        chosen = pt[0]; [].forEach.call(chips.children, function (c) { c.setAttribute("aria-checked", String(c === b)); });
      } });
      return b;
    }));
    var note = h("textarea", { class: "input", id: "note", name: "note", maxlength: "2000", rows: "3", placeholder: "What should we change?" });
    var send = h("button", { class: "btn btn--line btn--sm", type: "submit", text: "Send" });
    var thread = renderThread(p.notes, p);
    var locked = p.status === "approved";
    return h("div", { class: "copy", id: "change" },
      h("div", { class: "copy__head" }, h("h2", { text: locked ? "Need a change?" : "Ask for a change" })),
      h("p", { class: "micro", text: locked ? "This post is approved and locked. Asking for a change reopens it, and we’ll let you know when it’s updated." : (parts.length > 1 ? "Pick the part, tell us what to fix." : "Tell us what to fix.") + " We’ll update it and email you." }),
      thread,
      h("form", { class: "form", onsubmit: function (e) {
        e.preventDefault();
        if (!note.value.trim()) { note.focus(); return; }
        busy(send, true, "Sending…");
        var part = chosen.split(":");
        sb.rpc("add_note", { p_kit: null, p_post: p.id, p_body: note.value, p_part: part[0], p_slide: part[1] ? Number(part[1]) : null }).then(function (r) {
          busy(send, false);
          if (r.error) return toast("That didn’t send. Try again.");
          p.notes.push(r.data); p.status = "changes"; p.recheck_reason = null; p.decided_at = null; note.value = "";
          toast("Sent. We’ll email you when it’s updated."); route();
        });
      } }, parts.length > 1 ? h("p", { class: "field__label", text: "Which part?" }) : null, parts.length > 1 ? chips : null,
        h("label", { class: "sr", for: "note", text: "What should we change?" }), note, h("div", {}, send)));
  }
  function renderDetail(p) {
    var q = queue(), inQueue = needsYou(p) && q.length > 0;
    return h("article", { class: "detail" + (p.format === "message" ? " detail--msg" : ""), "aria-labelledby": "ptitle" },
      h("a", { class: "back", href: inQueue ? "#/" : "#/review" }, icon("left"), inQueue ? "Home" : "All posts"),
      h("h1", { class: "detail__title", id: "ptitle", text: p.title }),
      h("p", { class: "detail__meta", id: "meta" }, pill(p.status), h("span", { text: formatLine(p) })),
      recheckLine(p),
      p.format === "message" ? null : mediaBlock(p),
      wide.matches ? renderBar(p) : null,   // wide screens: the approve row sits in the page under the slides
      p.format === "message"
        ? copyBlock("Your message", p.past_client_message, "Send it by text or DM to people you’ve worked with. Swap [first name] for theirs.", "Copy message")
        : captionBlock(p),
      p.reel_script ? copyBlock("Reel script", p.reel_script, "What to say on camera, line by line.", "Copy script") : null,
      p.format !== "message" && p.past_client_message ? copyBlock("Message for past clients", p.past_client_message, "Send it by text or DM to people you’ve worked with.", "Copy message") : null,
      changeForm(p),
      wide.matches ? null : renderBar(p));  // phones: pinned to the bottom, within thumb reach
  }

  // ---------- brand: send us files ----------
  var KINDS = [["photo", "Photos"], ["headshot", "Headshot"], ["logo", "Logo"], ["other", "Something else"]];
  var UP_STATUS = { new: "With us", kept: "Saved to your brand folder", not_needed: "Not needed", cleared: "Done" };
  function renderBrand() {
    var kind = "photo";
    var kinds = h("div", { class: "chips", role: "radiogroup", "aria-label": "What are you sending?" }, KINDS.map(function (k, i) {
      var b = h("button", { type: "button", class: "chip", role: "radio", "aria-checked": String(i === 0), text: k[1], onclick: function () {
        kind = k[0]; [].forEach.call(kinds.children, function (c) { c.setAttribute("aria-checked", String(c === b)); });
      } });
      return b;
    }));
    var input = h("input", { type: "file", id: "files", class: "file__input", multiple: true, accept: "image/jpeg,image/png,image/webp,image/heic,image/heif,.heic,.heif,image/svg+xml,application/pdf" });
    var picked = h("p", { class: "micro file__picked", id: "picked", text: "No files yet." });
    input.addEventListener("change", function () {
      var n = input.files.length;
      picked.textContent = n ? n + (n === 1 ? " file: " : " files: ") + [].map.call(input.files, function (f) { return f.name; }).slice(0, 3).join(", ") + (n > 3 ? " and " + (n - 3) + " more" : "") : "No files yet.";
    });
    var note = h("textarea", { class: "input", id: "upnote", maxlength: "1000", rows: "2", placeholder: "What it’s for. For video, paste a share link here." });
    var ok = h("input", { type: "checkbox", id: "rights" });
    var err = h("p", { class: "form__err", role: "alert", hidden: true });
    var go = h("button", { class: "btn btn--signal btn--block", type: "submit", text: "Send to Market Stories" });
    var progress = h("ul", { class: "uplist", hidden: true });
    var form = h("form", { class: "form", novalidate: true, onsubmit: function (e) {
      e.preventDefault(); err.hidden = true;
      var files = [].slice.call(input.files);
      if (!files.length && !note.value.trim()) { err.textContent = "Pick a file, or paste a share link in the note."; err.hidden = false; return; }
      if (!ok.checked) { err.textContent = "Tick the box to confirm you can share these."; err.hidden = false; ok.focus(); return; }
      if (!files.length) {   // a link only: it goes in as a note for next month
        busy(go, true, "Sending…");
        return sb.rpc("add_note", { p_kit: S.data.kit ? S.data.kit.id : null, p_post: null, p_body: "Files by link (" + kind + "): " + note.value.trim() }).then(function (r) {
          busy(go, false); if (r.error) return toast("That didn’t send. Try again.");
          if (S.data.kit) S.data.kit.notes.push(r.data); note.value = ""; toast("Link sent.");
        });
      }
      busy(go, true, "Sending…"); progress.hidden = false; progress.replaceChildren();
      var done = 0, failed = 0;
      files.reduce(function (chain, file) {
        var row = h("li", {}, h("span", { class: "uplist__name", text: file.name }), h("span", { class: "uplist__state", text: "Waiting" }));
        progress.appendChild(row);
        return chain.then(function () { return uploadOne(file, kind, note.value, row.lastChild).then(function () { done++; }, function (m) { failed++; row.lastChild.textContent = m; row.classList.add("is-err"); }); });
      }, Promise.resolve()).then(function () {
        busy(go, false);
        toast(failed ? done + " sent, " + failed + " didn’t go." : (done === 1 ? "Sent. We’ll take a look." : done + " files sent. We’ll take a look."));
        input.value = ""; picked.textContent = "No files yet."; if (!failed) note.value = "";
        load().then(function () { var l = document.getElementById("sent"); if (l) l.replaceWith(sentList()); }, function () {});
      });
    } },
      h("p", { class: "field__label", text: "What are you sending?" }), kinds,
      h("div", { class: "file" }, h("label", { class: "btn btn--line file__btn", for: "files", text: "Choose files" }), input, picked),
      h("p", { class: "micro", text: "Photos (JPG, PNG, HEIC), an SVG or PDF logo. Up to 50 MB each." }),
      h("label", { for: "upnote", class: "field__label", text: "Anything we should know?" }), note,
      h("label", { class: "check", for: "rights" }, ok, h("span", { text: RIGHTS })), err, go, progress);
    setTabs("brand");
    return h("section", { class: "brand" },
      h("div", { class: "brand__main" },
        h("p", { class: "kick", text: "Brand" }),
        h("h1", { text: "Send us files." }),
        h("p", { class: "home__sub", text: "Logos, headshots, listing or event photos. We save the ones we use to your brand folder." }),
        form),
      h("div", { class: "brand__side" }, sentList()));
  }
  function sentList() {
    var ups = (S.data && S.data.uploads) || [];
    return h("div", { class: "block", id: "sent" },
      h("h2", { text: "Sent so far" }),
      ups.length ? h("ul", { class: "uplist uplist--sent" }, ups.map(function (u) {
        return h("li", {}, h("span", { class: "uplist__name", text: u.file_name }),
          h("span", { class: "uplist__state" }, h("span", { class: "chip chip--sm chip--" + u.status, text: UP_STATUS[u.status] || u.status }), " ", h("span", { class: "fig", text: shortDate(u.created_at) })));
      })) : h("p", { class: "micro", text: "Nothing yet. Files you send show up here." }));
  }
  function guessMime(file) {
    if (file.type) return file.type;
    var ext = (file.name.split(".").pop() || "").toLowerCase();
    return { heic: "image/heic", heif: "image/heif", jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", svg: "image/svg+xml", pdf: "application/pdf" }[ext] || "";
  }
  function uploadOne(file, kind, note, stateEl) {
    stateEl.textContent = "Starting…";
    return fnPost("uploads/start", { kind: kind, file_name: file.name, mime: guessMime(file), bytes: file.size, note: note, rights_text: RIGHTS }).then(function (j) {
      if (j._status !== 200) throw j.error && j._status === 400 ? j.error : "Didn’t send. Try again.";
      return new Promise(function (resolve, reject) {
        var x = new XMLHttpRequest();   // XHR, not fetch, so we can show progress on big phone photos
        x.open(j.upload.method, j.upload.url);
        Object.keys(j.upload.headers || {}).forEach(function (k) { x.setRequestHeader(k, j.upload.headers[k]); });
        x.upload.onprogress = function (e) { if (e.lengthComputable) stateEl.textContent = Math.round(e.loaded / e.total * 100) + "%"; };
        x.onload = function () { x.status >= 200 && x.status < 300 ? resolve(j.id) : reject("Didn’t send. Try again."); };
        x.onerror = function () { reject("Connection dropped. Try again."); };
        x.send(file);
      });
    }).then(function (id) { return fnPost("uploads/finish", { id: id }); }).then(function (j) {
      if (j._status !== 200) throw "Didn’t send. Try again.";
      stateEl.textContent = "Sent";
    }, function (m) { throw typeof m === "string" ? m : "Didn’t send. Try again."; });
  }

  // ---------- account ----------
  function renderAccount() {
    var c = client();
    setTabs("account");
    return h("section", { class: "account" },
      h("p", { class: "kick", text: "Account" }),
      h("h1", { text: c.full_name || "Your account" }),
      h("div", { class: "block" },
        h("div", { class: "copy__head" }, h("h2", { text: "Your details" }), h("a", { class: "btn btn--line btn--sm", href: "#/details", text: "Edit" })),
        h("p", { class: "micro", text: "These go on every post. Confirmed " + (c.details_confirmed_at ? shortDate(c.details_confirmed_at) : "") + "." }),
        h("div", { class: "agentbar" }, h("p", { class: "agentbar__name" }, c.full_name + ", ", h("span", { text: c.title })), h("p", { text: c.brokerage }), c.licence_line ? h("p", { class: "agentbar__small", text: c.licence_line }) : null)),
      h("dl", { class: "facts" },
        h("div", {}, h("dt", { text: "Plan" }), h("dd", { text: (c.plan === "growth" ? "Growth" : "Essentials") + (c.founding ? ", Founding 10" : "") })),
        h("div", {}, h("dt", { text: "Signed in as" }), h("dd", { text: c.email || (S.session && S.session.user.email) || "" }))),
      h("div", { class: "block linklist" },
        h("a", { href: cfg.billingUrl, rel: "noopener" }, "Billing and invoices", h("span", { class: "muted", text: " (opens Stripe)" })),
        standalone ? null : h("a", { href: "#/", onclick: function (e) { e.preventDefault(); try { localStorage.removeItem("ms-install-hidden"); } catch (x) { /* fine */ } location.hash = "#/"; } }, "Add to home screen"),
        h("a", { href: "mailto:" + cfg.helpEmail, text: "Email us at " + cfg.helpEmail })),
      h("button", { class: "btn btn--line", type: "button", text: "Sign out", onclick: function () { sb.auth.signOut().then(function () { history.replaceState(null, "", location.pathname); }); } }));
  }

  // ---------- routing ----------
  function renderEmpty(title, body, action) {
    show(h("section", { class: "empty" }, h("p", { class: "kick", text: "Client portal" }), h("h1", { text: title }), h("p", { text: body }), action || null));
  }
  function route() {
    if (!S.session) return;
    var d = S.data;
    if (!d) return;
    if (!d.client) { setTabs(null); return renderEmpty("This email isn’t set up yet.", "You’re signed in as " + S.session.user.email + ", but there’s no client account on that address. Email " + cfg.helpEmail + " and we’ll sort it out."); }
    if (!d.client.details_confirmed_at) return renderDetails(true);
    var r = parseRoute();
    if (r.name === "details") return renderDetails(false);
    if (r.name === "account") { show(renderAccount()); document.title = "Account | Market Stories"; return; }
    if (r.name === "brand") { show(renderBrand()); document.title = "Brand | Market Stories"; return; }
    if (!d.kit || !d.kit.posts.length) { setTabs(r.name === "review" ? "review" : "home"); return renderEmpty("Your first posts are on the way.", "We’ll email you as soon as they’re ready to review. Meanwhile, you can send us your logo and photos under Brand."); }
    if (!linksFresh()) { refreshLinks().then(route, function () {}); S.linksExp = Date.now() / 1000 + 600; }
    var p = r.name === "post" ? postById(r.id) : null;
    if (r.name === "post" && !p) { location.hash = "#/review"; return; }
    if (r.name === "home") {
      setTabs("home"); show(renderHome()); document.title = monthName(d.kit.month) + " posts | Market Stories"; return;
    }
    if (wide.matches) {
      p = p || nextInQueue() || posts()[0];
      setTabs("review");
      show(h("div", { class: "split" }, renderReview(p.id), renderDetail(p)));
      if (S.shown !== p.id) window.scrollTo(0, 0);
      S.shown = p.id;
    } else if (p) {
      setTabs(null);   // the approve bar takes the tabs' place while a post is open
      show(renderDetail(p)); window.scrollTo(0, 0);
    } else {
      setTabs("review"); show(renderReview(null));
    }
    document.title = (p && !wide.matches ? p.title : monthName(d.kit.month) + " posts") + " | Market Stories";
  }
  function start(session) {
    S.session = session;
    if (!session) { S.data = null; return renderSignin(); }
    if (S.data) return;   // token refresh, nothing to redraw
    show(h("p", { class: "boot", text: "Getting your posts…" }));
    load().then(route, function () {
      renderEmpty("That didn’t load.", "Check your connection, then try again.", h("button", { class: "btn btn--ink", type: "button", text: "Try again", onclick: function () { S.data = null; start(S.session); } }));
    });
  }

  window.addEventListener("beforeinstallprompt", function (e) { e.preventDefault(); S.installEvt = e; if (S.data && parseRoute().name === "home") route(); });
  if (!cfg.supabaseUrl || !cfg.anonKey || !window.supabase) {
    return renderEmpty("The portal isn’t switched on yet.", "We’re still setting it up. Email " + (cfg.helpEmail || "us") + " if you need your posts today.");
  }
  // A used or expired link comes back as #error=...; say so in plain words.
  var linkError = /[#&]error(_code)?=/.test(location.hash) ? "That link has expired or was already used. Ask for a new email." : null;
  sb = window.supabase.createClient(cfg.supabaseUrl, cfg.anonKey, { auth: { flowType: "implicit", persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } });
  if (linkError) history.replaceState(null, "", location.pathname);
  sb.auth.onAuthStateChange(function (event, session) {
    if (event === "SIGNED_OUT") { S.data = null; S.links = {}; S.blobs = {}; }
    setTimeout(function () { if (!session && linkError) { S.session = null; var m = linkError; linkError = null; return renderSignin(m); } start(session); }, 0);
  });
  window.addEventListener("hashchange", function () { if (S.session && S.data && !/access_token=/.test(location.hash)) { route(); main.focus({ preventScroll: true }); } });
  wide.addEventListener("change", route);
  document.addEventListener("visibilitychange", function () { if (!document.hidden && S.session && S.data && S.data.kit && !linksFresh()) refreshLinks().then(route, function () {}); });
})();
