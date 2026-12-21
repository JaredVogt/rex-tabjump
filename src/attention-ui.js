// Live Attention view inside the regular web picker. All strings reported by
// programs are plain text. Only a pending hook can supply a reply button.
export function connectAttention({ post, loadPicker, pickerKey, node }) {
  const el = (id) => document.getElementById(id);
  const root = el("attention"),
    list = el("alerts"),
    track = el("track"),
    thumb = el("thumb");
  const tones = { bell: "#f2c94c", done: "var(--done)", error: "var(--error)" };
  let items = [],
    titles = {},
    selected,
    focused = false,
    find = null,
    all = false,
    connected = false,
    busy = false;
  let visible = [],
    lastHeight = 0,
    pendingLayout = 0,
    frameReceived = false;
  const rows = new Map();
  const report = (text) => {
    el("a-message").textContent = text;
    measure();
  };
  const send = (type, fields = {}) =>
    post("attention", { type, ...fields }).catch((error) => {
      busy = false;
      report(error.message);
    });
  const chip = (key) => node("span", "chip", key);
  function button(label, cls, action) {
    const b = node("button", cls, label);
    b.type = "button";
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      if (e.isTrusted) action();
    });
    return b;
  }
  function icon(id) {
    const s = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    const u = document.createElementNS(s.namespaceURI, "use");
    u.setAttribute("href", "#i-" + id);
    s.append(u);
    return s;
  }
  function measure() {
    cancelAnimationFrame(pendingLayout);
    pendingLayout = requestAnimationFrame(() => {
      if (!connected || !frameReceived) return;
      if (!all && el("a-head").offsetHeight === 0) return;
      const children = [...list.children];
      // Report inner content height plus live viewport metrics so the listener
      // can measure actual Rex/RexWeb chrome and Retina pixel scaling.
      const height = all
        ? 0
        : Math.ceil(
            el("a-head").offsetHeight +
              el("a-foot").offsetHeight +
              el("a-message").offsetHeight +
              children.reduce((height, n, i) => height + n.offsetHeight + (i ? 8 : 0), 0) +
              8,
          );
      const dpr = window.devicePixelRatio || 1;
      const viewportW = Math.round(window.innerWidth);
      const viewportH = Math.round(window.innerHeight);
      const key = `${all}-${height}-${dpr}`;
      if (lastHeight !== key) {
        lastHeight = key;
        send("layout", { height, allTabs: all, dpr, viewportW, viewportH });
      }
      scrollbar();
    });
  }
  function scrollbar() {
    const capacity = list.clientHeight,
      length = list.scrollHeight;
    track.hidden = capacity >= length - 1 || capacity === 0;
    if (track.hidden) return;
    const h = Math.min(capacity, Math.max(25, (capacity * capacity) / length));
    thumb.style.height = h + "px";
    thumb.style.top = ((capacity - h) * list.scrollTop) / (length - capacity) + "px";
  }
  let offset = 0;
  function drag(e) {
    const range = track.clientHeight - thumb.offsetHeight;
    if (range > 0)
      list.scrollTop =
        ((list.scrollHeight - list.clientHeight) * (e.clientY - track.getBoundingClientRect().top - offset)) /
        range;
  }
  track.onpointerdown = (e) => {
    offset = e.target === thumb ? e.clientY - thumb.getBoundingClientRect().top : thumb.offsetHeight / 2;
    track.setPointerCapture(e.pointerId);
    drag(e);
  };
  track.onpointermove = (e) => {
    if (track.hasPointerCapture(e.pointerId)) drag(e);
  };
  list.addEventListener("scroll", scrollbar, { passive: true });
  function fullyVisible(row) {
    if (!row) return false;
    const a = row.getBoundingClientRect(),
      b = list.getBoundingClientRect();
    return a.top >= b.top - 1 && a.bottom <= b.bottom + 1 && a.width > 0;
  }
  function act(type, item) {
    if (busy || !connected || (item && !items.includes(item))) return;
    if (type === "allow" || type === "deny") {
      if (!item?.reply || all || find !== null) return;
      if (!fullyVisible(rows.get(item.id))) {
        select(item.id);
        report("Review the full request before replying. Open its tab if it doesn't fit.");
        return;
      }
    }
    busy = true;
    send(type, item ? { id: item.id } : {});
  }
  function makeCard(n) {
    const row = node("article", "card");
    row.style.setProperty("--tone", tones[n.kind] || "var(--waiting)");
    row.dataset.id = n.id;
    const open = () => act("jump", n);
    const header = button("", "session", open);
    if (n.key) header.append(chip(n.key));
    const arrow = node("span", "a-open");
    arrow.append(icon("open"));
    header.title = "Open " + n.session + " / " + n.title;
    header.append(
      node("span", "a-name", n.session),
      node("span", "", "›"),
      node("span", "a-title", n.title),
      arrow,
    );
    const main = node("div", "a-main"),
      meta = node("div", "a-meta");
    main.addEventListener("click", (e) => {
      if (e.isTrusted && !e.target.closest("button,code,.a-buttons,.a-cwd")) open();
    });
    const date = new Date(n.at);
    const time = node("time", "", date.toTimeString().slice(0, 8));
    time.dateTime = date.toISOString();
    time.title = date.toLocaleString();
    meta.append(
      n.kind === "bell" ? icon("bell") : node("i", "dot"),
      node("span", "", titles[n.kind]),
      node("span", "a-app", n.app),
      time,
    );
    main.append(meta);
    if (n.text) main.append(node("div", "a-text", n.text));
    if (n.reply) {
      const { command, cwd, yes, no, options } = n.reply;
      const actions = node("div", "a-buttons");
      if (options) {
        options.forEach((o, i) => {
          const b = button("", "a-act a-answer", () => act(i ? "deny" : "allow", n));
          b.append(chip(i ? no : yes), node("span", "", o.label), node("span", "a-desc", o.description));
          actions.append(b);
        });
      } else {
        main.append(node("code", "a-command", command), node("div", "a-cwd", cwd));
        const deny = button("Deny", "a-act", () => act("deny", n));
        const allow = button("Allow once", "a-act a-yes", () => act("allow", n));
        deny.prepend(chip(no));
        allow.prepend(chip(yes));
        actions.append(deny, allow);
      }
      main.append(actions);
    }
    row.append(header, main);
    return row;
  }
  function select(id, scroll = true) {
    selected = id;
    for (const [key, row] of rows) row.classList.toggle("selected", focused && key === id);
    if (scroll && !all) rows.get(id)?.scrollIntoView({ block: "nearest" });
    scrollbar();
  }
  function draw(follow = false) {
    if (all) return;
    root.classList.toggle("armed", focused && find === null);
    el("a-focus").hidden = focused;
    el("a-help").hidden = !focused;
    el("a-help").textContent =
      find === null ? "J/K move · ↵ jump · / find · Esc return" : "Find  " + find + "▏ · Esc clear";
    visible = items.filter((n) => !find || (n.session + " " + n.title).toLowerCase().includes(find));
    if (!visible.some((n) => n.id === selected)) selected = visible.at(-1)?.id;
    const existing = list.scrollTop;
    rows.clear();
    list.replaceChildren();
    for (const n of visible) {
      const row = makeCard(n);
      list.append(row);
      rows.set(n.id, row);
    }
    if (!visible.length)
      list.append(node("div", "empty", find ? "No matching alerts" : "No alerts from other tabs"));
    el("alert-count").textContent = find ? visible.length + " / " + items.length : items.length;
    list.scrollTop = follow ? list.scrollHeight : existing;
    select(selected, false);
    measure();
  }
  function setAll(next) {
    if (all === next) return;
    all = next;
    find = null;
    busy = false;
    document.body.classList.toggle("attention", !all);
    if (all) {
      loadPicker();
      measure();
    } else {
      draw(true);
      select(selected);
    }
  }
  function move(delta) {
    const i = visible.findIndex((n) => n.id === selected);
    const n = visible[Math.min(visible.length - 1, Math.max(0, i + delta))];
    if (n) select(n.id);
  }
  function key(k, repeat = false) {
    if (!connected || busy || all) return;
    const lower = k.toLowerCase();
    if (k === "Escape") {
      if (find !== null) {
        find = null;
        draw();
        select(selected);
      } else act("return");
      return;
    }
    const searching = find !== null && find.length < 2;
    if (k === "ArrowUp" || (!searching && lower === "k")) return move(-1);
    if (k === "ArrowDown" || (!searching && lower === "j")) return move(1);
    if (repeat) return;
    if (k === "/") {
      find = "";
      draw();
      return;
    }
    const current = visible.find((n) => n.id === selected);
    if (k === "Enter" && current) return act("jump", current);
    if (find !== null && (k === "Backspace" || (searching && /^[a-z0-9]$/i.test(k)))) {
      find = k === "Backspace" ? find.slice(0, -1) : find + lower;
      draw();
      select(selected);
      if (find.length === 2 && visible.length === 1) act("jump", visible[0]);
      return;
    }
    if (k === "Backspace" && current) return act("dismiss", current);
    if (k === "9" && find === null) return act("back");
    if (lower === "x") return act("hide");
    const target = visible.find((n) => n.key === lower && n.key);
    if (target) return act("jump", target);
    if (find !== null) return;
    const reply = visible.find((n) => n.reply && [n.reply.yes, n.reply.no].includes(lower));
    if (reply) act(reply.reply.yes === lower ? "allow" : "deny", reply);
  }
  el("a-focus").onclick = () => send("focus");
  el("a-close").onclick = () => act("hide");
  el("a-speak").onchange = (e) => send("speak", { on: e.target.checked });
  el("to-tabs").onclick = () => setAll(true);
  el("return-alerts").onclick = () => setAll(false);
  window.addEventListener("keydown", (e) => {
    if (!e.isTrusted || e.isComposing || e.altKey) return;
    if (e.metaKey && !e.shiftKey && !e.ctrlKey && e.key.toLowerCase() === "j") {
      e.preventDefault();
      if (e.repeat || !connected || !frameReceived) return;
      setAll(items.length === 0);
      if (!focused) send("focus");
      return;
    }
    if (all || e.metaKey) return;
    const k = e.ctrlKey ? { n: "ArrowDown", p: "ArrowUp" }[e.key] : e.key;
    if (!k) return;
    e.preventDefault();
    key(k, e.repeat);
  });
  new ResizeObserver(() => {
    measure();
    if (!all && !focused) list.scrollTop = list.scrollHeight;
  }).observe(list);
  const events = new EventSource("events");
  events.onopen = () => {
    connected = true;
    lastHeight = 0;
    report("");
  };
  events.onerror = () => {
    connected = false;
    report("Reconnecting to Tab Jump…");
  };
  events.onmessage = (e) => {
    const msg = JSON.parse(e.data);
    if (msg.frame) {
      const next = msg.frame;
      const follow =
        !frameReceived ||
        (!focused && !next.focused && list.scrollTop + list.clientHeight >= list.scrollHeight - 2);
      frameReceived = true;
      busy = false;
      items = next.items;
      titles = msg.titles;
      focused = next.focused;
      el("a-speak").checked = !!next.speak;
      if (!focused) find = null;
      if (follow) selected = items.at(-1)?.id;
      el("return-alerts").textContent = "Attention · " + items.length;
      report(next.message || "");
      draw(follow);
    }
    if (msg.view) setAll(msg.view === "all" || (frameReceived && items.length === 0));
    if (msg.key) {
      if (all) pickerKey(msg.key);
      else key(msg.key);
    }
  };
  return {
    inPicker: () => all,
    back: () => {
      setAll(false);
      act("return");
    },
  };
}
