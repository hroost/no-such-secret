// @vitest-environment happy-dom
import { encryptSecret } from "../../src/crypto/encrypt";
import { act } from "react";
import { webcrypto } from "node:crypto";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App, LinkResult } from "../../src/app/App";
import { createFragment } from "../../src/crypto/fragment";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  window.history.replaceState(null, "", "/internal/request/test-id");
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ status: "open" }))));
  vi.stubGlobal("crypto", webcrypto);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("recipient navigation", () => {
  it.each(["internal", "public"])("checks request status through the %s API", async (scope) => {
    window.history.replaceState(null, "", `/${scope}/request/test-id`);
    await act(async () => root.render(<App />));
    expect(fetch).toHaveBeenCalledWith(`/api/${scope}/requests/test-id/status`, expect.anything());
    expect(container.querySelector("h1")?.textContent).toBe("Send a secret");
  });

  it.each(["internal", "public"])("submits an encrypted file through the %s API", async (scope) => {
    window.history.replaceState(null, "", `/${scope}/request/test-id`);
    await act(async () => root.render(<App />));
    await act(async () => Array.from(container.querySelectorAll<HTMLInputElement>('input[type="radio"]')).at(-1)!.click());
    const input = container.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(input, "files", { value: [new File(["disposable test"], "test.txt")] });
    await act(async () => input.dispatchEvent(new Event("change", { bubbles: true })));
    await act(async () => {
      container.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      await vi.waitFor(() => expect(fetch).toHaveBeenCalledWith(`/api/${scope}/requests/test-id/submit`, expect.objectContaining({ method: "POST" })));
    });
    expect(container.querySelector("h1")?.textContent).toBe("Return this secure link");
  });

  it.each([
    ["internal", "share"], ["public", "share"], ["internal", "request"],
  ])("reveals a %s %s through its matching API", async (scope, mode) => {
    const fragment = createFragment(new Uint8Array(32), new Uint8Array(32));
    window.history.replaceState(null, "", `/${scope}/${mode}/test-id#${fragment}`);
    await act(async () => root.render(<App />));
    await act(async () => container.querySelector("button")!.click());
    expect(fetch).toHaveBeenCalledWith(`/api/${scope}/${mode}s/test-id/reveal`, expect.objectContaining({ method: "POST" }));
  });

  it("switches from request submission to reveal when only the URL fragment changes", async () => {
    await act(async () => root.render(<App />));
    expect(container.querySelector("h1")?.textContent).toBe("Send a secret");

    await act(async () => {
      window.location.hash = "v1.invalid.invalid";
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });

    expect(container.querySelector("h1")?.textContent).toBe("Reveal secret");
    expect(container.querySelector("form")).toBeNull();
  });
});

describe("completion instructions", () => {
  it.each([
    ["share", "Send this secure link", "recipient"],
    ["request", "Send this request link", "one encrypted submission"],
    ["submission", "Return this secure link", "person who requested"],
  ] as const)("explains what to do after a %s", async (kind, heading, instruction) => {
    await act(async () => root.render(<LinkResult link="https://example.test/test" kind={kind} />));
    expect(container.querySelector("h1")?.textContent).toBe(heading);
    expect(container.textContent).toContain(instruction);
    if (kind === "share") expect(container.textContent).not.toContain("submission link");
  });
});

it.each(["/share", "/public/request/test-id"])("guards file reads and unlocks after errors on %s", async (path) => {
  window.history.replaceState(null, "", path);
  await act(async () => root.render(<App />));
  await act(async () => Array.from(container.querySelectorAll<HTMLInputElement>('input[type="radio"]')).at(-1)!.click());
  const input = container.querySelector<HTMLInputElement>('input[type="file"]')!;
  const read = vi.fn(async () => { throw new Error("read failed"); });
  const file = { size: 12 * 1024 * 1024, arrayBuffer: read };
  Object.defineProperty(input, "files", { value: [file] });
  await act(async () => input.dispatchEvent(new Event("change", { bubbles: true })));
  const submit = () => container.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  await act(async () => { submit(); });
  expect(read).not.toHaveBeenCalled();
  file.size = 10;
  await act(async () => { submit(); submit(); });
  expect(read).toHaveBeenCalledTimes(1);
  expect(container.textContent).toContain("Unable to read");
  await act(async () => { submit(); });
  expect(read).toHaveBeenCalledTimes(2);
});

it("revokes a decrypted file URL when leaving the reveal view", async () => {
  const encrypted = await encryptSecret({ kind: "file", filename: "example.txt", mimeType: "text/plain" }, new Uint8Array([42]));
  window.history.replaceState(null, "", "/internal/share/test-id#" + encrypted.fragment);
  vi.stubGlobal("fetch", vi.fn(async () => new Response(Buffer.from(encrypted.upload.ciphertext, "base64url"), {
    headers: { "x-secret-nonce": encrypted.upload.nonce },
  })));
  const create = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:test");
  const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  try {
    await act(async () => root.render(<App />));
    await act(async () => container.querySelector("button")!.click());
    await vi.waitFor(async () => {
      await act(async () => {});
      expect(create).toHaveBeenCalled();
    });
    expect(container.querySelector("a[download]")?.getAttribute("href")).toBe("blob:test");
    expect(create).toHaveBeenCalledTimes(1);
    expect(revoke).not.toHaveBeenCalled();
    await act(async () => root.render(null));
    expect(revoke).toHaveBeenCalledWith("blob:test");
  } finally {
    create.mockRestore();
    revoke.mockRestore();
  }
});
