import { page, userEvent } from "vitest/browser";
import { createScene, sceneNode as h, settle, type Scene } from "@looma-test/scene";
import { afterEach, expect, it, vi } from "vitest";
import { UiDisclosure as Disclosure, UiSection as Section, UiFileInput as FileInput, UiIconButton as IconButton, UiIcon as Icon } from "@looma-test/components";
import "../dist/index.js";
import "../tokens.css";
import "../theme-light.css";

let scene: Scene | undefined;
function mountTarget(): HTMLElement {
  const target = document.createElement("div");
  document.body.append(target);
  return target;
}
afterEach(async () => { scene?.unmount(); scene = undefined; await settle(); document.body.innerHTML = ""; });

for (const adapter of ["html", "converted"] as const) {
  it(`aligns plain disclosure labels and content with their container in ${adapter}`, async () => {
    if (adapter === "html") document.body.innerHTML = '<ui-disclosure id="plain" summary="Details" open><span id="answer">Answer</span></ui-disclosure>';
    else { scene = createScene({ render: () => h(Disclosure, { id: "plain", summary: "Details", open: true }, () => h("span", { id: "answer" }, "Answer")) }); scene.mount(mountTarget()); }
    await settle();
    const root = document.getElementById("plain")!;
    await vi.waitFor(() => expect(root.querySelector("button")?.getAttribute("aria-expanded")).toBe("true"));
    const left = root.getBoundingClientRect().left;
    expect(Math.abs(root.querySelector(".summary")!.getBoundingClientRect().left - left)).toBeLessThan(1);
    expect(Math.abs(root.getBoundingClientRect().right - root.querySelector(".indicator")!.getBoundingClientRect().right)).toBeLessThan(1);
    expect(Math.abs(document.getElementById("answer")!.getBoundingClientRect().left - left)).toBeLessThan(1);
    expect(getComputedStyle(root.querySelector(".panel-inner")!).backgroundColor).toBe("rgba(0, 0, 0, 0)");
    const trigger = root.querySelector<HTMLButtonElement>("button")!;
    trigger.focus(); await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(trigger.getAttribute("aria-expanded")).toBe("false"));
    await userEvent.keyboard(" ");
    await vi.waitFor(() => expect(trigger.getAttribute("aria-expanded")).toBe("true"));
    const scrollWidth = document.documentElement.scrollWidth;
    await userEvent.hover(trigger);
    expect(getComputedStyle(trigger, "::before").boxShadow).not.toBe("none");
    expect(Math.abs(root.querySelector(".summary")!.getBoundingClientRect().left - left)).toBeLessThan(1);
    expect(document.documentElement.scrollWidth).toBe(scrollWidth);
  });

  it(`gives only the optional panel a tinted inset body and expanded separator in ${adapter}`, async () => {
    if (adapter === "html") document.body.innerHTML = '<ui-disclosure id="panel" variant="panel" summary="Details"><span>Answer</span></ui-disclosure>';
    else { scene = createScene({ render: () => h(Disclosure, { id: "panel", variant: "panel", summary: "Details" }, () => h("span", "Answer")) }); scene.mount(mountTarget()); }
    await settle();
    const root = document.getElementById("panel")!, trigger = root.querySelector<HTMLButtonElement>("button")!;
    const content = root.querySelector<HTMLElement>(".panel-inner")!;
    await vi.waitFor(() => expect(trigger.getAttribute("aria-expanded")).toBe("false"));
    expect(parseFloat(getComputedStyle(root).borderBottomWidth)).toBeGreaterThan(0);
    expect(parseFloat(getComputedStyle(content).borderTopWidth)).toBe(0);
    await userEvent.click(trigger); await settle();
    await vi.waitFor(() => expect(trigger.getAttribute("aria-expanded")).toBe("true"));
    expect(getComputedStyle(content).backgroundColor).not.toBe("rgba(0, 0, 0, 0)");
    expect(parseFloat(getComputedStyle(content).borderTopWidth)).toBeGreaterThan(0);
    expect(parseFloat(getComputedStyle(content).paddingInlineStart)).toBeGreaterThan(0);
    const frame = root.getBoundingClientRect();
    const startInset = root.querySelector(".summary")!.getBoundingClientRect().left - frame.left;
    const endInset = frame.right - root.querySelector(".indicator")!.getBoundingClientRect().right;
    expect(Math.abs(startInset - endInset)).toBeLessThan(1);
    await userEvent.click(trigger); await settle();
    await vi.waitFor(() => expect(trigger.getAttribute("aria-expanded")).toBe("false"));
    expect(parseFloat(getComputedStyle(content).borderTopWidth)).toBe(0);
    root.setAttribute("dir", "rtl");
    await settle();
    const rtl = root.getBoundingClientRect();
    await vi.waitFor(() => expect(Math.abs((rtl.right - root.querySelector(".summary")!.getBoundingClientRect().right) - (root.querySelector(".indicator")!.getBoundingClientRect().left - rtl.left))).toBeLessThan(1));
  });

  it(`anchors a circular ghost accessory without a help row or nested file frame in ${adapter}`, async () => {
    for (const width of [1280, 375]) {
      const fixture = document.createElement("div"); fixture.style.width = `${width === 375 ? 343 : 760}px`; document.body.append(fixture);
      if (adapter === "html") fixture.innerHTML = '<ui-section id="group" variant="fieldset" heading="Files"><ui-icon-button id="help" slot="corner" round variant="ghost" size="sm" label="Help"><ui-icon name="circle-help"></ui-icon></ui-icon-button><ui-file-input id="files" label="Attachment"></ui-file-input></ui-section>';
      else { scene = createScene({ render: () => h(Section, { id: "group", variant: "fieldset", heading: "Files" }, { corner: () => h(IconButton, { id: "help", round: true, variant: "ghost", size: "sm", label: "Help" }, () => h(Icon, { name: "circle-help" })), default: () => h(FileInput, { id: "files", label: "Attachment" }) }) }); scene.mount(fixture); }
      await settle();
      const group = fixture.querySelector("fieldset")!, help = fixture.querySelector<HTMLButtonElement>('button[aria-label="Help"]');
      expect(help).not.toBeNull();
      const corner = help!.closest<HTMLElement>(".corner")!;
      expect(getComputedStyle(corner).position).toBe("absolute");
      const box = group.getBoundingClientRect(), button = help!.getBoundingClientRect();
      expect(box.right - button.right).toBeLessThanOrEqual(13);
      expect(button.right).toBeLessThanOrEqual(box.right);
      expect(parseFloat(getComputedStyle(help!).borderRadius)).toBeGreaterThanOrEqual(button.height / 2);
      const file = fixture.querySelector<HTMLElement>('[role="group"][aria-label="Attachment"]')!, input = file.querySelector<HTMLInputElement>('input[type="file"]')!;
      expect(button.bottom).toBeLessThanOrEqual(file.getBoundingClientRect().top);
      expect(getComputedStyle(file).borderTopWidth).toBe("0px");
      expect(getComputedStyle(file).paddingInlineStart).toBe("0px");
      expect(getComputedStyle(input).borderTopWidth).toBe("0px");
      expect(getComputedStyle(input).paddingInlineStart).toBe("0px");
      expect(file.scrollWidth).toBeLessThanOrEqual(file.clientWidth + 1);
      help!.focus(); await userEvent.keyboard("{Tab}");
      await vi.waitFor(() => expect(document.activeElement).toBe(input));
      expect(getComputedStyle(input).boxShadow).toBe("none");
      expect(getComputedStyle(input, "::file-selector-button").outlineStyle).toBe("solid");
      const normalBorder = getComputedStyle(input, "::file-selector-button").borderTopColor;
      input.setAttribute("aria-invalid", "true");
      expect(getComputedStyle(input, "::file-selector-button").borderTopColor).not.toBe(normalBorder);
      input.removeAttribute("aria-invalid");
      input.disabled = true;
      expect(getComputedStyle(input).backgroundColor).toBe("rgba(0, 0, 0, 0)");
      expect(getComputedStyle(input).boxShadow).toBe("none");
      input.disabled = false;

      if (process.env.LOOMA_CAPTURE_ARTIFACTS) await page.screenshot({ element: fixture, path: `../../../.context/section-controls-${adapter}-${width}.png` });
      scene?.unmount(); scene = undefined; await settle(); fixture.remove();
    }
  });
}
