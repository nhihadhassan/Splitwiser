import { useState } from "react";
import { openNewestVersion, useAppShell } from "../appShell";

/** Offers a newer version. Nothing reloads until the button is pressed. */
export function UpdateNotice() {
  const { updateReady, updateRequired } = useAppShell();
  const [updating, setUpdating] = useState(false);
  if (!updateReady && !updateRequired) return null;
  return (
    <aside className="moved-notice" aria-labelledby="update-notice-title">
      <div>
        <h2 id="update-notice-title">{updateRequired ? "Update FairShare to keep saving" : "Update ready"}</h2>
        <p role="status">
          {updateRequired
            ? "This version can no longer save online. Changes waiting on this device stay here and send after you update."
            : "A newer version of FairShare is ready. Finish anything you’re typing first."}
        </p>
      </div>
      <button className="btn btn-primary" type="button" disabled={updating} onClick={() => { setUpdating(true); void openNewestVersion(); }}>
        {updating ? "Updating…" : "Update"}
      </button>
    </aside>
  );
}
