import { previewMre, type MreNative, type MreInput } from "../chain/mre-adapter";

/** Standalone local math preview. Not mounted by the normal RhoGov app. */
export function mountMreProfileAPreview(root: HTMLElement, native?: MreNative): void {
  const heading = document.createElement("h1");
  heading.textContent = "MrE Profile A — illustrative calculation";
  const note = document.createElement("p");
  note.textContent = "Enter exact rational probabilities for a hypothetical example. Read-only; not applied to voting or trust weights.";
  const form = document.createElement("form");
  const input = (labelText: string, initial: string) => {
    const label = document.createElement("label");
    label.textContent = labelText;
    const field = document.createElement("input");
    field.type = "text";
    field.required = true;
    field.value = initial;
    field.autocomplete = "off";
    label.append(field);
    form.append(label);
    return field;
  };
  const prior = input("Prior P(H)", "1/2");
  const givenH = input("Likelihood P(E | H)", "9/10");
  const givenNotH = input("Likelihood P(E | not H)", "1/10");
  const button = document.createElement("button");
  button.type = "submit";
  button.textContent = "Calculate";
  button.disabled = !native;
  form.append(button);
  const result = document.createElement("pre");
  result.setAttribute("aria-live", "polite");
  result.textContent = native ? "No result yet." : "Profile A binding unavailable.";
  root.replaceChildren(heading, note, form, result);

  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (!native || button.disabled) return;
    const values: MreInput = { prior: prior.value, likelihoodGivenH: givenH.value, likelihoodGivenNotH: givenNotH.value };
    button.disabled = true;
    result.textContent = "Calculating…";
    try {
      const preview = await previewMre(values, native);
      result.textContent = JSON.stringify(preview, null, 2);
    } catch {
      result.textContent = "Calculation unavailable: check the canonical rational inputs.";
    } finally {
      button.disabled = false;
    }
  });
}
