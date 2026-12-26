// The project tests run in plain Node. These stand-ins cover only what React's
// client renderer and src/offline.ts use, which avoids a DOM test dependency.
import { vi } from "vitest";

type Row = { accountId: string; id?: string };

/** An IndexedDB with one store per database, whose requests settle in order, one transaction at a time. */
export function fakeIndexedDB() {
  const databases = new Map<string, Map<string, unknown>>();
  const rowsOf = (name: string) => {
    if (!databases.has(name)) databases.set(name, new Map());
    return databases.get(name)!;
  };
  let queue = Promise.resolve();
  const open = (name: string) => {
    const rows = rowsOf(name);
    const request: Record<string, unknown> = {};
    request.result = {
      objectStoreNames: { contains: () => true },
      close: () => undefined,
      transaction: () => {
        const pending: Array<() => void> = [];
        const enqueue = (operation: () => unknown) => {
          const item: { result?: unknown; onsuccess?: () => void } = {};
          pending.push(() => { item.result = operation(); item.onsuccess?.(); });
          return item;
        };
        const transaction = {
          oncomplete: undefined as (() => void) | undefined,
          objectStore: () => ({
            get: (key: string) => enqueue(() => structuredClone(rows.get(key))),
            getAll: () => enqueue(() => structuredClone([...rows.values()])),
            put: (row: Row) => { const copy = structuredClone(row); return enqueue(() => { rows.set(copy.id ?? copy.accountId, copy); }); },
            delete: (key: string) => enqueue(() => { rows.delete(key); }),
          }),
        };
        queue = queue.then(() => {
          while (pending.length) pending.shift()!();
          transaction.oncomplete?.();
        });
        return transaction;
      },
    };
    queueMicrotask(() => (request.onsuccess as () => void)?.());
    return request;
  };
  return { rows: rowsOf("splitwiser-private-v3"), photos: rowsOf("fairshare-photos"), open };
}

class FakeNode {
  childNodes: FakeNode[] = [];
  parentNode: FakeNode | null = null;
  ownerDocument: unknown = null;
  nodeValue = "";
  style = { setProperty() {} };
  attributes = new Map<string, string>();
  namespaceURI = "http://www.w3.org/1999/xhtml";
  [key: string]: unknown;
  constructor(public nodeType: number, public nodeName: string) {}
  get tagName() { return this.nodeName; }
  /** React reads this on a <select>; tests read the chosen value from its props instead. */
  get options(): FakeNode[] { return []; }
  get firstChild() { return this.childNodes[0] ?? null; }
  get lastChild() { return this.childNodes[this.childNodes.length - 1] ?? null; }
  get nextSibling(): FakeNode | null { return this.parentNode?.childNodes[this.parentNode.childNodes.indexOf(this) + 1] ?? null; }
  get textContent(): string { return this.nodeType === 3 ? this.nodeValue : this.childNodes.map((child) => child.textContent).join(""); }
  set textContent(value: string) {
    this.childNodes = [];
    if (value) this.appendChild(Object.assign(new FakeNode(3, "#text"), { nodeValue: value }));
  }
  insertBefore(child: FakeNode, before: FakeNode | null) {
    child.parentNode?.removeChild(child);
    child.parentNode = this;
    this.childNodes.splice(before ? this.childNodes.indexOf(before) : this.childNodes.length, 0, child);
    return child;
  }
  appendChild(child: FakeNode) { return this.insertBefore(child, null); }
  removeChild(child: FakeNode) {
    this.childNodes = this.childNodes.filter((item) => item !== child);
    child.parentNode = null;
    return child;
  }
  setAttribute(name: string, value: string) { this.attributes.set(name, String(value)); }
  getAttribute(name: string) { return this.attributes.get(name) ?? null; }
  removeAttribute(name: string) { this.attributes.delete(name); }
  toggleAttribute(name: string, on: boolean) { if (on) this.setAttribute(name, ""); else this.removeAttribute(name); }
  addEventListener() {}
  removeEventListener() {}
  contains() { return false; }
  querySelector() { return null; }
  querySelectorAll() { return []; }
  focus() {}
}

export type TestElement = FakeNode;

/** Installs the globals and returns a container for createRoot. */
export function installBrowser() {
  const database = fakeIndexedDB();
  const document = new FakeNode(9, "#document");
  const create = (type: number, name: string) => Object.assign(new FakeNode(type, name), { ownerDocument: document });
  const body = create(1, "BODY");
  const root = create(1, "DIV");
  body.appendChild(root);
  Object.assign(document, {
    body,
    documentElement: body,
    activeElement: null,
    visibilityState: "visible",
    createElement: (name: string) => create(1, name.toUpperCase()),
    createElementNS: (_: string, name: string) => create(1, name),
    createTextNode: (value: string) => Object.assign(create(3, "#text"), { nodeValue: value }),
    getElementById: () => null,
  });
  const location = { origin: "https://app.example", assign: vi.fn() };
  const window = {
    document,
    location,
    HTMLIFrameElement: class {},
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    // Looked up on each call, so a test can swap in a clock it controls.
    setTimeout: (handler: () => void, delay?: number) => setTimeout(handler, delay),
    clearTimeout: (timer: number) => clearTimeout(timer),
    setInterval: (handler: () => void, delay?: number) => setInterval(handler, delay),
    clearInterval: (timer: number) => clearInterval(timer),
  };
  document.defaultView = window;
  const navigator = { onLine: true };
  vi.stubGlobal("window", window);
  vi.stubGlobal("document", document);
  vi.stubGlobal("navigator", navigator);
  vi.stubGlobal("HTMLElement", FakeNode);
  vi.stubGlobal("indexedDB", database);
  const kept = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => { kept.set(key, value); },
    removeItem: (key: string) => { kept.delete(key); },
  });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

  const all = (node: FakeNode): FakeNode[] => [node, ...node.childNodes.flatMap(all)];
  return {
    root: root as unknown as Element,
    database,
    navigator,
    location,
    text: () => body.textContent,
    /** Runs a rendered button's React click handler. */
    click(label: string) {
      const button = all(body).find((node) => node.nodeName === "BUTTON" && node.textContent === label);
      if (!button) throw new Error(`No "${label}" button in: ${body.textContent}`);
      const props = button[Object.keys(button).find((key) => key.startsWith("__reactProps$"))!] as { onClick: () => void };
      props.onClick();
    },
  };
}
