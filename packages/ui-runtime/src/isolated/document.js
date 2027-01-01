// Fixed, CSP-pinned renderer for an opaque-origin document. The plugin cannot
// send messages to this port. Its only inputs are host-validated attributes,
// text and a stylesheet. Keep user strings out of srcdoc and HTML parsers.
if (self !== top && self.origin === "null") {
  self.onmessage = ({ source, ports }) => {
    if (source !== parent || !ports[0]) return;
    self.onmessage = null;
    const port = ports[0];
    const sheet = document.createElement("style");
    document.head.append(sheet);
    const previous = new WeakMap();
    const changes = new WeakMap();
    const events = {
      onClick: "click",
      onChange: "change",
      onInput: "input",
      onKeyDown: "keydown",
      onKeyUp: "keyup",
      onBlur: "blur",
      onFocus: "focus",
      onDoubleClick: "dblclick",
    };
    function listen(el, name, id) {
      const input =
        el.tagName === "TEXTAREA" ||
        (el.tagName === "INPUT" && !["radio", "checkbox"].includes(el.type));
      const type = input && name === "onChange" ? "input" : events[name];
      el.addEventListener(type, (event) => {
        if (!previous.get(el)?.props[name]) return;
        event.stopPropagation();
        const value =
          typeof el.value === "string" ? el.value.slice(0, 65536) : undefined;
        if (input && name === "onChange") {
          const values = changes.get(el) ?? [];
          values.push(value);
          changes.set(el, values.slice(-64));
        }
        port.postMessage({
          key: `${id}:${name}`,
          event: {
            isTrusted: event.isTrusted,
            type: name === "onChange" ? "change" : event.type,
            target: { value, checked: el.checked },
            key: event.key,
            altKey: event.altKey,
            shiftKey: event.shiftKey,
            ctrlKey: event.ctrlKey,
            metaKey: event.metaKey,
          },
        });
      });
    }
    function attributes(el, node) {
      const old = previous.get(el)?.props ?? {};
      const { props, id } = node;
      for (const name of new Set([
        ...Object.keys(props),
        ...Object.keys(old),
      ])) {
        const value = props[name];
        if (value === old[name]) continue;
        if (Object.hasOwn(events, name)) {
          if (!el.handlers) el.handlers = new Set();
          if (!el.handlers.has(name)) {
            listen(el, name, id);
            el.handlers.add(name);
          }
        } else if (name === "style") {
          el.removeAttribute("style");
          for (const [key, val] of Object.entries(value ?? {})) {
            if (key.startsWith("--")) el.style.setProperty(key, val);
            else el.style[key] = val;
          }
        } else if (name === "value" && "value" in el && value !== undefined) {
          // An older worker render must not move the caret backwards through
          // keystrokes that are already visible but have not been echoed yet.
          const values = changes.get(el) ?? [];
          const index = values.indexOf(String(value));
          if (index >= 0) {
            values.splice(0, index + 1);
            if (values.length) continue;
          } else changes.delete(el);
          if (el.value !== String(value)) el.value = value;
        } else if (
          ["defaultChecked", "defaultValue", "checked"].includes(name)
        ) {
          el[name] = value ?? (name === "defaultValue" ? "" : false);
        } else {
          const attr =
            name === "className"
              ? "class"
              : name === "htmlFor"
                ? "for"
                : name.toLowerCase();
          if (
            value === undefined ||
            (value === false && !attr.startsWith("aria-"))
          )
            el.removeAttribute(attr);
          else el.setAttribute(attr, value);
        }
      }
      previous.set(el, node);
    }
    function patch(parent, children) {
      const byId = new Map();
      for (const el of parent.children) byId.set(previous.get(el)?.id, el);
      let cursor = parent.firstChild;
      for (const node of children) {
        if (node === null) continue;
        if (typeof node === "string") {
          if (cursor?.nodeType === Node.TEXT_NODE) {
            if (cursor.data !== node) cursor.data = node;
            cursor = cursor.nextSibling;
          } else parent.insertBefore(document.createTextNode(node), cursor);
          continue;
        }
        let el = byId.get(node.id);
        if (!el || el.localName !== node.tag)
          el = document.createElement(node.tag);
        if (el !== cursor) parent.insertBefore(el, cursor);
        if (!["textarea", "input", "br", "hr"].includes(node.tag))
          patch(el, node.children);
        attributes(el, node);
        cursor = el.nextSibling;
      }
      while (cursor) {
        const next = cursor.nextSibling;
        cursor.remove();
        cursor = next;
      }
    }
    port.onmessage = ({ data }) => {
      try {
        if (data.tree) patch(document.body, data.tree);
        if (data.theme) {
          document.documentElement.lang = data.lang;
          document.documentElement.dir = data.dir;
          for (const [name, value] of Object.entries(data.theme))
            document.documentElement.style.setProperty(name, value);
        }
        if (data.css !== undefined) {
          sheet.textContent = data.css;
          if (data.inline) document.body.style.width = "max-content";
          if (!data.full)
            new ResizeObserver(() => {
              const { width, height } = document.body.getBoundingClientRect();
              port.postMessage({ width, height });
            }).observe(document.body);
        }
      } catch {
        port.postMessage({ failed: true });
      }
    };
  };
}
