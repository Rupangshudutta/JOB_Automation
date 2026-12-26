/** The bar on the employer's form that says what Nana is doing. It lives in its own corner, out of reach of the page's styles. */
export class Bar {
  private readonly text = document.createElement("span");
  private readonly back = document.createElement("button");

  constructor(goBack: () => void) {
    const host = document.createElement("div");
    const root = host.attachShadow({ mode: "closed" });
    const style = document.createElement("style");
    style.textContent = `
      div { position: fixed; z-index: 2147483647; left: 16px; right: 16px; bottom: 16px; max-width: 640px; margin: 0 auto; box-sizing: border-box; display: flex; gap: 12px;
        align-items: center; padding: 12px 16px; border-radius: 10px; background: #14213d; color: #fff; font: 15px/1.45 system-ui, sans-serif; box-shadow: 0 4px 20px rgb(0 0 0 / 0.35); }
      span { flex: 1; }
      button { font: inherit; padding: 6px 12px; border-radius: 8px; border: 1px solid #fff; background: transparent; color: #fff; cursor: pointer; white-space: nowrap; }
      button[hidden] { display: none; }`;
    const bar = document.createElement("div");
    bar.setAttribute("role", "status");
    this.back.textContent = "Go to Nana";
    this.back.addEventListener("click", goBack);
    const close = document.createElement("button");
    close.textContent = "Hide";
    close.addEventListener("click", () => host.remove());
    bar.append(this.text, this.back, close);
    root.append(style, bar);
    document.documentElement.append(host);
  }

  say(text: string, back = false): void {
    this.text.textContent = `Nana: ${text}`;
    this.back.hidden = !back;
  }
}
