export const COPY_BUTTON = `<button class="code-block-copy-button" type="button" aria-label="复制代码"><svg data-copy-icon="idle" xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="14" height="14" x="8" y="8" rx="2" ry="2"></rect><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"></path></svg><svg data-copy-icon="copied" hidden xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"></path></svg><svg data-copy-icon="error" hidden xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"></circle><path d="M12 8v4m0 4h.01"></path></svg><span class="visually-hidden" aria-live="polite"></span></button>`;
export function updateCodeCopy(button: HTMLButtonElement, next: "idle" | "copied" | "error") {
  const label = next === "copied" ? "代码已复制" : next === "error" ? "复制失败" : "复制代码";
  button.classList.toggle("is-copied", next === "copied");
  button.classList.toggle("is-error", next === "error");
  button.setAttribute("aria-label", label);
  const announcement = button.querySelector("[aria-live]");
  if (announcement) announcement.textContent = next === "idle" ? "" : label;
  button.querySelectorAll<SVGElement>("[data-copy-icon]").forEach((icon) => {
    icon.toggleAttribute("hidden", icon.dataset.copyIcon !== next);
  });
}
