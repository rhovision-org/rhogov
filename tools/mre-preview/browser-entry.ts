import init, { mre_profile_a_json } from "./generated/mre_core.js";
import { makeMreWebNative } from "../../src/chain/mre-browser-adapter";
import { mountMreProfileAPreview } from "../../src/ui/mre-profile-a-preview";

const root = document.getElementById("preview");
if (!root) throw new Error("Missing preview root");
try {
  await init();
  mountMreProfileAPreview(root, makeMreWebNative(mre_profile_a_json));
} catch {
  mountMreProfileAPreview(root);
}
