// "Music style": the choice between the site's two musics, as two large labelled options rather than a menu, so a
// visitor sees at once that there is a choice and what each one is. One choice for the whole site, kept on the
// visitor's browser: the home page and every person's page read and write the same key. Until a visitor chooses,
// every page plays Muse Harmony.

export const STYLES = Object.freeze([
  { key: "harmony", name: "Muse Harmony", line: "five voices, one for each brain-wave band, over a drone" },
  { key: "chains", name: "MarGoth Chains", line: "a goth band whose chords walk a Markov chain, steered by the headband" },
]);
const STORE = "collective.music.engine";
const known = (key) => STYLES.some((s) => s.key === key);

/** The style this browser chose last, or `fallback` when it never chose. */
export function savedStyle(fallback = "harmony") {
  try {
    const v = localStorage.getItem(STORE);
    return known(v) ? v : fallback;
  } catch {
    return fallback;
  }
}

export function saveStyle(key) {
  try { localStorage.setItem(STORE, key); } catch { /* a private window: the choice lasts this visit */ }
}

export function styleName(key) {
  const s = STYLES.find((x) => x.key === key);
  return s ? s.name : key;
}

/**
 * The picker: a radio group of two buttons, each with the style's name and one line about it. onChange(key) is
 * called when the visitor picks the other one (clicking, or the arrow keys as in any radio group).
 *
 * more: { key, href, text, title } puts a link under the options that is in sight only while the style `key` is the
 * chosen one. The front page gives it for the chains ("See more"): the band's own page is reached from there, once
 * a visitor has picked it to hear it play, and is not in the site's menu.
 */
export function createStylePicker({ value = "harmony", onChange = null, id = "music-style", label = "Music style", compact = false, more = null } = {}) {
  const box = document.createElement("div");
  box.className = compact ? "music-style compact" : "music-style";       // compact: the names only, on one line
  box.id = id;
  box.setAttribute("role", "radiogroup");
  const title = document.createElement("span");
  title.className = "ms-label";
  title.id = `${id}-label`;
  title.textContent = label;
  box.setAttribute("aria-labelledby", title.id);
  box.append(title);
  const buttons = STYLES.map((style) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "style-option";
    b.dataset.engine = style.key;
    b.setAttribute("role", "radio");
    const name = document.createElement("b");
    name.textContent = style.name;
    const line = document.createElement("small");
    line.textContent = style.line;
    b.append(name, line);
    box.append(b);
    return b;
  });
  let moreLink = null;
  if (more && known(more.key) && more.href) {
    moreLink = document.createElement("a");
    moreLink.className = "ms-more";
    moreLink.href = more.href;
    moreLink.textContent = more.text || "See more";
    if (more.title) moreLink.title = more.title;
    moreLink.hidden = true;
    box.append(moreLink);
  }
  let current = known(value) ? value : "harmony";
  function set(key) {
    if (!known(key)) return;
    current = key;
    if (moreLink) moreLink.hidden = key !== more.key;
    for (const b of buttons) {
      const on = b.dataset.engine === key;
      b.setAttribute("aria-checked", on ? "true" : "false");
      b.tabIndex = on ? 0 : -1;
    }
  }
  function pick(key) {
    if (!known(key) || key === current) return;
    set(key);
    saveStyle(key);
    if (onChange) onChange(key);
  }
  for (const b of buttons) {
    b.addEventListener("click", (event) => { event.stopPropagation(); pick(b.dataset.engine); });
    b.addEventListener("keydown", (event) => {
      if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
      event.preventDefault();
      const i = buttons.indexOf(b);
      const next = buttons[(i + (event.key === "ArrowLeft" || event.key === "ArrowUp" ? buttons.length - 1 : 1)) % buttons.length];
      next.focus();
      pick(next.dataset.engine);
    });
  }
  set(current);
  return { el: box, set, get value() { return current; } };
}
